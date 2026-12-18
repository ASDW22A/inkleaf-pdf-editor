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
- **Not covered here:** Check signatures on a signed original - the fixture in
  this suite is unsigned, so that case still needs a signed file.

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

## The shipped line at a glance

| Version | What it added | State |
| --- | --- | --- |
| 3.4.62 | Crop window | shipped |
| 3.4.65 | Watermark and background window | shipped |
| 3.4.66 | Header and footer window | shipped |
| 3.4.67 | Links as real PDF annotations | shipped |
| 3.4.68 | Bookmarks from the document's own headings | shipped |
| 3.4.70 | Arabic find, replace and shaped text | shipped |
| 3.4.71 | Copying a shaped line in reading order | shipped |
| 3.4.73 | Prepare to send | shipped |
| 3.4.74 | Resizing a placed picture with Select | shipped |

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

## What is not in a build, and why

- **Shaped-line copy order** was held out of 3.4.69 and 3.4.70: the patch's
  text-stream wrapper crashed pdf.js's annotation editor manager, so it was
  taken out and the order moved into the copy path. Shipped in 3.4.71.
- **Folder search** (`inkleaf-folder-search-*.patch`, four variants on disk) is
  not applied and not in any build.
- **Picture resize from Select** is being built separately; the older
  `select-resizes-picture-3bf7c4f9.patch` is not being used.
- **Prepare to send** waits on an approved spec; no code written.
