# Prepare to Send: what the command does

**Status:** approved, and built. The code is in `src/renderer/prepare-to-send.ts` (the command and
its dialog) and `src/renderer/pdf-clean.ts` (the work: the strip pass shared with the PDF/A
converter, and the flattening). The test is `tests/prepare-to-send.mjs` (`npm run test:prepare`),
and the fixture it builds is `tests/fixtures-src/to-send.py`. The default the form choice falls
back to is one constant, `KEEP_FORMS_FILLABLE` in `prepare-to-send.ts`.

One command that makes a PDF safe to hand to someone else: it flattens what the
reader should only see, strips what the reader should not get, and writes the
result as a new file. The open document is not touched.

Everything below is grounded in this repo's code (paths and line numbers) or in
ISO 32000-1:2008 (PDF 1.7), clause numbers as in that document. Where the app
already does something, it says where. Where a claim is about what the file
looks like after a save today, it comes from the measurement in Appendix A, not
from memory.

---

## 0. Where it sits

- **Command:** `prepare-to-send`, in the Tools menu right after Compress, as a
  small button in the ribbon's Tools tab (the "Size" group next to Compress), and
  in All Tools.
- **What it produces:** a copy named `<name> (to send).pdf`, saved where the user
  chooses, plus the option to open it in a new tab. Same shape as Compress
  (`src/renderer/tools.ts:47-87`) and PDF/A (`src/renderer/app.ts:2115-2121`):
  export the document, transform the bytes, offer a copy. The document on screen
  keeps its own path, its undo history and its unsaved state.
- **Why a copy and not a save:** the command destroys information on purpose.
  The original has to stay, and the person has to be able to look at the copy
  before sending it.

---

## 1. What already exists to build on

| Piece | Where | What it gives us |
| --- | --- | --- |
| The export path | `src/renderer/exporter.ts:1346` `exportPdf`, `1356` `exportBatch` | One call that turns the open document into bytes: marks drawn, forms filled, links and bookmarks written, redactions applied. |
| Marks drawn into the page | `exporter.ts:827` `decoratePage`; the description beside them is written by `src/renderer/own-marks.ts:142` `describeMarks` | Ink, shapes, arrows, clouds, polygons, callouts, text, edited text, whiteout, stamps, pictures, watermark, header/footer and page numbers are already page content in the saved file. Nothing to flatten. |
| Text marks as real annotations | `exporter.ts:984` `markupAppearance`, `1013` `replaceMarkup` | Highlight, underline, strike-out and squiggle are written as `/Highlight`, `/Underline`, `/StrikeOut`, `/Squiggly` with one quadrilateral per line and an `/AP` appearance stream. The drawing code for flattening them already exists. |
| Comments as real annotations | `exporter.ts:929` `replaceNotes` | Sticky notes are written as `/Text` annotations with their text in `/Contents` and the author in `/T`. |
| Links as real annotations | `exporter.ts:1153` `writePageLinks`, `src/renderer/link-file.ts` | Links are `/Link` annotations. `src/renderer/types.ts:279`: a flattened link is a box that goes nowhere. |
| Form fields kept as fields | `exporter.ts:759` `fillForms`, `1051` `createFields` | Values are written into the file's own AcroForm, and appearances are regenerated with a Unicode font fallback (`exporter.ts:798-802`). |
| The strip pass already written for PDF/A | `src/renderer/pdfa.ts:255-300` | Deletes catalog `/OpenAction` and `/AA`, `/Names /JavaScript`, `/Names /EmbeddedFiles`, `/NeedAppearances` and `/XFA`; removes `/A` and `/AA` from annotations when the action is JavaScript, Launch, Sound, Movie, ResetForm, ImportData, Hide, SetOCGState, Rendition, Trans or GoTo3DView; drops Sound, Movie, Screen, 3D, RichMedia and FileAttachment annotations; forces the Print flag and deletes Hidden, Invisible, NoView and ToggleNoView; requires an `/AP`; drops `/R` and `/D` appearances. This is the single biggest piece of the work, and it is already tested by the PDF/A path. |
| XMP writing and info-dictionary trimming | `pdfa.ts:313-345` | Shows how to write a fresh `/Metadata` stream and how to pick which `/Info` keys stay. |
| Signature box handling | `exporter.ts:1287` `hideSignatureBoxes`, `app.ts:1215` `keepSignatures` | The app already knows how to keep a signature field while hiding a box that would otherwise claim a valid signature. |
| Object pruning | `core/src/lib.rs:196` `finalize` (stray pages + `prune_objects`), `core/src/stray_pages.rs:1-16` | Removes pages outside the page tree and everything that still points at them. Today it runs only when pages were dropped (`exporter.ts:1331`). |
| Page thumbnail removal | `core/src/redact_doc.rs:631` | Drops `/Thumb`. Today only the redaction path does it. |
| InkLeaf's private mark description | `src/renderer/own-marks.ts:34-40`, `142-163`, `173-178` | Page `/PieceInfo /InkLeaf` holding a Flate JSON description of the marks, plus an `/InkLeaf` flag in the info dictionary and `/NM "InkLeaf <id>"` on markup annotations. |
| Copy-and-report dialog | `tools.ts:47-87` | The wording and shape to copy: what it will do, then a result card with counts, then Open in a new tab / Save copy. |

Constraints from `PLAN.md` that shape the design: no new dependencies, no changes
under `core/`, all user-visible strings through `t()`/`msg()` with keys in
`src/renderer/i18n/strings.json`, new `.ts` files start with the GPL SPDX header,
diffs in `app.ts`/`index.html`/`styles.css` stay small and additive.

---

## 2. What gets flattened

"Flattened" means: the reader sees exactly what the sender sees, as ordinary page
content, and cannot edit, move, delete or query it.

| What | How it is in the saved file today | What the command does |
| --- | --- | --- |
| Ink, lines, arrows, shapes, clouds, polygons, callouts, text boxes, edited text, whiteout, stamps, added pictures, watermark, header/footer, page numbers | Already drawn into the page content stream (`exporter.ts:827-878`), with a JSON description beside it | Nothing to draw. Only the description goes (section 3, item 9), so the marks stop being editable in InkLeaf and become page content for good. |
| Highlight, underline, strike-out, squiggle | `/Highlight` and friends with QuadPoints and an `/AP` (`exporter.ts:1013-1048`) | Draw `/AP` into the page content, then remove the annotation. The existing appearance code is the drawing. |
| Annotations made in other apps (Ink, Square, Circle, Line, Polygon, PolyLine, FreeText, Stamp, Caret) | The file draws them from `/AP`; InkLeaf only reads them (`src/renderer/other-marks.ts:17-21`) | Same: draw `/AP`, remove the annotation. An annotation with no `/AP` is reported, not silently lost. |
| Links | `/Link` annotations | **Never flattened.** A flattened link is a dead box (`types.ts:279`). Links stay as links; only a dangerous action inside one is removed (section 3, item 2). |
| Form fields | Real AcroForm fields with widgets | Choice, see section 7. Flattening draws each widget's `/AP` at its `/Rect` and removes the field from `/AcroForm`. pdf-lib 1.17.1 has `PDFForm.flatten()` (in the dependency already), which is exactly this: `newXObject` + `translate` + `drawObject` per widget, then `removeField`. Appearances must be regenerated first, as `fillForms` already does, or a field that never had an `/AP` flattens to nothing. |
| Drawn signatures | An image mark (`src/renderer/signature.ts`), so page content already | Nothing. |
| Digital signatures | An AcroForm field of type `/Sig` with a `/V` | **Never flattened.** The field, the value and the byte range stay; the copy's signature will report the document as changed, which the dialog says before it runs. A document with a certification signature (`/Perms /DocMDP`) that forbids changes is refused. |
| Redaction boxes | Already applied: the text and pictures under them are removed from the source bytes at export (`exporter.ts:742`, `core/src/redact_doc.rs`) | Nothing. A redaction is already permanent. |

Drawing an appearance stream: the standard mapping is `/AP /N`, a Form XObject
whose `/BBox` (after its `/Matrix`) is mapped onto the annotation's `/Rect`
(ISO 32000-1, 12.5.5, appearance streams), with `/MK /R` rotation respected for
widgets. This is the same transform pdf-lib's `flatten` uses for widgets, so one
helper serves both annotations and fields.

---

## 3. What gets removed

Each row names where the thing lives, why it is a risk, and what happens to it
today (Appendix A for the measured ones).

| # | Item | Where it lives | Why it is a risk | Today |
| --- | --- | --- | --- | --- |
| 1 | Document JavaScript | `/Names /JavaScript`, `/OpenAction`, `/AA` on the catalog, pages, fields and annotations, `/A` on bookmark items | Code that runs on the recipient's machine: it can read the open file, open dialogs, and reach the network. A document-level script is invisible in every reader's UI. | Kept |
| 2 | Launch, SubmitForm, ImportData, Sound, Movie, Hide, SetOCGState, Rendition, Trans, GoTo3DView actions | `/A` and `/AA` on annotations, links and fields | `Launch` starts a program or opens a file on the recipient's machine; the rest run behaviour the sender did not intend to send. | Kept (`src/renderer/link-targets.ts:189-191`: a link InkLeaf cannot follow is left exactly as it is) |
| 3 | Embedded files and portfolios | `/Names /EmbeddedFiles`, `/Collection`, `/AF` (PDF 2.0 associated files), `/FileAttachment` annotations, `/EF` | The sender's other documents travel inside the file, often private ones, and a portfolio presents them on open. | Kept, bytes intact |
| 4 | Hidden annotations | Any annotation with the Hidden (bit 2) or NoView (bit 32) flag (ISO 32000-1, 12.5.3, annotation flags) | Invisible in every viewer, still in the file and easy to extract. A comment can name the sender's client. | Kept |
| 5 | Optional content that is off by default | `/OCProperties` `/D /OFF`, and the `/OC` marked-content blocks it controls (ISO 32000-1, 8.11) | Content the recipient does not see but can switch on in one click, and layer names that can describe the sender ("Internal workings"). | Kept, structure and names intact |
| 6 | XMP metadata | Catalog `/Metadata` (ISO 32000-1, 14.3.2) | Author and organization, the tool and its version, creation and edit dates, sometimes document IDs and an edit history. Survives even when the info dictionary is cleaned, because it is a separate stream. | Kept, including `xmp:CreatorTool` and `pdf:Producer` from the original program |
| 7 | Document information | Trailer `/Info` (ISO 32000-1, 14.3.3): `Author`, `Creator`, `Subject`, `Keywords`, `CreationDate`, `Producer`, `Trapped` | The sender's name, the program used, an internal subject line and keywords. | Kept, except `Producer`, which every save overwrites with "InkLeaf PDF" (`exporter.ts:1321`) |
| 8 | File identifiers | Trailer `/ID` (ISO 32000-1, 14.4) | `ID[0]` is the permanent identifier of the original file: every copy ever made from it carries the same value, so two files can be tied to the same source. | `ID[0]` kept unchanged, `ID[1]` regenerated |
| 9 | InkLeaf's own description of the marks | Page `/PieceInfo /InkLeaf` (a Flate JSON stream, `own-marks.ts:142-163`), info `/InkLeaf`, `/NM "InkLeaf <id>"` on markup annotations | It holds the text of every text box, callout, stamp and edited text, plus the geometry of every mark, in a form anyone can read after unzipping. The recipient needs none of it. | Kept on every save |
| 10 | Other apps' private page data | Page `/PieceInfo` (Word, Acrobat), page `/LastModified`, page-level `/Metadata` | Tool and version, sometimes an edit trail. | Kept |
| 11 | Page thumbnails | Page `/Thumb` | A picture of the page as it once was, which can show what a redaction removed. | Kept; only the redaction path drops it (`redact_doc.rs:631`) |
| 12 | Pages outside the page tree, and what still points at them | Stray page objects, bookmarks, links, tags, field boxes (`stray_pages.rs:1-16`) | A page dropped from the tree but still referenced keeps its text inside the file, where no viewer shows it but anyone can dig it out. | Handled only when pages were dropped (`exporter.ts:1331`) |
| 13 | Unreachable objects | Earlier revisions, replaced pictures and fonts, orphaned streams | Old content nobody points at. | Already dropped: pdf-lib writes only what the trailer reaches, and `finalize` prunes the rest |
| 14 | Hybrid XFA copy | `/AcroForm /XFA` | Carries the answers from before the user's edits, which Acrobat and government portals prefer over the real fields. | Already deleted on every save (`exporter.ts:767`) |
| 15 | Form field names and values, when the form is flattened | `/AcroForm` | Field names can describe the workflow ("salary_band"), and a hidden field can carry data. | Kept, because fields are kept |
| 16 | Photo details inside embedded pictures | Image XObjects | Camera, date and GPS from the sender's phone. A PNG or JPEG under 2400px is embedded byte for byte (`src/renderer/ui.ts:302-314`, `exporter.ts:503-513`), so its EXIF survives. | Kept |
| 17 | `/NeedAppearances` | `/AcroForm` | Not a leak, but it tells the viewer to rebuild every field appearance, which makes a flattened copy look different from what was checked. | Kept, and deleted by the PDF/A path already (`pdfa.ts:273`) |

Three of these need a word more than a table row:

**Item 5, optional content.** Removing `/OCProperties` is not a fix: with the
dictionary gone, viewers show marked content that was hidden (ISO 32000-1,
8.11.2). Removing hidden layer content means walking each page's content stream
and dropping the `/OC ... BDC` blocks whose group is off by default. The renderer
has no content-stream tokenizer today (the text reader in
`src/renderer/pdf-text.ts` decodes strings, it does not rewrite operators), and
`PLAN.md` forbids changes under `core/`. So this is the one item that cannot be
done inside the current ground rules. Recommendation in section 7.

**Item 12, and the pruning that follows.** pdf-lib writes only what the trailer
reaches, so a truly unreferenced object disappears on save (measured). What it
does not fix is a page that was dropped while something still points at it. That
is what `stray_pages` exists for, and it should run on every prepared copy, not
only when pages were dropped.

**Item 16, photo details.** Re-encoding every picture would strip EXIF, but it
also changes quality and file size, and it is not what a "prepare to send" copy
should quietly do to a photograph the sender chose. Recommendation in section 7.

---

## 4. What must never be touched

| Kept | Why |
| --- | --- |
| Page content streams, except for the flatten drawings appended to them | The document itself. |
| The text layer, including invisible OCR text (rendering mode 3) and `/ActualText` | A scan's searchable text looks like hidden content and is not: it is what makes the file usable. Removing it would be the one change nobody would forgive. |
| Fonts, embedded and standard | Text would reflow or fail to draw. |
| Page boxes: `/MediaBox`, `/CropBox`, `/TrimBox`, `/BleedBox`, `/ArtBox`, and `/Rotate` | Print, imposition and the app's own crop tool depend on them. |
| Bookmarks and their destinations | Structure the recipient needs. |
| Links and their destinations | Same. Only a dangerous action inside a link goes; a link with a URI or an internal destination keeps working. |
| Tags: `/StructTreeRoot`, `/MarkInfo`, `/ParentTree`, `/Alt`, `/ActualText` | Accessibility, and what a screen reader reads. |
| `/PageLabels`, `/Lang`, `/ViewerPreferences`, `/OutputIntents` | How the document opens, reads and prints. |
| Page count, order and size | Obvious, and worth a test. |
| Form field values when the user keeps the form fillable, and signature fields and their `/V` always | The answers and the evidence of signing. |
| The original file on disk | The command writes a copy. |

---

## 5. What the command says before it runs

One dialog, before anything is made. It names only what is true of this file.

**Title:** Prepare to send.

**Body:** rows with a count in a value column, under three headings. A row
disappears when its count is zero, so the dialog never lists something this file
does not have. Rows rather than sentences: a label with a count is the same
sentence in every language, and it avoids Arabic plural agreement entirely (see
5a).

> InkLeaf will make a copy that is safe to hand over. Your document stays as it
> is. The copy is saved as `<name> (to send).pdf`.

**Remove**

| Row | Value |
| --- | --- |
| Scripts | 1 |
| Attached files | 2 |
| Hidden comments | 3 |
| The file's identifier | |
| The file's details: author, program, dates | |

**Flattened into the page**

| Row | Value |
| --- | --- |
| Annotations | 12 |
| Form fields | 4 |

- Under it: "They look the same and cannot be edited afterwards."
- Beside the form row, the choice: *Keep the form fillable* (default off, section
  7).
- A second line: "What you drew on the pages stays exactly as it is, but this copy
  won't be editable in InkLeaf again."

**Kept as it is**

- "The pages, the text, the bookmarks, the links and the page boxes."
- "Comments: 3, readable by whoever gets the file."

**What this file has that this version cannot handle** (a row each, only when
present)

| Row | What it says |
| --- | --- |
| Layers | 2. Content in a layer that is switched off is not removed in this version, so check it before sending. |
| Digital signature | The prepared copy will show the signature as the document having changed, not as valid. |
| XFA form | Make a regular PDF copy first (File › Save as a Regular PDF…), then prepare that. |
| Photo details | 2 pictures. They carry camera or location details and stay as they are. |

**Buttons:** Cancel (default) and "Prepare the copy".

**After it runs:** a result card, "Ready to send", with the same two rows
(Removed, Flattened) counted from the report, the line "Nothing that should not
travel is left in this copy", then "Open in a new tab" and "Save copy…"
(`tools.ts:78-87` is the pattern). If anything could not be removed, it says so
there rather than in a toast that disappears.

No "don't ask again", no remembered default that skips the dialog: this is the
one command where the person should see the list every time.

### 5a. The Arabic wording

He reads the app in Arabic, so this dialog has to be written in Arabic and not
run through a translator. The lines below match the register the app already
uses: the Arabic file (`src/renderer/i18n/ar.json`) is clear Modern Standard
Arabic, keeps "InkLeaf", "PDF" and file names in Latin inside «», and already
has the button labels this dialog needs.

How a string gets its Arabic: the key is an FNV-1a fingerprint of the English
text (`src/shared/i18n.ts:29-37`), so the code holds the English, and the Arabic
line is added to `ar.json` under that key. `node scripts/i18n.mjs` lists what is
missing. Counts render through `Intl.NumberFormat('ar')`, so a count of 12 shows
as ١٢ without any work.

| English (what the code calls `t()`) | Arabic |
| --- | --- |
| Prepare to send | جهّز للإرسال |
| InkLeaf will make a copy that is safe to hand over. Your document stays as it is. | سيُنشئ InkLeaf نسخة آمنة لمشاركتها. يبقى مستندك كما هو. |
| The copy is saved as “{name} (to send).pdf”. | تُحفظ النسخة باسم «{name} (to send).pdf». |
| Remove | يُزال من النسخة |
| Scripts | نصوص برمجية |
| Attached files | ملفات مرفقة |
| Hidden comments | تعليقات مخفية |
| The file's identifier | معرّف الملف |
| The file's details: author, program, dates | بيانات الملف: المؤلف والبرنامج والتواريخ |
| Flattened into the page | يُدمج في الصفحة |
| Annotations | تعليقات توضيحية |
| They look the same and cannot be edited afterwards. | تبقى كما تظهر الآن، ولا يمكن تعديلها بعد ذلك. |
| Form fields | حقول النموذج |
| Keep the form fillable | أبقِ النموذج قابلًا للتعبئة |
| What you drew on the pages stays exactly as it is, but this copy won't be editable in InkLeaf again. | ما رسمته على الصفحات يبقى كما هو، لكن النسخة لن تعود قابلة للتعديل في InkLeaf. |
| Kept as it is | يبقى كما هو |
| The pages, the text, the bookmarks, the links and the page boxes. | الصفحات والنص والإشارات المرجعية والروابط وحدود الصفحة. |
| Comments: {count}, readable by whoever gets the file. | تعليقات: {count}، تبقى مقروءة لمن يستلم الملف. |
| What this file has that this version cannot handle | في هذا الملف ما لا يعالجه هذا الإصدار |
| Layers: {count} | طبقات: {count} |
| Content in a layer that is switched off is not removed in this version, so check it before sending. | محتوى الطبقات المُغلقة لا يُزال في هذا الإصدار، فراجعه قبل الإرسال. |
| Digital signature | توقيع رقمي |
| The prepared copy will show the signature as the document having changed, not as valid. | النسخة الجاهزة ستُظهر التوقيع على أنه تغيّر المستند، لا توقيعًا صالحًا. |
| XFA form | نموذج XFA |
| Make a regular PDF copy first (File › Save as a Regular PDF…), then prepare that. | أنشئ نسخة PDF عادية أولًا من «ملف › حفظ كملف PDF عادي…»، ثم جهّز تلك النسخة. |
| Photo details: {count} | بيانات الصور: {count} |
| They carry camera or location details, and stay as they are. | صور تحمل بيانات الكاميرا أو الموقع، وتبقى كما هي. |
| Prepare the copy | جهّز النسخة |
| Ready to send | جاهزة للإرسال |
| Removed | أُزيل |
| Flattened | دُمج |
| Nothing that should not travel is left in this copy. | لم يبقَ في هذه النسخة ما لا يجب أن يسافر مع الملف. |

Reuse, do not retranslate: **إلغاء** (Cancel), **فتح في علامة تبويب جديدة**
(Open in a new tab), **حفظ نسخة…** (Save copy…) and **ملف** (File) are already in
`ar.json`.

Five choices in the table are Arabic first, not English carried over, and they
should stay that way:

- **Scripts** is «نصوص برمجية», the app's own word for them (the web-page print
  line in `ar.json` uses it), not a transliteration of "script".
- **Flattened** is «يُدمج في الصفحة» (merged into the page). A literal «يُفرَد»
  means nothing to an Arabic reader; «يُدمج» says what actually happens.
- **Annotations** is «تعليقات توضيحية», the word the app already uses. Arabic has
  no umbrella word for what the code calls "marks": the app says تظليل for a
  highlight, رسم for a drawing, ختم for a stamp and حبر for ink, so the dialog
  names the one thing that is flattened (annotations) and says separately, in a
  sentence, that what was drawn stays as it is.
- **Hidden comments** is «تعليقات مخفية», not «ملاحظات»: the app's Arabic uses
  تعليقات for comments everywhere (the Comments panel, the note tool), and
  bookmarks are «الإشارات المرجعية», which is why the kept line says that and not
  «الفهرس».
- The layer line says «محتوى الطبقات المُغلقة لا يُزال» rather than naming a
  feature the app does not have: the person needs to know that something they
  cannot see is staying in the file.

The sentence about the copy's name keeps the Latin file name inside «», the way
`ar.json` already handles names ("غيّر برنامج آخر الملف «{name}»"), so the bidi
layout does not scramble it.

---

## 6. How it will be tested

**The fixture.** A new `tests/fixtures-src/prepare-to-send.mjs` (the pattern of
`objects.mjs` and `crop-pages.mjs`) writes `tests/fixtures/to-send.pdf` with every
item from section 3, each carrying a unique marker string:

- 3 pages, the third reachable only through a bookmark and a link, so it
  exercises the stray-page case when a page is dropped;
- document JavaScript in `/Names /JavaScript`, a `/OpenAction` script, and a
  script action on a link annotation;
- an embedded text file with a marker inside, a `/Collection` entry, and a
  `/FileAttachment` annotation;
- an optional content group switched off by default, with marked content on page
  1 and a sender-revealing layer name;
- an XMP `/Metadata` stream with a marker author and `xmp:CreatorTool`;
- a full info dictionary (`Author`, `Creator`, `Subject`, `Keywords`,
  `CreationDate`, `Producer`) with markers in each;
- a form with a text field (filled), a checkbox, a dropdown and a signature
  field;
- a highlight, an ink annotation, a sticky note whose text names the sender's
  client, a URI link, a hidden annotation (flag 2), a `/Popup`;
- a page `/Thumb`, a page `/PieceInfo` and `/LastModified`;
- invisible text (rendering mode 3) on page 1 that must survive;
- a JPEG with EXIF GPS, embedded.

**Test A, the function on its own** (bundled with esbuild like
`tests/page-range.mjs`): call `prepare(bytes, options)` directly, then read the
result back with `qpdf --qdf --object-streams=disable` and pypdf, which the suite
already uses (`tests/smoke.mjs:8, 320-330`):

- every removed item's marker returns zero matches in the decompressed file:
  scripts, attachment name and bytes, hidden annotation's contents, hidden layer
  content, XMP markers, info markers, the old `/ID[0]`;
- one sweep: no marker string from the removed list appears anywhere in the
  decompressed output;
- kept markers are still there: page text, invisible text, bookmarks, link URI,
  page boxes, tags, field values when kept;
- page count, page sizes and `/Rotate` unchanged;
- the file passes `qpdf --check`.

**Test B, the look** (pdftoppm at 70 dpi, as `tests/smoke.mjs:327` already does):
page 2 of the fixture has no marks, so its rendering before and after must be
pixel-identical. Page 1 has marks, so its rendering must differ only where the
flattened annotations sit: compare a mask of the annotation rectangles, not the
whole page.

**Test C, in the app** (a case in `tests/smoke.mjs`): open the fixture, run the
command through its `data-command`, save the copy.

- the open document's file on disk is unchanged (hash before and after);
- the copy opens, the pages look the same, and no mark is selectable (no
  `/PieceInfo`, so InkLeaf reads nothing back);
- "Check signatures" on the copy reports the signature and that the document has
  changed, not a valid signature;
- the copy of a fillable-kept form still types; the copy of a flattened form does
  not.

---

## 7. Decisions for you

Each one is a real choice, with my recommendation. Nothing here is built yet.

1. **Form fields, default.** Flatten (recipient reads the answers, cannot change
   them, the data stops being machine-readable) or keep fillable (recipient can
   type, field names and values stay in the file). Recommendation: flatten by
   default, with *Keep the form fillable* as a one-click choice in the dialog, and
   the dialog saying which one it will do. Confirm the default.

2. **Sticky notes.** They cannot be flattened into a picture: the text lives in
   the popup, and an icon without its text is a dead end. So the choice is keep
   them as comments (readable by the recipient, author name included unless the
   author string is cleared) or remove them. Recommendation: keep, remove only
   the author name, and say in the dialog how many comments will be readable.
   Confirm, because for a review copy the comments may be the whole point.

3. **Layers (optional content).** Removing hidden layer content needs a
   content-stream pass, which today means either a new tokenizer in the renderer
   or a change under `core/` (which `PLAN.md` forbids). Recommendation for this
   release: detect, report in the dialog, and keep the layer structure as it is;
   treat "remove hidden layers" as its own item afterwards, with your decision on
   whether `core/` may be touched for it. Confirm.

4. **Document title.** Keep `/Title` (the document's own name, useful to the
   recipient) and drop the rest of the info dictionary. Recommendation: keep the
   title. Confirm.

5. **Photo details (EXIF).** Recommendation for this release: report them in the
   dialog and keep the pictures as they are; offer "remove photo details" as a
   separate choice later, because it means re-encoding the sender's photographs.
   Confirm.

6. **Where it lives.** Tools menu after Compress, ribbon Tools tab, All Tools.
   Say if you would rather it sat in the File menu next to Share.

---

## 8. What this is not

- Not encryption: Share Securely (`src/renderer/secure-share.ts`) locks a copy so
  only the right person can open it. The two commands can be used together, in
  either order.
- Not redaction: redaction removes what is under a box, for good. This command
  does not decide what is secret, it only removes what the sender should not
  carry along.
- Not compression, not repair, not a PDF/A conversion. It does not change the
  document's content, layout, text or structure.

---

## Appendix A: what a save does today (measured)

Method, run on the day of writing, reproducible:

1. Build a file with every item: reportlab for the page and the form field, pypdf
   for the annotations, the scripts, the attachment, the optional content group,
   the XMP stream and the info dictionary.
2. Round-trip it through pdf-lib 1.17.1 with the app's exact settings:
   `PDFDocument.load(bytes, { updateMetadata: false, parseSpeed: 1500 })`
   (`exporter.ts:1413`), then `setProducer('InkLeaf PDF')` and
   `setModificationDate(new Date())` (`1321-1322`), then
   `save({ useObjectStreams: true, updateFieldAppearances: false, objectsPerTick: 1500 })`
   (`1323`).
3. Inspect both files with `qpdf --qdf --object-streams=disable` and compare.

| Item | Before | After |
| --- | --- | --- |
| `/OpenAction` JavaScript | present | present |
| `/Names /JavaScript` | present | present |
| `/Names /EmbeddedFiles` + the attached bytes | present | present |
| `/OCProperties`, one group off by default | present | present |
| `/Metadata` XMP: `dc:creator`, `xmp:CreatorTool`, `pdf:Producer` | present | present |
| `/Info`: Author, Creator, Subject, Keywords, Title, CreationDate | present | present |
| `/Info /Producer` | "Acrobat Distiller 23.0" | "InkLeaf PDF" |
| `/Info /ModDate` | old | now |
| Trailer `/ID[0]` | a value | the same value |
| Trailer `/ID[1]` | a value | a new value |
| AcroForm text field and its value | present | present |
| Highlight, URI link, sticky note (text included) | present | present |
| An object nothing references | present | gone |

Read from the code rather than measured: `/Thumb` survives a normal save (only
`redact_doc.rs:631` removes it); `/PieceInfo /InkLeaf` is written on every save
(`own-marks.ts:142`); a hybrid form's `/XFA` copy is deleted on every save
(`exporter.ts:767`).

What this means: the app's save is not a filter. Everything that identifies the
sender, and everything that runs, survives a save untouched today. Prepare to
Send is new behaviour, not a switch on something that already exists.

---

## Appendix B: how it fits the codebase

- **New file** `src/renderer/prepare-to-send.ts`, GPL SPDX header:
  - `prepare(bytes: Uint8Array, options): Promise<{ bytes, report }>`, pure and
    testable without the app;
  - `prepareToSendDialog(doc, host)`, the dialog and the copy.
- **Reuse, do not duplicate:** factor the PDF/A strip pass out of `pdfa.ts:255-300`
  into a shared `sanitize(pdf, options): string[]` used by both, so a fix lands in
  one place. `exportPdf` (`tools.ts:31`) for the bytes. pdf-lib's
  `PDFForm.flatten()` for widgets. `core.finalize` for stray pages and pruning.
  `hideSignatureBoxes` for the signed case. `api.saveCopy` for the copy.
- **Wiring:** `prepare-to-send` in `src/shared/commands.ts` (Tools), a case in
  `app.ts` next to `compress` (`app.ts:1841`), a ribbon button, an All Tools entry,
  and the strings in `src/renderer/i18n/strings.json`.
- **No new dependencies. No changes under `core/`.**
