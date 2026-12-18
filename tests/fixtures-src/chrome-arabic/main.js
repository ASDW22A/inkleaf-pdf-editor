// Prints an Arabic page to PDF with Chromium itself, so the fixture carries a
// real browser's shaping and its own run order. Run with:
//   node tests/fixtures-src/chrome-arabic/make.mjs
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const HTML = `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8">
<style>
  body { font-family: 'DejaVu Sans', sans-serif; font-size: 18px; margin: 48px; }
  p { margin: 0 0 18px; }
  .justified { text-align: justify; }
</style></head><body>
<p>عقد إيجار شقة سكنية بين الطرفين.</p>
<p class="justified">هذا تقرير عن المشروع الجديد الذي بدأ العمل عليه في الشهر الماضي وما زال قائما حتى الآن، وقد كتبه الفريق للمراجعة النهائية.</p>
<p>Rent for the flat 2026 — عقد إيجار ٤٥</p>
</body></html>`;

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 900, height: 1200 });
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(HTML));
  const pdf = await win.webContents.printToPDF({ printBackground: true, pageSize: 'A4' });
  const out = path.join(__dirname, '../../fixtures/chrome-arabic.pdf');
  fs.writeFileSync(out, pdf);
  console.log('wrote', out, pdf.length, 'bytes; Chromium', process.versions.chrome);
  app.quit();
});
