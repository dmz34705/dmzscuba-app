// Automatic, storage-free trip grouping for the logbook. Trips are projections
// of dive timestamps: changing the grouping rule never rewrites a dive.

export const DEFAULT_TRIP_GAP_MS = 72 * 60 * 60 * 1000;

function liveTimedRows(rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter((row) => row && !row.deletedAt && Number.isFinite(Date.parse(row.startTime)))
    .slice()
    .sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime) || String(a.id).localeCompare(String(b.id)));
}

function localDayKey(iso) {
  const date = new Date(iso);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function mostCommon(values) {
  const counts = new Map();
  for (const value of values) {
    const name = String(value || '').trim();
    if (!name) continue;
    const key = name.toLocaleLowerCase();
    const current = counts.get(key) || { name, count: 0 };
    current.count += 1;
    counts.set(key, current);
  }
  return [...counts.values()].sort((a, b) => b.count - a.count)[0]?.name || '';
}

function createTrip(rows, destinationForRow) {
  const first = rows[0];
  const last = rows[rows.length - 1];
  const month = new Date(first.startTime).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const destination = mostCommon(rows.map(destinationForRow))
    || mostCommon(rows.map(row => row.siteCountry))
    || mostCommon(rows.map(row => row.siteName));
  const name = destination ? destination + ', ' + month : month;
  return {
    id: `${first.id || first.startTime}--${last.id || last.startTime}`,
    startTime: first.startTime,
    endTime: last.startTime,
    diveDays: new Set(rows.map((row) => localDayKey(row.startTime))).size,
    siteCount: new Set(rows.map(row => row.siteName?.trim()).filter(Boolean)).size,
    name,
    // Detail lists read naturally newest-first, like the rest of the logbook.
    rows: [...rows].sort((a, b) => Date.parse(b.startTime) - Date.parse(a.startTime)),
  };
}

/**
 * Group dives into trips. An adjacent gap greater than 72 hours starts a new
 * trip; a rest day does not. Every dive belongs to exactly one derived trip.
 */
export function deriveDiveTrips(rows, gapMs = DEFAULT_TRIP_GAP_MS, destinationForRow = row => row.siteLocation?.split(',')[0]) {
  const timed = liveTimedRows(rows);
  if (!timed.length) return [];
  const trips = [];
  let current = [];
  let previousMs = null;
  for (const row of timed) {
    const time = Date.parse(row.startTime);
    if (current.length && time - previousMs > gapMs) {
      trips.push(createTrip(current, destinationForRow));
      current = [];
    }
    current.push(row);
    previousMs = time;
  }
  if (current.length) trips.push(createTrip(current, destinationForRow));
  return trips.sort((a, b) => Date.parse(b.endTime) - Date.parse(a.endTime));
}

export function formatTripDateRange(startTime, endTime, locale) {
  const start = new Date(startTime);
  const end = new Date(endTime);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return 'Undated trip';
  const sameDay = localDayKey(startTime) === localDayKey(endTime);
  const sameYear = start.getFullYear() === end.getFullYear();
  const sameMonth = sameYear && start.getMonth() === end.getMonth();
  const monthDay = (date) => date.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
  if (sameDay) return start.toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' });
  if (sameMonth) {
    const month = start.toLocaleDateString(locale, { month: 'short' });
    return `${month} ${start.getDate()}–${end.getDate()}, ${end.getFullYear()}`;
  }
  if (sameYear) return `${monthDay(start)}–${monthDay(end)}, ${end.getFullYear()}`;
  return `${monthDay(start)}, ${start.getFullYear()}–${monthDay(end)}, ${end.getFullYear()}`;
}
