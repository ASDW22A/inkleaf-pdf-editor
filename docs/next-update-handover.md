# Inkleaf PDF: handover

This is the brief for whoever picks Inkleaf PDF up next. It says where the repository stands, what shipped in the last night of work and why, what is still open, and how to run the checks. Read it end to end before you touch code.

Where this document and the code disagree, the code wins on facts and this document wins on intent. Say so in the pull request rather than choosing silently.

---

## 1. The app, in one page

**What it is.** Inkleaf PDF is a free, offline PDF editor for Windows: open a PDF, change it, save it. No accounts, no uploads. Open source under GPL-3.0-or-later.

**Repository.** `https://github.com/ASDW22A/inkleaf-pdf-editor` (a fork of `priyanshdas/inkleaf`; the fork is what ships).

| Layer | What it is |
| --- | --- |
| Shell | Electron. `src/main/` is the Node side: windows, menus, dialogs, the updater, IPC. `src/shared/api.ts` is the typed IPC contract. |
| Renderer | Plain TypeScript, no framework, no JSX. DOM is built with a small `h()` helper. Everything the user sees lives in `src/renderer/`. |
| PDF reading | pdf.js. Pages render to canvas; the operator list says what a page draws. |
| PDF writing | `pdf-lib` for content the app adds, plus a Rust → WebAssembly core (`core/`) for whole-document passes: inspect, decrypt, redact, repair, compress, protect, fonts, and moving a picture the file already contains. |
| Updates | `electron-updater` reading GitHub releases; installers built with `electron-builder` (NSIS). |
| Build and test | `node scripts/build.mjs` bundles the renderer into `app/`. `npm run typecheck`. `tests/smoke.mjs` is a long end-to-end suite that drives the real app with `playwright-core`. |

**Run it on a headless Linux machine:**

```bash
npm ci
node scripts/build.mjs
npm run typecheck
xvfb-run -a node tests/smoke.mjs            # the whole suite
ONLY=imagemove xvfb-run -a node tests/smoke.mjs   # one section
```

**Rules of the codebase.** Every file starts with `// SPDX-License-Identifier: GPL-3.0-or-later`. User-facing strings go through `msg()` / `t()`, never a bare literal. No new runtime dependencies. Typecheck clean. Tests assert numbers, not only screenshots.

---

## 2. How to work

1. **Your own machines.** Build, run, test and measure on your infrastructure.
2. **Branch off `main`** and open a pull request. **Never push to `main`**: no direct commits, no force-push, no tags, no releases.
3. **Run the checks before you push** and make them pass (section 7).
4. **Write tests for new behaviour** in the shape of `tests/smoke.mjs`: drive the built app, assert numbers. A screenshot alone is not a test.
5. **Do not add dependencies**, and do not change the release workflows, the signing setup or the version number. If a change needs one of those, say so in the pull request instead.
6. **Say what you measured and what you left undone** in the pull request. A failed check that predates your branch is reported with its output, never deleted or skipped.

---

## 3. Where the repository stands

- `main` is `3192071`, version **3.4.38**.
- Release `v3.4.38-fork4` is published, with all four assets verified: `Inkleaf-Setup.exe`, `Inkleaf-Portable.exe`, `Inkleaf-Setup.exe.blockmap`, `latest.yml` naming 3.4.38.
- **CI is green end to end**, twice in a row (3.4.37 and 3.4.38), for the first time since 3.4.15. Both the wasm guard step and the full end-to-end suite pass.
- Every version is cut the same way: bump `package.json`, dispatch `release-tag.yml` on `main` (it tags `v<version>-fork4` and cuts the release), then dispatch `release.yml` at that tag. The build refuses to publish if the tag's commit differs from its own.

### What the last night shipped, in order

| Version | What it carries |
| --- | --- |
| 3.4.33 | A single mark can be dragged to move it, and a click on one mark of a group leaves only that one selected. |
| 3.4.34 | A test that had drifted: the rotate handle lives in the Edit object tool, not in Select. The app was right; the check was wrong. |
| 3.4.35 | Startup instrumentation: one debug log line recording where a window's startup time goes. |
| 3.4.36 | The download-opens-a-tab check, which was the check lying rather than the app: it read the tab list before the page existed. |
| 3.4.37 | The update chip shows the real download size, and the whole update path is in Arabic with the version and percentage bidi-isolated. |
| 3.4.38 | The Arabic tool and panel vocabulary (rail, ribbon, shapes gallery, properties panel, Quick Access Toolbar), and a picture drawn once after a resize or an arrow-key nudge instead of twice. |

---

## 4. Two findings worth more than the code

**An update is about 0.7 MB, not 166 MB.** The updater downloads the changed blocks, not the whole installer. The 47 MB gap between `Inkleaf-Setup.exe` and `Inkleaf-Portable.exe` is the price of differential updates, deliberately paid. The chip used to show the full installer size, which is likely why updating felt expensive on a metered connection.

**The obvious fix for the 300 MB open does not pay.** Reading the file in ranges instead of whole measured 2046 ms median against 1998 ms for the full read on a real 212 MB scan, because each range request costs 30–60 ms through the app protocol. The measurement, the fixtures and the two dead ends are in `docs/next-update-handover/perf/plan-300mb-open.md`, with the harness beside it (section 5). Do not redo this experiment; the numbers are the point. Nothing from that branch ships.

---

## 5. Reproducing the measurements

Everything behind the numbers above is in `docs/next-update-handover/perf/`, so a later reader does not have to rebuild the harness from a description.

| File | What it is |
| --- | --- |
| `plan-300mb-open.md` | The write-up: the fixtures, both sets of numbers, the two dead ends, and the verdict that the range open does not ship. |
| `make-scan-fixture.py` | Builds both fixtures: the 200-page 212 MB scan and the padded 300 MB probe. It parses, but it was written out from an inline run and has not been re-run since, so expect to fix a path or two. |
| `perf.mjs` | Takes a PDF, reports launch to first page plus 60 scroll frames, three zoom steps and the renderer's own time. |
| `perf-log.mjs` | Takes a PDF, prints the startup line from the debug log, so it needs 3.4.35 or later. |
| `tabs.mjs` | Opens three documents and times six switches; the three paths are on line 8. |
| `range-probe.mjs` | Needs the build with `@open` Range support and `/tmp/perf-big-300.pdf`, which the fixture script writes. |

Run conditions, which a script without them turns into a puzzle: an already-built checkout (`node scripts/build.mjs`), Linux with `xvfb`, and `playwright-core` resolvable from the checkout. The first line of each script that matters is `const root = '...'`: that is the checkout path and it has to be changed. All four run as:

```bash
xvfb-run -a node docs/next-update-handover/perf/<script>.mjs [file.pdf]
```

The box's run-to-run noise is ±200 ms, so any conclusion here needs three runs and a median, not a single number.

---

## 6. What is open, in the order worth taking

1. **The properties panel disagrees with the screen for a moved or resized picture.** It still reports the file's own Position and Size after the mark has moved, so the panel and the picture say different things.
2. **The picture redraw fix has no standing regression test.** The corner checks ship; the pixel proof that showed the double draw and its removal was measured by harness, not by a test in the repository. That test is still owed.
3. **43 Arabic sentences remain.** All of them explain behaviour rather than name things, and one needs Arabic plurals. Coverage is 1,813 of 1,859 strings.

---

## 7. The checks

Run these before pushing:

```bash
npm ci
node scripts/build.mjs
npm run typecheck
npm run test:debuglog          # the debug log and a settings write that fails
npm run test:unit              # formcalc, debuglog, updateflow, urlguard
xvfb-run -a node tests/smoke.mjs
```

`tests/smoke.mjs` runs every section. `ONLY=` takes a comma-separated list of section names to run just those:

```
editing, selecttext, textmarks, objecttool, imagemove, imageangle, multiselect,
align, qat, v2, rail, ribbon, textwrap, reflow, findreplace, findcjk, readingplace,
openmany, taborder, autosave, recoveryrace, forms, xfa, signatures, protected,
redactleak, pagedelete, noop, pdf20, ocr, convert, tools, languages, ui, ai,
link, enhance, defaultapp, share, builtin, scanner, desktop, updater, community,
getstarted, bookmarklist, paste, ownmarks, repeatmark, toner, printlayout,
repeatedparts, othermarks, storeprompt, hybrid, shortcuts, handwriting, scaninsert
```

Standalone tests outside the suite, each run with `xvfb-run -a node <file>`:

```
tests/object-press.mjs      tests/object-text-lift.mjs   tests/autoscroll.mjs
tests/drag-composite.mjs    tests/identity.mjs           tests/typing.mjs
tests/typing-limits.mjs     tests/text-reflow.mjs        tests/update-flow.mjs
tests/debug-log.mjs         tests/url-guard.mjs          tests/arabic-window-shots.mjs
```

The updater path also has `npm run test:updateflow`, which drives the state machine with a fake updater.

---

## 8. CI, and the trap that cost a night

`ci.yml` runs on pushes to `main` only (markdown and licence files are ignored), and it cancels the run in flight when a new push arrives to the same ref: `concurrency: group: ci-${{ github.ref }}`, `cancel-in-progress: true`.

The consequence is worth knowing before you trust a red or a cancelled run. For eleven versions the wasm guard step failed first, so the end-to-end suite never ran and its breakages stayed hidden. Once that was fixed, the end-to-end step needed twelve minutes, and every new push cancelled it before it finished, so "cancelled" kept looking like "red". The two green runs only happened once `main` was left alone long enough for the suite to finish.

So: **after pushing to `main`, do not push again until the run finishes.** A cancelled run is not a verdict.

The end-to-end suite needs packages a bare container may lack: `xvfb`, `poppler-utils`, `qpdf`, `python3-openpyxl`, and `pypdf`, `python-pptx`, `python-docx`, `Pillow`, `pikepdf[pdfa]`, `jsonschema<4.20`. Without `pikepdf.pdfa` the PDF/A check stops the `tools` section early; that is the environment, not the code.

---

## 9. What "done" looks like

A pull request against `main`, the checks in section 7 green, and a short note listing what changed, what you measured, and what you left undone. Nothing else is the deliverable.
