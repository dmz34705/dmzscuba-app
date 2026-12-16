const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const { loadSourceModule } = require('./lib/load-source-module.cjs');
const { fixture, trip } = require('./verify-trip-report.cjs');
const root = path.resolve(__dirname, '../src');
const { buildTripReportHtml } = loadSourceModule(path.join(root, 'features/diveLog/tripReport.js'), root);
const output = path.resolve(process.argv[2] || 'output/pdf/trip-report-preview.pdf');
(async () => {
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const bundles = fixture(process.env.STRESS ? 30 : 8);
  if (process.env.STRESS) bundles[0].dive.notes = 'Long dive notes with every detail preserved. '.repeat(400) + '\n'.repeat(20) + 'FINAL NOTE MARKER';
  const html = buildTripReportHtml(trip, bundles, { generatedAt: new Date('2026-12-13T12:00:00Z') });
  fs.writeFileSync(output.replace(/\.pdf$/, '.html'), html);
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}) });
  try {
    const page = await browser.newPage({ viewport: { width: 816, height: 1056 }, deviceScaleFactor: 1 });
    await page.setContent(html, { waitUntil: 'load' });
    const layout = await page.evaluate(() => Array.from(document.querySelectorAll('.pdf-page')).map((p, i) => ({ page: i + 1,
      overflow: p.querySelector('main').getBoundingClientRect().bottom > p.querySelector('.page-foot').getBoundingClientRect().top,
      horizontalOverflow: p.scrollWidth > p.clientWidth,
    })));
    if (layout.some(p => p.overflow || p.horizontalOverflow)) throw new Error(JSON.stringify(layout));
    if (process.env.STRESS && !await page.getByText('FINAL NOTE MARKER', { exact: false }).count()) throw new Error('Long notes were lost.');
    await page.pdf({ path: output, printBackground: true, preferCSSPageSize: true });
    await page.locator('.pdf-page').first().screenshot({ path: output.replace(/\.pdf$/, '-cover.png') });
    await page.locator('.pdf-page').nth(2).screenshot({ path: output.replace(/\.pdf$/, '-details.png') });
    console.log(`Verified ${layout.length} pages without overflow: ${output}`);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
