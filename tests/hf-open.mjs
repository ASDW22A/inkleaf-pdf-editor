// SPDX-License-Identifier: GPL-3.0-or-later
// One way to drive the Header and Footer window from a test: open it, wait for
// its preview to be drawn, set the first slot of the header row, and apply.
// Two tests that drive a window two different ways are two chances to be wrong.

/** Opens the window and waits until its preview is drawn. */
export async function openHeaderFooter(win) {
  await win.evaluate(() => { void window.__inkleaf.run('header-footer'); });
  await win.waitForSelector('.hf-page', { timeout: 20000 });
  await win.waitForFunction(() => {
    const canvas = document.querySelector('.hf-page');
    return canvas && canvas.width > 10;
  }, null, { timeout: 20000 });
  await win.waitForTimeout(400);
}

/** The first slot of the header row. */
export const headerLeftSlot = (win) => win.locator('.hf-group .hf-slots').nth(0).locator('input').nth(0);

/** Sets the header's left slot and applies the window. */
export async function setHeaderAndApply(win, words) {
  await headerLeftSlot(win).fill(words);
  await win.waitForTimeout(300);
  await win.click('.modal .btn-primary');
  await win.waitForTimeout(1200);
}
