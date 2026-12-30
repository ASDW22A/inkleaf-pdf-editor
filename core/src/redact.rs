// SPDX-License-Identifier: GPL-3.0-or-later
//! Removes glyphs that fall inside given rectangles from a page's content
//! stream, without disturbing anything else on the page.
//!
//! The idea is the same one Acrobat's redaction uses: replay the content
//! stream with a minimal graphics/text state machine, work out where each
//! glyph lands in user space, and when a redaction box covers any part of a
//! glyph, drop it from the string and put a positioning adjustment in its
//! place so the glyphs after it don't shift.
//!
//! Touching is enough, not swallowing: a box has to cover part of the glyph,
//! not its middle. People drag a band over a line by eye and land a little
//! short of the top or the bottom of it most of the time, and a word left
//! alive under the black box is the one thing a redaction must never do.

use crate::fonts::FontMetrics;
use crate::lexer::{parse_ops, Op, Operand};
use lopdf::ObjectId;
use std::collections::{HashMap, HashSet};

/// A box in PDF user space (y up). Corners can come in any order.
#[derive(Debug, Clone, Copy, serde::Deserialize)]
pub struct Rect {
    pub x0: f64,
    pub y0: f64,
    pub x1: f64,
    pub y1: f64,
}

/// How far above the baseline a glyph can reach, in ems. Caps stop at about
/// 0.72 and the tallest ascenders just past 0.75.
const GLYPH_TOP: f64 = 0.75;
/// How far below the baseline a glyph can reach, in ems: descenders.
const GLYPH_BOTTOM: f64 = -0.22;
/// How much of a glyph a box has to cover for the glyph to count as under it.
/// Glyphs sit edge to edge, so a box that stops exactly on the boundary
/// between two of them has covered neither, and a hair of slack keeps a
/// covered glyph's neighbours.
const EDGE: f64 = 1e-3;

impl Rect {
    fn contains(&self, x: f64, y: f64) -> bool {
        let (lx, hx) = if self.x0 < self.x1 { (self.x0, self.x1) } else { (self.x1, self.x0) };
        let (ly, hy) = if self.y0 < self.y1 { (self.y0, self.y1) } else { (self.y1, self.y0) };
        x >= lx && x <= hx && y >= ly && y <= hy
    }

    /// True when the box touches the given area (edges included).
    pub fn overlaps(&self, area: [f64; 4]) -> bool {
        let (lx, hx) = (self.x0.min(self.x1), self.x0.max(self.x1));
        let (ly, hy) = (self.y0.min(self.y1), self.y0.max(self.y1));
        area[0] <= hx && area[2] >= lx && area[1] <= hy && area[3] >= ly
    }

    pub fn contains_point(&self, x: f64, y: f64) -> bool {
        self.contains(x, y)
    }

    /// True when the box covers all of `area`, edges included: a picture the
    /// box takes out whole, with no rim of it left outside the box.
    pub fn covers_all(&self, area: [f64; 4]) -> bool {
        let (lx, hx) = (self.x0.min(self.x1), self.x0.max(self.x1));
        let (ly, hy) = (self.y0.min(self.y1), self.y0.max(self.y1));
        let (al, ab, ar, at) = (area[0].min(area[2]), area[1].min(area[3]), area[0].max(area[2]), area[1].max(area[3]));
        lx <= al + EDGE && ly <= ab + EDGE && hx >= ar - EDGE && hy >= at - EDGE
    }

    /// True when the box covers part of `area` (a glyph's own box), by more
    /// than a hair. Touching an edge alone covers nothing.
    pub fn covers(&self, area: [f64; 4]) -> bool {
        let (lx, hx) = (self.x0.min(self.x1), self.x0.max(self.x1));
        let (ly, hy) = (self.y0.min(self.y1), self.y0.max(self.y1));
        let (al, ab, ar, at) = (area[0].min(area[2]), area[1].min(area[3]), area[0].max(area[2]), area[1].max(area[3]));
        (hx.min(ar) - lx.max(al)) > EDGE && (hy.min(at) - ly.max(ab)) > EDGE
    }
}

pub type Matrix = [f64; 6];
pub const IDENTITY: Matrix = [1.0, 0.0, 0.0, 1.0, 0.0, 0.0];

/// `a` then `b`, using PDF's row-vector convention.
pub fn mul(a: &Matrix, b: &Matrix) -> Matrix {
    [
        a[0] * b[0] + a[1] * b[2],
        a[0] * b[1] + a[1] * b[3],
        a[2] * b[0] + a[3] * b[2],
        a[2] * b[1] + a[3] * b[3],
        a[4] * b[0] + a[5] * b[2] + b[4],
        a[4] * b[1] + a[5] * b[3] + b[5],
    ]
}

pub fn apply(m: &Matrix, x: f64, y: f64) -> (f64, f64) {
    (x * m[0] + y * m[2] + m[4], x * m[1] + y * m[3] + m[5])
}

#[derive(Clone)]
struct GraphicsState {
    ctm: Matrix,
    char_spacing: f64,
    word_spacing: f64,
    h_scale: f64,
    leading: f64,
    font: Option<Vec<u8>>,
    font_size: f64,
    rise: f64,
}

impl Default for GraphicsState {
    fn default() -> Self {
        GraphicsState {
            ctm: IDENTITY,
            char_spacing: 0.0,
            word_spacing: 0.0,
            h_scale: 1.0,
            leading: 0.0,
            font: None,
            font_size: 0.0,
            rise: 0.0,
        }
    }
}

/// The area a matrix maps the given box onto, as [left, bottom, right, top].
pub fn bounds(m: &Matrix, x0: f64, y0: f64, x1: f64, y1: f64) -> [f64; 4] {
    let corners = [apply(m, x0, y0), apply(m, x1, y0), apply(m, x0, y1), apply(m, x1, y1)];
    let mut b = [f64::MAX, f64::MAX, f64::MIN, f64::MIN];
    for (x, y) in corners {
        b[0] = b[0].min(x);
        b[1] = b[1].min(y);
        b[2] = b[2].max(x);
        b[3] = b[3].max(y);
    }
    b
}

/// A picture that should be drawn somewhere else, with its own bytes left
/// exactly as they are: `box4` is where it sits now (page space, as
/// `[left, bottom, right, top]`), `matrix` where its unit square should land.
#[derive(Clone, Debug, serde::Deserialize)]
pub struct Placement {
    #[serde(rename = "box")]
    pub box4: [f64; 4],
    pub matrix: Matrix,
}

/// A painted path to draw somewhere else, with its own operators left exactly
/// as they are: `box4` is where it is now (page space, `[left, bottom, right,
/// top]`) and `dx`/`dy` how far it moves.
#[derive(Clone, Debug, serde::Deserialize)]
pub struct ShapeMove {
    #[serde(rename = "box")]
    pub box4: [f64; 4],
    pub dx: f64,
    pub dy: f64,
}

/// `m` undone, so a matrix can be stated in the space it is drawn into.
pub fn invert(m: &Matrix) -> Option<Matrix> {
    let det = m[0] * m[3] - m[1] * m[2];
    if !det.is_finite() || det.abs() < 1e-9 {
        return None;
    }
    let (a, b, c, d) = (m[3] / det, -m[1] / det, -m[2] / det, m[0] / det);
    Some([a, b, c, d, -(m[4] * a + m[5] * c), -(m[4] * b + m[5] * d)])
}

/// A device-space rectangle, expressed in the space the path's points are given
/// in: (x, y, width, height) for a `re`.
fn space_rect(inv: &Matrix, x0: f64, y0: f64, x1: f64, y1: f64) -> (f64, f64, f64, f64) {
    let (ax, ay) = apply(inv, x0, y0);
    let (bx, by) = apply(inv, x1, y1);
    let (lx, hx) = (ax.min(bx), ax.max(bx));
    let (ly, hy) = (ay.min(by), ay.max(by));
    (lx, ly, hx - lx, hy - ly)
}

/// `[left, bottom, right, top]`, however the corners were given.
pub fn normalised(b: [f64; 4]) -> [f64; 4] {
    [b[0].min(b[2]), b[1].min(b[3]), b[0].max(b[2]), b[1].max(b[3])]
}

/// How far a picked object's box may differ from the box the stream's own
/// points give it. The picker measures through the renderer, the stream through
/// its own operators, so the two never agree to the last digit.
const OBJECT_TOLERANCE: f64 = 2.0;

/// Two areas describing the same place, give or take rounding.
fn same_area(a: [f64; 4], b: [f64; 4], tolerance: f64) -> bool {
    let (a, b) = (normalised(a), normalised(b));
    (0..4).all(|i| (a[i] - b[i]).abs() <= tolerance)
}

/// Whether a path's area lies inside the box picked for it. What he sees as one
/// object is often more than one path: the band on page 110 is a tall rectangle
/// with a shorter one of the same colour drawn inside its top, so taking out
/// only the path whose box matched left the page looking untouched, and moving
/// only that one left the other behind and looked like a copy. Everything drawn
/// inside the picked box goes with it - pictures are not paths, so they are not
/// touched here.
fn inside(area: [f64; 4], box4: [f64; 4], tolerance: f64) -> bool {
    let (a, b) = (normalised(area), normalised(box4));
    a[0] >= b[0] - tolerance && a[1] >= b[1] - tolerance && a[2] <= b[2] + tolerance && a[3] <= b[3] + tolerance
}

/// How far apart two areas have to be before they count as two places. The
/// survey and the walk work the area out from the same drawing, so they agree
/// to the last bit; this is slack for a picture drawn through a matrix that
/// says the same place in different numbers.
const SAME_PLACE: f64 = 2.0;

/// The picture a move means: the object the page draws at that box, and the
/// place it is drawn at, both in page space. Worked out once per page before
/// any stream is walked (redact_doc::picture_targets), so a drawing is matched
/// to a move by what it draws rather than by how close its box happens to be
/// to the one the editor sent.
#[derive(Clone, Copy, Debug)]
pub struct PictureTarget {
    pub object: ObjectId,
    pub area: [f64; 4],
}

/// The extra work one pass over a stream can do besides taking text out.
pub struct StreamEdits<'a> {
    /// `Do` calls (by their order in the stream) that should draw something else.
    pub renames: &'a HashMap<usize, Vec<u8>>,
    /// The picture object each resource name in this stream stands for: what a
    /// placement is matched against, so only a picture is ever moved.
    pub image_objects: &'a HashMap<Vec<u8>, ObjectId>,
    pub placements: &'a [Placement],
    /// What each placement means, in the same order (see `PictureTarget`).
    pub targets: &'a [Option<PictureTarget>],
    /// One flag per placement, set when it was applied.
    pub used: &'a mut Vec<bool>,
    /// The (picture, place) pairs already taken out of a stream: a second
    /// drawing of the same picture at the same place goes with the first.
    pub moved: &'a mut Vec<(ObjectId, [f64; 4])>,
    /// Boxes that take a picture out whole: a picture they cover entirely is
    /// not drawn at all, so the page beneath it shows through (the box a
    /// deleted or replaced picture carries, see exporter.ts).
    pub drop_pictures: &'a [Rect],
    /// Boxes that take one painted path out and nothing else: the object the
    /// Edit object tool picked, which may sit over words and other shapes that
    /// have to stay (exporter.ts, `objects`).
    pub objects: &'a [Rect],
    /// Painted paths to draw somewhere else: a picked shape he moved. The path
    /// keeps its own operators and only gains a translation round it.
    pub shape_moves: &'a [ShapeMove],
    /// Boxes that take words out and nothing else: a picked text object. The
    /// shapes they cross stay whole, or a title taken off a band would leave a
    /// hole cut out of the band (exporter.ts, `textObjects`).
    pub text_objects: &'a [Rect],
}

#[derive(Debug, Default, Clone, serde::Serialize)]
pub struct StreamReport {
    pub removed_glyphs: usize,
    pub skipped_fonts: Vec<String>,
    /// Inline pictures (BI ... EI) that sat under a box and were taken out.
    pub removed_inline_images: usize,
    /// Painted paths a box took out, and paths a box cut down to its outside.
    pub removed_paths: usize,
    /// Painted paths drawn somewhere else, the same path translated.
    pub moved_paths: usize,
    pub clipped_paths: usize,
    /// Fonts we can't measure that have text which may sit under a box.
    /// That text can't be removed safely, so the caller has to stop.
    pub unsure_fonts: Vec<String>,
    /// Every `Do` in the stream: the resource name and the matrix it was drawn with.
    #[serde(skip)]
    pub drawn: Vec<(Vec<u8>, Matrix)>,
    /// Marked-content ids whose text lost glyphs, so their tags' alt text can go too.
    #[serde(skip)]
    pub touched_mcids: Vec<i64>,
    /// Pictures a box took out whole: the `Do` was dropped, and the page
    /// beneath them is what the page shows.
    pub dropped_pictures: usize,
    /// Their resource names, so the picture's bytes can leave the file with
    /// the drawing that showed them.
    #[serde(skip)]
    pub dropped_names: Vec<Vec<u8>>,
    /// Pictures drawn somewhere else, from a placement.
    pub placed: usize,
    /// Pictures taken out of the place they were drawn and left for the page
    /// to draw again at the top of its content: the `Do`'s order in the stream,
    /// the resource name to lift and the matrix to draw it through, in page
    /// space.
    #[serde(skip)]
    pub lifted: Vec<(usize, Vec<u8>, Matrix)>,
    /// `q`s the stream left open. A layer added after the stream has to close
    /// them, or it inherits whatever clip was in force where the stream ended.
    #[serde(skip)]
    pub unclosed_saves: usize,
}

/// One open marked-content section (BMC/BDC ... EMC).
struct Marked {
    op: usize,
    tag: Vec<u8>,
    mcid: Option<i64>,
    /// It carries a spoken or copied version of its text (ActualText, Alt, E).
    has_text_copy: bool,
    touched: bool,
}

enum Piece {
    Glyphs(Vec<u8>),
    Shift(f64),
}

struct Redactor<'a> {
    fonts: &'a HashMap<Vec<u8>, FontMetrics>,
    rects: &'a [Rect],
    gs: GraphicsState,
    stack: Vec<GraphicsState>,
    tm: Matrix,
    tlm: Matrix,
    report: StreamReport,
    warned: HashSet<Vec<u8>>,
    marked: Vec<Marked>,
    /// The `Do` calls to rename, the pictures to move, and which of them are done.
    edits: StreamEdits<'a>,
    /// BDC ops whose copy of the text has to be dropped, with what to write instead.
    rewrite_marks: Vec<(usize, Vec<u8>)>,
    /// The box of the path being built, in device space, and the op it began at
    /// with its own bytes, so a clip can be put in front of it.
    path: Option<[f64; 4]>,
    path_start: Option<(usize, Vec<u8>)>,
    /// The transform the path's points were given in.
    path_ctm: Matrix,
    /// Boxes that take one painted path out and nothing else.
    objects: &'a [Rect],
    /// Every box a glyph is taken out by: the redaction boxes and the picked
    /// text objects. Paths are only ever cut by the redaction boxes.
    glyphs: Vec<Rect>,
    /// Painted paths to draw somewhere else.
    shape_moves: &'a [ShapeMove],
}

impl<'a> Redactor<'a> {
    fn new(fonts: &'a HashMap<Vec<u8>, FontMetrics>, rects: &'a [Rect], ctm: Matrix, edits: StreamEdits<'a>) -> Self {
        let gs = GraphicsState { ctm, ..Default::default() };
        let objects = edits.objects;
        let shape_moves = edits.shape_moves;
        let mut glyphs: Vec<Rect> = rects.to_vec();
        glyphs.extend_from_slice(edits.text_objects);
        Redactor {
            fonts,
            rects,
            gs,
            stack: Vec::new(),
            tm: IDENTITY,
            tlm: IDENTITY,
            report: StreamReport::default(),
            warned: HashSet::new(),
            marked: Vec::new(),
            edits,
            rewrite_marks: Vec::new(),
            path: None,
            path_start: None,
            path_ctm: IDENTITY,
            objects,
            glyphs,
            shape_moves,
        }
    }

    fn move_line(&mut self, tx: f64, ty: f64) {
        self.tlm = mul(&[1.0, 0.0, 0.0, 1.0, tx, ty], &self.tlm);
        self.tm = self.tlm;
    }

    fn advance(&mut self, tx: f64) {
        self.tm = mul(&[1.0, 0.0, 0.0, 1.0, tx, 0.0], &self.tm);
    }

    fn current_font(&mut self) -> Option<&'a FontMetrics> {
        let name = self.gs.font.clone()?;
        let Some(metrics) = self.fonts.get(&name) else {
            if self.warned.insert(name.clone()) {
                self.report.skipped_fonts.push(format!("{} (not found)", String::from_utf8_lossy(&name)));
            }
            return None;
        };
        if let Some(reason) = &metrics.unsupported {
            if self.warned.insert(name.clone()) {
                self.report
                    .skipped_fonts
                    .push(format!("{} ({})", String::from_utf8_lossy(&name), reason));
            }
            return None;
        }
        Some(metrics)
    }

    /// Walks one string or TJ array, advancing the text matrix as a viewer
    /// would. Returns the rewritten pieces, or None when nothing was removed
    /// (so the caller can leave the original bytes alone).
    fn show(&mut self, items: &[Operand]) -> Option<Vec<Piece>> {
        let fs = self.gs.font_size;
        let th = self.gs.h_scale;
        let font = self.current_font();

        // Without a usable font we can't place glyphs, so the text has to stay.
        // That's only all right when it's clearly nowhere near a box.
        let Some(font) = font.filter(|_| fs != 0.0 && th != 0.0) else {
            self.check_unplaceable(items);
            return None;
        };

        let mut pieces: Vec<Piece> = Vec::new();
        let mut removed_any = false;

        for item in items {
            match item {
                Operand::Number(n) => {
                    self.advance(-n / 1000.0 * fs * th);
                    push_shift(&mut pieces, *n);
                }
                Operand::Str(bytes) => {
                    for (code, raw) in font.codes(bytes) {
                        let w0 = font.width_of(code) * font.scale;
                        let word = if font.code_bytes == 1 && code == 32 { self.gs.word_spacing } else { 0.0 };
                        let tx = (w0 * fs + self.gs.char_spacing + word) * th;

                        let trm = mul(
                            &[fs * th, 0.0, 0.0, fs, 0.0, self.gs.rise],
                            &mul(&self.tm, &self.gs.ctm),
                        );
                        // the glyph's own box: its advance across, and the
                        // ink it can reach above and below the baseline
                        let area = bounds(&trm, 0.0, GLYPH_BOTTOM, w0, GLYPH_TOP);
                        let hit = self.glyphs.iter().any(|r| r.covers(area));

                        if hit {
                            removed_any = true;
                            for m in &mut self.marked {
                                m.touched = true;
                            }
                            self.report.removed_glyphs += 1;
                            push_shift(&mut pieces, -tx * 1000.0 / (fs * th));
                        } else {
                            match pieces.last_mut() {
                                Some(Piece::Glyphs(g)) => g.extend_from_slice(&raw),
                                _ => pieces.push(Piece::Glyphs(raw)),
                            }
                        }
                        self.advance(tx);
                    }
                }
                _ => {}
            }
        }

        removed_any.then_some(pieces)
    }

    /// Text we can't place glyph by glyph. Each code takes at most about an
    /// em in any direction (vertical writing goes down, not across), so the
    /// area around the start point, one em per byte each way, is sure to hold
    /// it. If that area touches a box, the text might be under it.
    fn check_unplaceable(&mut self, items: &[Operand]) {
        let bytes: usize = items.iter().map(|i| if let Operand::Str(s) = i { s.len() } else { 0 }).sum();
        if bytes == 0 {
            return;
        }
        let reach = bytes as f64 + 1.0;
        let trm = mul(
            &[self.gs.font_size * self.gs.h_scale, 0.0, 0.0, self.gs.font_size, 0.0, self.gs.rise],
            &mul(&self.tm, &self.gs.ctm),
        );
        let area = bounds(&trm, -reach, -reach, reach, reach);
        if self.glyphs.iter().any(|r| r.overlaps(area)) {
            let name = self.gs.font.clone().unwrap_or_default();
            let label = String::from_utf8_lossy(&name).into_owned();
            let reason = self.fonts.get(&name).and_then(|f| f.unsupported.clone()).unwrap_or_else(|| "not found".into());
            let entry = format!("{label} ({reason})");
            if !self.report.unsure_fonts.contains(&entry) {
                self.report.unsure_fonts.push(entry);
            }
        }
    }

    /// Records one point of the path being built, in device space.
    fn path_point(&mut self, x: f64, y: f64, index: usize, data: &[u8], op: &Op) {
        let (dx, dy) = apply(&self.gs.ctm, x, y);
        match &mut self.path {
            Some(b) => {
                b[0] = b[0].min(dx);
                b[1] = b[1].min(dy);
                b[2] = b[2].max(dx);
                b[3] = b[3].max(dy);
            }
            None => {
                self.path = Some([dx, dy, dx, dy]);
                self.path_ctm = self.gs.ctm;
                self.path_start = Some((index, data[op.start..op.end].to_vec()));
            }
        }
    }

    /// A painted path: dropped when a box covers it, and cut down to the
    /// outside of the box when a box crosses it. Words and pictures keep their
    /// own rules; this is the third kind of thing a page is made of.
    fn paint_path(&mut self, op: &Op, data: &[u8]) -> Option<Vec<u8>> {
        let area = self.path.take()?;
        let start = self.path_start.take();
        if matches!(op.operator.as_str(), "n") {
            return None;
        }
        if area[2] - area[0] <= 0.0 || area[3] - area[1] <= 0.0 {
            return None;
        }
        // A shape he moved is the same path, drawn somewhere else: its own
        // operators stay exactly as they are, with a translation put round them,
        // so the colour, the edges and the file keep what they had.
        if let Some(mv) = self.shape_moves.iter().find(|m| inside(area, m.box4, OBJECT_TOLERANCE)) {
            let inv = invert(&self.path_ctm)?;
            // the shift as the path's own points see it: a vector takes the
            // linear part only, never the translation
            let (px, py) = (inv[0] * mv.dx + inv[2] * mv.dy, inv[1] * mv.dx + inv[3] * mv.dy);
            let (index, first) = start?;
            let prefix = format!("q\n1 0 0 1 {px} {py} cm\n");
            self.rewrite_marks.push((index, [prefix.as_bytes(), first.as_slice()].concat()));
            self.report.moved_paths += 1;
            let mut out = data[op.start..op.end].to_vec();
            out.extend_from_slice(b"\nQ");
            return Some(out);
        }
        // A picked object goes whole, and only that one: the path whose own
        // box is the one picked, however much else is drawn inside it. This is
        // what lets the band above "Reconnect" go and leave the title, which is
        // its own text object printed on top of it.
        if self.objects.iter().any(|o| inside(area, [o.x0, o.y0, o.x1, o.y1], OBJECT_TOLERANCE)) {
            self.report.removed_paths += 1;
            return Some(b"n".to_vec());
        }
        if self.rects.iter().any(|r| r.covers_all(area)) {
            self.report.removed_paths += 1;
            return Some(b"n".to_vec());
        }
        // Every box that crosses the shape has to be cut out, not just the
        // first one: a delete that overlaps a picture is cut into pieces around
        // it, and taking only the first piece out left the rest of the shape
        // painted (the band on page 110 kept its right-hand end and the strip
        // above the photo).
        let cuts: Vec<Rect> = self.rects.iter().filter(|r| r.covers(area)).copied().collect();
        if cuts.is_empty() {
            return None;
        }
        // The shape is drawn again with everything inside the boxes clipped
        // away. A single rectangle would keep exactly what has to go, so the
        // clip is the page less each box: one subpath for the page and one per
        // box, under the even-odd rule. It goes in the path's own space, in
        // front of the op that began the path.
        let inv = invert(&self.path_ctm)?;
        let page = space_rect(&inv, -1.0e5, -1.0e5, 1.0e5, 1.0e5);
        let (index, first) = start?;
        let mut clip = format!("q\n{} {} {} {} re\n", page.0, page.1, page.2, page.3);
        for cut in &cuts {
            let hole = space_rect(&inv, cut.x0.min(cut.x1), cut.y0.min(cut.y1), cut.x0.max(cut.x1), cut.y0.max(cut.y1));
            clip.push_str(&format!("{} {} {} {} re\n", hole.0, hole.1, hole.2, hole.3));
        }
        clip.push_str("W* n\n");
        self.rewrite_marks.push((index, [clip.as_bytes(), first.as_slice()].concat()));
        self.report.clipped_paths += 1;
        let mut out = data[op.start..op.end].to_vec();
        out.extend_from_slice(b"\nQ");
        Some(out)
    }

    /// Returns replacement bytes for `op`, or None to keep it as-is.
    fn process(&mut self, index: usize, op: &Op, data: &[u8]) -> Option<Vec<u8>> {
        let nums: Vec<f64> = op.operands.iter().filter_map(Operand::num).collect();
        let n = |i: usize| nums.get(i).copied().unwrap_or(0.0);

        match op.operator.as_str() {
            "q" => self.stack.push(self.gs.clone()),
            "Q" => {
                if let Some(gs) = self.stack.pop() {
                    self.gs = gs;
                }
            }
            "cm" if nums.len() == 6 => {
                let m = [n(0), n(1), n(2), n(3), n(4), n(5)];
                self.gs.ctm = mul(&m, &self.gs.ctm);
            }
            "BT" => {
                self.tm = IDENTITY;
                self.tlm = IDENTITY;
            }
            "Tc" => self.gs.char_spacing = n(0),
            "Tw" => self.gs.word_spacing = n(0),
            "Tz" => self.gs.h_scale = n(0) / 100.0,
            "TL" => self.gs.leading = n(0),
            "Ts" => self.gs.rise = n(0),
            "Tf" => {
                if let Some(Operand::Name(name)) = op.operands.first() {
                    self.gs.font = Some(name.clone());
                }
                self.gs.font_size = nums.last().copied().unwrap_or(0.0);
            }
            "Td" => self.move_line(n(0), n(1)),
            "TD" => {
                self.gs.leading = -n(1);
                self.move_line(n(0), n(1));
            }
            "Tm" if nums.len() == 6 => {
                self.tlm = [n(0), n(1), n(2), n(3), n(4), n(5)];
                self.tm = self.tlm;
            }
            "T*" => self.move_line(0.0, -self.gs.leading),
            // A path being built: its points, through the transform they are
            // given in. A painted shape has to be removable like any other
            // object, and the words and pictures rules below never see it.
            "m" | "l" if nums.len() >= 2 => self.path_point(n(nums.len() - 2), n(nums.len() - 1), index, data, op),
            "c" if nums.len() >= 6 => {
                self.path_point(n(0), n(1), index, data, op);
                self.path_point(n(2), n(3), index, data, op);
                self.path_point(n(4), n(5), index, data, op);
            }
            "v" | "y" if nums.len() >= 4 => {
                self.path_point(n(0), n(1), index, data, op);
                self.path_point(n(2), n(3), index, data, op);
            }
            "re" if nums.len() >= 4 => {
                let (x, y, w, h) = (n(0), n(1), n(2), n(3));
                self.path_point(x, y, index, data, op);
                self.path_point(x + w, y, index, data, op);
                self.path_point(x, y + h, index, data, op);
                self.path_point(x + w, y + h, index, data, op);
            }
            // the path is painted (or ended): what a box does to it happens here
            "S" | "s" | "f" | "F" | "f*" | "B" | "B*" | "b" | "b*" | "n" => return self.paint_path(op, data),
            "Do" => {
                let Operand::Name(name) = op.operands.first()?.clone() else { return None };
                // A box that takes a picture out whole drops the drawing: what
                // is under the picture is what the page showed there, and
                // blanking its pixels would leave a black rectangle on a page
                // that is not black.
                if !self.edits.drop_pictures.is_empty() {
                    let area = bounds(&self.gs.ctm, 0.0, 0.0, 1.0, 1.0);
                    if self.edits.drop_pictures.iter().any(|b| b.covers_all(area)) {
                        self.report.dropped_pictures += 1;
                        self.report.dropped_names.push(name.clone());
                        return Some(Vec::new());
                    }
                }
                let nth = self.report.drawn.len();
                self.report.drawn.push((name.clone(), self.gs.ctm));
                let renamed = self.edits.renames.get(&nth).cloned();
                let area = bounds(&self.gs.ctm, 0.0, 0.0, 1.0, 1.0);
                // The picture this drawing shows, if it shows one. Matching on
                // that, and not on the box alone, is what keeps a picture the
                // page draws twice in one place whole: the second drawing is
                // the same picture, so it goes with the first instead of being
                // left behind.
                let object = self.edits.image_objects.get(&name).copied();
                let mine = object.and_then(|object| {
                    self.edits
                        .targets
                        .iter()
                        .enumerate()
                        .find(|(i, t)| {
                            !self.edits.used[*i]
                                && t.is_some_and(|t| t.object == object && same_area(t.area, area, SAME_PLACE))
                        })
                        .and_then(|(i, t)| t.map(|t| (i, t.area)))
                });
                // A second drawing of a picture already taken out of this very
                // place: it goes too, and nothing is drawn twice.
                let twin = object.is_some_and(|object| {
                    self.edits.moved.iter().any(|(moved, at)| *moved == object && same_area(*at, area, SAME_PLACE))
                });
                // A picture the user moved: its bytes stay as they are, but it
                // is not drawn here any more. The page draws it again at the
                // top of its own content (see redact_doc::lift_pictures), so
                // the place it came from keeps nothing of it, and no clip path
                // or later drawing on the page reaches the moved copy.
                if object.is_some() {
                    if let Some((i, at)) = mine {
                        let matrix = self.edits.placements[i].matrix;
                        self.edits.used[i] = true;
                        if let Some(object) = object {
                            self.edits.moved.push((object, at));
                        }
                        self.report.placed += 1;
                        // A picture that is being taken out anyway (a replace,
                        // a delete: the box round it is blanked) is not lifted:
                        // the cleaned copy is drawn where the placement puts it,
                        // which is what a replace has always done, and nothing
                        // of the old picture is left to draw a second time.
                        if let Some(fresh) = renamed.clone() {
                            let mut out = Vec::new();
                            if let Some(back) = invert(&self.gs.ctm) {
                                out.extend_from_slice(b"q ");
                                out.extend_from_slice(fmt_matrix(&mul(&matrix, &back)).as_bytes());
                                out.extend_from_slice(b" cm ");
                            }
                            out.push(b'/');
                            out.extend(fresh.iter().flat_map(|&c| name_byte(c)));
                            out.extend_from_slice(b" Do");
                            if invert(&self.gs.ctm).is_some() {
                                out.extend_from_slice(b" Q");
                            }
                            return Some(out);
                        }
                        self.report.lifted.push((nth, name.clone(), matrix));
                        return Some(Vec::new());
                    }
                    if twin {
                        return Some(Vec::new());
                    }
                }
                let fresh = renamed?;
                let mut out = Vec::new();
                out.push(b'/');
                out.extend(fresh.iter().flat_map(|&c| name_byte(c)));
                out.extend_from_slice(b" Do");
                return Some(out);
            }
            "BI" => {
                // an inline picture fills the unit square of the current matrix
                let area = bounds(&self.gs.ctm, 0.0, 0.0, 1.0, 1.0);
                if self.rects.iter().any(|r| r.overlaps(area)) {
                    self.report.removed_inline_images += 1;
                    return Some(Vec::new());
                }
            }
            "BMC" | "BDC" => {
                let tag = match op.operands.first() {
                    Some(Operand::Name(n)) => n.clone(),
                    _ => b"Span".to_vec(),
                };
                let raw = &data[op.start..op.end];
                self.marked.push(Marked {
                    op: index,
                    tag,
                    mcid: find_mcid(raw),
                    has_text_copy: op.operator == "BDC" && has_text_copy(raw),
                    touched: false,
                });
            }
            "EMC" => {
                if let Some(m) = self.marked.pop() {
                    if m.touched {
                        if let Some(id) = m.mcid {
                            self.report.touched_mcids.push(id);
                        }
                        if m.has_text_copy {
                            // keep the tag and its id, lose the words
                            let mut out = Vec::new();
                            out.push(b'/');
                            out.extend(m.tag.iter().flat_map(|&c| name_byte(c)));
                            match m.mcid {
                                Some(id) => out.extend_from_slice(format!(" <</MCID {id}>> BDC").as_bytes()),
                                None => out.extend_from_slice(b" BMC"),
                            }
                            self.rewrite_marks.push((m.op, out));
                        }
                    }
                }
            }
            "Tj" => {
                let s = op.operands.first()?.clone();
                let pieces = self.show(&[s])?;
                return Some(encode_tj(&pieces, ""));
            }
            "TJ" => {
                let Some(Operand::Array(items)) = op.operands.first() else { return None };
                let items = items.clone();
                let pieces = self.show(&items)?;
                return Some(encode_tj(&pieces, ""));
            }
            "'" => {
                self.move_line(0.0, -self.gs.leading);
                let s = op.operands.first()?.clone();
                let pieces = self.show(&[s])?;
                return Some(encode_tj(&pieces, "T* "));
            }
            "\"" => {
                // aw ac string "
                self.gs.word_spacing = n(0);
                self.gs.char_spacing = n(1);
                self.move_line(0.0, -self.gs.leading);
                let s = op.operands.last()?.clone();
                let pieces = self.show(&[s])?;
                let prefix = format!("{} Tw {} Tc T* ", fmt_num(n(0)), fmt_num(n(1)));
                return Some(encode_tj(&pieces, &prefix));
            }
            _ => {}
        }
        None
    }
}

/// The MCID in a BDC's property list, if it has one written inline.
fn find_mcid(raw: &[u8]) -> Option<i64> {
    let at = raw.windows(5).position(|w| w == b"/MCID")? + 5;
    let digits: String = raw[at..]
        .iter()
        .skip_while(|c| c.is_ascii_whitespace())
        .take_while(|c| c.is_ascii_digit())
        .map(|&c| c as char)
        .collect();
    digits.parse().ok()
}

/// Whether a BDC's property list holds a copy of its text.
fn has_text_copy(raw: &[u8]) -> bool {
    [&b"/ActualText"[..], b"/Alt", b"/E"].iter().any(|key| {
        raw.windows(key.len()).enumerate().any(|(i, w)| {
            w == *key && raw.get(i + key.len()).is_some_and(|c| c.is_ascii_whitespace() || *c == b'(' || *c == b'<')
        })
    })
}

/// One byte of a name, escaped if it needs to be.
fn name_byte(c: u8) -> Vec<u8> {
    if c.is_ascii_alphanumeric() || b"-_.".contains(&c) {
        vec![c]
    } else {
        format!("#{c:02X}").into_bytes()
    }
}

fn push_shift(pieces: &mut Vec<Piece>, amount: f64) {
    if let Some(Piece::Shift(prev)) = pieces.last_mut() {
        *prev += amount;
    } else {
        pieces.push(Piece::Shift(amount));
    }
}

pub fn fmt_matrix(m: &Matrix) -> String {
    m.iter().map(|v| fmt_num(*v)).collect::<Vec<_>>().join(" ")
}

fn fmt_num(n: f64) -> String {
    if n.fract() == 0.0 && n.abs() < 1e9 {
        format!("{}", n as i64)
    } else {
        let s = format!("{:.4}", n);
        s.trim_end_matches('0').trim_end_matches('.').to_string()
    }
}

fn encode_tj(pieces: &[Piece], prefix: &str) -> Vec<u8> {
    let mut out = String::from(prefix);
    out.push('[');
    for piece in pieces {
        match piece {
            Piece::Glyphs(bytes) => {
                out.push('<');
                for b in bytes {
                    out.push_str(&format!("{:02X}", b));
                }
                out.push('>');
            }
            Piece::Shift(amount) => {
                if amount.abs() > 1e-6 {
                    out.push(' ');
                    out.push_str(&fmt_num(*amount));
                    out.push(' ');
                }
            }
        }
    }
    out.push_str("] TJ");
    out.into_bytes()
}

/// Rewrites a decoded content stream, dropping glyphs inside `rects`.
/// `ctm` is the matrix the stream starts with (identity for page content).
pub fn redact_stream(
    data: &[u8],
    fonts: &HashMap<Vec<u8>, FontMetrics>,
    rects: &[Rect],
    ctm: Matrix,
) -> (Vec<u8>, StreamReport) {
    redact_stream_with(data, fonts, rects, ctm, &HashMap::new())
}

/// Like `redact_stream`, and also points the n-th `Do` at another resource
/// name, for drawings that got a cleaned copy of their own.
pub fn redact_stream_with(
    data: &[u8],
    fonts: &HashMap<Vec<u8>, FontMetrics>,
    rects: &[Rect],
    ctm: Matrix,
    renames: &HashMap<usize, Vec<u8>>,
) -> (Vec<u8>, StreamReport) {
    let images = HashMap::new();
    let mut used = Vec::new();
    let mut moved = Vec::new();
    let edits = StreamEdits {
        renames,
        image_objects: &images,
        placements: &[],
        targets: &[],
        used: &mut used,
        moved: &mut moved,
        drop_pictures: &[],
        objects: &[],
        text_objects: &[],
        shape_moves: &[],
    };
    redact_stream_edits(data, fonts, rects, ctm, edits)
}

/// Like `redact_stream`, and also drops the drawing of any picture that
/// `drop_pictures` covers whole, so the page beneath it shows.
pub fn redact_stream_pictures(
    data: &[u8],
    fonts: &HashMap<Vec<u8>, FontMetrics>,
    rects: &[Rect],
    ctm: Matrix,
    drop_pictures: &[Rect],
) -> (Vec<u8>, StreamReport) {
    let images = HashMap::new();
    let mut used = Vec::new();
    let mut moved = Vec::new();
    let edits = StreamEdits {
        objects: &[],
        text_objects: &[],
        shape_moves: &[],
        renames: &HashMap::new(),
        image_objects: &images,
        placements: &[],
        targets: &[],
        used: &mut used,
        moved: &mut moved,
        drop_pictures,
    };
    redact_stream_edits(data, fonts, rects, ctm, edits)
}

/// One pass over a stream: takes text out of `rects`, points renamed `Do`
/// calls at their new resource, and draws placed pictures where they belong.
pub fn redact_stream_edits(
    data: &[u8],
    fonts: &HashMap<Vec<u8>, FontMetrics>,
    rects: &[Rect],
    ctm: Matrix,
    edits: StreamEdits,
) -> (Vec<u8>, StreamReport) {
    let ops = parse_ops(data);
    let mut redactor = Redactor::new(fonts, rects, ctm, edits);
    let mut replacements: Vec<Option<Vec<u8>>> = Vec::with_capacity(ops.len());
    for (i, op) in ops.iter().enumerate() {
        replacements.push(redactor.process(i, op, data));
    }
    // a section left open at the end still counts
    while !redactor.marked.is_empty() {
        redactor.process(ops.len(), &Op { operator: "EMC".into(), operands: Vec::new(), start: 0, end: 0 }, data);
    }
    for (i, bytes) in std::mem::take(&mut redactor.rewrite_marks) {
        replacements[i] = Some(bytes);
    }
    // how many `q`s the stream left open, so a layer drawn after it starts
    // from the state the page began with rather than inside a clip
    redactor.report.unclosed_saves = redactor.stack.len();

    let mut out = Vec::with_capacity(data.len());
    let mut cursor = 0;
    for (op, replacement) in ops.iter().zip(replacements) {
        if let Some(replacement) = replacement {
            out.extend_from_slice(&data[cursor..op.start]);
            out.extend_from_slice(&replacement);
            cursor = op.end;
        }
    }
    out.extend_from_slice(&data[cursor..]);
    (out, redactor.report)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn monospace(name: &str) -> HashMap<Vec<u8>, FontMetrics> {
        let mut fonts = HashMap::new();
        fonts.insert(
            name.as_bytes().to_vec(),
            FontMetrics {
                code_bytes: 1,
                widths: HashMap::new(),
                default_width: 600.0,
                scale: 0.001,
                unsupported: None,
            },
        );
        fonts
    }

    #[test]
    fn removes_only_glyphs_inside_the_box() {
        let fonts = monospace("F1");
        // 10pt Courier-like font: every glyph is 6pt wide, starting at x=100
        let content = b"BT /F1 10 Tf 100 700 Td (ABCDEF) Tj ET";
        // cover C and D (x 112..124)
        let rect = Rect { x0: 112.0, y0: 695.0, x1: 124.0, y1: 712.0 };
        let (out, report) = redact_stream(content, &fonts, &[rect], IDENTITY);
        assert_eq!(report.removed_glyphs, 2);
        let text = String::from_utf8(out).unwrap();
        assert!(text.contains("[<4142> -1200 <4546>] TJ"), "{text}");
    }

    #[test]
    fn removes_a_filled_path_a_box_covers() {
        // a filled rectangle wholly inside the box: the shape is gone
        let content = b"0 0 1 rg 10 10 100 50 re f";
        let rect = Rect { x0: 0.0, y0: 0.0, x1: 200.0, y1: 100.0 };
        let (out, report) = redact_stream(content, &HashMap::new(), &[rect], IDENTITY);
        assert_eq!(report.removed_paths, 1, "the paint is dropped");
        let text = String::from_utf8(out).unwrap();
        assert!(!text.contains(" re f"), "{text}");
    }

    #[test]
    fn cuts_a_path_down_to_the_outside_of_the_box() {
        // a filled rectangle a box crosses: drawn again, clipped to its outside
        let content = b"0 0 1 rg 10 10 400 50 re f";
        let rect = Rect { x0: 0.0, y0: 0.0, x1: 200.0, y1: 100.0 };
        let (out, report) = redact_stream(content, &HashMap::new(), &[rect], IDENTITY);
        assert_eq!(report.clipped_paths, 1, "the paint is clipped");
        let text = String::from_utf8(out).unwrap();
        assert!(text.contains("W* n"), "{text}");
        // the clip is the page less the box, so what is drawn is the outside
        assert!(text.contains("0 0 200 100 re\nW* n"), "{text}");
        assert!(text.contains(" re f"), "{text}");
    }

    #[test]
    fn cuts_a_path_at_every_box_that_crosses_it() {
        // the band on page 110 is deleted by three boxes cut around the photo.
        // Only the first one used to be applied, so the rest of the band stayed
        // painted in the file: the right-hand end and the strip above the photo.
        let content = b"0 0 1 rg 10 10 400 50 re f";
        let left = Rect { x0: 0.0, y0: 0.0, x1: 200.0, y1: 100.0 };
        let right = Rect { x0: 350.0, y0: 0.0, x1: 500.0, y1: 100.0 };
        let (out, report) = redact_stream(content, &HashMap::new(), &[left, right], IDENTITY);
        assert_eq!(report.clipped_paths, 1, "the paint is clipped once");
        let text = String::from_utf8(out).unwrap();
        assert!(text.contains("0 0 200 100 re"), "the left box is cut out: {text}");
        assert!(text.contains("350 0 150 100 re"), "the right box is cut out too: {text}");
        assert!(text.contains("W* n"), "{text}");
        assert!(text.contains(" re f"), "{text}");
    }

    #[test]
    fn leaves_a_path_a_box_misses_alone() {
        let content = b"0 0 1 rg 10 10 100 50 re f";
        let rect = Rect { x0: 300.0, y0: 300.0, x1: 400.0, y1: 400.0 };
        let (out, _) = redact_stream(content, &HashMap::new(), &[rect], IDENTITY);
        assert_eq!(String::from_utf8(out).unwrap(), "0 0 1 rg 10 10 100 50 re f");
    }

    #[test]
    fn leaves_untouched_streams_byte_identical() {
        let fonts = monospace("F1");
        let content = b"q 1 0 0 1 0 0 cm BT /F1 10 Tf 100 700 Td (Hello) Tj ET Q";
        let rect = Rect { x0: 0.0, y0: 0.0, x1: 50.0, y1: 50.0 };
        let (out, report) = redact_stream(content, &fonts, &[rect], IDENTITY);
        assert_eq!(report.removed_glyphs, 0);
        assert_eq!(out, content);
    }

    /// Two 10pt Courier lines, 12pt apart: "Total due" at y 700 and
    /// "Second line" at y 688, both starting at x 100. Each glyph is 6pt
    /// wide, so glyph boxes run 100, 106, 112, ... and the ink reaches 2.2pt
    /// below the baseline and 7.5pt above it.
    const TWO_LINES: &[u8] = b"BT /F1 10 Tf 100 700 Td (Total due) Tj 0 -12 Td (Second line) Tj ET";

    #[test]
    fn a_box_over_the_top_of_a_line_takes_the_line_out() {
        let fonts = monospace("F1");
        // the upper third of the first line: 703 to 708, short of both ends
        let rect = Rect { x0: 99.0, y0: 703.0, x1: 160.0, y1: 708.0 };
        let (out, report) = redact_stream(TWO_LINES, &fonts, &[rect], IDENTITY);
        assert_eq!(report.removed_glyphs, 9, "the whole first line");
        let text = String::from_utf8(out).unwrap();
        assert!(!text.contains("Total"), "{text}");
        assert!(text.contains("(Second line) Tj"), "the second line stays: {text}");
    }

    #[test]
    fn a_box_over_the_bottom_of_a_line_takes_the_line_out() {
        let fonts = monospace("F1");
        // 696 to 699: only the descender end of the first line, and clear of
        // the second line's ink, which starts at 695.5
        let rect = Rect { x0: 99.0, y0: 696.0, x1: 160.0, y1: 699.0 };
        let (out, report) = redact_stream(TWO_LINES, &fonts, &[rect], IDENTITY);
        assert_eq!(report.removed_glyphs, 9, "the whole first line");
        assert!(String::from_utf8(out).unwrap().contains("(Second line) Tj"));
    }

    #[test]
    fn a_box_over_one_word_takes_only_that_word() {
        let fonts = monospace("F1");
        // "due" is the 7th to 9th glyph: x 136 to 154, clipped at the top
        let rect = Rect { x0: 136.0, y0: 703.0, x1: 154.0, y1: 708.0 };
        let (out, report) = redact_stream(TWO_LINES, &fonts, &[rect], IDENTITY);
        assert_eq!(report.removed_glyphs, 3);
        let text = String::from_utf8(out).unwrap();
        assert!(text.contains("<546F74616C20>"), "Total stays: {text}");
        assert!(!text.contains("647565"), "due is gone: {text}");
    }

    #[test]
    fn a_box_in_the_gap_between_two_lines_leaves_both_alone() {
        let fonts = monospace("F1");
        // 695.8 to 697.5 sits between the first line's descenders (697.8) and
        // the second line's ascenders (695.5): it covers no ink at all
        let rect = Rect { x0: 99.0, y0: 695.8, x1: 160.0, y1: 697.5 };
        let (out, report) = redact_stream(TWO_LINES, &fonts, &[rect], IDENTITY);
        assert_eq!(report.removed_glyphs, 0);
        assert_eq!(out, TWO_LINES);
    }

    #[test]
    fn a_box_stopping_on_a_glyph_edge_takes_nothing_from_it() {
        let fonts = monospace("F1");
        // ends exactly where the third glyph (x 112..118) begins
        let rect = Rect { x0: 99.0, y0: 700.0, x1: 112.0, y1: 707.0 };
        let (out, report) = redact_stream(b"BT /F1 10 Tf 100 700 Td (ABCD) Tj ET", &fonts, &[rect], IDENTITY);
        assert_eq!(report.removed_glyphs, 2, "A and B, not C");
        assert!(String::from_utf8(out).unwrap().contains("<4344>"), "C and D stay");
    }

    #[test]
    fn respects_the_ctm() {
        let fonts = monospace("F1");
        // text drawn at 0,0 but translated to 300,300
        let content = b"1 0 0 1 300 300 cm BT /F1 10 Tf (AB) Tj ET";
        let rect = Rect { x0: 299.0, y0: 299.0, x1: 305.0, y1: 310.0 };
        let (out, report) = redact_stream(content, &fonts, &[rect], IDENTITY);
        assert_eq!(report.removed_glyphs, 1);
        assert!(String::from_utf8(out).unwrap().contains("[ -600 <42>] TJ"));
    }
    #[test]
    fn a_picked_shape_goes_and_the_words_printed_on_it_stay() {
        let fonts = monospace("F1");
        let content = b"0.3 0.7 0 0 k\n6.827 714.129 623.623 86.351 re\nf\nBT /F1 10 Tf 100 750 Td (Reconnect) Tj ET";
        let rects: Vec<Rect> = Vec::new();
        let objects = vec![Rect { x0: 6.577, y0: 713.879, x1: 630.7, y1: 800.73 }];
        let renames = HashMap::new();
        let images: HashMap<Vec<u8>, ObjectId> = HashMap::new();
        let mut used: Vec<bool> = Vec::new();
        let mut moved = Vec::new();
        let edits = StreamEdits { renames: &renames, image_objects: &images, placements: &[], targets: &[], used: &mut used, moved: &mut moved, drop_pictures: &[], objects: &objects, text_objects: &[], shape_moves: &[] };
        let (out, report) = redact_stream_edits(content, &fonts, &rects, IDENTITY, edits);
        let text = String::from_utf8_lossy(&out);
        assert_eq!(report.removed_paths, 1, "the picked path is gone");
        assert!(text.contains("Reconnect"), "the words on it stay: {text}");
    }

    #[test]
    fn a_moved_shape_is_the_same_path_translated() {
        let fonts = monospace("F1");
        let content = b"0.3 0.7 0 0 k\n6.827 714.129 623.623 86.351 re\nf";
        let rects: Vec<Rect> = Vec::new();
        let objects: Vec<Rect> = Vec::new();
        let moves = vec![ShapeMove { box4: [6.827, 714.129, 630.45, 800.48], dx: -30.0, dy: -120.0 }];
        let renames = HashMap::new();
        let images: HashMap<Vec<u8>, ObjectId> = HashMap::new();
        let mut used: Vec<bool> = Vec::new();
        let mut moved = Vec::new();
        let edits = StreamEdits {
            renames: &renames, image_objects: &images, placements: &[], targets: &[], used: &mut used,
            moved: &mut moved, drop_pictures: &[], objects: &objects, text_objects: &[], shape_moves: &moves,
        };
        let (out, report) = redact_stream_edits(content, &fonts, &rects, IDENTITY, edits);
        let text = String::from_utf8_lossy(&out);
        assert_eq!(report.moved_paths, 1, "one path moved");
        assert!(text.contains("6.827 714.129 623.623 86.351 re"), "the path's own points are untouched: {text}");
        assert!(text.contains("1 0 0 1 -30 -120 cm"), "a translation round it: {text}");
        assert!(text.trim_end().ends_with('Q'), "and the state put back: {text}");
    }

}
