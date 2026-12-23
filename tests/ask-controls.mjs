// SPDX-License-Identifier: GPL-3.0-or-later
// Ask this PDF: New chat, Copy, Ask again, and an answer that says it was not
// found.
//
// The not-found state is a token the model is told to answer with, not a guess
// at the model's phrasing. The token must never reach the reader - not when it
// is the whole answer, not when a model wraps it in a sentence, and not when a
// model says it by accident inside a normal one.
//
//   node scripts/build.mjs && xvfb-run -a node tests/ask-controls.mjs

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

const launch = async (language) => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-ask-'));
  if (language) fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language }));
  const app = await electron.launch({
    args: ['--no-sandbox', root, path.join(root, 'tests/fixtures/sample.pdf')],
    cwd: root,
    env: { ...process.env, INKLEAF_AI_MOCK: '1', INKLEAF_USER_DATA: profile },
  });
  const win = await app.firstWindow();
  await win.setViewportSize({ width: 1180, height: 780 });
  await win.waitForFunction(() => !!window.__inkleaf?.viewer, null, { timeout: 60000 });
  await win.waitForTimeout(1200);
  return { app, win };
};

const ask = async (win, question) => {
  await win.evaluate(() => window.__inkleaf.run('ai-ask')).catch(() => {});
  await win.waitForSelector('.ask-input', { timeout: 20000 });
  await win.locator('.ask-input').fill(question);
  await win.locator('.ask-input').press('Enter');
  await win.waitForFunction(() => {
    const a = [...document.querySelectorAll('.ask-answer')].pop();
    const text = a?.innerText ?? '';
    return text.length > 0 && !/Reading the document/.test(text);
  }, null, { timeout: 30000 });
  await win.waitForTimeout(400);
};

// --- the token, on its own --------------------------------------------------------
{
  const { app, win } = await launch();
  const cases = await win.evaluate(async () => {
    const strip = (a) => window.__inkleaf.askWithoutToken(a);
    return {
      alone: await strip('NOT_FOUND'),
      wrapped: await strip('Here is what I found. NOT_FOUND'),
      middle: await strip('The total is 18,450 rupees. NOT_FOUND Thanks.'),
      inside: await strip('The NOT_FOUNDS list is on page 2.'),
      clean: await strip('The total is 18,450 rupees (p. 1).'),
      // a model sets the token in emphasis, in quotes or in code marks; what it
      // leaves behind is marks, and marks are not an answer
      marked: await strip('**NOT_FOUND**'),
      quoted: await strip('"NOT_FOUND"'),
      code: await strip('`NOT_FOUND`'),
    };
  });
  check('the token alone means not found, with nothing left', cases.alone.notFound && cases.alone.text === '', JSON.stringify(cases.alone));
  check('a sentence around it is kept and the token is not', cases.wrapped.notFound && cases.wrapped.text === 'Here is what I found.', JSON.stringify(cases.wrapped));
  check('the same in the middle of an answer', cases.middle.notFound && cases.middle.text === 'The total is 18,450 rupees. Thanks.', JSON.stringify(cases.middle));
  check('a word that only starts with it is left alone', !cases.inside.notFound && cases.inside.text.includes('NOT_FOUNDS'), JSON.stringify(cases.inside));
  check('an answer without it is untouched', !cases.clean.notFound && cases.clean.text === 'The total is 18,450 rupees (p. 1).', JSON.stringify(cases.clean));
  check('the token in emphasis is the not-found state, with no marks left', cases.marked.notFound && cases.marked.text === '', JSON.stringify(cases.marked));
  check('and in quotes', cases.quoted.notFound && cases.quoted.text === '', JSON.stringify(cases.quoted));
  check('and in code marks', cases.code.notFound && cases.code.text === '', JSON.stringify(cases.code));

  // --- the controls, on a real answer --------------------------------------------
  await ask(win, 'What is the total?');
  const controls = await win.evaluate(() => {
    const turn = document.querySelector('.ask-turn');
    return {
      answer: turn?.querySelector('.ask-answer')?.innerText?.slice(0, 80) ?? '',
      actions: [...(turn?.querySelectorAll('.ask-action') ?? [])].map((b) => b.textContent?.trim()),
      newChat: !!document.querySelector('.ask-new'),
      unverified: !!turn?.querySelector('.ask-unverified'),
    };
  });
  check('an answer comes with Copy and Ask again', controls.actions.includes('Copy') && controls.actions.includes('Ask again'), JSON.stringify(controls.actions));
  check('and the panel offers New chat', controls.newChat, String(controls.newChat));
  check('an answer that points at a page of the file is not marked as a guess', !controls.unverified, 'the unverified note was shown');

  await win.locator('.ask-action', { hasText: 'Copy' }).first().click();
  await win.waitForTimeout(300);
  const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
  check('Copy puts the answer on the clipboard', copied.includes('18,450'), copied.slice(0, 80));

  await win.locator('.ask-action', { hasText: 'Ask again' }).first().click();
  await win.waitForFunction(() => document.querySelectorAll('.ask-turn').length === 2, null, { timeout: 30000 });
  const again = await win.evaluate(() => [...document.querySelectorAll('.ask-question')].map((q) => q.textContent));
  check('Ask again asks the same question in a second turn', again.length === 2 && again[0] === again[1], JSON.stringify(again));

  await win.locator('.ask-new').click();
  await win.waitForTimeout(300);
  const fresh = await win.evaluate(() => ({ turns: document.querySelectorAll('.ask-turn').length, chips: document.querySelectorAll('.ask-suggestions .chip').length }));
  check('New chat empties the transcript and brings the suggestions back', fresh.turns === 0 && fresh.chips === 3, JSON.stringify(fresh));

  // --- an answer that points at no page of this document -----------------------------
  // The system prompt asks for a page after every fact. A model that answers
  // from general knowledge gives none, and the panel must say so rather than
  // let the guess read as something the document says.
  await win.locator('.ask-new').click();
  await ask(win, 'general knowledge: how tall is the Eiffel Tower?');
  const guessed = await win.evaluate(() => {
    const turn = [...document.querySelectorAll('.ask-turn')].pop();
    return {
      text: turn?.querySelector('.ask-answer')?.innerText ?? '',
      marked: !!turn?.querySelector('.ask-unverified'),
      title: turn?.querySelector('.ask-unverified-title')?.innerText ?? '',
      dir: turn?.querySelector('.ask-unverified') ? getComputedStyle(turn.querySelector('.ask-unverified')).direction : '',
    };
  });
  // asked once more, held to the document, the model owns up: the panel says the
  // document did not answer it, and the guess is not shown as the file's own
  const afterRetry = await win.evaluate(() => {
    const turn = [...document.querySelectorAll('.ask-turn')].pop();
    return {
      notFound: !!document.querySelector('.ask-not-found'),
      text: turn?.querySelector('.ask-answer')?.innerText ?? '',
      unverified: !!turn?.querySelector('.ask-unverified'),
    };
  });
  check('a guess is asked again and then reported as not found', afterRetry.notFound, JSON.stringify(afterRetry));
  check('and the guess is not left reading as the document', !/Eiffel/.test(afterRetry.text), afterRetry.text.slice(0, 80));

  // --- not found, in the panel ------------------------------------------------------
  await ask(win, 'notfound question');
  const missing = await win.evaluate(() => ({
    block: !!document.querySelector('.ask-not-found'),
    text: document.querySelector('.ask-not-found')?.innerText ?? '',
    leaked: (document.querySelector('.ask-list')?.innerText ?? '').includes('NOT_FOUND'),
  }));
  check('a question the document cannot answer says so', missing.block && /Not found in this document/.test(missing.text), missing.text.slice(0, 80));
  check('and the token never reaches the reader', !missing.leaked, 'NOT_FOUND was rendered');

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close()).catch(() => {});
  await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
}

// --- the same in Arabic -------------------------------------------------------------
{
  const { app, win } = await launch('ar');
  await ask(win, 'notfound question');
  const arabic = await win.evaluate(() => {
    const block = document.querySelector('.ask-not-found');
    return { text: block?.innerText ?? '', dir: block ? getComputedStyle(block).direction : '', leaked: (document.querySelector('.ask-list')?.innerText ?? '').includes('NOT_FOUND') };
  });
  check('the not-found block reads in Arabic', /لم أجد/.test(arabic.text), arabic.text.slice(0, 80));
  check('right to left', arabic.dir === 'rtl', arabic.dir);
  check('and the token stays out of the Arabic window', !arabic.leaked, 'NOT_FOUND was rendered');

  await win.locator('.ask-new').click();
  await ask(win, 'general knowledge: how tall is the Eiffel Tower?');
  // asked again, held to the document, the model owns up in Arabic too
  const arabicGuess = await win.evaluate(() => {
    const note = document.querySelector('.ask-not-found');
    return { text: note?.innerText ?? '', dir: note ? getComputedStyle(note).direction : '' };
  });
  check('the guess is reported as not found in Arabic too', /لم أجد/.test(arabicGuess.text), arabicGuess.text.slice(0, 80));
  check('and reads right to left', arabicGuess.dir === 'rtl', arabicGuess.dir);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close()).catch(() => {});
  await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
}

if (failures) { console.log(`\n${failures} failed`); process.exit(1); }
console.log('\nall passed');
process.exit(0);
