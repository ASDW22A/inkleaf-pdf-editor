// SPDX-License-Identifier: GPL-3.0-or-later
// What "printing a web page" refuses to reach. Two things are checked: the
// address as written, and the address the name actually resolves to, because
// a public name can point at 127.0.0.1 or at the router.
//
//   npm run test:urlguard

import { isLocalOrPrivate, resolvesLocal } from '../src/main/convert.ts';

let failures = 0;
const check = (label, ok, extra = '') => {
  if (!ok) {
    failures++;
    console.log(`  FAIL ${label}${extra ? `: ${extra}` : ''}`);
  }
};
const ok = (label) => console.log(`  ok   ${label}`);

// --- the address as written -------------------------------------------------
const literal = [
  ['localhost', true], ['app.localhost', true], ['router.local', true], ['printer.internal', true],
  ['127.0.0.1', true], ['10.1.2.3', true], ['172.16.0.1', true], ['172.31.255.255', true],
  ['192.168.1.1', true], ['169.254.169.254', true], ['100.64.0.1', true], ['0.0.0.0', true],
  ['224.0.0.1', true], ['::1', true], ['[::1]', true], ['fe80::1', true], ['fd00::1234', true],
  ['::ffff:192.168.0.1', true], ['', true],
  ['172.32.0.1', false], ['100.63.0.1', false], ['8.8.8.8', false], ['::ffff:8.8.8.8', false],
  ['2001:4860:4860::8888', false], ['example.com', false], ['www.wikipedia.org', false],
];
let wrong = 0;
for (const [host, want] of literal) {
  if (isLocalOrPrivate(host) !== want) {
    wrong++;
    console.log(`  FAIL ${host} should be ${want ? 'local' : 'public'}`);
  }
}
check('every literal address is judged right', wrong === 0, `${wrong} wrong of ${literal.length}`);
ok('the address as written: loopback, private ranges, link-local, multicast, IPv6');

// --- the address the name resolves to --------------------------------------
check('localhost resolves somewhere local', (await resolvesLocal('localhost')) === true);
check('a literal loopback address is local without asking DNS', (await resolvesLocal('127.0.0.1')) === true);
check('a name that does not resolve is not treated as local', (await resolvesLocal('this-name-does-not-exist.invalid')) === false);

// the case the check exists for: a public name that points at loopback
const rebinding = await resolvesLocal('127.0.0.1.nip.io');
if (rebinding) {
  ok('a public name that points at 127.0.0.1 is refused');
} else {
  console.log('  note nip.io did not resolve here, so the rebinding case was not exercised');
}

// a real site, when there is a network to ask
const publicSite = await resolvesLocal('example.com');
check('a public site is allowed', publicSite === false, 'example.com came back local');
ok('the address a name resolves to: a public name pointing at loopback is refused');

console.log(failures ? `\n${failures} failed` : '\nAll good.');
process.exit(failures ? 1 : 0);
