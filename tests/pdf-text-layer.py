#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""The words a PDF's own text layer holds, read without a PDF reader.

A check that says "the saved page holds every word" should measure the file,
not the machine it runs on: two versions of one reader disagree about the same
file, and then the check is measuring the reader. This reads the page's own
content stream and maps each code through the font's own ToUnicode map, which
is the text layer itself: the codes the page draws, and the way back to the
characters. A code with no way back prints as a box, so a missing map fails the
check instead of passing it.

    python3 tests/pdf-text-layer.py file.pdf [page]

Page numbers start at 1. With no page, every page is read, in order.
"""

import re
import sys

import pikepdf


def codespace(font):
    """How wide a code is, from the font's encoding: 2 for Identity-H."""
    enc = font.get('/Encoding')
    if isinstance(enc, pikepdf.Name) and 'Identity' in str(enc):
        return 2
    if isinstance(enc, pikepdf.Dictionary):
        return 1
    return 2


def to_unicode(font):
    """code -> the characters it stands for, from the font's own map."""
    stream = font.get('/ToUnicode')
    if stream is None:
        return None
    data = bytes(stream.read_bytes()).decode('latin-1')
    table = {}
    for block in re.findall(r'beginbfchar(.*?)endbfchar', data, re.S):
        for code, text in re.findall(r'<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>', block):
            table[int(code, 16)] = ''.join(chr(int(text[i:i + 4], 16)) for i in range(0, len(text), 4))
    for block in re.findall(r'beginbfrange(.*?)endbfrange', data, re.S):
        for low, high, rest in re.findall(r'<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(\[[^\]]*\]|<[0-9A-Fa-f]+>)', block):
            lo, hi = int(low, 16), int(high, 16)
            if rest.startswith('['):
                targets = re.findall(r'<([0-9A-Fa-f]+)>', rest)
                for i, target in enumerate(targets):
                    if lo + i <= hi:
                        table[lo + i] = ''.join(chr(int(target[j:j + 4], 16)) for j in range(0, len(target), 4))
            else:
                start = int(rest[1:-1], 16)
                for i in range(hi - lo + 1):
                    table[lo + i] = chr(start + i)
    return table


def strings(data):
    """The string operands of a content stream, with the operator each is for."""
    i, out, operands = 0, [], []
    while i < len(data):
        c = data[i:i + 1]
        if c in b' \t\r\n':
            i += 1
        elif c == b'(':
            depth, j, buf = 1, i + 1, bytearray()
            while j < len(data) and depth:
                ch = data[j:j + 1]
                if ch == b'\\':
                    nxt = data[j + 1:j + 2]
                    buf += {b'n': b'\n', b'r': b'\r', b't': b'\t', b'b': b'\b', b'f': b'\f'}.get(nxt, nxt)
                    j += 2
                    continue
                if ch == b'(':
                    depth += 1
                elif ch == b')':
                    depth -= 1
                    if not depth:
                        break
                buf += ch
                j += 1
            operands.append(('string', bytes(buf)))
            i = j + 1
        elif c == b'<':
            j = data.index(b'>', i)
            raw = re.sub(rb'[^0-9A-Fa-f]', b'', data[i + 1:j])
            if len(raw) % 2:
                raw += b'0'
            operands.append(('string', bytes.fromhex(raw.decode())))
            i = j + 1
        elif c in b'[]':
            operands.append(('array' if c == b'[' else 'end', None))
            i += 1
        elif c == b'/':
            # a name runs from its slash to the next delimiter
            j = i + 1
            while j < len(data) and data[j:j + 1] not in b' \t\r\n[]<>/()':
                j += 1
            operands.append(('name', data[i + 1:j].decode('latin-1')))
            i = j
        else:
            j = i
            while j < len(data) and data[j:j + 1] not in b' \t\r\n[]<>/()':
                j += 1
            if j == i:
                j = i + 1
            token = data[i:j]
            if False:
                pass
            elif re.fullmatch(rb'[-+0-9.]+', token):
                operands.append(('number', token.decode('latin-1')))
            else:
                out.append((token.decode('latin-1'), operands))
                operands = []
            i = j
    return out


def page_text(page):
    resources = page.get('/Resources', {})
    fonts = {str(k): v for k, v in dict(resources.get('/Font', {})).items()} if resources is not None else {}
    contents = page.Contents
    if contents is None:
        return ''
    data = contents.read_bytes() if not isinstance(contents, pikepdf.Array) else b''.join(c.read_bytes() for c in contents)
    font, table, width = None, None, 2
    pieces = []
    for op, operands in strings(data):
        if op == 'Tf':
            name = next((v for k, v in operands if k == 'name'), None)
            if name is not None and ('/' + name) in fonts:
                font = fonts['/' + name]
                table = to_unicode(font)
                width = codespace(font)
        elif op == 'Tj':
            text = next((v for k, v in operands if k == 'string'), b'')
            pieces.append(decode(text, table, width))
        elif op == 'TJ':
            for kind, value in operands:
                if kind == 'string':
                    pieces.append(decode(value, table, width))
    return ''.join(pieces)


def decode(raw, table, width):
    if table is None:
        return '\ufffd' * max(1, len(raw) // width)
    out = []
    for i in range(0, len(raw) - width + 1, width):
        code = int.from_bytes(raw[i:i + width], 'big')
        out.append(table.get(code, '\ufffd'))
    return ''.join(out)


def main():
    path = sys.argv[1]
    pdf = pikepdf.open(path)
    pages = range(len(pdf.pages)) if len(sys.argv) < 3 else [int(sys.argv[2]) - 1]
    for i in pages:
        print(page_text(pdf.pages[i]))


if __name__ == '__main__':
    main()
