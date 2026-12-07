import { mergeDiveLocations } from '../../lib/locationLog/diveLocations';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { subscribeAccountData } from '../../lib/accountDataSync';

import { createDive, normalizeDive, touchRecord } from '../../lib/diveLog/schema';
import { computeDiveLogStats } from '../../lib/diveLog/stats';
import { computeDiveTrends } from '../../lib/diveLog/diveTrends';
import { reconcileLogbook } from '../../lib/diveLog/reconcileLogbook';
import { checkLogbookIntegrity, repairLogbook } from '../../lib/diveLog/integrity';
import { photoIdentityKeys } from '../../lib/diveLog/photoIdentity';
import { depthAtPhotoTime } from '../../lib/diveLog/photoMatching';
import { removeManagedDivePhoto } from '../../lib/diveLog/photoStorage';
import { buildLocationSuggestions, buildSiteLinkSuggestions } from '../../lib/locationLog/suggestions';
import { loadHandledSiteLinkIds, loadSiteMatcher, markSiteLinkHandled } from '../siteDives/storage';
import { verificationFor } from '../siteDives/siteMatch';
import {
  loadHandledLocationDiveIds,
  loadLocationPoints,
  markLocationSuggestionHandled,
} from '../../lib/locationLog/storage';
import {
  clearAll,
  countStoredDives,
  createDivesFromLogs,
  isMigratedToV2,
  loadAll,
  loadComputerPriority,
  loadDive,
  INDEX_ROW_VERSION,
  loadIndex,
  loadLogsForDive,
  listSnapshots,
  mergeDives,
  migrateToV2,
  purgeDeleted,
  recordNegativeMatchesForDives,
  rebuildIndex,
  resurfaceForPriority,
  restoreSnapshot,
  saveComputerPriority,
  saveDeviceTimeCorrection,
  saveDive,
  setClockReference,
  findDivesSharingClockCorrection,
  softDeleteDive,
  splitDive,
} from '../../lib/diveLog/storage';

export const MANUAL_FOLDER_KEY = '__manual__';
export const ALL_DIVES_KEY = '__all__';

// Groups index rows into one folder per physical dive computer (model + serial),
// plus one folder for hand-entered dives. A dive with logs from two computers
// shows in both computers' folders. Computer folders sort newest-first; Manual
// always sorts last.
function buildFolders(rows, priority = []) {
  const groups = new Map();
  const ensure = (key, seed) => {
    if (!groups.has(key)) groups.set(key, { key, rows: [], ...seed });
    return groups.get(key);
  };

  for (const row of rows) {
    const devices = Array.isArray(row.deviceKeys) ? row.deviceKeys : [];
    if (!devices.length) {
      ensure(MANUAL_FOLDER_KEY, { kind: 'manual', vendor: '', product: '', serial: '' }).rows.push(row);
      continue;
    }
    for (const dk of devices) {
      const [vendor = '', product = '', serial = ''] = String(dk).split('|');
      ensure(dk, { kind: 'computer', vendor, product, serial }).rows.push(row);
    }
  }

  const folders = [...groups.values()].map((g) => {
    const dates = g.rows.map((r) => r.startTime).filter(Boolean).sort();
    const modelName = `${g.vendor} ${g.product}`.trim() || 'Dive computer';
    const rankIdx = g.kind === 'computer' ? priority.indexOf(g.key) : -1;
    return {
      ...g,
      label: g.kind === 'manual' ? 'Manual entries' : modelName,
      sublabel: g.kind === 'computer' && g.serial ? `Serial ${g.serial}` : '',
      count: g.rows.length,
      lastDiveDate: dates[dates.length - 1] || '',
      deepestMeters: g.rows.reduce((max, r) => Math.max(max, r.maxDepthMeters || 0), 0),
      rank: rankIdx === -1 ? null : rankIdx + 1, // 1 = primary
    };
  });

  folders.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'manual' ? 1 : -1;
    // ranked computers first, in rank order; then by most recent dive
    const ra = a.rank ?? 99;
    const rb = b.rank ?? 99;
    if (ra !== rb) return ra - rb;
    return String(b.lastDiveDate).localeCompare(String(a.lastDiveDate));
  });

  // Virtual "All dives" folder: every reconciled dive, counted once, whatever
  // recorded it. This is the actual logbook; the per-computer folders are a
  // by-device breakdown of the same dives.
  const allDates = rows.map((r) => r.startTime).filter(Boolean).sort();
  const allFolder = {
    key: ALL_DIVES_KEY,
    kind: 'all',
    vendor: '', product: '', serial: '',
    rows: [...rows],
    label: 'All dives',
    sublabel: '',
    count: rows.length,
    lastDiveDate: allDates[allDates.length - 1] || '',
    deepestMeters: rows.reduce((max, r) => Math.max(max, r.maxDepthMeters || 0), 0),
    rank: null,
  };
  return [allFolder, ...folders];
}

function sortRows(rows) {
  return [...rows].sort((a, b) => String(b.startTime || '').localeCompare(String(a.startTime || '')));
}

/**
 * Stateful controller for the v2 logbook: a Dive is the counted unit, with one
 * or more ComputerLogs attached. Loads the lightweight index on mount (migrating
 * from v1 first) and lazily loads full Dives + logs on demand.
 */
export default function useDiveLog() {
  const [loaded, setLoaded] = useState(false);
  const [indexRows, setIndexRows] = useState([]);
  const [pendingProposals, setPendingProposals] = useState([]); // cross-computer matches to review
  const [computerPriority, setComputerPriority] = useState([]); // ordered deviceKeys, [0] = primary
  const diveCache = useRef(new Map()); // id -> { dive, logs }
  const recheckPromiseRef = useRef(null);

  useEffect(() => subscribeAccountData(() => {
    diveCache.current.clear();
    loadIndex().then(setIndexRows).catch(() => {});
    loadComputerPriority().then(setComputerPriority).catch(() => {});
  }), []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        if (!(await isMigratedToV2())) await migrateToV2();
        let rows = await loadIndex();
        // Rebuild if the index is stale-shaped or missing dives that exist in
        // storage (e.g. left orphaned by an interrupted import).
        // Rebuild when a row predates the current index shape, or when the
        // index is missing dives that exist in storage (e.g. left orphaned by
        // an interrupted import). The version stamp covers both the fields a
        // row carries and the values it derives, so a stale row can't leave a
        // filter quietly matching nothing.
        if (rows.some((r) => r.v !== INDEX_ROW_VERSION)
            || (await countStoredDives()) > rows.length) {
          rows = await rebuildIndex().catch(() => rows);
        }
        if (active) setIndexRows(rows);
        const priority = await loadComputerPriority();
        if (active) setComputerPriority(priority);
      } catch {
        // leave the logbook empty rather than crash the screen
      } finally {
        if (active) setLoaded(true);
      }
    })();
    return () => { active = false; };
  }, []);

  const refreshIndex = useCallback(async () => {
    const rows = await loadIndex();
    setIndexRows(rows);
    return rows;
  }, []);

  const rows = useMemo(
    () => sortRows(indexRows.filter((row) => !row.deletedAt)),
    [indexRows],
  );

  const stats = useMemo(() => computeDiveLogStats(indexRows), [indexRows]);
  const trends = useMemo(() => computeDiveTrends(indexRows), [indexRows]);
  const deletedCount = useMemo(() => indexRows.filter((r) => r.deletedAt).length, [indexRows]);
  const folders = useMemo(() => buildFolders(rows, computerPriority), [rows, computerPriority]);

  // Same-computer de-dup keys (vendor|product|fingerprint) for dives already
  // imported. Ignores soft-deleted rows so a deleted download can be re-imported.
  const knownComputerKeys = useMemo(() => {
    const set = new Set();
    for (const row of indexRows) {
      if (row.deletedAt) continue;
      for (const key of row.computerKeys || []) set.add(key);
    }
    return set;
  }, [indexRows]);

  const getDive = useCallback(async (id) => {
    if (!id) return null;
    if (diveCache.current.has(id)) return diveCache.current.get(id);
    const dive = await loadDive(id);
    if (!dive) return null;
    const logs = await loadLogsForDive(dive);
    const bundle = { dive, logs };
    diveCache.current.set(id, bundle);
    return bundle;
  }, []);

  const addDive = useCallback(async (partial) => {
    const saved = await saveDive(createDive({ ...partial, source: 'manual' }));
    diveCache.current.set(saved.id, { dive: saved, logs: [] });
    await refreshIndex();
    return saved;
  }, [refreshIndex]);

  const updateDive = useCallback(async (id, patch) => {
    const current = await loadDive(id);
    if (!current) return null;
    // Only user-owned fields are patched here; log-surfaced summary fields stay.
    const merged = normalizeDive({ ...current, ...patch, id, createdAt: current.createdAt });
    const saved = await saveDive(touchRecord(merged));
    const logs = await loadLogsForDive(saved);
    diveCache.current.set(saved.id, { dive: saved, logs });
    await refreshIndex();
    return saved;
  }, [refreshIndex]);

  const attachPhotosToDive = useCallback(async (id, photos) => {
    const current = await loadDive(id);
    if (!current || !Array.isArray(photos) || !photos.length) return current;
    const existing = Array.isArray(current.photos) ? current.photos : [];
    const allDives = await loadAll();
    const seen = new Set(allDives
      .filter((dive) => !dive.deletedAt)
      .flatMap((dive) => (Array.isArray(dive.photos) ? dive.photos : []))
      .flatMap(photoIdentityKeys));
    const additions = photos.filter((photo) => {
      const keys = photoIdentityKeys(photo);
      if (!keys.length || keys.some((key) => seen.has(key))) return false;
      keys.forEach((key) => seen.add(key));
      return true;
    });
    if (!additions.length) return current;
    const saved = await saveDive(touchRecord(normalizeDive({
      ...current,
      photos: [...existing, ...additions],
      id,
      createdAt: current.createdAt,
    })));
    const logs = await loadLogsForDive(saved);
    diveCache.current.set(saved.id, { dive: saved, logs });
    await refreshIndex();
    return saved;
  }, [refreshIndex]);

  const removePhotoFromDive = useCallback(async (id, photoId) => {
    const current = await loadDive(id);
    if (!current || !photoId) return current;
    const existing = Array.isArray(current.photos) ? current.photos : [];
    const next = existing.filter((photo) => (
      photo.id !== photoId && photo.assetId !== photoId && photo.uri !== photoId
    ));
    if (next.length === existing.length) return current;
    const removed = existing.filter((photo) => !next.includes(photo));
    const saved = await saveDive(touchRecord(normalizeDive({
      ...current,
      photos: next,
      id,
      createdAt: current.createdAt,
    })));
    const logs = await loadLogsForDive(saved);
    diveCache.current.set(saved.id, { dive: saved, logs });
    await refreshIndex();
    // The camera-roll original is never touched. This only reclaims copies in
    // our private document directory after the link is removed. A defensive
    // reference check also protects old imported data that linked one copy to
    // more than one dive.
    const stillLinkedUris = new Set((await loadAll())
      .flatMap((dive) => (Array.isArray(dive.photos) ? dive.photos : []))
      .map((photo) => photo.uri));
    await Promise.all(removed
      .filter((photo) => !stillLinkedUris.has(photo.uri))
      .map((photo) => removeManagedDivePhoto(photo.uri).catch(() => {})));
    return saved;
  }, [refreshIndex]);

  const replacePhotoOnDive = useCallback(async (id, photoId, replacement) => {
    const current = await loadDive(id);
    if (!current || !photoId || !replacement?.uri) return current;
    const existing = Array.isArray(current.photos) ? current.photos : [];
    const index = existing.findIndex((photo) => (
      photo.id === photoId || photo.assetId === photoId || photo.uri === photoId
    ));
    if (index < 0) return current;
    const photos = [...existing];
    // Keep IDs intact: they are used for duplicate protection and are the
    // retained handle for finding a camera-roll original during recovery.
    photos[index] = {
      ...replacement,
      id: existing[index].id,
      assetId: existing[index].assetId || replacement.assetId || null,
    };
    const saved = await saveDive(touchRecord(normalizeDive({
      ...current,
      photos,
      id,
      createdAt: current.createdAt,
    })));
    const logs = await loadLogsForDive(saved);
    diveCache.current.set(saved.id, { dive: saved, logs });
    await refreshIndex();
    return saved;
  }, [refreshIndex]);

  // Every linked photo across the whole logbook, newest first, each tagged with
  // the id of the dive it belongs to and — where the photo has a capture time
  // and the dive has a depth profile — the interpolated depth at the moment it
  // was taken. The gallery filters these by the same dive filter the list uses
  // (by diveId); the depth sorts rank on `photoDepthMeters`, not the dive max.
  const loadGalleryPhotos = useCallback(async () => {
    const dives = (await loadAll()).filter(
      (dive) => !dive.deletedAt && Array.isArray(dive.photos) && dive.photos.length,
    );
    const out = [];
    await Promise.all(dives.map(async (dive) => {
      const logs = await loadLogsForDive(dive);
      diveCache.current.set(dive.id, { dive, logs }); // pre-warm for GalleryPhotoMeta
      const samples = logs
        .map((log) => log?.profile?.samples)
        .find((s) => Array.isArray(s) && s.length > 1) || [];
      for (const photo of dive.photos) {
        const at = depthAtPhotoTime(photo.capturedAt, dive.startTime, samples);
        out.push({
          ...photo,
          diveId: dive.id,
          diveStartTime: dive.startTime,
          photoDepthMeters: at && Number.isFinite(at.depthMeters) ? at.depthMeters : null,
        });
      }
    }));
    out.sort((a, b) => String(b.capturedAt || b.linkedAt || '').localeCompare(String(a.capturedAt || a.linkedAt || '')));
    return out;
  }, []);

  const deleteDive = useCallback(async (id) => {
    await softDeleteDive(id);
    diveCache.current.delete(id);
    await refreshIndex();
  }, [refreshIndex]);

  const deleteDives = useCallback(async (ids) => {
    for (const id of ids) {
      // eslint-disable-next-line no-await-in-loop
      await softDeleteDive(id);
      diveCache.current.delete(id);
    }
    await refreshIndex();
  }, [refreshIndex]);

  // Apply the same trip-level change to several dives at once. `buildPatch(dive)`
  // returns a shallow patch merged onto that dive (so callers can fold new
  // values into sub-objects like `site`), or a falsy value to skip it. Only
  // user-owned fields should be touched — depth/duration/temps/gas are
  // per-dive. Returns the number of dives actually changed.
  const bulkEditDives = useCallback(async (ids, buildPatch) => {
    let changed = 0;
    for (const id of ids) {
      const current = await loadDive(id); // eslint-disable-line no-await-in-loop
      if (!current) continue;
      const patch = buildPatch(current);
      if (!patch || !Object.keys(patch).length) continue;
      const saved = await saveDive(touchRecord(normalizeDive({ // eslint-disable-line no-await-in-loop
        ...current,
        ...patch,
        id,
        createdAt: current.createdAt,
      })));
      const logs = await loadLogsForDive(saved); // eslint-disable-line no-await-in-loop
      diveCache.current.set(saved.id, { dive: saved, logs });
      changed += 1;
    }
    await refreshIndex();
    return changed;
  }, [refreshIndex]);

  /**
   * Import a batch of downloaded ComputerLogs — one Dive each, ONE index write.
   * No per-dive matching or state refresh (both would stall the BLE transfer and
   * the index write races if done per dive). `finishImport()` + reconciliation
   * run once the transfer is done.
   * @param {object[]} logPartials  from computerLogFromDownload()
   * @returns {number} how many were written
   */
  const importComputerLogs = useCallback(async (logPartials) => {
    const created = await createDivesFromLogs(logPartials);
    for (const { dive } of created) diveCache.current.delete(dive.id);
    return created.length;
  }, []);

  /** After a download: reconcile the new dives, then refresh into state. */
  const finishImport = useCallback(async () => {
    const rows = await loadIndex();
    if (await countStoredDives() > rows.length) await rebuildIndex().catch(() => {});
    await refreshIndex();
  }, [refreshIndex]);

  const clearProposals = useCallback(() => setPendingProposals([]), []);

  /** Re-run the matcher across the whole book (recovers dives split before the
   *  matcher improved). Populates pendingProposals; nothing is written yet. */
  const recheckDuplicates = useCallback(async ({ reconsiderSeparations = false } = {}) => {
    // The download completion effect and the manual health tool can fire in
    // the same render. They must observe one reconciliation result; otherwise
    // one caller can announce zero while the other has already opened review.
    if (recheckPromiseRef.current) return recheckPromiseRef.current;
    const run = (async () => {
      const result = await reconcileLogbook(undefined, {
        reconsiderNegativeMatches: reconsiderSeparations,
        reviewAll: true,
      });
      setPendingProposals(result.proposals);
      if (result.fused || result.autoMerged) {
        diveCache.current.clear();
        await refreshIndex();
      }
      return { ...result, proposals: result.proposals.length };
    })();
    recheckPromiseRef.current = run;
    try {
      return await run;
    } finally {
      if (recheckPromiseRef.current === run) recheckPromiseRef.current = null;
    }
  }, [refreshIndex]);

  // Downloaded dives without a location get the phone's breadcrumb (and the site it's at);
  // dives that already have coordinates but no linked site are offered the site they sit at.
  const getLocationSuggestions = useCallback(async ({ recheckSites = false } = {}) => {
    const [points, dives, handled, handledSites, matchSite] = await Promise.all([
      loadLocationPoints(),
      loadAll(),
      loadHandledLocationDiveIds(),
      loadHandledSiteLinkIds(),
      loadSiteMatcher().catch(() => null),
    ]);
    // Older dives are offered a few at a time, so a big logbook doesn't queue dozens of questions.
    return [...buildLocationSuggestions(points, dives, handled, matchSite), ...buildSiteLinkSuggestions(dives, recheckSites ? [] : handledSites, matchSite).slice(-5)];
  }, []);

  // `accept`: true links the phone location (and `site`, a chosen match or alternative, if given).
  const resolveLocationSuggestion = useCallback(async (suggestion, accept, site = null) => {
    if (!suggestion?.diveId) return null;
    let saved = null;
    if (accept) {
      const current = await loadDive(suggestion.diveId);
      if (!current || current.deletedAt) return null;
      // The suggested site keeps its evidence (e.g. the plan); a chosen alternative is simply nearby.
      const match = !site ? null : site === suggestion.match ? suggestion.match : { ...site, reason: 'nearby', planId: '', alternatives: [] };
      const breadcrumb = suggestion.type === 'location' ? { distanceMs: suggestion.distanceMs } : null;
      const hasCoordinates = Number.isFinite(current.site?.latitude) && Number.isFinite(current.site?.longitude);
      saved = await saveDive(touchRecord(normalizeDive({
        ...current,
        locations: mergeDiveLocations(current.locations, suggestion.locations),
        site: match ? {
          ...current.site,
          // Link identity without replacing recorded coordinates with a site centroid.
          name: String(current.site?.name || '').trim() || match.site.name,
          location: String(current.site?.location || '').trim() || (match.site.source === 'atlas' ? match.site.area || '' : ''),
          latitude: hasCoordinates ? current.site.latitude : suggestion.latitude,
          longitude: hasCoordinates ? current.site.longitude : suggestion.longitude,
          siteId: match.site.id,
          siteSource: match.site.source,
          verification: verificationFor(current, match, breadcrumb),
        } : {
          ...current.site,
          // Keep a name entered/imported by the diver. An offline match only
          // fills an otherwise blank site field after the link is confirmed.
          name: String(current.site?.name || '').trim() || suggestion.nearbySiteName || '',
          latitude: suggestion.latitude,
          longitude: suggestion.longitude,
        },
        id: current.id,
        createdAt: current.createdAt,
      })));
      const logs = await loadLogsForDive(saved);
      diveCache.current.set(saved.id, { dive: saved, logs });
      await refreshIndex();
    }
    if (suggestion.type === 'site') await markSiteLinkHandled(suggestion.diveId);
    else await markLocationSuggestionHandled(suggestion.diveId);
    // A site link answered here is never offered again, either way.
    if (suggestion.type !== 'site' && suggestion.match) await markSiteLinkHandled(suggestion.diveId);
    return saved;
  }, [refreshIndex]);

  /** Dev: hard-delete soft-deleted dives + their logs + fingerprint markers. */
  const purgeDeletedDownloads = useCallback(async () => {
    const n = await purgeDeleted();
    diveCache.current.clear();
    await refreshIndex();
    return n;
  }, [refreshIndex]);

  /**
   * Dev: a plain-text dump of every dive + its attached logs, so a broken
   * "Recorded by" / split-merge state can be inspected off-device. Recent and
   * multi-log and deleted dives only — keeps it short for a big logbook.
   */
  const dumpDiagnostic = useCallback(async () => {
    const all = await loadAll();
    const cutoff = Date.now() - 28 * 24 * 3600 * 1000;
    const recent = (iso) => { const t = Date.parse(iso || ''); return Number.isFinite(t) && t >= cutoff; };
    const rows = [];
    const sorted = [...all].sort((a, b) => String(a.startTime || a.createdAt).localeCompare(String(b.startTime || b.createdAt)));
    for (const d of sorted) {
      const logs = await loadLogsForDive(d); // eslint-disable-line no-await-in-loop
      const keep = d.deletedAt || logs.length > 1 || recent(d.startTime)
        || logs.some((l) => recent(l.reportedStartTime));
      if (!keep) continue;
      rows.push(
        `DIVE ${(d.startTime || '?').slice(0, 16)}  src=${d.source}`
        + `${d.deletedAt ? '  [DELETED]' : ''}  logs=${d.logIds.length}`,
      );
      for (const l of logs) {
        const dev = `${l.device?.vendor || '∅'}/${l.device?.product || '∅'}/${l.device?.serial || '–'}`;
        rows.push(
          `   · ${dev}  dur=${Math.round((l.durationSeconds || 0) / 60)}m`
          + `  samp=${l.profile?.samples?.length || 0}  fused=${l.fusedFrom || 1}`
          + `  corr=${l.timeCorrectionMinutes || 0}m`
          + `  reported=${(l.reportedStartTime || '?').slice(0, 16)}`
          + `  fp=${String(l.fingerprint || '').slice(0, 6)}`
          + `${l.id === d.primaryLogId ? '  ←primary' : ''}`,
        );
      }
    }
    rows.push(`— ${sorted.length} dives total, ${deletedCount} deleted, priority=[${computerPriority.join(', ') || 'none'}]`);
    return rows.join('\n');
  }, [deletedCount, computerPriority]);

  const runHealthCheck = useCallback(() => checkLogbookIntegrity(), []);

  const repairHealthProblems = useCallback(async () => {
    const result = await repairLogbook();
    diveCache.current.clear();
    await refreshIndex();
    return result;
  }, [refreshIndex]);

  const getSnapshots = useCallback(() => listSnapshots(), []);

  const restoreBackup = useCallback(async (id) => {
    const result = await restoreSnapshot(id);
    diveCache.current.clear();
    setPendingProposals([]);
    await refreshIndex();
    return result;
  }, [refreshIndex]);

  /** Dev: wipe the entire dive logbook (v1 backup included). */
  const eraseAllDiveData = useCallback(async () => {
    await clearAll();
    diveCache.current.clear();
    setPendingProposals([]);
    setIndexRows([]);
  }, []);

  /**
   * Set a computer's priority rank. `rank` is 1-based (1 = primary); null unranks
   * it. Re-picks the displayed log for every multi-computer dive.
   */
  const setComputerRank = useCallback(async (deviceKey, rank) => {
    if (!deviceKey) return;
    const current = (await loadComputerPriority()).filter((k) => k !== deviceKey);
    if (rank != null) {
      const at = Math.max(0, Math.min(current.length, rank - 1));
      current.splice(at, 0, deviceKey);
    }
    const saved = await saveComputerPriority(current);
    await resurfaceForPriority();
    diveCache.current.clear();
    setComputerPriority(saved);
    await refreshIndex();
  }, [refreshIndex]);

  /** Manual merge: user selected several dives that are really one. */
  const mergeDivesManual = useCallback(async (diveIds) => {
    if (!Array.isArray(diveIds) || diveIds.length < 2) return;
    const loaded = await Promise.all(diveIds.map((id) => getDive(id)));
    const withDur = loaded.filter(Boolean).map((b) => ({
      id: b.dive.id,
      dur: (b.logs.find((l) => l.id === b.dive.primaryLogId) || b.logs[0])?.durationSeconds || b.dive.durationSeconds || 0,
    }));
    withDur.sort((a, b) => b.dur - a.dur);
    const keepId = withDur[0].id;
    await mergeDives(keepId, diveIds.filter((id) => id !== keepId));
    diveIds.forEach((id) => diveCache.current.delete(id));
    await refreshIndex();
  }, [getDive, refreshIndex]);

  const splitDiveRecord = useCallback(async (diveId) => {
    const split = await splitDive(diveId);
    diveCache.current.clear();
    await refreshIndex();
    return split;
  }, [refreshIndex]);

  /**
   * Resolve one "Two computers, one trip" proposal.
   * @param {object} proposal   from recheckDuplicates ({ kind:'reconcile', merges, ... })
   * @param {'merge'|'separate'} action
   * @param {{ correctDeviceKey?: string }} [choice]  which computer's clock is right
   */
  const resolvingProposalRef = useRef(false);
  const resolveProposal = useCallback(async (proposal, action, choice = {}) => {
    if (resolvingProposalRef.current) return;
    resolvingProposalRef.current = true;
    try {
      if (action === 'merge') {
        let correction = null;
        if (proposal.offsetMinutes && choice.correctDeviceKey) {
          // offsetMinutes = minutes to add to B's clock to match A; correct the other one.
          const bIsWrong = choice.correctDeviceKey === proposal.deviceKeyA;
          correction = bIsWrong
            ? { deviceKey: proposal.deviceKeyB, offsetMinutes: proposal.offsetMinutes }
            : { deviceKey: proposal.deviceKeyA, offsetMinutes: -proposal.offsetMinutes };
          await saveDeviceTimeCorrection({
            ...correction, appliesFrom: proposal.firstDate, appliesTo: proposal.lastDate,
          });
        }
        for (const mg of proposal.merges) {
          // eslint-disable-next-line no-await-in-loop
          await mergeDives(mg.keepId, mg.absorbIds, { correction });
          [mg.keepId, ...mg.absorbIds].forEach((id) => diveCache.current.delete(id));
        }
      } else if (action === 'separate') {
        for (const merge of proposal.merges || []) {
          // eslint-disable-next-line no-await-in-loop
          await recordNegativeMatchesForDives([merge.keepId, ...merge.absorbIds]);
        }
      }
      setPendingProposals((prev) => prev.filter((p) => p.id !== proposal.id));
      await refreshIndex();
    } finally {
      resolvingProposalRef.current = false;
    }
  }, [refreshIndex]);

  /**
   * Fix a "which clock is right" answer after the fact. `device` is the
   * computer whose clock was actually right; the dives it applies to come from
   * previewClockFix (this dive, or every dive that took the same decision).
   */
  const previewClockFix = useCallback(async (diveId, logId) => {
    const bundle = await loadDive(diveId).then(async (dive) => (dive ? { dive, logs: await loadLogsForDive(dive) } : null));
    const log = bundle?.logs.find((l) => l.id === logId);
    if (!log || !log.timeCorrectionMinutes) return null;
    const sharedDiveIds = await findDivesSharingClockCorrection(log.device, log.timeCorrectionMinutes);
    return { device: log.device, shiftMinutes: -log.timeCorrectionMinutes, sharedDiveIds };
  }, []);
  const setCorrectClock = useCallback(async (diveIds, device) => {
    const changed = await setClockReference(diveIds, device);
    changed.forEach((id) => diveCache.current.delete(id));
    await refreshIndex();
    return changed;
  }, [refreshIndex]);

  return {
    loaded,
    rows,
    stats,
    trends,
    deletedCount,
    computerPriority,
    setComputerRank,
    folders,
    knownComputerKeys,
    pendingProposals,
    getDive,
    addDive,
    updateDive,
    attachPhotosToDive,
    removePhotoFromDive,
    replacePhotoOnDive,
    loadGalleryPhotos,
    deleteDive,
    deleteDives,
    bulkEditDives,
    importComputerLogs,
    finishImport,
    getLocationSuggestions,
    resolveLocationSuggestion,
    resolveProposal,
    previewClockFix,
    setCorrectClock,
    clearProposals,
    recheckDuplicates,
    mergeDivesManual,
    splitDiveRecord,
    purgeDeletedDownloads,
    eraseAllDiveData,
    dumpDiagnostic,
    runHealthCheck,
    repairHealthProblems,
    getSnapshots,
    restoreBackup,
  };
}
