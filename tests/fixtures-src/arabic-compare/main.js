// Prints two Arabic pages to PDF with Chromium itself, so the pair carries a
// real browser's shaping and its own run order (one glyph per text item, in
// visual left-to-right order). The two differ in a known way:
//
//   line 1  identical
//   line 2  the same sentence, once with harakat, once with a tatweel drawn
//           between the letters: the same words, so a reader sees no change
//   line 3  one word changed: المشروع -> البرنامج
//   line 4  one number changed: ١٢٥٠٠ -> ١٣٥٠٠
//   line 5  a line only in the first file (removed)
//   line 6  identical
//   line 7  a line only in the second file (added)
//   line 8  identical, Latin beside Arabic
//
//   node tests/fixtures-src/arabic-compare/make.mjs
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const page = (lines) => `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8">
<style>
  body { font-family: 'DejaVu Sans', sans-serif; font-size: 17px; margin: 56px; line-height: 2.1; }
  p { margin: 0 0 14px; }
</style></head><body>
${lines.map((l) => `<p>${l}</p>`).join('\n')}
</body></html>`;

const before = [
  'عقد إيجار شقة سكنية بين الطرفين.',
  'حُرِّر هذا العقد في مدينة القاهرة.',
  'هذا تقرير عن المشروع الجديد الذي بدأ العمل عليه.',
  'القيمة الإيجارية ١٢٥٠٠ جنيه مصري.',
  'المستأجر يدفع الضمان عند التوقيع.',
  'يبدأ سريان العقد من تاريخ التوقيع.',
  'Rent for the flat 2026 — عقد إيجار ٤٥',
];

const after = [
  'عقد إيجار شقة سكنية بين الطرفين.',
  'حـــرر هذا العقد في مدينة القاهرة.',
  'هذا تقرير عن البرنامج الجديد الذي بدأ العمل عليه.',
  'القيمة الإيجارية ١٣٥٠٠ جنيه مصري.',
  'يبدأ سريان العقد من تاريخ التوقيع.',
  'تم تسليم المفتاح للمستأجر في موعده.',
  'Rent for the flat 2026 — عقد إيجار ٤٥',
];

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 900, height: 1200 });
  for (const [name, lines] of [['before', before], ['after', after]]) {
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page(lines)));
    const pdf = await win.webContents.printToPDF({ printBackground: true, pageSize: 'A4' });
    const out = path.join(__dirname, '../../fixtures', `arabic-compare-${name}.pdf`);
    fs.writeFileSync(out, pdf);
    console.log('wrote', out, pdf.length, 'bytes; Chromium', process.versions.chrome);
  }
  app.quit();
});
