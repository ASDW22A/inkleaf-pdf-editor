<div align="center">

<img src="website/icon-180.png" alt="Inkleaf" width="160">

# Inkleaf PDF

**A free, offline PDF editor for Windows. Open a PDF, change it, save it.**
No accounts, no uploads, every tool free.

![Windows](https://img.shields.io/badge/WINDOWS-SUPPORTED-00C853?style=for-the-badge&logo=windows&logoColor=white)
![Licence](https://img.shields.io/badge/License-GPL--3.0--or--later-blue?style=for-the-badge)

</div>

This repository is a Windows-only build of [Inkleaf](https://github.com/priyanshdas/inkleaf). Everything below describes the Windows app; there is no macOS, Linux or phone build here.

## Getting it on Windows

Installers are built from this repository, on demand:

1. Open the **Actions** tab, pick **Release**, then **Run workflow** and choose the tag to build (for example `v3.4.1-fork4`).
2. When the run finishes, download `Inkleaf-Setup.exe` or `Inkleaf-Portable.exe` from the run's artifacts.

A build runs weekly on its own as well. The installers are unsigned unless a signing certificate is set up (see [Signing](#signing)).

## What it does

- **Edit text.** Click a line of the PDF, retype it. When the words no longer fit, the paragraph is reflowed: the text is re-broken at the same width and the lines are laid out again. The file's own words are removed on save, not covered over.
- **Redact.** Draw a box; the text under it is deleted from the file, not hidden.
- **Annotate.** Pen, highlighter, underline, strike-out, squiggly, shading, rectangles, ellipses, lines, arrows, clouds, polygons, callouts, text boxes, stamps and comments. Text marks are saved as standard PDF annotations, so other readers list them in their comments panel.
- **Sign.** Draw, type or upload a signature, or sign with a certificate (`.pfx`/`.p12`, RSA or EC).
- **Fill forms.** Text fields, checkboxes, radio buttons, dropdowns, and XFA forms as used by governments and banks.
- **Pages.** Reorder, rotate, delete, insert, crop, extract, split and merge.
- **Comments and bookmarks**, saved as standard PDF annotations and outlines.
- **Find and print**, with a preview that follows every change.
- **OCR.** Makes scans searchable and editable, in many languages.
- **Type in any major script.** Arabic, Hindi, Bengali, Japanese and the rest are shaped properly, right to left where they should be.
- **Convert**, compare, compress, and password-protect.

## Building it yourself

Node 22 and the Rust toolchain are needed.

```
npm ci
npm run build          # app/ is the built application
npm run typecheck
npm run dist:win       # Inkleaf-Setup.exe and Inkleaf-Portable.exe in dist/
```

The end-to-end suite is run by CI on every change (`npm test` locally needs a display; CI runs it under xvfb).

### Signing

A signed Windows installer needs `WIN_CERTIFICATE` (the `.pfx`, base64) and `WIN_CERTIFICATE_PASSWORD` as repository secrets. Without them the build is unsigned, and Windows warns the first time it is run.

## Tests

- `npm test` builds the app and runs the end-to-end suite (Electron, with a display).
- `npm run typecheck` and `npm run build` run first in CI, so a type error fails fast.
- The Rust core has its own tests: `cd core && cargo test --release`.

## Known limits

- **Scanned PDFs** are pictures of text. Run Tools › Recognise text first; after that Find, copy and Edit text work on them. Redact on a scan covers the area rather than removing pixels.
- **Reflow** handles one column of left-aligned text. Centred or right-aligned text, tables and columns keep the single-line edit.
- **Text below a reflowed paragraph is not moved**: a paragraph may only grow into space that is empty on the page, and the edit is refused rather than overlapping the block below.
- **Selecting text** works on the words in the PDF. Pictures and drawings already in the file can't be selected or moved, only things you've added.
- **Compare** works on the words. Pictures, colours and layout changes aren't reported.

## Privacy

The app sends nothing anywhere unless you ask it to: the AI tools, Web page to PDF and Share send only what you point them at. Everything else works offline. No accounts, no telemetry.

## Licence

GPL-3.0-or-later. Inkleaf was written by [Priyansh Das](https://github.com/priyanshdas); this is a Windows-only build of it, with changes of its own.
