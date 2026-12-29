// SPDX-License-Identifier: GPL-3.0-or-later
// Ctrl+Z inside a text box, on an Arabic keyboard layout.
//
// The box read the key as e.key, which on an Arabic layout is ط, so Ctrl+Z did
// nothing in the box - and then the box stopped the event, so the app's own
// undo (which reads the key's place on the keyboard, e.code) never saw it
// either. Undo inside the box did not work at all there.
//
// The layout here is meant to be really Arabic: the X server's layout is
// switched with setxkbmap and the key is pressed with xdotool, so the app gets
// the letter an Arabic keyboard produces. When the display refuses the switch
// (Xvfb in a bare container ignores setxkbmap: it exits 0 and the map stays
// "us"), the same key press is sent as the event an Arabic layout makes -
// key ئ, code KeyZ, virtual key 90 - and the test says so rather than quietly
// pretending the layout was set.
//
//   xvfb-run -a node tests/text-edit-undo-arabic.mjs

import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-undo-ar-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

// --- the keyboard really is Arabic ---------------------------------------------

/** True when this display took the Arabic layout for real. */
const arabicLayout = (() => {
  try {
    execFileSync('setxkbmap', ['-layout', 'ar'], { stdio: 'pipe' });
    return /layout:\s*ar\b/.test(execFileSync('setxkbmap', ['-query']).toString());
  } catch {
    return false;
  }
})();
console.log(arabicLayout
  ? '  · the X layout is Arabic (setxkbmap), keys pressed with xdotool'
  : '  · this display refused the Arabic layout (Xvfb keeps "us"), so the key is sent as the event an Arabic layout makes: key ئ, code KeyZ, virtual key 90');

// --- the page ------------------------------------------------------------------

const FIXTURE = `
import sys, os, pikepdf
from pikepdf import Pdf, Dictionary, Name
pdf = Pdf.new()
page = pdf.add_blank_page(page_size=(595, 842))
font = pdf.make_indirect(Dictionary(Type=Name.Font, Subtype=Name.Type1, BaseFont=Name.Helvetica, Encoding=Name.WinAnsiEncoding))
page.obj['/Resources'] = pdf.make_indirect(Dictionary(Font=Dictionary(F1=font)))
page.Contents = pdf.make_stream(b"BT /F1 20 Tf 1 0 0 1 60 700 Tm (Undo works here) Tj ET\\n")
pdf.save(os.path.join(sys.argv[1], 'line.pdf'))
`;
fs.writeFileSync(path.join(out, 'fixture.py'), FIXTURE);
execFileSync('python3', [path.join(out, 'fixture.py'), out]);
const source = path.join(out, 'line.pdf');

async function launch(file) {
  const profile = fs.mkdtempSync(path.join(out, 'profile-'));
  const app = await electron.launch({
    args: ['--no-sandbox', root, file],
    cwd: root,
    env: { ...process.env, INKLEAF_USER_DATA: profile },
  });
  const win = await app.firstWindow();
  const errors = [];
  win.on('pageerror', (e) => errors.push(e.message));
  win.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await win.setViewportSize({ width: 1280, height: 860 });
  await win.waitForFunction(() => !!window.__inkleaf?.autosave);
  await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
  await win.evaluate(() => { if (document.getElementById('app').classList.contains('ribbon')) void window.__inkleaf.run('toggle-ribbon'); });
  await win.waitForFunction(() => {
    const doc = window.__inkleaf?.getDoc();
    const viewer = window.__inkleaf?.viewer;
    const first = doc && viewer.views.get(doc.pages[0].id);
    return !!first?.renderedKey && first.renderedKey.startsWith(viewer.scale.toFixed(4));
  }, null, { timeout: 30000 });
  await win.waitForTimeout(600);
  return { app, win, errors };
}

const pos = (win, x, y) => win.evaluate(([x, y]) => {
  const { viewer, getDoc } = window.__inkleaf;
  const view = viewer.views.get(getDoc().pages[0].id);
  const [lx, ly] = viewer.toLocal(view, x, y);
  const r = view.el.getBoundingClientRect();
  return { x: r.left + lx, y: r.top + ly };
}, [x, y]);

const boxText = (win) => win.evaluate(() => document.querySelector('.text-editor')?.value ?? null);

/**
 * Ctrl+Z as the keyboard sends it. With a real Arabic layout the X server makes
 * the event; without one, the event an Arabic layout makes is sent as it is.
 */
async function ctrlZ(win) {
  if (arabicLayout) {
    execFileSync('xdotool', ['key', '--clearmodifiers', 'ctrl+z']);
    return;
  }
  const cdp = await win.context().newCDPSession(win);
  const key = { key: 'ئ', code: 'KeyZ', windowsVirtualKeyCode: 90, nativeVirtualKeyCode: 90, modifiers: 2 };
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
}

console.log('\nCtrl+Z in a text box on an Arabic layout');
const { app, win, errors } = await launch(source);
const at = await pos(win, 100, 708);
await win.mouse.dblclick(at.x, at.y);
await win.waitForSelector('.text-editor', { timeout: 8000 });
await win.waitForTimeout(400);

// the box is told what the Z key means here, the way the layout does
await win.keyboard.press('End');
const before = await boxText(win);
await win.evaluate(() => {
  window.__lastKey = null;
  document.querySelector('.text-editor').addEventListener('keydown', (e) => {
    window.__lastKey = { key: e.key, code: e.code, ctrl: e.ctrlKey };
  }, { once: true });
});
if (arabicLayout) {
  execFileSync('xdotool', ['type', '--delay', '60', 'z']);
  await win.waitForTimeout(300);
} else {
  const cdp = await win.context().newCDPSession(win);
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ئ', code: 'KeyZ', windowsVirtualKeyCode: 90, nativeVirtualKeyCode: 90 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'char', text: 'ئ', key: 'ئ', code: 'KeyZ', windowsVirtualKeyCode: 90, nativeVirtualKeyCode: 90 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ئ', code: 'KeyZ', windowsVirtualKeyCode: 90, nativeVirtualKeyCode: 90 });
  await win.waitForTimeout(300);
}
const typed = await boxText(win);
const letter = await win.evaluate(() => window.__lastKey);
check('the box is given the Arabic letter for Z, with the key code KeyZ', letter?.key === 'ئ' && letter?.code === 'KeyZ', JSON.stringify(letter));
check('and it is typed into the box', /[\u0600-\u06ff]/.test(typed ?? ''), JSON.stringify(typed));

// take that letter out again, then make one edit and undo it with the real key
await ctrlZ(win);
await win.waitForTimeout(300);
// An edit the box itself owns: the value is set and the input event the app
// listens for is what tells it. The browser keeps its own undo history for
// keys typed straight into a textarea, and that history can undo those without
// the box's help - which is why this test does not type the edit in.
await win.evaluate(() => {
  const area = document.querySelector('.text-editor');
  area.value += 'XYZ';
  area.dispatchEvent(new Event('input', { bubbles: true }));
});
await win.waitForTimeout(400);
const edited = await boxText(win);
check('the edit went in', (edited ?? '').includes('XYZ'), JSON.stringify(edited));
await ctrlZ(win);
await win.waitForTimeout(500);
const undone = await boxText(win);
check('Ctrl+Z takes the edit back out on an Arabic layout', undone !== edited && !(undone ?? '').includes('XYZ'), `${JSON.stringify(edited)} -> ${JSON.stringify(undone)}`);
check('and the box is still open, still editing', undone !== null);
await win.keyboard.press('Escape');
await win.waitForTimeout(300);
check('no errors', errors.length === 0, errors.join('\n      '));
void before;
await win.evaluate(() => { for (const doc of window.__inkleaf.allDocs()) doc.markSaved(doc.name, doc.path); });
await app.close();

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
process.exit(failures ? 1 : 0);
