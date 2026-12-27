// SPDX-License-Identifier: GPL-3.0-or-later
// What a key press stands for, on the layouts that used to break it.
//
//   node tests/keyboard.mjs
//
// Two rules, and the second is the one that shipped broken in 3.6.0:
// a shortcut follows the letter the layout types, not the key's place on a
// QWERTY board; and a key that types a letter which is not a Latin one is read
// from the keyboard's own code, because following that letter would mean the
// shortcut did nothing at all.

import { keyOf } from '../src/renderer/shortcuts';

let failures = 0;
const check = (label, actual, expected) => {
  const ok = actual === expected;
  if (!ok) failures++;
  console.log(`  ${ok ? '✓' : '✗'} ${label}${ok ? '' : `\n      got ${JSON.stringify(actual)}, wanted ${JSON.stringify(expected)}`}`);
};
const press = (fields) => keyOf({ altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...fields });

// a plain letter on a Latin layout: the letter it types
check('US layout, p', press({ key: 'p', code: 'KeyP' }), 'P');
check('US layout, Ctrl+Z', press({ key: 'z', code: 'KeyZ', ctrlKey: true }), 'Mod+Z');

// the reported bug: on a German keyboard the key that types z sits at KeyY, and
// on a French AZERTY the key that types a sits at KeyQ
check('German layout, Ctrl+Z (KeyY)', press({ key: 'z', code: 'KeyY', ctrlKey: true }), 'Mod+Z');
check('French layout, Ctrl+A (KeyQ)', press({ key: 'a', code: 'KeyQ', ctrlKey: true }), 'Mod+A');

// a non-Latin layout: the letter typed is not a shortcut, the key's place is
check('Arabic layout, Ctrl+Z', press({ key: 'ئ', code: 'KeyZ', ctrlKey: true }), 'Mod+Z');
check('Russian layout, Ctrl+Z', press({ key: 'я', code: 'KeyZ', ctrlKey: true }), 'Mod+Z');
check('Arabic layout, p for the pen', press({ key: 'ح', code: 'KeyP' }), 'P');
check('Arabic layout, v for Select', press({ key: 'ر', code: 'KeyV' }), 'V');

// digits keep going by what they type, so Shift+1 is the 1 key
check('Shift+1', press({ key: '!', code: 'Digit1', shiftKey: true }), 'Shift+1');
check('1', press({ key: '1', code: 'Digit1' }), '1');

// a modifier on its own is not a shortcut
check('Ctrl alone', press({ key: 'Control', code: 'ControlLeft', ctrlKey: true }), '');

if (failures) {
  console.error(`\n${failures} key reading(s) wrong.`);
  process.exit(1);
}
console.log('\nevery key reads as it should, on every layout above.');
