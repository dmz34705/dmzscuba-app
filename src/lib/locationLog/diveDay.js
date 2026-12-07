// Device-local temporary override; never synced as an account preference.
export const DIVE_DAY_KEY = '@dmz-scuba/location-dive-day-v1';
export const DIVE_DAY_DURATIONS = [2, 4, 8, 12, 24];
export const DIVE_DAY_LEVELS = [
  { key: 'saver', label: 'Battery Saver', accuracy: 'High', distance: 100, interval: 120000, description: 'Accurate fixes with fewer updates: about 100 m of movement / 2 minutes on Android.' },
  { key: 'balanced', label: 'Balanced', accuracy: 'High', distance: 25, interval: 30000, description: 'More detail around entry points: about 25 m of movement / 30 seconds on Android.' },
  { key: 'detailed', label: 'Detailed', accuracy: 'Highest', distance: 10, interval: 10000, description: 'Most detail and highest battery use: about 10 m of movement / 10 seconds on Android.' },
];
export function createDiveDay(level = 'balanced', hours = 8, now = Date.now()) {
  if (!DIVE_DAY_LEVELS.some((item) => item.key === level) || !DIVE_DAY_DURATIONS.includes(hours)) throw new Error('Choose a recording level and duration.');
  return { level, startedAt: now, expiresAt: now + hours * 3600000 };
}
export function activeDiveDay(session, now = Date.now()) {
  return session && DIVE_DAY_LEVELS.some((item) => item.key === session.level)
    && Number.isFinite(session.startedAt) && Number.isFinite(session.expiresAt)
    && session.startedAt <= now && session.expiresAt > now
    && session.expiresAt - session.startedAt <= 24 * 3600000 ? session : null;
}
export function locationTrackingOptions(Location, session = null) {
  const level = DIVE_DAY_LEVELS.find((item) => item.key === session?.level);
  return {
    accuracy: Location.Accuracy[level?.accuracy || 'Balanced'],
    distanceInterval: level?.distance ?? 250,
    timeInterval: level?.interval ?? 20 * 60 * 1000,
    pausesUpdatesAutomatically: false,
    showsBackgroundLocationIndicator: Boolean(level),
    activityType: Location.ActivityType.Other,
    foregroundService: {
      notificationTitle: level ? 'DMZ Scuba — Dive Day' : 'DMZ Scuba',
      notificationBody: level ? 'Recording detailed locations for your dive day.' : 'Logging coarse location to suggest dive site locations later.',
    },
  };
}
