Phase 1 of `PLAN.md`: the Quick Access Toolbar. Windows-only repo, so nothing platform specific here.

## What changed

- **`src/renderer/qat.ts`** (new, GPL-3.0-or-later header): `loadQat` / `saveQat` / `renderQat` / `togglePinned` / `isPinned` / `openCustomize`. Items are `{ kind: 'command'|'tool'|'menu', id }`, stored as JSON in `localStorage['inkleaf.qat.v1']`. The defaults are Save, Undo, Redo, Print. The catalog is read from the live DOM (`button[data-command]`, `button[data-tool]`, `button[data-menu]`, outside `#qat` and `#menus`), deduped by kind+id, and the icon plus `title` come from the source button. A pinned button carries the same `data-*` attribute, so the existing delegated click handler in `app.ts` runs it.
- **`src/renderer/index.html`**: one line, `<div id="qat" class="qat"></div>` in `#titlebar`, after `#brand` and before `#tabs`. The strip is therefore in both the classic and the ribbon layout.
- **`src/renderer/app.ts`** (3 small additions):
  - `renderQat($('#qat'))` in `setLayout()` (runs at startup and on layout change) and after pin/unpin.
  - One delegated `contextmenu` listener: *Add to / Remove from Quick Access Toolbar* and *Customize…*.
  - `updateToolButtons()` also marks `#qat [data-tool]` pressed, and a `#qat [data-tool]` click goes to `chooseTool()` before the generic `[data-tool]` path (the QAT copies are not inside `#rail`).
- **`src/renderer/styles.css`**: `/* Quick Access Toolbar (fork) */` section appended at the end of the file. No edits above it.
- **`src/renderer/i18n/strings.json`**: 13 English keys added.
- **`tests/smoke.mjs`**: new `qat` case (`ONLY=qat`). It seeds `inkleaf.qat.v1`, reloads, and asserts the four buttons render in `#titlebar` with their icon and tooltip, right-click on a pinned button offers Remove + Customize, Remove drops it, and Add from `#commandbar` puts it back.

## Feature behaviour

- Right-click any toolbar/ribbon/rail button → *Add to Quick Access Toolbar* (or *Remove…* if it is pinned). Right-click a QAT button → Remove + Customize.
- The `˅` button at the right end of the strip opens *Customize Quick Access Toolbar…*: every catalog command as a checkbox, `↑`/`↓` to reorder the pinned ones, a remove button per row, and **Reset to defaults**.
- When the strip does not fit, the tail collapses into the `»` dropdown.
- Works in classic and ribbon layout, and survives a restart (localStorage).

## Merge-safety of the upstream files

The shared files get small additive diffs only: one HTML line, one new import line plus three guarded blocks in `app.ts`, an appended CSS section, and JSON keys added in sorted order. `ribbon.ts` button definitions are unchanged. `core/` and `mobile/` are untouched. No new dependencies.

## Reuse

Cherry-picked `33c880c` ("feat: add customizable Quick Access Toolbar") from the sister clone `E:\0pencode\inkleaf111`, branch `feat/quick-access-toolbar`. It applied cleanly on top of `main` (`6401f19`) and matches the `PLAN.md` Phase 1 spec. The local branch was stale (it pointed at the sister repo's Android-drop commit), so it was reset to `main` before the cherry-pick. No other commit was taken from there.

## PC-LIGHT

Nothing heavy ran locally: no `npm install`, no typecheck, no test. GitHub Actions did all of it. `node_modules` was never needed.

## CI

Run: https://github.com/ASDW22A/inkleaf2/actions/runs/__RUN_ID__
