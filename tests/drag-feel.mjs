// SPDX-License-Identifier: GPL-3.0-or-later
// How a drag feels, measured rather than claimed: the pointer says what each
// handle does, a handle is 8px with a 2px border and a 12px target, a drag
// lands on whole pixels unless Shift frees it, the document is touched and the
// page repainted at most once every 16ms while a drag runs, Escape puts the
// object back exactly where it was, and a turned picture's sides can be
// dragged like any other picture's.
//
//   node scripts/build.mjs && xvfb-run -a node tests/drag-feel.mjs
//
// Screenshots land in /downloads (INKLEAF_SHOTS overrides the folder).

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// the pictures are for whoever is looking at the run; a machine with no
// /downloads (a CI runner) keeps them in a temporary folder instead of dying
const shots = (() => {
  const wanted = process.env.INKLEAF_SHOTS ?? '/downloads';
  try {
    fs.mkdirSync(wanted, { recursive: true });
    return wanted;
  } catch {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-drag-shots-'));
  }
})();
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-drag-feel-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${extra ? `${ok ? ' — ' : '\n      '}${extra}` : ''}`);
  if (!ok) failures++;
};
const note = (label, value) => console.log(`  · ${label}: ${value}`);

/** A blank page with nothing drawn on it: the only picture in the file will be ours. */
async function blankPage(file) {
  const pdf = await PDFDocument.create();
  pdf.addPage([420, 595]);
  fs.writeFileSync(file, await pdf.save());
  return file;
}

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
  }, null, { timeout: 20000 });
  await win.waitForTimeout(600);
  return { app, win, errors };
}

/**
 * Where a picture's own eight handles sit: the picture's rectangle, turned to
 * its angle, rather than the box the mark carries (which, once it is turned, is
 * only what the picture covers).
 */
function frameOf(p) {
  const rad = (p.angle * Math.PI) / 180, cos = Math.cos(rad), sin = Math.sin(rad);
  const cx = p.x + p.w / 2, cy = p.y + p.h / 2;
  const at = (sx, sy) => [cx + ((sx * p.lw) / 2) * cos - ((sy * p.lh) / 2) * sin, cy + ((sx * p.lw) / 2) * sin + ((sy * p.lh) / 2) * cos];
  return {
    corners: [at(-1, -1), at(1, -1), at(-1, 1), at(1, 1)],
    sides: [at(0, -1), at(1, 0), at(0, 1), at(-1, 0)],
  };
}

/** Client coordinates of a point in PDF user space on the first page. */
const pos = (win, x, y) => win.evaluate(([x, y]) => {
  const { viewer, getDoc } = window.__inkleaf;
  const view = viewer.views.get(getDoc().pages[0].id);
  const [lx, ly] = viewer.toLocal(view, x, y);
  const r = view.el.getBoundingClientRect();
  return { x: r.left + lx, y: r.top + ly };
}, [x, y]);

/** Where a point in PDF user space lands in the page's own CSS pixels. */
const localOf = (win, x, y) => win.evaluate(([x, y]) => {
  const { viewer, getDoc } = window.__inkleaf;
  const view = viewer.views.get(getDoc().pages[0].id);
  return viewer.toLocal(view, x, y);
}, [x, y]);

/**
 * Where the one picture on the page sits, as the app holds it, and how big the
 * picture itself is inside that box (a turned picture's box is what it covers).
 */
const picture = (win) => win.evaluate(() => {
  const d = window.__inkleaf.getDoc();
  const a = d.annots(d.pages[0].id).find((x) => x.type === 'image');
  if (!a) return null;
  const ang = a.angle ?? 0;
  const quarters = Math.round(ang / 90);
  let lw, lh;
  if (Math.abs(ang / 90 - quarters) < 1e-6) {
    const sideways = Math.abs(quarters) % 2 === 1;
    lw = sideways ? a.h : a.w;
    lh = sideways ? a.w : a.h;
  } else {
    const rad = (ang * Math.PI) / 180, c = Math.abs(Math.cos(rad)), s = Math.abs(Math.sin(rad));
    const r = a.ratio && a.ratio > 0 ? a.ratio : a.w / a.h;
    lh = Math.min(a.w / (r * c + s), a.h / (r * s + c));
    lw = r * lh;
  }
  return { id: a.id, x: a.x, y: a.y, w: a.w, h: a.h, angle: ang, native: !!a.native, lw, lh };
});

const hoverState = (win) => win.evaluate(() => document.querySelector('.viewport').dataset.hover ?? '');
/** The pointer the page would actually show: the hover state is only half of it. */
const cursorNow = (win) => win.evaluate(() => getComputedStyle(document.querySelector('.viewport')).cursor);
const zoom = (win) => win.evaluate(() => window.__inkleaf.viewer.scale);
const dirty = (win) => win.evaluate(() => window.__inkleaf.getDoc().dirty);
const canUndo = (win) => win.evaluate(() => window.__inkleaf.getDoc().canUndo);

const rectText = (r) => `x ${r.x.toFixed(2)} y ${r.y.toFixed(2)} w ${r.w.toFixed(2)} h ${r.h.toFixed(2)}`;
const near = (a, b, tol = 1) => Math.abs(a - b) <= tol;

/** Pastes a picture onto the page, the way a person does it. */
async function pastePicture(app, win) {
  await app.evaluate(async ({ clipboard, nativeImage }) => {
    const bitmap = Buffer.alloc(192 * 96 * 4);
    for (let i = 0; i < bitmap.length; i += 4) { bitmap[i] = 30; bitmap[i + 1] = 120; bitmap[i + 2] = 220; bitmap[i + 3] = 255; }
    const png = nativeImage.createFromBitmap(bitmap, { width: 192, height: 96 }).toPNG();
    await clipboard.write([new (process.mainModule.require('electron').ClipboardItem)({ 'image/png': new Blob([png], { type: 'image/png' }) })]);
  });
  await win.locator('.page').first().click({ position: { x: 40, y: 40 } });
  await win.keyboard.press('Control+v');
  await win.waitForFunction(() => {
    const d = window.__inkleaf.getDoc();
    return d.annots(d.pages[0].id).some((a) => a.type === 'image');
  }, null, { timeout: 8000 });
  await win.waitForTimeout(400);
}

/**
 * What the handle at a point on the page is drawn as, read off the marks
 * layer's own pixels: the height of the block, how thick its border is, and
 * how wide the white it leaves inside. `centre` says the pixel under the
 * pointer is part of the handle at all.
 */
const handleInk = (win, ux, uy) => win.evaluate(([ux, uy]) => {
  const { viewer, getDoc } = window.__inkleaf;
  const view = viewer.views.get(getDoc().pages[0].id);
  const t = view.deviceTransform;
  const cx = Math.round(t[0] * ux + t[2] * uy + t[4]);
  const cy = Math.round(t[1] * ux + t[3] * uy + t[5]);
  const R = 18;
  const data = view.marks.getContext('2d').getImageData(cx - R, cy - R, R * 2 + 1, R * 2 + 1).data;
  const w = R * 2 + 1;
  const at = (x, y) => { const i = ((y + R) * w + (x + R)) * 4; return [data[i], data[i + 1], data[i + 2], data[i + 3]]; };
  const kind = (p) => (p[3] < 40 ? 'clear' : p[0] > 235 && p[1] > 235 && p[2] > 235 ? 'fill' : 'ink');
  const run = (dx, dy) => { let n = 0; while (n < R && kind(at(dx * (n + 1), dy * (n + 1))) !== 'clear') n++; return n; };
  const up = run(0, -1), down = run(0, 1);
  // the border is counted from the outside in, so an antialiased edge pixel
  // cannot hide it, and the white left inside is counted from the border in
  let border = 0;
  for (let k = down; k >= 1; k--) { if (kind(at(0, k)) === 'ink') border++; else break; }
  let white = 0;
  for (let k = down; k >= -up; k--) if (kind(at(0, k)) === 'fill') white++;
  // how many pixels are the border's own colour, not a blend of it and the
  // page: a border thinner than a pixel never paints one, a 2px border does
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--mark').trim() || '#1668d6';
  const m = /^#(..)(..)(..)$/.exec(accent);
  const rgb = m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [22, 104, 214];
  let pure = 0;
  const seen = [];
  for (let k = down; k >= -up; k--) {
    const p = at(0, k);
    if (seen.length < 12) seen.push(`${p[0]},${p[1]},${p[2]}`);
    if (Math.hypot(p[0] - rgb[0], p[1] - rgb[1], p[2] - rgb[2]) < 30) pure++;
  }
  return { height: up + down + 1, border, white, pure, seen, centre: kind(at(0, 0)), dpr: view.pixelRatio };
}, [ux, uy]);

/**
 * How far from a handle's centre the pointer still counts as being on it,
 * walked out one pixel at a time until the hover state stops saying so.
 */
async function hitSpan(win, ux, uy, want) {
  const p = await pos(win, ux, uy);
  const walk = async (dx, dy) => {
    let last = 0;
    for (let k = 1; k <= 18; k++) {
      await win.mouse.move(p.x + dx * k, p.y + dy * k);
      if ((await hoverState(win)) !== want) break;
      last = k;
    }
    return last;
  };
  const right = await walk(1, 0), left = await walk(-1, 0);
  const down = await walk(0, 1), up = await walk(0, -1);
  await win.mouse.move(p.x, p.y);
  return { x: left + right + 1, y: up + down + 1 };
}

/** Counts what a drag costs: pointer events, document updates, repaints and frames. */
const startProbe = (win) => win.evaluate(() => {
  const v = window.__inkleaf.viewer;
  const doc = window.__inkleaf.getDoc();
  const p = (window.__probe = { moves: 0, live: 0, marks: 0, updates: 0, frames: [], raf: 0 });
  const dl = v.drawLive.bind(v), dm = v.drawMarks.bind(v), ua = doc.updateAnnot.bind(doc);
  v.drawLive = (...a) => { p.live++; return dl(...a); };
  v.drawMarks = (...a) => { p.marks++; return dm(...a); };
  doc.updateAnnot = (...a) => { p.updates++; return ua(...a); };
  window.addEventListener('pointermove', () => { p.moves++; }, true);
  const tick = (t) => { p.frames.push(t); p.raf = requestAnimationFrame(tick); };
  p.raf = requestAnimationFrame(tick);
});

const readProbe = (win) => win.evaluate(() => {
  const p = window.__probe;
  cancelAnimationFrame(p.raf);
  const f = p.frames;
  const gaps = f.slice(1).map((t, i) => t - f[i]);
  const sorted = gaps.slice().sort((a, b) => a - b);
  return {
    moves: p.moves, live: p.live, marks: p.marks, updates: p.updates, frames: f.length,
    ms: f.length > 1 ? Math.round(f[f.length - 1] - f[0]) : 0,
    maxGap: gaps.length ? Math.round(Math.max(...gaps)) : 0,
    median: sorted.length ? Math.round(sorted[Math.floor(sorted.length / 2)]) : 0,
    // the 95th percentile of the frame gaps: what the drag costs on almost
    // every frame, without one stall deciding the answer
    p95: sorted.length ? Math.round(sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]) : 0,
  };
});

/**
 * A drag whose pointer reports faster than the screen: `perFrame` moves every
 * frame, through the app's own pointer handler, from a press made with the
 * real mouse. This is the case a frame budget is for: a pointer that sends
 * eight events between two pictures of the page.
 */
async function burstDrag(win, from, { moves = 240, perFrame = 8 } = {}) {
  await win.mouse.move(from.x, from.y);
  await win.mouse.down();
  await startProbe(win);
  await win.evaluate(([x, y, moves, perFrame]) => new Promise((done) => {
    const c = window.__inkleaf.viewer.container;
    let i = 0;
    const tick = () => {
      for (let k = 0; k < perFrame && i < moves; k++, i++) {
        c.dispatchEvent(new PointerEvent('pointermove', {
          clientX: x + i, clientY: y + Math.sin(i / 6) * 16, bubbles: true, pointerId: 1, pointerType: 'mouse', buttons: 1,
        }));
      }
      if (i < moves) requestAnimationFrame(tick);
      else done(i);
    };
    requestAnimationFrame(tick);
  }), [from.x, from.y, moves, perFrame]);
  const cost = await readProbe(win);
  await win.mouse.up();
  await win.waitForTimeout(300);
  return { ...cost, budget: Math.ceil(cost.ms / 16) + 2 };
}

/**
 * The pause between the press and the picture actually moving. The pointer's
 * first move is dispatched in the page so the time the app spends handling it
 * is part of the number, and then the frames until the picture is drawn
 * somewhere else are counted. This is the number a person feels as lag.
 */
async function pressToMove(win, point) {
  await win.click('#rail [data-tool="select"]');
  await win.mouse.move(point.x, point.y);
  // what the press itself costs: the handler runs between these two listeners
  await win.evaluate(`(() => {
    window.__pressMs = null;
    let t0 = 0;
    window.addEventListener('pointerdown', () => { t0 = performance.now(); }, true);
    window.addEventListener('pointerdown', () => { window.__pressMs = Math.round(performance.now() - t0); }, false);
  })()`);
  await win.mouse.down();
  const pressMs = await win.evaluate(() => window.__pressMs);
  // What moves while the button is down is the outline, not the picture: the
  // frame the first one is in is the pause a person feels. Nothing in the
  // document changes until the release.
  await win.evaluate(`(() => {
    window.__firstMove = null;
    window.__firstUpdate = null;
    const watch = () => {
      if (window.__firstMove !== null) return;
      if (!document.querySelector('.mark-move-ghost')) { requestAnimationFrame(watch); return; }
      window.__firstUpdate = Math.round(performance.now() - window.__t0);
      requestAnimationFrame(() => {
        if (window.__firstMove === null) window.__firstMove = Math.round(performance.now() - window.__t0);
      });
    };
    requestAnimationFrame(watch);
  })()`);
  await win.evaluate(() => { window.__t0 = performance.now(); });
  // the real pointer moves eight pixels: everything from here to the frame that
  // shows the picture somewhere else is the pause a person feels
  await win.mouse.move(point.x + 8, point.y);
  const got = await win.waitForFunction(() => window.__firstMove !== null, null, { timeout: 3000 })
    .then(() => win.evaluate(() => ({ first: window.__firstMove, update: window.__firstUpdate })))
    .catch(() => ({ first: -1, update: -1 }));
  await win.mouse.up();
  await win.waitForTimeout(200);
  return { ...got, press: pressMs };
}

/** The cost of one burst drag of the one picture on the page in front. */
async function dragCost(win, boxed) {
  await win.click('#rail [data-tool="select"]');
  const centre = await pos(win, boxed.x + boxed.w / 2, boxed.y + boxed.h / 2);
  await win.mouse.click(centre.x, centre.y);
  await win.waitForTimeout(200);
  return burstDrag(win, centre);
}

function reportCost(label, cost) {
  note(`${label}: ${cost.moves} pointer moves over ${cost.ms}ms, ${cost.frames} frames`,
    `${cost.updates} document updates, ${cost.live} live repaints, ${cost.marks} full repaints, ` +
    `frame gap ${cost.median}ms median / ${cost.p95}ms p95 / ${cost.maxGap}ms worst`);
}

/**
 * A drag from one client point to another, in `steps` moves paced `pause` ms
 * apart. `shift` holds Shift from the first movement on: Shift at the press
 * itself means "add to the selection", so a drag that is to be freed starts
 * like any other and the key goes down once it is under way.
 */
async function drag(win, from, to, { steps = 40, pause = 0, shift = false } = {}) {
  await win.mouse.move(from.x, from.y);
  await win.mouse.down();
  for (let i = 1; i <= steps; i++) {
    if (shift && i === 2) await win.keyboard.down('Shift');
    await win.mouse.move(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps);
    if (pause) await win.waitForTimeout(pause);
  }
  await win.mouse.up();
  if (shift) await win.keyboard.up('Shift');
}

const base = await blankPage(path.join(out, 'blank.pdf'));
const before = fs.readFileSync(base);
{
  const { app, win, errors } = await launch(base);

  console.log('Selecting a picture he placed');
  await pastePicture(app, win);
  await win.click('#rail [data-tool="select"]');
  let a = await picture(win);
  const centre = await pos(win, a.x + a.w / 2, a.y + a.h / 2);
  await win.mouse.click(centre.x, centre.y);
  await win.waitForTimeout(250);
  check('Select picks the picture up', await win.evaluate((id) => window.__inkleaf.editor.selectedId() === id, a.id));

  const tl = await pos(win, a.x, a.y + a.h);
  const br = await pos(win, a.x + a.w, a.y);
  await win.screenshot({ path: path.join(shots, 'drag-feel-handles.png'), clip: {
    x: Math.max(0, Math.min(tl.x, br.x) - 40), y: Math.max(0, Math.min(tl.y, br.y) - 40),
    width: Math.abs(br.x - tl.x) + 80, height: Math.abs(br.y - tl.y) + 80,
  } });

  // --- what a handle is drawn as, and how big its target is
  // the middle of the right side is the one handle with nothing drawn behind
  // it: the top one sits on the picture itself, and its pixels would run on
  const midRight = await handleInk(win, a.x + a.w, a.y + a.h / 2);
  note('side handle pixels (height / border / white inside / border colour)', `${midRight.height} / ${midRight.border} / ${midRight.white} / ${midRight.pure} at dpr ${midRight.dpr}`);
  note('the colours down through it', midRight.seen.join(' '));
  // the block is 8px and the border 2px; a block that lands between two device
  // pixels is drawn with one blended pixel at each edge, which the scan counts
  check('a handle is 8px across', midRight.height >= 8 && midRight.height <= 9, `${midRight.height}px`);
  check('its border is drawn in the accent colour', midRight.pure >= 2, `${midRight.pure} pixels of the border colour`);
  check('and the white inside is what is left of the 8px block', midRight.white >= 3 && midRight.white <= 4, `${midRight.white}px of white`);
  const span = await hitSpan(win, a.x + a.w, a.y + a.h / 2, 'handle-ew');
  const spanCorner = await hitSpan(win, a.x + a.w, a.y, 'handle-nwse');
  note('hit area across the side handle', `${span.x}x${span.y}px`);
  note('hit area across the bottom-right corner', `${spanCorner.x}x${spanCorner.y}px`);
  check('a handle can be grabbed from 16px across', span.x >= 16 && span.y >= 16, `${span.x}x${span.y}`);

  // --- each handle says which way it stretches the picture
  const corners = [
    ['top-left', a.x, a.y + a.h, 'handle-nwse', 'nwse-resize'],
    ['top-right', a.x + a.w, a.y + a.h, 'handle-nesw', 'nesw-resize'],
    ['bottom-left', a.x, a.y, 'handle-nesw', 'nesw-resize'],
    ['bottom-right', a.x + a.w, a.y, 'handle-nwse', 'nwse-resize'],
  ];
  const sides = [
    ['bottom side', a.x + a.w / 2, a.y, 'handle-ns', 'ns-resize'],
    ['right side', a.x + a.w, a.y + a.h / 2, 'handle-ew', 'ew-resize'],
    ['top side', a.x + a.w / 2, a.y + a.h, 'handle-ns', 'ns-resize'],
    ['left side', a.x, a.y + a.h / 2, 'handle-ew', 'ew-resize'],
  ];
  for (const [name, ux, uy, want, cursor] of [...corners, ...sides]) {
    const p = await pos(win, ux, uy);
    await win.mouse.move(p.x, p.y);
    await win.waitForTimeout(60);
    const got = await hoverState(win);
    const shown = await cursorNow(win);
    check(`the ${name} handle says ${want}`, got === want, `said ${got || 'nothing'}`);
    check(`and the pointer there is ${cursor}`, shown === cursor, `was ${shown}`);
  }

  // --- a box he drew: its corners say their own diagonal too
  await win.click('#rail [data-tool="rect"]');
  await drag(win, await pos(win, 60, 480), await pos(win, 200, 400), { steps: 8 });
  await win.waitForTimeout(300);
  await win.click('#rail [data-tool="select"]');
  const boxed = await win.evaluate(() => {
    const d = window.__inkleaf.getDoc();
    const x = d.annots(d.pages[0].id).find((v) => v.type === 'rect');
    return x ? { id: x.id, x: x.x, y: x.y, w: x.w, h: x.h } : null;
  });
  check('a box is drawn on the page', !!boxed);
  if (boxed) {
    const c = await pos(win, boxed.x + boxed.w / 2, boxed.y + boxed.h / 2);
    await win.mouse.click(c.x, c.y);
    await win.waitForTimeout(200);
    const wanted = [
      ['top-left', boxed.x, boxed.y + boxed.h, 'nwse-resize'],
      ['top-right', boxed.x + boxed.w, boxed.y + boxed.h, 'nesw-resize'],
      ['bottom-left', boxed.x, boxed.y, 'nesw-resize'],
      ['bottom-right', boxed.x + boxed.w, boxed.y, 'nwse-resize'],
    ];
    const said = [];
    for (const [name, ux, uy, cursor] of wanted) {
      const p = await pos(win, ux, uy);
      await win.mouse.move(p.x, p.y);
      await win.waitForTimeout(60);
      said.push(`${name} ${await hoverState(win)} ${await cursorNow(win)}`);
      check(`a drawn box's ${name} corner says ${cursor}`, (await cursorNow(win)) === cursor, `was ${await cursorNow(win)}`);
    }
    note('a drawn box, corner by corner', said.join(' | '));
    await win.screenshot({ path: path.join(shots, 'drag-feel-box-corners.png') });
  }

  // --- whole pixels, and Shift to go where the pointer goes
  await win.mouse.click(centre.x, centre.y);
  await win.waitForTimeout(200);
  a = await picture(win);
  const at = await pos(win, a.x + a.w / 2, a.y + a.h / 2);
  await drag(win, at, { x: at.x + 40.4, y: at.y - 30.6 }, { steps: 12 });
  await win.waitForTimeout(300);
  const snapped = await picture(win);
  const snappedLocal = await localOf(win, snapped.x, snapped.y + snapped.h);
  const frac = (v) => Math.abs(v - Math.round(v));
  note('after a snapped move, the corner sits at', `${snappedLocal[0].toFixed(3)}, ${snappedLocal[1].toFixed(3)} px`);
  check('a moved object lands on whole pixels', frac(snappedLocal[0]) < 0.02 && frac(snappedLocal[1]) < 0.02,
    `${snappedLocal[0].toFixed(3)}, ${snappedLocal[1].toFixed(3)}`);

  const at2 = await pos(win, snapped.x + snapped.w / 2, snapped.y + snapped.h / 2);
  await drag(win, at2, { x: at2.x + 40.4, y: at2.y - 30.6 }, { steps: 12, shift: true });
  await win.waitForTimeout(300);
  const freed = await picture(win);
  const freedLocal = await localOf(win, freed.x, freed.y + freed.h);
  note('with Shift held, the corner sits at', `${freedLocal[0].toFixed(3)}, ${freedLocal[1].toFixed(3)} px`);
  check('Shift moves it where the pointer goes, off the grid', frac(freedLocal[0]) > 0.1 || frac(freedLocal[1]) > 0.1,
    `${freedLocal[0].toFixed(3)}, ${freedLocal[1].toFixed(3)}`);

  // a side handle moves one edge, so that edge can be checked on its own (a
  // corner keeps the picture's shape, so it lands where the shape puts it)
  const sideEdge = await pos(win, freed.x + freed.w, freed.y + freed.h / 2);
  await drag(win, sideEdge, { x: sideEdge.x + 30.3, y: sideEdge.y }, { steps: 12 });
  await win.waitForTimeout(300);
  const grown = await picture(win);
  const grownLocal = await localOf(win, grown.x + grown.w, grown.y + grown.h / 2);
  note('after a snapped side drag, the dragged edge sits at', `${grownLocal[0].toFixed(3)} px across`);
  check('a resized edge lands on whole pixels', frac(grownLocal[0]) < 0.02, `${grownLocal[0].toFixed(3)}`);

  // --- Escape puts it back, exactly, and leaves no undo step
  // from here the file counts as saved, so a cancelled drag can be seen to
  // leave nothing behind: no undo step, and nothing the file does not have
  await win.evaluate(() => { for (const doc of window.__inkleaf.allDocs()) doc.markSaved(doc.name, doc.path); });
  await win.waitForTimeout(150);
  note('the document counts as saved from here', `dirty ${await dirty(win)}`);
  const held = await picture(win);
  const undoBefore = await canUndo(win);
  const body = await pos(win, held.x + held.w / 2, held.y + held.h / 2);
  await win.mouse.move(body.x, body.y);
  await win.mouse.down();
  await win.mouse.move(body.x + 70, body.y - 50, { steps: 10 });
  await win.waitForTimeout(80);
  const moved = await picture(win);
  // he asked for this in so many words: the picture stays put while it is
  // dragged, and an outline shows where it will land
  check('the picture has not moved while the pointer is down', rectText(moved) === rectText(held), `${rectText(held)} -> ${rectText(moved)}`);
  const ghost = await win.evaluate(() => {
    const el = document.querySelector('.mark-move-ghost');
    const veil = document.querySelector('.mark-move-veil');
    if (!el) return null;
    const box = el.getBoundingClientRect();
    return {
      w: Math.round(box.width), h: Math.round(box.height),
      off: Math.round(Math.hypot(box.left - (veil ? veil.getBoundingClientRect().left : box.left), box.top - (veil ? veil.getBoundingClientRect().top : box.top))),
      veil: !!veil,
    };
  });
  check('an outline follows the pointer instead', !!ghost && ghost.w > 20 && ghost.h > 10, JSON.stringify(ghost));
  check('and it is away from where the picture still is', !!ghost && ghost.off > 20, JSON.stringify(ghost));
  check('and the place it came from is veiled', !!ghost && ghost.veil === true, JSON.stringify(ghost));
  await win.keyboard.press('Escape');
  await win.waitForTimeout(80);
  await win.mouse.up();
  await win.waitForTimeout(200);
  const restored = await picture(win);
  check('Escape puts a moved object back exactly', rectText(restored) === rectText(held), `${rectText(held)} -> ${rectText(restored)}`);
  check('and leaves no undo step behind', (await canUndo(win)) === undoBefore && !(await dirty(win)),
    `undo ${undoBefore} -> ${await canUndo(win)}, dirty ${await dirty(win)}`);

  // the same for a resize
  const c2 = await pos(win, restored.x + restored.w, restored.y);
  await win.mouse.move(c2.x, c2.y);
  await win.mouse.down();
  await win.mouse.move(c2.x + 50, c2.y - 40, { steps: 8 });
  await win.waitForTimeout(80);
  await win.keyboard.press('Escape');
  await win.waitForTimeout(80);
  await win.mouse.up();
  await win.waitForTimeout(200);
  const restored2 = await picture(win);
  check('Escape puts a resized picture back exactly', rectText(restored2) === rectText(restored), `${rectText(restored)} -> ${rectText(restored2)}`);
  check('and the file is still untouched', fs.readFileSync(path.join(out, 'blank.pdf')).equals(before) && !(await dirty(win)));

  // --- the turning knob, and a turned picture's side handles
  console.log('\nA picture that has been turned');
  await win.click('#rail [data-tool="object"]');
  const pick = await pos(win, restored2.x + restored2.w / 2, restored2.y + restored2.h / 2);
  await win.mouse.click(pick.x, pick.y);
  await win.waitForTimeout(250);
  const scale = await zoom(win);
  // Edit object's own corners say their diagonal too, and its knob says "turn"
  for (const [name, ux, uy, cursor] of [
    ['top-left', restored2.x, restored2.y + restored2.h, 'nwse-resize'],
    ['top-right', restored2.x + restored2.w, restored2.y + restored2.h, 'nesw-resize'],
    ['bottom-left', restored2.x, restored2.y, 'nesw-resize'],
    ['bottom-right', restored2.x + restored2.w, restored2.y, 'nwse-resize'],
  ]) {
    const p = await pos(win, ux, uy);
    await win.mouse.move(p.x, p.y);
    await win.waitForTimeout(60);
    check(`Edit object's ${name} corner says ${cursor}`, (await cursorNow(win)) === cursor, `was ${await cursorNow(win)}`);
  }
  const knob = await pos(win, restored2.x + restored2.w / 2, restored2.y + restored2.h + 26 / scale);
  await win.mouse.move(knob.x, knob.y);
  await win.waitForTimeout(120);
  const knobCursor = await cursorNow(win);
  note('the pointer on the turning knob', `${await hoverState(win)} (${knobCursor})`);
  check('the turning knob says turn', (await hoverState(win)) === 'turn');
  check('and its pointer is the round arrow', /rotate-cursor\.svg/.test(knobCursor), knobCursor);

  const mid = await pos(win, restored2.x + restored2.w / 2, restored2.y + restored2.h / 2);
  const R = Math.hypot(knob.x - mid.x, knob.y - mid.y);
  // a third of a turn clockwise: the knob goes from straight up to 30° past it
  const to = { x: mid.x + R * Math.cos((-60 * Math.PI) / 180), y: mid.y + R * Math.sin((-60 * Math.PI) / 180) };
  await drag(win, knob, to, { steps: 14 });
  await win.waitForTimeout(500);
  const turned = await picture(win);
  const lean = ((turned.angle + 180) % 360 + 360) % 360 - 180;
  check('the picture is turned', Math.abs(lean) > 5 && Math.abs(lean) < 85, `angle ${turned.angle.toFixed(1)}°`);
  await win.screenshot({ path: path.join(shots, 'drag-feel-turned-handles.png') });

  await win.click('#rail [data-tool="select"]');
  const tc = await pos(win, turned.x + turned.w / 2, turned.y + turned.h / 2);
  await win.mouse.click(tc.x, tc.y);
  await win.waitForTimeout(250);
  check('Select picks the turned picture up', await win.evaluate((id) => window.__inkleaf.editor.selectedId() === id, turned.id));
  // the box is read again after every gesture: turning re-fits it to what the
  // picture covers, and a handle is only where the box says it is
  const beforeSide = await picture(win);
  const frame = frameOf(beforeSide);
  const sideSaid = [];
  for (let i = 0; i < frame.sides.length; i++) {
    const [ux, uy] = frame.sides[i];
    const p = await pos(win, ux, uy);
    await win.mouse.move(p.x, p.y);
    await win.waitForTimeout(60);
    const got = await hoverState(win);
    sideSaid.push(`${['bottom', 'right', 'top', 'left'][i]} ${got || 'nothing'}`);
    check(`a turned picture's ${['bottom', 'right', 'top', 'left'][i]} side is a handle`, /^handle-/.test(got), `said ${got || 'nothing'}`);
  }
  note('the turned picture, side by side', sideSaid.join(' | '));
  for (let i = 0; i < frame.corners.length; i++) {
    const p = await pos(win, ...frame.corners[i]);
    await win.mouse.move(p.x, p.y);
    await win.waitForTimeout(60);
    check(`and its corner ${i + 1} is a handle`, /^handle-/.test(await hoverState(win)), `said ${await hoverState(win) || 'nothing'}`);
  }
  // the right side of the picture, pulled 40px along the picture's own axis
  const rad = (beforeSide.angle * Math.PI) / 180;
  const along = { x: Math.cos(rad) * 40, y: -Math.sin(rad) * 40 };
  const sideFrom = await pos(win, ...frame.sides[1]);
  await drag(win, sideFrom, { x: sideFrom.x + along.x, y: sideFrom.y + along.y }, { steps: 12 });
  await win.waitForTimeout(500);
  const pulled = await picture(win);
  const heldEdge = frameOf(pulled).sides[3];
  note('its own size, before and after a side drag', `${beforeSide.lw.toFixed(1)}x${beforeSide.lh.toFixed(1)} -> ${pulled.lw.toFixed(1)}x${pulled.lh.toFixed(1)}`);
  check('a turned picture stretches from its side', near(pulled.lw, beforeSide.lw + 40 / scale, 3), `${beforeSide.lw.toFixed(1)} -> ${pulled.lw.toFixed(1)}`);
  check('and keeps its other side', near(pulled.lh, beforeSide.lh, 1.5), `${beforeSide.lh.toFixed(1)} -> ${pulled.lh.toFixed(1)}`);
  check('with the edge across from it held still', near(heldEdge[0], frame.sides[3][0], 1) && near(heldEdge[1], frame.sides[3][1], 1),
    `${frame.sides[3].map((v) => v.toFixed(1))} -> ${heldEdge.map((v) => v.toFixed(1))}`);
  check('and keeps the angle it was given', near(pulled.angle, beforeSide.angle, 0.5), `${beforeSide.angle.toFixed(1)}° -> ${pulled.angle.toFixed(1)}°`);
  await win.screenshot({ path: path.join(shots, 'drag-feel-turned-side.png') });

  // --- what a drag costs: one document update and one repaint a frame at most
  console.log('\nWhat a drag costs');
  const cost = await dragCost(win, await picture(win));
  reportCost('a page of this size, 100%', cost);
  check('a drag touches the document at most once a frame', cost.updates <= cost.budget, `${cost.updates} updates in ${cost.ms}ms, budget ${cost.budget}`);
  check('a drag repaints the live layer at most once a frame', cost.live <= cost.budget, `${cost.live} repaints in ${cost.ms}ms, budget ${cost.budget}`);
  // A shared CI runner stalls for reasons that have nothing to do with a drag:
  // a garbage collection, another job on the machine. The worst single frame
  // measures that, not this code, so the check is the 95th percentile against
  // the frame budget - with a hard ceiling above it so a real freeze still
  // fails.
  check('almost every frame is drawn inside 40ms', cost.p95 <= 40, `${cost.p95}ms p95 frame gap`);
  check('and no frame stalls for half a second', cost.maxGap <= 500, `${cost.maxGap}ms worst frame gap`);


  // Escape undoes the drag, not the work before it: an edit that was already
  // made has to still be there when a later drag is cancelled
  const beforeEdit = await picture(win);
  const to3 = await pos(win, beforeEdit.x + beforeEdit.w / 2, beforeEdit.y + beforeEdit.h / 2);
  await drag(win, to3, { x: to3.x + 24, y: to3.y }, { steps: 8 });
  await win.waitForTimeout(250);
  const committed = await picture(win);
  check('a move that is finished changes the picture', !near(committed.x, beforeEdit.x, 0.5), `${beforeEdit.x.toFixed(1)} -> ${committed.x.toFixed(1)}`);
  const grab = await pos(win, committed.x + committed.w / 2, committed.y + committed.h / 2);
  await win.mouse.move(grab.x, grab.y);
  await win.mouse.down();
  await win.mouse.move(grab.x + 60, grab.y, { steps: 10 });
  await win.waitForTimeout(80);
  await win.keyboard.press('Escape');
  await win.waitForTimeout(80);
  await win.mouse.up();
  await win.waitForTimeout(220);
  const afterCancel = await picture(win);
  check('Escape leaves the edit that was already made', rectText(afterCancel) === rectText(committed), `${rectText(committed)} -> ${rectText(afterCancel)}`);
  check('and the document still counts as edited', await dirty(win));

  check('the file on disk is untouched by any of it', fs.readFileSync(path.join(out, 'blank.pdf')).equals(before));
  check('no errors', errors.length === 0, errors.join('\n      '));
  await win.evaluate(() => { for (const doc of window.__inkleaf.allDocs()) doc.markSaved(doc.name, doc.path); });
  await win.waitForTimeout(200);
  await app.close();
}

// --- the same drag on a page that costs something to paint
console.log('\nWhat a drag costs on a big page');
{
  const big = path.join(out, 'big.pdf');
  const pdf = await PDFDocument.create();
  pdf.addPage([2400, 3200]);
  fs.writeFileSync(big, await pdf.save());
  const { app, win, errors } = await launch(big);
  await pastePicture(app, win);
  const bigPicture = await picture(win);
  const centre = await pos(win, bigPicture.x + bigPicture.w / 2, bigPicture.y + bigPicture.h / 2);
  const pause = await pressToMove(win, centre);
  note('the press, then the first move, on a 2400x3200pt page',
    `press handler ${pause.press}ms; first move to the document update ${pause.update}ms, to the first frame that can show it ${pause.first}ms`);
  check('the outline is there within two frames of the press', pause.first >= 0 && pause.first <= 34, `${pause.first}ms`);
  const cost = await dragCost(win, await picture(win));
  reportCost('a 2400x3200pt page at 100%', cost);
  check('a drag on a big page touches the document at most once a frame', cost.updates <= cost.budget, `${cost.updates} updates in ${cost.ms}ms, budget ${cost.budget}`);
  check('and repaints the live layer at most once a frame', cost.live <= cost.budget, `${cost.live} repaints in ${cost.ms}ms, budget ${cost.budget}`);
  check('almost every frame is drawn inside 40ms', cost.p95 <= 40, `${cost.p95}ms p95 frame gap`);
  check('and no frame stalls for half a second', cost.maxGap <= 500, `${cost.maxGap}ms worst frame gap`);
  check('no errors', errors.length === 0, errors.join('\n      '));
  await win.evaluate(() => { for (const doc of window.__inkleaf.allDocs()) doc.markSaved(doc.name, doc.path); });
  await win.waitForTimeout(200);
  await app.close();
}

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
process.exit(failures ? 1 : 0);
