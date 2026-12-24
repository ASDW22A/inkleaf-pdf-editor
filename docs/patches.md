## An edited paragraph keeps its own leading - unversioned

- **Behaviour:** editing a paragraph re-laid it at the default 1.2 line height,
  so a paragraph set with wider leading came back with its lines pulled
  together. The edited paragraph keeps the leading it had; fresh text is
  untouched and still lays out at 1.2 x size.
- **Adaptation:** the leading is measured when the paragraph is lifted and used
  in the four draw and hit-test paths and in the caret box; a mark with no
  measured leading behaves exactly as before. Fifth patch on `f31d04e`, after
  the justified one (`fix-paragraph-leading-f31d04e.patch`).
- **Tests prove:** `tests/text-edit-keeps-leading.mjs` - after the edit the
  baselines are still 20.00, 20.00 and 20.00 apart with leading 1.667, and a
  freshly typed box is still 14.40 at 12 pt.

## Editing a line keeps the face of the words it did not touch - unversioned

- **Behaviour:** editing one line of a text box no longer changes the face of
  the words it did not touch. Before, the whole line was drawn in whatever face
  the edit needed, so an edited line in a file whose own font lacks the typed
  letters came back with every word in that line in a different face. Now the
  untouched runs keep the file's own face and only the letters that need another
  face are drawn in it.
- **Adaptation:** in `exporter.ts`, `drawText` decides once per line whether one
  face can draw all of it and draws that way exactly as before; a line whose
  runs need more than one face goes to `drawMixedText`, run by run, through a new
  private `runFont` above `standardFont`. `fonts.ts` changes `lineRuns` only: it
  marks which runs need their own face. Cut on `f31d04e`
  (`fix-subset-font-keeps-face-f31d04e.patch`) and applied on the text-box work
  without a conflict - it does not touch the box's padding lines.
- **Tests prove:** `tests/text-edit-keeps-face.mjs` - the untouched words are
  drawn in the file's own face (DejaVu), the edited letters in a face that has
  them, and after reopening both are still so, the whole line is still there,
  and the save says nothing about a font switch it did not make.

## Justified text saves justified - unversioned

- **Behaviour:** a justified paragraph came out of the save ragged: the lines
  were drawn at the width of their words instead of stretched to the block's
  edge. In a 300-wide box the saved lines now measure 300.4, 300.0 and 300.6
  where they used to measure 280.0 and 281.9, and the last line is still left
  at its own width.
- **Adaptation:** the hunk is in the line loop of `drawText`, the loop the face
  patch above rewrote, so it stacks third:
  `f31d04e` + face + Arabic Ctrl+Z + this one
  (`fix-justified-text-saved-f31d04e.patch`).
- **Tests prove:** `tests/text-justify-saves-justified.mjs` - the paragraph is
  wrapped into several lines, each of the first three reaches the block's edge
  in the file, and the last line keeps its own width.

## Ctrl+Z and Ctrl+B/I/U work on an Arabic layout - unversioned

- **Behaviour:** with an Arabic keyboard layout, Ctrl+Z and Ctrl+B/I/U did
  nothing in a text box: the editor read `e.key`, which on that layout is the
  Arabic letter. They work now.
- **Adaptation:** `text-editor.ts` reads the shortcuts through `keyOf` from
  `shortcuts.ts` instead of `e.key`. Stacked after the face patch above; both
  write the same region of the text editor and were applied in this order
  (`fix-ctrl-z-arabic-layout-f31d04e.patch`, also cut on `f31d04e`).
- **Tests prove:** `tests/text-edit-undo-arabic.mjs` - the box is given the
  Arabic letter for Z with the key code KeyZ, the letter is typed, the edit goes
  in, Ctrl+Z takes it back out, and the box is still open and still editing.

## A dragged picture moves whole, and a move that can't be made doesn't cost the save - unversioned

- **Behaviour:** a picture dragged on a page is now moved whole, and a move the
  file can't honour no longer costs the save. Before, the core matched a move to
  a drawing by the editor's box within 1.5 pt and lifted only the one drawing it
  matched: a picture the page draws twice in the same place kept one copy
  behind ("a piece left behind"), a box a little off left the move unmatched,
  and an unmatched move stopped the whole save with "1 picture it was asked to
  move was not where it was said to be" - every other change in the file went
  with it. Now a move is matched to the picture object the page draws there,
  found by a survey of the page's own content and the forms it draws, nearest
  box within a quarter of the picture's smaller side; every drawing of that
  object at that place is lifted, so nothing of it stays behind; and a move that
  finds no picture is left out with a line in the save's warnings while the rest
  of the file is written.
- **Adaptation:** `redact::StreamEdits` carries `image_objects` (resource name
  to picture object) and `targets` (per move: the object and the place it was
  found at), replacing `image_names`; a `moved` list records the (object, place)
  pairs already lifted so a second drawing of the same picture at the same place
  goes with the first. `redact_doc` gains `survey_pictures`, `survey_stream`,
  `picture_targets` and `nearest_picture`, and `redact_page_edits` works the
  targets out once per page before any stream is walked. `redact_form` now walks
  a form whose BBox misses a picture a move means, since the picture is in that
  form's own resources. In `lib.rs` an unplaced move becomes a warning instead of
  a problem: only real problems (a font that can't be measured, content that
  can't be read) still stop the save.
- **Tests prove:** in `core/src/redact_doc.rs`,
  `a_picture_drawn_twice_in_one_place_is_moved_whole` (one lift, no drawing left
  at the old place),
  `a_move_finds_its_picture_even_when_its_box_is_a_little_off` (6 pt out),
  `moving_one_drawing_leaves_the_other_copy_of_the_picture_alone` (the same
  picture drawn elsewhere is not lifted),
  `a_picture_in_a_form_whose_bbox_misses_it_is_still_moved`, and
  `a_move_that_finds_no_picture_is_left_out_without_stopping_the_page`. In
  `core/src/lib.rs`, `a_move_that_finds_no_picture_is_left_out_and_the_save_goes_through`
  (the save returns, the file it writes still opens, the warning is there) and
  `a_move_that_finds_its_picture_is_drawn_where_it_was_put`. `cargo test`: 43 in
  the library, 13 in `core/tests`. In the app, the picture suites still pass:
  `tests/picture-move-layer.mjs` (plain, clipped, clipped-near, under-text,
  in-form, rotated, covered, twice, form-twice, two, and the replace/move
  mixes), `tests/picture-select-resize.mjs`,
  `tests/picture-removal-shows-page.mjs`, `tests/picture-cover-keeps-content.mjs`
  and `tests/drag-feel.mjs`.
- **Not done:** an inline picture (BI ... EI) still can't be moved - it has no
  object to draw again, so the move is left out with the warning rather than
  made. And the match still starts from the box the editor sends: a box in the
  wrong place (page rotation leaking into the mark's angle) finds no picture and
  the move is left out. Both are the JS side's to decide.


## Editing a line keeps what sits over it - unversioned

- **Behaviour:** editing a line of the page's own text now leaves the comments,
  links, form fields and other apps' stamps that sit over it exactly as they
  were, on screen and in the saved file. Before, the box the save puts round the
  old words went in as a redaction box, and a redaction box takes out every
  annotation it touches: editing one line silently deleted the link on it, the
  comment over it and the form field beside it, with no warning - gone from the
  file while still on screen. They are kept where they are rather than
  re-anchored: the edit changes the words, and moving somebody else's annotation
  to follow text that reflowed is a guess about what they meant. A redaction box
  still takes them with it, since what sits under one must not survive in the
  file at all.
- **Adaptation:** `RedactJob` grew `eraseAnnots` (`src/renderer/core.ts`), the
  boxes that take annotations out with them; `redactionJobs` fills it with
  redaction boxes only, while an edit's cover and the Edit object tool's delete
  boxes go on in `rects`, which clear the page's own drawing. The core's
  `redact_page_edits` takes them as its fourth list and hands that one to
  `remove_annotations` instead of `rects`; `redact_page` passes its boxes to
  both, so the plain redaction path is unchanged. `notesClearOfRedactions` now
  drops comments only for a redaction box, not for an edit's cover or for a
  replaced picture's.
- **Tests prove:** `tests/text-edit-keeps-annotations.mjs` (21 checks in the
  app: a fixture with a link, a comment and a form field over one line; the edit
  really is a `replace` mark whose cover reaches all three; the saved file still
  has the link with its URI, the comment with its text, and the field with its
  name and value still listed in the form, while the old words are gone and the
  new ones are there; and a redaction box over the same line still takes all
  three with it). In the core,
  `a_text_edit_takes_out_the_line_and_leaves_the_annotations_over_it` and
  `a_redaction_box_still_takes_the_annotations_it_covers_with_it` in
  `core/src/redact_doc.rs`. On the unfixed tree the app test fails its four
  "still in the saved file" checks with `{"annots":[],"fields":[]}`.
- **Not done:** a link whose anchor text is edited keeps its box where the text
  was; it does not follow the new words. Nothing is re-anchored, and the edit is
  never refused.

## The feel of selecting and dragging - unversioned

- **Behaviour:** what a drag does is now said by the pointer, and what it
  touches waits for the frame that shows it. Every handle points the way it
  stretches: a corner along its own diagonal (nwse or nesw, whichever corner it
  is), a side along the one axis it runs across, and Edit object's turning knob
  a round arrow of its own instead of a grab hand. A handle is drawn as an 8px
  block with a 2px border inside it, and can be grabbed from 16px away. A moved
  or resized mark lands on whole screen pixels, so its edges are crisp at any
  zoom; Shift puts it wherever the pointer is. A drag that changes the document
  is applied at most once every 16ms, however fast the pointer reports. Escape
  in the middle of a drag puts the object back exactly where it was, with no
  undo step and nothing the file does not have. And a turned picture is now
  resized on its own frame: its eight handles sit on the picture, not on the box
  it covers, so a side handle stretches the picture instead of moving an edge of
  empty box around it.
- **Adaptation:** the hover state a handle reports is now `handle-nwse`,
  `handle-nesw`, `handle-ns` or `handle-ew` for every tool that shows handles,
  not only Select on a placed picture, so `tests/picture-select-resize.mjs` had
  one expectation widened from `handle` to any of the four. The handles moved
  from `pictureHandles(box)` to `pictureFrame(picture)` in geometry.ts, which
  returns the same eight points for an unturned picture. `EditorDoc.same` now
  compares a page's marks one by one rather than the list by identity: a change
  that is put back — a cancelled drag — replaces the list while holding the very
  same marks, and the file has none of that work.
- **Tests prove:** `tests/drag-feel.mjs`, 63 checks in the app: each handle's
  pointer and cursor (Select's eight on a picture, a drawn box's four corners,
  Edit object's four and its knob); the handle's pixels read off the marks layer
  (10px tall with 6px of white before, 8px with 2px of border and 4px of white
  after); the grab square measured by walking the pointer out until the handle
  stops answering (15px before, 17px after); a 40.4px move landing on
  213.000, 296.000 before the change and on the grid after, and Shift leaving it
  at 253.400; Escape putting a move and a resize back with no undo step and the
  document still clean; a 30°-turned picture whose four sides and four corners
  answer as handles and whose right side stretches it from 168.5 to 200.8 with
  the opposite edge held still; and 240 pointer moves in 483ms costing 238
  document updates before and 30 after, one per frame, on a small page and on a
  2400x3200pt one, with no frame gap over 17ms.
- **Not done:** a turned picture's *box* still stays axis-aligned, so what the
  selection covers is what the picture covers; only the outline and the handles
  follow the picture. Undoing a drag mid-gesture with Ctrl+Z is still not a way
  out of it — Escape is.
# What shipped, patch by patch

One line per patch: what it changes for the person using it, what had to change
to land it on today's tree, and what its tests prove. The patches were written
against an older tree, so most of them arrive as a specification to implement
rather than a diff to apply; this is the record of what was actually done.

## Prepare to send - v3.4.73

- **Behaviour:** Tools > Prepare to Send makes a copy that is safe to hand over
  and leaves the document you have open exactly as it is. The copy drops the
  file's identifier and its author, program and date, strips scripts, actions,
  attachments and risky or hidden comments, flattens annotations and form fields
  into the page, and can keep the form fillable if asked. The dialog says what
  it removes and what it draws in, before it writes anything.
- **Adaptation:** the strip pass that used to live inside the PDF/A converter is
  now `src/renderer/pdf-clean.ts`, shared by both, so there is one
  implementation. The form default stays flatten. A test seam was added: an
  unpackaged build may name a folder in `INKLEAF_SAVE_COPY_TO`, because a test
  that drives the copy end to end cannot answer a native save dialog.
- **Tests prove:** `tests/prepare-to-send.mjs` (60 checks: the strip pass, the
  fingerprint test that unzips the original page's /PieceInfo and proves the copy
  has none, odd forms, a locked file refused in plain words, and that the Rust
  prune is called once with the copy and what it returns is what the copy
  becomes), and `tests/prepare-to-send-app.mjs` (10, in the app: the dialog says
  what it removes; the copy is written through the app's own save path; the file
  on disk is byte for byte unchanged by hash; the copy opens with no marks, no
  form field, and a click where the field was starts no typing).
- **Fixed after the first build was withdrawn:** the Tools menu the person
  actually clicks is the hand-built list in app.ts, not the shared MENU table,
  so the first cut had the ribbon button and All Tools but no Tools > Prepare to
  send. Withdrawn as 3.4.72 and shipped as 3.4.73 with that entry, with the
  flattening section and the form choice hidden when a file has nothing to
  flatten, and with "Open in a new tab" as the primary result button.
- **A signed original (3.4.86):** the copy is a new file, so a signature in it
  no longer holds, and the window says so before it writes anything ("This PDF
  is digitally signed. The prepared copy will show the signature as the document
  having changed, not as valid."). That sentence shipped in 3.4.73 but had never
  been tested, because there was no signed fixture. There is now:
  `tests/fixtures/signed.pdf`, made by `tests/fixtures-src/signed/make.mjs` - a
  signature field carrying a value, which is what the app reads, and explicitly
  not a cryptographic signature. What 3.4.86 adds is the same statement in the
  run's report: a macro that prepares a signed file writes "signature no longer
  holds" in that file's row, so the person reading the report tomorrow sees it
  too. The original is byte-identical afterwards.

## Resizing a placed picture with Select - v3.4.74

- **Behaviour:** a placed picture can be resized with the Select tool: eight
  handles, a corner keeps the shape unless Shift is held, a side stretches one
  axis with the opposite side held, the cursor follows the handle, and there is
  no turning knob in Select. Edit object keeps exactly what it had - four
  corners and the knob - and a picture the PDF itself drew still belongs to it.
  The two paths coexist; nothing was replaced.
- **Adaptation:** the viewer hook became `handleSet()` ('annot' | 'picture' |
  false) instead of a boolean, so each tool asks for the set it wants.
- **Tests prove:** `tests/picture-select-resize.mjs`, 46 checks: eight handles
  with their cursors; a corner drag keeps the ratio at 2.000; Shift frees it to
  7.000; a side stretch leaves the height at 32.00; the saved PDF's matrix
  matches the screen box exactly and matches again after reopening; and the
  same picture resized with Edit object in the same build, matrix exact too.
- **Known gap:** a *turned* picture (angle other than 0) resized by a Select
  side handle is not covered. The suite's matrix helper reads the `cm` of an
  unturned picture, and composing the rotation into the expectation was not
  something to invent here. The code path is the same one that handles the
  turned picture's corners, but that is an argument, not a check.
- **Pre-existing, not this change:** `tests/object-text-lift.mjs` fails one
  check, "and the box that removes them covers the place they came from", and
  fails identically on a clean tree.

## Search a folder of PDFs - v3.4.75

- **Behaviour:** the sidebar's search rail takes a folder and searches every
  PDF in it, with the folder's path above the box, a result row per file showing
  its pages ("p. 1, p. 4"), a click opening the file at that page with Find on
  the hit, Stop while it runs, and Search again after a stop. A file with no
  text says so (a scan), and a form, a damaged file, a file that moved, one that
  needs a password and one that could not be read each say which they are. Only
  the list scrolls, so Stop, Search again, the folder name and the box stay on
  screen.
- **Arabic:** the index stores the page's text in the same folded form the Find
  bar compares with, and a typed word goes through the same fold - so the
  spellings that differ by harakat or by an alef's form find each other in a
  folder search exactly as they do in one document.
- **On disk:** a folder's text is kept in one index file per folder, keyed by
  size and modification time, so a second search is quick and a search after a
  restart answers without opening a PDF at all. Measured on 20 two-page files:
  first search 3,610 ms, second 135 ms, third 129 ms; after a restart with every
  file made unreadable, 183 ms with all 20 still found.
- **Adaptation:** the series arrived as six commits whose base was older than
  today's tree and conflicted additively in eight of nine files; it was rebuilt
  on today's blobs and merged file by file. The stylesheet block went in whole
  with braces counted (1478/1478, 23 rules added). 28 Arabic strings were
  written for the new labels, so i18n exits 0 with --missing ar {}.
- **Tests prove:** `tests/folder-search.mjs`, 17 checks: a first search reads the
  folder; a search after a restart uses the stored text and is quick; the index
  is one file for the folder; the rail opens with no file open; and the Arabic
  spellings all return the same files.
- **Known gaps:** the index is keyed on size and modification time, so a file
  edited in place while keeping both would serve stale text; and a deep folder
  path truncates with an ellipsis rather than wrapping.

## Run a macro over a folder - v3.4.76

- **Behaviour:** Tools › Run a macro… (and All Tools, and the shared menu) builds
  a named set of steps and runs it over a folder of PDFs. The builder takes a
  folder, a name and two lists of steps: **Change the document** (page numbers,
  header and footer, watermark, background, crop margins, rotate) and **Finish
  the file** (compress, prepare to send, convert to Word, HTML or Markdown).
  Each step opens the window the single-file command already opens, run against
  a blank page, and keeps what that window set - so build time and run time share
  one set of defaults. A conversion is always last and only one is allowed; Split,
  Merge and Print are not steps, because they break one file in, one file out.
- **What a run does:** one output per input, into a new folder beside the source
  named after both ("Invoices (Compress and number)"), never inside it. One file
  failing is a row in the report, never the end of the run. A file that needs a
  password is skipped and named; one that opens with restrictions runs and its
  row says "protection removed". A taken name counts up ("a (2).pdf") and the
  report names both sides. The report is on screen and written as report.txt in
  the output folder.
- **Structural, not promised:** the run only reads the inputs and only writes
  into the output folder, one file at a time, and only after every step has
  succeeded; the output write refuses a target equal to any input; every write
  goes through the app's safe write (temp beside the target, then rename).
- **Adaptation:** the picture watermark's step carries the picture's data URL,
  because WatermarkPicture.asset only means something inside the file it was
  picked in. The builder reopens after each step is captured, because the app has
  one modal at a time. compress and prepare gained a small capture mode that
  returns their settings instead of applying them.
- **Tests prove:** `tests/macros.mjs` (30 checks: what may be added, the order
  the run applies steps in, moving within a group, the output folder name, the
  (2) rule, the report's three outcomes and its wording, the macro as a file);
  `tests/macros-run.mjs` (22 checks: seven files where the damaged one fails by
  name and the locked one is skipped by name, five outputs, no output for either,
  report.txt naming both, a stop ending the run, a conversion naming .docx, two
  files with one name not overwriting each other, a restricted file's row saying
  the protection went); `tests/macros-app.mjs` (16 checks in the real app on the
  same seven files: five outputs beside the source, every input byte-identical by
  sha256, no temp file left, report.txt naming the damaged file).
- **Fixed after it shipped (3.4.77):** the builder could not add its first
  step, and once steps were in, Save and Run did nothing at all - no error, no
  toast. Both were guards resolving against stale state: the check that a macro
  has a name and a step ran on every button including the ones that come before
  that condition, and the name lived only in the field, which was rebuilt empty
  after every step. The panel also never closed when a run ended and grew until
  Stop fell off the bottom of the window. All three are fixed, and
  `tests/macros-builder.mjs` now presses Save and Run in the real app - it goes
  red on the old code (four checks) and green on the fix, which is the proof the
  earlier suites could not give.
- **Known gaps:** a macro cannot hold a range of "the current page" or "the
  selected pages" (refused when it is built); OCR, password protect, enhance and
  repair are not steps in v1; the report is written even when the person stops
  early, so it lists only the files that were reached.

## The app icon - v3.4.78

- **Behaviour:** the app's icon is the one he chose: a sumi-e leaf over a rolled
  scroll with a red seal, on cream paper inside a rounded tile, with everything
  outside the tile transparent so it does not sit in a dark box in the taskbar.
- **Where it is now:** the build's icon resource for the Windows installer and
  the exe (`build/icon.ico`, 16 to 256), the macOS and Linux build icon
  (`build/icon.png`, 1024), the BrowserWindow icon the taskbar and window
  switcher read (`icon.png`, copied beside the app by `scripts/build.mjs`), and
  the tray icon, which is made from that same file at run time.
- **Not changed:** the in-app pictures (the toolbar's own marks) are drawn from
  the icon set and are not the app icon; the file-type thumbnail in the Windows
  explorer comes from `build/thumbnails`, which still holds the old picture.

## A paragraph is edited on its own edge - v3.4.79

- **Behaviour:** the box a paragraph is typed in opens on the paragraph's own
  alignment: an Arabic paragraph at the right, a centred one in the middle, a
  left-aligned one at the left, and justify stays justify. A paragraph with no
  alignment recorded takes the edge of its first letter, so "عقد إيجار — Invoice"
  starts at the right and "Invoice — عقد إيجار" at the left. How the words are
  drawn on the page does not change; only where they sit while they are typed.
- **Why it was wrong:** the box hardcoded `textAlign: left`, with a comment
  saying it matched how the page draws the text. That was true only for a
  left-aligned paragraph, which is why an Arabic paragraph looked laid out
  backwards the moment it was opened for editing.
- **Adaptation:** the rule lives in its own file, `src/renderer/text-align.ts`,
  with no imports, so it can be tested in bare node; `text-editor.ts` calls it.
- **Tests prove:** `tests/text-align-rule.mjs` (7 checks: right, centre, left,
  justify, an unaligned Arabic paragraph at the right, an unaligned English one
  at the left, and mixed text taking the edge of its first letter) and
  `tests/text-align-edit.mjs` (4 checks in the app: three paragraphs put on the
  page and opened in the editor, right/centre/left read back from the box's own
  computed style).
- **Known gap:** a paragraph lifted from a page by double-clicking one of its
  lines is not covered by the app test; it carries the page's own alignment, so
  it follows the same rule, but the test makes the annots rather than clicking.

## A downloaded update installs only when he presses Restart - v3.4.81

- **Behaviour:** an update is found on its own, offered, downloaded on his
  click, and then waits. It installs when he presses **Restart now** in the
  ready bar, and at no other time: closing the app no longer installs it.
- **Why it changed:** `autoInstallOnAppQuit` was true, so electron-updater's
  quit handler ran the silent installer on an ordinary exit. Nothing downloaded
  without a click and nothing restarted while the app was open, but a person who
  closed the app after a download got the update installed without ever
  pressing Restart, which is not the ready prompt he asked for.
- **Where the Restart is:** the ready state of the update bar, which stays while
  an update is downloaded and waiting (it can be dismissed for that version, and
  comes back the next time the app starts). Turning the flag off leaves Restart
  as the only install path, so the bar must stay reachable - it does, and the
  bar is what `test:updateflow` drives through every state.
- **Tests prove:** `tests/update-policy.mjs` (3 checks: finding an update never
  starts a download, an ordinary quit installs nothing, and the Restart path
  still calls the installer).
## Compress says the size before it makes the copy - v3.4.82

- **Behaviour:** the compress window works the compression out as it opens and
  says what the copy would be - "About 3.2 MB, 40% smaller" - before the person
  commits to anything. Choosing another level works that level out and updates
  the line. **Compress** then makes the copy and offers it; **Cancel** writes
  nothing. A file that is already as small as it can get says so instead of
  offering a pointless save.
- **Nothing is touched either way:** the document stays as it is, the original
  file is never written, and the copy is only made after the person accepts.
- **Adaptation:** the estimate is the real compression, kept per level and
  reused when the person accepts, so the number shown is the number produced -
  "about" is only a word about the size, not a guess. The level a macro captures
  still returns without compressing.
- **Tests prove:** `tests/compress-estimate.mjs` (5 checks in the app: the window
  says the size before anything is saved, another level updates it, cancelling
  leaves the file byte-identical by sha256, no page errors).
- **Known gap:** the estimate costs the same work as the compression, so a very
  large file now does that work twice when the person switches levels and back;
  the result is kept per level, so it is at most once per level.

## An answer typed while a save is written stays unsaved - v3.4.84

- **Behaviour:** a save writes the state it snapshotted. An answer typed after
  that snapshot but before the bytes reach the disk is not marked as saved: the
  window still says the document has unsaved work, and the next save writes it.
- **Why it needed a test:** the fix shipped in 3.4.54 and had never been proved,
  because the window cannot be widened from a fixture - the snapshot is taken
  the moment the script lets go. So the app now holds the save itself, between
  the snapshot and the write, behind a hook that exists only in a build that is
  not packaged: the main process registers the channel only when
  `app.isPackaged` is false, and the preload exposes it only then, so a shipped
  installer has no such channel to call and cannot be talked into holding a
  save. The hold is also off until a test arms it, and it releases itself after
  fifteen seconds, so a forgotten release cannot hang a save. That last part is
  not decoration: the first cut of this shipped with the hold always on, and CI
  caught it - every save in the smoke suite waited fifteen seconds for a test
  that was not there, and the autosave section timed out. 3.4.83 was withdrawn
  for that.
- **Tests prove:** `tests/save-window.mjs` (7 checks in the app: the hook exists
  in an unpackaged build, a mark makes the document dirty, a save is started and
  held, a second mark is added in the hold, the save finishes, the document is
  still dirty afterwards, and both marks are on the page). It goes red on
  exactly one check when `markSaved` is given the current state instead of the
  snapshot - which is the bug 3.4.54 fixed - and green when the snapshot is
  honoured.

## A print the form refuses ends in a stated result - v3.4.85

- **Behaviour:** a form's own prePrint check runs before anything is built or
  sent. If the form says anything - "Validation Error", a warning, a last
  question answered - the print ends there, in one window that says so, and
  nothing reaches a printer or the print dialog. If the form never answers at
  all, the print ends the same way rather than waiting forever.
- **The words, approved before shipping:** title "The form stopped the print" /
  "أوقف النموذج الطباعة"; body "The form's own check stopped the print, so
  nothing was sent to the printer. {message}" / "أوقف فحص النموذج الطباعة، فلم
  يُرسل شيء إلى الطابعة. {message}", where {message} is the form's own words in
  its own language. One button, Close: a form that refused is making a decision,
  and a way round it would make the check theatre.
- **The bound, and why it is generous:** the form gets 60 seconds to start and 2
  minutes for the check itself. A slow form must make the print wait, not lose
  it; only a form that speaks or goes silent for two minutes ends the print. The
  never-answered wording is its own sentence ("The form's check did not
  respond.") rather than a fragment hung off the other.
- **Tests prove:** `tests/print-refused.mjs` (7 checks in the app on the IMM 1344
  form: a year of letters, the print ends in the stated window, the words say
  nothing was sent, the form's own words are in it, no preview is built, nothing
  spins after the window is closed, no page errors).
- **Known gap:** the form's message box is raised while its queued work runs, so
  the flush had to move inside the hold; a form that raises a box outside that
  window (from a timer, say) would still show it as an ordinary dialog.

## An update downloads by itself, and installs only on Restart - v3.4.86

- **Behaviour:** the check runs at start and every six hours; when there is an
  update it downloads on its own and the bar shows the real percentage; when it
  is ready the bar says so and offers **Restart now**. Nothing installs on an
  ordinary quit.
- **Why it changed:** `autoDownload` was false, so nothing downloaded until the
  person clicked - and what he asked for was a bar with progress and a Restart
  he presses, not a download waiting on him. `autoInstallOnAppQuit` stays false:
  that one would install an update he never agreed to install, on a plain quit.
- **The second half of the report, on the download not being the whole story:**
  a 160 MB download that ends with the app still on the same version is not
  explained by this file. What the code does is: `update-downloaded` sets ready
  and says so; the strip renders that state with "Restart now"; the button calls
  `installUpdate()` → `quitAndInstall(false, true)`; the installer is the
  per-user NSIS one from `latest.yml`, whose `path` and `sha512` match the
  published asset. Every one of those is exercised by `test:updateflow` with a
  fake updater and none of them needs a live feed. What cannot be seen from
  here is what happened on his machine, and the app already writes it: the
  update path logs every decision to the debug log (`gesture.log`, written by
  `src/main/debug-log.ts`) - "updater loaded", "offered", "downloaded N%",
  "downloaded <version>, ready to install", "quitting to install the update".
  That file is the evidence, and it is one message away.
- **Tests prove:** `tests/update-policy.mjs` (3 checks: the download starts by
  itself, an ordinary quit installs nothing, Restart still installs) and
  `test:updateflow` (the whole state machine, green).

## The Restart that installs - v3.4.88

- **Behaviour:** pressing **Restart now** in the ready bar installs the update
  and the app comes back on the new version.
- **What was wrong, from the reproduction on a Windows runner:** the whole chain
  worked up to the press. The bar offered, the download completed (updater.log:
  "New version 3.4.87 has been downloaded to
  C:\Users\...\AppData\Local\inkleaf-updater\pending\Inkleaf-Setup.exe"),
  the ready state arrived, and the press reached the updater ("quitting to
  install the update"). Then: "Executing: ...\pending\Inkleaf-Setup.exe with
  args: --updated,--force-run" - and thirty seconds later the installed exe
  still reported 3.4.82. The args had no `/S`: the app asked for the installer
  to run **with its own wizard**, so the update waited on a window nobody was
  going to fill in. On a machine with no one at the screen, that is exactly the
  "downloads and nothing happens" the person reported.
- **The fix:** `quitAndInstall(true, true)` - silent, and run the app again
  afterwards. An in-app Restart is the person's decision already; a second
  wizard is not a confirmation, it is a place for the update to get stuck.
- **Tests prove:** `test:updateflow` now asserts the install call asks for a
  silent install that runs the app again, and it goes red on the old `false`.
  The end-to-end proof is the Windows reproduction workflow, which installs a
  published version, updates it, presses Restart and reads the version back from
  the installed exe.
- **Proven, 18:53:** the reproduction ran 3.4.88 updating itself to 3.4.89 and
  the installed exe reports 3.4.89. The updater's own line changed from
  `--updated,--force-run` to `--updated,/S,--force-run`: the installer ran
  silently, finished in under fifteen seconds, and the app came back on the new
  version. The same run's bar read "Updating to 3.4.89 - 18% of 0.8 MB", so the
  delta moved a version bump in under a megabyte.

## The proof of the silent install - v3.4.89

- **Behaviour:** none of the app's own. This version exists so the version
  before it can be observed doing the thing it claims.
- **Why it is needed:** the update path is exercised by installing a published
  version, letting it update itself, pressing Restart and reading the installed
  exe afterwards. The app that presses is the app that is installed - so the
  silent install added in 3.4.88 can only be seen from 3.4.88 upward. The run
  against 3.4.82 was green and proved nothing: the log showed the old call's
  `--updated,--force-run` with no `/S`, exactly as the old code should.
- **What it carries:** the reproduction itself got honest. It records, at 5, 15
  and 30 seconds after the press, whether the app process is alive and whether
  `Inkleaf-Setup.exe` is running; it stops only the app, never its children, so
  a run cannot kill the installer it is measuring; and it polls the installed
  version to a 120-second deadline instead of reading it once. A per-user NSIS
  install takes longer than one sample, and a fix scored as a failure because
  the check was impatient is worse than no check.
- **Tests prove:** nothing new in the app. The proof is the reproduction run
  from 3.4.88 to 3.4.89, and its four numbers are recorded with the release.

## Micro-refinement, first batch - v3.4.90

Five patches from four agents, merged one at a time, each gated on the exact
tree it landed on. Nothing here changes what the app does; it changes how it
feels and how it says what it does.

- **The ribbon fits.** The Font group's clipped zoom and its scrollbar are gone,
  the pressed state is a different colour from hover, the group labels show in
  Arabic, and Undo mirrors in Arabic. The ribbon draws its own tooltip card, so
  a button's words live in `data-tip`; the tooltip test reads that and still
  asserts the same words.
- **The ribbon panel's height is a floor, not a cap.** At a narrow window the
  panel scrolls sideways and the horizontal scrollbar was being taken out of the
  panel's own height, costing every group its bottom 10px - the group label.
  Measured at 760x520: File's panel was 104/94 before, 104/104 after; File,
  Clipboard and Font all read in full. Deliberate side effect, kept: below about
  987px, switching between a scrolling tab and Convert or AI moves the page 10px,
  rather than reserving scrollbar height everywhere and leaving dead space at
  1280.
- **Dragging and resizing feel direct.** A cursor per handle (corners used to
  say nwse everywhere), 8px handles with a 2px border and a 17x17 grab square
  (15x15 before), snap to whole pixels with Shift to free, a 16ms cap on document
  updates during a drag, and Escape putting the object back exactly.
- **A turned picture resizes from its own sides.** Before this, a side handle on
  a turned picture changed its box without moving the picture at all. With the
  fix forced off, `tests/drag-feel.mjs` goes red on "a turned picture stretches
  from its side" and "with the edge across from it held still"; with it, both
  pass. A cancelled drag also no longer leaves the document marked unsaved.
- **One frame for every dialog.** `.modal-head`, `.modal-body`, `.modal-actions`:
  one scroller (the body), the button row outside it, one primary per dialog, Tab
  kept inside the dialog, Enter meaning the primary except in a textarea or on a
  button you tabbed to, and a remembered size and place for the large dialogs
  under `inkleaf.dialog.<name>` - namespaced so it cannot collide with a document
  id. In the watermark window the OK row used to sit below the fold with two
  nested scrollbars; it is now pinned with the content scrolling under it.
- **Arabic reads as Arabic.** Counts inside a sentence take Arabic-Indic digits
  (٣ صفحات) while values keep the Western ones (a version, a page number, a
  margin in points), `dir="auto"` on document and user data, every letter-spacing
  routed through a `--track` variable that goes `normal` for rtl, a 1.6 line
  height in the text edit box, and the compare view's Before/After badges moved
  into the translation table with قبل/بعد.

**The check that had to change, and why it was the check:** `tests/smoke.mjs`
asserted that a run-time plural message contained a bare ASCII `3`. That passes
only while Arabic is getting Western digits in a count, which is exactly what the
digit rule stopped. The app now says "٣ صفحات" for three pages in Arabic, and the
check asks for that - `٣` for Arabic, `3` for Hindi and Japanese, verified in all
three against the built app. The red CI on the first cut of this batch was that
check, not the app.

**Found and fixed during the merge, not in any patch:** the new digit rule
rounded every value to a whole number, so the line-weight row read "1 pt 1 pt 2
pt 4 pt 8 pt" - a 0.5 pt line shown as a whole point. `arabic-window-shots`
caught it. `valueDigits` now keeps a fraction when the value has one and trims
only float noise.

**Not run in this environment:** the smoke suite's PDF/A validation step. The
gate's python has pikepdf 9.5.2, which does not offer the `pdfa` extra at all
(`pip install "pikepdf[pdfa]"` answers "does not provide the extra 'pdfa'"), so
that step stops there. Every other suite ran. `tests/header-footer-shots.mjs`
did not finish inside two minutes in this sandbox and was not used as evidence;
`tests/page-select.mjs` hangs in its second scenario (a second window) on the
original code too, so that hang is the sandbox, not this batch.

## Micro-refinement, first batch - v3.4.91 (3.4.90 was withdrawn)

The same five patches as the withdrawn 3.4.90, plus the two fixes its CI found.
3.4.90 was deleted - release and tag, both verified 404 - and the number is not
reused. Nothing in the app was wrong: both red runs were checks that could not
pass, and one of them could not even run.

- **The digit check asked for the old rule.** `tests/smoke.mjs` wanted a bare
  ASCII `3` in a run-time plural message, which only passes while Arabic gets
  Western digits inside a sentence. The app now says "٣ صفحات", and the check
  asks for the language's own digit: `٣` for Arabic, `3` for Hindi and Japanese.
- **The drag suite could not run on a runner.** It called
  `mkdirSync('/downloads')` unconditionally; a CI runner has no such path and the
  step died with EACCES before a single check ran. It now falls back to a
  temporary folder, so the pictures go to /downloads here and anywhere else
  works too.

Whole-tree CI on 191cc40 is green: every step, including the two new suites
(Selection and drag feel, One frame for every dialog).

## The overnight batch - v3.4.92

Ten changes from the overnight fix wave and two audits, merged one at a time and
each gated on the tree it landed on. Two of them are the reason this release
exists at all.

- **A replaced picture stays replaced, and the old one is gone.** Replacing a
  picture in the object panel used to draw a white box over the photo and leave a
  black image in the file; replacing it from the inspector did nothing at all
  while the app showed the new picture. Both routes now carry their own cover -
  the box the save takes the old picture out with - painted under the picture on
  screen and in the file, a point wider on every side and clamped to the page.
  Copies of such a mark carry no cover, so pasting one never blanks a page.
- **Two windows on one file no longer overwrite each other in silence.** The
  on-disk stamp was one map shared by every window, so the second window's save
  compared equal to the stamp the first had just written and replaced it without
  a prompt. Each window keeps its own now, and a restored tab gets one on the
  first save it makes. The prompt no longer blames "another program", because in
  this case the other writer is this app.
- **A protected PDF asks before a save takes its protection away.** Keep
  Protection, Save a Copy is the default: the copy is written beside the original
  as "(copy, still protected).pdf" with the file's real permission bits, and the
  tab carries on as the copy. Cancel writes nothing.
- **The scanner dead end is gone.** With a driver that never answers, the dialog
  used to sit on "Looking for scanners…" for a minute with Scan page looking
  live. The search is bounded as a whole (8 s), the backstop behind it at 10 s,
  and with no device the list says so, the buttons are greyed, and the dialog
  points at the camera and photos. Disabled buttons now read as disabled on the
  dark theme too - the fill carries it, not only the ink.
- **A narrow window folds what does not fit** instead of cutting it: the command
  bar gathers the overflow behind a "…", the rail scrolls with a fade and keeps
  its show-names button, the ribbon gets a chevron.
- **A new text box follows its words.** In an Arabic document a new box used to
  open flush left and stay left; it now takes the edge of its first strong letter
  and the bar shows that edge. Alignment is not sticky on the pen.
- **An undone XFA answer shows the form's formatting** ("$1,234.50", not
  "1234.5"). Display only; the data was always right. `tests/xfa-undo-display`
  proves it on the fixture's own display-pattern fields, which were there all
  along inside a Flate-compressed XFA packet - searching the PDF's bytes for a
  `<picture>` element finds nothing, which is why the first pass thought no
  fixture existed.

**Repairing older files:** Arabic typed into a text box, an edited line, a header
or footer, or a watermark in a file saved by builds before 3.4.70 can have the
wrong text layer baked in, so search and copy give the wrong word. Opening such a
file in this build and saving it repairs it. A file whose marks were flattened -
printed to a new PDF, or run through another tool - cannot be repaired and has to
be retyped. Form fields were never affected.

**Test coverage added:** `scan-dialog-routes`, `arabic-textlayer`,
`two-windows-same-file`, `page-cursor`, `new-text-box-align`, `redact-notes`,
`replace-picture`, `protected-save`, plus CI steps for `layout-narrow` and
`dialog-frame`, which had suites that nothing ran. `tests/arabic-textlayer.mjs`
is the one that closes the hole the ligature suite left: 42 words covering the
shared glyph body of ب ت ث ن ي - it runs here in about 100 seconds, and it is the
one suite of the batch that is not wired into CI, because on the runner it ran
past 29 minutes without finishing and blocked the run. Its step comes back when
the hang is understood; the test file is in the tree and runs by hand.

**Held back after CI caught it:** an Arabic password with bidi punctuation that
could not protect or open a file is fixed and out of this build. Its own check -
that qpdf refuses the copy without the password - is red on the runner and green
here, and that is the check that would tell us whether a protected copy is really
protected, so it does not ship unresolved. The vendored lopdf came out with it.

**Held back after CI caught it:** a picked thumbnail following the current page,
and the page mark holding the destination during a jump, are reverted out of this
build. The smoke section "The page you were on, after closing a tab" came back
with the restored place as -1 instead of 1 - opening a document and landing
nowhere - and that is worse than the stale pick it fixed. The reading-place
restore needs a direct test before this change returns.

**Held back after CI caught it:** keeping a reply note that sits outside every
redaction box is a real fix and it is not in this build. On the smoke suite's own
redaction fixture it left "REPLYSECRET" in the saved file - a reply under the box
surviving the redaction - and a redaction that leaves text behind is worse than
one that takes a reply with its comment. The commit was reverted; it goes into
3.4.93 once the reply's own geometry can be trusted for a reply read back from a
file.

**Known gaps, recorded not fixed:** `core/src/redact_doc.rs` still drops a
comment's replies for comments the app has not adopted; a saved reply loses its
"in reply to" link even when nothing is redacted; a disabled button sweep for
normal-use controls is still owed. Not run in this environment: the smoke
suite's PDF/A step (pikepdf 9.5.2 has no `pdfa` extra).

## The Foxit pass - v3.4.93

Six changes, merged one at a time and each gated on the tree it landed on: the
print window rebuilt, the three surfaces the parity work asked for, the picture
move fix in its second attempt, the picture panel, and one repair that the
parity work itself made necessary.

- **The print window opens at once.** A long document used to show a blank
  window for about four seconds while every page was drawn; the window now opens
  before anything is drawn and draws pages on demand, so it is usable in about
  half a second. One page at a time, with a slider, arrows and a typeable
  counter; the settings sit in two columns in Foxit's arrangement and fit
  without a scrollbar at 1440x960 and at 1280x720 in both languages; the
  machine's real printers are listed, with Properties and copies. The form's
  refusal still comes first and in its approved words.
  *Proven only as far as its empty state:* the printer list and the Properties
  button, because there is no printer in the build sandbox. Nothing here claims
  they work on a real machine.
- **The Home tab in Foxit's order, and the text properties beside it.** The Home
  tab is a compact row of small buttons in Foxit's order, with gaps kept where
  Foxit has a command this app lacks; the font, size and colour row, B/I/U, the
  four alignments, the presets and the custom chip moved to the text panel. The
  two land together because the Home tab gives up the ribbon's font group and
  the panel is where those controls now live. The first version of this was sent
  back: at 1280 the row was 50px wider than the window and the end of it hid
  behind a chevron.
- **The pages strip in Foxit's order.** The strip's icon row and its thumbnail
  menu follow Foxit's order. Nothing is dropped and nothing added.
- **Moving a picture no longer cuts it, and replacing one still replaces it.**
  The first attempt at this shipped and was reverted the same morning: a picture
  being redacted was lifted under the cleaned copy's name, so the blanked copy
  was drawn twice and the replacement landed beside it, and a lifted picture
  kept its resource name in the page's `/XObject` dict, so the old bytes stayed
  reachable. Both are fixed, the second by pruning names nothing draws any more.
  The counts are the whole claim and were counted by hand, not read off the
  patch's table: a moved file holds one image, a replaced file holds two, a
  moved-then-replaced file holds two and not three.
- **The picture panel says what the picture is.** Picked a picture and the panel
  names it: its pixel size read from the page's own operators, so it is known
  before the picture has ever been moved, plus the box in points, the kind, and
  whether it can be replaced or only removed. The picture controls sit on the
  panel instead of the command bar.
- **Repair: the foreign-mark panel says where the mark came from.** The panel
  rework above moved every hint into the header's tooltip, so the sentence that
  explains a mark another app drew - "Made in another PDF app. You can delete
  it; to change it, use the app it came from." - was only reachable by hovering.
  That one panel renders it as text again, and a check reads the rendered panel,
  not the source: the hint must have a real box and the same sentence must be
  absent from the tooltip, so it cannot drift back. Reverting the fix turns both
  that check and the original one red.

**Not in this build, recorded:** the redaction reply-note fix held out of 3.4.92
is still held - the reply's geometry cannot be trusted for a reply read back from
a file. The five orphan commits on the build clone's local main are not merged.
The Arabic-password patch stays out of the queue. The ribbon tabs for Insert,
Pages and Review are gated and go into 3.4.94.

## The Foxit pass, second batch - v3.4.94

Four changes and one repair, each gated on the tree it landed on, then the whole
tree gated once in CI before the tag.

- **Insert, Pages and Review in the Home tab's shape.** One row of small buttons,
  thin-rule groups, no captions, in Foxit's order, with gaps only where Foxit has
  a command this app does not. The page operations fold into Pages, so the
  Organize button and its menu leave the command bar - every command it held is on
  that tab, checked by walking the running window rather than the source. Labels
  are shortened to one line each and the suite now proves it: it walks each label
  character by character with a text range and fails if a break falls inside a
  word or a label sits on two lines, at 1440 and 1280, in the English window and
  in an Arabic one.
- **Two guards born from a catalogue that lost sixteen English lines.** The window
  now records any string it looks up in a non-English language with no catalogue
  line, and the Arabic pass fails on anything in that list and asserts the five
  Edit object chips carry no Latin letters; and `scripts/i18n.mjs` follows tables
  and keeps the lines it cannot see, reporting how many it kept. The catalogue is
  checked key by key against the tree it lands on - 2254 English and 2301 Arabic,
  none lost - and re-running the collector on the merged tree changes nothing.
- **Highlight and Note carry an opacity, and the screen matches the file.** Both
  get the 100/75/50/25 row the Draw tool already had, and the value rides on the
  mark, so three highlights at three strengths save as three ExtGState alphas.
  The canvas drew highlights as a solid fill while the file already stored them at
  0.5, so a highlight looked solid while you placed it and translucent after a
  save and reopen; the canvas now multiplies by the mark's own alpha, and a
  highlight no longer changes appearance when the file is saved.
- **The app icon, rebuilt from one master.** `build/icon-master.png` is the single
  source and `scripts/make_icon.py` generates every other size from it - the 1024
  PNG, the ICO, the flatpak 256, the four Store tiles, the website favicon and its
  32/48/180 - so they cannot drift; re-running it reproduces all fourteen files
  byte for byte. The ICO carries eight entries, 16 to 256, including the 20px one
  Windows asks the shell for at 125 percent scaling. The title-bar mark is redrawn
  as inline SVG so the app's header stops disagreeing with its icon. His artwork
  had arrived as a 256px PNG renamed to `.ico` with no icon directory, so nothing
  could ever have loaded it as an icon, which is why it is rebuilt rather than
  converted.
- **The Select panel says what the document is.** Pages, page size, PDF Version,
  size, location, Producer and whether the file is encrypted - every value read
  from the document, with the tests asserting them against pikepdf rather than
  against the panel - and no buttons at all, since the page commands now live on
  the Pages tab. Seven English and seven Arabic lines came with it, five of which
  had been dropped from the English catalogue in an earlier attempt to keep the
  patch small, so English was quietly falling back while Arabic looked right.

**Repair:** every release note from 3.4.52 to 3.4.93 said it mirrored upstream
`priyanshdas/inkleaf` at the same version. It never did - upstream's newest tag is
v3.4.1, and this fork's numbering has been its own since - so all eighty-five
published bodies were corrected and the workflow that generated the sentence was
fixed, so no later release can repeat it.

**Not in this build, recorded:** the replace-deletes-text-under-a-picture fix, the
Add text box growing away from the edge it was clicked on, and the Convert and
View tabs are all gated and go into 3.4.95. The redaction reply-note fix held out
of 3.4.92 is still held. The five orphan commits on the build clone's local main
are not merged. The Arabic-password patch stays out of the queue.

## A data-loss fix, and two ribbon surfaces - v3.4.95

- **Replacing or deleting a picture keeps the words drawn under it.** The save
  built one list of boxes - replace covers, redaction boxes, image covers - and
  the core treated every box in it as a redaction, so a picture cover did the
  same job as the Redact tool: the words the picture was drawn over were removed
  from the file when the picture was replaced or deleted, and only the letters
  outside the cover survived. The save now builds two lists and removes words
  only for the first. The cover itself is unchanged, because the fix belongs
  where the save decides what to keep.
  *Proven before it landed:* the new suite, put alone on the tree it was written
  against, fails with "the words under the picture are still in the file" for
  both replace and delete; with the fix, both read the whole line back and the
  old picture is out of the file.
- **Convert and View in the ribbon's shape.** One row of compact buttons, thin
  rules between groups, no captions, and every slot that carries no command
  drawn as a declared gap rather than left out - so the tab says what it does
  not do. Their four icons come through the build script, because the generated
  icon module is not tracked.

**Not in this build, recorded:** the Add text grow fix is held - it landed and was
reverted the same morning: its suite fails on a runner at "the saved page holds
every word of the line", where an Arabic text box saves with its words intact and
reopens with them, but the saved page extracts as a space. Whether that is the
file or the runner's poppler is being settled on a real file before it goes back
in. The print window's third version is held - the
second one overflowed its settings column by 74 to 81 px at 1440x960 and 266 to
274 px at 1280x720, failing the window's own shipped suite, and it comes back
when that is fixed. Word Count is gated and goes in with the button that opens
it, so the button never exists without the code behind it. The redaction
reply-note fix held out of 3.4.92 is still held. The five orphan commits on the
build clone's local main are not merged. The Arabic-password patch stays out of
the queue.

## The print window fits again - v3.4.96

- **The settings fit their column.** The rebuilt print window's second version
  overflowed: 74 to 81 px hidden at 1440x960 and 266 to 274 px at 1280x720, in
  both languages, so the column scrolled and at the smaller size a group's last
  control fell outside the window. The cause was four blocks stacked down one
  side against a single block on the other; they are two and three now, and the
  "preparing page" line stays where the rebuild put it - under the page, on one
  line, measured.
- **The window declares its gaps** the way the tabs do: Advanced, Collate, Print
  as image, Bleed Marks, Print to file, Current view, Tile Large Pages, Summarize
  Comments. It deliberately does not claim gaps for grayscale, duplex or
  print-what, which exist here under other names.

*Proven:* `test:print-first`, the suite that shipped with the window and caught
this regression, passes all 40 checks - including "no scrollbar in the settings"
and "every group's last control is in the window" at both sizes and in both
languages - and the window's own section passes at 1440x960, 1280x720 and
1440x900.

*Measured on this build, 300-page document:* the dialog opens in 381 ms and holds
one canvas, with renderer memory settling around 316 MB and staying flat. On
3.4.92 the same measurement took 11.5 seconds to open, which is the complaint
that started the rebuild.

**Not in this build, recorded:** the Add text grow fix is still held while its
extraction question is settled; Word Count goes in with the button that opens it;
the redaction reply-note fix held out of 3.4.92 is still held; the five orphan
commits on the build clone's local main are not merged; the Arabic-password patch
stays out of the queue.

## Printing a page is quick again - v3.4.97

- **Printing no longer waits for the pages you did not choose.** Opening the
  print window already drew only the page in front of you, but pressing Print
  waited for a 200 dpi picture of every page in the document whatever range was
  chosen: printing one page of a long document made hundreds of pictures first
  and had not reached the printer. Now the chosen pages are the work - validate
  renders only those, the toner and sheet pictures are made only for those, and
  the progress line counts those instead of saying it is preparing page 2 of
  300 while the window sits idle.
- **A save that would write no searchable text stops and asks.** Two roads lead
  to the same harm: a text box whose font is not on the computer, and a line
  whose glyphs arrive without code points so every glyph is drawn as a shape.
  Both produced a file that looks right and whose words no reader can find.
  The save now stops with "Some text will not be searchable" and offers Save
  Anyway or Wait and Save Later; saving anyway says plainly that the words will
  not be searchable. Printing, the AI tools' own copy and the autosave recovery
  copy are derived output, so they keep going and warn instead.

*Measured on this build, 300-page document:* printing the current page reaches
the printer in 69 ms with one page sent; before this change the same print took
8,360 ms. Both send exactly one page, so the difference is in what it waits for.

*Proven:* `test:print-first` passes all 40 checks on this tree, including every
page of the 48-page fixture reaching the printer in order; `tests/missing-face.mjs`
passes all seven checks - a save that would lose its words stops, Save Anyway
writes and says so, Cancel writes nothing and leaves the document unsaved; and
forcing every glyph to arrive without code points makes the save refuse with
"1 line(s) would be saved as shapes, with no text to search".

**Not in this build, recorded:** Add text's box growth lands next, with the same
guard protecting it; far jump and zoom after that; the compare rework is held
until its fix joins the glyph fragments before diffing them; Word Count goes in
with its button; the Arabic-password patch stays out of the queue.

## The text box he can hold, and pages that come back fast - v3.4.99

- **A text box is marked the way he picked it**: a dashed frame through the
  squares, small hollow squares on the four corners and the four edge middles.
  The line is stroked through the corner squares' own points rather than round a
  rect beside them, so the line and the squares are the same points in the same
  frame and a resize cannot part them.
- **All eight squares resize the box.** The four in the middle of the edges sent
  their index to the picture's side-handle path, which returns a picture's box
  and means nothing to a text box, so they did nothing at all. The top and
  bottom bars also had each other's sum, so both sat at nothing unless the top
  one was dragged downwards. A square you can grab that does nothing is the
  fault class he hates most, and both are gone.
- **A resize settles when he lets go.** While a handle is held an outline
  follows the pointer and the words stay exactly where they were; the release
  gives the box that width and the words settle into it in one step, the rule a
  moved object already followed.
- **The box on screen is the box in the file.** The editor laid its lines out at
  1.6 of the size while the page draws them at 1.2, so the words were spaced
  differently while they were being typed than they would be in the file. The
  editor now uses the page's own line height. It also draws no frame and no
  focus ring of its own: there was one line and one set of squares, and before
  this the box was drawn three times over - the page's line, the textarea's
  dashed outline two pixels outside it, and the window's focus ring four pixels
  outside that - with the squares only on the first.
- **A page you come back to is a canvas put back, not a second parse.** A drawn
  page's canvas is kept in a store bounded by pixels (16 million, about 64 MB,
  which is 20-25 A4 pages at 125% and 8 at 250%), so a 500-page document holds
  no more of them than a 20-page one. The page asked for draws before its
  neighbours' previews, the 90 ms scroll settle no longer applies to a page turn
  or a jump, and the next page is drawn detached while nothing is on screen.
- **Foxit's pink accent**, light and dark, with one palette switch; the danger
  red moves to a true red so a destructive control never reads as the accent
  beside it.
- **The files he had open come back** on the next start. Every tab that was open
  returns; when one file is gone, a quiet line names it once with its path and
  it is dropped from the session file so the next start is silent. A tab he
  closed is not reopened.
- **Compare reads a page the way a reader reads it, in Arabic too.** Words come
  in reading order with a folded key, each changed word is marked with one box
  per run, and each excerpt takes its direction from its own text.

*Measured:* on a 500-page file, jump to a page never seen 1074 → 459 ms, back to
a read page 379 → 273 ms, one-page next 295 → 125 ms, and 32 ms inside a page
whose next page was pre-drawn; pixels identical before and after a page leaves
and returns, 0 of 556,512 differing. On the settled text box, the line's stroke
rows are 263-264 and 332-333 and its columns 106-107 and 262-263, with the eight
squares' centres at 107 and 263 across and 264 and 333 down - every square
within half a pixel of the line on all four sides.

*Proven:* `tests/picture-removal-shows-page.mjs` (30 checks), the `textedges`
smoke section (eleven checks: the side bars set the width, the top and bottom
bars set the air, a Select press picks the box up and its square resizes it, and
no overlay squares appear during or after a Select resize), `textgrip`,
`gripescape` and `textwrap` beside it, `tests/reopen-last-file.mjs` (21 checks),
`tests/arabic-compare.mjs`, `npm run test:theme` (47 checks over 24 contrast
pairs in both palettes and the system/pick/relaunch switch), and
`tests/bench/nav.mjs` with its before and after results.

## A deleted picture leaves the page - v3.4.98

- **Deleting or replacing a picture no longer leaves a hole of some colour.**
  The box a deleted picture carries takes the picture out of the file; it used
  to blank the picture's own pixels, which leaves a black rectangle on any page
  that is not black, and the app painted a white one on screen meanwhile. Now
  the drawing goes with the box when the box covers the picture whole, so the
  page beneath is what both the screen and the saved file show. The picture's
  bytes leave the file with the drawing, so nothing of it is left in a copy of
  the file either.
- **On screen the cover is the page's own colour**, read from the page render a
  couple of pixels outside the box, so a page with a coloured band looks the
  same as it will print and save.
- **Nothing is asked of him**: no dialog, no marker, no extra step. Moving a
  picture and saving at the end of the session is the whole flow.

*Measured on a lavender page with an opaque picture, deleted:* the screen shows
rgb(230,227,245) where the picture was and the saved file rgb(229,227,245),
against rgb(255,255,255) on screen and rgb(0,0,0) in the file before this
change; the picture's XObject is gone from the saved page and no `Do` is left.

*Proven:* `tests/picture-removal-shows-page.mjs`, 30 checks: an opaque picture,
a picture with a soft mask and a picture on a coloured band, each deleted,
saved, read back with poppler and opened again, with the middle of the picture
and a point of the page beside it having to be the same colour and neither
black nor white. The picture-layer test (29 checks) and the words-under-a-
replaced-picture test (13 checks) still pass.

## The shipped line at a glance

| Version | What it added | State |
| --- | --- | --- |
| 3.4.52-3.4.60 | The earlier wave (crop, watermark, page numbers and the rest) | shipped |
| 3.4.62 | Crop window | shipped |
| 3.4.65 | Watermark and background window | shipped |
| 3.4.66 | Header and footer window | shipped |
| 3.4.67 | Links as real PDF annotations | shipped |
| 3.4.68 | Bookmarks from the document's own headings | shipped |
| 3.4.70 | Arabic find, replace and shaped text | shipped |
| 3.4.71 | Copying a shaped line in reading order | shipped |
| 3.4.73 | Prepare to send | shipped |
| 3.4.74 | Resizing a placed picture with Select | shipped |
| 3.4.75 | Search a folder of PDFs | shipped |
| 3.4.76 | Run a macro over a folder | shipped |
| 3.4.77 | The macro builder's Save and Run | shipped |
| 3.4.78 | The app icon | shipped |
| 3.4.79 | A paragraph is edited on its own edge | shipped |
| 3.4.82 | Compress says the size first | shipped |
| 3.4.84 | An answer typed during a save stays unsaved | shipped |
| 3.4.85 | A print the form refuses | shipped |
| 3.4.86 | Prepare to send says what it does to a signature | shipped |
| 3.4.87 | An update downloads by itself | shipped |
| 3.4.88 | The Restart that installs | shipped |
| 3.4.89 | The proof of the silent install | shipped |
| 3.4.90 | Micro-refinement, first batch (ribbon, drag, dialogs, Arabic) | **withdrawn** - CI red on a check, not the app |
| 3.4.91 | Micro-refinement, first batch | shipped |
| 3.4.92 | The overnight batch (replace picture, two windows, protected save, Arabic password, scan, layout) | shipped |
| 3.4.93 | The Foxit pass (print window, Home tab, text panel, pages strip, picture move, picture panel) | shipped |
| 3.4.94 | The Foxit pass, second batch (Insert/Pages/Review tabs, mark opacity, the app icon, the Select panel) | shipped |
| 3.4.95 | A data-loss fix, and two ribbon surfaces (picture cover, Add text grow, Convert and View tabs) | shipped |
| 3.4.96 | The print window fits again | shipped |
| 3.4.97 | Printing a page is quick again | shipped |
| 3.4.98 | A deleted picture leaves the page | shipped |

Withdrawn and deleted, never in his hands: 3.4.61 (crop, red CI), 3.4.63
(watermark, red CI), 3.4.64 (header and footer, red CI), 3.4.69 (Arabic, red
CI - the CJK find break), 3.4.72 (prepare to send, missing from the Tools menu -
withdrawn before it published).

## Crop window - v3.4.62

- **Behaviour:** Crop, from the toolbar or a box dragged on a page, opens the
  crop window. It says how many pages it will crop and which numbers, and a box
  dragged on a page crops that page unless it is one of the pages picked in the
  thumbnails.
- **Adaptation:** the patch's own page-range stand-in was kept (it has from-to
  fields and landscape/portrait subsets the shared control does not), and
  "Selected pages" was added to it in the same shape as the print window. The
  old choose-the-pages modal is gone; both routes into the window pass the
  picked pages. The patch's styles hunk had been rejected and the window was
  unstyled until it was applied by hand.
- **Tests prove:** the window in Arabic, its geometry against the margin
  fields, the four page boxes, white-margin removal, the range with mixed page
  shapes, and Cancel. `tests/crop-window.mjs`, `tests/page-select.mjs`.

## Watermark and background window - v3.4.65

- **Behaviour:** Tools > Add Watermark opens a window with the words or a
  picture, the page it goes on, the six page-range modes, templates, and a live
  preview. A watermark saved by an earlier build opens as an editable
  watermark, not as ink.
- **Adaptation:** the patch shipped its own page-range control; it was dropped
  and the window now uses the shared one, with the page on screen passed in and
  updated as the preview moves. `decodeWatermark` is the single decoder for
  every decor shape an older build wrote, and every mark passes through it.
  An applied watermark keeps the pages it was applied to, so "current page"
  survives the save.
- **Tests prove:** the window in Arabic with its columns mirrored, the preview
  paging, Arabic-Indic page numbers, the watermark landing in the document and
  saving, and a real 3.4.62 file round-tripping as an editable watermark
  (`tests/old-decor.mjs`, fixture `watermark-before-the-window.pdf`).

## Header and footer window - v3.4.66

- **Behaviour:** Tools > Header & Footer opens a window with six slots (three
  header, three footer), the type they are set in, the margins, the pages they
  go on, page numbers in five formats, Bates numbers, date formats and
  templates, with a live preview. A header set here replaces a header from the
  older dialog, so a page never carries two.
- **Adaptation:** the patch's own page-range control was dropped for the shared
  one, converting to and from its saved range in one place; "current page" is
  resolved to the page the preview was on when Apply is pressed. The six slots
  take over from the older bands in `decorMarks`, and the older decor dialog
  now carries `hf` through untouched - it used to drop it on Apply, which
  silently erased a header set in the new window. `hf` is decoded with the rest
  of the decor by `normalizeDecor`, with documented defaults for every field an
  older file could leave out.
- **Tests prove:** the patch's own suite, 28 checks (the slots and their order
  in Arabic, the preview, the macros, Arabic-Indic digits in the margin and the
  range, the page-number format window, Bates numbers, templates, and a page
  range that includes and excludes pages), and `tests/hf-one-header.mjs`: a file
  with an older header gets one from the window, and the saved page carries
  exactly one header - the window's.

## Links - v3.4.67

- **Behaviour:** the Link tool draws a box and Create Link opens on it with four
  destinations - a web address, a page in the document, a named position, an
  email with subject and body - plus a border and a highlight. Links are real
  PDF /Link annotations, so every reader follows them; a link the file came with
  is picked up, can be changed or deleted, and is never doubled on save.
  Dangerous schemes (javascript:, vbscript:, file:, data:) are refused.
- **Adaptation:** the series arrived as seven patches and did not apply cleanly
  in fourteen files; the union and menu entries, the types, the inspector's
  name for the tool and the app wiring were placed by hand. Two things were
  added beyond the patch: the refusal is enforced where the link is written,
  not only where it is typed, so a file that arrives carrying a javascript:
  link does not keep it; and vbscript: joined the refusal list. The stylesheet
  block is applied whole - appending only the lines that were not already
  present split rules in half and left the choices unable to stack.
- **Tests prove:** `tests/link-format.mjs` (44 checks: five link kinds written
  and read back, the name tree untouched, a link to a left-out page dropped,
  saving twice not doubling, the refusal list), `tests/link-guard.mjs` (8: what
  a document may open), and `tests/link-ui.mjs` (58: the tool, the dialog, the
  link on the page and in the saved file, the panel, undo and redo, the file's
  own link picked up, and the dialog opaque over a dimmed page from the first
  frame).

A release is tested as shipped, not as a set of changes each tested alone: the
gate runs last, on the exact tree that gets pushed, after every change that will
ride with it is on the branch.
## Bookmarks from a document's own headings - v3.4.68

- **Behaviour:** a document is read for its headings - by size, weight and
  numbering - and the sheet lists what was found with how sure it is: a
  numbered heading is read whole, a heading in the body face is found by its
  weight, the document's title counts once, subheadings nest a level in, the
  last page number is not offered as a heading, and a scan or a page with no
  text says so instead of guessing. Chosen rows become real bookmarks in the
  document and a tree in the panel; one undo removes them; a document with no
  headings says so and writes nothing.
- **Adaptation:** the patch applied cleanly except its two catalogue files and
  one stylesheet hunk. The stylesheet block went in whole (105 lines, braces
  1445/1445), and the catalogue took 29 Arabic strings - reusing علامة مرجعية
  for bookmark - with the plural forms written out for the two counts that need
  them. No behaviour was changed.
- **Tests prove:** `tests/bookmark-headings.mjs`, 13 checks: the sheet lists
  what was found, the four reading rules above, the bookmarks written to the
  file and shown as a tree, one undo taking them away, no page errors, and a
  document with no headings opening no sheet and writing nothing.

## Arabic: find, replace, shaped text and redrawn lines - v3.4.70

- **Behaviour:** Find and Replace work on Arabic text the way a reader sees it.
  The search folds what makes two spellings of one word differ - alef with a
  hamza above, below or a madda, alef maqsura, a Persian yeh, heh doachashmee,
  keheh, teh marbuta, harakat and tatweel, presentation forms, Arabic-Indic
  digits - and maps a hit back to the word on the page. Replacing keeps the
  page's own characters where the person typed the plain letter, and keeps the
  mark the person typed where they typed one. A line written back says what the
  page draws, letter for letter: ش is not read as س, and a lam-alef keeps its
  variant. The find bar, the tool hints and the dialogs speak Arabic.
- **Adaptation:** the batch arrived as four patches; the redrawn-Arabic one
  applied cleanly, the shaped-text and find ones left rejected hunks in
  text-finder.ts, viewer.ts, the two catalogues, the stylesheet and
  package.json/scripts/test-unit.mjs, all placed by hand. Two defects were
  fixed that the patches did not: `preserve()` walked fold positions, so a mark
  the person typed was dropped and every lam-alef flattened to لا (it now walks
  the typed text's own characters); and a paragraph mark that kept its line
  breaks was left with no width at all, invisible to hit-testing, the panel and
  crop (the two jobs are now separate: the breaks stay, the width stays).
  A guard was added: a mark whose box is not a number is refused, not written.
- **Tests prove:** `tests/arabic-fold.mjs` (22, the folding and the replacement
  rules), `tests/arabic-ligatures.mjs` (17, eight sequences that reach one
  glyph from more than one letter, each through pdftotext and pdf.js),
  `tests/arabic-replace.mjs`, `tests/arabic-paragraphs.mjs` (including the
  append case: breaks kept and block width reported), `tests/arabic-sentences.mjs`,
  `tests/arabic-window-shots.mjs`, and `tests/mark-box.mjs` (6, the box guard).
- **Not in this build:** the copy order of a shaped Arabic line. The patch's
  stream wrapper put a line's runs in reading order for the clipboard, but it
  hands pdf.js a stream shape it does not expect and crashes its annotation
  editor manager (TypeError reading 'vertical'), so it is out. Copy behaves
  exactly as it did before this batch. The reordering belongs in the clipboard
  handler, and that is the next change, with its own acceptance: copy a line
  that spans a chunk boundary and find a word, on one Chrome-made Arabic file,
  in one build.
- **The page-shape decision, and where it is weak:** whether a page's runs are
  grouped into lines or kept in the file's own order is decided per page, by
  whether most of its runs are single characters and any of them is CJK. Two
  shapes therefore read less well than they could, and both are worth knowing
  before someone reports them as new bugs: a page that mixes columned text with
  an ordinary line gets the file's drawing order for both, so the ordinary line
  is not grouped; and a columned page whose runs are not mostly single
  characters (a column of two-character words, say) is still grouped, and reads
  across its columns. Neither is wrong for the files we have, and
  `tests/page-text-order.mjs` pins both sides of the decision: the vertical
  fixture keeps its order, an ordinary Arabic page still groups.
- **Size:** the same page with twenty lam-alef variants saves at 11,045 bytes
  here against 9,341 in 3.4.68 - the code table is one code per
  glyph-and-letters pair, so it grows with distinct pairs rather than with
  occurrences.

## Copying a shaped line in reading order - v3.4.71

- **Behaviour:** a copy of a page's words comes out the way the page shows it.
  When the selection is inside a page's text layer, the words are put back in
  reading order: grouped into columns first (a gutter is several line heights, a
  word space is a fraction of one), each column read in the page's own
  direction, then each line from the right for right-to-left and from the left
  otherwise, with a Latin word inside an Arabic line keeping its own order,
  brackets and dashes taking no space, and the page's own spaces preserved once
  each. Presentation forms are decoded on the way out, so the clipboard holds
  the letters the page draws rather than the joined forms the file stores.
- **Where it lives:** in the copy path (`src/renderer/copy-order.ts`, installed
  from app.ts), not in the text stream. The patch's stream wrapper put pdf.js's
  own text content into a shape it does not expect and crashed its annotation
  editor manager with a TypeError reading `vertical`; the order belongs to what
  is copied, not to how the page streams, and the reader's input is untouched.
- **What the browser-made fixture exposed:** three faults our own fixture could
  not produce - the clipboard held presentation forms, a mixed Arabic-Latin
  line spelled its Latin backwards (direction was decided by counting letters,
  and now by the first strong character), and spaces that Chromium writes as
  their own pieces were dropped, running words together.
- **Tests prove:** `tests/copy-order.mjs` (twelve geometric checks: a reversed
  line, the same line in shuffled arrival order, a left-to-right line
  untouched, two lines, touching runs, a selection across a column break, a
  right-to-left page's columns, a line starting with a number, a line starting
  with a bracket, the page's own spaces, no doubled spaces, an empty
  selection), and `tests/copy-arabic-chrome.mjs` (five, on
  `tests/fixtures/chrome-arabic.pdf`, which is printed by Chromium itself and
  whose runs are asserted to arrive in visual rather than reading order before
  anything else is checked).

## Folder search

- **Behaviour:** the sidebar's search tab reads a whole folder of PDFs for a
  word and lists the files that hold it, each with its match count and the pages
  the word is on; a click opens that file at that page with Find already filled
  in. Subfolders are walked, the folder's name sits on its own line above the
  results, Stop keeps what was found and offers a fresh search, scans and forms
  are named as having no text rather than counted as no matches, a file that
  cannot be read becomes a row with a reason, and the tab opens with no file
  open. The extracted text is kept on disk, one file per folder (the newest 20),
  so a second search of the same folder does not read the PDFs again.
- **Adaptation:** the six-commit series (`inkleaf-folder-search-ae5c8a72.patch`)
  was written against an older tree and no longer applied. It was applied
  cleanly to a synthetic base holding the patch's own pre-image blobs, then each
  file was merged into today's tree. Every conflict was additive: the command
  union in `shared/api.ts`, the File menu in `shared/commands.ts`, the sidebar
  markup, the preload bridge's `save` signature, six blocks in `strings.json`,
  and the tail of `styles.css`, where today's page-range, crop and watermark
  blocks and the patch's search block all append at the end. The search block
  went in whole, braces counted (1478 open, 1478 close).
- **Changed for the proof to be true for a person:** a row now prints the pages
  a hit is on (`p. 1, p. 4`) instead of only a count; the pane no longer scrolls
  as a whole, only the list of files scrolls, so Stop and Search again stay on
  screen while a long folder is read; and a stopped run stops saying "Reading…"
  on the file it abandoned.
- **Arabic:** the stored text is `pageText().norm`, the folded form Find
  compares, and the typed word is folded by the same `fold()`, so a bare alef, a
  hamza, harakat, a tatweel, a Persian yeh or a teh marbuta all find each other.
  In the app, `إيجار`, `ايجار`, `إِيجَار` and `ایجار` return the same three files
  out of five, and the index on disk holds the folded form.
- **Measured (20 two-page files, same machine):** first search 3.8 s; second
  search in the same session 130 ms; after a restart, with every PDF made
  unreadable, 190 ms and all 20 still found, which is the stored text answering
  without opening a file.
- **Tests prove:** `tests/folder-search.mjs`, 17 checks in the app: the rail
  ends in results, a file with the word reports matches, a file without it is
  no-matches rather than a failure, a real click opens the file with Find filled
  in, stopping says where it stopped and Search again finishes the folder, XFA
  forms are named as no text, a folder that has gone says so, a second run in a
  fresh app reads the stored text and is quick, the index is one file for the
  folder, and the rail opens with no file open.
- **Known gap:** the folder name is shown as the path it is; there is no short
  name for a deep path, and no way to keep a folder from the last session.

## Comparing Arabic - unversioned

- **Behaviour:** Compare read a page the way the file drew it, not the way a
  person reads it, and an Arabic comparison was wrong four ways at once. A line
  a browser prints arrives one glyph per text item, and each letter became a
  word of its own, so a page differing in four places reported 21 changes of
  single letters ("-ر ش +ج"). The words came back in drawing order, which for
  Arabic is right to left, so every excerpt read backwards ("-. ع ي ق و ت ل ا").
  Harakat and a tatweel were characters like any other, so the same sentence
  typeset again - حرر against حُرِّر - was reported as a change. And a word the
  file splits across runs was compared in pieces. The same two files now report
  the four differences a reader would name - one word changed, one number
  changed, one line gone, one line added - each one whole word or whole line,
  with no change for the harakat line, and each excerpt shown right to left.
  The comparison now reads a page the way Find reads it (text-finder.ts): each
  line in its own direction, a word space where the page leaves one, and every
  word folded as a search folds it (text-search.ts) - harakat, a tatweel, a
  joined form, an alef written with a hamza - so what is compared is the word a
  reader sees, on both sides.
- **Adaptation:** `pageText` behaves as before and is now built from two pieces
  the comparison shares: `pageLines(page)` and `readLine(line)` in
  text-finder.ts, with `matchQuads` taking only the runs and where each starts.
  In compare.ts a `Word` carries its folded `key` beside the text it shows, a
  `Line` carries its words' keys, and a word carries one box per run it covers,
  because a shaped line draws a word a letter at a time: the mark over a changed
  word is every letter's box, not the first one's. The list sets each excerpt's
  direction from its own text, so Arabic reads right to left and Latin left to
  right in the same panel. Nothing user-visible was added, so no new strings.
- **Tests prove:** `tests/arabic-compare.mjs` (`npm run test:arabic-compare`)
  on `arabic-compare-before.pdf` and `arabic-compare-after.pdf`, two Arabic
  pages Chromium printed: 21 changes before the change, 4 after, with the four
  expected pairs and every excerpt marked `dir="rtl"`; no change mentions the
  harakat or the tatweel line. The same suite saves the open document with the
  app's own writer and opens it again: against itself it reports "No
  differences in the text.", and against the second file it still finds the
  same four changes, so a file the app wrote reads back the same way a
  browser's does. Checked beside it: an English pair still reports its four
  changes word by word (`project/programme`, `12,500/13,500`), and a Latin word
  changed inside an Arabic paragraph reports only that word.
- **Not done:** a line is read in the direction most of its letters take, so a
  Latin phrase inside an Arabic paragraph travels as one piece but a change
  spanning several of its words is still listed word by word; a word broken
  across two lines by the layout (a hyphenated break) is compared as two words
  in one file and one in the other; and Compare still does not compare layout,
  pictures or annotation, which it says in the empty state.

## What is not in a build, and why

- **Shaped-line copy order** was held out of 3.4.69 and 3.4.70: the patch's
  text-stream wrapper crashed pdf.js's annotation editor manager, so it was
  taken out and the order moved into the copy path. Shipped in 3.4.71.
- **Picture resize from Select** is being built separately; the older
  `select-resizes-picture-3bf7c4f9.patch` is not being used.
- **Prepare to send** waits on an approved spec; no code written.

## Known defects, not fixed yet

Found while checking the macro feature against `docs/macros.md`, in the order
they should be fixed. None of them is in 3.4.98.

- **Stop does not stop a macro run.** The Stop button closes the progress panel
  and never sets the stop flag, so the run goes on to the end of the list; only
  the test hook stops it. A control that looks like it stops something and does
  not is the silence class of bug.
- **A saved macro cannot be reopened or edited.** Nothing in the renderer calls
  `macros:list` or `macros:read`, so the Macros folder can be written to and not
  read back. `docs/macros.md` says so plainly; the app should not ship a folder
  it cannot read.
- **A Prepare to send step labels every row "protection removed"**, including
  the files that were never protected.
- **The run report carries no before/after sizes**, although `FileResult`
  computes them.
