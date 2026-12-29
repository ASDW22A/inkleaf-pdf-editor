// SPDX-License-Identifier: GPL-3.0-or-later
// Which window a printer's button asks Windows for. printui.dll takes one base
// parameter and that parameter is the whole difference: /e is the printing
// preferences (paper size, both sides, quality) and /p is the printer's own
// properties (ports, sharing, the driver). The print window's button asked for
// /p, so it opened the sheet with General, Sharing, Ports and Colour
// Management in it - and the Preferences button that has the paper size in it
// was one more click inside that.
//
//   esbuild tests/print-sheets.mjs --bundle --platform=node --outfile=node_modules/.test-build/print-sheets.mjs && node node_modules/.test-build/print-sheets.mjs

import { printerSheetArgs } from '../src/main/printer-sheets.ts';

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

const printer = 'HP Color LaserJet M552 PCL 6';
const preferences = printerSheetArgs('preferences', printer);
const properties = printerSheetArgs('properties', printer);

check('the printing preferences are asked for with /e', preferences[1] === '/e', preferences.join(' '));
check('and not with /p, which is the properties sheet', preferences[1] !== '/p', preferences.join(' '));
check('the printer is named with /n', preferences[2] === '/n' && preferences[3] === printer, preferences.join(' '));
check('the properties keep /p', properties[1] === '/p', properties.join(' '));
check('and name the printer the same way', properties[2] === '/n' && properties[3] === printer, properties.join(' '));
check('both go through printui.dll', preferences[0] === 'printui.dll,PrintUIEntry' && properties[0] === 'printui.dll,PrintUIEntry', `${preferences[0]} / ${properties[0]}`);
check('the two are not the same command', preferences.join(' ') !== properties.join(' '), preferences.join(' '));

// A printer name with a space or an ampersand reaches Windows as one argument,
// not as two: rundll32 is started with an argument list, never a shell string.
const odd = printerSheetArgs('preferences', 'HP & Canon, office #2');
check('a name with spaces and punctuation stays one argument', odd.length === 4 && odd[3] === 'HP & Canon, office #2', JSON.stringify(odd));

console.log(failures ? `\n${failures} failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
