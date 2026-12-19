// SPDX-License-Identifier: GPL-3.0-or-later
// Collects every piece of interface text passed to t() or msg(), writes the
// English list to src/renderer/i18n/strings.json, and reports how complete
// each language is.
//
//   node scripts/i18n.mjs           list counts
//   node scripts/i18n.mjs --missing hi    print the strings Hindi still needs, as JSON

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'src', 'renderer', 'i18n');

/** Same fingerprint as shared/i18n.ts. */
function key(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36).padStart(7, '0');
}

function sources(folder) {
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(folder, e.name);
    if (e.isDirectory()) return e.name === 'generated' ? [] : sources(p);
    return e.name.endsWith('.ts') ? [p] : [];
  });
}

/** Every string literal passed straight to t(, msg( or (on phones) inkleafT( or relayT( in a source file. */
function calls(src, kotlin = false) {
  const found = [];
  // the Android screens (Kotlin) translate with tr("…") and mark list labels with msg("…")
  const pattern = kotlin ? /(?<![\w$.])(?:tr|msg)\(\s*(")/g : /(?:(?<![\w$.])(?:t|msg)|\b(?:inkleafT|relayT))\(\s*(['"`])/g;
  for (const m of src.matchAll(pattern)) {
    // usage examples in comments aren't real calls
    const line = src.slice(src.lastIndexOf('\n', m.index) + 1, m.index).trimStart();
    if (line.startsWith('//') || line.startsWith('*')) continue;
    const quote = m[1];
    let out = '';
    let j = m.index + m[0].length;
    for (; j < src.length && src[j] !== quote; j++) {
      if (src[j] !== '\\') { out += src[j]; continue; }
      const n = src[++j];
      if (n === 'u') { out += String.fromCharCode(parseInt(src.slice(j + 1, j + 5), 16)); j += 4; }
      else out += { n: '\n', t: '\t', r: '\r' }[n] ?? n;
    }
    // a template with ${…} in it is built at run time, so it can't be looked up
    if (!(quote === '`' && out.includes('${'))) found.push(out);
  }
  return found;
}

/**
 * Labels that reach the window through a table rather than a literal at the
 * call site: `for (const f of OBJECT_FILTERS) ... t(f.label)`. The plain-string
 * pass above cannot see those, and a label it cannot see is a label with no
 * key - which shows up as English inside the Arabic window while every count
 * still looks right. So: index the tables, follow the loop variables that walk
 * them, and collect a label only where something actually translates it.
 */
function tableIndex(files) {
  const tables = new Map();
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    // a top-level array of objects, from its opening bracket to the line that
    // closes it in the first column
    for (const m of src.matchAll(/^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*\[([\s\S]*?)\n\];/gm)) {
      const entries = [];
      for (const l of m[2].matchAll(/\b(?:label|title)\s*:\s*(['"])((?:[^'"\\]|\\.)*)\1/g)) entries.push(l[2]);
      if (entries.length) tables.set(m[1], entries);
    }
  }
  return tables;
}

/** The labels of those tables this file translates, directly or through a loop. */
function tableLabels(src, tables) {
  const bound = new Map();
  for (const m of src.matchAll(/for\s*\(\s*const\s+([A-Za-z_$][\w$]*)\s+of\s+([A-Za-z_$][\w$]*)\s*\)/g)) {
    if (tables.has(m[2])) bound.set(m[1], m[2]);
  }
  for (const m of src.matchAll(/\.(?:forEach|map|filter|find)\(\s*\(?\s*([A-Za-z_$][\w$]*)\s*\)?\s*=>/g)) {
    const owner = /([A-Za-z_$][\w$]*)\s*$/.exec(src.slice(Math.max(0, m.index - 60), m.index));
    if (owner && tables.has(owner[1])) bound.set(m[1], owner[1]);
  }
  const found = [];
  for (const m of src.matchAll(/(?<![\w$.])(?:t|msg)\(\s*([A-Za-z_$][\w$]*)(?:\.[A-Za-z_$][\w$]*)?\s*\)/g)) {
    const name = bound.get(m[1]) ?? m[1];
    for (const label of tables.get(name) ?? []) found.push(label);
  }
  return found;
}

const strings = new Map();
const sourceFiles = sources(path.join(root, 'src'));
const tables = tableIndex(sourceFiles);
for (const file of sourceFiles) {
  const src = fs.readFileSync(file, 'utf8');
  for (const text of calls(src)) strings.set(key(text), text);
  for (const text of tableLabels(src, tables)) strings.set(key(text), text);
}
const androidScreens = path.join(root, 'mobile', 'android', 'ui', 'src', 'main', 'java');
if (fs.existsSync(androidScreens)) {
  for (const file of fs.readdirSync(androidScreens, { recursive: true }).filter((f) => f.endsWith('.kt'))) {
    for (const text of calls(fs.readFileSync(path.join(androidScreens, file), 'utf8'), true)) strings.set(key(text), text);
  }
}

// the window's static text (translated at start-up by localizeStatic() in ui.ts)
const html = fs.readFileSync(path.join(root, 'src', 'renderer', 'index.html'), 'utf8')
  .replace(/<(script|style|title)[\s\S]*?<\/\1>/g, '');
const decode = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&hellip;/g, '…');
const body = html.slice(html.indexOf('<body'));
for (const m of body.matchAll(/\b(?:title|aria-label|placeholder)="([^"]*[A-Za-z][^"]*)"/g)) strings.set(key(decode(m[1])), decode(m[1]));
for (const m of body.matchAll(/>([^<>]*[A-Za-z][^<>]*)</g)) {
  const text = decode(m[1].trim());
  if (text && text !== 'InkLeaf PDF') strings.set(key(text), text);
}

fs.mkdirSync(dir, { recursive: true });
// A key the scan cannot see is not a key nobody uses. Translations live in the
// language files, keyed by the English text, so dropping an English line here
// silently orphans a translation that is still being looked up at run time.
// Keep what was there, and say how much of it the scan did not account for.
const before = fs.existsSync(path.join(dir, 'strings.json'))
  ? JSON.parse(fs.readFileSync(path.join(dir, 'strings.json'), 'utf8'))
  : {};
const kept = Object.keys(before).filter((k) => !strings.has(k));
for (const k of kept) strings.set(k, before[k]);
const sorted = Object.fromEntries([...strings].sort((a, b) => a[1].localeCompare(b[1])));
fs.writeFileSync(path.join(dir, 'strings.json'), JSON.stringify(sorted, null, 1) + '\n');
if (kept.length) console.log(`i18n: ${kept.length} line(s) kept that the scan did not find (a label built from a table or passed through a variable)`);

// Two things a catalogue must never do. It must not list the same key twice: a
// JSON reader keeps the last one, so a duplicate quietly drops a translation and
// the count still looks right. And it must not leave a string in strings.json
// with no Arabic line at all - the app falls back to English, which reads as a
// missing translation to whoever is looking at it.
const problems = [];
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
  const seen = new Map();
  for (const m of fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/^\s*"([^"]+)"\s*:/gm)) {
    seen.set(m[1], (seen.get(m[1]) ?? 0) + 1);
  }
  const twice = [...seen].filter(([, n]) => n > 1).map(([k]) => k);
  if (twice.length) problems.push(`${f}: ${twice.length} key(s) listed twice: ${twice.slice(0, 5).join(', ')}`);
}
const arabic = JSON.parse(fs.readFileSync(path.join(dir, 'ar.json'), 'utf8')).strings ?? {};
const untranslated = Object.entries(sorted).filter(([k]) => !arabic[k]);
if (untranslated.length) {
  const few = untranslated.slice(0, 5).map(([k, text]) => `${k} "${text}"`).join(', ');
  problems.push(`ar.json has no line for ${untranslated.length} string(s): ${few}`);
}
for (const p of problems) console.error(`i18n: ${p}`);
if (problems.length) process.exitCode = 1;

const missingFor = process.argv.indexOf('--missing');
if (missingFor > 0) {
  const code = process.argv[missingFor + 1];
  const file = path.join(dir, `${code}.json`);
  const have = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).strings ?? {} : {};
  const need = Object.fromEntries(Object.entries(sorted).filter(([k]) => !have[k]));
  process.stdout.write(JSON.stringify(need, null, 1) + '\n');
} else {
  console.log(`${strings.size} strings`);
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'strings.json').sort()) {
    const have = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).strings ?? {};
    const done = Object.keys(sorted).filter((k) => have[k]).length;
    const stale = Object.keys(have).filter((k) => !sorted[k]).length;
    console.log(`${f.replace('.json', '').padEnd(6)} ${String(done).padStart(5)} / ${strings.size}${stale ? `  (${stale} no longer used)` : ''}`);
  }
}
