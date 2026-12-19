# SPDX-License-Identifier: GPL-3.0-or-later
"""Draws every icon the app ships from one master picture.

    node scripts/build.mjs          # the app itself, unchanged
    python3 scripts/make_icon.py    # the icons (needs Pillow)

The master is build/icon-master.png: the artwork as it was drawn, on a white
background. Everything else is made from it here, so the window icon, the
tray, the installer, the Store tiles, the Flatpak icon and the website can
never drift apart:

    build/icon.png                 1024, the Mac and Linux source
    build/icon.ico                 16-256, the Windows exe, installer, taskbar
    packaging/flatpak/icon-256.png
    build/appx/*.png               the Microsoft Store tiles
    website/favicon.ico, icon-32/48/180.png

Two things happen to the master on the way through:

- the white background is keyed out. An icon sits on other people's wallpaper,
  and a white square behind the ribbon reads as a white square on a dark
  taskbar. The key is on saturation, so the ribbon's translucent leaf keeps
  its see-through look instead of turning into a pale cut-out.
- 16, 20, 24 and 32 are drawn flat, from the master's own silhouette and its
  own two greens. The render has gradients, highlights and a soft edge, and at
  those sizes they average into a green blob with no edges; flat shapes keep
  the loop and its white gap. 48 and up keep the render.
"""
from collections import deque
import struct

from PIL import Image, ImageFilter

ROOT = __import__('pathlib').Path(__file__).resolve().parent.parent
MASTER = ROOT / 'build' / 'icon-master.png'

# the flat small sizes, taken from the master's own colours
FLAT_DARK = (30, 120, 98)
FLAT_LIGHT = (86, 196, 166)
# 20 is not redundant with 16 and 24: Windows asks for a 20 px icon at 125%
# display scaling, which is the most common laptop setting, and a 20 asked for
# and missing is a blurred 16 or 24 instead. Foxit's own icon group carries
# 256/128/64/48/32/24/20/16 for the same reason.
SMALL = (16, 20, 24, 32)
LARGE = (48, 64, 128, 180, 256, 512, 1024)  # 180 is the website apple-touch icon


def keyed(master):
    """The master with its white background (and its drop shadow) removed."""
    a = master.convert('RGB')
    px = a.load()
    w, h = a.size
    out = Image.new('RGBA', (w, h))
    op = out.load()
    for y in range(h):
        for x in range(w):
            r, g, b = px[x, y]
            hi, lo = max(r, g, b), min(r, g, b)
            sat = 0 if hi == 0 else (hi - lo) / hi
            # 0.10..0.22 of saturation: the ribbon is above it, the grey shadow
            # under the leaf is below it
            t = min(1.0, max(0.0, (sat - 0.10) / 0.12))
            a_ = t * t * (3 - 2 * t)
            if a_ <= 0:
                op[x, y] = (0, 0, 0, 0)
                continue
            # un-blend what the white background added
            op[x, y] = (
                min(255, max(0, round((r - (1 - a_) * 255) / a_))),
                min(255, max(0, round((g - (1 - a_) * 255) / a_))),
                min(255, max(0, round((b - (1 - a_) * 255) / a_))),
                round(a_ * 255),
            )
    return out


def _mask_to_image(mask):
    return Image.fromarray((mask * 255).astype('uint8'))


def flat_art(render):
    """The two-tone flat drawing the small sizes are made from."""
    import numpy as np

    k = np.array(render).astype(float)
    rgb, al = k[..., :3], k[..., 3]
    obj = al > 128
    h, w = obj.shape

    # the loop's gaps: background that no flood fill from the edge reaches
    bg = ~obj
    seen = np.zeros((h, w), bool)
    q = deque()
    for x in range(w):
        for y in (0, h - 1):
            if bg[y, x] and not seen[y, x]:
                seen[y, x] = True
                q.append((y, x))
    for y in range(h):
        for x in (0, w - 1):
            if bg[y, x] and not seen[y, x]:
                seen[y, x] = True
                q.append((y, x))
    while q:
        y, x = q.popleft()
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            ny, nx = y + dy, x + dx
            if 0 <= ny < h and 0 <= nx < w and bg[ny, nx] and not seen[ny, nx]:
                seen[ny, nx] = True
                q.append((ny, nx))
    holes = bg & ~seen

    lum = 0.2126 * rgb[..., 0] + 0.7152 * rgb[..., 1] + 0.0722 * rgb[..., 2]
    soft = np.array(_mask_to_image(lum / 255.0).filter(ImageFilter.GaussianBlur(8)))
    mid = float(np.median(soft[obj]))

    out = np.zeros_like(k)
    out[obj, :3] = FLAT_DARK
    out[obj & (soft >= mid), :3] = FLAT_LIGHT
    out[obj, 3] = 255

    # open the white gaps a little so they survive the downscale
    grown = _mask_to_image(holes)
    for _ in range(4):
        grown = grown.filter(ImageFilter.MaxFilter(3))
    out[np.array(grown) > 128, 3] = 0

    img = Image.fromarray(out.round().astype('uint8'), 'RGBA').filter(ImageFilter.SMOOTH)
    a = np.array(img)
    a[a[..., 3] < 70, 3] = 0
    img = Image.fromarray(a, 'RGBA')

    ys, xs = np.where(obj)
    cx, cy = (xs.min() + xs.max()) / 2, (ys.min() + ys.max()) / 2
    side = max(xs.max() - xs.min(), ys.max() - ys.min()) + 8
    return img, (cx - side / 2, cy - side / 2, cx + side / 2, cy + side / 2)


def sizes():
    render = keyed(Image.open(MASTER))
    flat, box = flat_art(render)
    made = {}
    for s in SMALL:
        made[s] = flat.resize((s, s), Image.LANCZOS, box=box)
    for s in LARGE:
        im = render.resize((s, s), Image.LANCZOS)
        if s > 256:  # the master is 256; the bigger ones need a little edge back
            im = im.filter(ImageFilter.UnsharpMask(radius=max(1, s / 128), percent=55, threshold=2))
        made[s] = im
    return made


def write_ico(made, path, entries=(16, 20, 24, 32, 48, 64, 128, 256)):
    blobs = []
    for s in entries:
        tmp = path.with_suffix(f'.{s}.png')
        made[s].save(tmp, 'PNG')
        blobs.append((s, tmp.read_bytes()))
        tmp.unlink()
    head = struct.pack('<HHH', 0, 1, len(blobs))
    offset = 6 + 16 * len(blobs)
    dirs = b''
    body = b''
    for s, data in blobs:
        dirs += struct.pack('<BBBBHHII', 0 if s == 256 else s, 0 if s == 256 else s, 0, 0, 1, 32, len(data), offset)
        offset += len(data)
        body += data
    path.write_bytes(head + dirs + body)


def tile(made, w, h, logo_share):
    """A Store tile: transparent, with the mark centred and scaled to fit."""
    img = Image.new('RGBA', (w, h), (0, 0, 0, 0))
    logo = made[512]
    side = int(min(w, h) * logo_share)
    small = logo.resize((side, side), Image.LANCZOS)
    img.alpha_composite(small, ((w - side) // 2, (h - side) // 2))
    return img


def main():
    made = sizes()
    made[1024].save(ROOT / 'build' / 'icon.png')
    write_ico(made, ROOT / 'build' / 'icon.ico')
    made[256].save(ROOT / 'packaging' / 'flatpak' / 'icon-256.png')

    appx = ROOT / 'build' / 'appx'
    appx.mkdir(exist_ok=True)
    tile(made, 44, 44, 0.78).save(appx / 'Square44x44Logo.png')
    tile(made, 150, 150, 0.66).save(appx / 'Square150x150Logo.png')
    tile(made, 310, 150, 0.60).save(appx / 'Wide310x150Logo.png')
    tile(made, 50, 50, 0.78).save(appx / 'StoreLogo.png')

    web = ROOT / 'website'
    write_ico(made, web / 'favicon.ico', entries=(16, 32, 48))
    for s in (32, 48, 180):
        made[s].save(web / f'icon-{s}.png')

    print('wrote build/icon.png, build/icon.ico, packaging/flatpak/icon-256.png,')
    print('      build/appx/*.png, website/favicon.ico, website/icon-32/48/180.png')


if __name__ == '__main__':
    main()
