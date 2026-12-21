// SPDX-License-Identifier: GPL-3.0-or-later
// The first press of an AI tool, with no model and no key.
//
// Before this, Summarize and Translate opened the settings window and nothing
// else: a person pressed a button and landed in a page of API keys with no
// word about why. Now each says what is missing in its own words, with one
// button that goes to the model list.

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
  args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/sample.pdf')],
  cwd: root,
  env: { ...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-ai-first-')) },
});
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1180, height: 780 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 60000 });
await win.waitForTimeout(1200);

const status = await win.evaluate(() => window.inkleaf?.aiStatus?.() ?? null);
check('a fresh profile has no model ready', !status?.ready, JSON.stringify(status?.ready));

for (const command of ['ai-summarize', 'ai-translate']) {
  void win.evaluate((c) => window.__inkleaf.run(c), command).catch(() => {});
  await win.waitForSelector('.modal', { timeout: 15000 });
  await win.waitForTimeout(350);
  const said = await win.evaluate(() => {
    const m = document.querySelector('.modal');
    return {
      title: m?.querySelector('.modal-title, h2, header')?.textContent ?? m?.textContent?.slice(0, 40) ?? '',
      body: m?.textContent ?? '',
      buttons: [...m.querySelectorAll('button')].map((b) => b.textContent?.trim()).filter(Boolean),
    };
  });
  check(`${command} says a model is needed`, /model/i.test(said.body) && /needs a model/i.test(said.body), said.body.slice(0, 120));
  check(`${command} says it needs no key`, /no key/i.test(said.body), said.body.slice(0, 120));
  check(`${command} offers the model list and a way out`, said.buttons.includes('Choose a model') && said.buttons.includes('Not now'), JSON.stringify(said.buttons));
  await win.locator('.modal button', { hasText: 'Not now' }).first().click();
  await win.waitForTimeout(400);
}

// Choose a model goes to the model list, with a size beside each one
void win.evaluate(() => window.__inkleaf.run('ai-summarize')).catch(() => {});
await win.waitForSelector('.modal', { timeout: 15000 });
await win.waitForTimeout(300);
await win.locator('.modal button', { hasText: 'Choose a model' }).first().click();
await win.waitForTimeout(900);
const settings = await win.evaluate(() => {
  const m = [...document.querySelectorAll('.modal')].pop();
  const rows = [...(m?.querySelectorAll('.local-models label, .local-models .local-row') ?? [])].map((r) => r.textContent?.replace(/\s+/g, ' ').trim());
  return { body: m?.textContent?.slice(0, 200) ?? '', rows };
});
check('and the model list is there, each with its size', settings.rows.length > 0 && settings.rows.some((r) => /GB|MB/.test(r ?? '')), JSON.stringify(settings.rows).slice(0, 200));
check('no page errors', errors.length === 0, errors.join(' | ').slice(0, 200));

await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
console.log(failures ? `\n${failures} failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
