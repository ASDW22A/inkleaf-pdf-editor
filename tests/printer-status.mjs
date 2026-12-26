// SPDX-License-Identifier: GPL-3.0-or-later
// The spooler's answers, mapped to the flags the print window reads.
//
// Electron's printer list has no state: a printer that is offline, out of paper
// or paused comes back looking exactly like a ready one. The spooler knows
// (Win32_Printer: PrinterStatus, WorkOffline, DetectedErrorState, Default), and
// src/main/printer-status.ts turns its answer into the winspool flags the window
// already understands. This test holds that mapping to recorded answers from a
// Windows machine, because the machine that runs the test has no spooler.
//
//   esbuild tests/printer-status.mjs --bundle --platform=node --format=esm \
//     --log-level=error --outfile=node_modules/.test-build/printer-status.mjs \
//     && node node_modules/.test-build/printer-status.mjs

import { parseSpoolerAnswer, statusFromSpooler, SPOOLER_QUERY } from '../src/main/printer-status.ts';
import { printerStates } from '../src/shared/printer-state.ts';

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};
const note = (label, value) => console.log(`  · ${label}: ${value}`);

/** What the window would say for one recorded answer. */
const words = (one) => printerStates(statusFromSpooler(one)).join(' ');

console.log('A printer that is working says nothing');
check('no error, online, idle', words({ name: 'HP LaserJet', printerStatus: 3, workOffline: false, detectedErrorState: 2 }) === '', words({ name: 'HP LaserJet', printerStatus: 3, workOffline: false, detectedErrorState: 2 }));
check('printing', words({ name: 'HP LaserJet', printerStatus: 4, detectedErrorState: 2 }) === '', 'printing is not a fault');
check('unknown error state is not a fault', words({ name: 'HP LaserJet', detectedErrorState: 0 }) === '', 'DetectedErrorState 0 is Unknown');

console.log('The states that stop a job');
check('offline by switch', words({ name: 'P', workOffline: true }) === 'offline', words({ name: 'P', workOffline: true }));
check('offline by status', words({ name: 'P', printerStatus: 7 }) === 'offline', words({ name: 'P', printerStatus: 7 }));
check('offline by detected error', words({ name: 'P', detectedErrorState: 9 }) === 'offline', words({ name: 'P', detectedErrorState: 9 }));
check('out of paper', words({ name: 'P', detectedErrorState: 4 }) === 'paper-out', words({ name: 'P', detectedErrorState: 4 }));
check('jammed', words({ name: 'P', detectedErrorState: 8 }) === 'jam', words({ name: 'P', detectedErrorState: 8 }));
check('door open', words({ name: 'P', detectedErrorState: 7 }) === 'door-open', words({ name: 'P', detectedErrorState: 7 }));
check('no toner', words({ name: 'P', detectedErrorState: 6 }) === 'no-toner', words({ name: 'P', detectedErrorState: 6 }));
check('paused (stopped printing)', words({ name: 'P', printerStatus: 6 }) === 'paused', words({ name: 'P', printerStatus: 6 }));
check('output bin full', words({ name: 'P', detectedErrorState: 11 }) === 'tray-full', words({ name: 'P', detectedErrorState: 11 }));
check('service requested', words({ name: 'P', detectedErrorState: 10 }) === 'needs-someone', words({ name: 'P', detectedErrorState: 10 }));
check('low paper reads as a paper problem', words({ name: 'P', detectedErrorState: 3 }) === 'paper-problem', words({ name: 'P', detectedErrorState: 3 }));
check('low toner', words({ name: 'P', detectedErrorState: 5 }) === 'toner-low', words({ name: 'P', detectedErrorState: 5 }));

console.log('Two faults at once, in the order the window says them');
const both = { name: 'P', workOffline: true, detectedErrorState: 4 };
note('offline and out of paper', words(both));
check('both are said', words(both) === 'offline paper-out', words(both));
const three = { name: 'P', workOffline: true, printerStatus: 6, detectedErrorState: 8 };
check('three are said, worst first', words(three) === 'offline paused jam', words(three));

console.log('The spooler answer as PowerShell writes it');
// one printer: ConvertTo-Json writes an object, not a list
const single = JSON.stringify({ Name: 'Brother HL-L2350DW', PrinterStatus: 3, WorkOffline: false, DetectedErrorState: 2, Default: true });
const one = parseSpoolerAnswer(single);
check('a single printer is read', one.length === 1 && one[0].name === 'Brother HL-L2350DW', JSON.stringify(one));
check('and its default flag comes through', one[0]?.isDefault === true, JSON.stringify(one[0]));

// many: an array
const many = JSON.stringify([
  { Name: 'HP LaserJet', PrinterStatus: 3, WorkOffline: false, DetectedErrorState: 2, Default: false },
  { Name: 'PDF24', PrinterStatus: 7, WorkOffline: true, DetectedErrorState: 9, Default: true },
]);
const list = parseSpoolerAnswer(many);
check('two printers are read', list.length === 2, JSON.stringify(list));
check('the offline one keeps its state', words(list[1]) === 'offline', words(list[1]));
check('the ready one says nothing', words(list[0]) === '', words(list[0]));

// rubbish in, nothing out: a failed query must not become a wrong state
check('an empty answer is no printers', parseSpoolerAnswer('').length === 0, 'empty string');
check('a broken answer is no printers', parseSpoolerAnswer('not json').length === 0, 'not json');
check('a printer with no name is dropped', parseSpoolerAnswer(JSON.stringify([{ PrinterStatus: 3 }])).length === 0, 'no name');
check('a null answer is no printers', parseSpoolerAnswer('null').length === 0, 'null');

console.log('The question that is asked');
check('it asks the spooler for every printer at once', /Get-CimInstance Win32_Printer/.test(SPOOLER_QUERY), SPOOLER_QUERY);
for (const field of ['Name', 'PrinterStatus', 'WorkOffline', 'DetectedErrorState', 'Default']) {
  check(`it asks for ${field}`, SPOOLER_QUERY.includes(field), SPOOLER_QUERY);
}
check('and asks for JSON, so the answer can be read', /ConvertTo-Json/.test(SPOOLER_QUERY), SPOOLER_QUERY);

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
