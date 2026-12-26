// SPDX-License-Identifier: GPL-3.0-or-later
// A signed PDF saved with changes says one honest thing everywhere: who signed
// it, and that the document has changed since. The note bar over the pages, the
// Check signatures list, and the file on disk all have to agree, and a file
// whose signature dictionary can be read is never called unsigned.
//
//   node scripts/build.mjs && xvfb-run -a node tests/signature-after-save.mjs
//
// The file on disk is checked with qpdf and pikepdf, not with the app's opinion
// of itself. Needs openssl for the test certificate, and pikepdf (skipped if
// it's not installed).

import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Playwright waits on a window that can still be holding a dialog: bound it, so a
// run that has already passed its checks ends with a verdict and not a timeout.
const closeApp = (app) => Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixtures = path.join(root, 'tests', 'fixtures');
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-sig-'));
const shots = process.env.INKLEAF_SHOTS;
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

// --- the app ----------------------------------------------------------------------

async function stubDialog(app, kind, answer) {
  await app.evaluate(({ dialog }, [kind, answer]) => {
    const original = dialog[kind];
    dialog[kind] = async () => {
      dialog[kind] = original;
      return kind === 'showSaveDialog' ? { canceled: false, filePath: answer } : { canceled: false, filePaths: answer };
    };
  }, [kind, answer]);
}

async function launch(file) {
  const profile = fs.mkdtempSync(path.join(out, 'profile-'));
  const app = await electron.launch({
    args: ['--no-sandbox', root, ...(file ? [file] : [])],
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
  await win.evaluate(() => {
    if (document.getElementById('app').classList.contains('ribbon')) void window.__inkleaf.run('toggle-ribbon');
  });
  return { app, win, errors };
}

async function waitForPages(win) {
  await win.waitForFunction(() => {
    const doc = window.__inkleaf?.getDoc();
    const viewer = window.__inkleaf?.viewer;
    const first = doc && viewer.views.get(doc.pages[0].id);
    return !!first?.renderedKey && first.renderedKey.startsWith(viewer.scale.toFixed(4));
  }, null, { timeout: 20000 });
  await win.waitForTimeout(600);
}

/** Client coordinates of a point given in PDF user space on page `index`. */
async function at(win, index, x, y) {
  return win.evaluate(([index, x, y]) => {
    const { viewer, getDoc } = window.__inkleaf;
    const view = viewer.views.get(getDoc().pages[index].id);
    const box = viewer.container.getBoundingClientRect();
    const [lx, ly] = viewer.toLocal(view, x, y);
    let r = view.el.getBoundingClientRect();
    viewer.container.scrollTop += r.top + ly - (box.top + box.height / 2);
    viewer.container.scrollLeft += r.left + lx - (box.left + box.width / 2);
    r = view.el.getBoundingClientRect();
    return { x: r.left + lx, y: r.top + ly };
  }, [index, x, y]);
}

const barText = (win) => win.evaluate(() => {
  const bar = document.querySelector('.sig-bar');
  return bar && !bar.hidden ? { text: bar.textContent.replace(/\s+/g, ' ').trim(), tone: bar.dataset.tone } : null;
});

const clearToasts = (win) => win.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove()));
const waitToast = (win, words, timeout = 15000) => win.waitForFunction(
  (w) => [...document.querySelectorAll('.toast')].some((t) => t.textContent.includes(w)), words, { timeout },
).catch(() => {});

/** Runs Check signatures and answers with what it showed: a toast, or the list. */
async function checkSignatures(win) {
  await clearToasts(win);
  await win.evaluate(() => { void window.__inkleaf.run('signatures'); });
  await win.waitForFunction(() => !!document.querySelector('.modal .sig-list') || [...document.querySelectorAll('.toast')].some((t) => /signature/i.test(t.textContent)), null, { timeout: 30000 }).catch(() => {});
  await win.waitForTimeout(500);
  const shown = await win.evaluate(() => {
    const list = document.querySelector('.modal .sig-list');
    const toasts = [...document.querySelectorAll('.toast')].map((t) => t.textContent.replace(/\s+/g, ' ').trim());
    return { list: list ? list.textContent.replace(/\s+/g, ' ').trim() : null, toasts };
  });
  return shown;
}

async function closeModal(win) {
  const open = await win.evaluate(() => !!document.querySelector('.modal'));
  if (open) await win.click('.modal button:has-text("Close")').catch(() => {});
  await win.waitForTimeout(200);
}

/** The sign dialog: certificate, password, a box drawn on the page; then Sign…. */
async function signWithCertificate(app, win, pfx, password) {
  await win.evaluate(() => { void window.__inkleaf.run('sign-certificate'); });
  await win.waitForSelector('.modal .sig-sign', { timeout: 15000 });
  await stubDialog(app, 'showOpenDialog', [pfx]);
  await win.click('.modal .sig-sign button:has-text("Choose")');
  await win.waitForFunction((name) => document.querySelector('.sig-file-name')?.textContent === name, path.basename(pfx), { timeout: 10000 });
  await win.fill('.modal .sig-sign input[type="password"]', password);
  await win.check('.modal input[name="sig-where"][value="draw"]');
  await win.click('.modal button:has-text("Sign…")');
}

async function drawSignatureBox(win) {
  await win.waitForFunction(() => !!document.querySelector('.placing-signature'), null, { timeout: 15000 });
  const page = await win.locator('.page').first().boundingBox();
  await win.mouse.move(page.x + page.width * 0.55, page.y + page.height * 0.78);
  await win.mouse.down();
  await win.mouse.move(page.x + page.width * 0.85, page.y + page.height * 0.85, { steps: 6 });
  await win.mouse.up();
}

// --- the file ---------------------------------------------------------------------

function makeCertificate(dir) {
  const run = (...args) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
  run('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.crt', '-days', '3650', '-subj', '/CN=InkLeaf Test CA', '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign');
  run('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'signer.key', '-out', 'signer.csr', '-subj', '/CN=Asha Rao/O=InkLeaf Tests');
  fs.writeFileSync(path.join(dir, 'ext.cnf'), 'basicConstraints=CA:FALSE\nkeyUsage=critical,digitalSignature,nonRepudiation\n');
  run('x509', '-req', '-in', 'signer.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'signer.crt', '-days', '3650', '-extfile', 'ext.cnf');
  run('pkcs12', '-export', '-inkey', 'signer.key', '-in', 'signer.crt', '-certfile', 'ca.crt', '-out', 'signer.pfx', '-passout', 'pass:Correct-Horse-42');
  return { pfx: path.join(dir, 'signer.pfx'), password: 'Correct-Horse-42' };
}

/** What pikepdf makes of a file: its signature dictionaries and its signature widgets. */
function inspect(file) {
  const script = `
import json, sys
import pikepdf
pdf = pikepdf.open(sys.argv[1])
out = {"signatures": [], "widgets": []}
af = pdf.Root.get('/AcroForm')
for field in ((af.get('/Fields') if af is not None else None) or []):
    v = field.get('/V')
    if v is not None and isinstance(v, pikepdf.Dictionary):
        out["signatures"].append({
            "field": str(field.get('/T')),
            "byteRange": [int(n) for n in (v.get('/ByteRange') or [])],
            "subFilter": str(v.get('/SubFilter')),
            "contents": len(bytes(v.get('/Contents', b''))),
        })
for page in pdf.pages:
    for annot in (page.get('/Annots') or []):
        out["widgets"].append({
            "subtype": str(annot.get('/Subtype')),
            "field": str(annot.get('/T')),
            "hidden": bool((int(annot.get('/F', 0)) or 0) & 2),
            "appearance": '/AP' in annot.keys(),
        })
print(json.dumps(out))
`;
  return JSON.parse(execFileSync('python3', ['-c', script, file], { stdio: 'pipe' }).toString());
}

// --- the run ----------------------------------------------------------------------

async function main() {
  let cert;
  try {
    execFileSync('openssl', ['version'], { stdio: 'pipe' });
    cert = makeCertificate(fs.mkdtempSync(path.join(out, 'certs-')));
  } catch {
    console.log('  (skipped: openssl isn’t installed)');
    return;
  }
  let hasPike = true;
  try {
    execFileSync('python3', ['-c', 'import pikepdf'], { stdio: 'pipe' });
  } catch {
    hasPike = false;
    console.log('  (pikepdf isn’t installed: the file itself won’t be read back)');
  }

  // a copy, so the fixture is never written over
  const copy = path.join(out, 'sample-copy.pdf');
  fs.copyFileSync(path.join(fixtures, 'sample.pdf'), copy);
  const signed = path.join(out, 'signed.pdf');

  const { app, win, errors } = await launch(copy);
  await waitForPages(win);

  console.log('\nA file with no signature at all');
  let shown = await checkSignatures(win);
  check('Check signatures says there are none', shown.toasts.some((t) => /no digital signatures/.test(t)), JSON.stringify(shown));
  check('and no note bar is shown', (await barText(win)) === null);

  console.log('\nSigning it with a certificate');
  await signWithCertificate(app, win, cert.pfx, cert.password);
  await stubDialog(app, 'showSaveDialog', signed);
  await drawSignatureBox(win);
  await win.waitForFunction(() => /signed\.pdf$/.test(window.__inkleaf.getDoc()?.name ?? ''), null, { timeout: 40000 });
  await win.waitForTimeout(1200);
  // kept as it came out of the app, for the tampered copy further down
  const pristine = fs.readFileSync(signed);
  if (shots) await win.screenshot({ path: path.join(shots, 'signature-saved-untouched.png') });
  let bar = await barText(win);
  check('the note bar says who signed, and that nothing has changed', /Signed by Asha Rao\. Nothing has changed since\./.test(bar?.text ?? ''), bar?.text);
  shown = await checkSignatures(win);
  check('Check signatures lists the signature as valid', /Asha Rao/.test(shown.list ?? '') && /hasn’t changed since it was signed/.test(shown.list ?? ''), shown.list);
  if (shots) await win.screenshot({ path: path.join(shots, 'check-signatures-valid.png') });
  check('and not as unsigned', !shown.toasts.some((t) => /no digital signatures/.test(t)), JSON.stringify(shown.toasts));
  await closeModal(win);
  if (hasPike) {
    const before = inspect(signed);
    check('the signed file carries its signature dictionary', before.signatures.length === 1 && before.signatures[0].subFilter === '/ETSI.CAdES.detached', JSON.stringify(before));
    check('and shows its box on the page', before.widgets.some((w) => !w.hidden && w.appearance), JSON.stringify(before.widgets));
  }

  console.log('\nA line of text added, then saved');
  await win.keyboard.press('Escape');
  await win.keyboard.press('t');
  const spot = await at(win, 0, 120, 520);
  await win.mouse.click(spot.x, spot.y);
  await win.waitForSelector('.text-editor');
  await win.keyboard.type('Approved for release');
  await win.keyboard.press('Escape');
  await win.waitForTimeout(400);
  bar = await barText(win);
  check('the note bar stops saying nothing has changed as soon as it has', !/Nothing has changed since/.test(bar?.text ?? '') && /has changed since it was signed/.test(bar?.text ?? ''), bar?.text);
  if (shots) await win.screenshot({ path: path.join(shots, 'signature-changed-not-saved.png') });

  await win.evaluate(() => { void window.__inkleaf.run('save'); });
  await win.waitForSelector('.modal', { timeout: 15000 });
  check('saving asks first, as the signature would break', /no longer be valid/.test(await win.textContent('.modal')));
  await win.click('.modal button:has-text("Save Anyway")');
  await win.waitForTimeout(2500);
  if (shots) await win.screenshot({ path: path.join(shots, 'signature-saved-changed.png') });
  bar = await barText(win);
  check('after the save the bar still names the signer', /Signed by Asha Rao/.test(bar?.text ?? ''), bar?.text);
  check('and says the document has changed since', /The document has changed since it was signed\./.test(bar?.text ?? ''), bar?.text);
  check('and no longer says nothing has changed', !/Nothing has changed since/.test(bar?.text ?? ''), bar?.text);
  check('it reads as a fault, not as a good signature', bar?.tone === 'bad', bar?.tone);
  shown = await checkSignatures(win);
  check('Check signatures doesn’t answer "no digital signatures"', !shown.toasts.some((t) => /no digital signatures/.test(t)), JSON.stringify(shown.toasts));
  check('it says who signed and that the document changed', /Asha Rao/.test(shown.list ?? '') && /has changed since it was signed/.test(shown.list ?? ''), shown.list);
  if (shots) await win.screenshot({ path: path.join(shots, 'check-signatures-changed.png') });
  await closeModal(win);

  if (hasPike) {
    const after = inspect(signed);
    check('the saved file still carries the signature dictionary', after.signatures.length === 1, JSON.stringify(after.signatures));
    const sig = after.signatures[0] ?? {};
    check('with its byte range, sub-filter and contents', (sig.byteRange?.length ?? 0) === 4 && sig.subFilter === '/ETSI.CAdES.detached' && (sig.contents ?? 0) > 500, JSON.stringify(sig));
    check('and its byte range no longer fits the file it’s in', (sig.byteRange?.[2] ?? 0) + (sig.byteRange?.[3] ?? 0) > fs.statSync(signed).size, `${JSON.stringify(sig.byteRange)} in ${fs.statSync(signed).size} bytes`);
    check('the box claiming a signature is gone from the page', after.widgets.every((w) => w.hidden && !w.appearance), JSON.stringify(after.widgets));
  }
  check('qpdf finds nothing wrong with the saved file', /No syntax or stream encoding errors/.test(execFileSync('qpdf', ['--check', signed]).toString()));
  check('no errors in the renderer', errors.length === 0, errors.join(' | '));

  // reopening the saved file says the same thing
  const reopened = await launch(signed);
  await waitForPages(reopened.win);
  await reopened.win.waitForTimeout(1200);
  if (shots) await reopened.win.screenshot({ path: path.join(shots, 'signature-reopened.png') });
  const again = await barText(reopened.win);
  check('reopened, the bar says the same thing', /Signed by Asha Rao\. The document has changed since it was signed\./.test(again?.text ?? '') && again?.tone === 'bad', again?.text);
  const againShown = await checkSignatures(reopened.win);
  check('and Check signatures does too', /Asha Rao/.test(againShown.list ?? '') && /has changed since it was signed/.test(againShown.list ?? ''), againShown.list);
  check('never "no digital signatures"', !againShown.toasts.some((t) => /no digital signatures/.test(t)), JSON.stringify(againShown.toasts));
  await closeModal(reopened.win);

  console.log('\nA signature that is genuinely invalid');
  const tampered = path.join(out, 'signed-tampered.pdf');
  const bad = Buffer.from(pristine);
  // a byte of the comment on the file's second line: still a readable PDF, but not the one signed
  const flip = bad.indexOf('\n%', 5) + 3;
  if (flip > 3) bad[flip] ^= 0x01;
  fs.writeFileSync(tampered, bad);
  await stubDialog(reopened.app, 'showOpenDialog', [tampered]);
  await reopened.win.evaluate(() => { void window.__inkleaf.run('open'); });
  await reopened.win.waitForFunction(() => /tampered/.test(window.__inkleaf.getDoc()?.name ?? ''), null, { timeout: 30000 });
  await reopened.win.waitForTimeout(2000);
  if (shots) await reopened.win.screenshot({ path: path.join(shots, 'signature-tampered.png') });
  const tamperedBar = await barText(reopened.win);
  check('a signature that doesn’t match reads as not valid', tamperedBar?.tone === 'bad' && /isn’t valid/.test(tamperedBar?.text ?? ''), tamperedBar?.text);
  const tamperedShown = await checkSignatures(reopened.win);
  check('and is never called unsigned', !tamperedShown.toasts.some((t) => /no digital signatures/.test(t)), JSON.stringify(tamperedShown.toasts));
  check('it says the document was changed or the signature damaged', /changed after it was signed|isn’t valid|changed since it was signed/.test(tamperedShown.list ?? ''), tamperedShown.list);
  await closeModal(reopened.win);
  check('no errors in the renderer', reopened.errors.length === 0, reopened.errors.join(' | '));

  console.log('\nAuto-save left on, a signed PDF changed');
  const untouched = path.join(out, 'signed-untouched.pdf');
  fs.writeFileSync(untouched, pristine);
  const auto = await launch(untouched);
  await waitForPages(auto.win);
  await auto.win.evaluate(() => window.__inkleaf.autosave.setEnabled(true));
  await auto.win.waitForTimeout(1200);
  await auto.win.keyboard.press('t');
  const autoSpot = await at(auto.win, 0, 120, 470);
  await auto.win.mouse.click(autoSpot.x, autoSpot.y);
  await auto.win.waitForSelector('.text-editor');
  await auto.win.keyboard.type('Approved for release');
  await auto.win.keyboard.press('Escape');
  // well past the quiet time auto-save waits for
  await auto.win.waitForTimeout(5000);
  const autoBar = await barText(auto.win);
  check('the bar says the document has changed since it was signed', /has changed since it was signed/.test(autoBar?.text ?? ''), autoBar?.text);
  check('the file on disk is still the signed one, byte for byte', fs.readFileSync(untouched).equals(pristine), 'auto-save wrote over it');
  const chip = await auto.win.evaluate(() => {
    const el = document.querySelector('#save-state');
    return { state: el?.dataset.state, text: el?.textContent, title: el?.title };
  });
  check('the window says it is not saved', chip.state === 'unsaved' && /Not saved/.test(chip.text ?? ''), JSON.stringify(chip));
  check('and says why: auto-save is paused for signed PDFs', /paused for signed PDFs/.test(chip.title ?? ''), chip.title);
  if (shots) await auto.win.screenshot({ path: path.join(shots, 'autosave-signed-paused.png') });

  // saving it by hand is still the person's call, and still takes the box away
  await auto.win.evaluate(() => { void window.__inkleaf.run('save'); });
  await auto.win.waitForSelector('.modal', { timeout: 15000 });
  check('saving by hand still asks first', /no longer be valid/.test(await auto.win.textContent('.modal')));
  await auto.win.click('.modal button:has-text("Save Anyway")');
  await auto.win.waitForTimeout(2500);
  const autoBarAfter = await barText(auto.win);
  check('and the saved file says it changed', /Signed by Asha Rao\. The document has changed since it was signed\./.test(autoBarAfter?.text ?? ''), autoBarAfter?.text);
  if (hasPike) {
    const autoFile = inspect(untouched);
    check('the file it wrote carries the signature, without the box', autoFile.signatures.length === 1 && autoFile.widgets.every((w) => w.hidden && !w.appearance), JSON.stringify(autoFile));
  }
  check('no errors in the renderer', auto.errors.length === 0, auto.errors.join(' | '));
  await auto.win.evaluate(() => { for (const d of window.__inkleaf.allDocs()) d.markSaved(d.name, d.path); });
  await auto.win.waitForTimeout(300);
  await auto.app.close();

  for (const session of [reopened]) {
    await session.win.evaluate(() => { for (const d of window.__inkleaf.allDocs()) d.markSaved(d.name, d.path); });
    await session.win.waitForTimeout(300);
    await session.app.close();
  }
  await win.evaluate(() => { for (const d of window.__inkleaf.allDocs()) d.markSaved(d.name, d.path); });
  await win.waitForTimeout(300);
  await closeApp(app);
}

try {
  await main();
} catch (err) {
  failures++;
  console.log(`  ✗ threw: ${err?.stack ?? err}`);
}
console.log(failures ? `\n${failures} check(s) failed` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
