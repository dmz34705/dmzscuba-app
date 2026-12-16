import { formatCoordinates, formatDate, formatDepth, formatDuration, formatGasLabel, formatPressure, formatTemperature, formatTimeOfDay, formatVolume, formatWeight } from '../../lib/diveLog/format';
import { formatTripDateRange } from '../../lib/diveLog/trips';
import { mergeGas } from '../../lib/diveLog/schema';
import { PAGINATE_SCRIPT, escapeHtml as esc } from '../planner/planShareParts';
import { DMZ_LOGO_DATA_URI } from '../planner/dmzLogoData';

const known = value => value !== null && value !== undefined && value !== '';
const unique = values => [...new Set(values.filter(Boolean))];
const fact = (label, value) => known(value) ? `<div class="fact"><span>${esc(label)}</span><strong>${esc(value)}</strong></div>` : '';
const measured = (value, formatter, unit) => known(value) ? formatter(value, unit) : null;
const group = (title, units) => units.length ? `<section class="group" data-group data-label="${esc(title)}"><h2 class="label">${esc(title)}</h2><div data-units>${units.join('')}</div></section>` : '';
// Keep long free-form notes as small pagination units, without dropping text.
const notes = (label, text) => String(text || '').match(/[^\n]{1,420}\n?|\n/g)?.map((part, i) => `<div class="note" data-unit>${i === 0 ? `<span class="eyebrow">${esc(label)}</span>` : ''}<p>${esc(part)}</p></div>`) || [];

export function tripReportFileName(trip) {
  const name = String(trip?.name || 'dive-trip').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 60) || 'dive-trip';
  return `dmz-scuba-${name}-trip-report.pdf`;
}

function profileSvg(log, units) {
  const samples = (log?.profile?.samples || []).filter(s => Number.isFinite(s.t) && Number.isFinite(s.depth) && s.t >= 0 && s.depth >= 0).slice().sort((a, b) => a.t - b.t);
  if (samples.length < 2) return '';
  const depth = samples.reduce((max, s) => Math.max(max, s.depth), 1);
  const duration = samples[samples.length - 1].t;
  if (!duration) return '';
  // Bucket by time and keep the deepest sample: brief deep excursions remain visible.
  const buckets = new Map();
  samples.forEach(s => { const key = Math.floor(s.t / duration * 160); if (!buckets.has(key) || buckets.get(key).depth < s.depth) buckets.set(key, s); });
  const points = [...buckets.values()].map(s => `${(s.t / duration * 620 + 4).toFixed(1)},${(s.depth / depth * 75 + 8).toFixed(1)}`).join(' ');
  return `<div class="profile" data-unit><span class="eyebrow">Depth profile · primary computer</span><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 630 112"><line x1="4" x2="624" y1="8" y2="8" stroke="#b4cbd7"/><polyline points="${points}" fill="none" stroke="#087c94" stroke-width="2"/><text x="4" y="105" font-size="10" fill="#4b6475">0 → ${esc(formatDuration(duration))}</text><text x="624" y="105" text-anchor="end" font-size="10" fill="#4b6475">${esc(formatDepth(depth, units.depthUnit))} max</text></svg></div>`;
}

export function buildTripReportHtml(trip, bundles, { units = {}, generatedAt = new Date() } = {}) {
  const entries = (bundles || []).filter(b => b?.dive && !b.dive.deletedAt).slice().sort((a, b) => Date.parse(a.dive.startTime) - Date.parse(b.dive.startTime));
  if (!entries.length) throw new Error('There are no dives available for this trip report.');
  const dives = entries.map(b => b.dive);
  const days = new Map();
  dives.forEach(d => { const key = formatDate(d.startTime) || 'Date not recorded'; if (!days.has(key)) days.set(key, []); days.get(key).push(d); });
  const sites = new Map();
  dives.forEach(d => {
    const site = d.site || {};
    const key = site.siteId || [site.name, site.location, site.country].join('|');
    if (!site.name) return;
    if (!sites.has(key)) sites.set(key, { site, dives: [] });
    sites.get(key).dives.push(d);
  });
  const total = dives.reduce((sum, d) => sum + (d.durationSeconds || 0), 0);
  const deepest = Math.max(...dives.map(d => d.water?.maxDepthMeters || 0));
  const longest = Math.max(...dives.map(d => d.durationSeconds || 0));
  const temps = dives.flatMap(d => [d.water?.tempMinC, d.water?.tempMaxC]).filter(v => Number.isFinite(v));
  const title = trip?.name || 'Dive trip';
  const range = formatTripDateRange(dives[0].startTime, dives[dives.length - 1].startTime);
  const overview = [
    fact('Logged dives', dives.length), fact('Dive days', days.size), fact('Named sites', sites.size), fact('Total dive time', formatDuration(total)),
    fact('Deepest dive', deepest > 0 ? formatDepth(deepest, units.depthUnit) : 'Not recorded'), fact('Longest dive', formatDuration(longest)),
    fact('Average dive duration', formatDuration(total / dives.length)),
    fact('Water temperature range', temps.length ? `${formatTemperature(Math.min(...temps), units.temperatureUnit)} – ${formatTemperature(Math.max(...temps), units.temperatureUnit)}` : null),
  ];
  const companions = unique(dives.flatMap(d => d.buddies || []));
  const operators = unique(dives.map(d => d.operator));
  const schedule = [...days].map(([day, rows], i) => group(`Day ${i + 1} · ${day}`, [
    `<div class="day-summary" data-unit>${rows.length} ${rows.length === 1 ? 'dive' : 'dives'} · ${esc(formatDuration(rows.reduce((sum, d) => sum + (d.durationSeconds || 0), 0)))} underwater</div>`,
    ...rows.map(d => `<div class="dive-row" data-unit><span>${esc(formatTimeOfDay(d.startTime) || '—')}</span><strong>${esc(d.site?.name || 'Site not recorded')}${known(d.number) ? `<small>Dive #${esc(d.number)}</small>` : ''}</strong><span>${esc(formatDepth(d.water?.maxDepthMeters, units.depthUnit))}</span><span>${esc(formatDuration(d.durationSeconds))}</span></div>`),
  ])).join('');
  const siteSummary = group('Places explored', [...sites.values()].map(({ site, dives: rows }) => `<div class="site" data-unit><h3>${esc(site.name)}</h3><p>${esc(unique([site.location, site.country]).join(' · '))}</p><p>${rows.length} ${rows.length === 1 ? 'dive' : 'dives'} · ${esc(formatDuration(rows.reduce((sum, d) => sum + (d.durationSeconds || 0), 0)))} · ${esc(formatDepth(Math.max(...rows.map(d => d.water?.maxDepthMeters || 0)), units.depthUnit))} max</p>${formatCoordinates(site.latitude, site.longitude) ? `<p>${esc(formatCoordinates(site.latitude, site.longitude))}</p>` : ''}</div>`));
  const details = entries.map(({ dive: d, logs = [] }, index) => {
    const primary = logs.find(l => l.id === d.primaryLogId) || logs[0];
    const w = d.water || {};
    const gas = mergeGas(primary?.gas, d.gas);
    const facts = [
      fact('Start', `${formatDate(d.startTime)} · ${formatTimeOfDay(d.startTime)}`), fact('Duration', formatDuration(d.durationSeconds)),
      fact('Maximum depth', measured(w.maxDepthMeters, formatDepth, units.depthUnit)), fact('Average depth', measured(w.avgDepthMeters ?? primary?.water?.avgDepthMeters, formatDepth, units.depthUnit)),
      fact('Surface interval', measured(d.surfaceIntervalSeconds, formatDuration)), fact('Water', w.type === 'salt' ? 'Salt water' : w.type === 'fresh' ? 'Fresh water' : null),
      fact('Minimum temperature', measured(w.tempMinC, formatTemperature, units.temperatureUnit)), fact('Maximum temperature', measured(w.tempMaxC, formatTemperature, units.temperatureUnit)),
      fact('Surface temperature', measured(w.tempSurfaceC, formatTemperature, units.temperatureUnit)), fact('Visibility', measured(w.visibilityMeters, formatDepth, units.depthUnit)),
      fact('Operator', d.operator), fact('Buddies', (d.buddies || []).join(', ')), fact('Mode', d.diveMode?.toUpperCase()), fact('Dive types', (d.types || []).join(', ')),
      fact('Rating', known(d.rating) ? `${d.rating} / 5` : null), fact('Tags', (d.tags || []).join(', ')),
      fact('Exposure suit', d.gear?.exposureSuit), fact('Weight', measured(d.gear?.weightKg, formatWeight, units.weightUnit)),
    ].filter(Boolean);
    // Two facts per pagination unit means unusually long names cannot overflow a whole card.
    const factRows = [];
    for (let i = 0; i < facts.length; i += 2) factRows.push(`<div class="facts" data-unit>${facts.slice(i, i + 2).join('')}</div>`);
    const cylinders = (gas.tanks || []).map((t, i) => `<div class="tank" data-unit><h3>Cylinder ${i + 1} · ${esc(formatGasLabel(gas.mixes?.[t.mixIndex || 0]))}</h3><p>${esc([
      known(t.volumeLiters) ? formatVolume(t.volumeLiters, units.gasVolumeUnit, t.workPressureBar) : null,
      known(t.workPressureBar) ? `${formatPressure(t.workPressureBar, units.pressureUnit)} working pressure` : null,
      known(t.startBar) || known(t.endBar) ? `${formatPressure(t.startBar, units.pressureUnit)} → ${formatPressure(t.endBar, units.pressureUnit)}` : null,
    ].filter(Boolean).join(' · '))}</p></div>`);
    const computers = unique(logs.map(l => [l.device?.vendor, l.device?.product].filter(Boolean).join(' ')));
    return group(`${known(d.number) ? `Dive #${d.number}` : `Dive ${index + 1}`} · ${d.site?.name || 'Site not recorded'}`, [
      `<div class="location" data-unit>${esc(unique([d.site?.location, d.site?.country]).join(' · ') || 'Location not recorded')}${formatCoordinates(d.site?.latitude, d.site?.longitude) ? ` · ${esc(formatCoordinates(d.site.latitude, d.site.longitude))}` : ''}</div>`,
      ...factRows, profileSvg(primary, units),
      `<div class="note" data-unit><span class="eyebrow">Breathing gas</span><p>${esc(unique((gas.mixes || []).map(formatGasLabel)).join(' · ') || 'Not recorded')}</p></div>`,
      ...cylinders,
      ...(computers.length ? [`<div class="note" data-unit><span class="eyebrow">Dive computers</span><p>${esc(computers.join(' · '))}</p></div>`] : []),
      ...notes('Dive notes', d.notes), ...notes('Equipment notes', d.gear?.notes),
    ].filter(Boolean));
  }).join('');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${esc(title)} · Trip report</title><style>
    @page { size: Letter; margin: 0; } * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    body { margin: 0; font: 12px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Arial,sans-serif; color: #163144; background: #fff; }
    #flow { position: absolute; visibility: hidden; width: 8.5in; }
    .pdf-page { width: 8.5in; height: 11in; padding: 32pt 34pt 38pt; position: relative; background: #fff; overflow: hidden; }
    .pdf-page + .pdf-page { break-before: page; page-break-before: always; }
    .hero { padding: 28px; border-radius: 16px; background: #082b42; color: #fff; margin-bottom: 18px; }
    .brand { display: flex; gap: 10px; align-items: center; margin-bottom: 30px; font-size: 16px; letter-spacing: 3px; font-weight: 800; }
    .brand img { width: 46px; height: 46px; object-fit: contain; } .brand b { color: #ff5d60; }
    .eyebrow { display: block; color: #087c94; font-size: 9px; font-weight: 800; letter-spacing: 1.4px; text-transform: uppercase; }
    .hero .eyebrow { color: #71d9ed; } h1 { font-size: 34px; line-height: 1.1; margin: 10px 0 14px; letter-spacing: -.8px; overflow-wrap: anywhere; }
    .hero p { margin: 0; color: #c0dbe7; } h2 { margin: 0; font-size: 16px; line-height: 1.3; overflow-wrap: anywhere; }
    h3 { font-size: 12px; margin: 0 0 3px; } p { margin: 3px 0; white-space: pre-wrap; overflow-wrap: anywhere; }
    .group { margin: 0 0 18px; border: 1px solid #d7e3e9; border-radius: 10px; overflow: hidden; }
    .label { padding: 12px 15px; background: #edf5f8; border-bottom: 1px solid #d7e3e9; color: #0a536b; }
    .facts { display: grid; grid-template-columns: 1fr 1fr; } .fact { padding: 10px 15px; border-bottom: 1px solid #e5edf1; overflow-wrap: anywhere; }
    .fact span { display: block; font-size: 9px; color: #597181; text-transform: uppercase; letter-spacing: .6px; } .fact strong { font-size: 13px; }
    .section-title { margin: 20px 0 12px; font-size: 22px; } .lede { color: #597181; margin-bottom: 15px; }
    .day-summary, .location { padding: 9px 15px; color: #597181; font-size: 11px; }
    .dive-row { display: grid; grid-template-columns: 70px 1fr 65px 65px; gap: 12px; padding: 10px 15px; border-top: 1px solid #e5edf1; align-items: center; overflow-wrap: anywhere; }
    small { display: block; color: #597181; font-weight: 400; } .site, .tank, .note { padding: 10px 15px; border-bottom: 1px solid #e5edf1; }
    .site p, .tank p { color: #597181; font-size: 11px; } .profile { padding: 10px 15px; } .profile svg { width: 100%; height: 112px; display: block; }
    .page-head { display: flex; justify-content: space-between; gap: 20px; border-bottom: 2px solid #087c94; padding-bottom: 10px; margin-bottom: 18px; font-size: 10px; }
    .page-head strong { max-width: 65%; overflow-wrap: anywhere; text-align: right; } .page-label { color: #597181; }
    .page-foot { position: absolute; bottom: 18pt; left: 34pt; right: 34pt; display: flex; justify-content: space-between; color: #597181; font-size: 9px; }
  </style></head><body><template id="page-template"><div class="pdf-page" data-reserve="55"><header class="page-head"><span>DMZ SCUBA · <span class="page-label"></span></span><strong>${esc(title)}</strong></header><main></main><footer class="page-foot"><span>TRIP REPORT · DMZ SCUBA</span><span class="page-count"></span></footer></div></template>
  <div id="flow"><div data-cover data-page-label="Trip overview">
    <div class="hero"><div class="brand"><img src="${DMZ_LOGO_DATA_URI}"/><span><b>DMZ</b> SCUBA</span></div><span class="eyebrow">Your trip, logged</span><h1>${esc(title)}</h1><p>${esc(range)}</p></div>
    ${group('At a glance', Array.from({ length: Math.ceil(overview.length / 2) }, (_, i) => `<div class="facts" data-unit>${overview.slice(i * 2, i * 2 + 2).join('')}</div>`))}
    ${group('The people behind the memories', [...notes('Dive operators', operators.join(' · ')), ...notes('Dive buddies', companions.join(' · '))])}
    <p class="lede">A snapshot of your saved logbook, prepared ${esc(formatDate(generatedAt.toISOString()))}. Times use this device’s time zone. Missing measurements are left unrecorded. Review notes and buddy names before sharing.</p>
  </div><div data-new-page data-page-label="Day by day"><h2 class="section-title" data-keep-next>Every day beneath the surface</h2>${schedule}${sites.size ? siteSummary : ''}</div>
  <div data-new-page data-page-label="Dive details"><h2 class="section-title" data-keep-next>The dive journal</h2>${details}</div></div><script>${PAGINATE_SCRIPT}</script></body></html>`;
}
