// Preserve discovery order: changing signal strength must never move a tap target.
export function visibleComputerDevices(mode, saved, discovered) {
  const known = new Set(saved.map((d) => d.id));
  if (mode === 'pair') return discovered.filter((d) => !known.has(d.id));
  const live = new Map(discovered.map((d) => [d.id, d]));
  return saved.map((d) => ({ ...d, remembered: true, ...live.get(d.id) }));
}

export function canConnectComputer(id, saved, pairingConfirmed = false) {
  return Boolean(id && (pairingConfirmed || saved.some((d) => d.id === id)));
}
