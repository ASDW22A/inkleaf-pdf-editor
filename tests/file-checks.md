# Checks that read the saved file

Most of smoke's checks read the app. The ones that open the saved PDF are the
only proof that what a person did reached the file, so each one has to look for
words that **only its own feature** can write. A check that asserts "some text
is in the file" when several features can put text there cannot tell them
apart, and it stays green with its feature missing.

Two checks learned this the hard way:

- `watermark is in the file` looked for `CONFIDENTIAL`, which is also one of the
  stamp words. It passed while the watermark was saving nothing at all. It now
  looks for `WATERMARK CHECK`, words only the watermark writes.
- `compare lists the changes` looked for `CONFIDENTIAL` too, and only saw it
  because the watermark had put it there. It now looks for `PAID` (the stamp)
  and `WATERMARK CHECK` (the watermark).

## The rule

When you add a check on the saved file, pick a word or number that:

1. no other feature in the same document writes - check the fixture and the
   other steps in that test, not just the feature you are adding;
2. survives the save as text, if you are using `pdftotext` - a mark drawn as
   curves will never appear, and the honest proof for it is a render;
3. fails when the feature is removed. Ask: if I turned this feature off, would
   this check go red? If the answer is no, the check is not about that feature.

## What each file check proves

| Check | Unique to |
| --- | --- |
| `replacement text is in the file` | find & replace - `INV-2042`, and `INV-2041` must be gone |
| `added text is in the file` | the text tool - `Approved by front office` |
| `edit is in the file` | editing a page's own text - `Reservation 1477`, not `7741` |
| `page numbers are in the file` | page numbers - `Page 1 of 3` and `Page 3 of 3` |
| `watermark is in the file` | the watermark window - `WATERMARK CHECK` |
| `stamp is in the file` | the stamp tool - `PAID` |
| `OCR text is saved in the file` | OCR - `Booking reference 58213`, `Rohan Verma` |
| `PDF/A keeps the text` | the PDF/A copy - `Invoice number` |
| `the replaced words are not kept anywhere in the file` | redaction - `INV-2041` absent from the file and from the qpdf dump |
| `crop saved as the page's crop box` | the crop window - page 3's crop box narrower than its media |
