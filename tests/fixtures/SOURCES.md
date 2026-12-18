# Where the test files come from

Most files here are made by `tests/make_fixtures.py`. The ones below aren't.

- `arabic-fold.pdf`: one Arabic line whose own text layer says what it shows
  (إيجار with U+0625, شقة with U+0634), an English line and a drawing, for the
  replace-and-save test. `tests/fixtures-src/arabic-fold.mjs` writes it
  (`node tests/fixtures-src/arabic-fold.mjs`).

- `objects.pdf`: one page with a line of text, an embedded picture, a filled
  rectangle and a shading fill, for the Edit object tests. `tests/fixtures-src/objects.mjs`
  writes it without any dependency (`node tests/fixtures-src/objects.mjs`);
  `objects()` in `tests/make_fixtures.py` draws the same page with reportlab.

- `xfa-imm1344e.pdf`: IMM 1344, "Application to Sponsor, Sponsorship
  Agreement and Undertaking", a filled-in sample of an XFA form by
  Immigration, Refugees and Citizenship Canada. It's a real government form
  that is free to use but not to be sold, as printed at the bottom of each
  page. The copy here is `test/pdfs/xfa_filled_imm1344e.pdf` from the pdf.js
  project (https://github.com/mozilla/pdf.js), where it's used for the same
  kind of test. The names and answers in it are made up.

- `rotated.pdf`, `twosize.pdf`, `split.pdf`: the typing and re-flow limits. One
  page whose paragraph is turned 30 degrees, one wrapped paragraph with a word
  set larger than the rest, and one paragraph whose four full lines end at the
  bottom of page one with its last words at the top of page two. Made by
  `typing_limits()` in `tests/make_fixtures.py`.

- `mixed.pdf`: the crop window's six pages (portrait, landscape, a small one, a
  turned one, one carrying ArtBox/TrimBox/BleedBox, one already cropped in the
  file). `node tests/fixtures-src/crop-pages.mjs` writes it.

- `paragraph.pdf`, `column.pdf`: written by hand as the smallest possible PDFs,
  one wrapped paragraph and one column of short entries.

- `chrome-arabic.pdf`: an Arabic page printed by Chromium itself - Electron's
  `webContents.printToPDF` on a hidden window, Electron 152 / Chromium
  152.0.7977.167 - so it carries a real browser's shaping. Its runs arrive one
  character at a time in visual left-to-right order, the reverse of how the
  line reads, which is what `tests/copy-arabic-chrome.mjs` needs and asserts.
  Regenerate with `node tests/fixtures-src/chrome-arabic/make.mjs`.

- `arabic-password-qpdf.pdf`: `sample.pdf` protected by qpdf 10.6.3 with AES-256
  (revision 6), user password "كلمة-السر-٢٠٢٦" and owner password
  "owner-كلمة" - a password SASLprep refuses, because it ends with an
  Arabic-Indic digit rather than an Arabic letter. It is what
  `core/tests/arabic_password.rs` opens, and what proves the app can open an
  Arabic-password file written by another program:

      qpdf --encrypt "كلمة-السر-٢٠٢٦" "owner-كلمة" 256 -- \
        tests/fixtures/sample.pdf tests/fixtures/arabic-password-qpdf.pdf
