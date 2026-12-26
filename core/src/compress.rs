// SPDX-License-Identifier: GPL-3.0-or-later
//! Making PDFs smaller.
//!
//! Three things usually make a PDF bigger than it needs to be, and this
//! handles each:
//!
//! 1. Photos stored at far more pixels (or far higher JPEG quality) than
//!    anyone will see. They're scaled down and re-encoded.
//! 2. The same font or image stored several times over, typically after
//!    merging files. Identical streams are folded into one.
//! 3. Streams saved with no compression at all, and objects nothing refers
//!    to any more. The first are deflated, the second dropped.
//!
//! Every change is only kept if it actually makes that object smaller.

use lopdf::{Dictionary, Document, Object, ObjectId, Stream};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};

#[derive(Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    /// Flate on the streams, duplicate objects and metadata dropped, and no
    /// photo re-encoded however it is stored: nothing the person was looking
    /// at can look worse. A scanned page is the one picture taken: it is cut
    /// back to 300 dpi, which is what the level's own line says it does.
    Light,
    /// About 200 dpi on an A4 page, JPEG at 80: the one most people want.
    Balanced,
    /// About 150 dpi on an A4 page, JPEG at 70: smaller again, softer pictures.
    Strong,
}

struct Settings {
    /// The resolution a picture is cut down to, in dpi across the page it sits
    /// on: a 400 dpi scan of an A4 page has 400 x 11.7 = 4677 pixels on its long
    /// side, and that is what gets compared with this. Fixed pixel caps used to
    /// stand here, which meant the same cap was 150 dpi on A4 and 250 dpi on a
    /// postcard - the number in the dialog was not the number on the page.
    target_dpi: f64,
    /// Longest side an image may keep when the page it sits on is not known.
    max_side: u32,
    jpeg_quality: u8,
    /// Re-encode JPEGs that are already small enough, at the lower quality.
    requality_jpegs: bool,
    /// Turn big losslessly stored photos into JPEGs.
    flate_photos_to_jpeg: bool,
    /// Leave every picture that is a photo exactly as it is, however it is
    /// stored, and however many pixels it has. A scanned page is still cut
    /// back: a scan stored at 600 dpi is most of the file and nobody reads it
    /// at 600, while a photo is the thing the person was looking at.
    leaves_photos_alone: bool,
}

impl Level {
    fn settings(self) -> Settings {
        match self {
            // 300 dpi is where a scan stops getting better on a screen and on
            // most printers, 200 is the usual compromise, 150 is small and soft
            Level::Light => Settings { target_dpi: 300.0, max_side: 3000, jpeg_quality: 85, requality_jpegs: false, flate_photos_to_jpeg: false, leaves_photos_alone: true },
            Level::Balanced => Settings { target_dpi: 200.0, max_side: 2338, jpeg_quality: 80, requality_jpegs: true, flate_photos_to_jpeg: true, leaves_photos_alone: false },
            Level::Strong => Settings { target_dpi: 150.0, max_side: 1754, jpeg_quality: 70, requality_jpegs: true, flate_photos_to_jpeg: true, leaves_photos_alone: false },
        }
    }
}

#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CompressReport {
    pub before: usize,
    pub after: usize,
    pub images_shrunk: usize,
    pub duplicates_merged: usize,
    pub streams_deflated: usize,
}

fn name_is(dict: &Dictionary, key: &[u8], value: &[u8]) -> bool {
    matches!(dict.get(key), Ok(Object::Name(n)) if n == value)
}

/// The filters on a stream, in order, as names.
pub(crate) fn filters(dict: &Dictionary) -> Vec<Vec<u8>> {
    match dict.get(b"Filter") {
        Ok(Object::Name(n)) => vec![n.clone()],
        Ok(Object::Array(a)) => a.iter().filter_map(|o| o.as_name().ok().map(<[u8]>::to_vec)).collect(),
        _ => Vec::new(),
    }
}

pub(crate) fn int(dict: &Dictionary, key: &[u8]) -> Option<i64> {
    dict.get(key).ok().and_then(|o| o.as_i64().ok())
}

/// Colour channels for the simple colour spaces we know how to re-encode.
pub(crate) fn channels(doc: &Document, dict: &Dictionary) -> Option<usize> {
    let space = match dict.get(b"ColorSpace").ok()? {
        Object::Reference(id) => doc.get_object(*id).ok()?.clone(),
        other => other.clone(),
    };
    match space {
        Object::Name(n) if n == b"DeviceRGB" || n == b"CalRGB" => Some(3),
        Object::Name(n) if n == b"DeviceGray" || n == b"CalGray" => Some(1),
        // ICC-based spaces say how many components they have
        Object::Array(a) if a.first().and_then(|o| o.as_name().ok()) == Some(b"ICCBased") => {
            let stream = match a.get(1)? {
                Object::Reference(id) => doc.get_object(*id).ok()?.as_stream().ok()?.clone(),
                _ => return None,
            };
            match int(&stream.dict, b"N")? {
                1 => Some(1),
                3 => Some(3),
                _ => None,
            }
        }
        _ => None,
    }
}

/// Area-averaging downscale: every source pixel contributes to exactly the
/// output pixels it overlaps, which keeps photos smooth and text readable.
fn downscale(pixels: &[u8], w: usize, h: usize, ch: usize, nw: usize, nh: usize) -> Vec<u8> {
    let mut out = vec![0u8; nw * nh * ch];
    let sx = w as f64 / nw as f64;
    let sy = h as f64 / nh as f64;
    let mut acc = vec![0f64; ch];
    for oy in 0..nh {
        let y0 = oy as f64 * sy;
        let y1 = y0 + sy;
        for ox in 0..nw {
            let x0 = ox as f64 * sx;
            let x1 = x0 + sx;
            acc.iter_mut().for_each(|a| *a = 0.0);
            let mut total = 0.0;
            let mut y = y0.floor() as usize;
            while (y as f64) < y1 && y < h {
                let wy = (y1.min(y as f64 + 1.0) - y0.max(y as f64)).max(0.0);
                let mut x = x0.floor() as usize;
                while (x as f64) < x1 && x < w {
                    let wx = (x1.min(x as f64 + 1.0) - x0.max(x as f64)).max(0.0);
                    let weight = wx * wy;
                    let i = (y * w + x) * ch;
                    for c in 0..ch {
                        acc[c] += pixels[i + c] as f64 * weight;
                    }
                    total += weight;
                    x += 1;
                }
                y += 1;
            }
            let o = (oy * nw + ox) * ch;
            for c in 0..ch {
                out[o + c] = (acc[c] / total.max(1e-9)).round().clamp(0.0, 255.0) as u8;
            }
        }
    }
    out
}

pub(crate) fn encode_jpeg(pixels: &[u8], w: usize, h: usize, ch: usize, quality: u8) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let colour = if ch == 1 { jpeg_encoder::ColorType::Luma } else { jpeg_encoder::ColorType::Rgb };
    jpeg_encoder::Encoder::new(&mut out, quality).encode(pixels, w as u16, h as u16, colour).ok()?;
    Some(out)
}

/// A rough test for "photo" rather than flat artwork: photos have lots of
/// distinct colours, diagrams and screenshots don't. JPEG suits only photos.
/// About an A4 page at 150 dpi: a losslessly stored image this big is a scan (or a photo).
const SCAN_PIXELS: usize = 1240 * 1754;

fn looks_like_photo(pixels: &[u8], ch: usize) -> bool {
    // One channel can hold only 32 distinct values once the lowest three bits
    // are dropped, so the count that tells a photo from flat artwork has to be
    // scaled to what the channel can hold. With the colour count here no
    // greyscale picture could ever be a photo: a greyscale photo was read as a
    // scan and written out as a JPEG at the Light level's quality - the same
    // damage 14a28e0 took out for colour, and against the line the window
    // shows. A greyscale photo reaches nearly all 32; a two-tone scan, a line
    // drawing or a screenshot a handful.
    let enough: usize = if ch == 1 { 24 } else { 600 };
    let mut seen = std::collections::HashSet::new();
    let step = (pixels.len() / ch / 4000).max(1);
    for px in pixels.chunks_exact(ch).step_by(step) {
        // ignore the lowest bits so noise doesn't count as new colours
        let key: Vec<u8> = px.iter().map(|v| v >> 3).collect();
        seen.insert(key);
        if seen.len() > enough {
            return true;
        }
    }
    false
}

/// Undoes the text-safe and zip wrappers some writers put around image data
/// (ReportLab, for one, stores JPEGs as ASCII85 text).
pub(crate) fn unwrap_layers(mut data: Vec<u8>, layers: &[Vec<u8>]) -> Option<Vec<u8>> {
    for layer in layers {
        data = match layer.as_slice() {
            b"ASCII85Decode" | b"A85" => ascii85(&data)?,
            b"ASCIIHexDecode" | b"AHx" => ascii_hex(&data)?,
            b"FlateDecode" | b"Fl" => {
                use std::io::Read;
                let mut out = Vec::new();
                flate2::read::ZlibDecoder::new(data.as_slice()).read_to_end(&mut out).ok()?;
                out
            }
            _ => return None,
        };
    }
    Some(data)
}

fn ascii85(input: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(input.len() * 4 / 5);
    let mut group = [0u8; 5];
    let mut n = 0;
    let body = input.strip_prefix(b"<~").unwrap_or(input);
    for &c in body {
        match c {
            b'~' => break,
            b'z' if n == 0 => out.extend_from_slice(&[0; 4]),
            b'!'..=b'u' => {
                group[n] = c - b'!';
                n += 1;
                if n == 5 {
                    let v = group.iter().fold(0u64, |acc, &d| acc * 85 + d as u64);
                    if v > u32::MAX as u64 {
                        return None;
                    }
                    out.extend_from_slice(&(v as u32).to_be_bytes());
                    n = 0;
                }
            }
            c if c.is_ascii_whitespace() => {}
            _ => return None,
        }
    }
    if n > 0 {
        // a short final group is padded with 'u' and then trimmed
        for slot in group.iter_mut().skip(n) {
            *slot = 84;
        }
        let v = group.iter().fold(0u64, |acc, &d| acc * 85 + d as u64);
        out.extend_from_slice(&(v as u32).to_be_bytes()[..n - 1]);
    }
    Some(out)
}

fn ascii_hex(input: &[u8]) -> Option<Vec<u8>> {
    let digits: Vec<u8> = input
        .iter()
        .take_while(|&&c| c != b'>')
        .filter(|c| !c.is_ascii_whitespace())
        .map(|&c| (c as char).to_digit(16).map(|d| d as u8))
        .collect::<Option<_>>()?;
    Some(digits.chunks(2).map(|p| (p[0] << 4) | p.get(1).copied().unwrap_or(0)).collect())
}

/// Tries to make one image stream smaller. Returns the replacement if it is.
fn shrink_image(doc: &Document, stream: &Stream, s: &Settings, max_side: u32) -> Option<Stream> {
    let dict = &stream.dict;
    if !name_is(dict, b"Subtype", b"Image") {
        return None;
    }
    // masks, unusual bit depths and inverted decodes are left exactly alone
    if dict.has(b"ImageMask") || dict.has(b"Decode") || dict.has(b"Mask") && !matches!(dict.get(b"Mask"), Ok(Object::Reference(_))) {
        return None;
    }
    if int(dict, b"BitsPerComponent").unwrap_or(8) != 8 {
        return None;
    }
    let w = int(dict, b"Width")? as usize;
    let h = int(dict, b"Height")? as usize;
    if w < 16 || h < 16 || w > 20000 || h > 20000 {
        return None;
    }
    let ch = channels(doc, dict)?;
    let fl = filters(dict);

    let (pixels, was_jpeg) = match fl.as_slice() {
        [wrappers @ .., f] if f == b"DCTDecode" => {
            let jpeg = unwrap_layers(stream.content.clone(), wrappers)?;
            let mut decoder = jpeg_decoder::Decoder::new(jpeg.as_slice());
            let pixels = decoder.decode().ok()?;
            let info = decoder.info()?;
            let got = match info.pixel_format {
                jpeg_decoder::PixelFormat::L8 => 1,
                jpeg_decoder::PixelFormat::RGB24 => 3,
                _ => return None,
            };
            if got != ch || info.width as usize != w || info.height as usize != h {
                return None;
            }
            (pixels, true)
        }
        [] | [_] if fl.is_empty() || fl[0] == b"FlateDecode" => {
            // Light keeps lossless pictures as they are, apart from scanned pages
            if !s.flate_photos_to_jpeg && w * h < SCAN_PIXELS {
                return None;
            }
            let pixels = if fl.is_empty() { stream.content.clone() } else { stream.decompressed_content().ok()? };
            if pixels.len() != w * h * ch {
                return None;
            }
            // Small or flat-colour images compress better losslessly. Scanned
            // pages are the exception: mostly white paper with a little ink,
            // they don't look like photos, but stored losslessly at scanner
            // resolution each one runs to tens of megabytes.
            if w * h < 200 * 200 || !(looks_like_photo(&pixels, ch) || w * h >= SCAN_PIXELS) {
                return None;
            }
            (pixels, false)
        }
        _ => return None,
    };

    let photo = looks_like_photo(&pixels, ch);
    // Light re-encodes no photo, whichever way it is stored. Re-encoding one
    // as JPEG q85 is damage nobody asked for: the level's line in the window
    // says photos keep their pixels, and a picture that was stored losslessly
    // (a PNG in a Word or PowerPoint export, a screenshot, a camera's own
    // file) came out of it with JPEG artefacts all over it. A scanned page is
    // still taken, above.
    if s.leaves_photos_alone && photo {
        return None;
    }

    let longest = w.max(h) as u32;
    let too_big = longest > max_side;
    if was_jpeg && !too_big && !s.requality_jpegs {
        return None;
    }
    let (nw, nh, pixels) = if too_big {
        let scale = max_side as f64 / longest as f64;
        let nw = ((w as f64 * scale).round() as usize).max(1);
        let nh = ((h as f64 * scale).round() as usize).max(1);
        (nw, nh, downscale(&pixels, w, h, ch, nw, nh))
    } else {
        (w, h, pixels)
    };

    // text keeps its edges better a little above the photo quality
    let quality = if !was_jpeg && !photo { s.jpeg_quality.max(80) } else { s.jpeg_quality };
    let jpeg = encode_jpeg(&pixels, nw, nh, ch, quality)?;
    // A picture that really was made smaller in pixels has earned its
    // re-encode on any gain at all. One that only changed quality has to be
    // worth the loss, so that keeps the stricter rule: 10% or it is not worth
    // softening the picture for. (Comparing a downscale against the same 10%
    // is what threw away a whole level's work on a 300 dpi scan: the picture
    // got smaller, the file barely did, and the level then reported the size
    // of the level before it.)
    let gained = jpeg.len() < stream.content.len();
    let worth_it = if too_big { gained } else { jpeg.len() as f64 <= stream.content.len() as f64 * 0.9 };
    if !worth_it {
        return None;
    }

    let mut out = dict.clone();
    out.set("Filter", Object::Name(b"DCTDecode".to_vec()));
    out.remove(b"DecodeParms");
    out.set("Width", Object::Integer(nw as i64));
    out.set("Height", Object::Integer(nh as i64));
    out.set("BitsPerComponent", Object::Integer(8));
    let mut result = Stream::new(out, jpeg);
    result.allows_compression = false;
    Some(result)
}

/// Rewrites every reference in `obj` according to `map`.
fn remap(obj: &mut Object, map: &HashMap<ObjectId, ObjectId>) {
    match obj {
        Object::Reference(id) => {
            if let Some(to) = map.get(id) {
                *id = *to;
            }
        }
        Object::Array(items) => items.iter_mut().for_each(|o| remap(o, map)),
        Object::Dictionary(dict) => dict.iter_mut().for_each(|(_, o)| remap(o, map)),
        Object::Stream(stream) => stream.dict.iter_mut().for_each(|(_, o)| remap(o, map)),
        _ => {}
    }
}

/// Folds byte-identical streams (same dictionary, same data) into one copy.
fn merge_duplicates(doc: &mut Document) -> usize {
    let mut seen: HashMap<[u8; 32], ObjectId> = HashMap::new();
    let mut map: HashMap<ObjectId, ObjectId> = HashMap::new();
    for (&id, obj) in doc.objects.iter() {
        let Object::Stream(stream) = obj else { continue };
        // page content is unique per page almost always; skipping tiny
        // streams keeps the hashing cheap
        if stream.content.len() < 256 {
            continue;
        }
        let mut hasher = Sha256::new();
        let mut keys: Vec<_> = stream.dict.iter().filter(|(k, _)| k.as_slice() != b"Length").collect();
        keys.sort_by(|a, b| a.0.cmp(b.0));
        hasher.update(format!("{keys:?}").as_bytes());
        hasher.update(&stream.content);
        let digest: [u8; 32] = hasher.finalize().into();
        match seen.get(&digest) {
            Some(&first) => {
                map.insert(id, first);
            }
            None => {
                seen.insert(digest, id);
            }
        }
    }
    if map.is_empty() {
        return 0;
    }
    for obj in doc.objects.values_mut() {
        remap(obj, &map);
    }
    let mut trailer = Object::Dictionary(std::mem::take(&mut doc.trailer));
    remap(&mut trailer, &map);
    if let Object::Dictionary(d) = trailer {
        doc.trailer = d;
    }
    let count = map.len();
    for id in map.keys() {
        doc.objects.remove(id);
    }
    count
}

/// A dictionary, following one reference if that is what it is.
fn as_dict<'a>(doc: &'a Document, o: &'a Object) -> Option<&'a Dictionary> {
    match o {
        Object::Dictionary(d) => Some(d),
        Object::Reference(id) => doc.get_object(*id).ok()?.as_dict().ok(),
        _ => None,
    }
}

/// A page's box in points, the crop box when it has one.
fn page_box(doc: &Document, page: &Dictionary) -> Option<(f64, f64)> {
    for key in [b"CropBox".as_slice(), b"MediaBox".as_slice()] {
        // the box is usually written in place, but it may be a reference
        let arr = match page.get(key) {
            Ok(Object::Array(a)) => Some(a),
            Ok(Object::Reference(id)) => doc.get_object(*id).ok().and_then(|o| o.as_array().ok()),
            _ => None,
        };
        if let Some(a) = arr {
            let nums: Vec<f64> = a
                .iter()
                .filter_map(|o| o.as_float().ok().map(f64::from).or_else(|| o.as_i64().ok().map(|i| i as f64)))
                .collect();
            if nums.len() == 4 {
                let (w, h) = ((nums[2] - nums[0]).abs(), (nums[3] - nums[1]).abs());
                if w > 0.0 && h > 0.0 {
                    return Some((w, h));
                }
            }
        }
    }
    None
}

/// The page each picture is shown on, as its long side in points. A picture used
/// on several pages takes the first; one no page refers to is left out and keeps
/// the fixed cap.
fn page_long_sides(doc: &Document) -> HashMap<ObjectId, (f64, f64, f64)> {
    let mut out: HashMap<ObjectId, (f64, f64, f64)> = HashMap::new();
    for (_number, page_id) in doc.get_pages() {
        let Some(page) = doc.get_object(page_id).ok().and_then(|o| o.as_dict().ok()) else { continue };
        let Some((w, h)) = page_box(doc, page) else { continue };
        let Some(res) = page.get(b"Resources").ok().and_then(|o| as_dict(doc, o)) else { continue };
        let Some(xo) = res.get(b"XObject").ok().and_then(|o| as_dict(doc, o)) else { continue };
        for (_name, obj) in xo.iter() {
            if let Object::Reference(id) = obj {
                out.entry(*id).or_insert((w.max(h), w, h));
            }
        }
    }
    out
}

pub fn compress(doc: &mut Document, level: Level) -> CompressReport {
    let s = level.settings();
    let mut report = CompressReport::default();

    // 1. images
    let ids: Vec<ObjectId> = doc.objects.keys().copied().collect();
    let mut replacements: BTreeMap<ObjectId, Stream> = BTreeMap::new();
    let page_sides = page_long_sides(doc);
    for id in &ids {
        if let Ok(Object::Stream(stream)) = doc.get_object(*id) {
            // the dpi means nothing without the page the picture is shown on
            let max_side = match page_sides.get(id) {
                Some(&(long_pt, _, _)) if long_pt > 0.0 => ((s.target_dpi * long_pt / 72.0).round() as u32).max(64),
                _ => s.max_side,
            };
            if let Some(smaller) = shrink_image(doc, stream, &s, max_side) {
                replacements.insert(*id, smaller);
            }
        }
    }
    report.images_shrunk = replacements.len();
    // A soft mask must match its image's size, so when an image is scaled
    // its mask is scaled to match.
    let mut masks: Vec<(ObjectId, usize, usize)> = Vec::new();
    for stream in replacements.values() {
        if let Ok(Object::Reference(mask)) = stream.dict.get(b"SMask") {
            let w = int(&stream.dict, b"Width").unwrap_or(0) as usize;
            let h = int(&stream.dict, b"Height").unwrap_or(0) as usize;
            masks.push((*mask, w, h));
        }
    }
    for (id, stream) in replacements {
        doc.objects.insert(id, Object::Stream(stream));
    }
    for (mask_id, nw, nh) in masks {
        let Ok(Object::Stream(mask)) = doc.get_object(mask_id) else { continue };
        let (Some(w), Some(h)) = (int(&mask.dict, b"Width"), int(&mask.dict, b"Height")) else { continue };
        let (w, h) = (w as usize, h as usize);
        if (w, h) == (nw, nh) || int(&mask.dict, b"BitsPerComponent").unwrap_or(8) != 8 {
            continue;
        }
        let Ok(pixels) = mask.decompressed_content() else { continue };
        if pixels.len() != w * h {
            continue;
        }
        let small = downscale(&pixels, w, h, 1, nw, nh);
        let mut dict = mask.dict.clone();
        dict.remove(b"DecodeParms");
        dict.remove(b"Filter");
        dict.set("Width", Object::Integer(nw as i64));
        dict.set("Height", Object::Integer(nh as i64));
        let mut stream = Stream::new(dict, small);
        let _ = stream.compress();
        doc.objects.insert(mask_id, Object::Stream(stream));
    }

    // 2. duplicates
    report.duplicates_merged = merge_duplicates(doc);

    // 3. uncompressed streams and leftovers
    for obj in doc.objects.values_mut() {
        if let Object::Stream(stream) = obj {
            if !stream.dict.has(b"Filter") && stream.content.len() > 64 && stream.allows_compression {
                let before = stream.content.len();
                if stream.compress().is_ok() && stream.content.len() < before {
                    report.streams_deflated += 1;
                }
            }
        }
    }
    doc.prune_objects();
    report
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn downscale_averages() {
        // a 2x2 checkerboard averaged to one grey pixel
        let px = [0, 255, 255, 0];
        assert_eq!(downscale(&px, 2, 2, 1, 1, 1), vec![128]);
    }

    #[test]
    fn ascii85_round_trip() {
        assert_eq!(ascii85(b"87cURD]j7BEbo80~>").unwrap(), b"Hello world!");
        assert_eq!(ascii_hex(b"48 65 6C6C6F>").unwrap(), b"Hello");
    }

    #[test]
    fn photo_detection() {
        let flat = vec![200u8; 300 * 300 * 3];
        assert!(!looks_like_photo(&flat, 3));
        let mut x: u32 = 2463534242;
        let noisy: Vec<u8> = (0..300 * 300 * 3)
            .map(|_| {
                x ^= x << 13;
                x ^= x >> 17;
                x ^= x << 5;
                (x >> 24) as u8
            })
            .collect();
        assert!(looks_like_photo(&noisy, 3));
        // a greyscale photo: a smooth ramp with a little noise, so nearly every
        // one of the 32 levels it can hold is there
        let grey: Vec<u8> = (0..300 * 300)
            .map(|i| {
                x ^= x << 13;
                x ^= x >> 17;
                x ^= x << 5;
                (((i / 300) * 255 / 300) as u8).wrapping_add((x >> 29) as u8)
            })
            .collect();
        assert!(looks_like_photo(&grey, 1), "a greyscale photo has to count as one");
        // a two-tone scan of text: paper and ink, and nothing in between
        let scan: Vec<u8> = (0..300 * 300).map(|i| if ((i / 3600) & 1) == 0 { 255 } else { 0 }).collect();
        assert!(!looks_like_photo(&scan, 1), "a two-tone scan is not a photo");
    }

    /// A scanned page of text, stored losslessly at 300 dpi: white paper, grey lines of "ink".
    fn scanned_page() -> Stream {
        let (w, h) = (2480usize, 3508usize);
        // paper is never quite even under a scanner: a little noise everywhere
        let mut x: u32 = 2463534242;
        let mut pixels: Vec<u8> = (0..w * h * 3)
            .map(|_| {
                x ^= x << 13;
                x ^= x >> 17;
                x ^= x << 5;
                240 + (x >> 29) as u8
            })
            .collect();
        for y in (300..h - 300).step_by(60) {
            for row in y..y + 14 {
                for x in 250..w - 250 {
                    if (x / 9 + row) % 5 != 0 {
                        let i = (row * w + x) * 3;
                        pixels[i..i + 3].copy_from_slice(&[40, 40, 48]);
                    }
                }
            }
        }
        let mut dict = Dictionary::new();
        dict.set("Type", Object::Name(b"XObject".to_vec()));
        dict.set("Subtype", Object::Name(b"Image".to_vec()));
        dict.set("Width", Object::Integer(w as i64));
        dict.set("Height", Object::Integer(h as i64));
        dict.set("ColorSpace", Object::Name(b"DeviceRGB".to_vec()));
        dict.set("BitsPerComponent", Object::Integer(8));
        let mut stream = Stream::new(dict, pixels);
        stream.compress().unwrap();
        stream
    }

    #[test]
    fn scanned_pages_become_jpegs() {
        let doc = Document::with_version("1.7");
        let scan = scanned_page();
        assert!(!looks_like_photo(&scan.decompressed_content().unwrap(), 3), "a page of text isn't a photo");
        for level in [Level::Light, Level::Balanced, Level::Strong] {
            // no page here, so the fixed cap stands in for the dpi one
            let settings = level.settings();
            let smaller = shrink_image(&doc, &scan, &settings, settings.max_side).expect("a big lossless scan is shrunk at every level");
            assert!(name_is(&smaller.dict, b"Filter", b"DCTDecode"));
            assert!(smaller.content.len() * 2 < scan.content.len(), "{level:?}: {} vs {}", smaller.content.len(), scan.content.len());
        }
    }

    /// A photo stored losslessly, the way a PNG in a Word or PowerPoint export
    /// is: noise, which is what makes a picture a photo to looks_like_photo.
    fn lossless_photo(w: usize, h: usize) -> Stream {
        let mut x: u32 = 123456789;
        let pixels: Vec<u8> = (0..w * h * 3)
            .map(|_| {
                x ^= x << 13;
                x ^= x >> 17;
                x ^= x << 5;
                (x >> 24) as u8
            })
            .collect();
        let mut dict = Dictionary::new();
        dict.set("Type", Object::Name(b"XObject".to_vec()));
        dict.set("Subtype", Object::Name(b"Image".to_vec()));
        dict.set("Width", Object::Integer(w as i64));
        dict.set("Height", Object::Integer(h as i64));
        dict.set("ColorSpace", Object::Name(b"DeviceRGB".to_vec()));
        dict.set("BitsPerComponent", Object::Integer(8));
        let mut stream = Stream::new(dict, pixels);
        stream.compress().unwrap();
        stream
    }

    /// The same photo as a JPEG, the way a camera or a scan stores one.
    fn jpeg_photo(w: usize, h: usize) -> Stream {
        let pixels = lossless_photo(w, h).decompressed_content().unwrap();
        let jpeg = encode_jpeg(&pixels, w, h, 3, 95).unwrap();
        let mut dict = Dictionary::new();
        dict.set("Type", Object::Name(b"XObject".to_vec()));
        dict.set("Subtype", Object::Name(b"Image".to_vec()));
        dict.set("Width", Object::Integer(w as i64));
        dict.set("Height", Object::Integer(h as i64));
        dict.set("ColorSpace", Object::Name(b"DeviceRGB".to_vec()));
        dict.set("BitsPerComponent", Object::Integer(8));
        dict.set("Filter", Object::Name(b"DCTDecode".to_vec()));
        Stream::new(dict, jpeg)
    }

    #[test]
    fn light_leaves_a_lossless_photo_as_it_is() {
        let doc = Document::with_version("1.7");
        // 2.24 megapixels: past the size where a lossless picture used to be
        // read as a scan and turned into a JPEG whatever it was
        let photo = lossless_photo(1600, 1400);
        let light = Level::Light.settings();
        assert!(shrink_image(&doc, &photo, &light, light.max_side).is_none(), "Light re-encoded a photo");
        // the levels that say they re-encode pictures still take it
        for level in [Level::Balanced, Level::Strong] {
            let settings = level.settings();
            let smaller = shrink_image(&doc, &photo, &settings, settings.max_side).expect("a level that re-encodes pictures leaves this one");
            assert!(name_is(&smaller.dict, b"Filter", b"DCTDecode"), "{level:?}");
        }
    }

    #[test]
    fn light_leaves_a_jpeg_photo_as_it_is() {
        let doc = Document::with_version("1.7");
        let photo = jpeg_photo(1600, 1400);
        let light = Level::Light.settings();
        // over the 300 dpi cap as well: a photo is not cut back at this level
        assert!(shrink_image(&doc, &photo, &light, 1000).is_none(), "Light re-encoded a JPEG photo");
        let balanced = Level::Balanced.settings();
        assert!(shrink_image(&doc, &photo, &balanced, 1000).is_some(), "a level that re-encodes pictures leaves this one");
    }

    #[test]
    fn small_flat_pictures_stay_lossless() {
        let doc = Document::with_version("1.7");
        let mut dict = Dictionary::new();
        dict.set("Subtype", Object::Name(b"Image".to_vec()));
        dict.set("Width", Object::Integer(400));
        dict.set("Height", Object::Integer(300));
        dict.set("ColorSpace", Object::Name(b"DeviceRGB".to_vec()));
        dict.set("BitsPerComponent", Object::Integer(8));
        let mut logo = Stream::new(dict, vec![30u8; 400 * 300 * 3]);
        logo.compress().unwrap();
        let settings = Level::Balanced.settings();
        assert!(shrink_image(&doc, &logo, &settings, settings.max_side).is_none());
    }
}
