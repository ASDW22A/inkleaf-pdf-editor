// SPDX-License-Identifier: GPL-3.0-or-later
// ESLint, kept minimal on purpose: the recommended rules, the TypeScript
// parser, and no formatting rules — the code's own style is not the
// linter's business. Type-aware linting is on for one rule,
// no-floating-promises, because a promise nobody awaits is how a failure
// vanishes; the rest of the type-checked set is not adopted.
//
// TypeScript is pinned to 6.x in package.json for this: typescript-eslint
// does not support TypeScript 7 yet (its peer range ends below 6.1 and it
// crashes on 7's removed JavaScript compiler API). The app is built by
// esbuild, so tsc only typechecks, and 6.x typechecks this tree clean.

import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['src/renderer/generated/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.ts'],
    languageOptions: {
      // main runs in Node, the renderer and the phone in a browser, and
      // shared code in both
      globals: { ...globals.browser, ...globals.node },
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-floating-promises': 'error',
      // a leading underscore is how this code says "deliberately unused"
      '@typescript-eslint/no-unused-vars': ['error', {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^_',
      }],
      // the app has to match control characters in untrusted text and
      // file names; those regexes are the point, not a typo
      'no-control-regex': 'off',
      // the XFA engine captures `this` for the form scripts it runs and
      // for getters that close over the engine; rewriting that is a
      // behaviour risk for no gain
      '@typescript-eslint/no-this-alias': 'off',
      // defensive initial values that a try/catch then overwrites are a
      // pattern here, not dead code worth churning
      'no-useless-assignment': 'off',
    },
  },
);
