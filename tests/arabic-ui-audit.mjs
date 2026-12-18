// SPDX-License-Identifier: GPL-3.0-or-later
// Arabic in the interface, item by item, as the window actually shows it.
//
// Not a pass/fail suite of its own: it prints what the window holds (which
// digits, which tracking, which direction, what is cut off, what is still
// English) and writes a screenshot for each area, so the same run before and
// after a change can be put side by side.
//
//   node scripts/build.mjs && xvfb-run -a node tests/arabic-ui-audit.mjs [before|after]

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tag = process.argv[2] === 'after' ? 'after' : 'before';
const out = (name) => `/downloads/ar-${tag}-${name}.png`;

/** The sample lines every picture uses: Arabic, Arabic with Latin, and numbers. */
const SAMPLE = ['عقد إيجار شقة سكنية بين الطرفين', 'Invoice رقم 42 للسنة 2026', 'الإجمالي 1,250 جنيهًا مصريًا'];

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-ar-audit-'));
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'ar' }));

const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/chrome-arabic.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: profile },
});
const win = await app.firstWindow();
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.evaluate(() => { if (document.getElementById('app').classList.contains('ribbon')) void window.__inkleaf.run('toggle-ribbon'); });
await win.waitForTimeout(1500);

const report = { tag };

// --- 1. which digits, where ------------------------------------------------------
report.digits = await win.evaluate(() => {
  const arabic = [];
  const latin = [];
  const seen = new Set();
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('script, style, .page')) continue;
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue ?? '').join(' ').trim();
    if (!own) continue;
    const where = el.id ? `#${el.id}` : `.${(el.className || '').toString().split(/\s+/).filter(Boolean).slice(0, 2).join('.')}`;
    if (/[٠-٩۰-۹]/.test(own) && !seen.has(`ar:${where}`)) { seen.add(`ar:${where}`); arabic.push({ where, text: own }); }
    else if (/\d/.test(own) && !seen.has(`lat:${where}`)) { seen.add(`lat:${where}`); latin.push({ where, text: own }); }
  }
  return { arabicDigits: arabic.slice(0, 40), latinDigits: latin.slice(0, 40) };
});

// --- 1b. English left in the window's own labels --------------------------------
report.windowLatin = await win.evaluate(() => {
  const out = [];
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('script, style, .page, .viewport')) continue;
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue ?? '').join(' ').trim();
    if (!own || !/[A-Za-z]{2,}/.test(own)) continue;
    out.push({ where: el.id ? `#${el.id}` : `.${(el.className || '').toString().split(/\s+/).filter(Boolean).slice(0, 2).join('.')}`, text: own.slice(0, 70) });
  }
  return out.slice(0, 60);
});

report.overrun = await win.evaluate(() => {
  // text that runs past the box that clips it, with no ellipsis to say so
  const out = [];
  const clips = (el) => {
    const cs = getComputedStyle(el);
    return cs.overflowX === 'hidden' || cs.overflowX === 'clip';
  };
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('script, style, .page')) continue;
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue ?? '').join(' ').trim();
    if (!own) continue;
    const box = el.getBoundingClientRect();
    if (!box.width) continue;
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      if (!clips(a)) continue;
      const outer = a.getBoundingClientRect();
      const over = box.right > outer.right + 1 || box.left < outer.left - 1;
      if (over && getComputedStyle(el).textOverflow !== 'ellipsis') {
        out.push({ where: '.' + (el.className || '').toString().split(/\s+/).filter(Boolean).slice(0, 2).join('.'), text: own.slice(0, 40), clippedBy: '.' + (a.className || '').toString().split(/\s+/).filter(Boolean).slice(0, 2).join('.') });
      }
      break;
    }
  }
  return out.slice(0, 30);
});

// --- 2. a line's direction from its first strong letter --------------------------
report.direction = await win.evaluate(() => {
  const strong = (s) => {
    for (const ch of s) {
      if (/[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/.test(ch)) return 'rtl';
      if (/[A-Za-z\u00c0-\u024f\u0400-\u04ff]/.test(ch)) return 'ltr';
    }
    return null;
  };
  const out = [];
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('script, style, .page, .text-editor')) continue;
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue ?? '').join(' ').trim();
    if (!own) continue;
    const want = strong(own);
    if (!want) continue;
    const got = getComputedStyle(el).direction;
    if (want !== got) out.push({ where: el.id ? `#${el.id}` : `.${(el.className || '').toString().split(/\s+/).filter(Boolean).slice(0, 2).join('.')}`, text: own.slice(0, 60), firstStrong: want, direction: got });
  }
  return out.slice(0, 40);
});

// --- 3. tracking on Arabic ------------------------------------------------------
report.tracking = await win.evaluate(() => {
  const out = [];
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('script, style, .page')) continue;
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue ?? '').join(' ').trim();
    if (!own || !/[\u0600-\u06ff]/.test(own)) continue;
    const ls = getComputedStyle(el).letterSpacing;
    if (ls && ls !== 'normal' && !/^0(px|em)?$/.test(ls)) out.push({ where: el.id ? `#${el.id}` : `.${(el.className || '').toString().split(/\s+/).filter(Boolean).slice(0, 2).join('.')}`, text: own.slice(0, 50), letterSpacing: ls });
  }
  return out;
});

// --- 4. what is cut off without an ellipsis -------------------------------------
report.truncation = await win.evaluate(() => {
  const out = [];
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('script, style, .page')) continue;
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue ?? '').join(' ').trim();
    if (!own) continue;
    const cs = getComputedStyle(el);
    const clipped = el.scrollWidth > el.clientWidth + 1 && cs.overflowX !== 'visible';
    if (clipped && cs.textOverflow !== 'ellipsis') out.push({ where: el.id ? `#${el.id}` : `.${(el.className || '').toString().split(/\s+/).filter(Boolean).slice(0, 2).join('.')}`, text: own.slice(0, 50), overflow: cs.overflowX, textOverflow: cs.textOverflow });
  }
  return out.slice(0, 40);
});

// --- 5. the window, and the bar that holds page and zoom ------------------------
await win.screenshot({ path: out('window') });
report.bar = await win.evaluate(() => ({
  pager: document.querySelector('.pager')?.innerText.replace(/\n/g, ' '),
  pageCount: document.getElementById('page-count')?.textContent,
  sidebarCount: document.getElementById('sidebar-count')?.textContent,
  zoom: document.getElementById('zoom-label')?.textContent,
  firstThumb: document.querySelector('.thumb-label')?.textContent,
}));

// --- 6. the editing box --------------------------------------------------------
const spot = await win.evaluate(() => {
  const { viewer, getDoc } = window.__inkleaf;
  const view = viewer.views.get(getDoc().pages[0].id);
  const [lx, ly] = viewer.toLocal(view, 120, 420);
  const r = view.el.getBoundingClientRect();
  return { x: r.left + lx, y: r.top + ly };
});
await win.click('[data-tool="text"]');
await win.mouse.click(spot.x, spot.y);
await win.waitForSelector('.text-editor', { timeout: 8000 });
await win.fill('.text-editor', SAMPLE.join('\n'));
await win.waitForTimeout(500);
report.editor = await win.evaluate(() => {
  const a = document.querySelector('.text-editor');
  if (!a) return null;
  const cs = getComputedStyle(a);
  return { lineHeight: cs.lineHeight, fontSize: cs.fontSize, letterSpacing: cs.letterSpacing, direction: cs.direction, unicodeBidi: cs.unicodeBidi, dir: a.dir, boxHeight: a.getBoundingClientRect().height, scrollHeight: a.scrollHeight };
});
await win.screenshot({ path: out('edit-box') });
await win.keyboard.press('Escape');
await win.waitForTimeout(800);

// --- 7. each dialog, in Arabic -------------------------------------------------
const DIALOGS = ['about', 'shortcuts', 'watermark', 'header-footer', 'protect', 'compress', 'share', 'all-tools', 'decor', 'insert-pdf', 'ai-settings', 'background', 'receive-code', 'report-problem'];
report.dialogs = {};
for (const name of DIALOGS) {
  // a dialog that reaches for the network never opens here: give it a moment, then move on
  await Promise.race([win.evaluate((n) => window.__inkleaf.run(n), name), new Promise((r) => setTimeout(r, 4000))]);
  const opened = await win.waitForSelector('.modal', { timeout: 4000 }).catch(() => null);
  await win.waitForTimeout(500);
  if (!opened) { report.dialogs[name] = 'did not open'; console.log(`  · ${name}: did not open`); continue; }
  const found = await win.evaluate(() => {
    const m = document.querySelector('.modal');
    if (!m) return null;
    const latin = [];
    const walk = (el) => {
      for (const n of el.childNodes) {
        if (n.nodeType === 3) { const s = n.textContent.trim(); if (/[A-Za-z]{2,}/.test(s)) latin.push(s.slice(0, 90)); }
        else if (n.nodeType === 1 && !/script|style/.test(n.tagName.toLowerCase())) walk(n);
      }
    };
    walk(m);
    const clipped = [];
    for (const el of m.querySelectorAll('*')) {
      const cs = getComputedStyle(el);
      if (el.scrollWidth > el.clientWidth + 1 && cs.overflowX !== 'visible' && cs.textOverflow !== 'ellipsis' && (el.textContent ?? '').trim()) {
        clipped.push({ where: '.' + (el.className || '').toString().split(/\s+/).filter(Boolean).slice(0, 2).join('.'), text: (el.textContent ?? '').trim().slice(0, 40) });
      }
    }
    return { title: (m.querySelector('h2, .modal-title')?.textContent ?? '').trim(), latin, clipped: clipped.slice(0, 8) };
  });
  await win.screenshot({ path: out(`dialog-${name}`) });
  report.dialogs[name] = found;
  console.log(`  · ${name}: ${found && found.latin.length ? found.latin.length + ' Latin run(s)' : 'no Latin'}`);
  await win.keyboard.press('Escape');
  await win.waitForTimeout(400);
}

// --- 8. a long Arabic name in a narrow window: what gets cut --------------------
await win.evaluate(async () => {
  const { openFile } = window.__inkleaf;
  const res = await fetch('/tests/fixtures/chrome-arabic.pdf').catch(() => null);
  return res ? 'net' : 'local';
});
const longName = 'عقد-إيجار-شقة-سكنية-في-المنصورة-للعام-2026-نسخة-نهائية-للمراجعة.pdf';
const b64 = fs.readFileSync(path.join(root, 'tests/fixtures/chrome-arabic.pdf')).toString('base64');
await win.evaluate(async ([data, name]) => {
  const bin = atob(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  await window.__inkleaf.openFile({ path: null, name, data: bytes });
}, [b64, longName]);
await win.waitForTimeout(1200);
await win.setViewportSize({ width: 860, height: 800 });
await win.waitForTimeout(1200);
report.narrow = await win.evaluate(() => {
  const out = [];
  for (const el of document.querySelectorAll('body *')) {
    if (el.closest('script, style, .page')) continue;
    const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.nodeValue ?? '').join(' ').trim();
    if (!own) continue;
    const cs = getComputedStyle(el);
    if (el.scrollWidth > el.clientWidth + 1 && cs.overflowX !== 'visible') {
      out.push({ where: el.id ? `#${el.id}` : `.${(el.className || '').toString().split(/\s+/).filter(Boolean).slice(0, 2).join('.')}`, text: own.slice(0, 40), textOverflow: cs.textOverflow, clientWidth: el.clientWidth, scrollWidth: el.scrollWidth });
    }
  }
  return out.slice(0, 30);
});
report.narrowNames = await win.evaluate(() => ({
  tab: document.querySelector('.tab-name')?.textContent,
  docName: document.querySelector('.doc-name')?.textContent,
  tabDir: document.querySelector('.tab-name') ? getComputedStyle(document.querySelector('.tab-name')).direction : null,
  docDir: document.querySelector('.doc-name') ? getComputedStyle(document.querySelector('.doc-name')).direction : null,
}));
await win.screenshot({ path: out('narrow') });

fs.writeFileSync(`/tmp/ar-audit-${tag}.json`, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
console.log(`\nscreenshots: /downloads/ar-${tag}-*.png`);
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
process.exit(0);
