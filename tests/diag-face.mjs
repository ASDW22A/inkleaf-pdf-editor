// SPDX-License-Identifier: GPL-3.0-or-later
// Diagnostic, not a check: save one Arabic text box and report what the file
// carries - the fonts inside it and what another reader extracts from it.
// Run on a runner to answer whether the Arabic face reached the app at all.

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'tests', 'diag-out');
fs.mkdirSync(outDir, { recursive: true });
const WORDS = ['فاتورة', 'المجموع'];
const report = { stage: 'start', faces: null, threw: null, warnings: [], size: 0, errors: [], console: [], pdffonts: '', text: '', found: [] };
const writeReport = () => {
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
};
// this runner is here to produce a file, so a hang must still leave evidence
const watchdog = setTimeout(() => {
  report.stage = 'watchdog: the run stopped making progress';
  writeReport();
  process.exit(1);
}, 150_000);
// write from the very first moment: a launch that fails must still leave a file
writeReport();

const blank = await PDFDocument.create();
blank.addPage([595, 842]);
const file = path.join(outDir, 'blank.pdf');
fs.writeFileSync(file, await blank.save());

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-diag-face-'));
let app;
try {
  app = await electron.launch({ args: ['--no-sandbox', root, file], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
} catch (err) {
  report.stage = 'the app would not launch';
  report.threw = String(err?.stack ?? err);
  writeReport();
  console.log(JSON.stringify(report, null, 2));
  process.exit(1);
}
const win = await app.firstWindow().catch((err) => {
  report.stage = 'no window came up';
  report.threw = String(err?.stack ?? err);
  writeReport();
  console.log(JSON.stringify(report, null, 2));
  process.exit(1);
});
const errors = [];
const console_ = [];
win.on('pageerror', (e) => errors.push(e.message));
win.on('console', (m) => console_.push(`${m.type()}: ${m.text()}`));
await win.setViewportSize({ width: 1280, height: 900 });
report.stage = 'app launched';
await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 30000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.waitForFunction(() => !!document.querySelector('.page canvas'), null, { timeout: 30000 });

// what the app can see of the faces it ships
report.stage = 'document open';
const faces = await win.evaluate(() => ({
  arabicAsset: performance.getEntriesByType('resource').filter((r) => /NotoSansArabic/.test(r.name)).map((r) => ({ name: r.name, size: r.transferSize, duration: Math.round(r.duration) })),
  cssFaces: [...document.fonts].filter((f) => /ikscript-arabic/.test(f.family)).map((f) => ({ family: f.family, status: f.status })),
  canRender: (() => {
    const c = document.createElement('canvas').getContext('2d');
    c.font = '40px "ikscript-arabic", sans-serif';
    const a = c.measureText('فاتورة').width;
    c.font = '40px sans-serif';
    const b = c.measureText('فاتورة').width;
    return { withFace: Math.round(a), withoutFace: Math.round(b) };
  })(),
}));

report.faces = faces;
writeReport();
await win.evaluate((words) => {
  const doc = window.__inkleaf.getDoc();
  const page = doc.pages[0];
  words.forEach((text, i) => doc.addAnnot(page.id, {
    id: `d${i}`, type: 'text', x: 60, y: 800 - i * 26, angle: 0, text, size: 16, font: 'sans', bold: false, italic: false, color: '#111111',
  }));
  doc.commit();
}, WORDS);

let outcome = null;
let threw = null;
try {
  outcome = await win.evaluate(async () => {
    // a diagnostic writes what it can, so the file can be inspected
    const out = await window.__inkleaf.exportPdf(window.__inkleaf.getDoc(), undefined, { allowMissingFaces: true });
    return { bytes: Array.from(out.bytes), warnings: out.warnings ?? [] };
  });
} catch (err) {
  threw = String(err?.message ?? err);
}
report.stage = 'exported';
report.threw = threw;
report.warnings = outcome?.warnings ?? [];
report.size = outcome?.bytes.length ?? 0;
report.errors = errors.slice(0, 5);
report.console = console_.slice(-20);

const saved = path.join(outDir, 'arabic-saved.pdf');
if (outcome) fs.writeFileSync(saved, Buffer.from(outcome.bytes));
if (outcome) {
  try { report.pdffonts = execFileSync('pdffonts', [saved], { encoding: 'utf8' }); } catch (err) { report.pdffonts = `pdffonts failed: ${err.message}`; }
  try { report.text = execFileSync('pdftotext', ['-q', saved, '-'], { encoding: 'utf8' }); } catch (err) { report.text = `pdftotext failed: ${err.message}`; }
  report.found = WORDS.filter((w) => (report.text ?? '').includes(w));
}
report.stage = 'done';
writeReport();
clearTimeout(watchdog);
console.log(JSON.stringify(report, null, 2));
// the window is not worth waiting for on a runner: the file is already written
try { await Promise.race([app.close(), new Promise((r) => setTimeout(r, 5000))]); } catch { /* fine */ }
process.exit(0);
