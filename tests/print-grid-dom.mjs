// SPDX-License-Identifier: GPL-3.0-or-later
// The layout module reaches a canvas through the font code it shares with the
// rest of the renderer. This test is about sheets, not glyphs, so the canvas it
// asks for is a stub that measures nothing.
const context = {
  measureText: () => ({ width: 0 }),
  canvas: { width: 0, height: 0 },
  font: '',
  fillText: () => {},
  getImageData: () => ({ data: new Uint8ClampedArray(4) }),
};
if (typeof globalThis.document === 'undefined') {
  globalThis.document = {
    createElement: () => ({ width: 0, height: 0, getContext: () => context }),
  };
}
