const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const vm = require('node:vm');
const babel = require('@babel/core');
const { loadSourceModule } = require('./lib/load-source-module.cjs');
const root = path.resolve(__dirname, '../src');
const load = (name) => loadSourceModule(path.join(root, name), root);
const day = load('lib/locationLog/diveDay.js');
const fixes = load('lib/locationLog/diveLocations.js');
const schema = load('lib/diveLog/schema.js');
const mapping = load('features/diveComputerDownload/computerLogFromDownload.js');
const matching = load('features/siteDives/siteMatch.js');
const suggestions = load('lib/locationLog/suggestions.js');
const fakeLocation = { Accuracy: { Balanced: 3, High: 4, Highest: 5 }, ActivityType: { Other: 1 } };
const now = Date.now();
assert.equal(day.activeDiveDay(null, now), null);
for (const hours of day.DIVE_DAY_DURATIONS) {
  const session = day.createDiveDay('balanced', hours, now);
  assert.equal(day.activeDiveDay(session, now + hours * 3600000), null);
  assert.equal(day.activeDiveDay(session, now + 1), session);
}
assert.throws(() => day.createDiveDay('bogus', 8));
assert.throws(() => day.createDiveDay('balanced', 48));
assert.deepEqual([day.locationTrackingOptions(fakeLocation).accuracy, day.locationTrackingOptions(fakeLocation).distanceInterval,
  day.locationTrackingOptions(fakeLocation).timeInterval], [3, 250, 1200000], 'Original baseline remains unchanged.');
assert.equal(day.locationTrackingOptions(fakeLocation, day.createDiveDay()).distanceInterval, 25);
assert.equal(day.locationTrackingOptions(fakeLocation, day.createDiveDay('detailed')).accuracy, 5);
assert.equal(fixes.normalizeFix({ latitude: 91, longitude: 1 }), null);
assert.equal(fixes.normalizeFix({ latitude: null, longitude: 1 }), null);
assert.equal(fixes.normalizeFix({ latitude: 0, longitude: 0 }).latitude, 0);
const dive = { id: 'd1', startTime: new Date(now).toISOString(), durationSeconds: 3600, logIds: ['l1'], site: {} };
const point = (offset, lat = 20.3, accuracy = 15) => ({ t: now + offset * 60000, lat, lon: -87.03, accuracyMeters: accuracy });
const endpoints = fixes.phoneDiveEndpoints([point(-1), point(59, 20.31), point(30, 20.4, 1)], dive);
assert.equal(endpoints.entry.latitude, 20.3);
assert.equal(endpoints.exit.latitude, 20.31);
assert.equal(fixes.phoneDiveEndpoints([point(30)], dive).entry, null, 'Mid-dive boat position is not entry.');
assert.equal(fixes.phoneDiveEndpoints([point(-1, 20.3, 400)], dive).entry, null);
assert.equal(fixes.phoneDiveEndpoints([point(-1)], { ...dive, durationSeconds: 60 }).exit, null, 'One observation cannot fabricate two endpoints.');
const computer = { latitude: 20.32, longitude: -87.04 };
const log = schema.createComputerLog(mapping.computerLogFromDownload({ location: computer, entryLocation: computer,
  exitLocation: { latitude: 20.35, longitude: -87.05 } }));
assert.equal(log.locations.computer.latitude, 20.32, 'Existing native bridge GPS is no longer dropped.');
assert.equal(log.locations.exit.latitude, 20.35);
assert.equal(mapping.computerLogFromDownload({ location: computer }).locations.exit, null);
const surfaced = schema.surfaceLogOntoDive(schema.createDive({ locations: endpoints, site: { name: 'My chosen site', latitude: 10, longitude: 20 } }), log);
assert.equal(surfaced.site.latitude, 10, 'User location survives GPS import.');
assert.equal(surfaced.locations.entry.source, 'computer');
assert.equal(surfaced.locations.exit.latitude, 20.35);
const backup = load('lib/diveLog/exports.js');
assert.equal(backup.parseJsonBackup(backup.createJsonBackup({ dives: [surfaced], logs: [log] })).dives[0].locations.exit.latitude, 20.35);
const reef = { id: 'a', name: 'Reef A', latitude: 20.3, longitude: -87.03 };
const next = { ...reef, id: 'b', name: 'Reef B', latitude: 20.31 };
const mid = { latitude: 20.305, longitude: -87.03 };
const matchSite = (p, d) => matching.matchDiveSite(p, d, { sites: [reef, next] });
const territory = matchSite(mid, dive);
assert.equal(territory.reason, 'territory', 'Gap between old 400 m circles now belongs to a bounded cell.');
assert.equal(territory.confidence, 'medium');
assert.equal(matching.verificationFor(dive, { ...territory, distanceMeters: 450 }, { distanceMs: 0 }).status, 'linked', 'Inferred area alone cannot verify a dive.');
assert.equal(territory.alternatives.length, 1, 'Border ambiguity offers the other site.');
assert.equal(matchSite({ ...mid, latitude: 20.306 }, dive).site.id, 'b');
assert.equal(matchSite({ latitude: 21, longitude: -87.03 }, dive), null, 'Outer limit prevents distant false assignments.');
assert.equal(matching.matchDiveSite(mid, dive, { sites: [reef] }), null, 'An isolated site retains its radius.');
const [retroactive] = suggestions.buildSiteLinkSuggestions([{ ...dive, site: mid }], [], matchSite);
assert.equal(retroactive.match.reason, 'territory');
assert.equal(suggestions.buildSiteLinkSuggestions([{ ...dive, site: { ...mid, siteId: 'chosen' } }], [], matchSite).length, 0);
assert.equal(suggestions.buildSiteLinkSuggestions([{ ...dive, site: mid }], ['d1'], matchSite).length, 0, 'Explicit skips are respected automatically.');
const gpsDive = { ...dive, locations: { computer } };
assert.equal(suggestions.buildLocationSuggestions([point(0)], [gpsDive], [], matchSite).length, 0, 'Phone does not override computer GPS.');
assert.equal(suggestions.buildSiteLinkSuggestions([{ ...dive, locations: { computer: mid } }], [], matchSite).length, 1, 'Computer GPS matches without phone logging.');
assert.equal(suggestions.buildLocationSuggestions([point(-1), point(30, 20.4, 1)], [dive], [], matchSite)[0].latitude, 20.3, 'Entry observation outranks mid-dive boat trail.');

// Exercise the real service with native/storage/time doubles, including rollback.
(async () => {
  const values = new Map();
  const storage = { getItem: async (k) => values.get(k) ?? null, setItem: async (k, v) => { values.set(k, v); }, removeItem: async (k) => { values.delete(k); } };
  let running = true, applied, fail = false;
  const native = { ...fakeLocation, isBackgroundLocationAvailableAsync: async () => true,
    getForegroundPermissionsAsync: async () => ({ status: 'granted' }), getBackgroundPermissionsAsync: async () => ({ status: 'granted' }),
    hasServicesEnabledAsync: async () => true, hasStartedLocationUpdatesAsync: async () => running,
    startLocationUpdatesAsync: async (name, options) => { if (fail) { fail = false; throw new Error('native failure'); } applied = options; running = true; },
    stopLocationUpdatesAsync: async () => { running = false; } };
  const module = { exports: {} };
  const source = babel.transformSync(fs.readFileSync(path.join(root, 'lib/locationLog/locationTrackingService.js'), 'utf8'), {
    babelrc: false, plugins: ['@babel/plugin-transform-modules-commonjs'] }).code;
  const context = { module, exports: module.exports, Date, setTimeout: () => 1, clearTimeout: () => {},
    require: (name) => {
      if (name === '@react-native-async-storage/async-storage') return storage;
      if (name === './diveDay') return day;
      if (name === './backgroundTask') return { LOCATION_TASK_NAME: 'task', LOCATION_RETENTION_MS: 7776000000 };
      if (name === './storage') return { loadLocationPoints: async () => [], pruneLocationPoints: async () => {} };
      if (name === 'expo-location') return native;
      if (name === 'expo-task-manager') return { isAvailableAsync: async () => true };
      throw new Error(name);
    } };
  vm.runInNewContext(source, context);
  const service = module.exports;
  await service.startDiveDay('detailed', 2);
  assert.equal(applied.distanceInterval, 10);
  assert.equal((await service.getLocationRecordingSummary()).diveDay.level, 'detailed');
  fail = true;
  await assert.rejects(service.startDiveDay('balanced', 8));
  assert.equal((await service.getDiveDaySession()).level, 'detailed', 'Failed native reconfiguration restores prior session.');
  await storage.setItem(day.DIVE_DAY_KEY, JSON.stringify(day.createDiveDay('detailed', 2, now - 3 * 3600000)));
  await service.reconcileDiveDayExpiry();
  assert.equal(applied.distanceInterval, 250, 'Expired suspended session returns to original options.');
  assert.equal(await service.getDiveDaySession(), null);
  await service.startDiveDay('balanced', 8);
  await service.stopLocationTracking();
  await service.endDiveDay();
  assert.equal(running, false, 'Stop/expiry never resurrects disabled tracking.');
  assert.equal(await service.getDiveDaySession(), null);
  const points = load('lib/locationLog/storage.js');
  await Promise.all([points.appendLocationPoint(point(0), 86400000, storage), points.appendLocationPoint(point(1), 86400000, storage)]);
  assert.equal((await points.loadLocationPoints(storage)).length, 2, 'Concurrent background/foreground writes lose no points.');
  await points.appendLocationPoints(Array.from({ length: 50002 }, (_, i) => point(i / 60000)), 86400000, storage);
  assert.equal((await points.loadLocationPoints(storage)).length, 10000, 'Dense history is bounded.');
  await points.clearLocationPoints(storage);
  assert.equal((await points.loadLocationPoints(storage)).length, 0);
  console.log('Dive Day checks passed: baseline, duration/expiry/rollback, GPS endpoints, backup preservation, bounded site borders, retroactive review, and concurrent/bounded storage.');
})().catch((error) => { console.error(error); process.exitCode = 1; });
