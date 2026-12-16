const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const babel = require('@babel/core');

const filename = path.resolve(__dirname, '../src/features/diveLog/shareTripReport.js');
const { code } = babel.transformSync(fs.readFileSync(filename, 'utf8'), {
  babelrc: false, filename, plugins: ['@babel/plugin-transform-modules-commonjs'],
});

async function checkSharing({ linked = true, copyFails = false } = {}) {
  const events = [];
  let finishCopy;
  const copyFinished = new Promise((resolve, reject) => { finishCopy = () => copyFails ? reject(new Error('Copy failed')) : resolve(); });
  let signalCopyStarted;
  const copyStarted = new Promise(resolve => { signalCopyStarted = resolve; });
  class File {
    constructor(...parts) { this.uri = parts.join('/'); }
    async copy(destination, options) {
      assert.equal(options.overwrite, true);
      assert.equal(destination.uri, 'file:///cache/trip-report.pdf');
      events.push('copy started');
      signalCopyStarted();
      await copyFinished;
      events.push('copy finished');
    }
  }
  const mocks = {
    './tripReport': { buildTripReportHtml: () => '<html>Report</html>', tripReportFileName: () => 'trip-report.pdf' },
    'react-native': { Platform: { OS: 'ios' } },
    'expo-print': { printToFileAsync: async () => { events.push('print'); return { uri: 'file:///printed.pdf', numberOfPages: 3 }; } },
    'expo-sharing': { isAvailableAsync: async () => true, shareAsync: async (uri, options) => {
      assert.ok(events.includes('copy finished'), 'Sharing must wait until the PDF copy is readable.');
      assert.equal(uri, 'file:///cache/trip-report.pdf');
      assert.equal(options.mimeType, 'application/pdf');
      events.push('share');
    } },
    'expo-file-system': { File, Paths: { cache: 'file:///cache' } },
    '../../../modules/linked-pdf': { renderLinkedPdf: async () => linked ? { uri: 'file:///linked.pdf', numberOfPages: 3 } : null },
  };
  const exports = {};
  vm.runInNewContext(code, { exports, console, require: id => {
    assert.ok(mocks[id], `Unexpected dependency ${id}`);
    return mocks[id];
  } }, { filename });
  const result = exports.shareTripReport({ name: 'Test trip' }, []);
  // Attach a rejection handler before explicitly failing the asynchronous copy.
  const outcome = result.then(value => ({ value }), error => ({ error }));
  await copyStarted;
  assert.ok(!events.includes('share'), 'A pending copy must not open the share sheet.');
  finishCopy();
  const settled = await outcome;
  if (copyFails) {
    assert.equal(settled.error.message, 'Copy failed');
    assert.ok(!events.includes('share'), 'A failed copy must not share a missing file.');
  } else {
    assert.equal(settled.value.numberOfPages, 3);
    assert.equal(events.at(-1), 'share');
  }
  assert.equal(events.includes('print'), !linked);
}

(async () => {
  await checkSharing();
  await checkSharing({ linked: false });
  await checkSharing({ copyFails: true });
  console.log('Trip report sharing checks passed: waits for the file copy, supports both PDF renderers, and propagates copy failures.');
})().catch(error => { console.error(error); process.exitCode = 1; });
