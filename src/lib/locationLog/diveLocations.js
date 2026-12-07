export function normalizeFix(raw, fallbackSource = 'computer') {
  if (!raw || !Number.isFinite(raw.latitude) || !Number.isFinite(raw.longitude)
    || Math.abs(raw.latitude) > 90 || Math.abs(raw.longitude) > 180) return null;
  return {
    latitude: raw.latitude, longitude: raw.longitude,
    accuracyMeters: Number.isFinite(raw.accuracyMeters) && raw.accuracyMeters >= 0 ? raw.accuracyMeters : null,
    recordedAt: Number.isFinite(raw.recordedAt) ? raw.recordedAt : null,
    source: ['computer', 'phone', 'manual'].includes(raw.source) ? raw.source : fallbackSource,
  };
}
export function normalizeDiveLocations(raw) {
  return { entry: normalizeFix(raw?.entry), exit: normalizeFix(raw?.exit), computer: normalizeFix(raw?.computer), breadcrumb: normalizeFix(raw?.breadcrumb, 'phone') };
}
export function mergeDiveLocations(current, incoming) {
  const a = normalizeDiveLocations(current), b = normalizeDiveLocations(incoming);
  return Object.fromEntries(Object.keys(a).map((key) => [key,
    !a[key] || (a[key].source === 'phone' && b[key]?.source === 'computer') ? b[key] || a[key] : a[key]]));
}
// Tight time window: a mid-dive boat point must not become an entry or exit.
export function phoneDiveEndpoints(points, dive, windowMs = 10 * 60000) {
  const start = Date.parse(dive?.startTime);
  if (!Number.isFinite(start)) return { entry: null, exit: null };
  const end = start + Math.max(0, dive.durationSeconds || 0) * 1000;
  const usable = (Array.isArray(points) ? points : []).filter((p) => Number.isFinite(p.t)
    && Number.isFinite(p.accuracyMeters) && p.accuracyMeters >= 0 && p.accuracyMeters <= 100
    && normalizeFix({ latitude: p.lat, longitude: p.lon }));
  const closest = (target, exclude = null) => usable.filter((p) => Math.abs(p.t - target) <= windowMs && p !== exclude)
    .sort((a, b) => Math.abs(a.t - target) - Math.abs(b.t - target) || a.accuracyMeters - b.accuracyMeters)[0] || null;
  const entry = closest(start), exit = dive.durationSeconds > 0 ? closest(end, entry) : null;
  const fix = (p) => p ? normalizeFix({ latitude: p.lat, longitude: p.lon, accuracyMeters: p.accuracyMeters, recordedAt: p.t, source: 'phone' }) : null;
  return { entry: fix(entry), exit: fix(exit) };
}
