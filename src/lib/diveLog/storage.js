import { mergeDiveLocations } from '../locationLog/diveLocations';
// AsyncStorage persistence for the dive logbook (schemaVersion 2).
//
// Layout:
//   @dmz-scuba/dive-log/index-v2            -> lightweight Dive rows (list + stats)
//   @dmz-scuba/dive-log/dive-v2/<id>        -> a Dive (canonical record)
//   @dmz-scuba/dive-log/log-v2/<logId>      -> a ComputerLog (profile lives here)
//   @dmz-scuba/dive-log/corrections-v1      -> remembered per-device clock decisions
//   @dmz-scuba/dive-log/fingerprint-v1/<n>  -> last downloaded fingerprint per BLE name
//
// The v1 keys (index-v1 / entry-v1) are read once by migrateToV2 and then left
// in place as a backup.
//
// Every function is a pure function of a storage backend (getItem / setItem /
// removeItem / getAllKeys [/ multiRemove]); tests pass an in-memory mock.

import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  computerDiveKeyOf,
  createComputerLog,
  createDive,
  createId,
  deviceKeyOf,
  mergeGas,
  normalizeComputerLog,
  normalizeDive,
  normalizeDiveRecord,
  surfaceLogOntoDive,
  touchRecord,
  withTimeCorrection,
} from './schema';
import { createJsonBackup, createJsonExport, exportDivesToCsv, exportDivesToUddf, parseJsonBackup } from './exports';
import { fuseComputerLogs } from './fuseLogs';
import { averageDepth, combinedConsumption, cumulativeDescentMeters, tankPressuresFromSamples } from './logAnalytics';
import { sameComputer } from './matchDives';
import { dedupePhotoAssets } from './photoIdentity';

// Keeps native storage out of the React hook and maintenance modules while
// still allowing every public operation to default to the app's real store.
// Tests continue to inject their in-memory AsyncStorage-shaped backend.
export function resolveLogbookStorage(storage) {
  return storage || AsyncStorage;
}

export const DIVE_LOG_INDEX_KEY = '@dmz-scuba/dive-log/index-v2';
export const DIVE_LOG_DIVE_PREFIX = '@dmz-scuba/dive-log/dive-v2/';
export const DIVE_LOG_LOG_PREFIX = '@dmz-scuba/dive-log/log-v2/';
export const DIVE_LOG_CORRECTIONS_KEY = '@dmz-scuba/dive-log/corrections-v1';
export const DIVE_LOG_FINGERPRINT_PREFIX = '@dmz-scuba/dive-log/fingerprint-v1/';
export const DIVE_LOG_LAST_DEVICE_PREFIX = '@dmz-scuba/dive-log/last-ble-device-v1/';
export const DIVE_LOG_SAVED_DEVICES_KEY = '@dmz-scuba/dive-log/saved-ble-devices-v1';
export const DIVE_LOG_MODEL_PREFIX = '@dmz-scuba/dive-log/known-model-v1/';
export const DIVE_LOG_PRIORITY_KEY = '@dmz-scuba/dive-log/computer-priority-v1';
export const DIVE_LOG_NEGATIVE_MATCH_KEY = '@dmz-scuba/dive-log/negative-v1';
export const DIVE_LOG_SNAPSHOT_PREFIX = '@dmz-scuba/dive-log/snapshot-v1/';

// v1 (pre-migration) keys — read-only after migrateToV2.
const V1_INDEX_KEY = '@dmz-scuba/dive-log/index-v1';
const V1_ENTRY_PREFIX = '@dmz-scuba/dive-log/entry-v1/';
let lastSnapshotMs = 0;

export function diveKey(id) {
  return `${DIVE_LOG_DIVE_PREFIX}${id}`;
}
export function logKey(id) {
  return `${DIVE_LOG_LOG_PREFIX}${id}`;
}

function parseJson(raw, fallback) {
  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return parsed == null ? fallback : parsed;
  } catch {
    return fallback;
  }
}

// ---------------------------------------------------------------------------
// index rows
// ---------------------------------------------------------------------------

// Bump whenever indexRowFromDive's shape or derived values change: useDiveLog
// rebuilds the whole index when a stored row carries an older stamp. Cheaper
// to reason about than remembering which field arrived in which version.
export const INDEX_ROW_VERSION = 11;

/** The richest mix on the dive, used to classify air / nitrox / trimix. */
function maxMixValue(mixes, key) {
  if (!Array.isArray(mixes) || !mixes.length) return null;
  let best = null;
  for (const mix of mixes) {
    const value = typeof mix?.[key] === 'number' && Number.isFinite(mix[key]) ? mix[key] : null;
    if (value !== null && (best === null || value > best)) best = value;
  }
  return best;
}

// One lowercased haystack for free-text search. Capped because the index is
// read and parsed on every launch and notes can run long — the opening of a
// note is what people actually search for.
const SEARCH_TEXT_LIMIT = 400;

function buildSearchText(dive) {
  return [
    dive.site?.name,
    dive.site?.location,
    dive.site?.country,
    dive.operator,
    ...(Array.isArray(dive.buddies) ? dive.buddies : []),
    ...(Array.isArray(dive.tags) ? dive.tags : []),
    dive.notes,
  ]
    .filter((part) => typeof part === 'string' && part.trim())
    .join(' ')
    .toLowerCase()
    .slice(0, SEARCH_TEXT_LIMIT);
}

function logHasPressureData(log) {
  return (log?.gas?.tanks || []).some((tank) => tank?.startBar != null || tank?.endBar != null)
    || (log?.profile?.samples || []).some((sample) => (
      sample?.pressureBar != null
      || (sample?.pressuresByTank && Object.values(sample.pressuresByTank).some((value) => value != null))
    ));
}

/** Lightweight row for the list + stats, computed from a Dive and its logs. */
export function indexRowFromDive(dive, logs = []) {
  const attachedLogs = Array.isArray(logs) ? logs.filter(Boolean) : [];
  const primary = attachedLogs.find((l) => l.id === dive.primaryLogId) || attachedLogs[0] || null;
  const descentLog = primary?.profile?.samples?.length
    ? primary
    : attachedLogs.find((log) => log?.profile?.samples?.length) || null;
  const a = primary?.analytics || null;
  const primarySamples = primary?.profile?.samples || [];
  // Match the detail view: several computers omit their summary average even
  // though the complete depth profile is present.
  const avgDepthMeters = dive.water?.avgDepthMeters
    ?? primary?.water?.avgDepthMeters
    ?? (primarySamples.length ? averageDepth(primarySamples) : null);
  // A dive without a transmitter has no computed SAC, but a start and end
  // pressure typed into the form is enough to derive one — and the detail
  // screen shows exactly that. Deriving it here too keeps "SAC under 15" from
  // missing dives whose SAC is sitting on screen.
  // Merged the same way the detail screen merges it, so a downloaded dive with
  // hand-entered pressures is filterable. Derive whenever the log didn't
  // actually produce a SAC — a log existing is not the same as it having a
  // transmitter.
  // Detail shows transmitter data from any attached computer, even when the
  // primary computer did not record pressure. Trip/logbook stats must use the
  // same evidence or a two-computer dive appears to lose its transmitter.
  const consumptionLog = (primary && logHasPressureData(primary))
    ? primary
    : attachedLogs.find(logHasPressureData) || primary;
  const consumptionAnalytics = consumptionLog?.analytics || null;
  const consumptionSamples = consumptionLog?.profile?.samples || [];
  const consumptionAvgDepth = consumptionLog?.water?.avgDepthMeters
    ?? (consumptionSamples.length ? averageDepth(consumptionSamples) : avgDepthMeters);
  const mergedGas = mergeGas(consumptionLog?.gas, dive.gas);
  // A transmitter curve carries the pressures even when the computer left the
  // tank's begin/end fields empty — recover them so this dive is filterable by
  // SAC, the same way the detail screen displays it.
  const primaryCurvePressure = tankPressuresFromSamples(consumptionSamples);
  // Some downloads have a transmitter curve but no usable tank summary. The
  // detail page already treats that curve as a real cylinder; do the same here
  // so trip/logbook stats do not claim there is no transmitter data.
  const tankRows = mergedGas.tanks.length
    ? mergedGas.tanks
    : (primaryCurvePressure.startBar != null && primaryCurvePressure.endBar != null ? [{}] : []);
  const tanksForGas = tankRows.map((tank, index) => {
    if (tank.startBar != null && tank.endBar != null) return tank;
    const fromCurve = index === 0 ? primaryCurvePressure : tankPressuresFromSamples(consumptionSamples, index);
    return {
      ...tank,
      startBar: tank.startBar ?? fromCurve.startBar,
      endBar: tank.endBar ?? fromCurve.endBar,
    };
  });
  const derived = consumptionAnalytics?.sacBarPerMin != null ? null : combinedConsumption(tanksForGas, {
    durationSeconds: consumptionLog?.durationSeconds ?? dive.durationSeconds,
    avgDepthMeters: consumptionAvgDepth,
  });
  return {
    v: INDEX_ROW_VERSION,
    id: dive.id,
    startTime: dive.startTime,
    updatedAt: dive.updatedAt,
    deletedAt: dive.deletedAt,
    siteName: dive.site?.name || '',
    siteLocation: dive.site?.location || '',
    siteCountry: dive.site?.country || '',
    siteLatitude: dive.site?.latitude ?? null,
    siteLongitude: dive.site?.longitude ?? null,
    // The linked dive site (atlas or pinned) and whether the link is verified — for site counts.
    siteId: dive.site?.siteId || '',
    siteVerification: dive.site?.verification?.status || '',
    maxDepthMeters: dive.water?.maxDepthMeters ?? 0,
    avgDepthMeters,
    durationSeconds: dive.durationSeconds ?? 0,
    source: dive.source || 'manual',
    rating: dive.rating ?? null,
    number: dive.number ?? null,
    gasLabel: dive.gas?.mixes?.[0]?.label || '',
    logCount: attachedLogs.length,
    hasTransmitterData: attachedLogs.some(logHasPressureData),
    descentMeters: cumulativeDescentMeters(descentLog?.profile?.samples),

    // --- filterable summary (see lib/diveLog/filterDives.js) -------------
    // Denormalised onto the row on purpose: filtering the list must not have
    // to open a single Dive record. Keep this cheap — the whole index is
    // parsed on every app start.
    tempMinC: dive.water?.tempMinC ?? null,
    waterType: dive.water?.type ?? null,
    diveMode: dive.diveMode ?? null,
    types: Array.isArray(dive.types) ? [...dive.types] : [],
    gasMaxO2: maxMixValue(mergedGas.mixes, 'o2'),
    gasMaxHe: maxMixValue(mergedGas.mixes, 'he'),
    search: buildSearchText(dive),
    deviceKeys: [...new Set(attachedLogs.map((l) => l.deviceKey).filter(Boolean))],
    computerKeys: [...new Set(attachedLogs.flatMap((l) => {
      const fps = [l.fingerprint, ...(l.mergedFingerprints || [])].filter(Boolean);
      return fps.map((fp) => computerDiveKeyOf(l.device, fp)).filter(Boolean);
    }))],
    primaryDevice: primary ? { ...primary.device } : null,
    // primary-log analytics summary for the trends view (avoids loading every log)
    safetyScore: a && a.safetyScore != null ? a.safetyScore : null,
    sacBarPerMin: consumptionAnalytics?.sacBarPerMin ?? derived?.sacBarPerMin ?? null,
    rmvLitersPerMin: consumptionAnalytics?.rmvLitersPerMin ?? derived?.rmvLitersPerMin ?? null,
    ascentRateMaxMPerMin: a ? a.ascentRateMaxMPerMin : null,
  };
}

export async function loadIndex(storage = AsyncStorage) {
  const rows = parseJson(await storage.getItem(DIVE_LOG_INDEX_KEY), []);
  return Array.isArray(rows) ? rows.filter((row) => row && typeof row.id === 'string') : [];
}

async function writeIndex(rows, storage) {
  await storage.setItem(DIVE_LOG_INDEX_KEY, JSON.stringify(rows));
}

/** Recompute selected index rows exclusively from their Dive + attached logs. */
export async function refreshIndexRows(diveIds, storage = AsyncStorage) {
  const ids = [...new Set((Array.isArray(diveIds) ? diveIds : [diveIds]).filter(Boolean))];
  if (!ids.length) return loadIndex(storage);
  const index = await loadIndex(storage);
  const touched = new Set(ids);
  const next = index.filter((existing) => !touched.has(existing.id));
  for (const id of ids) {
    // eslint-disable-next-line no-await-in-loop
    const dive = await loadDive(id, storage);
    if (!dive) continue;
    // eslint-disable-next-line no-await-in-loop
    const logs = await loadLogsForDive(dive, storage);
    next.push(indexRowFromDive(dive, logs));
  }
  await writeIndex(next, storage);
  return next;
}

// ---------------------------------------------------------------------------
// ComputerLog CRUD
// ---------------------------------------------------------------------------

export async function loadLog(id, storage = AsyncStorage) {
  if (!id) return null;
  const parsed = parseJson(await storage.getItem(logKey(id)), null);
  return parsed ? normalizeComputerLog(parsed) : null;
}

export async function loadLogsForDive(dive, storage = AsyncStorage) {
  const ids = Array.isArray(dive?.logIds) ? dive.logIds : [];
  const logs = await Promise.all(ids.map((id) => loadLog(id, storage)));
  return logs.filter(Boolean);
}

export async function saveLog(log, storage = AsyncStorage) {
  const normalized = normalizeComputerLog(log);
  await storage.setItem(logKey(normalized.id), JSON.stringify(normalized));
  return normalized;
}

// ---------------------------------------------------------------------------
// Dive CRUD
// ---------------------------------------------------------------------------

export async function loadDive(id, storage = AsyncStorage) {
  if (!id) return null;
  const parsed = parseJson(await storage.getItem(diveKey(id)), null);
  return parsed ? normalizeDive(parsed) : null;
}

/** Save a Dive and refresh its index row (loading its logs to compute the row). */
export async function saveDive(dive, storage = AsyncStorage) {
  const normalized = normalizeDive(dive);
  await storage.setItem(diveKey(normalized.id), JSON.stringify(normalized));
  await refreshIndexRows([normalized.id], storage);
  return normalized;
}

export async function loadAll(storage = AsyncStorage) {
  const index = await loadIndex(storage);
  const dives = await Promise.all(index.map((row) => loadDive(row.id, storage)));
  return dives.filter(Boolean);
}

/** Load complete records for an interchange export without exposing storage details to UI. */
export async function loadLogbookBundle(storage = AsyncStorage) {
  const dives = await loadAll(storage);
  const bundles = [];
  for (const dive of dives) {
    // eslint-disable-next-line no-await-in-loop
    bundles.push({ dive, logs: await loadLogsForDive(dive, storage) });
  }
  return bundles;
}

export async function loadLogbookBundleForIds(ids, storage = AsyncStorage) {
  const wanted = new Set(Array.isArray(ids) ? ids : []);
  const bundles = await loadLogbookBundle(storage);
  return bundles.filter((bundle) => wanted.has(bundle.dive.id));
}

export async function exportLogbookJson(storage = AsyncStorage, ids = null, options = {}) {
  const bundles = ids ? await loadLogbookBundleForIds(ids, storage) : await loadLogbookBundle(storage);
  return options.backup
    ? createJsonBackup({ dives: bundles.map((item) => item.dive), logs: bundles.flatMap((item) => item.logs) })
    : createJsonExport({ dives: bundles.map((item) => item.dive), logs: bundles.flatMap((item) => item.logs), detail: options.detail });
}

export async function exportLogbookCsv(storage = AsyncStorage, ids = null, options = {}) {
  return exportDivesToCsv(ids ? await loadLogbookBundleForIds(ids, storage) : await loadLogbookBundle(storage), options);
}

export async function exportLogbookUddf(storage = AsyncStorage, ids = null, options = {}) {
  return exportDivesToUddf(ids ? await loadLogbookBundleForIds(ids, storage) : await loadLogbookBundle(storage), options);
}

/**
 * Existing dives (+ their logs) that could be the same real dive as a log whose
 * reported start is `reportedStartTime`: within ±`windowHours` and not deleted.
 * The matcher does the expensive profile comparison on this shortlist.
 */
export async function loadMatchCandidates(reportedStartTime, { windowHours = 72 } = {}, storage = AsyncStorage) {
  const t = Date.parse(reportedStartTime);
  if (Number.isNaN(t)) return [];
  const windowMs = windowHours * 3600 * 1000;
  const index = await loadIndex(storage);
  const near = index.filter((row) => {
    if (row.deletedAt) return false;
    const rt = Date.parse(row.startTime);
    return !Number.isNaN(rt) && Math.abs(rt - t) <= windowMs;
  });
  const bundles = [];
  for (const row of near) {
    // eslint-disable-next-line no-await-in-loop
    const dive = await loadDive(row.id, storage);
    if (!dive) continue;
    // eslint-disable-next-line no-await-in-loop
    const logs = await loadLogsForDive(dive, storage);
    bundles.push({ dive, logs });
  }
  return bundles;
}

export async function softDeleteDive(id, storage = AsyncStorage) {
  const current = await loadDive(id, storage);
  if (!current) return null;
  const logs = await loadLogsForDive(current, storage);
  const ownedLogs = logs.filter((log) => log.diveId === id);
  // Deleting a dive means the user is discarding this incarnation of its
  // downloads. Forget any "keep separate" decisions involving those exact
  // logs before removing them, otherwise a later purge + re-download recreates
  // the same fingerprints and the old decision silently vetoes matching.
  await removeNegativeMatchesForLogs(ownedLogs, storage);
  for (const log of ownedLogs) {
    // eslint-disable-next-line no-await-in-loop
    await storage.removeItem(logKey(log.id));
  }
  return saveDive(touchRecord({
    ...current,
    logIds: [],
    primaryLogId: null,
    deletedAt: new Date().toISOString(),
  }), storage);
}

/**
 * Create a Dive from a ComputerLog (no match found). Persists the log, then a
 * Dive with the log's field values surfaced onto it.
 */
export async function createDiveFromLog(logPartial, storage = AsyncStorage) {
  const [created] = await createDivesFromLogs([logPartial], storage);
  return created;
}

/**
 * Create a Dive + ComputerLog for each partial and write the index ONCE at the
 * end. A bulk download fires these back-to-back; per-call index read-modify-write
 * races and loses rows, so callers must batch.
 * @returns [{ dive, log }]
 */
export async function createDivesFromLogs(logPartials, storage = AsyncStorage) {
  const list = Array.isArray(logPartials) ? logPartials : [];
  if (!list.length) return [];
  const created = [];
  for (const partial of list) {
    const log = createComputerLog(partial);
    const dive = surfaceLogOntoDive(
      createDive({ source: 'computer', logIds: [log.id], primaryLogId: log.id }),
      log,
    );
    const linkedLog = normalizeComputerLog({ ...log, diveId: dive.id });
    const normDive = normalizeDive({ ...dive, logIds: [linkedLog.id], primaryLogId: linkedLog.id });
    // eslint-disable-next-line no-await-in-loop
    await storage.setItem(logKey(linkedLog.id), JSON.stringify(linkedLog));
    // eslint-disable-next-line no-await-in-loop
    await storage.setItem(diveKey(normDive.id), JSON.stringify(normDive));
    created.push({ dive: normDive, log: linkedLog });
  }
  await refreshIndexRows(created.map(({ dive }) => dive.id), storage);
  return created;
}

/**
 * Fold `fromDiveIds` into `keepDiveId`: move their logs across, re-surface the
 * primary, soft-delete the emptied dives. Used by the matcher (spanning merge)
 * and the manual "merge dives" action. Optionally shift a device's logs by
 * `correction` = { deviceKey, offsetMinutes }.
 */
export async function mergeDives(keepDiveId, fromDiveIds, { correction = null } = {}, storage = AsyncStorage) {
  const mergeIds = [...new Set([keepDiveId, ...(fromDiveIds || [])].filter(Boolean))];
  if (mergeIds.length > 2) await snapshotLogbook(storage);
  const keep = await loadDive(keepDiveId, storage);
  if (!keep) return null;
  if (keep.deletedAt) throw new Error('This dive has already been merged or deleted. Check for matches again.');
  const sources = await Promise.all([...new Set(fromDiveIds)].filter((id) => id !== keepDiveId)
    .map((id) => loadDive(id, storage)));
  if (!sources.some((dive) => dive && !dive.deletedAt)) return keep;
  const logIds = new Set(keep.logIds);
  let mergedPhotos = [...(keep.photos || [])];
  let mergedSite = { ...keep.site };
  let mergedLocations = keep.locations;
  for (const fromId of fromDiveIds) {
    if (fromId === keepDiveId) continue;
    // eslint-disable-next-line no-await-in-loop
    const from = await loadDive(fromId, storage);
    if (!from || from.deletedAt) continue;
    mergedLocations = mergeDiveLocations(mergedLocations, from.locations);
    mergedPhotos = [...mergedPhotos, ...dedupePhotoAssets(from.photos || [], mergedPhotos).assets];
    const keepHasCoordinates = Number.isFinite(mergedSite.latitude) && Number.isFinite(mergedSite.longitude);
    const fromHasCoordinates = Number.isFinite(from.site?.latitude) && Number.isFinite(from.site?.longitude);
    if (!keepHasCoordinates && fromHasCoordinates) {
      mergedSite = {
        ...mergedSite,
        latitude: from.site.latitude,
        longitude: from.site.longitude,
      };
    }
    for (const lid of from.logIds) {
      // eslint-disable-next-line no-await-in-loop
      const log = await loadLog(lid, storage);
      if (!log) continue;
      // eslint-disable-next-line no-await-in-loop
      await saveLog({ ...log, diveId: keepDiveId }, storage);
      logIds.add(lid);
    }
    // Drop the moved logs from the absorbed dive BEFORE soft-deleting it, so a
    // later purgeDeleted doesn't hard-remove logs that now live on `keep`.
    // eslint-disable-next-line no-await-in-loop
    await saveDive(touchRecord({
      ...from, logIds: [], primaryLogId: null, deletedAt: new Date().toISOString(),
    }), storage);
  }

  // Apply the clock correction to every log on the merged dive from the wrong
  // computer (serial-tolerant), keep's own logs included.
  if (correction && correction.offsetMinutes) {
    const wrongDevice = { vendor: '', product: '', serial: '', ...(correction.device || {}) };
    const parts = String(correction.deviceKey || '').split('|');
    if (!correction.device) { wrongDevice.vendor = parts[0] || ''; wrongDevice.product = parts[1] || ''; wrongDevice.serial = parts[2] || ''; }
    for (const lid of logIds) {
      // eslint-disable-next-line no-await-in-loop
      const log = await loadLog(lid, storage);
      if (!log || !sameComputer(log.device, wrongDevice)) continue;
      // eslint-disable-next-line no-await-in-loop
      await saveLog({ ...log, timeCorrectionMinutes: (log.timeCorrectionMinutes || 0) + correction.offsetMinutes }, storage);
    }
  }

  let next = normalizeDive({
    ...keep,
    photos: mergedPhotos,
    site: mergedSite,
    locations: mergedLocations,
    logIds: [...logIds],
    source: keep.source === 'manual' ? 'mixed' : keep.source,
  });
  const logs = await loadLogsForDive(next, storage);
  const primary = logs.find((l) => l.id === next.primaryLogId)
    || logs.slice().sort((a, b) => (b.durationSeconds || 0) - (a.durationSeconds || 0))[0]
    || null;
  if (primary) next = surfaceLogOntoDive({ ...next, primaryLogId: primary.id }, primary);
  await saveDive(next, storage);
  const consolidated = await consolidateSameDeviceLogs(keepDiveId, storage);
  await refreshIndexRows([keepDiveId, ...fromDiveIds], storage);
  return consolidated;
}

/**
 * When one physical computer contributed several logs to a dive (it split the
 * dive at the surface), fuse them into one continuous reconstructed log. Runs
 * after every merge/attach. No-op when each device has at most one log.
 */
export async function consolidateSameDeviceLogs(diveId, storage = AsyncStorage) {
  const dive = await loadDive(diveId, storage);
  if (!dive) return null;
  const logs = await loadLogsForDive(dive, storage);
  // Group by physical computer, serial-tolerant — a dropped serial must not stop
  // two fragments from the same unit fusing.
  const groups = [];
  for (const l of logs) {
    const g = groups.find((grp) => sameComputer(grp[0].device, l.device));
    if (g) g.push(l); else groups.push([l]);
  }
  let changed = false;
  let keptIds = [...dive.logIds];
  for (const group of groups) {
    if (group.length < 2) continue;
    const fused = await saveLog({ ...fuseComputerLogs(group), diveId }, storage); // eslint-disable-line no-await-in-loop
    const drop = new Set(group.map((l) => l.id).filter((id) => id !== fused.id));
    for (const id of drop) {
      // eslint-disable-next-line no-await-in-loop
      await storage.removeItem(logKey(id));
    }
    keptIds = keptIds.filter((id) => !drop.has(id));
    if (!keptIds.includes(fused.id)) keptIds.push(fused.id); // fuse may have minted a new id
    changed = true;
  }
  if (!changed) {
    await refreshIndexRows([diveId], storage);
    return dive;
  }
  let next = normalizeDive({ ...dive, logIds: keptIds });
  const freshLogs = await loadLogsForDive(next, storage);
  const primary = freshLogs.find((l) => l.id === next.primaryLogId)
    || freshLogs.slice().sort((a, b) => (b.durationSeconds || 0) - (a.durationSeconds || 0))[0]
    || null;
  if (primary) next = surfaceLogOntoDive({ ...next, primaryLogId: primary.id }, primary);
  const saved = await saveDive(next, storage);
  await refreshIndexRows([diveId], storage);
  return saved;
}

/** Attach an already-created ComputerLog to an existing Dive. */
export async function attachLogToDive(diveId, logPartial, { makePrimary = false } = {}, storage = AsyncStorage) {
  const dive = await loadDive(diveId, storage);
  if (!dive) return null;
  const log = await saveLog({ ...createComputerLog(logPartial), diveId }, storage);
  const logIds = [...new Set([...dive.logIds, log.id])];
  const primaryLogId = makePrimary || !dive.primaryLogId ? log.id : dive.primaryLogId;
  let next = normalizeDive({ ...dive, logIds, primaryLogId, source: dive.source === 'manual' ? 'mixed' : dive.source });
  if (primaryLogId === log.id) next = surfaceLogOntoDive(next, log);
  await saveDive({ ...next, logIds, primaryLogId }, storage);
  const consolidated = await consolidateSameDeviceLogs(diveId, storage);
  await refreshIndexRows([diveId], storage);
  return { dive: consolidated, log };
}

// ---------------------------------------------------------------------------
// computer priority (primary / secondary / tertiary) — an ordered deviceKey list
// ---------------------------------------------------------------------------

export async function loadComputerPriority(storage = AsyncStorage) {
  const raw = parseJson(await storage.getItem(DIVE_LOG_PRIORITY_KEY), []);
  return Array.isArray(raw) ? raw.filter((k) => typeof k === 'string' && k) : [];
}

export async function saveComputerPriority(order, storage = AsyncStorage) {
  const clean = [...new Set((Array.isArray(order) ? order : []).filter(Boolean))];
  await storage.setItem(DIVE_LOG_PRIORITY_KEY, JSON.stringify(clean));
  return clean;
}

/** 0-based rank of a deviceKey; unranked computers sort after ranked ones. */
export function priorityIndex(order, deviceKey) {
  const i = (order || []).indexOf(deviceKey);
  return i === -1 ? 999 : i;
}

/** Pick the log to show for a dive: best-ranked computer, then longest. */
export function pickPrimaryLog(logs, order) {
  const live = (Array.isArray(logs) ? logs : []).filter(Boolean);
  if (!live.length) return null;
  return live.slice().sort((a, b) => (
    priorityIndex(order, a.deviceKey) - priorityIndex(order, b.deviceKey)
    || (b.durationSeconds || 0) - (a.durationSeconds || 0)
  ))[0];
}

/**
 * Recompute primaryLogId + re-surface the summary for every multi-log dive from
 * the current priority order. Called after the order changes.
 */
export async function resurfaceForPriority(storage = AsyncStorage) {
  const order = await loadComputerPriority(storage);
  const index = await loadIndex(storage);
  for (const row of index) {
    if (!(row.logCount > 1)) continue;
    // eslint-disable-next-line no-await-in-loop
    const dive = await loadDive(row.id, storage);
    if (!dive) continue;
    // eslint-disable-next-line no-await-in-loop
    const logs = await loadLogsForDive(dive, storage);
    const primary = pickPrimaryLog(logs, order);
    if (!primary || primary.id === dive.primaryLogId) continue;
    // eslint-disable-next-line no-await-in-loop
    await saveDive(surfaceLogOntoDive({ ...dive, primaryLogId: primary.id }, primary), storage);
  }
}

// ---------------------------------------------------------------------------
// per-device clock corrections
// ---------------------------------------------------------------------------

export async function loadDeviceTimeCorrections(storage = AsyncStorage) {
  const rows = parseJson(await storage.getItem(DIVE_LOG_CORRECTIONS_KEY), []);
  return Array.isArray(rows) ? rows : [];
}

export async function saveDeviceTimeCorrection(entry, storage = AsyncStorage) {
  const rows = await loadDeviceTimeCorrections(storage);
  rows.push({ ...entry, decidedAt: entry.decidedAt || new Date().toISOString() });
  await storage.setItem(DIVE_LOG_CORRECTIONS_KEY, JSON.stringify(rows));
  return rows;
}

/**
 * The other dives that took the same clock decision as one log: every live
 * dive where the same physical computer has a log carrying exactly the same
 * (non-zero) correction alongside a log from another computer. That is what a
 * "Which clock is correct?" answer in the duplicate review wrote across a
 * whole trip, so it is also what one corrected answer should undo.
 *
 * @returns {Promise<string[]>} dive ids, including the given dive's own
 */
export async function findDivesSharingClockCorrection(device, correctionMinutes, storage = AsyncStorage) {
  if (!correctionMinutes) return [];
  const bundles = await loadLogbookBundle(storage);
  return bundles
    .filter(({ dive, logs }) => !dive.deletedAt
      && logs.some((log) => sameComputer(log.device, device) && (log.timeCorrectionMinutes || 0) === correctionMinutes)
      && logs.some((log) => !sameComputer(log.device, device)))
    .map(({ dive }) => dive.id);
}

/**
 * Make `device` the computer with the right clock on each of `diveIds`.
 *
 * Only the *difference* between the computers' clocks is known from the
 * matching; which one is right is a human answer. So this re-bases every
 * log's correction on that computer: its own correction goes to zero, and
 * every other log moves by the same amount, keeping them lined up with each
 * other. The dive's start time follows its primary log. A snapshot is taken
 * first, so the change can be rolled back from the logbook's backups.
 *
 * @returns {Promise<string[]>} the dive ids that actually changed
 */
export async function setClockReference(diveIds, device, storage = AsyncStorage) {
  const ids = [...new Set((Array.isArray(diveIds) ? diveIds : [diveIds]).filter(Boolean))];
  if (!ids.length) return [];
  await snapshotLogbook(storage);
  const changed = [];
  for (const id of ids) {
    // eslint-disable-next-line no-await-in-loop
    const dive = await loadDive(id, storage);
    if (!dive || dive.deletedAt) continue;
    // eslint-disable-next-line no-await-in-loop
    const logs = await loadLogsForDive(dive, storage);
    const reference = logs.find((log) => sameComputer(log.device, device));
    const shift = reference?.timeCorrectionMinutes || 0;
    if (!shift) continue;
    const corrected = [];
    for (const log of logs) {
      // eslint-disable-next-line no-await-in-loop
      corrected.push(await saveLog(withTimeCorrection(log, (log.timeCorrectionMinutes || 0) - shift), storage));
    }
    const primary = corrected.find((log) => log.id === dive.primaryLogId) || corrected[0];
    // eslint-disable-next-line no-await-in-loop
    await saveDive(surfaceLogOntoDive(dive, primary), storage);
    changed.push(id);
  }
  return changed;
}

// ---------------------------------------------------------------------------
// fingerprints (incremental re-download; keyed by advertised BLE name)
// ---------------------------------------------------------------------------

function fingerprintKey(deviceName) {
  return `${DIVE_LOG_FINGERPRINT_PREFIX}${deviceName || ''}`;
}

export async function loadFingerprint(deviceName, storage = AsyncStorage) {
  return (await storage.getItem(fingerprintKey(deviceName))) || null;
}
export async function saveFingerprint(deviceName, fingerprintBase64, storage = AsyncStorage) {
  if (!deviceName || !fingerprintBase64) return;
  await storage.setItem(fingerprintKey(deviceName), String(fingerprintBase64));
}
export async function clearFingerprint(deviceName, storage = AsyncStorage) {
  await storage.removeItem(fingerprintKey(deviceName));
}

// ---------------------------------------------------------------------------
// last-known BLE peripheral id (keyed by advertised name, like fingerprints)
// ---------------------------------------------------------------------------
//
// Once a dive computer is bonded, iOS/CoreBluetooth can stop returning it from
// a plain discovery scan (it excludes anything it still — or again — considers
// connected/bonded from general scan results; a well-known Suunto EON/D5 BLE
// quirk makes this common). Remembering the peripheral id from the last
// successful connect lets the app reconnect to it directly (connectToDevice by
// id, which iOS resolves via its bonded-peripheral list) instead of requiring
// it to reappear in a fresh scan.

function lastDeviceKey(deviceName) {
  return `${DIVE_LOG_LAST_DEVICE_PREFIX}${deviceName || ''}`;
}

export async function saveLastDeviceId(deviceName, deviceId, storage = AsyncStorage) {
  if (!deviceName || !deviceId) return;
  const known = await loadKnownDevices(storage);
  const saved = { name: String(deviceName), id: String(deviceId) };
  const next = known.some((d) => d.id === saved.id)
    ? known.map((d) => d.id === saved.id ? saved : d)
    : [...known, saved];
  await storage.setItem(DIVE_LOG_SAVED_DEVICES_KEY, JSON.stringify(next));
  await storage.setItem(lastDeviceKey(deviceName), String(deviceId));
}

/** Saved computers are identified by peripheral ID, never by shared model name.
 * Migrate successful connections once; an empty registry stays empty after forget. */
export async function loadKnownDevices(storage = AsyncStorage) {
  const raw = await storage.getItem(DIVE_LOG_SAVED_DEVICES_KEY);
  if (raw !== null) {
    const saved = JSON.parse(raw);
    if (!Array.isArray(saved)) throw new Error('Saved computer list could not be read.');
    return [...new Map(saved.filter((d) => typeof d?.id === 'string' && d.id && typeof d.name === 'string' && d.name)
      .map((d) => [d.id, { id: d.id, name: d.name }])).values()];
  }
  const keys = (await storage.getAllKeys()) || [];
  const mine = keys.filter((key) => key.startsWith(DIVE_LOG_LAST_DEVICE_PREFIX));
  const pairs = typeof storage.multiGet === 'function'
    ? await storage.multiGet(mine)
    : await Promise.all(mine.map(async (key) => [key, await storage.getItem(key)]));
  const known = [...new Map(pairs
    .map(([key, id]) => ({ name: key.slice(DIVE_LOG_LAST_DEVICE_PREFIX.length), id }))
    .filter((d) => d.name && d.id).map((d) => [d.id, d])).values()];
  await storage.setItem(DIVE_LOG_SAVED_DEVICES_KEY, JSON.stringify(known));
  return known;
}

/** Only remove the shortcut; logbook records and OS Bluetooth bonds stay intact. */
export async function forgetKnownDevice(deviceId, storage = AsyncStorage) {
  const known = await loadKnownDevices(storage);
  await storage.setItem(DIVE_LOG_SAVED_DEVICES_KEY, JSON.stringify(known.filter((d) => d.id !== deviceId)));
}

// ---------------------------------------------------------------------------
// resolved vendor/model (keyed by advertised name, like fingerprints)
// ---------------------------------------------------------------------------
//
// A BLE dive computer is matched to a libdivecomputer descriptor by pattern-
// matching its advertised name — fragile for families (Pelagic/Aqualung in
// particular) that advertise little more than a serial number. Once a
// download actually succeeds, the native layer reports back exactly which
// vendor/product it resolved to; remembering that lets future downloads for
// the same name skip name-guessing entirely and ask for that exact model.

function modelKey(deviceName) {
  return `${DIVE_LOG_MODEL_PREFIX}${deviceName || ''}`;
}

export async function loadKnownModel(deviceName, storage = AsyncStorage) {
  const raw = await storage.getItem(modelKey(deviceName));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed?.vendor && parsed?.product ? parsed : null;
  } catch {
    return null;
  }
}
export async function saveKnownModel(deviceName, vendor, product, storage = AsyncStorage) {
  if (!deviceName || !vendor || !product) return;
  await storage.setItem(modelKey(deviceName), JSON.stringify({ vendor, product }));
}

function fingerprintTokens(log) {
  return [...new Set([log?.fingerprint, ...(log?.mergedFingerprints || [])]
    .filter(Boolean)
    .map((fingerprint) => `${log.deviceKey || deviceKeyOf(log.device) || ''}|${fingerprint}`))];
}

export function negativeMatchPair(a, b) {
  if (!a || !b || a === b) return null;
  return JSON.stringify([String(a), String(b)].sort());
}

export async function loadNegativeMatches(storage = AsyncStorage) {
  const rows = parseJson(await storage.getItem(DIVE_LOG_NEGATIVE_MATCH_KEY), []);
  return new Set(Array.isArray(rows) ? rows.filter((value) => typeof value === 'string') : []);
}

async function saveNegativeMatches(matches, storage) {
  const values = [...matches].sort();
  await storage.setItem(DIVE_LOG_NEGATIVE_MATCH_KEY, JSON.stringify(values));
  return values;
}

function negativeMatchTokens(value) {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) && parsed.length === 2 && parsed.every((token) => typeof token === 'string')
      ? parsed
      : [];
  } catch {
    return [];
  }
}

/** Remove separation decisions involving logs that are being discarded. */
export async function removeNegativeMatchesForLogs(logs, storage = AsyncStorage) {
  const removedTokens = new Set((logs || []).flatMap(fingerprintTokens));
  if (!removedTokens.size) return loadNegativeMatches(storage);
  const matches = await loadNegativeMatches(storage);
  const kept = new Set([...matches].filter((value) => (
    !negativeMatchTokens(value).some((token) => removedTokens.has(token))
  )));
  if (kept.size !== matches.size) await saveNegativeMatches(kept, storage);
  return kept;
}

/** Drop markers whose fingerprint tokens no longer exist in any stored log. */
export async function pruneNegativeMatches(storage = AsyncStorage) {
  const keys = (await storage.getAllKeys()) || [];
  const liveTokens = new Set();
  for (const key of keys.filter((value) => value.startsWith(DIVE_LOG_LOG_PREFIX))) {
    const id = key.slice(DIVE_LOG_LOG_PREFIX.length);
    // eslint-disable-next-line no-await-in-loop
    const log = await loadLog(id, storage);
    if (log) fingerprintTokens(log).forEach((token) => liveTokens.add(token));
  }
  const matches = await loadNegativeMatches(storage);
  const kept = new Set([...matches].filter((value) => {
    const pair = negativeMatchTokens(value);
    return pair.length === 2 && pair.every((token) => liveTokens.has(token));
  }));
  if (kept.size !== matches.size) await saveNegativeMatches(kept, storage);
  return kept;
}

export function logsHaveNegativeMatch(logsA, logsB, matches) {
  const known = matches instanceof Set ? matches : new Set(matches || []);
  for (const a of (logsA || []).flatMap(fingerprintTokens)) {
    for (const b of (logsB || []).flatMap(fingerprintTokens)) {
      const pair = negativeMatchPair(a, b);
      if (pair && known.has(pair)) return true;
    }
  }
  return false;
}

export async function recordNegativeMatch(logsA, logsB, storage = AsyncStorage) {
  const matches = await loadNegativeMatches(storage);
  for (const a of (logsA || []).flatMap(fingerprintTokens)) {
    for (const b of (logsB || []).flatMap(fingerprintTokens)) {
      const pair = negativeMatchPair(a, b);
      if (pair) matches.add(pair);
    }
  }
  return saveNegativeMatches(matches, storage);
}

export async function recordNegativeMatchesForDives(diveIds, storage = AsyncStorage) {
  const bundles = [];
  for (const id of [...new Set(diveIds || [])]) {
    // eslint-disable-next-line no-await-in-loop
    const dive = await loadDive(id, storage);
    if (!dive) continue;
    // eslint-disable-next-line no-await-in-loop
    bundles.push(await loadLogsForDive(dive, storage));
  }
  for (let i = 0; i < bundles.length; i += 1) {
    for (let j = i + 1; j < bundles.length; j += 1) {
      // eslint-disable-next-line no-await-in-loop
      await recordNegativeMatch(bundles[i], bundles[j], storage);
    }
  }
  return loadNegativeMatches(storage);
}

/** Split a merged Dive into one canonical Dive per physical computer. */
export async function splitDive(diveId, { by = 'computer' } = {}, storage = AsyncStorage) {
  const dive = await loadDive(diveId, storage);
  if (!dive || dive.deletedAt) return [];
  const logs = await loadLogsForDive(dive, storage);
  if (logs.length < 2) return [dive];

  const groups = [];
  for (const log of logs) {
    const group = by === 'log' ? null : groups.find((items) => sameComputer(items[0].device, log.device));
    if (group) group.push(log); else groups.push([log]);
  }
  if (groups.length < 2) return [dive];

  for (let i = 0; i < groups.length; i += 1) {
    for (let j = i + 1; j < groups.length; j += 1) {
      // eslint-disable-next-line no-await-in-loop
      await recordNegativeMatch(groups[i], groups[j], storage);
    }
  }

  const split = [];
  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i];
    const primary = group.find((log) => log.id === dive.primaryLogId)
      || group.slice().sort((a, b) => (b.durationSeconds || 0) - (a.durationSeconds || 0))[0];
    const base = i === 0
      ? normalizeDive({ ...dive, logIds: group.map((log) => log.id), primaryLogId: primary.id })
      : createDive({ ...dive, id: undefined, deletedAt: null, logIds: group.map((log) => log.id), primaryLogId: primary.id });
    const next = surfaceLogOntoDive(base, primary);
    for (const log of group) {
      // eslint-disable-next-line no-await-in-loop
      await saveLog({ ...log, diveId: next.id }, storage);
    }
    // eslint-disable-next-line no-await-in-loop
    split.push(await saveDive(next, storage));
  }
  await refreshIndexRows(split.map((item) => item.id), storage);
  return split;
}

// ---------------------------------------------------------------------------
// maintenance
// ---------------------------------------------------------------------------

function isSnapshotKey(key) {
  return key.startsWith(DIVE_LOG_SNAPSHOT_PREFIX);
}

function isLogbookDataKey(key) {
  return key.startsWith('@dmz-scuba/dive-log/') && !isSnapshotKey(key);
}

/** Store a raw, restorable logbook backup and retain only the newest three. */
export async function snapshotLogbook(storage = AsyncStorage) {
  const keys = ((await storage.getAllKeys()) || []).filter(isLogbookDataKey).sort();
  const entries = {};
  for (const key of keys) {
    // eslint-disable-next-line no-await-in-loop
    const value = await storage.getItem(key);
    if (value != null) entries[key] = value;
  }
  const snapshotMs = Math.max(Date.now(), lastSnapshotMs + 1);
  lastSnapshotMs = snapshotMs;
  const createdAt = new Date(snapshotMs).toISOString();
  const id = `${snapshotMs}-${Math.random().toString(36).slice(2, 10)}`;
  const snapshot = { id, createdAt, entries };
  await storage.setItem(`${DIVE_LOG_SNAPSHOT_PREFIX}${id}`, JSON.stringify(snapshot));

  const snapshots = await listSnapshots(storage);
  const expired = snapshots.slice(3).map((item) => `${DIVE_LOG_SNAPSHOT_PREFIX}${item.id}`);
  await removeKeys(expired, storage);
  return { id, createdAt, keyCount: keys.length };
}

export async function listSnapshots(storage = AsyncStorage) {
  const keys = ((await storage.getAllKeys()) || []).filter(isSnapshotKey);
  const snapshots = [];
  for (const key of keys) {
    // eslint-disable-next-line no-await-in-loop
    const parsed = parseJson(await storage.getItem(key), null);
    if (!parsed || typeof parsed.id !== 'string' || !parsed.entries || typeof parsed.entries !== 'object') continue;
    snapshots.push({ id: parsed.id, createdAt: parsed.createdAt || '', keyCount: Object.keys(parsed.entries).length });
  }
  return snapshots.sort((a, b) => String(b.id).localeCompare(String(a.id)));
}

export async function restoreSnapshot(id, storage = AsyncStorage) {
  const parsed = parseJson(await storage.getItem(`${DIVE_LOG_SNAPSHOT_PREFIX}${id}`), null);
  if (!parsed || parsed.id !== id || !parsed.entries || typeof parsed.entries !== 'object') {
    throw new Error('Logbook backup not found or invalid.');
  }
  // Preserve the state being replaced, including photo links, for undo.
  await snapshotLogbook(storage);
  const currentKeys = ((await storage.getAllKeys()) || []).filter(isLogbookDataKey);
  await removeKeys(currentKeys, storage);
  for (const [key, value] of Object.entries(parsed.entries)) {
    if (!isLogbookDataKey(key) || typeof value !== 'string') continue;
    // eslint-disable-next-line no-await-in-loop
    await storage.setItem(key, value);
  }
  return { id, restored: Object.keys(parsed.entries).length };
}

/**
 * Add a JSON backup to the current logbook. Existing records are never
 * replaced: colliding ids are remapped and all references are rewritten.
 * A raw snapshot is taken first so the additive import remains recoverable.
 */
export async function restoreJsonBackup(raw, storage = AsyncStorage) {
  const backup = parseJsonBackup(raw);
  await snapshotLogbook(storage);
  const existingDiveIds = new Set((await loadIndex(storage)).map((row) => row.id));
  const existingLogIds = new Set();
  const allKeys = (await storage.getAllKeys()) || [];
  for (const key of allKeys.filter((item) => item.startsWith(DIVE_LOG_LOG_PREFIX))) {
    existingLogIds.add(key.slice(DIVE_LOG_LOG_PREFIX.length));
  }
  const diveIds = new Map();
  const logIds = new Map();
  for (const source of backup.dives) diveIds.set(source.id, existingDiveIds.has(source.id) ? createId() : source.id);
  for (const source of backup.computerLogs) logIds.set(source.id, existingLogIds.has(source.id) ? createId() : source.id);

  const importedLogs = [];
  for (const source of backup.computerLogs) {
    const log = normalizeComputerLog({ ...source, id: logIds.get(source.id), diveId: source.diveId ? (diveIds.get(source.diveId) || source.diveId) : null });
    // eslint-disable-next-line no-await-in-loop
    await saveLog(log, storage);
    importedLogs.push(log);
  }
  const importedDives = [];
  for (const source of backup.dives) {
    const id = diveIds.get(source.id);
    const dive = normalizeDive({ ...source, id, logIds: source.logIds.map((logId) => logIds.get(logId) || logId), primaryLogId: source.primaryLogId ? (logIds.get(source.primaryLogId) || source.primaryLogId) : null });
    // eslint-disable-next-line no-await-in-loop
    await saveDive(dive, storage);
    importedDives.push(dive);
  }
  return { importedDives, importedLogs, remappedDives: [...diveIds].filter(([from, to]) => from !== to).length, remappedLogs: [...logIds].filter(([from, to]) => from !== to).length };
}

/**
 * Rebuild the index by scanning storage for every dive-v2 key — NOT from the
 * current index — so it also recovers dives that were written without an index
 * row. Used on mount when an orphan is detected and after a bulk import.
 */
export async function rebuildIndex(storage = AsyncStorage) {
  const keys = (await storage.getAllKeys()) || [];
  const ids = keys
    .filter((k) => k.startsWith(DIVE_LOG_DIVE_PREFIX))
    .map((k) => k.slice(DIVE_LOG_DIVE_PREFIX.length));
  const rows = [];
  for (const id of ids) {
    // eslint-disable-next-line no-await-in-loop
    const dive = await loadDive(id, storage);
    if (!dive) continue;
    // eslint-disable-next-line no-await-in-loop
    const logs = await loadLogsForDive(dive, storage);
    rows.push(indexRowFromDive(dive, logs));
  }
  await writeIndex(rows, storage);
  return rows;
}

/** Count of dive-v2 records in storage (to detect index orphans). */
export async function countStoredDives(storage = AsyncStorage) {
  const keys = (await storage.getAllKeys()) || [];
  return keys.filter((k) => k.startsWith(DIVE_LOG_DIVE_PREFIX)).length;
}

async function removeKeys(keys, storage) {
  if (!keys.length) return;
  if (typeof storage.multiRemove === 'function') {
    await storage.multiRemove(keys);
    return;
  }
  await Promise.all(keys.map((key) => storage.removeItem(key)));
}

/** Wipe every dive-log key, v1 backup included. Dev reset — irreversible. */
export async function clearAll(storage = AsyncStorage) {
  const keys = (await storage.getAllKeys()) || [];
  const mine = keys.filter(
    (key) => key === DIVE_LOG_INDEX_KEY
      || key === DIVE_LOG_CORRECTIONS_KEY
      || key === DIVE_LOG_NEGATIVE_MATCH_KEY
      || key === DIVE_LOG_SAVED_DEVICES_KEY
      || key === V1_INDEX_KEY
      || key.startsWith(DIVE_LOG_DIVE_PREFIX)
      || key.startsWith(DIVE_LOG_LOG_PREFIX)
      || key.startsWith(DIVE_LOG_FINGERPRINT_PREFIX)
      || key.startsWith(DIVE_LOG_LAST_DEVICE_PREFIX)
      || key.startsWith(DIVE_LOG_MODEL_PREFIX)
      || key.startsWith(V1_ENTRY_PREFIX),
  );
  await removeKeys(mine, storage);
  // Leave a v2 marker so migrateToV2 doesn't rebuild from a stale v1 backup.
  await storage.setItem(DIVE_LOG_INDEX_KEY, '[]');
}

/**
 * Hard-delete soft-deleted dives (and their logs, index rows) plus every
 * per-computer fingerprint marker. Keeps live dives. Returns how many dives went.
 */
export async function purgeDeleted(storage = AsyncStorage) {
  await snapshotLogbook(storage);
  const index = await loadIndex(storage);
  const dead = index.filter((row) => row.deletedAt);
  const deadIds = new Set(dead.map((row) => row.id));
  const logKeysToDrop = [];
  for (const row of dead) {
    // eslint-disable-next-line no-await-in-loop
    const dive = await loadDive(row.id, storage);
    for (const lid of dive?.logIds || []) {
      // eslint-disable-next-line no-await-in-loop
      const log = await loadLog(lid, storage);
      // Only drop a log if it still belongs to a dead dive — a merge may have
      // reassigned it to a live dive without clearing this stale logIds entry.
      if (!log || deadIds.has(log.diveId) || !log.diveId) logKeysToDrop.push(logKey(lid));
    }
  }
  await removeKeys([
    ...dead.map((row) => diveKey(row.id)),
    ...logKeysToDrop,
  ], storage);
  // fingerprint markers are keyed by BLE name, not dive — clear them all so a
  // re-download of a purged dive isn't skipped.
  const allKeys = (await storage.getAllKeys()) || [];
  await removeKeys(allKeys.filter((k) => k.startsWith(DIVE_LOG_FINGERPRINT_PREFIX)), storage);

  await rebuildIndex(storage);
  await pruneNegativeMatches(storage);

  return dead.length;
}

// ---------------------------------------------------------------------------
// v1 -> v2 migration (one-time; v1 keys left in place as a backup)
// ---------------------------------------------------------------------------

async function loadV1Entries(storage) {
  const rows = parseJson(await storage.getItem(V1_INDEX_KEY), []);
  const ids = Array.isArray(rows) ? rows.map((r) => r && r.id).filter(Boolean) : [];
  const raw = await Promise.all(ids.map((id) => storage.getItem(`${V1_ENTRY_PREFIX}${id}`)));
  return raw.map((r) => parseJson(r, null)).filter(Boolean).map(normalizeDiveRecord);
}

/** True once a v2 index exists (migration done or fresh install). */
export async function isMigratedToV2(storage = AsyncStorage) {
  return (await storage.getItem(DIVE_LOG_INDEX_KEY)) != null;
}

/**
 * Turn every v1 record into a Dive; `source:'computer'` records also spawn a
 * ComputerLog carrying the profile + device. Idempotent: does nothing once a v2
 * index exists.
 */
export async function migrateToV2(storage = AsyncStorage) {
  if (await isMigratedToV2(storage)) return { migrated: 0, alreadyDone: true };

  const entries = await loadV1Entries(storage);
  for (const entry of entries) {
    const isComputer = entry.source === 'computer' && entry.device;
    const diveBase = createDive({
      id: entry.id,
      createdAt: entry.createdAt,
      deletedAt: entry.deletedAt,
      sync: entry.sync,
      source: isComputer ? 'computer' : (entry.source === 'computer' ? 'manual' : entry.source),
      number: entry.number,
      startTime: entry.startTime,
      timezoneOffsetMinutes: entry.timezoneOffsetMinutes,
      durationSeconds: entry.durationSeconds,
      surfaceIntervalSeconds: entry.surfaceIntervalSeconds,
      site: entry.site,
      operator: entry.operator,
      buddies: entry.buddies,
      water: entry.water,
      atmosphericBar: entry.atmosphericBar,
      gas: entry.gas,
      diveMode: entry.diveMode,
      decoModel: entry.decoModel,
      gear: entry.gear,
      rating: entry.rating,
      notes: entry.notes,
      tags: entry.tags,
    });

    if (isComputer) {
      const log = await saveLog(createComputerLog({
        diveId: entry.id,
        device: {
          vendor: entry.device.vendor,
          product: entry.device.product,
          serial: entry.device.serial || '',
        },
        fingerprint: entry.device.fingerprint,
        downloadedAt: entry.createdAt,
        reportedStartTime: entry.startTime,
        timezoneOffsetMinutes: entry.timezoneOffsetMinutes,
        durationSeconds: entry.durationSeconds,
        surfaceIntervalSeconds: entry.surfaceIntervalSeconds,
        water: entry.water,
        atmosphericBar: entry.atmosphericBar,
        gas: entry.gas,
        diveMode: entry.diveMode,
        decoModel: entry.decoModel,
        profile: entry.profile,
      }), storage); // eslint-disable-line no-await-in-loop
      diveBase.logIds = [log.id];
      diveBase.primaryLogId = log.id;
    }

    const dive = normalizeDive(diveBase);
    await storage.setItem(diveKey(dive.id), JSON.stringify(dive)); // eslint-disable-line no-await-in-loop
  }

  await rebuildIndex(storage);
  return { migrated: entries.length, alreadyDone: false };
}
