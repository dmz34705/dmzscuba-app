// Background dive-computer download engine.
//
// This is a module-level singleton, NOT a React hook, so a transfer keeps
// running when the download screen unmounts — the user can browse the rest of
// the app (or other logbook views) while dives stream in, like a browser
// download. Components subscribe through `useDiveComputerDownload`.
//
// The engine owns the whole flow: scan -> connect/pair -> download -> write to
// storage. Downloaded dives are batched and written here (via
// `createDivesFromLogs`); it raises `markPendingReview` so the logbook re-runs
// index rebuild + cross-computer reconciliation the next time it renders.

import { downloadOutcome } from './downloadOutcome';
import {
  clearFingerprint,
  createDivesFromLogs,
  loadFingerprint,
  loadIndex,
  loadKnownDevices,
  forgetKnownDevice,
  loadKnownModel,
  rebuildIndex,
  saveFingerprint,
  saveKnownModel,
  saveLastDeviceId,
} from '../../lib/diveLog/storage';
import { computerDiveKey, computerLogFromDownload } from './computerLogFromDownload';
import { markPendingReview } from './downloadReviewFlag';
import {
  BLE_STATE,
  KNOWN_SERVICE_UUIDS,
  detectKnownService,
  ensureBlePermissions,
  getBleManager,
  isBleSupported,
  labelForKnownService,
  looksLikeDiveComputer,
  looksLikeSuunto,
  waitForPoweredOn,
} from './diveComputerBle';
import { abortDownload, primePairing, runDeviceSetup, runDownload, runShearwaterScan, runSuuntoExplore, runTimeSync } from './downloadRunner';
import { canConnectComputer } from './deviceSelection';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const CONNECTION_REFUSED = /connection failed|failed to connect/i;
const SCAN_DURATION_MS = 20000;
const LOG_LIMIT = 250; // console ring buffer

// ---------------------------------------------------------------------------
// store
// ---------------------------------------------------------------------------

const listeners = new Set();
let logSeq = 0;

let state = {
  supported: isBleSupported,
  status: 'idle', // idle | scanning | connecting | connected | downloading | done | error
  devices: [],
  savedDevices: [],
  savedDevicesLoaded: false,
  connectedDevice: null,
  progress: null, // { current, maximum }
  summary: null, // { downloaded, saved, merged, duplicate, failed }
  error: '',
  log: [], // [{ id, t, level, text }]
  // true once we have a valid last-sync fingerprint for the connected computer
  // whose dive is still in the logbook — i.e. an incremental "sync new dives"
  // is safe and will be fast. false on a first-ever download (or after the
  // marker's dive was deleted), where only a full read makes sense.
  baselineKnown: false,
  // Kept separate from the download status/error above so triggering a clock
  // sync (a much shorter, independent operation) never gets confused with —
  // or clobbers — the state of an actual dive download.
  timeSync: { status: 'idle', error: '' }, // status: idle | running | done | error
  // "Send gas to computer" (pre-dive setup): result is the native
  // { gas: { status, … }, clock: { status, … } } summary.
  gasSync: { status: 'idle', error: '', result: null, o2: null, computer: null }, // status: idle | running | done | error
  // READ-ONLY Suunto filesystem dump (to find where dive modes / gases live).
  suuntoExplore: { status: 'idle', error: '', summary: null }, // status: idle | running | done | error
  // READ-ONLY Shearwater settings scan (to find which ID holds the gas list).
  shearwaterScan: { status: 'idle', error: '', summary: null, progress: null }, // status: idle | running | done | error
};

function emit() {
  for (const fn of listeners) fn(state);
}

function set(patch) {
  state = { ...state, ...patch };
  emit();
}

function log(text, level = 'info') {
  logSeq += 1;
  const line = { id: `${Date.now()}-${logSeq}`, t: Date.now(), level, text: String(text) };
  const next = state.log.length >= LOG_LIMIT
    ? [...state.log.slice(state.log.length - LOG_LIMIT + 1), line]
    : [...state.log, line];
  state = { ...state, log: next };
  emit();
  // keep the Metro console useful too
  // eslint-disable-next-line no-console
  if (typeof __DEV__ !== 'undefined' && __DEV__) console.log('[dc-download]', text);
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getState() {
  return state;
}

export function clearLog() {
  set({ log: [] });
}

// ---------------------------------------------------------------------------
// BLE plumbing
// ---------------------------------------------------------------------------

let manager = null;
let scanTimer = null;
let scanEpoch = 0;
let seen = new Map();
let device = null; // the connected react-native-ble-plx Device
let disconnectSub = null; // onDeviceDisconnected subscription for `device`
let downloadRunning = false;

function ensureManager() {
  if (!manager && isBleSupported) manager = getBleManager();
  return manager;
}

function clearDisconnectWatch() {
  disconnectSub?.remove();
  disconnectSub = null;
}

// iOS excludes a peripheral from scan results as long as it believes the phone
// still holds a connection to it — including a stale "bonded but the physical
// radio link is long gone" connection left over from an earlier session (a
// known Suunto EON/D5 quirk: the computer drops the link right after bonding,
// and without this cleanup the phone keeps thinking it's connected until
// Bluetooth itself is power-cycled, e.g. toggling Airplane Mode). Before every
// scan, ask the OS which dive-computer-shaped peripherals it *thinks* are
// still connected and force them closed, so a phantom link from last time
// can't hide the device from this scan.
async function releaseStaleConnections() {
  if (!manager) return;
  let stale = [];
  try {
    stale = await manager.connectedDevices(KNOWN_SERVICE_UUIDS);
  } catch {
    return; // best-effort — a lookup failure shouldn't block scanning
  }
  await Promise.all(stale.map(async (found) => {
    if (found.id === device?.id) return; // a connection we're actively using
    try {
      await manager.cancelDeviceConnection(found.id);
      log(`released a lingering connection to ${found.name || found.id}`, 'dim');
    } catch { /* already gone */ }
  }));
}

// Re-advertise / re-discover a peripheral so iOS hands us a fresh handle before a
// connect retry.
function refreshDevice(deviceId, timeoutMs = 4000) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { manager?.stopDeviceScan(); } catch { /* no-op */ }
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    try {
      manager.startDeviceScan(null, { allowDuplicates: false }, (err, d) => {
        if (err || d?.id === deviceId) finish();
      });
    } catch {
      finish();
    }
  });
}

export function stopScan() {
  scanEpoch += 1;
  clearTimeout(scanTimer);
  try { manager?.stopDeviceScan(); } catch { /* no-op */ }
  if (state.status === 'scanning') set({ status: 'idle' });
}

export async function refreshSavedDevices() {
  try {
    const savedDevices = await loadKnownDevices();
    set({ savedDevices, savedDevicesLoaded: true });
    return savedDevices;
  } catch {
    set({ error: 'Could not load saved computers. Try opening this screen again.', status: 'error' });
    return null;
  }
}

export async function forgetDevice(id) {
  if (state.status === 'connecting' || state.connectedDevice) return;
  stopScan();
  try {
    await forgetKnownDevice(id);
    await refreshSavedDevices();
    set({ devices: state.devices.filter((d) => d.id !== id) });
  } catch {
    set({ error: 'Could not remove this saved computer. Please try again.', status: 'error' });
  }
}

export async function scan({ mode = 'saved' } = {}) {
  if (state.status === 'connecting' || state.connectedDevice) return;
  stopScan();
  const epoch = scanEpoch;
  ensureManager();
  set({ error: '', summary: null, devices: [], baselineKnown: false });
  seen = new Map();
  const known = await refreshSavedDevices();
  if (!known || epoch !== scanEpoch) return;
  const knownIds = new Set(known.map((d) => d.id));

  if (!manager) {
    set({ error: 'This build does not include Bluetooth support.', status: 'error' });
    return;
  }
  if (!(await ensureBlePermissions())) {
    set({ error: 'Bluetooth permission is needed to find your dive computer.', status: 'error' });
    return;
  }
  if (!(await waitForPoweredOn(manager))) {
    const bleState = await manager.state().catch(() => BLE_STATE.Unknown);
    set({
      error: bleState === BLE_STATE.Unauthorized
        ? 'Allow Bluetooth for DMZ Scuba in Settings to scan.'
        : 'Turn on Bluetooth, then scan again.',
      status: 'error',
    });
    return;
  }

  if (epoch !== scanEpoch) return;
  await releaseStaleConnections();
  if (epoch !== scanEpoch) return;

  set({ status: 'scanning' });
  log(mode === 'pair' ? 'scanning for new dive computers to pair…' : 'looking for saved dive computers…');

  // Discovery never connects. Saved computers remain available in the UI even
  // when bonded peripherals do not advertise; only explicit pairing sees others.
  manager.startDeviceScan(null, { allowDuplicates: false }, (scanError, found) => {
    if (epoch !== scanEpoch) return;
    if (scanError) {
      set({ error: scanError.message || 'Bluetooth scan failed.', status: 'error' });
      stopScan();
      return;
    }
    const name = found?.name || found?.localName;
    if (!found || !name) return;
    if (mode !== 'pair' && !knownIds.has(found.id)) return;
    seen.set(found.id, {
      id: found.id,
      name,
      rssi: typeof found.rssi === 'number' ? found.rssi : null,
      isLikely: looksLikeDiveComputer(found),
      serviceHint: labelForKnownService(found),
    });
    set({
      devices: [...seen.values()],
    });
  });
  scanTimer = setTimeout(stopScan, SCAN_DURATION_MS);
}

export async function connect(deviceId, meta = {}) {
  if (state.status === 'connecting' || state.connectedDevice) return;
  ensureManager();
  if (!manager) return;
  stopScan();
  clearDisconnectWatch();
  set({ error: '', status: 'connecting' });

  const saved = await refreshSavedDevices();
  if (!saved) return;
  if (!canConnectComputer(deviceId, saved, meta.pairingConfirmed === true)) {
    set({ status: 'error', error: 'Use Pair a new computer to connect to an unsaved dive computer.' });
    return;
  }
  if (!(await ensureBlePermissions()) || !(await waitForPoweredOn(manager))) {
    set({ status: 'error', error: 'Allow Bluetooth for DMZ Scuba and turn Bluetooth on, then try again.' });
    return;
  }

  const suunto = looksLikeSuunto(meta.name || '');
  const maxAttempts = 3;
  let lastError = null;

  const alreadyConnected = await manager.isDeviceConnected(deviceId).catch(() => false);
  log(`connecting to ${meta.name || deviceId}${alreadyConnected ? ' (already linked)' : ''}`);

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      if (attempt > 1) await refreshDevice(deviceId);
      const connection = (attempt === 1 && alreadyConnected)
        ? (await manager.devices([deviceId]))[0]
        : await manager.connectToDevice(deviceId, { timeout: 15000, autoConnect: false });
      if (!connection) throw new Error('connection failed');
      const ready = await connection.discoverAllServicesAndCharacteristics();
      log('discovered services');

      await primePairing(ready, (m) => log(`pairing: ${m}`));

      const stillConnected = await ready.isConnected().catch(() => true);
      if (!stillConnected) throw new Error('link dropped after pairing');

      device = ready;
      const resolvedName = ready.name || ready.localName || meta.name || 'Dive computer';
      // Known up front, before ever attempting a download: whether this
      // device's protocol backend supports setting its clock at all, so the
      // UI can offer that action only where it can actually succeed.
      const knownService = await detectKnownService(ready);
      set({
        connectedDevice: {
          id: ready.id,
          name: resolvedName,
          timeSyncSupported: knownService?.timeSync === true,
          gasSyncSupported: knownService?.gasSync === true,
        },
        status: 'connected',
        timeSync: { status: 'idle', error: '' },
        gasSync: { status: 'idle', error: '', result: null, o2: null },
      });
      log('connected');
      refreshBaseline(resolvedName);
      try {
        await saveLastDeviceId(resolvedName, ready.id);
        await refreshSavedDevices();
      } catch {
        set({ error: 'Connected, but this computer could not be saved. Reconnect before leaving this screen to try again.' });
      }

      // Suunto EON/D5 in particular are known to drop the link on their own
      // (see primePairing above) — without watching for that, our state kept
      // claiming "connected" long after the physical link was gone, which is
      // itself part of why a later scan couldn't find the device again.
      clearDisconnectWatch();
      disconnectSub = manager.onDeviceDisconnected(ready.id, (disconnectError) => {
        if (device?.id !== ready.id) return; // superseded by a newer connection
        device = null;
        clearDisconnectWatch();
        if (disconnectError) {
          log(`link dropped: ${disconnectError.message || 'connection lost'}`, 'warn');
          if (!downloadRunning) {
            set({ connectedDevice: null, status: 'idle', error: '' });
          }
          // else: let the in-flight download's own error handling report this —
          // avoid a second, conflicting status update mid-transfer.
        }
        // disconnectError === null means our own cancelDeviceConnection caused
        // this — that caller already updated state, nothing more to do.
      });
      return;
    } catch (connectError) {
      lastError = connectError;
      log(`connect attempt ${attempt} failed: ${connectError?.message || 'error'}`, 'warn');
      try { await manager.cancelDeviceConnection(deviceId); } catch { /* not connected */ }
      if (attempt >= maxAttempts) break;
      set({ status: 'connecting' });
      await delay(2000 + attempt * 1500);
    }
  }

  const msg = lastError?.message || '';
  const refused = CONNECTION_REFUSED.test(msg);
  set({
    status: 'error',
    error: suunto && refused
      ? 'The Suunto refused the connection. It bonds with only one device at a time — if the Suunto '
        + 'app is installed on this phone, force-quit it first (its background sync can be holding '
        + 'that one slot). If that doesn\'t help: on the dive computer, open its Bluetooth/Connectivity '
        + 'menu and remove any paired device. On iPhone: Settings → Bluetooth, and if the EON / D5 is '
        + 'listed, tap it and "Forget This Device". Then put the computer back in pairing mode and scan '
        + 'again — iOS should show a pairing code.'
      : suunto
        ? 'Could not pair with the Suunto. Keep this screen open, put the computer in its pairing screen, '
          + 'and accept the iOS pairing request (enter the code shown on the dive computer).'
        : refused
          ? 'That dive computer refused the connection. Make sure it is in Bluetooth / upload mode and not '
            + 'already connected to another app or phone, then try again.'
          : msg || 'Could not connect to that dive computer.',
  });
}

export async function disconnect() {
  const target = state.connectedDevice;
  device = null;
  clearDisconnectWatch();
  set({ connectedDevice: null, progress: null, status: 'idle', baselineKnown: false, timeSync: { status: 'idle', error: '' }, gasSync: { status: 'idle', error: '', result: null, o2: null } });
  if (manager && target) {
    try { await manager.cancelDeviceConnection(target.id); } catch { /* already gone */ }
  }
}

// ---------------------------------------------------------------------------
// download
// ---------------------------------------------------------------------------

async function loadKnownComputerKeys() {
  const set2 = new Set();
  try {
    // rebuild (not just read) so `computerKeys` reflects logs that ACTUALLY
    // exist — a dive whose log was lost must not be treated as already-synced,
    // or its dives can never be re-downloaded.
    const rows = await rebuildIndex();
    for (const row of rows) {
      if (row.deletedAt) continue;
      for (const key of row.computerKeys || []) set2.add(key);
    }
  } catch { /* first download — nothing known yet */ }
  return set2;
}

// Decide whether an incremental "sync new dives" is available for `name`: there
// must be a saved fingerprint AND its dive must still be in the logbook (a
// deleted marker dive can't be reached incrementally, so we'd have to full-read).
async function refreshBaseline(name) {
  try {
    const marker = await loadFingerprint(name).catch(() => null);
    if (!marker) { set({ baselineKnown: false }); return; }
    const rows = await loadIndex();
    const known = rows.filter((r) => !r.deletedAt).flatMap((r) => r.computerKeys || []);
    set({ baselineKnown: known.some((k) => k.endsWith(`|${marker}`)) });
  } catch {
    set({ baselineKnown: false });
  }
}

/**
 * @param {{ incremental?: boolean, force?: boolean }} [opts]
 *   `incremental` — pass the stored last-sync fingerprint so the computer only
 *   sends newer dives. `force` — re-import even dives already in the logbook.
 */
export async function download({ incremental = false, force = false } = {}) {
  if (downloadRunning) return;
  if (!device || !state.connectedDevice) return;
  downloadRunning = true;

  set({ error: '', progress: null, summary: null, status: 'downloading' });

  const name = state.connectedDevice.name;
  const pendingLogs = [];
  const tally = { downloaded: 0, saved: 0, merged: 0, duplicate: 0, failed: 0 };
  let saveAttempted = false;
  try {
    const allKnown = await loadKnownComputerKeys();
    const known = force ? new Set() : allKnown;

    // Always evaluate the saved marker: use it only for an incremental sync, but
    // drop it only when it's provably stale (its dive is no longer in the book).
    // A deliberate full read must NOT wipe a still-valid marker.
    const marker = await loadFingerprint(name).catch(() => null);
    const markerValid = !!marker && [...allKnown].some((k) => k.endsWith(`|${marker}`));
    const fingerprintBase64 = incremental && markerValid ? marker : null;
    if (marker && !markerValid) await clearFingerprint(name).catch(() => {});
    set({ baselineKnown: markerValid });

    const mode = fingerprintBase64 ? 'incremental' : incremental ? 'incremental → full (no baseline yet)' : 'full read';
    log(`download start · ${name} · ${mode}`);

    // A device whose advertised BLE name carries no vendor/model text (Pelagic/
    // Aqualung in particular — it's just a serial number) can only be matched by
    // libdivecomputer via fragile name-pattern rules. Once a download for this
    // name has ever resolved a model, skip that guesswork on every later sync.
    const knownModel = await loadKnownModel(name).catch(() => null);
    if (knownModel) log(`using remembered model: ${knownModel.vendor} ${knownModel.product}`, 'dim');

    const result = await runDownload({
      device,
      name,
      vendor: knownModel?.vendor,
      product: knownModel?.product,
      fingerprintBase64,
      onProgress: (p) => set({ progress: p }),
      onLog: (m) => log(m),
      onDive: (rawDive) => {
        tally.downloaded += 1;
        try {
          const logPartial = computerLogFromDownload(rawDive);
          logPartial.device = { ...logPartial.device, transportId: device.id };
          const key = computerDiveKey(
            logPartial.device.vendor, logPartial.device.product, logPartial.fingerprint,
          );
          if (!force && key && known.has(key)) {
            tally.duplicate += 1;
            log(`dive ${tally.downloaded}: already in logbook`, 'dim');
          } else {
            pendingLogs.push(logPartial);
            if (key) known.add(key);
            tally.saved += 1;
            log(`dive ${tally.downloaded}: ${logPartial.startTime || 'read'}`, 'dive');
          }
        } catch (e) {
          tally.failed += 1;
          log(`dive ${tally.downloaded}: parse failed — ${e?.message || 'error'}`, 'error');
        }
        set({ summary: { ...tally } });
      },
    });

    if (result?.vendor && result?.product) await saveKnownModel(name, result.vendor, result.product).catch(() => {});

    if (pendingLogs.length) {
      await markPendingReview();
      saveAttempted = true;
      tally.saved = 0;
      const created = await createDivesFromLogs(pendingLogs);
      pendingLogs.length = 0;
      tally.saved = created.length;
      log(`saved ${created.length} new ${created.length === 1 ? 'dive' : 'dives'} to the logbook`);
    }

    await markPendingReview();
    const outcome = downloadOutcome({ result, hadBaseline: markerValid, tally });
    if (outcome.saveFingerprint) await saveFingerprint(name, result.fingerprint).catch(() => {});
    set({ summary: { ...tally }, status: outcome.status, error: outcome.error, baselineKnown: outcome.baselineKnown });
    log(outcome.logLine, outcome.status === 'done' ? 'info' : 'warn');
  } catch (downloadError) {
    // Still persist whatever arrived before the failure.
    if (pendingLogs.length && !saveAttempted) {
      await markPendingReview().catch(() => {});
      const created = await createDivesFromLogs(pendingLogs).catch(() => []);
      tally.saved = created.length;
      await markPendingReview().catch(() => {});
      log(`saved ${created.length} dives from the partial transfer`, 'warn');
    }
    // If the link itself dropped mid-transfer (the disconnect watcher above
    // already cleared `device`), don't leave the UI on a "connected" card
    // whose Sync/Disconnect buttons would silently no-op on a dead handle.
    set({
      summary: { ...tally },
      error: downloadError?.message || 'The download did not finish.',
      status: 'error',
      connectedDevice: device ? state.connectedDevice : null,
    });
    log(`download failed: ${downloadError?.message || 'error'}`, 'error');
  } finally {
    downloadRunning = false;
  }
}

/**
 * Sets the connected computer's clock to the phone's current local time. A
 * much shorter operation than a download, but shares the same connection and
 * BLE plumbing — the caller (UI) should only offer this when
 * `connectedDevice.timeSyncSupported` is true, since plenty of protocol
 * families (Aqualung/Oceanic/Sherwood among them) have no support for it at
 * all and this would just fail cleanly.
 */
export async function syncClock() {
  if (downloadRunning) return; // let an in-flight download finish first — same shared connection
  if (!device || !state.connectedDevice) return;

  const name = state.connectedDevice.name;
  const knownModel = await loadKnownModel(name).catch(() => null);
  const now = new Date(); // local wall-clock — exactly what the diver sees on their phone right now
  set({ timeSync: { status: 'running', error: '' } });
  log(`syncing clock · ${name} · ${now.toString()}`);

  try {
    await runTimeSync({
      device,
      name,
      vendor: knownModel?.vendor,
      product: knownModel?.product,
      year: now.getFullYear(),
      month: now.getMonth() + 1,
      day: now.getDate(),
      hour: now.getHours(),
      minute: now.getMinutes(),
      second: now.getSeconds(),
      onLog: (m) => log(m),
    });
    set({ timeSync: { status: 'done', error: '' } });
    log('clock sync complete');
  } catch (syncError) {
    const message = syncError?.message || 'Could not sync the clock.';
    set({ timeSync: { status: 'error', error: message } });
    log(`clock sync failed: ${message}`, 'error');
  }
}

/**
 * Pre-dive setup for the connected computer: sends `o2` % as its first gas
 * (OSTC family only — natively verified by read-back) and sets the clock to the
 * phone's local time where the computer supports it. Each half reports its own
 * status, so a computer without gas support still gets its clock set.
 */
export async function sendGasToComputer({ o2, setClock = true } = {}) {
  if (downloadRunning) return null;
  if (!device || !state.connectedDevice) return null;
  const oxygen = Math.round(Number(o2));
  if (!Number.isFinite(oxygen) || oxygen < 5 || oxygen > 100) {
    set({ gasSync: { status: 'error', error: 'That O2 value is out of range.', result: null, o2 } });
    return null;
  }

  const name = state.connectedDevice.name;
  const knownModel = await loadKnownModel(name).catch(() => null);
  set({ gasSync: { status: 'running', error: '', result: null, o2: oxygen, computer: name } });
  log(`pre-dive setup · ${name} · gas ${oxygen}% · clock ${setClock ? 'yes' : 'no'}`);
  try {
    const result = await runDeviceSetup({
      device,
      name,
      vendor: knownModel?.vendor,
      product: knownModel?.product,
      oxygen,
      setClock: setClock && state.connectedDevice.timeSyncSupported !== false,
      gasSupported: state.connectedDevice.gasSyncSupported === true,
      onLog: (m) => log(m),
    });
    set({ gasSync: { status: 'done', error: '', result, o2: oxygen, computer: name } });
    log(`pre-dive setup done · gas ${result?.gas?.status} · clock ${result?.clock?.status}`);
    return result;
  } catch (setupError) {
    const message = setupError?.message || 'Could not talk to the dive computer.';
    set({ gasSync: { status: 'error', error: message, result: null, o2: oxygen, computer: name } });
    log(`pre-dive setup failed: ${message}`, 'error');
    return null;
  }
}

/**
 * READ-ONLY: dumps the connected Suunto EON's non-dive files to a JSON file in
 * the cache directory and returns its uri (for sharing). Nothing is written to
 * the computer.
 */
export async function exploreSuuntoFiles() {
  if (downloadRunning || !device || !state.connectedDevice) return null;
  const name = state.connectedDevice.name;
  const knownModel = await loadKnownModel(name).catch(() => null);
  set({ suuntoExplore: { status: 'running', error: '', summary: null } });
  log(`exploring Suunto files (read-only) · ${name}`);
  try {
    const result = await runSuuntoExplore({ device, name, vendor: knownModel?.vendor, product: knownModel?.product, onLog: (m) => log(m) });
    const FileSystem = require('expo-file-system');
    const file = new FileSystem.File(FileSystem.Paths.cache, `suunto-files-${Date.now()}.json`);
    file.write(JSON.stringify({ exportedAt: new Date().toISOString(), computer: name, ...result }, null, 2));
    const summary = {
      uri: file.uri,
      entries: result?.entries?.length || 0,
      files: (result?.files || []).filter((f) => f.base64 != null).length,
      paths: (result?.files || []).map((f) => f.path),
      truncated: Boolean(result?.truncated),
    };
    set({ suuntoExplore: { status: 'done', error: '', summary } });
    log(`explore done · ${summary.entries} entries · ${summary.files} files read`);
    return summary;
  } catch (exploreError) {
    const message = exploreError?.message || 'Could not read the computer\'s files.';
    set({ suuntoExplore: { status: 'error', error: message, summary: null } });
    log(`explore failed: ${message}`, 'error');
    return null;
  }
}

// Data-identifier ranges to scan. 0x80xx holds device info (serial 0x8010,
// firmware 0x8011, hardware 0x8050) and 0x90xx the clock (0x9030–0x9033) —
// settings most likely sit near those. ~2,800 IDs, a few minutes over BLE.
export const SHEARWATER_SCAN_RANGES = [[0x8000, 0x83ff], [0x9000, 0x93ff], [0xa000, 0xa1ff], [0xb000, 0xb0ff]];

/**
 * READ-ONLY: reads every data identifier in SHEARWATER_SCAN_RANGES from the
 * connected Shearwater, saves the answers to a JSON file in the cache directory
 * and returns its uri (for sharing). Nothing is written to the computer.
 */
export async function scanShearwaterSettings({ label = '' } = {}) {
  if (downloadRunning || !device || !state.connectedDevice) return null;
  const name = state.connectedDevice.name;
  const knownModel = await loadKnownModel(name).catch(() => null);
  set({ shearwaterScan: { status: 'running', error: '', summary: null, progress: null } });
  log(`scanning Shearwater settings (read-only) · ${name}`);
  try {
    const result = await runShearwaterScan({
      device, name, vendor: knownModel?.vendor, product: knownModel?.product, ranges: SHEARWATER_SCAN_RANGES,
      onLog: (m) => log(m),
      onProgress: (p) => set({ shearwaterScan: { ...state.shearwaterScan, progress: p } }),
    });
    const FileSystem = require('expo-file-system');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = new FileSystem.File(FileSystem.Paths.cache, `shearwater-scan-${label ? `${label}-` : ''}${stamp}.json`);
    file.write(JSON.stringify({ exportedAt: new Date().toISOString(), computer: name, label, ranges: SHEARWATER_SCAN_RANGES, ...result }, null, 2));
    const summary = {
      uri: file.uri,
      answered: Object.keys(result?.values || {}).length,
      scanned: result?.scanned || 0,
      total: result?.total || 0,
      complete: Boolean(result?.complete),
      seconds: Math.round(result?.seconds || 0),
      label,
    };
    set({ shearwaterScan: { status: 'done', error: '', summary, progress: null } });
    log(`scan done · ${summary.answered} IDs answered of ${summary.scanned} in ${summary.seconds}s`);
    return summary;
  } catch (scanError) {
    const message = scanError?.message || 'Could not scan the computer.';
    set({ shearwaterScan: { status: 'error', error: message, summary: null, progress: null } });
    log(`scan failed: ${message}`, 'error');
    return null;
  }
}

export function cancel() {
  abortDownload();
  log('stop requested', 'warn');
}

export function reset() {
  stopScan();
  set({
    error: '',
    summary: null,
    progress: null,
    status: state.connectedDevice ? 'connected' : 'idle',
  });
}

export const isDownloadRunning = () => downloadRunning;
