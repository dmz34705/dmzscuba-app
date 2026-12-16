// Framework-independent reconciliation. Revisions, not device clocks, decide conflicts.
export function canonical(value, kind) {
  const ignored = new Set(['sync', 'photos', 'attachments', ...(['gear', 'setup'].includes(kind) ? ['createdAt', 'updatedAt'] : [])]);
  const clean = (input, top = false) => {
    if (Array.isArray(input)) return input.map((v) => clean(v));
    if (!input || typeof input !== 'object') return input;
    return Object.fromEntries(Object.keys(input).sort().filter((key) => !top || !ignored.has(key))
      .map((key) => [key, clean(input[key])]));
  };
  return JSON.stringify(clean(value, true));
}

// A sync that would delete a large share of an account's records at once is almost never what the
// diver did: it means this phone's records went missing (an account switch, a restore, storage
// trouble) or the cloud copy was wiped. Either way, carrying it out spreads the loss to the other
// side. Returns what would happen so the caller can pause, or null when the sync looks normal.
// Records deleted on purpose (dives keep a tombstone) are never counted here: only records that are
// simply absent locally, or that arrive deleted from the cloud while still active here.
export function bulkDeletion({ local, remote, state, min = 10, share = 0.1 }) {
  const keyOf = (r) => `${r.kind}/${r.id}`;
  const locals = new Map(local.map((r) => [keyOf(r), r]));
  const known = Object.entries(state.records || {}).filter(([, base]) => base.value !== 'deleted');
  if (!known.length) return null;
  const upload = known.filter(([key]) => !locals.has(key)).length;
  const remotes = new Map(remote.map((r) => [keyOf(r), r]));
  const download = known.filter(([key, base]) => {
    const there = remotes.get(key); const here = locals.get(key);
    return there?.deleted && there.revision !== base.revision && here && !here.deleted;
  }).length;
  const limit = Math.max(min, Math.ceil(known.length * share));
  if (upload >= limit) return { direction: 'upload', count: upload, known: known.length };
  if (download >= limit) return { direction: 'download', count: download, known: known.length };
  return null;
}

const REJECTED_RECORD_STATUSES = [400, 413, 422];

export async function reconcile({ local, remote, state, request, persist, apply, current, active, makeId, confirmBulk = false }) {
  const keyOf = (r) => `${r.kind}/${r.id}`;
  const locals = new Map(local.map((r) => [keyOf(r), r]));
  const remotes = new Map(remote.map((r) => [keyOf(r), r]));
  const keys = new Set([...locals.keys(), ...remotes.keys(), ...Object.keys(state.records)]);
  let changed = false;
  for (const key of keys) {
    if (!active()) break;
    const [kind, id] = key.split('/');
    const base = state.records[key];
    let here = locals.get(key);
    const there = remotes.get(key);
    if (!here && !base && there?.deleted) continue;
    if (!here && base) here = { kind, id, deleted: true, data: { id } };
    const valueOf = (r) => r ? (r.deleted ? 'deleted' : `active:${canonical(r.data, kind)}`) : null;
    const value = valueOf(here);
    const dirty = !!here && (!base || value !== base.value);
    if (!dirty && (!there || there.revision === base?.revision)) continue;
    let cloud = null;
    if (there && there.revision !== base?.revision) {
      cloud = (await request(`/${key}`)).record;
      if (!active()) break;
      if (dirty && value !== valueOf(cloud) && base?.revision !== cloud.revision) {
        state.conflicts[key] = { local: here, remote: cloud };
        await persist(state);
        continue;
      }
    }
    if (!dirty || (cloud && value === valueOf(cloud))) {
      cloud = cloud || (await request(`/${key}`)).record;
      // A user edit made while the network request was running stays local for the next pass.
      if (!active() || valueOf(await current(kind, id)) !== valueOf(locals.get(key))) continue;
      await apply(cloud);
      state.records[key] = { revision: cloud.revision, value: valueOf(cloud) };
      delete state.conflicts[key]; delete state.pending[key];
      await persist(state); changed = true;
      continue;
    }
    if (state.conflicts[key]) continue;
    // The server refused this exact version before (too large, invalid). Leave it on the phone and
    // try again only once it changes, instead of failing every pass on it.
    if (state.rejected?.[key]?.value === value) continue;
    const previous = state.pending[key];
    const mutationId = previous?.value === value ? previous.mutationId : makeId();
    state.pending[key] = { mutationId, value };
    await persist(state); // Persist retry identity BEFORE sending: a lost response is safe to retry.
    try {
      const result = await request(`/${key}`, { method: 'PUT', body: JSON.stringify({
        baseRevision: base?.revision || 0, mutationId, deleted: !!here.deleted,
        // Tells the server this deletion is intended: the diver deleted the record (it is still here as a
        // tombstone) or confirmed a bulk change. A record that is merely missing here is not.
        ...(here.deleted ? { bulkConfirmed: confirmBulk || !!locals.get(key)?.deleted } : {}),
        data: Object.fromEntries(Object.entries(here.data).filter(([field]) => !['sync', 'photos', 'attachments'].includes(field))),
      }) });
      if (!active()) break;
      state.records[key] = { revision: result.record.revision, value };
      delete state.pending[key]; delete state.conflicts[key];
      await persist(state);
    } catch (error) {
      if (error.status === 409 && error.record) {
        state.conflicts[key] = { local: here, remote: error.record };
        await persist(state);
        continue;
      }
      // A refusal of this one record (413 too large, 400 invalid) must not stop the records after
      // it from syncing. Sign-in, server and network failures still end the pass and retry later.
      if (!REJECTED_RECORD_STATUSES.includes(error.status)) throw error;
      state.rejected = state.rejected || {};
      state.rejected[key] = { value, status: error.status, message: String(error.message || '').slice(0, 200), at: new Date().toISOString() };
      delete state.pending[key];
      await persist(state);
    }
  }
  if (state.rejected) {
    // Forget refusals for records that are gone or have synced since.
    for (const key of Object.keys(state.rejected)) if (!keys.has(key) || state.records[key]?.value === state.rejected[key].value) delete state.rejected[key];
  }
  return { changed, conflicts: Object.keys(state.conflicts).length, rejected: Object.keys(state.rejected || {}).length };
}
