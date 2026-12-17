# The 300 MB open: where it stands and what is left

## The numbers (this box, xvfb, 300 MB probe file)

- launch to a page on screen: 2.3 s (2311, 2394 ms over two runs)
- of that, the read is 858 to 922 ms (the whole file crosses to the page as one ArrayBuffer)
- and the parse after it is 700 ms (pdf.js scans a 300 MB buffer for the xref and trailer)
- a normal file is 1.0 to 1.05 s, so the 300 MB case is 1.3 s worse than it needs to be

The probe file is the 120-page document with 300 MB appended, so the read and the
parse are real and image decode is not. A real scan still has to be measured.

## What is already in

- `33d07de` (branch, not pushed): the `app://inkleaf/@open` handler answers a
  Range request with a 206, `Content-Range`, and the slice asked for; a reader
  that asks for everything gets the same full stream as before. Measured: the
  whole file 860 ms, the first megabyte 61 ms.
- `c866c8f` (shipped as 3.4.35): the startup instrumentation that produced the
  numbers above. The line is in the debug log (`startup-main:` and `startup:`).

## The change that is left

1. `src/renderer/pdf.ts`: add `loadPdfFromUrl(url)` that calls
   `pdfjs.getDocument({ url, ...same options })`. pdf.js then issues Range
   requests through the `app://` handler and only reads what it needs. Note the
   current `loadPdf` does `bytes.slice()` because pdf.js transfers the buffer to
   its worker; a URL source skips that copy entirely.
2. `src/renderer/document.ts`:
   - `Source.bytes` stays `Uint8Array` (the exporter, signatures, XFA and
     `readOwnMarks` are all built on it), and gains
     `bytesReady: Promise<Uint8Array>`.
   - `EditorDoc.openFromUrl(url, name, path)`: `loadPdfFromUrl`, read the page
     info, then start `readOpenedFile(path)` in the background and resolve
     `bytesReady` with it. Nothing awaits it before the first page is drawn.
   - Consumers that need the bytes await it: `readOwnMarks` (document.ts:139),
     the exporter's source-bytes read, `app.ts:892/894` (the XFA save base).
3. `src/renderer/app.ts` `openFileNow`: when `file.stream && file.path`, call
   `openFromUrl` with the `app://inkleaf/@open?path=...` URL instead of
   `readOpenedFile` then `EditorDoc.open`.
4. Fallback rule: by URL only when the file has a path and is at least a
   threshold (say 32 MB); everything else keeps the current full read. Encrypted
   files keep the bytes path, because the Rust core decrypts them before pdf.js
   sees them.

## The gate (main's list)

open, save, save-as, export, editing, textmarks, selecttext, imagemove,
objecttool, imageangle, reflow, textwrap, forms, tools. Saved bytes checked with
qpdf, not with the app's own reader. Then the harness before and after, reported
as launch to a page and drop-a-file to a page.

## Traps seen while reading the code

- pdf.js transfers the buffer it is given; a URL source avoids that copy, which
  is part of why this is worth doing.
- `readableFiles` in main gates which paths the page may read; a range request
  goes through the same check, so nothing widens.
- `openFileNow` also handles conversions and repairs; only the plain PDF path
  should take the URL route.

## State after the first implementation pass (branch patch/13-range-open, /tmp/range1)

Done and typechecking:
- `OpenedFile.size`, set by main at both `stream: true` sites (`sizeOf`).
- `pdf.ts`: options factored out, `loadPdfFromUrl(url)`.
- `document.ts`: `Source.bytesReady`, a throwing `bytes` getter until it settles,
  `EditorDoc.openFromUrl(url, name, path, readBytes)` that reads the bytes in the
  background.
- `exporter.ts`: the XFA base, the redact source and `bytesFor` all await
  `bytesReady`; `bytesFor` is async, `source()` is async, the two `keepVersion`
  calls go through `Promise.all`.
- `app.ts`: `RANGE_OPEN_BYTES = 64 MB`, the range route in `openFileNow`, a
  PasswordException fallback to the full read, and the XFA sites awaiting bytes.
- `main.ts`: Range handling in `@open`, including the tail form `bytes=-N`.

Measured: 300 MB probe 2477 ms (baseline 2311 to 2394). No win, so the range
path is not taking effect. Next: log the `byRange` decision and whether pdf.js
issues range requests at all (count @open requests with a Range header in main),
then fix whichever of the two it is.

## Findings after the second pass (measured, same box)

1. Handing pdf.js a plain `app://` URL does not use ranges. The handler logged
   two `@open` requests, both without a Range header, so the whole file crossed
   anyway: 2477 ms on the padded probe, no better than the 2311 to 2394 baseline.
2. `PDFDataRangeTransport` does work, but only with the first chunk passed in as
   `initialData` and `disableStream`/`disableAutoFetch` set; without those the
   open never resolves. With them, ranges are requested and answered.
3. The padded probe was a bad test for this: pdf.js walks backwards from the end
   in 64 KB steps looking for `startxref`, and the probe has 300 MB of junk
   before the trailer, so it crawled. A valid 315 MB file (120 pages plus a
   300 MB embedded stream, trailer at the end) is the right fixture.
4. On that valid file, range open against full read, three runs each, warm cache:
   range 1990, 2171, 2191 ms; full read 2049, 2123, 2165 ms. No measurable win.
   `open-range took 279 to 295 ms` for the document itself, so the read that was
   saved is being paid back in per-request cost: each range request through the
   app protocol costs 30 to 60 ms here, and the box's run-to-run noise is ±200 ms.
5. What would change the answer: a real scan, where the pages carry the bytes and
   pdf.js only reads the pages it draws. Worth measuring before any more work.
   Failing that, a transport that reads in main with pread and sends one message
   per range, instead of a fetch round trip per range.

## Outcome: the idea dies on a realistic scan (measured)

Fixture built here rather than waiting for a real file: 200 pages, each one its
own 2480 x 3508 JPEG at 300 dpi with paper grain and ink on it, 1.06 MB a page,
212 MB in the file, trailer at the end. That is what a scan is: the pages carry
the bytes and pdf.js only ever reads the pages it draws.

Three runs each, same harness, spawn to first page painted:

- range open: 2148, 2046, 1945 ms (median 2046)
- full read:  2105, 1971, 1998 ms (median 1998)

Renderer side, the same runs: range 1448, 1330, 1343; full read 1456, 1352, 1376.

No win. The full read is a hair faster, which is inside the noise but is not the
win the idea needed. Reading 212 MB from the page cache costs less than the
round trips the range path adds: every range request goes through the app
protocol at 30 to 60 ms, and pdf.js makes a fair few of them before it can draw
a page, while the read it saves is one sequential pass.

So: the range open does not win on a small document (measured earlier, 1990 to
2191 against 2049 to 2165), and it does not win on a proper scan either. The
idea is dead. Nothing from the branch ships.

What is still worth keeping, because it is right regardless and is separate
from the range path: the 64 MB threshold rule (ordinary files keep the path they
have), reading a file's bytes on demand rather than eagerly, and throwing loudly
when a save reaches for bytes that are not there instead of writing an empty
file. The @open handler's Range support (33d07de) is correct and harmless but
now has no caller that benefits from it.

If someone wants this again: the only route left is a transport that reads with
pread in main and sends one message per range, skipping the protocol round trip.
That is a bigger change than the one measured here, and on these numbers it is
not worth starting.
