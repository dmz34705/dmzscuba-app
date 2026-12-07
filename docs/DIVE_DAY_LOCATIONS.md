# Dive Day location recording

Normal location logging remains off by default. Existing opt-ins keep the original Balanced accuracy, 250 m distance gate and 20-minute Android interval. Existing foreground download captures keep their original settings and one-hour correlation window.

Settings → Location adds an optional precise one-shot capture and a device-local Dive Day override with Battery Saver, Balanced and Detailed slider stops and 2/4/8/12/24-hour durations. The initial choice is Balanced for 8 hours. The main logging switch must already be enabled. Stopping or expiring Dive Day restores the baseline; turning the main switch off cancels the session. A failed native reconfiguration rolls back the session. The expiry is persisted across app restarts. JavaScript timers cannot guarantee execution while suspended: expiry is reconciled on the next background delivery and foreground resume. iOS decides delivery timing; Android intervals and distance gates are requests, not guaranteed samples. No accuracy or battery-life guarantees are made.

Raw phone points remain in the existing local storage key; detailed mode creates no cloud trail upload. Storage mutations are serialized and background batches use one write. History is capped at 10,000 points and pruned to 90 days on writes/app reconciliation. Settings allows deletion without removing coordinates already accepted into dive records. Complete app/development backups include local location history. Accepted dive locations remain ordinary logbook data and participate in its existing export/sync behavior.

Dive records and ComputerLogs gain optional `locations.entry`, `locations.exit`, `locations.computer`, and `locations.breadcrumb` fixes. Each retains coordinates, source, measured accuracy when supplied, and observation timestamp when supplied. Import, normalization, merging, fragment fusion and JSON backup preserve fixes. Existing chosen site coordinates/names are not replaced by computer GPS. A site-link acceptance preserves observed coordinates instead of snapping them to the catalog pin.

Phone endpoint observations must be within 10 minutes of their endpoint and have reported accuracy at most 100 m. The same observation cannot stand for both endpoints. An entry observation is preferred to a mid-dive boat breadcrumb for site matching. Legacy one-hour breadcrumb matching is retained as the fallback; it does not manufacture precise endpoints.

## Native computer GPS capability

The pinned libdivecomputer v0.9 bridge already reads `DC_FIELD_LOCATION`, but the JavaScript mapping previously discarded it. It is now retained as `locations.computer`. The pinned library exposes a single location field for supported parsers, with no portable entry/exit API. This change does not invent endpoints from that one fix or add unsupported binary-format decoding. `computerLogFromDownload` accepts explicit `entryLocation`/`exitLocation` or `locations.entry`/`locations.exit` from an importer that provides them. Hardware-specific dual-endpoint BLE extraction still requires a decoder that exposes those fields and an actual device fixture to validate it.

## Inferred site areas and historical review

Existing nearby-site and planned-day matching keep their precedence. When neither old site circle contains a fix, the nearest site can own it in a bounded nearest-site cell (implicit Voronoi borders). This fallback requires another distinct site within 4 km of that site and limits the selected site to 2 km from the fix. An isolated site keeps its old radius. These are inferred matching areas, not surveyed reef geometry, coast-aware polygons or navigational boundaries. Matches stay medium confidence, offer nearby alternatives, and are reviewed before saving; they never become location-verified solely because they fall in an inferred area.

After imports, historical unlinked dives with coordinates or computer fixes are reconsidered through the existing suggestion flow. “Review dive site matches” also explicitly rechecks previously skipped site offers, five at a time. Automatic scans respect skipped suggestions. Existing site links are not reassigned. Raw historical breadcrumbs remain unchanged; no precise history is reconstructed from missing measurements.

## Validation

- `npm run test:dive-day-locations`
- Existing dive-log, site-dives, app-settings, onboarding, app-architecture, account-sync and portable-backup scripts.
- `npx expo export --platform ios --output-dir tmp/location-validation`

An iOS bundle export validates the JavaScript bundle, not a signed native build or on-device GPS/battery behavior. Field validation should cover locked-screen boat travel, a stationary surface interval, expiry/resume, permission changes, and importing an actual GPS-capable computer.
