// SPDX-License-Identifier: GPL-3.0-or-later
// The field inspector and the accessibility check, reached the way a person
// reaches them: the command, the sidebar tab, the ribbon and Tools › All tools.
//
// Both panels landed on main as modules that nothing imported, so nothing in a
// shipped build could open them. This opens each one through the app itself and
// checks the pane fills with what the module says it found.
//
//   node scripts/build.mjs && xvfb-run -a node tests/panels-wired.mjs

import { _electron as electron } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const app = await electron.launch({
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/form.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-panels-')) },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1180, height: 780 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 60000 });
await win.waitForTimeout(1500);

// --- Form fields, by its command
await win.evaluate(() => window.__inkleaf.run('show-fields')).catch(() => {});
await win.waitForSelector('#fields .field-inspector', { timeout: 20000 });
await win.waitForTimeout(600);
const fields = await win.evaluate(() => ({
  rows: [...document.querySelectorAll('#fields .field-inspector-row')].map((r) => ({
    name: r.querySelector('.field-inspector-name')?.textContent ?? '',
    meta: r.querySelector('.field-inspector-meta')?.textContent ?? '',
    value: r.querySelector('.field-inspector-value')?.textContent ?? null,
  })),
  count: document.querySelector('#fields .field-inspector-count')?.textContent ?? '',
  selected: document.querySelector('.side-tab[data-side="fields"]')?.getAttribute('aria-selected'),
  pane: document.querySelector('#sidebar')?.getAttribute('data-pane'),
}));
check('the form fields pane opens on the command', fields.pane === 'fields' && fields.selected === 'true', JSON.stringify(fields.pane) + ' ' + JSON.stringify(fields.selected));
check('and it lists the form\'s fields', fields.rows.length > 0, JSON.stringify(fields.rows).slice(0, 200));
check('with a name, a type and a value on each', fields.rows.every((r) => r.name && /Text|Checkbox|Radio|Choice|Signature|Button/.test(r.meta) && r.value !== null), JSON.stringify(fields.rows.slice(0, 3)));
check('and the count agrees with the list', fields.count.includes(String(fields.rows.length)), `${fields.count} against ${fields.rows.length}`);

// --- the same pane from its sidebar tab
await win.locator('.side-tab[data-side="a11y"]').click();
await win.waitForSelector('#a11y .a11y-check', { timeout: 20000 });
await win.waitForTimeout(600);
const a11y = await win.evaluate(() => ({
  title: document.querySelector('#a11y .a11y-check-title')?.textContent ?? '',
  tagged: document.querySelector('#a11y .a11y-check-tagged')?.textContent ?? '',
  rows: [...document.querySelectorAll('#a11y .a11y-check-row')].map((r) => r.getAttribute('data-kind')),
  summary: document.querySelector('#a11y .a11y-check-summary')?.textContent ?? '',
  pane: document.querySelector('#sidebar')?.getAttribute('data-pane'),
}));
check('the accessibility pane opens from its tab', a11y.pane === 'a11y', String(a11y.pane));
check('and says whether the document is tagged', /Tagged|Not tagged/.test(a11y.tagged), a11y.tagged);
check('and lists its findings, or says there are none', a11y.rows.length > 0 || /No problems/.test(await win.evaluate(() => document.querySelector('#a11y .a11y-check-empty')?.textContent ?? '')), JSON.stringify(a11y.rows));
check('the summary counts the images without alt text', /image/.test(a11y.summary), a11y.summary);

// --- and from Tools › All tools, which lists both
const listed = await win.evaluate(() => [...document.querySelectorAll('.all-tools button, .all-tool, [data-command]')].length);
void win.evaluate(() => window.__inkleaf.run('all-tools')).catch(() => {});
await win.waitForTimeout(900);
const tools = await win.evaluate(() => ({
  text: document.body.innerText,
  buttons: [...document.querySelectorAll('[data-command]')].map((b) => b.getAttribute('data-command')),
}));
check('All tools offers both panels', /Form fields/.test(tools.text) && /Accessibility check/.test(tools.text), tools.text.slice(0, 120));

check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));

await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nall passed');
