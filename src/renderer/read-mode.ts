// SPDX-License-Identifier: GPL-3.0-or-later
// Read Mode: the page and nothing else, the way Foxit's Read Mode gives the
// screen to the document. One class on the window hides its furniture - the
// tab strip, the ribbon or the command bar, the tool rail, both panels and the
// status bar - and the page takes the whole window; the window gives up its
// frame too where it is allowed to. Esc, or the same button again, brings it
// all back as it was: nothing here changes a setting, so a panel that was
// hidden before is still hidden after.

import { t } from '../shared/i18n';
import { toast } from './ui';

export class ReadMode {
  private on = false;

  constructor(private readonly app: HTMLElement, private readonly after: () => void) {}

  get active() {
    return this.on;
  }

  toggle() {
    this.set(!this.on);
  }

  set(on: boolean) {
    if (on === this.on) return;
    this.on = on;
    this.app.classList.toggle('read-mode', on);
    if (on) {
      // the window's frame goes too, where the platform lets a page ask. A
      // browser that refuses without a click keeps the frame, and the page
      // still has the window.
      try {
        const asked = document.documentElement.requestFullscreen?.();
        if (asked) void asked.catch(() => {});
      } catch { /* the page still has the window */ }
      toast(t('Read Mode. Press Esc to go back.'), 'info', 3000);
    } else {
      try {
        const left = document.fullscreenElement ? document.exitFullscreen?.() : null;
        if (left) void left.catch(() => {});
      } catch { /* the window keeps the screen */ }
    }
    this.after();
  }
}
