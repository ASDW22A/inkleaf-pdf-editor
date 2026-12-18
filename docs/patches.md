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

## Links - in progress

- **Contract (from the patch's own three suites, 108 checks):**
  - *Format* (`tests/link-format.mjs`): five link kinds written and read back -
    a web address as a URI action, a page destination as a GoTo, a named
    destination using a name the document already has and never writing to the
    name tree, an email as a mailto: with subject and body, and no border
    meaning no appearance stream. A link to a page that was left out of the
    save is dropped, and the file's own name tree is left untouched. Saving
    twice does not double a link; an untouched link stays byte for byte; a
    changed link replaces the file's own rather than adding a second. A bare
    host becomes https, http is allowed, and javascript:, file: and data: are
    refused, as is an empty box.
  - *Guard* (`tests/link-guard.mjs`): what a document may open - a web page, a
    bare host given a scheme, a new email with and without a subject, a path
    with a space encoded rather than dropped, a very long address refused, and
    nothing at all refused.
  - *UI* (`tests/link-ui.mjs`): the Link tool draws a box and the Create Link
    dialog opens on it; nothing is added until it is answered; the link lands
    with the address, its border, print set, and our mark on it; the panel
    says where it goes and can change the border; undo and redo work; and a
    link the file came with is picked up and can be changed.
- **Adaptation:** to be written.
- **Tests prove:** to be written.
