// A file with a signature field that carries a value: what the app reads when
// it says a PDF is digitally signed. It is not a cryptographic signature and
// nothing verifies it - the point is the field and its /V, which is what
// countSignatures (src/renderer/pdf-clean.ts) looks for.
//
//   node tests/fixtures-src/signed/make.mjs

import { PDFDocument, PDFName, PDFDict, PDFArray, PDFString } from 'pdf-lib';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const source = path.join(root, 'tests/fixtures/sample.pdf');
const target = path.join(root, 'tests/fixtures/signed.pdf');

const pdf = await PDFDocument.load(fs.readFileSync(source));
const ctx = pdf.context;

const sig = ctx.obj({
  Type: 'Sig',
  Filter: 'Adobe.PPKLite',
  SubFilter: 'adbe.pkcs7.detached',
  Name: 'Meera Iyer',
  Reason: 'Approved',
  M: PDFString.of("D:20260101120000+02'00'"),
  ByteRange: [0, 1000, 1200, 2000],
  Contents: PDFString.of('not a real signature'),
});
const sigRef = ctx.register(sig);

const field = ctx.obj({
  FT: 'Sig',
  T: PDFString.of('Signature1'),
  V: sigRef,
  Ff: 0,
  Rect: [72, 72, 272, 122],
  Type: 'Annot',
  Subtype: 'Widget',
  P: pdf.getPage(0).ref,
  F: 4,
});
const fieldRef = ctx.register(field);

const page = pdf.getPage(0);
const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
if (annots) annots.push(fieldRef);
else page.node.set(PDFName.of('Annots'), ctx.obj([fieldRef]));

let acro = pdf.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict);
if (!acro) {
  acro = ctx.obj({ Fields: [fieldRef] });
  pdf.catalog.set(PDFName.of('AcroForm'), acro);
} else {
  const fields = acro.lookupMaybe(PDFName.of('Fields'), PDFArray);
  if (fields) fields.push(fieldRef);
  else acro.set(PDFName.of('Fields'), ctx.obj([fieldRef]));
}

fs.writeFileSync(target, await pdf.save());
console.log(`wrote ${target}`);
