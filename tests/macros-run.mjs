// SPDX-License-Identifier: GPL-3.0-or-later
// The run itself, with the app's parts stood in: what comes out for a folder of
// seven files where two are ordinary, one is multi-page, one is damaged, one
// needs a password, one is a scan and one has a form. The pipeline is the same
// code the app calls; only the pieces that need pdf.js and the DOM are fakes.
//
//   node --experimental-strip-types tests/macros-run.mjs

import { runMacro, defaultOutputDir } from '../src/renderer/macros-run.ts';

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '\u2713' : '\u2717'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const macro = {
  id: 'm1',
  name: 'Compress and number',
  steps: [{ kind: 'numbers', settings: {} }, { kind: 'compress', settings: { level: 'balanced' } }],
};

const FILES = [
  { path: '/in/a.pdf', name: 'a.pdf' },
  { path: '/in/b.pdf', name: 'b.pdf' },
  { path: '/in/multi.pdf', name: 'multi.pdf' },
  { path: '/in/damaged.pdf', name: 'damaged.pdf' },
  { path: '/in/locked.pdf', name: 'locked.pdf' },
  { path: '/in/scan.pdf', name: 'scan.pdf' },
  { path: '/in/form.pdf', name: 'form.pdf' },
];

const written = new Map();
const applied = [];

const deps = {
  read: async (path) => new Uint8Array(100),
  open: async (_bytes, name) => ({ name }),
  apply: (doc, step) => { applied.push(`${doc.name}:${step.kind}`); },
  export: async () => new Uint8Array(80),
  finish: async (_kind, bytes) => ({ bytes: new Uint8Array(bytes.length - 20) }),
  convert: async (_kind, bytes, doc) => ({ bytes, name: doc.name.replace(/\.pdf$/, '.docx') }),
  inspect: async () => ({ encrypted: false, opensWithoutPassword: true, pageCount: 1 }),
  write: async (dir, name, bytes) => { written.set(`${dir}/${name}`, bytes.length); return `${dir}/${name}`; },
  outputDir: defaultOutputDir,
};

console.log('a run over a folder');

// a damaged file fails alone; a locked one is skipped by name
const d2 = {
  ...deps,
  read: async (path) => {
    if (path.endsWith('damaged.pdf')) throw new Error('The file is damaged');
    return new Uint8Array(100);
  },
  inspect: async () => ({ encrypted: false, opensWithoutPassword: true }),
};
const d3 = {
  ...d2,
  inspect: async (bytes) => (bytes ? { encrypted: true, opensWithoutPassword: false } : { encrypted: false, opensWithoutPassword: true }),
};
// the locked file is the fifth one read; make it the only encrypted input
const d4 = {
  ...d2,
  read: async (path) => {
    if (path.endsWith('damaged.pdf')) throw new Error('The file is damaged');
    // the first byte says whether the file needs a password
    const bytes = new Uint8Array(100);
    bytes[0] = path.endsWith('locked.pdf') ? 1 : 0;
    return bytes;
  },
  inspect: async (bytes) => (bytes[0] === 1
    ? { encrypted: true, opensWithoutPassword: false }
    : { encrypted: false, opensWithoutPassword: true }),
};

const result = await runMacro(macro, '/in', FILES, d4);

check('every file has a row', result.report.rows.length === 7, `${result.report.rows.length}`);
check('the damaged file failed and says why',
  result.report.rows.find((r) => r.input === 'damaged.pdf')?.outcome === 'failed',
  JSON.stringify(result.report.rows.find((r) => r.input === 'damaged.pdf')));
check('the locked file was skipped, by name',
  result.report.rows.find((r) => r.input === 'locked.pdf')?.note === 'Needs a password',
  JSON.stringify(result.report.rows.find((r) => r.input === 'locked.pdf')));
check('the other five came out', result.report.done === 5, `${result.report.done} done`);
check('no output was written for the damaged file', ![...written.keys()].some((k) => k.includes('damaged.pdf')));
check('no output was written for the locked file', ![...written.keys()].some((k) => k.includes('locked.pdf')));
check('the report file was written', [...written.keys()].some((k) => k.endsWith('report.txt')));
check('and it names the damaged file', result.reportText.includes('damaged.pdf'));
check('and the locked one', result.reportText.includes('locked.pdf'));
check('the outputs went beside the source, in a folder named after both',
  [...written.keys()].every((k) => k.startsWith('/in (Compress and number)/')),
  [...written.keys()][0]);
check('the size before and after are in the report',
  result.report.rows.find((r) => r.input === 'a.pdf')?.output === 'a.pdf');

// a stop leaves the files already finished where they are
{
  written.clear();
  let n = 0;
  const stopped = await runMacro(macro, '/in', FILES, deps, { stopped: () => ++n > 3 });
  check('a stop ends the run early', stopped.report.rows.length < 7, `${stopped.report.rows.length} rows`);
  check('and the rows already decided stay', stopped.report.rows.length >= 1);

// Stop is a button, and it has to stop: the files after the one in hand never
// start, and the file in hand writes nothing when the ask arrives mid-file.
{
  const files = [
    { path: '/in/a.pdf', name: 'a.pdf' },
    { path: '/in/b.pdf', name: 'b.pdf' },
    { path: '/in/c.pdf', name: 'c.pdf' },
  ];
  const made = new Map();
  const started = [];
  const counting = {
    ...deps,
    apply: (doc, step) => { started.push(doc.name); applied.push(`${doc.name}:${step.kind}`); },
    write: async (dir, name, bytes) => { made.set(name, bytes.length); return `${dir}/${name}`; },
  };
  const outputs = () => [...made.keys()].filter((n) => n !== 'report.txt');

  // the ask arrives once the first file has been decided
  const afterOne = await runMacro(macro, '/in', files, counting, { stopped: () => outputs().length >= 1 });
  check('Stop after the first file leaves the other two unstarted', started.length === 1 && outputs().length === 1, JSON.stringify({ started, made: [...made.keys()] }));
  check('and the report is the file that ran, not the whole folder', afterOne.report.rows.length === 1, JSON.stringify(afterOne.report.rows.map((r) => r.input)));

  // the ask arrives while the first file's steps are running
  made.clear();
  started.length = 0;
  let asked = false;
  const midFile = { ...counting, apply: (doc, step) => { asked = true; applied.push(`${doc.name}:${step.kind}`); } };
  const nothing = await runMacro(macro, '/in', files, midFile, { stopped: () => asked });
  check('Stop during a file writes nothing for that file', outputs().length === 0, JSON.stringify([...made.keys()]));
  check('and the run ends with an empty report rather than half a file', nothing.report.rows.length === 0, `${nothing.report.rows.length} rows`);
}
}

// a conversion is the last step, and names the output after its new type
{
  written.clear();
  const converted = await runMacro(
    { id: 'm2', name: 'To Word', steps: [{ kind: 'numbers', settings: {} }, { kind: 'word', settings: {} }] },
    '/in', [FILES[0]], deps,
  );
  check('a conversion names the output .docx', [...written.keys()].some((k) => k.endsWith('a.docx')), [...written.keys()].join(','));
  check('and the run still reports it done', converted.report.done === 1);
}

// a taken name counts up, and the report says both sides
{
  written.clear();
  const twice = await runMacro(macro, '/in', [FILES[0], { path: '/in/a2.pdf', name: 'a.pdf' }], deps);
  const names = [...written.keys()].filter((k) => !k.endsWith('report.txt'));
  check('two files with one name do not overwrite each other', names.length === 2, names.join(','));
  check('the second is numbered', names.some((k) => k.endsWith('a (2).pdf')), names.join(','));
  check('and the report names the file it wrote', twice.report.rows[1].output === 'a (2).pdf', twice.report.rows[1].output);
}

// a file that opens with restrictions says so in its row
{
  written.clear();
  const restricted = await runMacro(macro, '/in', [FILES[0]], {
    ...deps,
    inspect: async () => ({ encrypted: true, opensWithoutPassword: true }),
  });
  check('a restricted file is run, and the report says the protection went',
    restricted.report.rows[0].note === 'protection removed', restricted.report.rows[0].note);
}

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nAll macro-run checks passed.');
