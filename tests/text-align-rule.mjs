// SPDX-License-Identifier: GPL-3.0-or-later
// The rule behind the editor's alignment, on its own: a paragraph with an
// alignment keeps it, and a paragraph without one sits on its script's edge.
//
//   node --experimental-strip-types tests/text-align-rule.mjs

import { editorAlign } from '../src/renderer/text-align.ts';

let failures = 0;
const check = (label, ok, extra = '') => {
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && extra ? `\n      ${extra}` : ''}`);
  if (!ok) failures++;
};

console.log('where a paragraph sits in the editor');
check('a right-aligned paragraph keeps the right', editorAlign({ text: 'عقد إيجار', align: 'right' }) === 'right');
check('a centred paragraph stays centred', editorAlign({ text: 'عقد إيجار', align: 'center' }) === 'center');
check('a left-aligned paragraph keeps the left', editorAlign({ text: 'A paragraph', align: 'left' }) === 'left');
check('justified stays justified', editorAlign({ text: 'نص', align: 'justify' }) === 'justify');
check('an Arabic paragraph with no alignment sits at the right', editorAlign({ text: 'عقد إيجار شقة سكنية ٢٠٢٦' }) === 'right');
check('an English paragraph with no alignment sits at the left', editorAlign({ text: 'A paragraph in English' }) === 'left');
check('mixed text starts on the edge of its first letter',
  editorAlign({ text: 'عقد إيجار — Invoice 2026' }) === 'right'
  && editorAlign({ text: 'Invoice — عقد إيجار' }) === 'left');

if (failures) {
  console.log(`\n${failures} failed`);
  process.exit(1);
}
console.log('\nAll alignment-rule checks passed.');
