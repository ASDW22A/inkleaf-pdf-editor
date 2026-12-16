# Inkleaf PDF: the next update, as one handover

This is the complete brief for one update of Inkleaf PDF. It is written to be handed to a coding agent that has never seen the repository, the conversations behind this work, or the app running. Read it end to end before you touch code.

Two things are load-bearing and stated plainly:

- **How to work** (section 2). Your own machines, a branch off `main`, a pull request at the end, the repo's own checks green before you push. Never push to `main`.
- **What is being built** (section 3). Seven items. The object editing rebuild is the core; the other six are smaller and each has its own acceptance test.

Where this document and the code disagree, the code wins on facts and this document wins on intent. Say so in the pull request rather than choosing silently.

---

## 1. The app, in one page

**What it is.** Inkleaf PDF is a free, offline PDF editor for Windows: open a PDF, change it, save it. No accounts, no uploads. Open source under GPL-3.0-or-later.

**Repository.** `https://github.com/ASDW22A/inkleaf-pdf-editor` (a fork of `priyanshdas/inkleaf`; the fork is what ships).

**Stack.**

| Layer | What it is |
| --- | --- |
| Shell | Electron 44. `src/main/` is the Node side: windows, menus, file dialogs, the updater, IPC. `src/preload/` bridges. `src/shared/api.ts` is the typed IPC contract. |
| Renderer | Plain TypeScript, no framework, no JSX. DOM is built with a small `h()` helper. Everything the user sees lives in `src/renderer/`. |
| PDF reading | pdf.js (`pdfjs-dist` ^6.4.299). Pages render to canvas; the operator list says what a page draws. |
| PDF writing | `pdf-lib` for content the app adds, plus a Rust → WebAssembly core (`core/`) for whole-document passes: inspect, decrypt, redact, repair, compress, protect, fonts. The core is what moves a picture the file already contains. |
| Updates | `electron-updater` reading GitHub releases; installers built with `electron-builder` (NSIS). |
| Build and test | `node scripts/build.mjs` bundles the renderer into `app/`. `npm run typecheck`. `tests/smoke.mjs` is a long end-to-end suite that drives the real app with `playwright-core`. |

**Run it on a headless Linux machine:**

```bash
npm ci
node scripts/build.mjs
npm run typecheck
xvfb-run -a node tests/smoke.mjs            # the whole suite; also ONLY=<name> for one part
```

**Rules of the codebase.** Every file starts with `// SPDX-License-Identifier: GPL-3.0-or-later`. User-facing strings go through `msg()` / `t()` from `src/shared/i18n.ts`, never a bare literal. No new runtime dependencies. Typecheck clean. Tests are assertions on numbers, not screenshots alone.

**The files that matter for this work.**

| File | Role |
| --- | --- |
| `src/renderer/editor.ts` (~1900) | Every canvas gesture: pen, shapes, text, the object tool. Holds the `Drag` union and the pointer handlers. Where the current picture drag lives. |
| `src/renderer/viewer.ts` (~1070) | Page views. Each page has four canvases: `preview` (low-res), `base` (sharp, device-pixel), `marks` (annotations), `live` (only while drawing or dragging). Also scroll, zoom, render scheduling. |
| `src/renderer/document.ts` (~700) | The document model: pages, annotations, undo history as whole-document snapshots. `commit()` pushes a step; `undo()`/`redo()` walk it. |
| `src/renderer/object-scan.ts` (~310) | Walks a page's pdf.js operator list into `PageObject[]`: kind, box in user space, drawing index, image pixel size. |
| `src/renderer/object-tool.ts` (~80) | The `ObjectSelection` type (a kind plus a box) and geometric hit testing. |
| `src/renderer/placement.ts` (~70) | The matrix that places a picture on the page. Good code; keep it. |
| `src/renderer/projections.ts` (~110) | Builds a "display copy" of a page after a picture moves: runs the core pass on the page's bytes, opens the result as a new pdf.js document, swaps it in. |
| `src/renderer/exporter.ts` (~1200) | Writes the file on save, including moving pictures the file itself drew. |
| `src/renderer/render.ts` (~680) | Draws annotations onto a page's mark layer. |
| `src/renderer/geometry.ts` (~570) | Boxes, handles, hit areas, image local size. |
| `src/renderer/types.ts` (~360) | The annotation union, including `ImageAnnot` with its `native` box and `asset` id. |
| `src/renderer/shortcuts.ts` | The keyboard: how a key press becomes a command, and how keys can be changed. |
| `src/renderer/gesture-log.ts` | The input log (section 8.4). |
| `src/renderer/styles.css` | Tool cursors; the pen cursor asset is `src/renderer/assets/pen-cursor.svg`. |
| `src/main/updates.ts` | The updater: check, download, install. |
| `src/renderer/app.ts` (~3250) | The shell: tabs, menus, commands (`run`), toolbar wiring, the update UI. |

**Vocabulary.** *User space* is PDF points (1/72 inch) on the page, y up from the bottom. *Device space* is screen pixels. A *CTM* is a transform matrix; pdf.js hands each drawing op the matrix that maps the object's own unit square onto the page. A *Form XObject* is a reusable drawing a page paints by reference, so an object inside one is not in the page's own content stream.

---

## 2. How to work

1. **Your own machines.** Do all of it — building, running, testing, measuring — on your infrastructure. Do not ask for access to ours, and do not expect a running app to be handed over. Everything needed to build it is in the repository.
2. **Branch off `main`.** Name it for the work, e.g. `feat/object-editing-rebuild`, or one branch per section if you prefer smaller pull requests (`feat/updater-progress`, `fix/shortcut-layout`). Start from `main` as it is when you clone.
3. **Never push to `main`.** No force-push, no direct commits, no tags, no releases. Push your branch and open a pull request.
4. **Run the repo's own checks before you push**, and make them pass:
   ```bash
   npm ci
   node scripts/build.mjs
   npm run typecheck
   xvfb-run -a node tests/smoke.mjs
   ```
   If a check fails for a reason that predates your branch, say so in the pull request with the output; do not delete or skip the check.
5. **Write your own tests for the new behaviour**, in the shape of `tests/smoke.mjs` (drive the built app with `playwright-core`), with the numbers from section 9 as assertions. A test that only takes a screenshot is not a test.
6. **A pull request per section, or one for the whole update**, titled plainly, with a description that says: what changed, what you measured (the numbers from section 9), what you could not do, and any decision you took that this document left open.
7. **Do not change the release workflows, the signing setup, or the version number.** If your change needs one of them changed, say so in the pull request instead of changing it.
8. **Do not add dependencies.** The app is deliberately plain. If something seems to need a library, ask in the pull request first.

**What a finished handover looks like:** a pull request against `main`, the checks above green, and a short note listing what it changed, what it measured against the numbers in section 9, and what it left undone. That is the whole deliverable.

---

## 3. What ships in this update

| # | What the owner sees | Where the work is | Proven by |
| --- | --- | --- | --- |
| 1 | A picture drags and resizes the way Foxit does: it keeps its size while moving, follows the pointer while resizing, and stays exactly where he let go with no wait, no jump and no soft rendering. **This is the core of the update.** | Sections 5, 6 and 7: a rebuilt object layer in the renderer. | T1–T12 |
| 2 | Undo and redo work with Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y, from any focus and on any keyboard layout. | Section 8.1. Already on `main`; keep it working and prove it. | U1–U5 |
| 3 | The updater shows the version, a progress bar while an update downloads, a clear "ready, restart to install" state that installs when he clicks it, and never fails silently after a download has started. | Section 8.2. Mostly on `main` already; what is left is the byte count in the progress and the proof. | P1–P5 |
| 4 | The cursor over the canvas is Foxit's small pen for every drawing tool, the ordinary arrow for Select and the object tool, and it does not change shape during a drag or a resize. | Section 8.3. Already on `main`; decide the tools listed there and prove it. | C1–C2 |
| 5 | A drag and a resize never wait on a save or a redraw: the gesture ends with the object committed where he released it. | Part of item 1: the commit path in section 6.3. | T3, T5 |
| 6 | A machine where a drag still misbehaves can be diagnosed in one run: Help ▸ Write Input Log for a Problem turns on a log of every input event and says where the file is. | Section 8.4. Already on `main`; keep it working through the rebuild. | L1 |
| 7 | The update he downloads is the changed blocks, not the whole 170 MB installer, because he is on a metered connection. | Section 8.5, the NSIS build config and the updater. | S1–S3 |

Items 2, 3, 4 and 6 are largely done on `main` already (see the notes in section 8); your job there is to finish the small gaps, keep them working through the rebuild, and prove them with the tests. Item 1 is the real work. Item 7 is new, and item 3 is missing only its byte count and its proof.

This document describes `main` as it stands at the 3.4.7 build. **Check each of the small items in your clone before writing it**: if the code is already there, the job is the gap and the test, not the feature. Writing something that exists wastes a day and makes the rest of this document look unreliable.

---

## 4. What the app does today when you drag a picture

The tool is **Edit object** (key `G`) for picking, and the **Select** tool also picks pictures up. Today, in order:

1. **Press on a picture.** The picture list for the page is read from the pdf.js operator list (`object-scan.ts`) and cached per page. The press finds the image op whose box contains the point, builds an annotation of type `image` with a `native` box (where the file draws it), adds it to the document, commits an undo step, selects it, and then carries on into a move drag.
2. **Drag.** The page is re-rendered with that image op filtered out of the operator list (`viewer.setHidden`), so the file's copy disappears. A raster copy of the picture, cut out of the screen at screen resolution (`cutOut`), is held as the dragged picture (`holdPicture` → `doc.images`). Each pointer move rewrites the annotation's box.
3. **Release.** `doc.commit()`. Then `projections.ts` waits 40 ms of quiet, runs the core pass over the page's source bytes with a placement job (`box` plus `matrix` from `placement.ts`), opens the result as a brand-new pdf.js document, swaps it in, and the page renders again. Measured cost: about 165 ms from release to the page showing the picture in its new place.
4. **Save.** `exporter.ts` applies the same placement jobs to the real file, so the picture's own bytes are untouched and only its matrix changes.

Measured on a fast machine, before the press was made synchronous: press to a clean picture under the pointer, 34 ms with the pointer already on the page, 88 ms with no hover, 230 ms after a 200 ms hold. Those numbers are history now — the press starts the drag in its own task and reads the pictures before the pointer arrives. What still stands is the drop: about 165 ms from release to the page showing the picture in its new place. Drag accuracy is exact: 60 px of pointer travel at 1.226 zoom commits 48.9 pt.

The owner's report on the shipped build: **on every PDF, pressing a picture draws the selection box, but the picture does not move, and resizing does nothing.** That could not be reproduced on our machines. The most likely cause in this structure — a press that could only become a drag after an asynchronous read — is gone from `main` now: the press starts the drag in its own task, and the pictures for the page and the pages either side are read before the pointer arrives (measured: a warm press makes no read inside the press at all, a page that has never been on screen makes one and still starts the drag 30 ms later, without a second press). What is left is the box-plus-annotation design behind it, which is why item 1 is a rebuild rather than another fix.

---

## 5. Why the object layer is being rebuilt

Every fix so far added a mechanism rather than removing one, and each mechanism is another state that has to agree with the others: a fallback so a drag follows plain mouse moves; a "hidden picture" re-render with an operator-list filter; a raster cut-out held as the dragged picture; a hover-time warm-up of the scan; a chain of guards deciding whether a press may carry on into a drag; a display copy that replaces the page's pdf.js document after every drop.

There is a deeper reason. **The app has no idea what an object is.** The code says so:

```ts
// object-scan.ts
/** Index within the scanned operator/run list — never persisted. */
opIndex: number;
// ...
// opIndex identifies an object within one scan of one page render. It is
// session-ephemeral: callers must convert it to an Annot or exporter job
// immediately and never persist it (see PageObject).

// object-tool.ts
/** What the Edit object tool has picked: no opIndex, so it is safe to keep. */
export interface ObjectSelection {
  pageId: string;
  kind: PageObject['kind'];
  box: Box;
  unavailable: boolean;
}
```

A selection is a **kind plus a rectangle**, picked by geometry (words win, then the tightest box, then the highest drawing index among near-equal boxes). So the app can say "an image around here", never "this image". Everything downstream inherits that:

- a move is a *new annotation* whose box differs from its `native` box;
- a resize is a rewrite of that box, with the real matrix re-derived afterwards;
- the picture on screen is not the picture in the file: it is a screen-resolution cut-out, replaced by a display copy, replaced by the real file on save;
- undo works on annotation snapshots while the screen and the file catch up through two other paths;
- three renderings of the same picture (cut-out, display copy, exported matrix) with no single source of truth.

**The rebuild replaces the rectangle with an object.** Everything else follows.

---

## 6. The rebuild

Three layers, each with one job and one source of truth.

```
            press / move / release
                     |
        +------------v-------------+
        |  object-gesture.ts       |   owns the pointer, decides move vs resize,
        |  (one state machine)     |   computes a new matrix, calls commit
        +------------+-------------+
                     | writes one transform per gesture
        +------------v-------------+
        |  page-objects.ts         |   the model: which objects exist on a page,
        |  (stable identity)       |   where each one is now, what it was
        +------------+-------------+
                     | read by
        +------------v-------------+        +---------------------------+
        |  object-layer.ts         |        |  exporter.ts              |
        |  (composite on `live`)   |        |  (write-back on save)     |
        +--------------------------+        +---------------------------+
```

### 6.1 `page-objects.ts` — the model

**One scan per page per source revision, not per press.** Cache against the `PDFPageProxy` object (a new pdf.js page object means a new scan), keyed by page id. Reuse the operator-list walk in `object-scan.ts`; what changes is what comes out of it.

```ts
export type ObjectId = string;              // `${pageId}:${fingerprint}`

export interface PageObjectRecord {
  id: ObjectId;
  kind: 'image' | 'shape' | 'shading';      // text stays in text-finder's world
  /** Where the object sits in the file, PDF user space. */
  box: Box;
  /** The matrix the page paints it through: object's unit square -> user space. */
  matrix: Mat;                               // [a b c d e f]
  /** Intrinsic pixel size for images, when the operator list carries it. */
  pixels?: { w: number; h: number };
  /** Painted from inside a Form XObject, so not directly editable (see 6.5). */
  nested: boolean;
}
```

**Stable identity.** The fingerprint hashes what makes the object *that* object across redraws and zoom changes, and stays stable across a save:

```
fingerprint = sha1(
  pageIndex,
  contentStreamOffset,      // byte offset of the operator in the page's content stream
  opCode,                   // e.g. the pdf.js OPS.paintImageXObject number
  resourceName,             // e.g. "img_p0_1"
  roundedMatrix,            // matrix rounded to 4 decimals
  pixelSize
).slice(0, 12)
```

Two notes that will save you a day:

- **Do not key on the operator-list index or the op's name alone.** pdf.js names image ops differently between `getOperatorList()` and a render pass (`img_p0_1` in one, `img_p0_3` in the other), so an index or a name taken from one pass does not match the other. Fingerprint on geometry and pixel size; treat the name as one input among several.
- **Never persist an operator index.** It is valid for one scan only. The fingerprint may be stored — in a save, in an undo step, in a log.

**Where each object is now.** The model keeps overrides, not annotations:

```ts
export interface PageObjects {
  records: PageObjectRecord[];              // from the scan, in drawing order
  overrides: Map<ObjectId, Mat>;            // object's unit square -> user space, now
}
```

An object's current matrix is `overrides.get(id) ?? record.matrix`; its current box is the unit square pushed through that matrix. This is the single source of truth: the composite, the display copy and the export all read it, and nothing else computes a position.

Moving a picture creates **no annotation** and **no new mark**. It records an override.

### 6.2 `object-gesture.ts` — the gesture layer

One object, attached once to the viewport container, listening in the capture phase. It reads its own state, never `e.target`: a drag with pointer capture retargets every move to the capturing element, which breaks any hit test written against `e.target` (it broke the cursor before).

**The press is synchronous.** At `pointerdown`, hit test against the model's current boxes in user space and start the gesture in the same task. The model is built when the page comes into view, so no promise sits in the press path. If a page genuinely has no model yet, the press becomes a `pressed` candidate and is promoted to a drag when the model arrives; the pointer stays down and the picture starts moving under it, with no second press.

**State machine.**

```
                    pointerdown on an object
        idle --------------------------------> pressed
          ^                                     |  move < 3 CSS px: nothing yet
          |                                     |  move >= 3 CSS px: start dragging
          |                                     v
          |                                 dragging(kind = move | resize)
          |                                     |
          |        pointerup                    |  pointercancel / Escape
          +-------------------------------------+------------------> idle (no change)
                    commit one undo step
                    and paint the final frame
```

| Event | While `pressed` | While `dragging` |
| --- | --- | --- |
| `pointermove` | below the threshold, record the point; at or above 3 CSS px switch to `dragging` and treat this event as the first move | recompute the matrix from the *stored press point*, never by accumulating deltas |
| `pointerup` | a click, not a drag: select the object, no transform, no undo step | commit: write the final matrix into the model as one undo step, paint the final frame in the same task, then notify |
| `pointercancel` | back to `idle` | restore the starting matrix, no undo step |
| `Escape` | back to `idle` | restore the starting matrix, no undo step |
| second pointer down | hand over to pinch-zoom, cancel the gesture | same |
| `wheel` with Ctrl (zoom) mid-drag | n/a | recompute from the stored press point in user space, so the object keeps its size on the page and stays under the pointer at the new zoom |
| window blur | back to `idle` | commit where it is (a lost window should not lose the edit) |

**Coordinates.** Convert every pointer position to user space once (`viewer.toUser(view, clientX, clientY)`) and do all maths there. Screen-space maths breaks at non-100% Windows display scaling.

**Move.** Translation only:

```ts
const d = { x: ux - press.ux, y: uy - press.uy };
const to = translate(from, d.x, d.y);      // no scale component is ever touched
```

No scale factor, at any zoom, in any frame. That is the owner's first requirement, and it is a one-line guarantee rather than a special case.

**Resize.** Eight handles plus four corners, drawn in the page's overlay. On press within a handle's hit area (12 CSS px), record the handle and the anchor (the opposite corner or edge, in user space).

- A corner drag moves the dragged corner to the pointer; the anchor does not move. Shift locks the aspect ratio.
- An edge drag changes one dimension.
- The box follows the pointer every frame (`to = boxToMatrix(newBox, from)`), so the picture stretches to exactly the size being dragged out.
- Release commits one undo step. `Escape` restores.
- A resize never changes the picture's own bytes; it changes the matrix.

**Feel.** 3 CSS px to leave `pressed`, so a click selects rather than nudges. No snapping, no inertia, no easing, no debounce, no `setTimeout`, no `requestIdleCallback`.

### 6.3 `object-layer.ts` — the render path

The page renders **once**, as it does now: `view.base` is the sharp raster at device-pixel resolution for the current zoom.

While an object is dragged, its picture is drawn on the page's existing `live` canvas (`viewer.beginLive` already exists for exactly this: `view.live` is "only while you're drawing or dragging on this page"). Each frame the live canvas is cleared and two things are drawn:

1. **The background patch**: the page pixels *under the object's original box*, copied once at gesture start into an offscreen canvas.
2. **The object**: its own raster, cut once at gesture start from the page at device resolution, drawn at the current matrix.

Two `drawImage` calls per frame. That replaces `setHidden`, the operator-list filter and the re-render, and it is why there is no flash and no softness: the dragged pixels are the page's own device-resolution pixels, translated.

Draw order is patch first, object second. The one visible difference from a full repaint is that a dragged picture sits above anything painted over it in the original page. That is acceptable for one object being moved, and it is what the owner asked for: the picture follows the pointer and nothing else flickers.

**On commit the same live canvas keeps the final composite.** Nothing is redrawn, nothing is swapped, nothing jumps. The live layer stays up until the page's next sharp render.

**The catch-up, out of sight.** The override is applied in the background by the existing core pass (`projections.ts`): the page's source bytes get the new matrix, the result opens as a new pdf.js document, and the page renders for real with the picture in its new place. Two conditions make that swap invisible, and both are tests:

- the matrix the projection applies is the *same* matrix the composite drew (one function, `placement.ts`, used by all three paths);
- the projection renders at the same device resolution as the raster the composite was cut from.

When the sharp render lands, `live` is dropped. If the swap is correct the pixels do not change. **Compare the frame before the swap with the frame after: the object's edges in the same place to within half a pixel, and no softer.**

### 6.4 Writing the change back to the PDF

`exporter.ts` already knows how to move a picture the file drew: it hands the core a job of `{ box, matrix }` per moved picture and the core rewrites the placement without touching the picture's bytes. Keep that; change only where the numbers come from.

```ts
// before: annots with a `native` box
for (const a of pageAnnots) if (a.type === 'image' && a.native) jobs.push({ box: a.native, matrix: imagePlacement(a) });

// after: the model's overrides
for (const [id, matrix] of pageObjects.overrides) jobs.push({ box: record.box, matrix });
```

The file keeps its own bytes and only its matrices change, which keeps the save small and the picture's quality untouched.

### 6.5 Objects inside a Form XObject

A page can paint a reusable drawing (a Form XObject) that contains pictures. Today those are reported as `unavailable` and greyed out. Keep that: an object with `nested: true` can be picked and shown, but not moved, and the UI says why. Making them editable means overriding the inner Form's matrix, a separate piece of work with its own write-back path. **Do not half-support it.** If you choose to support it, the move, resize and undo tests must cover it too.

### 6.6 Undo and redo

Undo is a whole-document snapshot (`document.ts`: `snapshot()`, `commit()`, `undo()`, `redo()`). Keep that machinery and put the overrides inside the snapshot:

```ts
interface Snapshot {
  pages: PageRef[];
  annots: Record<string, Annot[]>;
  objects: Map<string, Map<ObjectId, Mat>>;   // new: pageId -> overrides
  // ...forms, decor, outline as today
}
```

- **One gesture, one step.** `commit()` is called exactly once, on release. Never per frame.
- **Copy-on-write per page**: a snapshot copies the page's override map, not the records. Undo stays O(1) in document size.
- **Undo repaints in one frame**: `restore()` puts the previous matrix back and the composite redraws immediately. No projection is needed for the repaint; the projection catches up afterwards, exactly as after a commit.
- **Cancel leaves no step.**
- **Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y** all reach the same commands (section 8.1).

---

## 7. Two decisions to confirm

Both are marked here because they are the owner's to make, not yours. Build to the stated default unless the pull request conversation says otherwise.

1. **Resize behaviour.** The default specified is: corners and edges follow the pointer freely, and Shift locks the aspect ratio. The alternative is Foxit's behaviour of keeping a picture's proportions by default (Shift to free it). It is a one-line change in the gesture layer either way; the tests in T4 cover both with a flag.
2. **Form XObject pictures.** The default is: pickable and shown as unavailable, not movable (as today). The alternative is to make them movable by overriding the inner Form's matrix, which is a real piece of work on the write-back side.

---

## 8. The other six items

### 8.1 Undo and redo from any focus, on any keyboard layout

**What is built** (on `main` in the build this document ships with; check your clone before writing it again). Undo is Ctrl+Z, redo is Ctrl+Y, and Ctrl+Shift+Z is an alias for redo. Two things used to stop all of them, and both are fixed:

- the key matcher in `shortcuts.ts` read the letter from what the key *types*, so on an Arabic, Russian or Greek layout Ctrl+Z produced a key nothing was bound to, and the press was swallowed silently. A shortcut with Ctrl or Cmd now reads the letter from the keyboard's own code;
- the page refuses to take keyboard focus on `mousedown` (so a text box that just opened does not lose it), which meant a box the app owns — the page-number box, the find box — kept focus and Ctrl+Z went to that box instead of to the document. A press on the page now blurs a box the app owns, and undo/redo pressed while such a box has focus go to the document, while undo of typing inside a real text box, a form field, an XFA field or a comment stays inside it (`isTypingWords()` in `app.ts`).

**What is still wrong.** Ctrl+Shift+Z is an alias, not a second key: the Keyboard Shortcuts dialog shows only Ctrl+Y for Redo, and rebinding Redo does not move Ctrl+Shift+Z. Nothing in the test suite proves any of the above.

**What to do.** Make the second key visible and rebindable if that is cheap in the shortcut table and the Mac menu builder (if it is not, say so and leave it). Then prove it: U1–U5 below. After the rebuild, one gesture must still be one step, and the three combinations must all reach it while the page has focus and while an object is selected.

### 8.2 The updater

**What is built** (`src/main/updates.ts` and the update chip in `app.ts`). `electron-updater` reads GitHub releases; `autoDownload` and `autoInstallOnAppQuit` are on; prereleases are allowed, because the fork tags releases `v<version>-fork4` and electron-updater would otherwise treat them as pre-releases and skip them. A quiet chip beside the save state shows:

- the version being run (`v3.4.7`), which opens About;
- while an update downloads, "Updating to 3.4.7 · 41%" with a progress bar, filled from `download-progress`;
- when it is ready, "Restart to update 3.4.7", which saves open documents and calls `quitAndInstall`;
- when it fails, "Update failed", which opens a dialog with the reason and a **Try again**.

It never opens by itself and never takes the pointer, so it cannot interrupt a drag. An error after a download has started is always reported; a check that fails before anything downloads stays quiet, because an offline computer is normal. Every step is written to `updater.log` next to the app's settings, and a window that opens later asks for the last state, so an update that finished while the window was closed still says so.

**What is still wrong.**

- **The progress shows a percentage, not bytes.** On a metered connection the number that matters is how much is being fetched ("3.2 MB of 4.1 MB"), and it is also the only way a person can see that the update is a delta rather than the whole installer.
- **A download that stops making progress is not noticed.** If the connection dies without an error event, the chip sits at the same percentage indefinitely.
- **Nothing proves any of it.** The existing evidence is a manual run against a local feed, not a test in the suite.

**What to do.** Add bytes to the progress, both in the chip's text and in the dialog the chip opens. Detect a stall (no progress for 60 seconds) and turn it into the same failure state with Try again. Then write P1–P5 so the whole path runs in the suite against a local feed: a `latest.yml` and an installer served by a small HTTP server, pointed at with a test-only feed URL, so nothing touches GitHub.

### 8.3 The cursor

**What is built.** `src/renderer/assets/pen-cursor.svg` (24×24, hotspot 2 22) is the cursor for the tools that **draw**: pen, highlight, rect, ellipse, line, arrow, whiteout, redact, cloud, poly, shade, callout, note, stamp, field. **Select and the object tool keep the ordinary arrow**, because they pick things up rather than draw, and they only say what they can do when there is something under the pointer: `move` over a mark, `nwse-resize` over a handle, `grab` over a picture's turning handle. The fallback after the pen image is a crosshair, for a browser that cannot use it.

Every one of those rules is written for the page **and** for the viewport. That is not redundancy: a drag captures the pointer on the viewport, so a page-only rule stops applying in the middle of the gesture, and the shape would change under the hand — which is exactly the fault the owner reported. The hover state is set when the press lands and does not change until the gesture ends, so the shape holds still through a drag and through a resize, and the resize handles keep their resize cursor throughout.

**What is still open, and the decision in it.** Three tools still have their own cursor: `eraser` (a cell), `text` and `edit-text` (an I-beam), `hand` (a grab), `image`/`sign` (a copy cursor). The I-beam and the grab are clearly right. The eraser and the copy cursor are a judgement call: keep them, or put the pen there too. Pick, state the choice in the pull request, and prove the result with C1.

**What to do.** Keep the pen on every tool that draws, keep the arrow on the tools that select, make sure no hover state or handle changes the shape mid-gesture, and add C1–C2.

### 8.4 The input log

**What is built** (`src/renderer/gesture-log.ts`). One line per input event to `<user data>/gesture.log`, rotated once at 256 KB, batched every 400 ms. Each line carries the event type, pointer id and type, buttons, client coordinates, the target element, the element at the point, whether that point was inside a page, the tool, the drag kind, the mark count, whether that page's pictures had been read, the device pixel ratio, the zoom, the visual viewport scale, window focus, and whether the viewport holds the pointer. It listens in the capture phase on the window, so an overlay that stops propagation cannot hide an event from it.

It is off until asked for, four ways: **Help ▸ Write Input Log for a Problem…** (on for the session, says where the file is, shows it in the file manager — this is the one to give a person), a console call, a stored flag, and a constant for a build that logs from the first frame.

**What to do.** Keep it working through the rebuild, keep the menu item, and keep logging the same facts (tool, drag kind, whether the press hit an object, whether the page's objects were read). It is the tool that names a machine-specific failure in one run, so a rebuild that leaves it behind would lose the only way to diagnose the next one. L1 proves it still works.

### 8.5 Installer size and delta updates

**What is built.** `electron-builder` builds NSIS installers. `package.json` sets `compression: "maximum"` and `nsis.differentialPackage: "store-asar"`, which in this version of `electron-builder` is the correct choice for small deltas: it stores `resources/app.asar` uncompressed inside the installer, so unchanged regions stay byte-identical between releases. The release workflow uploads `latest.yml`, `Inkleaf-Setup.exe` and `Inkleaf-Setup.exe.blockmap`.

**The numbers, measured on the last two releases.**

- `Inkleaf-Setup.exe`: 170.4 MB. `Inkleaf-Portable.exe`: 119.7 MB. The app's own `app.asar` is about 55.6 MB of that; the rest is Electron.
- The published blockmap is 235 KB, describing 10,844 blocks of about 15.7 KB.
- Comparing the block hashes of 3.4.4 and 3.4.5: **169.8 MB of the 170.4 MB is unchanged, and only 0.7 MB differs.** The data for a ~0.7 MB update already exists; nothing needs to change in how the installer is built for that to be true.

**What is still wrong.** Nobody has measured what the app actually downloads. The config allows a differential download; whether it takes that path, and what it costs when it cannot, is unproven.

**What to do.**

- Make the app take the differential path and prove it by measuring the bytes it fetches during a real update from the previous version. Target: **under 10 MB, in the region of 1 MB** for consecutive releases.
- Two known conditions for that path, worth checking in this order: the updater needs the *previous* version's blockmap (it caches one after a download, so on a fresh install there is none and the first update may be a full one — say so plainly rather than pretending otherwise), and the download must be resumable if it fails part-way.
- If the differential path fails or is unavailable, fall back to a full download **with a visible message**, never a silent stall.
- Reduce the artifact where it is free: the update feed needs only `Inkleaf-Setup.exe`, its blockmap and `latest.yml`. The portable build is a separate download a person chooses and should not be part of what the updater fetches. State the measured sizes before and after any change.

---

## 9. Acceptance tests

Write these as `tests/objects.mjs` (and `tests/updates.mjs` for the updater), in the shape of `tests/smoke.mjs`: launch the built app with `playwright-core`'s `_electron`, drive it with a real mouse and keyboard (`win.mouse.move/down/up` with `steps`), and assert on numbers. Add a small read-only accessor to the test surface `window.__inkleaf` (it already exposes `getDoc()`, `viewer`, `run()`) so a test can read the model instead of guessing from pixels:

```js
const boxOf = (pageId, id) => win.evaluate(([pageId, id]) => window.__inkleaf.objects.screenBox(pageId, id), [pageId, id]);
```

Fixtures: `tests/fixtures/photo.pdf` (a page carrying a photo), `tests/fixtures/objects.pdf`, and a three-page file made by repeating `photo.pdf` (`qpdf --empty --pages photo.pdf 1 photo.pdf 1 photo.pdf 1 -- /tmp/three.pdf`).

### Object editing

**T1 — a drag translates and never rescales.** Press the photo's centre, move +60 px in 12 steps, release.
Pass: at every sample the drawn width and height differ from the original by **≤ 0.5 px**; the object's top-left tracks the pointer to **≤ 1 px**; the committed box matches the pointer-derived box to **≤ 0.25 pt**.

**T2 — release commits where he let go, and nothing jumps.** Sample the box in the frame before `pointerup` and the first frame after.
Pass: the two differ by **≤ 0.5 px**, and the object stays there for 1 s of frames with **no further movement** (no snap-back, no late correction).

**T3 — no wait on the save or the redraw.** Measure from `pointerup` to the first frame showing the committed position, with the background projection deliberately slowed (a test-only 500 ms delay in the core pass).
Pass: **≤ 16 ms**. The composite must not depend on the projection landing.

**T4 — resizing follows the pointer.** Drag the bottom-right handle to a target box.
Pass: every frame the dragged corner is **≤ 1 px** from the pointer; the opposite corner moves **≤ 0.25 pt**; on release the box equals the pointer box to **≤ 0.25 pt**. With Shift held, the aspect ratio is preserved to **≤ 0.5 %**.

**T5 — the swap is invisible and sharp.** At DPR 2, capture the frame before the projection swap and the frame after.
Pass: the object's edges are in the same place to **≤ 0.5 px**; edge contrast changes by **≤ 5 %**; the picture is not blurrier after than before. Also assert the projection landed (the pdf.js page object for that page is a new object).

**T6 — the cursor.** `getComputedStyle` on the page element and the viewport, at rest, while hovering the picture, mid-drag, and over a handle, for select and for each drawing tool.
Pass: the computed cursor is the pen (`url(...pen-cursor.svg) 2 22`) in every state, and the string never changes during a gesture.

**T7 — undo and redo.** One move, then Ctrl+Z, then Ctrl+Y.
Pass: after Ctrl+Z the matrix equals the starting matrix to **≤ 0.01** and the screen shows it in the first frame after the key; after Ctrl+Y it equals the committed matrix to **≤ 0.01**; **exactly one** step was consumed and restored.

**T8 — the file.** Save, then read the saved PDF back.
Pass: the picture's placement matrix equals the committed matrix to **≤ 0.01**; the picture's bytes are unchanged (identical hash); no new image object in the file.

**T9 — zoom and display scaling.** Repeat T1 at 25 %, 100 % and 400 % zoom, and with `--force-device-scale-factor=1.5`.
Pass: the same tolerances at every combination.

**T10 — mid-drag zoom.** Start a drag, Ctrl+wheel two notches, keep dragging, release.
Pass: the object's size on the page changes by **≤ 0.5 %** across the zoom, and it stays under the pointer to **≤ 1.5 px**.

**T11 — cancel.** Start a drag, press Escape.
Pass: back at the starting matrix to **≤ 0.01**, and `canUndo` unchanged.

**T12 — no regressions.** Pen strokes, shapes, text, rotate, delete, copy/paste, form fields, and a picture inside a Form XObject (picked, reported unavailable, not moved). Plus the existing suite: `xvfb-run -a node tests/smoke.mjs`.

### Undo and redo

**U1** Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y each undo and redo one step with the page in focus. **U2** The same with an object picked by the Edit object tool. **U3** The same physical key with the characters an Arabic, Russian and Greek layout produce (dispatch the event with `key` set to that character and `code: 'KeyZ'`). **U4** With the page-number box focused, Ctrl+Z still undoes the document, and a press on the page returns focus to the page. **U5** With a text box open and text typed, Ctrl+Z empties the box and leaves the document untouched.

### The updater

**P1** A fake feed offering a newer version shows the running version and the new one, and a progress bar that advances, with bytes as well as a percentage. **P2** Reaching 100 % shows "Restart to update X" in the chip; clicking it saves open documents first (assert the save happened, then that install was called). **P3** A feed that dies mid-download shows a failure with the reason and Try again, and the chip never keeps showing a live download; a feed that stops sending data for 60 seconds turns into the same failure. **P4** A feed with nothing newer says so, without a modal unless the person asked. **P5** A window that opens after the download finished shows the ready state, not silence.

### The cursor, the log, the size

**C1** For each tool: the pen on every drawing tool, the ordinary arrow on Select and the object tool, `move` over a mark, `nwse-resize` over a handle — and, through a whole drag and a whole resize, the computed cursor on the page, on the viewport and on the element under the pointer all unchanged from the frame before the press. This is T6 run per tool. **C2** The fallback cursor is a crosshair when the pen image cannot load.

**L1** Help ▸ Write Input Log for a Problem turns the log on, shows the path, and one press-and-drag writes pointer, mouse and mark lines to `<user data>/gesture.log`.

**S1** An update from the previous release downloads **under 10 MB** (target ≈1 MB), measured from the main process, and installs successfully. **S2** With the blockmap unreachable, the app falls back to a full download and says so. **S3** The released artifacts are `Inkleaf-Setup.exe`, `Inkleaf-Setup.exe.blockmap` and `latest.yml`, and the portable build is not fetched by the updater.

**The numbers that count as passing, in one line:** translation exact to 0.25 pt, nothing rescales by more than 0.5 px mid-drag, release to final frame within 16 ms, swap invisible to 0.5 px and 5 % contrast, undo exact to 0.01 with one step per gesture, file matrix exact to 0.01 with the picture's bytes untouched, an update download under 10 MB with bytes shown while it runs.

**Baseline to beat.** On the current build a press already starts the drag in its own task — measured on a three-page file: a warm press made no read inside the press and the first move was applied 11.8 ms later; a page that had never been on screen made one read and still had the drag 30.7 ms after the press, with the first move applied 13.1 ms after that. What has not moved is the **drop**: about 165 ms from release to the page showing the picture in its new place, because the page is rebuilt and swapped. That 165 ms is what T2, T3 and T5 are there to remove from the gesture.

---

## 10. Order of work

1. **Model first** (`page-objects.ts`): scan, fingerprint, cache, overrides. No UI change yet. Prove identity survives zoom, redraw and a save.
2. **Gesture layer** (`object-gesture.ts`) behind a flag, driving the model only, with the composite drawn as a plain rectangle. Get the state machine and T1–T3, T9–T11 right before any pixels matter.
3. **Composite** (`object-layer.ts`): patch plus object raster on `live`. T2, T4, T5.
4. **Write-back and undo**: `exporter.ts` reads overrides, `document.ts` snapshots them. T7, T8.
5. **Delete the old path**: `setHidden`, `cutOut`, `holdPicture`, `ImageAnnot.native`, the mouse-event fallback for drags. It must be gone from the codebase, not bypassed.
6. **The smaller items**, each on its own branch if you prefer: undo and redo tests (8.1), the updater (8.2), the cursor (8.3), the log kept working (8.4), the delta update (8.5).
7. **Run the full suite**, fix what the deletions broke, and report the measured numbers against the baseline.

Commit by step, keep each commit buildable, and put the measured numbers in the pull request.

---

## 11. What "done" looks like

- Pressing a picture and moving the mouse moves the picture, on the first move event, with nothing waited on.
- The picture never changes size during a move; a resize follows the pointer exactly and stops when he lets go.
- Nothing jumps, snaps back or goes soft after the release, and the frame after the release is painted in the same 16 ms as any other frame.
- The cursor is the pen on every drawing tool and the arrow on Select and the object tool, and it is the same before, during and after a drag or a resize.
- One gesture is one undo step, and Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y all work, on any keyboard layout, from any focus.
- The updater shows the version, a progress bar, a ready state that survives dismissal and installs on Restart, and it never fails silently.
- An update between consecutive releases downloads a few megabytes, not the whole installer.
- The saved file has the picture exactly where he put it, with its own bytes unchanged.
- The five-mechanism dance (`hidden`, cut-out, held raster, display copy, annotation box) is gone from the codebase.
- A pull request is open, the repo's checks are green, and the note in it lists what changed and what it measured.
