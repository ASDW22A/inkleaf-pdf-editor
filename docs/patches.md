# What shipped, patch by patch

One line per patch: what it changes for the person using it, what had to change
to land it on today's tree, and what its tests prove. The patches were written
against an older tree, so most of them arrive as a specification to implement
rather than a diff to apply; this is the record of what was actually done.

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

## Watermark and background window - v3.4.64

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
