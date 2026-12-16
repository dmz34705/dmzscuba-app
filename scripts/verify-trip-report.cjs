const assert = require('node:assert/strict');
const path = require('node:path');
const { loadSourceModule } = require('./lib/load-source-module.cjs');
const root = path.resolve(__dirname, '../src');
const { buildTripReportHtml, tripReportFileName } = loadSourceModule(path.join(root, 'features/diveLog/tripReport.js'), root);
const { normalizeDive, normalizeComputerLog } = loadSourceModule(path.join(root, 'lib/diveLog/schema.js'), root);

function fixture(count = 8) {
  return Array.from({ length: count }, (_, i) => {
    const log = normalizeComputerLog({ id: `log-${i}`, gas: { mixes: [{ o2: .32, he: 0, label: 'EAN32' }] }, device: { vendor: 'Shearwater', product: 'Perdix 2', serial: 'PRIVATE-SERIAL' },
      profile: { samples: [{ t: 0, depth: 0 }, { t: 120, depth: 24 }, { t: 2600, depth: 16 }, { t: 3100, depth: 5 }, { t: 3300, depth: 0 }] } });
    return { dive: normalizeDive({ id: `dive-${i}`, primaryLogId: log.id, logIds: [log.id], number: 101 + i,
      startTime: new Date(2026, 11, 1 + Math.floor(i / 2), 9 + (i % 2) * 3).toISOString(), durationSeconds: 3300,
      site: { name: i % 2 ? 'Santa Rosa Wall' : 'Palancar Gardens', location: 'Cozumel', country: 'Mexico', latitude: 20.3, longitude: -87.04 },
      operator: 'Island Divers', buddies: ['Alex', 'Sam'], water: { maxDepthMeters: 24, avgDepthMeters: 16, tempMinC: 26, tempMaxC: 28, visibilityMeters: 25, type: 'salt' },
      gas: { mixes: [{ o2: .32, he: 0, label: 'EAN32' }], tanks: [{ volumeLiters: 11.1, workPressureBar: 207, startBar: 205, endBar: 65 }] },
      gear: { exposureSuit: '3 mm wetsuit', weightKg: 4, notes: 'Camera tray and reef hook.' }, rating: 5, types: ['boat', 'drift'],
      notes: 'A gentle drift over the reef. Spotted a hawksbill turtle, two eagle rays and a school of blue tang.\nClear water and an easy pickup at the surface.',
    }), logs: [log] };
  });
}

const trip = { name: 'Cozumel Reef Week' };
const bundles = fixture();
const snapshot = JSON.stringify(bundles);
const html = buildTripReportHtml(trip, bundles.slice().reverse());
assert.match(html, /7h 20m/);
assert.match(html, /Day 4/);
assert.match(html, /EAN32/);
assert.match(html, /205 bar → 65 bar/);
assert.match(html, /hawksbill turtle/);
assert.match(html, /Shearwater Perdix 2/);
assert.doesNotMatch(html, /PRIVATE-SERIAL/);
assert.match(html, /<polyline/);
assert.ok(html.indexOf('Dive #101 ·') < html.indexOf('Dive #108 ·'));
assert.equal(JSON.stringify(bundles), snapshot, 'Export never edits the logbook.');
const imperial = buildTripReportHtml(trip, bundles, { units: { depthUnit: 'ft', temperatureUnit: 'F', pressureUnit: 'psi', gasVolumeUnit: 'ft³', weightUnit: 'lb' } });
assert.match(imperial, /79 ft/);
assert.match(imperial, /79°F/);
assert.match(imperial, /2973 psi/);
const unsafe = fixture(1);
unsafe[0].dive.site.name = '<script>alert("site")</script>';
unsafe[0].dive.notes = '<img src=x onerror=alert(1)>';
const escaped = buildTripReportHtml({ name: '<Trip & Friends>' }, unsafe);
assert.match(escaped, /&lt;Trip &amp; Friends&gt;/);
assert.doesNotMatch(escaped, /<script>alert|<img src=x/);
const manual = [{ dive: normalizeDive({ startTime: '2026-12-01T12:00:00Z', notes: 'Manual record' }), logs: [] }];
assert.match(buildTripReportHtml(trip, manual), /Manual record/);
assert.doesNotMatch(buildTripReportHtml(trip, manual), /<polyline|NaN|undefined/);
assert.throws(() => buildTripReportHtml(trip, [{ dive: { deletedAt: 'today' } }]), /no dives/);
assert.equal(tripReportFileName({ name: '../../Cozumél <&>' }), 'dmz-scuba-cozumel-trip-report.pdf');
console.log('Trip report checks passed: totals, ordering, units, full notes, manual dives, HTML escaping and read-only export.');
module.exports = { fixture, trip };
