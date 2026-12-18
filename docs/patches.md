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

## Header and footer window - in progress

- **Behaviour (from the patch's own checks):** six slots, a header set in the
  left slot, a page-number macro landing in the focused slot and printing a
  number rather than a token, a Bates number with its prefix, a saved template
  listed and recalled, a page range where a page outside it shows nothing and a
  page inside shows both, the page-number format kept, and the older decor
  dialog hiding its own header and footer rows while keeping the six slots.
- **Adaptation:** to be written.
- **Tests prove:** to be written.
