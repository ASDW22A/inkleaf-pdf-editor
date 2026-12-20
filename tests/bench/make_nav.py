"""A 500-page PDF for timing page-to-page navigation: real text on every page,
a photo on every third page, a table on every fifth and a drawn chart on every
seventh, so a page costs what an ordinary page of a long document costs.

    python3 tests/bench/make_nav.py [pages] [out]
"""
from pathlib import Path
import io, random, sys
from PIL import Image
from reportlab.lib.pagesizes import A4
from reportlab.lib.utils import ImageReader
from reportlab.pdfgen import canvas

pages = int(sys.argv[1]) if len(sys.argv) > 1 else 500
out = Path(sys.argv[2]) if len(sys.argv) > 2 else Path(__file__).parent / "nav.pdf"

random.seed(11)
words = ("guest room night rate invoice breakfast suite deluxe tariff checkout arrival "
         "booking payment balance service laundry minibar housekeeping concierge receipt "
         "deposit refund occupancy season reservation airport transfer").split()

img = Image.effect_noise((900, 600), 60).convert("RGB")
buf = io.BytesIO(); img.save(buf, "JPEG", quality=80); buf.seek(0)
photo = ImageReader(buf)

c = canvas.Canvas(str(out), pagesize=A4)
c.setTitle("Long document, 500 pages")
for p in range(pages):
    c.setFont("Helvetica-Bold", 16)
    c.drawString(60, 790, f"Hotel Aurora — monthly statement, page {p + 1}")
    c.setFont("Helvetica", 8.5)
    c.drawString(60, 776, f"Account 0042-{p:04d}   issued 2026-12-{(p % 28) + 1:02d}   terms net 30")
    c.setStrokeColorRGB(0.8, 0.8, 0.8)
    c.line(60, 770, 535, 770)

    c.setFont("Times-Roman", 10.5)
    y = 745
    while y > 380:
        c.drawString(60, y, " ".join(random.choice(words) for _ in range(14)))
        y -= 13

    if p % 3 == 0:
        c.drawImage(photo, 315, 210, 220, 147)

    if p % 5 == 0:
        # a small table, the sort of thing a statement page carries
        c.setFont("Helvetica-Bold", 9)
        c.drawString(60, 350, "Item")
        c.drawString(300, 350, "Qty")
        c.drawRightString(535, 350, "Amount")
        c.setFont("Helvetica", 9)
        for r in range(9):
            ry = 336 - r * 14
            c.drawString(60, ry, " ".join(random.choice(words) for _ in range(3)))
            c.drawRightString(320, ry, str(random.randint(1, 9)))
            c.drawRightString(535, ry, f"{random.randint(50, 4000) / 7:.2f}")

    if p % 7 == 0:
        # a drawn chart: lines and bars, no images
        c.setStrokeColorRGB(0.2, 0.3, 0.6)
        c.setFillColorRGB(0.75, 0.82, 0.95)
        base = 180
        for b in range(18):
            h = random.randint(10, 90)
            c.rect(70 + b * 25, base, 16, h, stroke=1, fill=1)
        c.setStrokeColorRGB(0.1, 0.1, 0.1)
        c.line(60, base, 535, base)

    c.setFont("Times-Italic", 8)
    c.drawString(60, 60, "Hotel Aurora, 12 Corniche Road — this page is part of a long statement.")
    c.drawRightString(535, 60, f"{p + 1} / {pages}")
    c.showPage()
c.save()
print(out, out.stat().st_size // 1024, "KB")
