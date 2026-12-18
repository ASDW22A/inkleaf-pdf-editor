# SPDX-License-Identifier: GPL-3.0-or-later
"""Builds the PDFs tests/font-weight.mjs uses.

Run with: python3 tests/make_font_fixtures.py

Needs reportlab and fonttools (both only for building the fixtures; the test
itself needs neither).
"""
from pathlib import Path
import tempfile
import zlib

from reportlab.lib.pagesizes import A4
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas
from fontTools.ttLib import TTFont as FTFont

out = Path(__file__).parent / "fixtures"
out.mkdir(exist_ok=True)

LIB = Path("/usr/share/fonts/truetype/liberation")
CJK = Path("/usr/share/fonts/truetype/droid/DroidSansFallbackFull.ttf")

pdfmetrics.registerFont(TTFont("LibSerif", str(LIB / "LiberationSerif-Regular.ttf")))
pdfmetrics.registerFont(TTFont("LibSerif-Bold", str(LIB / "LiberationSerif-Bold.ttf")))


def mystery_bold():
    """Liberation Serif Bold with a name that says nothing about weight.

    The outlines, the OS/2 table and head.macStyle are untouched: only the
    name records change, so a PDF made with it has a bold font whose name is
    no evidence of boldness.
    """
    path = Path(tempfile.mkdtemp()) / "mystery-bold.ttf"
    font = FTFont(str(LIB / "LiberationSerif-Bold.ttf"))
    name = font["name"]
    for record in name.names:
        if record.nameID in (1, 3, 4, 6, 16, 17):
            text = "Mystery" if record.nameID in (1, 6, 16) else "Mystery Regular"
            record.string = text.encode(record.getEncoding())
    font.save(str(path))
    return path


def four_pages(path, bold_font):
    """Four pages of prose: five regular lines and two bold ones on page 1."""
    c = canvas.Canvas(str(path), pagesize=A4)
    c.setTitle("Inkleaf font weight fixture")
    lines = [
        ("LibSerif", "The hotel keeps a small library of maps."),
        (bold_font, "Guest registration form"),
        ("LibSerif", "Room 304, three nights, paid in advance."),
        ("LibSerif", "Breakfast is served from seven until ten."),
        (bold_font, "Total due: 18,450 rupees"),
        ("LibSerif", "Thank you for staying with us."),
        ("LibSerif", "Aurora House, 12 Mill Lane"),
    ]
    for page in range(4):
        y = 760
        for font, text in lines:
            c.setFont(font, 12)
            c.drawString(72, y, text if page == 0 else f"{text} ({page + 1})")
            y -= 24
        if page:
            c.setFont(bold_font, 12)
            c.drawString(72, y - 24, f"Page {page + 1} heading")
        c.showPage()
    c.save()


# --- non-embedded fonts, written by hand -------------------------------------

def simple_pdf(path, fonts, lines):
    """A one-page PDF drawing `lines` in `fonts`, none of them embedded.

    `fonts` maps a resource name to a BaseFont name; `lines` is a list of
    (resource name, text).
    """
    content = ["BT"]
    y = 760
    for res, text in lines:
        content.append(f"/{res} 12 Tf 1 0 0 1 72 {y} Tm ({text}) Tj")
        y -= 26
    content.append("ET")
    stream = "\n".join(content).encode("latin-1")
    compressed = zlib.compress(stream)

    objects = []
    objects.append(b"<< /Type /Catalog /Pages 2 0 R >>")
    objects.append(b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
    objects.append(
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] "
        b"/Resources << /Font << " + b" ".join(
            f"/{res} {5 + i} 0 R".encode() for i, res in enumerate(fonts)
        ) + b" >> >> /Contents 4 0 R >>"
    )
    objects.append(
        b"<< /Length " + str(len(compressed)).encode() + b" /Filter /FlateDecode >>\nstream\n"
        + compressed + b"\nendstream"
    )
    for base in fonts.values():
        objects.append(
            b"<< /Type /Font /Subtype /Type1 /BaseFont /" + base.encode()
            + b" /Encoding /WinAnsiEncoding >>"
        )

    pdf = bytearray(b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n")
    offsets = []
    for i, body in enumerate(objects, start=1):
        offsets.append(len(pdf))
        pdf += f"{i} 0 obj\n".encode() + body + b"\nendobj\n"
    xref = len(pdf)
    pdf += f"xref\n0 {len(objects) + 1}\n".encode()
    pdf += b"0000000000 65535 f \n"
    for off in offsets:
        pdf += f"{off:010d} 00000 n \n".encode()
    pdf += (
        f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    ).encode()
    Path(path).write_bytes(bytes(pdf))


def nimbus(path):
    simple_pdf(
        path,
        {"F1": "Arial-BoldMT", "F2": "ArialMT", "F3": "NimbusRomNo9L-Medi"},
        [
            ("F1", "A bold Arial line"),
            ("F2", "A regular Arial line"),
            ("F3", "A bold Nimbus line"),
            ("F1", "Another bold Arial line"),
        ],
    )


def cjk_cid(path):
    """Two pages of CJK in a Type0 font that is not embedded (a CID font)."""
    pdfmetrics.registerFont(UnicodeCIDFont("HeiseiMin-W3"))
    c = canvas.Canvas(str(path), pagesize=A4)
    for lines in (
        ["\u4e0a\u6d77\u5e02\u6d66\u4e1c\u65b0\u533a\u7684\u5730\u56fe", "\u6771\u4eac\u90fd\u306e\u5730\u56fe\u3092\u898b\u307e\u3059"],
        ["\u65e5\u672c\u8a9e\u306e\u30c6\u30ad\u30b9\u30c8", "\u4e2d\u6587\u6587\u672c\u6d4b\u8bd5"],
    ):
        c.setFont("HeiseiMin-W3", 14)
        y = 760
        for text in lines:
            c.drawString(72, y, text)
            y -= 40
        c.showPage()
    c.save()


four_pages(out / "font-pages.pdf", "LibSerif-Bold")

mystery = mystery_bold()
pdfmetrics.registerFont(TTFont("MysteryBold", str(mystery)))
four_pages(out / "font-mystery.pdf", "MysteryBold")

nimbus(out / "font-nimbus.pdf")
cjk_cid(out / "font-cjk-cid.pdf")
print("wrote font-pages.pdf, font-mystery.pdf, font-nimbus.pdf, font-cjk-cid.pdf")
print("run tests/make_cjk_fixture.mjs for font-cjk-embedded.pdf")
