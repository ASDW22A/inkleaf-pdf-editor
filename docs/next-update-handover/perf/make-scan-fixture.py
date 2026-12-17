# The scan fixture the 300 MB measurement used: a couple of hundred pages, each
# one its own 300 dpi JPEG, so the pages carry the bytes and a reader only ever
# loads the pages it draws. Run with the pikepdf/Pillow environment the test
# suite uses:
#
#   python3 make-scan-fixture.py            # writes /tmp/perf-scan-200.pdf, 212 MB
#
# Both files below are what the write-up measured. The padded one is the file
# that produced the original 2.3 s number, and it is also the file that made
# pdf.js crawl, because 300 MB of junk sits between the trailer and the end.

import io
import os
import random

import pikepdf
from PIL import Image, ImageDraw, ImageFont

PAGES = 200
W, H = 2480, 3508  # A4 at 300 dpi


def one_page_jpeg() -> bytes:
    """Paper grain plus ink, so the JPEG carries about a megabyte like a scan."""
    img = Image.new('RGB', (W, H), (238, 234, 226))
    px = img.load()
    random.seed(7)
    for _ in range(60000):
        x, y = random.randrange(W), random.randrange(H)
        px[x, y] = (225, 221, 213)
    draw = ImageDraw.Draw(img)
    try:
        font = ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf', 46)
    except Exception:
        font = ImageFont.load_default()
    for i in range(45):
        draw.text((180, 300 + i * 62),
                  'Invoice line %d   Room 304   Breakfast   14,000   Total 351,000' % i,
                  fill=(30, 30, 30), font=font)
    buf = io.BytesIO()
    img.save(buf, 'JPEG', quality=85)
    return buf.getvalue()


def scan(path: str = '/tmp/perf-scan-200.pdf') -> None:
    jpeg = one_page_jpeg()
    pdf = pikepdf.new()
    for _ in range(PAGES):
        im = pikepdf.Stream(pdf, jpeg)
        im.Type = pikepdf.Name.XObject
        im.Subtype = pikepdf.Name.Image
        im.Width = W
        im.Height = H
        im.ColorSpace = pikepdf.Name.DeviceRGB
        im.BitsPerComponent = 8
        im.Filter = pikepdf.Name.DCTDecode
        im = pdf.make_indirect(im)
        content = b'q 535 0 0 757 30 42 cm /Im0 Do Q'
        pdf.pages.append(pikepdf.Page(pikepdf.Dictionary(
            Type=pikepdf.Name.Page, MediaBox=[0, 0, 595, 842],
            Resources=pikepdf.Dictionary(XObject=pikepdf.Dictionary(Im0=im)),
            Contents=pdf.make_stream(content))))
    # compress_streams off: the JPEGs are already compressed, and the point is a
    # file whose bytes are really there
    pdf.save(path, compress_streams=False)
    print('%s: %.0f MB, %d pages' % (path, os.path.getsize(path) / 1e6, PAGES))


def padded(base: str, path: str = '/tmp/perf-big-300.pdf', megabytes: int = 300) -> None:
    """The original probe: a small document with megabytes of nothing appended."""
    with open(base, 'rb') as src, open(path, 'wb') as out:
        out.write(src.read())
        out.write(b'\0' * (megabytes * 1024 * 1024))
    print('%s: %.0f MB (document plus padding)' % (path, os.path.getsize(path) / 1e6))


if __name__ == '__main__':
    scan()
