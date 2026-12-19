# The print window before the pages - measured, and the plan

Mezo, 19 December 2026, from the running app: "الطباعة بيفضل يعمل تحميل لكل
الصفحات قبل م يدى واجهة" - printing keeps loading all the pages before it gives
the interface. Then, with a picture of a 220-page document: the preview grid
draws every page at once, which is slow and unreadable; he wants one page at a
time with a counter under it, in Foxit's arrangement.

## What was measured, before any change

The real app, under Xvfb, on documents made for the purpose (a 48-page text
document and a 40-page document with a full-page photo on every page). Time
from `window.__inkleaf.run('print')` to the print window appearing, and how many
page pictures had been made at that moment.

| document | window appears | pages made before it |
| --- | --- | --- |
| 48 pages of text | 4173 ms | 48 of 48 |
| 40 pages, a photo each | 1772 ms | 40 of 40 |

Where the 48-page time went, measured with a lap counter in `printDocument`:

| step | at | cost |
| --- | --- | --- |
| form check | 12 ms | 12 ms |
| in-memory export (`exportPdf`) | 176 ms | 164 ms |
| pdf.js load (`loadPdf`) | 282 ms | 106 ms |
| drawing all 48 pages at 200 dpi | 4151 ms | 3869 ms |

So 93% of the wait is the page loop.

## What blocks

`src/renderer/print.ts`:

- `printPages()` draws every page first: `for (let i = 1; i <= pdf.numPages; i++)`
  (the loop from `progress(i - 1, pdf.numPages)` to `urls.push(URL.createObjectURL(...))`),
  each page a 200 dpi canvas and a JPEG encode.
- Only after that loop does it call `choosePages()` - the window itself.
- The busy cover shown meanwhile is `withBusy(t('Preparing to print…'), ...)` in
  `app.ts` (`case 'print'`), and it is only stepped aside by `beforePreview()`,
  which runs *after* the loop.

The hard floor: nothing that reads the document can start before the file's own
checks. The form's `prePrint` check (v3.4.85) must still end the print before a
window exists, and so must a permission that forbids printing. After those, the
window needs only the document's page count - not one rendered page.

## What was built

1. `printDocument`: the permission refusal (in the approved words below) and
   the unchanged form refusal, both before the window.
2. `printPages`: open the window first, on `doc.pages.length`, then export, load
   and draw behind it. A small `PagePictures` holder draws a page on demand,
   caches it, and can make the rest in the background for printing.
3. The preview becomes one page at a time, following the pattern the header and
   footer window already uses (`hf-stage`, `hf-pager`, chevrons flipped in RTL):
   the page, under it a slider, prev/next, and a typeable `current / total`
   counter whose two numbers are separate elements so bidi cannot reorder them.
4. The settings column takes Foxit's groups and order: Print Range, Page
   Setting (paper, orientation, margins), Print Handling (scale, pages per
   sheet, booklet), Output (toner), with compact label-and-control rows.
5. Print stays usable from the first moment; if pages are still being made when
   it is pressed, the window says which page it is on and finishes before
   sending anything.

## After (same app, same machine)

| document | window | usable window |
| --- | --- | --- |
| 48 pages of text | 33-38 ms | 503-533 ms |
| 220 pages of text | 28-90 ms | 1.0-1.2 s |

Zero page pictures are made before the window. The floor is the export plus one
page drawn, because the preview has to show a real page; it does not grow with
the page count beyond the export.

## The refusal's words (approved 19 December 2026)

English:
- Title: "This PDF doesn't allow printing"
- Body: "Its permissions don't allow printing, so nothing was sent to the
  printer. Only the person who set them can change that."

Arabic:
- Title: "هذا الملف لا يسمح بالطباعة"
- Body: "أذونات الملف لا تسمح بالطباعة، فلم يُرسل شيء إلى الطابعة. لا يغيّر ذلك
  إلا من وضع الأذونات."

One button, Close / إغلاق. It covers both cases he will meet: a file that asks
for a password before it opens and a file that opens fine but whose permissions
stop the print.

## How it is being proved

`tests/print-first.mjs` (to be written): drives the app on a 220-page document,
measures the time to the window and to a usable window, checks one page is
shown with the counter at the first, a middle and the last page, the arrows at
the ends, a typed page number jumping, and prints through a stubbed handler that
keeps the printed pages so the count and their order can be read back.
