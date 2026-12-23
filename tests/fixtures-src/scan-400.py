# SPDX-License-Identifier: GPL-3.0-or-later
"""A 400 dpi scan of a 4x6 print, stored the way a scanner stores one: a JPEG.

Why this fixture exists: scan.pdf is a 200 dpi page stored losslessly, and it is
already smaller than any JPEG of it, so no compression level can improve it -
correctly. This one has pixels to spare, so every level really does cut it down:
300 dpi (1200 x 1800), 200 dpi (800 x 1200), 150 dpi (600 x 900). It is what a
"the settings make smaller files" test needs.

    python3 tests/fixtures-src/scan-400.py
"""
import io
import os
import random

from PIL import Image, ImageDraw, ImageFilter, ImageFont
from reportlab.lib.units import inch
from reportlab.pdfgen import canvas

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "fixtures", "scan-400.pdf")

DPI = 400
W, H = int(4 * DPI), int(6 * DPI)  # a 4x6 print
random.seed(400)


def page():
    img = Image.new("L", (W, H), 246)
    d = ImageDraw.Draw(img)
    font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf", 60)
    small = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSerif.ttf", 38)
    d.rectangle([40, 40, W - 40, H - 40], outline=180, width=6)
    for i, line in enumerate(["Grand Hotel Aurora", "Booking reference 58213", "Guest: Rohan Verma", "Check-in Monday"]):
        d.text((110, 260 + i * 150), line, fill=30, font=font if i == 0 else small)
    # a soft photographic wash, then grain: what a scanner adds and what makes
    # a lossless copy of a scan so much bigger than a JPEG of it
    wash = Image.linear_gradient("L").resize((W, H)).point(lambda v: 210 + v // 8)
    img = Image.blend(img, wash, 0.25)
    px = img.load()
    for y in range(0, H, 2):
        for x in range(0, W, 2):
            n = random.randint(-14, 14)
            for dy in (0, 1):
                for dx in (0, 1):
                    if x + dx < W and y + dy < H:
                        px[x + dx, y + dy] = max(0, min(255, px[x + dx, y + dy] + n))
    return img.filter(ImageFilter.GaussianBlur(0.4))


img = page()
buf = io.BytesIO()
img.convert("RGB").save(buf, "JPEG", quality=92)
buf.seek(0)

jpg = os.path.join(HERE, "..", "fixtures", "_scan-400.jpg")
with open(jpg, "wb") as f:
    f.write(buf.getvalue())
c = canvas.Canvas(OUT, pagesize=(4 * inch, 6 * inch))
c.drawImage(jpg, 0, 0, width=4 * inch, height=6 * inch)
c.showPage()
c.save()
os.unlink(jpg)
print(OUT, os.path.getsize(OUT), "bytes")
