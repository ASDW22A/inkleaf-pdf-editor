// SPDX-License-Identifier: GPL-3.0-or-later
// A document's own properties, typed in the app and found in the file.
//
// Title, author, subject and keywords are what a reader shows in its title bar
// and in its own properties window; the language is what a screen reader reads
// the pages aloud in. All five are changed in one window (File › Document
// properties…, or the button under the Document facts), written into the
// file's information dictionary and catalog when it is saved, and read back
// when the file is opened again.
//
// This test sets all five - the title in Arabic, which the standard PDF fonts
// cannot write - saves, and asks different programs (pikepdf, and poppler's
// pdfinfo) what the file says. Then it clears the subject, saves again, and
// asks for the subject to be gone from the file rather than left blank. It
// also checks that one undo takes the whole window back, and that reopening
// the saved file shows the values in the panel.
//
//   node scripts/build.mjs && xvfb-run -a node tests/doc-properties.mjs
//   xvfb-run -a node tests/doc-properties.mjs --keep /tmp/doc-properties

import { _electron as electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFName } from 'pdf-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const keepAt = process.argv.includes('--keep') ? process.argv[process.argv.indexOf('--keep') + 1] : null;
const work = keepAt ? (fs.mkdirSync(keepAt, { recursive: true }), keepAt) : fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-doc-props-'));
let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const note = (label, value) => console.log(`  · ${label}: ${value}`);

const VALUES = {
  title: 'تقرير المبيعات ٢٠٢٦',
  author: 'Mezo Ash',
  subject: 'Quarterly review',
  keywords: 'sales, review, 2026',
};

/** What a different program finds in the file: pikepdf for the dictionaries, poppler's pdfinfo for its own reading. */
function readBack(file) {
  const script = `
import json, sys, pikepdf
import xml.etree.ElementTree as ET

pdf = pikepdf.open(sys.argv[1])
info = {}
for key, value in (pdf.docinfo or {}).items():
    info[str(key)] = str(value)
root = pdf.Root
raw = bytes(pdf.docinfo["/Title"]).hex() if "/Title" in (pdf.docinfo or {}) else ""

# the XMP packet, read as XML the way a reader that prefers it would
meta = root.get("/Metadata")
xmp = {"present": meta is not None, "parsed": False}
if meta is not None:
    data = meta.read_bytes().decode("utf-8", "replace")
    xmp["has_rdf"] = "<rdf:RDF" in data
    xmp["old_title_left"] = "Old title from Word" in data
    ns = {"dc": "http://purl.org/dc/elements/1.1/", "pdf": "http://ns.adobe.com/pdf/1.3/",
          "xmp": "http://ns.adobe.com/xap/1.0/", "rdf": "http://www.w3.org/1999/02/22-rdf-syntax-ns#"}
    try:
        body = data[data.index("<x:xmpmeta"):data.rindex("</x:xmpmeta>") + len("</x:xmpmeta>")]
        tree = ET.fromstring(body)
        def value_of(path):
            el = tree.find(path, ns)
            if el is None:
                return None
            li = el.find(".//rdf:li", ns)
            text = li.text if li is not None else el.text
            return (text or "").strip()
        xmp["title"] = value_of(".//dc:title")
        xmp["author"] = value_of(".//dc:creator")
        xmp["subject"] = value_of(".//dc:description")
        xmp["keywords"] = value_of(".//pdf:Keywords")
        xmp["creator_tool"] = value_of(".//xmp:CreatorTool")
        xmp["parsed"] = True
    except Exception as err:
        xmp["error"] = str(err)

print(json.dumps({"info": info, "lang": str(root.get("/Lang", "")), "pages": len(pdf.pages),
                  "title_bytes": raw[:8], "xmp": xmp}))
`;
  const pdf = JSON.parse(execFileSync('python3', ['-c', script, file]).toString().trim());
  const info = execFileSync('pdfinfo', [file]).toString('utf8');
  const shown = {};
  for (const line of info.split('\n')) {
    const at = line.indexOf(':');
    if (at > 0) shown[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return { ...pdf, pdfinfo: shown };
}

// --- a blank page, opened in the app -------------------------------------------------

const blank = await PDFDocument.create();
blank.addPage([595, 842]);
const docFile = path.join(work, 'blank.pdf');
fs.writeFileSync(docFile, await blank.save());
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-doc-props-profile-'));

const app = await electron.launch({ args: ['--no-sandbox', root, docFile], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: profile } });
const win = await app.firstWindow();
const errors = [];
win.on('pageerror', (e) => errors.push(e.message));
await win.setViewportSize({ width: 1280, height: 900 });
await win.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });
await win.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await win.waitForTimeout(900);

const state = () => win.evaluate(() => {
  const doc = window.__inkleaf.getDoc();
  return { info: doc.documentInfo, lang: doc.lang, dirty: doc.dirty };
});

const before = await state();
note('a blank file says', JSON.stringify(before.info) + ' lang=' + JSON.stringify(before.lang));
check('a blank file has no properties of its own', !before.info.title && !before.info.author && !before.lang);

/** Fills the window and presses OK; `values` are the four boxes, `lang` the language. */
async function editProperties(values, lang) {
  await win.evaluate(() => window.__inkleaf.run('document-properties'));
  await win.waitForSelector('.doc-props', { timeout: 10000 });
  const boxes = win.locator('.doc-props input');
  const count = await boxes.count();
  for (let i = 0; i < 4; i++) {
    await boxes.nth(i).fill(i < count ? values[i] ?? '' : '');
  }
  await win.selectOption('.doc-props select', lang);
  await win.click('.modal-actions .btn-primary');
  await win.waitForTimeout(400);
}

// --- all five, the title in Arabic --------------------------------------------------

console.log('\nAll five properties, the title in Arabic');
await editProperties([VALUES.title, VALUES.author, VALUES.subject, VALUES.keywords], 'ar');
const typed = await state();
note('the document now holds', JSON.stringify(typed));
check('the title is the Arabic one that was typed', typed.info.title === VALUES.title, JSON.stringify(typed.info.title));
check('the author, subject and keywords are there', typed.info.author === VALUES.author && typed.info.subject === VALUES.subject && typed.info.keywords === VALUES.keywords);
check('the language is Arabic', typed.lang === 'ar', JSON.stringify(typed.lang));
check('and the document counts as unsaved', typed.dirty === true);

console.log('\nOne undo takes the whole window back');
await win.evaluate(() => window.__inkleaf.run('undo'));
await win.waitForTimeout(300);
const undone = await state();
check('the four properties are gone again', !undone.info.title && !undone.info.author && !undone.info.subject && !undone.info.keywords, JSON.stringify(undone.info));
check('and so is the language', !undone.lang, JSON.stringify(undone.lang));
await win.evaluate(() => window.__inkleaf.run('redo'));
await win.waitForTimeout(300);
const again = await state();
check('redo puts them back', again.info.title === VALUES.title && again.lang === 'ar', JSON.stringify(again));

// --- the save, read by other programs ------------------------------------------------

console.log('\nThe saved file, read by other programs');
const saved = await win.evaluate(async () => Array.from((await window.__inkleaf.exportPdf(window.__inkleaf.getDoc())).bytes));
const savedFile = path.join(work, 'with-properties.pdf');
fs.writeFileSync(savedFile, Buffer.from(saved));
const after = readBack(savedFile);
note('pikepdf', JSON.stringify(after.info) + ' lang=' + JSON.stringify(after.lang));
note('pdfinfo', JSON.stringify(after.pdfinfo));

check('the file carries the Arabic title, letter for letter', after.info['/Title'] === VALUES.title, JSON.stringify(after.info['/Title']));
check('the file carries the author', after.info['/Author'] === VALUES.author, JSON.stringify(after.info['/Author']));
check('the file carries the subject', after.info['/Subject'] === VALUES.subject, JSON.stringify(after.info['/Subject']));
check('the file carries the keywords', after.info['/Keywords'] === VALUES.keywords, JSON.stringify(after.info['/Keywords']));
check('the language is in the catalog, where a reader looks for it', after.lang === 'ar', JSON.stringify(after.lang));
check('pdfinfo shows the title too', after.pdfinfo.Title === VALUES.title, JSON.stringify(after.pdfinfo.Title));
check('the file is not damaged by any of this', after.pages === 1, String(after.pages));

// the title has to be a UTF-16 string in the file, not bytes that only look
// right on one computer: a PDFDocEncoding string cannot hold Arabic at all
check('the title is stored as UTF-16, so any reader can show it', after.title_bytes.startsWith('feff'), JSON.stringify(after.title_bytes));

// --- clearing a field takes it out of the file --------------------------------------

console.log('\nThe subject cleared');
await editProperties([VALUES.title, VALUES.author, '', VALUES.keywords], 'ar');
const cleared = await state();
check('the subject is gone from the document', !cleared.info.subject, JSON.stringify(cleared.info));

const second = await win.evaluate(async () => Array.from((await window.__inkleaf.exportPdf(window.__inkleaf.getDoc())).bytes));
const secondFile = path.join(work, 'subject-cleared.pdf');
fs.writeFileSync(secondFile, Buffer.from(second));
const clearedBack = readBack(secondFile);
note('pikepdf', JSON.stringify(clearedBack.info));
check('the file has no subject key at all, not an empty one', !('/Subject' in clearedBack.info), JSON.stringify(clearedBack.info));
check('an empty subject is not a blank line in pdfinfo', clearedBack.pdfinfo.Subject === undefined, JSON.stringify(clearedBack.pdfinfo.Subject));
check('the title survived the second save', clearedBack.info['/Title'] === VALUES.title, JSON.stringify(clearedBack.info['/Title']));
check('and so did the language', clearedBack.lang === 'ar', JSON.stringify(clearedBack.lang));

// --- opened again -------------------------------------------------------------------

console.log('\nThe saved file, opened again');
await win.evaluate(async (p) => window.__inkleaf.openFile(await window.inkleaf.openPath(p)), secondFile);
await win.waitForTimeout(2500);
const reopened = await state();
note('the panel reads', JSON.stringify(reopened.info) + ' lang=' + JSON.stringify(reopened.lang));
check('the title comes back from the file', reopened.info.title === VALUES.title, JSON.stringify(reopened.info.title));
check('the author comes back', reopened.info.author === VALUES.author, JSON.stringify(reopened.info.author));
check('the keywords come back', reopened.info.keywords === VALUES.keywords, JSON.stringify(reopened.info.keywords));
check('the cleared subject stays cleared', !reopened.info.subject, JSON.stringify(reopened.info.subject));
check('the language comes back', reopened.lang === 'ar', JSON.stringify(reopened.lang));
check('a freshly opened file is not unsaved', reopened.dirty === false);

const shot = path.join(work, 'doc-properties.png');
await win.evaluate(() => window.__inkleaf.run('document-properties'));
await win.waitForSelector('.doc-props', { timeout: 10000 });
await win.screenshot({ path: shot });
await win.keyboard.press('Escape');
note('screenshot', shot);

check('no errors in the renderer', errors.length === 0, errors.join('\n      '));

// --- a file that came from Word: it carries an XMP packet ---------------------------
//
// Most files he opens come from Word or a browser print, and those carry an XMP
// packet. Acrobat and Foxit believe the packet over the information dictionary,
// so a title written only into the dictionary is a title no reader shows. The
// packet has to say the same thing afterwards - and still say everything else
// it said before.

console.log('\nA file that came from Word, with an XMP packet');

const WORD_XMP = `<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:dc="http://purl.org/dc/elements/1.1/"
    xmlns:pdf="http://ns.adobe.com/pdf/1.3/"
    xmlns:xmp="http://ns.adobe.com/xap/1.0/">
   <dc:title><rdf:Alt><rdf:li xml:lang="x-default">Old title from Word</rdf:li></rdf:Alt></dc:title>
   <dc:creator><rdf:Seq><rdf:li>Word User</rdf:li></rdf:Seq></dc:creator>
   <dc:description><rdf:Alt><rdf:li xml:lang="x-default">Old subject</rdf:li></rdf:Alt></dc:description>
   <pdf:Keywords>old, words</pdf:Keywords>
   <xmp:CreatorTool>Microsoft Word</xmp:CreatorTool>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;

/** A PDF with an information dictionary and a /Metadata packet, as Word leaves one. */
async function wordLike(name, packet) {
  const pdf = await PDFDocument.create();
  pdf.addPage([595, 842]);
  pdf.setTitle('Old title from Word');
  pdf.setAuthor('Word User');
  pdf.setSubject('Old subject');
  pdf.setKeywords(['old', 'words']);
  const context = pdf.context;
  const stream = context.flateStream(new TextEncoder().encode(packet), { Type: 'Metadata', Subtype: 'XML' });
  pdf.catalog.set(PDFName.of('Metadata'), context.register(stream));
  const file = path.join(work, name);
  fs.writeFileSync(file, await pdf.save());
  return file;
}

const wordFile = await wordLike('from-word.pdf', WORD_XMP);
await win.evaluate(async (p) => window.__inkleaf.openFile(await window.inkleaf.openPath(p)), wordFile);
await win.waitForTimeout(2000);
const wordOpened = await state();
check('the app reads the properties the file came with', wordOpened.info.title === 'Old title from Word' && wordOpened.info.author === 'Word User', JSON.stringify(wordOpened.info));

await editProperties([VALUES.title, VALUES.author, VALUES.subject, VALUES.keywords], 'ar');
const wordSaved = await win.evaluate(async () => Array.from((await window.__inkleaf.exportPdf(window.__inkleaf.getDoc())).bytes));
const wordSavedFile = path.join(work, 'from-word-saved.pdf');
fs.writeFileSync(wordSavedFile, Buffer.from(wordSaved));
const wordBack = readBack(wordSavedFile);
note('pikepdf', JSON.stringify(wordBack.info));
note('the packet, parsed as XML', JSON.stringify(wordBack.xmp));

check('the file still carries an XMP packet', wordBack.xmp.present === true, JSON.stringify(wordBack.xmp));
check('and it is still well-formed XML', wordBack.xmp.parsed === true, JSON.stringify(wordBack.xmp.error));
check('the packet states the new title', wordBack.xmp.title === VALUES.title, JSON.stringify(wordBack.xmp.title));
check('the packet states the new author', wordBack.xmp.author === VALUES.author, JSON.stringify(wordBack.xmp.author));
check('the packet states the new subject', wordBack.xmp.subject === VALUES.subject, JSON.stringify(wordBack.xmp.subject));
check('the packet states the new keywords', wordBack.xmp.keywords === VALUES.keywords, JSON.stringify(wordBack.xmp.keywords));
check('the old title is nowhere in the packet', wordBack.xmp.old_title_left === false, 'the old title is still there');
check('the rest of the packet survived: the tool that made the file', wordBack.xmp.creator_tool === 'Microsoft Word', JSON.stringify(wordBack.xmp.creator_tool));
check('the information dictionary says the same thing', wordBack.info['/Title'] === VALUES.title && wordBack.info['/Author'] === VALUES.author, JSON.stringify(wordBack.info));
check('pdfinfo reports a metadata stream', wordBack.pdfinfo['Metadata Stream'] === 'yes', JSON.stringify(wordBack.pdfinfo['Metadata Stream']));

console.log('\nThe subject cleared, with a packet in the file');
await editProperties([VALUES.title, VALUES.author, '', VALUES.keywords], 'ar');
const wordCleared = await win.evaluate(async () => Array.from((await window.__inkleaf.exportPdf(window.__inkleaf.getDoc())).bytes));
const wordClearedFile = path.join(work, 'from-word-subject-cleared.pdf');
fs.writeFileSync(wordClearedFile, Buffer.from(wordCleared));
const wordClearedBack = readBack(wordClearedFile);
note('the packet, parsed as XML', JSON.stringify(wordClearedBack.xmp));
check('the packet no longer states a subject', !wordClearedBack.xmp.subject, JSON.stringify(wordClearedBack.xmp.subject));
check('and the dictionary has no subject either', !('/Subject' in wordClearedBack.info), JSON.stringify(wordClearedBack.info));
check('the packet still states the title', wordClearedBack.xmp.title === VALUES.title, JSON.stringify(wordClearedBack.xmp.title));

// --- a packet that says less than the document does --------------------------------
//
// A packet with no author, subject or keywords in it gets them added, in a
// description of its own: the properties window and the packet must agree.

console.log('\nA packet that says less than the document does');
const THIN_XMP = `<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/">
   <dc:title><rdf:Alt><rdf:li xml:lang="x-default">Old title from Word</rdf:li></rdf:Alt></dc:title>
   <xmp:CreatorTool>LibreOffice</xmp:CreatorTool>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
const thinFile = await wordLike('thin-packet.pdf', THIN_XMP);
await win.evaluate(async (p) => window.__inkleaf.openFile(await window.inkleaf.openPath(p)), thinFile);
await win.waitForTimeout(2000);
await editProperties([VALUES.title, VALUES.author, VALUES.subject, VALUES.keywords], 'ar');
const thinSaved = await win.evaluate(async () => Array.from((await window.__inkleaf.exportPdf(window.__inkleaf.getDoc())).bytes));
const thinSavedFile = path.join(work, 'thin-packet-saved.pdf');
fs.writeFileSync(thinSavedFile, Buffer.from(thinSaved));
const thinBack = readBack(thinSavedFile);
note('the packet, parsed as XML', JSON.stringify(thinBack.xmp));
check('the packet is still well-formed after the additions', thinBack.xmp.parsed === true, JSON.stringify(thinBack.xmp.error));
check('the missing properties were added to the packet', thinBack.xmp.title === VALUES.title && thinBack.xmp.author === VALUES.author && thinBack.xmp.subject === VALUES.subject && thinBack.xmp.keywords === VALUES.keywords, JSON.stringify(thinBack.xmp));
check('and what the packet already said is still there', thinBack.xmp.creator_tool === 'LibreOffice', JSON.stringify(thinBack.xmp.creator_tool));

// --- a packet that cannot be edited safely is dropped, not left stale ----------------

console.log('\nA /Metadata stream that is not XMP at all');
const brokenFile = await wordLike('broken-metadata.pdf', 'this is not an XMP packet');
await win.evaluate(async (p) => window.__inkleaf.openFile(await window.inkleaf.openPath(p)), brokenFile);
await win.waitForTimeout(2000);
await editProperties(['Typed over a broken packet', VALUES.author, VALUES.subject, VALUES.keywords], 'ar');
const brokenSaved = await win.evaluate(async () => Array.from((await window.__inkleaf.exportPdf(window.__inkleaf.getDoc())).bytes));
const brokenSavedFile = path.join(work, 'broken-metadata-saved.pdf');
fs.writeFileSync(brokenSavedFile, Buffer.from(brokenSaved));
const brokenBack = readBack(brokenSavedFile);
note('pikepdf', JSON.stringify({ info: brokenBack.info, xmp: brokenBack.xmp, pdfinfo: brokenBack.pdfinfo['Metadata Stream'] }));
check('the stale packet is gone rather than left disagreeing', brokenBack.xmp.present === false, JSON.stringify(brokenBack.xmp));
check('pdfinfo agrees there is no metadata stream', brokenBack.pdfinfo['Metadata Stream'] === 'no', JSON.stringify(brokenBack.pdfinfo['Metadata Stream']));
check('the title is still written into the dictionary', brokenBack.info['/Title'] === 'Typed over a broken packet', JSON.stringify(brokenBack.info['/Title']));

// --- the same window in Arabic, with nothing left in English -------------------------
//
// The app is fully translated, and every new label has to be too: a string the
// window asks for with no line for it is a miss, and a miss is a seam in an
// Arabic interface.

console.log('\nThe same window in Arabic');
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
const arabicProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'inkleaf-doc-props-ar-'));
fs.writeFileSync(path.join(arabicProfile, 'settings.json'), JSON.stringify({ language: 'ar' }));
const arabicDoc = path.join(work, 'blank-ar.pdf');
fs.writeFileSync(arabicDoc, await blank.save());
const arApp = await electron.launch({ args: ['--no-sandbox', root, arabicDoc], cwd: root, env: { ...process.env, INKLEAF_USER_DATA: arabicProfile } });
const arWin = await arApp.firstWindow();
const arErrors = [];
arWin.on('pageerror', (e) => arErrors.push(e.message));
await arWin.setViewportSize({ width: 1280, height: 900 });
await arWin.waitForFunction(() => !!window.__inkleaf?.viewer && !!document.querySelector('.page canvas'), null, { timeout: 30000 });
await arWin.evaluate(() => window.__inkleaf.autosave.setEnabled(false));
await arWin.waitForTimeout(900);
await arWin.evaluate(() => window.__inkleaf.run('document-properties'));
await arWin.waitForSelector('.doc-props', { timeout: 10000 });
const arShot = path.join(work, 'doc-properties-ar.png');
await arWin.screenshot({ path: arShot });
note('screenshot', arShot);
const labels = await arWin.evaluate(() => [...document.querySelectorAll('.doc-props .field-label')].map((el) => el.textContent ?? ''));
note('the window reads', JSON.stringify(labels));
check('every label in the window is Arabic', labels.length === 5 && labels.every((l) => l && !/[A-Za-z]/.test(l)), JSON.stringify(labels));
const misses = await arWin.evaluate(() => window.__inkleaf.i18nMisses());
check('no string reaches the Arabic window without a translation', misses.length === 0, misses.join(' | '));
check('no errors in the Arabic window', arErrors.length === 0, arErrors.join('\n      '));

console.log(failures ? `\n${failures} check(s) failed.` : '\nAll good.');
await Promise.race([arApp.close().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
process.exit(failures ? 1 : 0);
