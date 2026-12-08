# Mac field build: Dive Day locations

Source: https://github.com/dmz34705/dmzscuba-app/tree/codex/dive-day-locations

The feature implementation is commit `4bf5fb3`. This branch is based on main commit `35f4e51`. Feature scope, tests and native-computer decoder limitations are in [DIVE_DAY_LOCATIONS.md](DIVE_DAY_LOCATIONS.md).

## Does the phone need a fresh install?

No uninstall is required for this feature. It changes JavaScript only, with no new dependencies, native code or app configuration. An installed development client that already includes the matching Expo SDK and required native modules can load the new bundle. Since the field phone already records background breadcrumbs, the location modules are likely present, but its complete native version has not been inspected remotely. Older clients may still need rebuilding to match the branch baseline.

A clean native build is available below. Build over the existing app using the same bundle identifier (`com.dmzscuba.app`) and signing team. Do not delete the app or erase its data. Save a complete `.dmzbackup` from the phone's Settings → Export & backup before field installation, because the phone contains the authoritative field records. A source checkout does not contain the phone's records or the Mac's historical private backups.

## Separate checkout on the Mac

This leaves any existing Mac checkout and its uncommitted work intact. Run from a directory where you want the new checkout (the chosen destination must not already exist):

```bash
git clone --branch codex/dive-day-locations --recurse-submodules https://github.com/dmz34705/dmzscuba-app.git dmzscuba-field-locations
cd dmzscuba-field-locations
npm ci
npm run test:dive-day-locations
npm run test:dive-log
npm run test:site-dives
```

Use the existing GitHub login for private repository access. Node 22.13 or compatible newer, Xcode with its command-line tools, and CocoaPods are required. Keep dependencies pinned to the lockfile; do not upgrade Expo as part of the handoff. Any machine-local `.env.local` configuration must be brought over privately if needed; do not commit secrets. Do not copy Windows node_modules, .expo state or native build products onto the Mac.

## Quick reload with a compatible installed development client

```bash
npx expo start --dev-client --clear
```

Open this checkout's development server on the iPhone. If LAN access is blocked by hotel Wi-Fi, use a network that allows the Mac and phone to reach each other. Avoid starting competing servers on the same Metro port or reusing the home host's active tunnel domain.

## Clean native build when wanted or needed

Connect and unlock the iPhone, with Developer Mode enabled and the Mac trusted. From this new checkout:

```bash
npx expo prebuild --platform ios --clean
npx expo run:ios --device
```

Select the physical iPhone. Prebuild regenerates only this checkout's ignored native project; it does not uninstall the phone app. The libdivecomputer config plugin stages the pinned submodule automatically. The existing signing plugin selects the established personal team unless `EXPO_APPLE_TEAM_ID` overrides it. Use the same team as the installed app; if signing or installation fails, diagnose the error rather than deleting the app. Native compilation and signing must be validated on this Mac; Windows verification covered regression scripts and an iOS JavaScript bundle export, not Xcode compilation.

## Verify on the phone

- Confirm existing dives, photos and settings remain present.
- Settings → Location: existing breadcrumb toggle remains as before. Start Balanced / 8 hours and confirm the active countdown; Stop returns to baseline logging.
- Try Record precise location now outdoors and inspect the reported accuracy.
- Logbook → Review dive site matches offers historical unlinked dives. Confirm a known Cozumel dive; existing links and observed coordinates must remain intact.
- Check locked-screen recording and expiry/resume in real conditions. Expiry is reconciled on the next update or resume if the OS suspends JavaScript.

The computer GPS mapping now retains the native library's single GPS fix. Explicit entry/exit fields are retained when an importer supplies them, but automatic dual-endpoint BLE retrieval is not provided by the currently pinned library.
