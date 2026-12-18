import { _electron as electron } from 'playwright-core';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const root='/tmp/inkpdf-fs';
// a folder with enough files that the run panel is still going when it is photographed
const base = fs.mkdtempSync(path.join(os.tmpdir(),'shot-'));
const folder = path.join(base,'Invoices'); fs.mkdirSync(folder);
const src = ['sample.pdf','paragraph.pdf','split.pdf','scan.pdf','form.pdf'];
for (let i=0;i<24;i++) for (const f of src) fs.copyFileSync(path.join(root,'tests/fixtures',f), path.join(folder, `${i+1}-${f}`));

const app = await electron.launch({ args:['--no-sandbox', root, path.join(root,'tests/fixtures/sample.pdf')], cwd: root, env:{...process.env, INKLEAF_USER_DATA: fs.mkdtempSync(path.join(os.tmpdir(),'shotp-'))} });
const win = await app.firstWindow();
win.on('pageerror',(e)=>console.log('PAGEERROR '+e.message.slice(0,200)));
win.on('console',(m)=>{ if (m.type()==='error') console.log('CONSOLE '+m.text().slice(0,200)); });
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(()=>!!window.__inkleaf?.viewer,null,{timeout:25000});
await win.waitForTimeout(900);
// the folder picker is a native dialog: answered in the main process, the way
// the app's own tests answer it, so no code changes for a picture
await app.evaluate(({ dialog }, folder) => {
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
}, folder);

void win.evaluate(() => window.__inkleaf.run('macros')).catch(()=>{});
const top = () => win.locator('.modal').last();
await win.waitForSelector('.modal', { timeout: 15000 });
await win.waitForTimeout(300);
const M = top();
await M.locator('input[type="text"]').fill('Compress and number');
await M.locator('button', { hasText: 'Choose a folder' }).click();
await win.waitForTimeout(800);

// a document step from the first list, a finish step from the second
const step = async (label, answer) => {
  const m = top();
  await m.locator('button', { hasText: label }).click();
  await win.waitForTimeout(700);
  const inner = top();
  await answer(inner);
  await win.waitForTimeout(700);
};
await step('Rotate…', async (m) => { await m.locator('button', { hasText: 'Use it' }).click(); });
await step('Crop margins…', async (m) => {
  await m.locator('input[type="number"]').fill('18');
  await m.locator('button', { hasText: 'Use it' }).click();
});
await step('Compress…', async (m) => { await m.locator('button', { hasText: 'Compress' }).click(); });

const builderText = await top().textContent();
await win.screenshot({ path: '/downloads/macros-1-builder.png' });
console.log('SHOT 1 ' + JSON.stringify(builderText?.slice(0, 200)));

// run it, and photograph the panel while it is still going
await win.waitForTimeout(400);
console.log('STEPS ' + JSON.stringify(await win.evaluate(() => [...document.querySelectorAll('.macro-step-name')].map(e=>e.textContent))));
console.log('BUTTONS ' + JSON.stringify(await win.evaluate(() => [...document.querySelectorAll('.modal')].pop()?.querySelectorAll('footer button').length)));
await top().locator('footer .btn-primary').click();
await win.waitForTimeout(3000);
console.log('MODALS ' + JSON.stringify(await win.evaluate(()=>[...document.querySelectorAll('.modal')].map(m=>m.textContent.slice(0,40)))));
console.log('TOAST ' + JSON.stringify(await win.evaluate(()=>document.querySelector('.toast')?.textContent ?? null)));
console.log('AFTER RUN ' + JSON.stringify(await win.evaluate(() => [...document.querySelectorAll('.modal')].pop()?.textContent?.slice(0,100))));
let rows = 0;
for (let i = 0; i < 60; i++) {
  await win.waitForTimeout(200);
  rows = await win.evaluate(() => document.querySelectorAll('.macro-row').length);
  if (rows >= 3) break;
}
await win.screenshot({ path: '/downloads/macros-2-run.png' });
console.log('SHOT 2 rows=' + rows + ' ' + JSON.stringify((await win.evaluate(() => document.querySelector('.modal')?.textContent?.slice(0, 140)))));
await app.close().catch(()=>{});
