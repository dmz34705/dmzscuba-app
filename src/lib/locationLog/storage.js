// AsyncStorage persistence for the background location breadcrumb log.
//
// Deliberately tiny and separate from src/lib/diveLog/storage.js: this data
// has nothing to do with a dive record until someone chooses to link one, and
// keeping it isolated means a full logbook wipe (clearAll in diveLog/storage)
// doesn't have to know this exists, and vice versa.
//
// Every function is a pure function of a storage backend (getItem/setItem/
// removeItem), like diveLog/storage.js, so tests can pass an in-memory mock.

import AsyncStorage from '@react-native-async-storage/async-storage';

export const LOCATION_LOG_KEY = '@dmz-scuba/location-log-v1';
export const LOCATION_SUGGESTION_HANDLED_KEY = '@dmz-scuba/location-suggestion-handled-v1';

// Bound dense recording as well as age. Serialize mutations so foreground
// captures cannot overwrite a concurrently delivered background batch.
export const MAX_LOCATION_POINTS = 10000;
const pendingWrites = new WeakMap();
function updatePoints(storage, change) {
  const previous = pendingWrites.get(storage) || Promise.resolve();
  const next = previous.catch(() => {}).then(async () => {
    const points = await loadLocationPoints(storage);
    await saveLocationPoints(change(points).slice(-MAX_LOCATION_POINTS), storage);
  });
  pendingWrites.set(storage, next);
  return next;
}

export async function loadLocationPoints(storage = AsyncStorage) {
  try {
    const raw = await storage.getItem(LOCATION_LOG_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function saveLocationPoints(points, storage = AsyncStorage) {
  await storage.setItem(LOCATION_LOG_KEY, JSON.stringify(points));
}

export async function appendLocationPoints(points, maxAgeMs, storage = AsyncStorage) {
  const valid = points.filter((p) => p && Number.isFinite(p.lat) && Math.abs(p.lat) <= 90
    && Number.isFinite(p.lon) && Math.abs(p.lon) <= 180 && Number.isFinite(p.t));
  if (!valid.length) return;
  const cutoff = Date.now() - Math.max(0, maxAgeMs || 0);
  return updatePoints(storage, (existing) => [...existing, ...valid]
    .filter((p) => !(maxAgeMs > 0) || p.t >= cutoff).sort((a, b) => a.t - b.t));
}
export async function appendLocationPoint(point, maxAgeMs, storage = AsyncStorage) {
  return appendLocationPoints([point], maxAgeMs, storage);
}
export async function pruneLocationPoints(maxAgeMs, storage = AsyncStorage) {
  if (!(maxAgeMs > 0)) return;
  const cutoff = Date.now() - maxAgeMs;
  return updatePoints(storage, (points) => points.filter((p) => p.t >= cutoff));
}
export async function clearLocationPoints(storage = AsyncStorage) {
  return updatePoints(storage, () => []);
}

export async function loadHandledLocationDiveIds(storage = AsyncStorage) {
  try {
    const raw = await storage.getItem(LOCATION_SUGGESTION_HANDLED_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string' && id) : [];
  } catch {
    return [];
  }
}

/** Remember both accepted and explicitly skipped suggestions. */
export async function markLocationSuggestionHandled(diveId, storage = AsyncStorage) {
  if (!diveId) return;
  const ids = await loadHandledLocationDiveIds(storage);
  if (ids.includes(diveId)) return;
  ids.push(diveId);
  await storage.setItem(LOCATION_SUGGESTION_HANDLED_KEY, JSON.stringify(ids));
}
