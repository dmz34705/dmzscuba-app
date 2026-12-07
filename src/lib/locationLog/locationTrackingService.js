// Starts/stops the background location breadcrumb log and handles the
// permission dance. The actual point storage lives in backgroundTask.js's
// TaskManager callback — this module is the control surface the Settings
// toggle drives.

import AsyncStorage from '@react-native-async-storage/async-storage';
import { activeDiveDay, createDiveDay, DIVE_DAY_KEY, locationTrackingOptions } from './diveDay';

import { LOCATION_RETENTION_MS, LOCATION_TASK_NAME } from './backgroundTask';
import { appendLocationPoint, loadLocationPoints, pruneLocationPoints } from './storage';

// Both expo-location and expo-task-manager eagerly call requireNativeModule()
// the moment they're imported — not just when a function runs — so a build
// that predates this feature throws synchronously on a plain `import`. This
// file is reached via a static import chain (SettingsScreen -> here) that
// Metro bundles eagerly regardless of whether Settings ever renders, so an
// uncaught throw here is exactly as fatal to app boot as the same mistake
// in backgroundTask.js. require() inside try/catch, same pattern
// diveComputerBle.js already uses for react-native-ble-plx.
let Location = null;
let TaskManager = null;
try {
  // eslint-disable-next-line global-require
  Location = require('expo-location');
  // eslint-disable-next-line global-require
  TaskManager = require('expo-task-manager');
} catch {
  Location = null;
  TaskManager = null;
}

let expiryTimer = null;
export async function getDiveDaySession() {
  try { return JSON.parse(await AsyncStorage.getItem(DIVE_DAY_KEY) || 'null'); }
  catch { return null; }
}
async function trackingOptions() {
  const session = activeDiveDay(await getDiveDaySession());
  clearTimeout(expiryTimer);
  if (session) expiryTimer = setTimeout(() => { endDiveDay().catch(() => {}); }, Math.min(session.expiresAt - Date.now(), 86400000));
  return locationTrackingOptions(Location, session);
}
export async function startDiveDay(level, hours) {
  const status = await getLocationTrackingStatus();
  if (!status.running || status.permission !== 'granted' || !status.servicesEnabled) throw new Error('Enable location logging with background access first.');
  const session = createDiveDay(level, hours);
  const previous = await getDiveDaySession();
  await AsyncStorage.setItem(DIVE_DAY_KEY, JSON.stringify(session));
  try {
    await Location.startLocationUpdatesAsync(LOCATION_TASK_NAME, await trackingOptions());
    return session;
  } catch (error) {
    if (previous) await AsyncStorage.setItem(DIVE_DAY_KEY, JSON.stringify(previous));
    else await AsyncStorage.removeItem(DIVE_DAY_KEY);
    await ensureLocationTracking();
    throw error;
  }
}
export async function endDiveDay() {
  clearTimeout(expiryTimer);
  await AsyncStorage.removeItem(DIVE_DAY_KEY);
  // Never resurrect tracking after the main toggle has been switched off.
  if (await isLocationTrackingRunning()) await Location.startLocationUpdatesAsync(LOCATION_TASK_NAME, await trackingOptions());
}
// Called on background delivery and foreground resume. No JS timer is assumed
// to execute while iOS has suspended the app.
export async function reconcileDiveDayExpiry() {
  const session = await getDiveDaySession();
  if (session && !activeDiveDay(session)) await endDiveDay();
}

/** False in Expo Go / web, or if this build predates the native module being linked. */
export async function isLocationTrackingAvailable() {
  if (!Location || !TaskManager) return false;
  try {
    const [taskManagerAvailable, backgroundLocationAvailable] = await Promise.all([
      TaskManager.isAvailableAsync(),
      Location.isBackgroundLocationAvailableAsync(),
    ]);
    return taskManagerAvailable && backgroundLocationAvailable;
  } catch {
    return false;
  }
}

export async function isLocationTrackingRunning() {
  if (!Location) return false;
  try {
    return await Location.hasStartedLocationUpdatesAsync(LOCATION_TASK_NAME);
  } catch {
    return false;
  }
}

function permissionLabel(foreground, background) {
  if (background?.status === 'granted') return 'granted';
  if (foreground?.status === 'granted') return 'foreground-only';
  return 'denied';
}

/** Read the real native state without displaying a permission prompt. */
export async function getLocationTrackingStatus() {
  const available = await isLocationTrackingAvailable();
  if (!available || !Location) {
    return { available: false, running: false, permission: 'unavailable', servicesEnabled: false };
  }
  try {
    const [foreground, background, running, servicesEnabled] = await Promise.all([
      Location.getForegroundPermissionsAsync(),
      Location.getBackgroundPermissionsAsync(),
      isLocationTrackingRunning(),
      Location.hasServicesEnabledAsync(),
    ]);
    return {
      available: true,
      running,
      permission: permissionLabel(foreground, background),
      servicesEnabled,
    };
  } catch {
    return { available: true, running: false, permission: 'denied', servicesEnabled: false };
  }
}

/**
 * Restore an opted-in background task after an app/client rebuild. This never
 * asks for new permission: it only restarts when the user has already granted
 * background access.
 */
export async function ensureLocationTracking() {
  await pruneLocationPoints(LOCATION_RETENTION_MS).catch(() => {});
  const status = await getLocationTrackingStatus();
  if (!status.available || status.permission !== 'granted' || !status.servicesEnabled) {
    return { ...status, started: status.running };
  }
  try {
    await Location.startLocationUpdatesAsync(LOCATION_TASK_NAME, await trackingOptions());
    return { ...status, running: true, started: true };
  } catch {
    return { ...status, running: false, started: false };
  }
}

/**
 * Record a foreground breadcrumb while the user is actively downloading.
 * This covers the common case where iOS paused background delivery at a dock,
 * while the one-hour correlation window still prevents a later point at home
 * from being attached to an old dive.
 */
export async function captureCurrentLocationBreadcrumb({ precise = false } = {}) {
  if (!Location) return null;
  try {
    const permission = await Location.getForegroundPermissionsAsync();
    if (permission.status !== 'granted') return null;
    let timer;
    const location = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: precise ? Location.Accuracy.High : Location.Accuracy.Balanced }),
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), 12000); }),
    ]).finally(() => clearTimeout(timer));
    if (!location?.coords) return null;
    const point = {
      t: Number.isFinite(location.timestamp) ? location.timestamp : Date.now(),
      lat: location.coords.latitude,
      lon: location.coords.longitude,
      accuracyMeters: Number.isFinite(location.coords.accuracy) ? location.coords.accuracy : null,
    };
    await appendLocationPoint(point, LOCATION_RETENTION_MS);
    return point;
  } catch {
    return null;
  }
}

/** Evidence of recorded points, rather than only task registration status. */
export async function getLocationRecordingSummary() {
  const [status, points, session] = await Promise.all([getLocationTrackingStatus(), loadLocationPoints(), getDiveDaySession()]);
  const latest = points.reduce((value, point) => Math.max(value, point.t || 0), 0);
  return {
    ...status,
    diveDay: activeDiveDay(session),
    pointCount: points.length,
    lastRecordedAt: latest ? new Date(latest).toISOString() : null,
  };
}

/**
 * Requests foreground access first, then background — Apple's own guidance,
 * and in practice the two-step ask reads as far less alarming to a user than
 * a single upfront request for "Always" access.
 * @returns {Promise<'granted'|'foreground-only'|'denied'>}
 */
export async function requestLocationPermissions() {
  if (!Location) return 'denied';
  const foreground = await Location.requestForegroundPermissionsAsync();
  if (foreground.status !== 'granted') return 'denied';
  const background = await Location.requestBackgroundPermissionsAsync();
  return background.status === 'granted' ? 'granted' : 'foreground-only';
}

/** @returns {Promise<{started: boolean, permission: 'granted'|'foreground-only'|'denied'}>} */
export async function startLocationTracking() {
  if (!Location) return { started: false, permission: 'denied' };
  const permission = await requestLocationPermissions();
  if (permission !== 'granted') return { started: false, permission };
  try {
    await Location.startLocationUpdatesAsync(LOCATION_TASK_NAME, await trackingOptions());
    return { started: true, permission };
  } catch {
    return { started: false, permission };
  }
}

export async function stopLocationTracking() {
  clearTimeout(expiryTimer);
  await AsyncStorage.removeItem(DIVE_DAY_KEY);
  if (!Location) return;
  try {
    if (await isLocationTrackingRunning()) {
      await Location.stopLocationUpdatesAsync(LOCATION_TASK_NAME);
    }
  } catch {
    // already stopped, or the task was never registered — nothing to do
  }
}
