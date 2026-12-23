# Inkleaf4 — Windows-only fork plan (GitHub does the heavy work)

> **For the AI agent (Freebuff/Claude/etc.): this file is your task spec. Follow it phase by phase, one PR per phase, in order.**

## Repo facts

- **This repo:** `ASDW22A/inkleaf-pdf-editor` — **private copy of `ASDW22A/inkleaf2`**, taken on 2026-12-14 from `inkleaf2@c9957d9` with its git history. `inkleaf2` is itself a private, standalone copy of the Inkleaf v3.4.1 codebase (Electron + TypeScript PDF editor, GPL-3.0, Node 22). App code in `src/renderer/`, main process in `src/main/`, shared types in `src/shared/`, Rust core in `core/`.
- **Not a fork:** no fork network, no "Sync fork" button. Upstream sync is manual git (see last section).
- **Product goal: Windows only.** No Android, macOS, Linux, or Flatpak builds — ever, unless the maintainer reverses this in writing.
- **Execution goal: GitHub Actions does the heavy work.** The agent never runs installs/builds/tests on the maintainer's PC (see PC-LIGHT MODE below).

### Phase status in this copy

- **Phase 0, Phase 1 and Phase 2 are already implemented.** They landed in `inkleaf2` as PRs #1-#3 before this copy was taken: Windows-only `ci.yml` and `release.yml` (with `flatpak.yml` and `pages.yml` deleted), the Quick Access Toolbar in `src/renderer/qat.ts` wired into `#qat` with its smoke cases, and the Edit object tool in `src/renderer/object-scan.ts` with the `objects.pdf` fixtures.
- **Not started:** *Later phase — public Windows releases*. It needs a public releases repo and a `RELEASES_TOKEN` secret, and it stays maintainer-gated.
- The unmerged `feat/inline-image-delete` branch (PR #4 in `inkleaf2`) came across with the copy.

## PC-LIGHT MODE (applies to every phase — hard rule)

- Do **not** run `npm install`, `npm run typecheck`, or `npm test` on this PC. No local `node_modules` needed at all if you only edit files.
- The sandbox the agent works in is not this PC, and since 2026-12-14 it may run `npm ci`, `npm run build` and `npm run typecheck` there before a push so a type error never costs a CI run. The end-to-end suite stays CI-only.
- Loop per phase: edit code → commit on the phase branch → push → open PR to `main` → poll `gh pr checks <PR> --watch` → on failure read `gh run view <run-id> --log-failed`, fix, push again. Repeat until CI is green.
- **Work `feat/<phase>` branch → PR → CI green → merge → delete branch, all with `gh`.** You open the PR and you merge it. Never push version tags. Never commit feature work straight to `main` (docs like this file may go direct).
- **The maintainer has no GitHub experience.** Never tell him to open GitHub, click a button, create a PR, approve, merge, re-run a check or copy anything into a web form. Anything that needs doing in the repo, you do with `gh` (authed as `ASDW22A`) and then tell him it's done. He reads results, he does not operate GitHub.
- Private-repo Actions minutes are metered (Free plan ≈ 2,000 min/mo). Ubuntu runners are cheapest; Windows runners cost double. Keep CI lean (Phase 0). Scheduled workflows: only the two the maintainer asked for, the weekly upstream sync and the weekly dependency audit.

## Ground rules (all phases)

1. No new dependencies — use what's installed (`pdf-lib`, `pdfjs-dist`, lucide via `src/renderer/ui.ts`, `h()`/`icon()` helpers).
2. New `.ts` files start with `// SPDX-License-Identifier: GPL-3.0-or-later`.
3. All user-visible strings via `t()`/`msg()` (`src/shared/i18n.ts`); add keys to `src/renderer/i18n/strings.json` (English only).
4. Keep diffs in shared files (`app.ts`, `index.html`, `styles.css`) small and additive — append new CSS in a marked section at the **end** of `styles.css`. No reformatting. This repo must keep merging upstream.
5. Don't touch `core/` (Rust). Don't touch `mobile/` source — it simply never gets built (Phase 0 removes its builds, keeping upstream merges clean).
6. Buttons everywhere carry `data-command` / `data-menu` / `data-tool` and are handled by **one delegated click handler in `app.ts`**; pressed/disabled state syncs by querying `[data-command]`. Reuse this — don't build parallel dispatch.
7. The `Tool` union is in `src/renderer/types.ts`; adding a tool forces compile errors until `inspector.ts` (`Record<Tool, ToolInfo>`) gets its entry. Follow the compiler.

---

## Phase 0 — Windows-only conversion (branch `feat/windows-only`) — do this first

Goal: the only builds this repo ever produces are Windows builds. Source code for other platforms stays on disk untouched; only build/CI/release wiring changes.

1. **`.github/workflows/ci.yml`**
   - Delete the `android` job entirely.
   - Delete the "Phone build" step (`node scripts/build-mobile.mjs`) from the `test` job.
   - Keep the `test` job on `ubuntu-latest` (tests are platform-independent; cheapest minutes). Keep the non-blocking `audit` job as-is.
   - *Reuse note:* a proven "drop Android jobs" diff already exists in the sister repo `ASDW22A/inkleaf111`, branch `feat/quick-access-toolbar`, commit `502b996` ("ci: drop the Android app jobs"). If that local clone is available (`E:\0pencode\inkleaf111`), you may fetch and cherry-pick it; otherwise redo it — it's small.
2. **Delete `.github/workflows/flatpak.yml` and `.github/workflows/pages.yml`** (files removed on this branch — intentional divergence; deliberate, documented).
3. **`.github/workflows/release.yml` → Windows-only, artifact-first**
   - Matrix: `os: [windows-latest]` only. Remove the `flatpak` job and the `android` job. Remove all macOS branches/logic.
   - **Artifact-only for now:** build with `electron-builder --win --publish never` (via the existing `dist:win` script with the publish override removed), then `actions/upload-artifact` the installer(s) (`Inkleaf-Setup.exe`, `Inkleaf-Portable.exe`). No publishing, no secrets, no `RELEASES_TOKEN` yet.
   - Still triggers on `v*` tags **plus** `workflow_dispatch` (so builds can be tested without tagging). **Do not push any tag yourself.**
   - Do not edit `package.json`'s committed `build.publish` block (it points at upstream's releases repo; version bumps would conflict forever). The publish-target change happens in-job with `jq` in the later releases phase.
4. Leave `dist:mac`, `dist:linux`, `android:*` scripts in `package.json` unused — workflows are the gate, not scripts.
5. Disable the now-deleted workflows in the Actions tab is unnecessary once files are gone; the maintainer handles repo-settings toggles.

**Acceptance:** PR CI green end-to-end; run summary shows **only** ubuntu-test job (+ audit); no android/flatpak/pages/release jobs anywhere; a manual `workflow_dispatch` of Release produces a downloadable Windows installer artifact; `mobile/` and `core/` untouched in the diff.

## Phase 1 — Quick Access Toolbar (branch `feat/quick-access-toolbar`)

Foxit-style customizable icon strip in the titlebar (present in both classic and Ribbon layouts), left of the document tabs:

- Any toolbar/ribbon/rail button can be pinned: right-click → *"Add to Quick Access Toolbar"* / *"Remove…"*. QAT dropdown → *"Customize…"*: checkboxes for all commands, ↑/↓ reorder, Remove, **Reset to defaults** (defaults: Save, Undo, Redo, Print). Overflow collapses into a `»` dropdown.
- **New file `src/renderer/qat.ts`:** `loadQat/saveQat/renderQat/togglePinned/isPinned/openCustomize`. Items `{ kind: 'command'|'tool'|'menu', id: string }` persisted as JSON in `localStorage['inkleaf.qat.v1']` (pattern: `inkleaf.shortcuts` in `shortcuts.ts`).
- **Catalog from the live DOM:** scan `[data-command]` / `[data-tool]` / `[data-menu]` after ribbon render, dedupe by kind+id, clone icon + `title` from the source button. No hand-maintained list.
- **`index.html`:** `<div id="qat" class="qat"></div>` in `#titlebar` after `#brand`, before `#tabs`. QAT buttons reuse the same `data-*` attributes → existing `app.ts` delegated handler works untouched. Don't modify `ribbon.ts` button definitions.
- **`app.ts`:** `renderQat()` on startup + after pin/unpin; ONE delegated `contextmenu` listener (same pattern as the click handler) opening the existing `ui.ts` menu helper. Right-click on a QAT button = Remove + Customize.
- **`styles.css`:** append `/* Quick Access Toolbar (fork) */` section at end of file.
- *Reuse note:* a working implementation already exists in `ASDW22A/inkleaf111` PR #1, branch `feat/quick-access-toolbar`, commit `33c880c`. Cherry-pick it from the local ink111 clone if available (verify it still matches this spec), else implement fresh.
- Smoke test in `tests/smoke.mjs`: seed `inkleaf.qat.v1`, assert QAT buttons render in titlebar.

**Acceptance:** pin/unpin via right-click works immediately and persists across restart; Customize dialog reorders/removes/resets; identical behavior in classic + Ribbon layouts; CI green incl. new smoke case.

## Phase 2 — Edit Object, Phase E1 only (branch `feat/edit-object`)

Foxit-style tool that selects **native PDF objects** (not user marks): text blocks, images, vector shapes, shading fills. Filter chips (Inspector + ribbon group): **All / Text / Images / Shapes / Shading**. Click to select (bbox + handles), Tab/Shift+Tab cycles, Esc deselects.

Do **E1 only** (enumerate + select + safe ops). Move/resize/recolor content-stream surgery (E2/E3) is a later, separate decision — not now.

1. **New `src/renderer/object-scan.ts`:** `scanPageObjects(page): PageObject[]` via `page.getOperatorList()` (pattern in `pdf-structure.ts: pieces()`). Track CTM through save/restore/transform ops; convert to page points reusing viewport-transform helpers in `viewer.ts`/`render.ts` — find them, don't invent math.
   - `PageObject = { kind: 'text'|'image'|'shape'|'shading', box, opIndex, subtype? }`
   - Text: group via `text-finder.ts` (`textRuns`, `runAt`) into line boxes. Image: `paintImageXObjectWithTransform` (+ inline images flagged select-only). Shape: path ops terminated by a paint op → bbox from path points × CTM. Shading: `shFill` → clip-path bbox or page box flagged `approx`.
   - Top-level content stream only; objects nested in Form XObjects/patterns show as detected-but-unavailable (greyed) — Foxit parity.
2. **Plumbing (compiler forces each):** `'object'` in `Tool` (`types.ts`) → `inspector.ts` TOOLS entry → rail button `data-tool="object"` in `index.html` (existing lucide icon from `ui.ts`) → unused-letter shortcut in `shortcuts.ts` (`O` is taken by Ellipse — check the registry) → click hit-test in `editor.ts` (existing `Drag` union pattern) → selection overlay in `render.ts` reusing selected-Annot handle styles.
3. **E1 operations — reuse existing machinery:**
   - **Text →** existing `edit-text` flow (`ReplaceAnnot` + redact-on-save). Zero new export code.
   - **Delete (image/shape/shading) →** a redact-style job so the object is *actually removed* on save: mirror `exporter.ts` `redactionJobs()` → new `objectJobs()` → same Rust core redact path. True deletion, not a white cover.
   - **Replace image →** pdf-lib swap into the XObject at export, keeping the scanned box (new job type beside `redactionJobs()`; match by `opIndex + kind` re-derived from pdf-lib op order).
   - **Inspector:** read-only properties (type, x/y/w/h, image dims/colourspace) + actions Replace (images), Delete (all), Edit text (text).
4. **Identity warning:** `opIndex` is session-ephemeral. Convert every action to an Annot/job **immediately**; never persist `opIndex`; re-scan after save/reload. If pdf.js vs pdf-lib enumeration ever disagrees, fail safe with a toast — never corrupt the file.

**Acceptance:** fixture PDF (text line + embedded image + filled rectangle + shading fill, built via `tests/fixtures-src/` + `tests/make_fixtures.py` pattern) → filters isolate each kind → correct bbox selection → text edits via existing flow → delete verifiably removes the XObject after save (check with qpdf/pypdf; other objects untouched) → replace image keeps placement → undo still works for Annot ops → CI green with new smoke cases.

## Later phase — public Windows releases (maintainer-gated, do not start unprompted)

Create **public** repo `ASDW22A/inkleaf2-releases` (installers/update feed can't be served from a private repo) → fine-grained `RELEASES_TOKEN` secret (Contents RW on that repo only) → in Phase 0's `release.yml`, add the in-job `jq` publish patch (`owner=ASDW22A`, `repo=inkleaf2-releases`) and switch back to `--publish always` on tags. Unsigned builds until/unless signing certs exist (upstream workflow already handles their absence).

## Upstream sync

Automated weekly since 2026-12-14: `.github/workflows/upstream-sync.yml` runs every Monday 04:17 UTC (or on demand from the Actions tab), merges `priyanshdas/inkleaf` into the `upstream-sync` branch with the Windows-only exclusions applied, and opens one rolling PR. It never writes `main`. A conflict outside the excluded paths is loud and leaves something to look at: the run fails, and the pull request still opens as a draft carrying everything upstream changed that applied cleanly, with each conflicted path held at this fork's version and listed as a box to tick in the body. `scripts/upstream-sync.sh` exits 2 for that part-merge, 1 for a run that left nothing behind (including a merge git refused to start), and 0 for a whole merge; `tests/upstream-sync.mjs` runs both the script and the workflow's own steps against throwaway repositories.

When upstream bumps its version, a release is cut by hand: run `.github/workflows/release-tag.yml` from the Actions tab and it tags `main` as `v<version>-fork4` and creates the release. Nothing publishes itself - not a push, not a merge, not a build - and the Windows installers are built by hand too. Expected intentional divergences (keep them on conflict): deleted `flatpak.yml`/`pages.yml`, Windows-only `ci.yml`/`release.yml`, fork-only files (`qat.ts`, `object-scan.ts`, `PLAN.md`). Everything else should merge clean.

## Additions after the phases

- **Text marks are real PDF annotations.** Highlight, underline, strike-out and squiggle are written as `/Highlight`, `/Underline`, `/StrikeOut` and `/Squiggly` with one quadrilateral per line and an appearance stream, so other readers list and edit them. InkLeaf's own description of the page still holds them, and a saved file's annotation is matched against that description on opening so a mark is never picked up twice.
- **Paragraph reflow.** When an edited line's new words are wider than the line, the paragraph is broken again at its own width and its lines are laid out where the old ones were; the words below the paragraph are not moved, and a paragraph may grow only into empty space. One column, same size, left-aligned text; anything else keeps the single-line edit.

## PR checklist (every phase)

- [ ] Correct `feat/<phase>` branch; never direct-to-`main`; no tags pushed
- [ ] PC-LIGHT: nothing heavy ran locally; CI green via PR checks (link the run in the PR body)
- [ ] No new dependencies; `core/` and `mobile/` source untouched; SPDX headers; i18n keys added
- [ ] PR body: files changed + why each upstream-file diff is merge-safe, CI run link, deviations from this plan (if any)
- [ ] Merge it yourself once every check is green (`gh pr merge <n> --merge --delete-branch`), then confirm `main` is green. Report the merged commit.

## Workflow changes (hard rule)

A workflow bug costs a Windows build cycle, so a change under `.github/workflows/` is checked before it is pushed, the same way typecheck and the suite are:

- Run `actionlint` over the changed workflow files. It catches syntax, expression and runner mistakes before GitHub does. `shellcheck` behind it catches shell mistakes inside `run:` blocks when it is installed.
- **Any step that runs bash on a Windows runner must declare `shell: bash`.** A `windows-latest` runner runs a `run:` block under PowerShell unless told otherwise, where a bash script does not parse: on 2026-12-15 the release step that attaches the installers died with `Missing '(' after 'if'` after the installers had been built and uploaded, costing a full rebuild. `actionlint` cannot see this, because the workflow is valid either way, so read every changed step and confirm its shell by eye.
- A workflow change that only publishes (a release, an upload) is exercised by running it once from the Actions tab against the commit that needs it, not by trusting the diff.
