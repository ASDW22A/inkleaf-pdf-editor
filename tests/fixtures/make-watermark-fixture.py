"""A six-page fixture for the watermark window: plain pages, one landscape,
one with a picture on it, and a logo to use as a picture watermark."""

from reportlab.pdfgen import canvas
from reportlab.lib.pagesizes import A4, landscape
from PIL import Image, ImageDraw

OUT = '/tmp/wm-fixture.pdf'
LOGO = '/tmp/wm-logo.png'

# --- the logo -----------------------------------------------------------------
img = Image.new('RGBA', (480, 480), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
d.ellipse((20, 20, 460, 460), outline=(20, 60, 120, 255), width=18)
d.ellipse((70, 70, 410, 410), outline=(20, 60, 120, 255), width=6)
d.polygon([(240, 130), (330, 320), (150, 320)], fill=(20, 60, 120, 210))
d.rectangle((200, 250, 280, 262), fill=(255, 255, 255, 255))
img.save(LOGO)

# --- the document -------------------------------------------------------------
c = canvas.Canvas(OUT, pagesize=A4)
w, h = A4

for n in range(1, 5):
    c.setFont('Helvetica-Bold', 22)
    c.drawString(60, h - 90, f'Quarterly report — page {n}')
    c.setFont('Helvetica', 11)
    y = h - 130
    for i in range(14):
        c.drawString(60, y, 'Cost centre 4410 · operations · reviewed and signed off by the finance team.')
        y -= 20
    c.setStrokeColorRGB(0.8, 0.8, 0.8)
    c.line(60, y + 10, w - 60, y + 10)
    c.setFont('Helvetica', 9)
    c.drawString(60, 50, f'Inkleaf fixture · sheet {n} of 6')
    c.showPage()

# a landscape page
c.setPageSize(landscape(A4))
lw, lh = landscape(A4)
c.setFont('Helvetica-Bold', 22)
c.drawString(60, lh - 90, 'Wide table — page 5')
c.setFont('Helvetica', 10)
for i in range(10):
    c.drawString(60, lh - 130 - i * 22, f'Row {i + 1}: 1,240 · 3,310 · 980 · 12,005 · approved')
c.showPage()

# a page with a picture on it, to see a background behind something solid
c.setPageSize(A4)
c.drawImage(LOGO, 120, 300, 300, 300, mask='auto')
c.setFont('Helvetica-Bold', 18)
c.drawString(60, h - 90, 'Picture page — page 6')
c.showPage()
c.save()
print('wrote', OUT, 'and', LOGO)
