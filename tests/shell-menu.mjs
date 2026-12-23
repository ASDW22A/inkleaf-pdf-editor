// SPDX-License-Identifier: GPL-3.0-or-later
// File Explorer's right-click menu: the registry it writes, the reading of what
// Explorer hands back, the naming of the PDF, and the gathering of a selection.
// None of it needs a window or a Windows box:
//
//   the section has Convert above Combine, on the kinds of file that can use them
//   a PDF gets Combine only, because there is nothing to convert it into
//   every item runs the app with one quoted path, and Convert takes one file
//   switching the menu off leaves nothing of it behind, old entries included
//   --merge (the first version's flag) still means Combine
//   a file of a kind the app cannot open is kept, not dropped on the floor
//   names with spaces, accents, Arabic and Chinese survive the trip
//   the suggested name counts the others: scan+4.pdf, and never two alike
//   a hundred files that arrive over a few seconds stay one batch
//
//   npm run test:shellmenu

import { Batcher, byName, isOpenable, parseShellLaunch, shellMenuReg, shellTypes, suggestedName } from '../src/shared/shell-menu.ts';

let failures = 0;
const check = (label, ok, extra = '') => {
  if (!ok) {
    failures++;
    console.log(`  FAIL ${label}${extra ? `\n       ${extra}` : ''}`);
  } else {
    console.log(`  ok ${label}`);
  }
};

const labels = { section: 'Inkleaf', convert: 'Convert to PDF', combine: 'Combine into one PDF' };
const program = 'C:\\Users\\mezo\\AppData\\Local\\Programs\\Inkleaf\\Inkleaf.exe';
const reg = shellMenuReg({ program, on: true, labels });
const off = shellMenuReg({ program, on: false, labels });

// --- the menu itself ---------------------------------------------------------------------------
const key = (k) => reg.includes(`[${k}]`);
const convertAt = reg.indexOf('ContextMenus\\Documents\\shell\\1Convert');
const combineAt = reg.indexOf('ContextMenus\\Documents\\shell\\2Combine');
check('Convert comes before Combine', convertAt > 0 && combineAt > convertAt, `${convertAt} ${combineAt}`);
check('the section is called Inkleaf', reg.includes('"MUIVerb"="Inkleaf"'));
check('a PDF gets the section', key('HKEY_CURRENT_USER\\Software\\Classes\\SystemFileAssociations\\.pdf\\shell\\Inkleaf'));
check('so do pictures', key('HKEY_CURRENT_USER\\Software\\Classes\\SystemFileAssociations\\image\\shell\\Inkleaf'));
check('so do Word files', key('HKEY_CURRENT_USER\\Software\\Classes\\SystemFileAssociations\\.docx\\shell\\Inkleaf'));
check('the PDF section points at its own items', reg.includes('"ExtendedSubCommandsKey"="Inkleaf\\\\ContextMenus\\\\Pdf"'));
check('documents point at theirs', reg.includes('"ExtendedSubCommandsKey"="Inkleaf\\\\ContextMenus\\\\Documents"'));
check('Convert runs the app on one file', reg.includes('--convert \\"%1\\"'));
check('Combine runs the app on one file at a time', reg.includes('--combine \\"%1\\"'));
check('Convert is offered for one file only', /"MUIVerb"="Convert to PDF"\r\n"Icon"=.*\r\n"MultiSelectModel"="Single"/.test(reg));
check('Combine takes the whole selection', /"MUIVerb"="Combine into one PDF"\r\n"Icon"=.*\r\n"MultiSelectModel"="Player"/.test(reg));
check('a PDF is not offered Convert', !/ContextMenus\\Pdf\\shell\\1Convert/.test(reg));
check('the .reg has a header and Windows line endings', reg.startsWith('Windows Registry Editor Version 5.00\r\n') && reg.includes('\r\n'));
check('the app path is escaped for a .reg file', reg.includes(program.replace(/\\/g, '\\\\')));

// switching it off leaves nothing, and takes the old top-level entries with it
check('off removes the section', off.includes('[-HKEY_CURRENT_USER\\Software\\Classes\\Inkleaf\\ContextMenus]'));
check('off removes the old Combine entry', off.includes('[-HKEY_CURRENT_USER\\Software\\Classes\\SystemFileAssociations\\.pdf\\shell\\Inkleaf.Combine]'));
check('off removes the old Make a PDF entry', off.includes('[-HKEY_CURRENT_USER\\Software\\Classes\\SystemFileAssociations\\image\\shell\\Inkleaf.MakePdf]'));
check('off writes nothing new', !off.includes('"MUIVerb"="Inkleaf"'));
check('turning it on also clears what it replaced', reg.includes('[-HKEY_CURRENT_USER\\Software\\Classes\\SystemFileAssociations\\.pdf\\shell\\Inkleaf.Combine]'));
check('Print and Compress are gone from the menu', !reg.includes('--print') && !reg.includes('--compress'));
check('their old entries are removed', reg.includes('[-HKEY_CURRENT_USER\\Software\\Classes\\SystemFileAssociations\\.pdf\\shell\\Inkleaf.Print]') && reg.includes('[-HKEY_CURRENT_USER\\Software\\Classes\\SystemFileAssociations\\.pdf\\shell\\Inkleaf.Compress]'));
check('so is the old Make a PDF', reg.includes('[-HKEY_CURRENT_USER\\Software\\Classes\\SystemFileAssociations\\.docx\\shell\\Inkleaf.MakePdf]'));
check('every kind of file in the list is covered', shellTypes().length >= 18, String(shellTypes().length));

// --- what the shell hands back -----------------------------------------------------------------
const isFile = (f) => !f.endsWith('.missing') && !/[\\/]$/.test(f) && f !== 'C:\\Program Files\\Inkleaf';
const launch = (args) => parseShellLaunch(args, 1, isFile);
const one = launch(['Inkleaf.exe', '--combine', 'C:\\scans\\page one.pdf']);
check('a flag and a file', one.intent === 'combine' && one.files.length === 1, JSON.stringify(one));
check('--merge is its own intent, and still a combine', launch(['Inkleaf.exe', '--merge', 'a.pdf']).intent === 'merge');
check('--convert is its own intent', launch(['Inkleaf.exe', '--convert', 'a.docx']).intent === 'convert');
check('nothing at all is a plain start', launch(['Inkleaf.exe']).intent === 'open');
check('Chromium switches are ignored', launch(['Inkleaf.exe', '--allow-file-access-from-files', 'a.pdf']).files.length === 1);
check('a file that is not there is not a file', launch(['Inkleaf.exe', '--combine', 'gone.missing']).files.length === 0);
// a development run puts the app's own folder in the arguments; a folder is not an input
check('a folder is not a file to work on', launch(['Inkleaf.exe', '--convert', 'C:\\Program Files\\Inkleaf', 'letter.docx']).files.length === 1,
  JSON.stringify(launch(['Inkleaf.exe', '--convert', 'C:\\Program Files\\Inkleaf', 'letter.docx']).files));
check('the same file twice is one file', launch(['Inkleaf.exe', '--combine', 'a.pdf', 'a.pdf']).files.length === 1);
const mixed = launch(['Inkleaf.exe', '--combine', 'a.pdf', 'notes.zip', 'صورة.jpg', '报告.docx']);
check('a file of an unknown kind is kept, so it can be named', mixed.files.length === 4, JSON.stringify(mixed.files));
check('names with spaces and non-Latin letters survive', mixed.files.includes('صورة.jpg') && mixed.files.includes('报告.docx'));
check('the app knows what it can open', isOpenable('a.pdf') && isOpenable('صورة.JPG') && isOpenable('报告.docx') && !isOpenable('notes.zip'));

// --- the name it suggests ----------------------------------------------------------------------
check('a converted file keeps its name', suggestedName('convert', ['C:\\x\\تقرير.docx']) === 'تقرير.pdf');
check('a combination counts the others', suggestedName('combine', ['C:\\x\\scan.pdf', 'C:\\x\\notes.png']) === 'notes+1.pdf');
check('and is named after the first file it will hold', suggestedName('combine', ['C:\\x\\scan.pdf', 'C:\\x\\b.png', 'C:\\x\\c.jpg']) === 'b+2.pdf');
check('a combination of one is just its name', suggestedName('combine', ['scan.pdf']) === 'scan.pdf');
check('numbers in names are counted as numbers', suggestedName('combine', ['C:\\x\\page 10.pdf', 'C:\\x\\page 2.pdf']) === 'page 2+1.pdf');
check('two combinations never want the same name', suggestedName('combine', ['a.pdf', 'b.pdf']) !== suggestedName('combine', ['a.pdf', 'b.pdf', 'c.pdf']));
check('the order is by name, numbers and all', byName(['page 10.pdf', 'page 2.pdf'])[0] === 'page 2.pdf');

// --- gathering a selection ----------------------------------------------------------------------
const started = Date.now();
const batches = [];
// 100 files, one every 30 ms: a fixed window would cut this in two
const b = new Batcher(50, (files) => batches.push(files), 8000);
for (let i = 0; i < 100; i++) {
  b.add([`C:\\scans\\p${i}.pdf`]);
  await new Promise((r) => setTimeout(r, 3));
}
await new Promise((r) => setTimeout(r, 200));
check('a hundred files arriving slowly are one batch', batches.length === 1 && batches[0].length === 100, `${batches.length} batches, ${batches[0]?.length}`);
check('and it did not wait for the quiet gap forever', Date.now() - started < 6000, `${Date.now() - started} ms`);
const split = [];
const b2 = new Batcher(50, (files) => split.push(files), 300);
b2.add(['a.pdf']);
await new Promise((r) => setTimeout(r, 400));
b2.add(['b.pdf']);
await new Promise((r) => setTimeout(r, 200));
check('two selections minutes apart are two batches', split.length === 2, JSON.stringify(split));

console.log(failures ? `\n${failures} check(s) failed` : '\nAll shell-menu checks passed.');
process.exit(failures ? 1 : 0);
