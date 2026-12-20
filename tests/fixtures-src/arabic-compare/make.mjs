// Regenerates tests/fixtures/arabic-compare-{before,after}.pdf with the
// Electron binary in the tree (Electron is Chromium, so this is a browser's
// own print-to-PDF).
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const electron = path.resolve(here, '../../../node_modules/electron/dist/electron');
const r = spawnSync(electron, [path.join(here, 'main.js')], { stdio: 'inherit', env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' } });
process.exit(r.status ?? 1);
