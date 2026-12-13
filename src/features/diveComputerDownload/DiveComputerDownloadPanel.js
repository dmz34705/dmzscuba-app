import { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from 'react-native';

import { Card, PrimaryButton, ProgressBar, SecondaryButton } from '../../components/Ui';
import { colors, radii } from '../../theme';
import { looksLikeShearwater, looksLikeSuunto } from './diveComputerBle';
import DownloadConsole from './DownloadConsole';
import { describePredive, gasPercent, predivePlan } from './predive';
import useDiveComputerDownload from './useDiveComputerDownload';
import { visibleComputerDevices } from './deviceSelection';

// Read-only protocol tools (Suunto settings-file explorer, Shearwater settings
// scan) used to reverse engineer gas sending. Hidden from divers; flip to true
// to bring them back, e.g. when testing a new computer model.
const SHOW_PROTOCOL_TOOLS = false;

const SUUNTO_PAIRING_HINT =
  'Suunto EON / D5 bonds with one device at a time. If you have the Suunto app installed, '
  + 'force-quit it first — it syncs in the background and can be the one holding that single '
  + 'connection slot, which also keeps the computer from showing up here even with a fresh scan. '
  + 'Then keep this screen open and put the computer in its pairing screen. iOS asks to pair — '
  + 'enter the code shown on the computer; the first attempt often drops, then reconnects. If it '
  + 'still says "connection refused", remove the existing pairing on the computer and in iPhone '
  + 'Settings → Bluetooth.';

function ConnectionHelp({ suunto }) {
  const [expanded, setExpanded] = useState(false);
  return <View style={styles.help}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded(!expanded)} style={styles.disclosure}>
      <Text style={styles.linkText}>{suunto ? 'Suunto pairing help' : 'Having trouble connecting?'}</Text>
      <Text style={styles.linkText}>{expanded ? '−' : '+'}</Text>
    </Pressable>
    {expanded ? <Text style={styles.body}>{suunto ? SUUNTO_PAIRING_HINT : 'Keep your computer awake in Bluetooth or upload mode and close other apps connected to it. Keep it near your phone, then scan again.'}</Text> : null}
  </View>;
}

function DownloadError({ message }) {
  const [expanded, setExpanded] = useState(false);
  const nativeError = /Exception|BridgeModule|Download failed \(-?\d+\)/i.test(message);
  const timeout = /\(-7\)|timed?\s*out|timeout/i.test(message);
  return <View accessibilityLiveRegion="polite" style={styles.error}>
    <Text style={styles.errorTitle}>{timeout ? 'The computer didn’t respond' : 'Download needs attention'}</Text>
    <Text style={styles.errorBody}>{timeout ? 'Keep your computer awake and nearby. Close any other app connected to it, then try again.' : nativeError ? 'The transfer couldn’t finish. Check the connection and try again. Details are available below.' : message}</Text>
    {nativeError || timeout ? <>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded(!expanded)} style={styles.disclosure}>
        <Text style={styles.errorDetailLabel}>{expanded ? 'Hide technical details' : 'Technical details'}</Text>
      </Pressable>
      {expanded ? <Text selectable style={styles.errorBody}>{message}</Text> : null}
    </> : null}
  </View>;
}

function SignalDots({ rssi }) {
  if (rssi == null) return null;
  const bars = rssi > -60 ? 3 : rssi > -75 ? 2 : 1;
  return (
    <View style={styles.signal}>
      {[0, 1, 2].map((i) => (
        <View key={i} style={[styles.signalDot, i < bars && styles.signalDotOn]} />
      ))}
    </View>
  );
}

function DeviceRow({ device, onConnect, disabled }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Connect to ${device.name}`}
      disabled={disabled}
      onPress={() => onConnect(device)}
      style={({ pressed }) => [styles.deviceRow, pressed && styles.pressed, disabled && styles.rowDisabled]}
    >
      <View style={styles.deviceInfo}>
        <Text style={styles.deviceName}>{device.name}</Text>
        <Text style={styles.deviceId}>
          {device.remembered ? 'Saved · tap to reconnect' : device.serviceHint || 'Nearby Bluetooth device'}
        </Text>
        <Text style={styles.deviceId}>ID · {device.id}</Text>
      </View>
      <SignalDots rssi={device.rssi} />
    </Pressable>
  );
}

// Both download modes are always offered as buttons. "Sync new dives" only
// pulls dives that aren't already saved (fast); "Full re-download" reads the
// whole computer — needed the first time and to recover a dive deleted in the
// app. A force re-import sits below as an escape hatch.
//
// The clock-sync action only appears when `connectedDevice.timeSyncSupported`
// is true — set at connect time from the device's actual protocol family, not
// guessed — so it's never offered on a computer that can only ever reject it
// (the whole Aqualung/Oceanic/Sherwood family among others). Rendering here
// (rather than a separate prompt) means it's available both as a standing
// manual action and right after a download finishes, since this component
// renders in both places already.
function DownloadActions({ onDisconnect, download, connectedDevice, timeSync, onSyncClock, baselineKnown }) {
  const syncingClock = timeSync?.status === 'running';
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  return (
    <>
      <View style={styles.doneActions}>
        <PrimaryButton
          label={baselineKnown ? 'Sync new dives' : 'Full re-download'}
          onPress={() => download({ incremental: !!baselineKnown })}
          disabled={syncingClock}
          style={styles.flexButton}
        />
        <SecondaryButton
          label={baselineKnown ? 'Full re-download' : 'Sync new dives'}
          onPress={() => baselineKnown ? download() : download({ incremental: true })}
          disabled={syncingClock}
          style={styles.flexButton}
        />
      </View>
      {connectedDevice?.timeSyncSupported ? (
        <>
          <SecondaryButton
            label={syncingClock ? 'Syncing clock…' : 'Sync computer clock to phone'}
            onPress={onSyncClock}
            disabled={syncingClock}
            style={styles.backButton}
          />
          {timeSync?.status === 'done' ? (
            <Text style={styles.timeSyncOk}>✓ Clock set to this phone's current time.</Text>
          ) : timeSync?.status === 'error' && timeSync.error ? (
            <Text style={styles.timeSyncErrorText}>{timeSync.error}</Text>
          ) : null}
        </>
      ) : null}
      <SecondaryButton label="Disconnect" disabled={syncingClock} onPress={onDisconnect} style={styles.backButton} />
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: recoveryOpen }} onPress={() => setRecoveryOpen(!recoveryOpen)} style={styles.disclosure}>
        <Text style={styles.linkText}>Recovery options</Text><Text style={styles.linkText}>{recoveryOpen ? '−' : '+'}</Text>
      </Pressable>
      {recoveryOpen ? <SecondaryButton label="Re-import every dive (ignore what's already saved)" onPress={() => download({ force: true })} /> : null}
    </>
  );
}


const TONE_COLOR = { good: colors.good, warning: colors.warning, danger: colors.danger, info: colors.cyan };

// "Send gas to computer" mode (opened from the nitrox log): instead of the
// download buttons, one action sends the analyzed gas (OSTC family) and sets
// the clock where supported. Computers that can't take a gas from an app get
// an explicit "I've set it by hand" confirmation instead — never a silent pass.
function GasSendActions({ gas, connectedDevice, gasSync, onSend, onDisconnect, onFinish }) {
  const pct = gasPercent(gas.o2);
  const plan = predivePlan(connectedDevice, gas.o2);
  const running = gasSync?.status === 'running';
  const ran = gasSync?.status === 'done' && gasSync.o2 === pct;
  const outcome = ran ? describePredive(gasSync.result, gas.o2) : null;
  const failed = gasSync?.status === 'error' && gasSync.o2 === pct;

  return (
    <>
      <View style={styles.gasBox}>
        <Text style={styles.gasLabel}>GAS TO SEND</Text>
        <Text style={styles.gasValue}>{gas.o2.toFixed(1)}% <Text style={styles.gasSub}>→ {pct}% on the computer</Text></Text>
        {gas.label ? <Text style={styles.deviceId}>{gas.label}</Text> : null}
      </View>
      {!ran ? <Text style={styles.body}>{plan.note}</Text> : null}

      {outcome ? outcome.lines.map((line, i) => (
        <Text key={i} style={[styles.outcome, { color: TONE_COLOR[line.tone] }]}>{line.text}</Text>
      )) : null}
      {failed ? <Text style={styles.error}>{gasSync.error}</Text> : null}

      {!ran && plan.canSend ? (
        <PrimaryButton
          label={running ? 'Talking to computer…' : plan.label}
          onPress={onSend}
          disabled={running}
          style={styles.scanButton}
        />
      ) : null}

      {outcome?.gasSet ? (
        <PrimaryButton label="Done" onPress={() => onFinish({ gasSet: true, clockSet: outcome.clockSet, computer: connectedDevice.name })} style={styles.scanButton} />
      ) : (ran || failed || !plan.canSend) ? (
        <PrimaryButton
          label={outcome?.gasPending ? `Computer shows ${pct}% — done` : `I've set ${pct}% on the computer`}
          onPress={() => onFinish({ gasSet: false, confirmedByHand: true, clockSet: Boolean(outcome?.clockSet), computer: connectedDevice.name })}
          style={styles.scanButton}
        />
      ) : null}
      {onDisconnect ? <SecondaryButton label="Disconnect" onPress={onDisconnect} style={styles.backButton} /> : null}
    </>
  );
}

// READ-ONLY Suunto EON Steel / EON Core / D5 file dump — the first step toward
// sending gases to Suunto computers: it shows where the Suunto app keeps dive
// modes. The JSON is shared out (e.g. AirDrop to the Mac) for decoding.
function SuuntoExplorer({ explore, onExplore }) {
  const running = explore?.status === 'running';
  const summary = explore?.status === 'done' ? explore.summary : null;
  const share = async () => {
    try {
      const Sharing = require('expo-sharing');
      await Sharing.shareAsync(summary.uri, { mimeType: 'application/json', dialogTitle: 'Share Suunto files' });
    } catch {
      // sharing sheet dismissed or unavailable — nothing to do
    }
  };
  return (
    <View style={styles.explorer}>
      <Text style={styles.gasLabel}>SUUNTO SETTINGS FILES (READ-ONLY)</Text>
      <Text style={styles.deviceId}>Reads the computer's non-dive files so we can find where dive modes and gases are stored. Nothing on the computer is changed.</Text>
      {summary ? (
        <>
          <Text style={[styles.outcome, { color: colors.good }]}>✓ {summary.entries} entries, {summary.files} files read{summary.truncated ? ' (stopped at the size limit)' : ''}.</Text>
          <SecondaryButton label="Share the file dump" onPress={share} style={styles.backButton} />
        </>
      ) : null}
      {explore?.status === 'error' ? <Text style={styles.error}>{explore.error}</Text> : null}
      <Pressable onPress={running ? undefined : onExplore} hitSlop={8} style={styles.linkRow}>
        <Text style={styles.linkText}>{running ? 'Reading files…' : summary ? 'Read again' : 'Explore settings files'}</Text>
      </Pressable>
    </View>
  );
}

// READ-ONLY Shearwater settings scan. Run it twice — before and after changing a
// gas on the computer itself — and share both files: the ID whose value changed
// is where the gas list lives.
function ShearwaterScanner({ scan, onScan }) {
  const [label, setLabel] = useState('before');
  const running = scan?.status === 'running';
  const summary = scan?.status === 'done' ? scan.summary : null;
  const pct = scan?.progress && scan.progress.maximum > 0 ? scan.progress.current / scan.progress.maximum : 0;
  const share = async () => {
    try {
      const Sharing = require('expo-sharing');
      await Sharing.shareAsync(summary.uri, { mimeType: 'application/json', dialogTitle: 'Share Shearwater scan' });
    } catch {
      // sharing sheet dismissed or unavailable
    }
  };
  return (
    <View style={styles.explorer}>
      <Text style={styles.gasLabel}>SHEARWATER SETTINGS SCAN (READ-ONLY)</Text>
      <Text style={styles.deviceId}>Reads every setting the computer reports (a few minutes). Scan once, change a gas on the computer, scan again, then share both files. Nothing on the computer is changed.</Text>
      <View style={styles.doneActions}>
        {['before', 'after'].map((l) => (
          <SecondaryButton key={l} label={l === 'before' ? 'Scan 1 · before' : 'Scan 2 · after'} selected={label === l} onPress={() => setLabel(l)} style={styles.flexButton} />
        ))}
      </View>
      {running ? (
        <>
          <ProgressBar value={pct} />
          <Text style={styles.progressText}>{scan.progress ? `${scan.progress.current} / ${scan.progress.maximum} settings read…` : 'Starting…'}</Text>
        </>
      ) : null}
      {summary ? (
        <>
          <Text style={[styles.outcome, { color: summary.complete ? colors.good : colors.warning }]}>
            {summary.complete ? '✓' : '!'} Scan "{summary.label}": {summary.answered} settings found in {summary.scanned} IDs ({summary.seconds}s){summary.complete ? '' : ' — stopped early'}.
          </Text>
          <SecondaryButton label={`Share scan "${summary.label}"`} onPress={share} style={styles.backButton} />
        </>
      ) : null}
      {scan?.status === 'error' ? <Text style={styles.error}>{scan.error}</Text> : null}
      <PrimaryButton label={running ? 'Scanning…' : `Run scan "${label}"`} onPress={() => onScan({ label })} disabled={running} style={styles.scanButton} />
    </View>
  );
}

/**
 * The download flow's UI. All transfer state lives in the module-level
 * `downloadService` (via `useDiveComputerDownload`), so leaving this screen does
 * NOT interrupt an in-progress download — the logbook screen picks the finished
 * dives up when it next renders.
 *
 * With `gas` ({ o2, label }) it becomes the "Send gas to computer" flow: same
 * scan / connect, then GasSendActions instead of the download buttons, and
 * `onGasDone(outcome)` once the gas is on the computer (sent or set by hand).
 *
 * @param {object} props
 * @param {() => void} props.onClose
 * @param {{ o2: number, label?: string }} [props.gas]
 * @param {(outcome: object) => void} [props.onGasDone]
 */
export default function DiveComputerDownloadPanel({ onClose, gas = null, onGasDone }) {
  const {
    supported, status, devices, savedDevices, savedDevicesLoaded, forgetDevice, connectedDevice, progress, summary, error, log, baselineKnown, timeSync, gasSync, suuntoExplore, shearwaterScan,
    scan, stopScan, connect, disconnect, download, cancel, clearLog, syncClock, sendGasToComputer, exploreSuuntoFiles, scanShearwaterSettings,
  } = useDiveComputerDownload();
  const [mode, setMode] = useState('saved');
  useEffect(() => () => stopScan(), [stopScan]);
  const visibleDevices = visibleComputerDevices(mode, savedDevices, devices);
  const chooseComputer = (selected) => {
    stopScan();
    if (mode === 'saved') {
      connect(selected.id, { name: selected.name });
      return;
    }
    // Freeze the chosen identity before displaying confirmation: discovery may
    // continue to change on a crowded boat, but this target cannot change.
    Alert.alert('Pair this dive computer?', `${selected.name}\nID · ${selected.id}\n\nConfirm this is your computer before continuing. It may display a Bluetooth pairing request.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Pair and save', onPress: () => { setMode('saved'); connect(selected.id, { name: selected.name, pairingConfirmed: true }); } },
    ]);
  };
  const removeComputer = (selected) => Alert.alert('Remove saved computer?', `Remove ${selected.name} from your saved list? Your dives will stay in the logbook.`, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Remove', style: 'destructive', onPress: () => forgetDevice(selected.id) },
  ]);

  if (!supported) {
    return (
      <Card style={styles.card}>
        <Text style={styles.title}>Bluetooth not available</Text>
        <Text style={styles.body}>
          Dive-computer download needs the full app build. Reopen DMZ Scuba from your home screen
          rather than Expo Go.
        </Text>
        <SecondaryButton label="Back" onPress={onClose} style={styles.backButton} />
      </Card>
    );
  }

  const scanning = status === 'scanning';
  const connecting = status === 'connecting';
  const downloading = status === 'downloading';
  const pct = progress && progress.maximum > 0 ? progress.current / progress.maximum : 0;
  const showSuuntoHint = connectedDevice
    ? looksLikeSuunto(connectedDevice.name)
    : visibleDevices.some((d) => looksLikeSuunto(d.name));

  return (
    <Card style={styles.card}>
      <Text style={styles.title}>{gas ? 'Send gas to dive computer' : 'Download from dive computer'}</Text>
      {!connectedDevice ? <Text style={styles.body}>
        {mode === 'pair'
          ? 'Wake your computer in Bluetooth pairing mode. Choose it below and confirm its identity to pair and save it.'
          : 'Wake your saved computer in Bluetooth or upload mode, then tap it to connect. Pair a new computer separately.'}
      </Text> : null}

      {error ? <DownloadError key={error} message={error} /> : null}

      {gas && !connectedDevice && gasSync?.status === 'done' && gasSync.o2 === gasPercent(gas.o2) ? (
        <View style={styles.connectedBox}>
          <Text style={styles.connectedLabel}>DISCONNECTED</Text>
          <Text style={styles.connectedName}>{gasSync.computer || 'Dive computer'}</Text>
          <GasSendActions
            gas={gas}
            connectedDevice={{ name: gasSync.computer, gasSyncSupported: true, timeSyncSupported: true }}
            gasSync={gasSync}
            onSend={() => {}}
            onFinish={(outcome) => onGasDone?.(outcome)}
          />
        </View>
      ) : connectedDevice ? (
        <View style={styles.connectedBox}>
          <Text style={styles.connectedLabel}>{downloading ? 'DOWNLOADING' : status === 'done' ? 'DONE' : 'CONNECTED'}</Text>
          <Text style={styles.connectedName}>{connectedDevice.name}</Text>

          {gas && !downloading ? (
            <GasSendActions
              gas={gas}
              connectedDevice={connectedDevice}
              gasSync={gasSync}
              onSend={() => sendGasToComputer({ o2: gas.o2 })}
              onDisconnect={disconnect}
              onFinish={(outcome) => onGasDone?.(outcome)}
            />
          ) : downloading ? (
            <>
              <ProgressBar value={pct} />
              <Text style={styles.progressText}>
                {summary ? `${summary.downloaded} read · ${summary.saved} new` : 'Reading dives…'}
              </Text>
              <SecondaryButton label="Stop" onPress={cancel} style={styles.backButton} />
            </>
          ) : status === 'done' ? (
            <>
              <Text accessibilityRole="header" style={[styles.title, { color: colors.good, marginTop: 12 }]}>Download complete</Text>
              <Text style={styles.body}>
                {summary
                  ? `Read ${summary.downloaded} ${summary.downloaded === 1 ? 'dive' : 'dives'} — `
                    + `${summary.saved} added`
                    + (summary.duplicate ? `, ${summary.duplicate} already in your log` : '')
                    + '. Any matches with another computer are on the next screen.'
                  : 'No dives read.'}
              </Text>
              <PrimaryButton label="Review logbook" onPress={onClose} style={styles.backButton} />
              <SecondaryButton label="Disconnect computer" onPress={disconnect} style={styles.backButton} />
            </>
          ) : (
            <>
              <Text style={styles.body}>
                {baselineKnown
                  ? 'Sync recent dives, or read the full history to recover older or deleted dives.'
                  : 'First import? Choose Full re-download to read the complete history.'}
              </Text>
              <DownloadActions baselineKnown={baselineKnown} onDisconnect={disconnect} download={download} connectedDevice={connectedDevice} timeSync={timeSync} onSyncClock={syncClock} />
            </>
          )}
          {SHOW_PROTOCOL_TOOLS && looksLikeSuunto(connectedDevice.name) && !downloading ? (
            <SuuntoExplorer explore={suuntoExplore} onExplore={exploreSuuntoFiles} />
          ) : null}
          {SHOW_PROTOCOL_TOOLS && looksLikeShearwater(connectedDevice.name) && !downloading ? (
            <ShearwaterScanner scan={shearwaterScan} onScan={scanShearwaterSettings} />
          ) : null}
        </View>
      ) : (
        <>
          <Text style={[styles.connectedLabel, { marginTop: 16 }]}>{mode === 'pair' ? 'PAIR A NEW COMPUTER' : 'SAVED COMPUTERS'}</Text>
          {scanning ? (
            <View style={styles.scanningRow}>
              <ActivityIndicator color={colors.cyan} />
              <Text style={styles.scanningText}>Scanning…</Text>
              <Pressable onPress={stopScan} hitSlop={8}><Text style={styles.stopText}>Stop</Text></Pressable>
            </View>
          ) : (
            <PrimaryButton
              label={connecting ? 'Connecting…' : mode === 'pair' ? 'Scan for new computers' : 'Find saved computers'}
              onPress={() => scan({ mode })}
              disabled={connecting || !savedDevicesLoaded || (mode === 'saved' && !savedDevices.length)}
              style={styles.scanButton}
            />
          )}

          {visibleDevices.length > 0 ? (
            <View style={styles.deviceList}>
              {visibleDevices.map((device) => (
                <View key={device.id}>
                  <DeviceRow device={device} onConnect={chooseComputer} disabled={connecting} />
                  {mode === 'saved' ? <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${device.name} from saved computers`} disabled={connecting} onPress={() => removeComputer(device)} style={styles.removeButton}>
                    <Text style={styles.linkText}>Remove from saved</Text>
                  </Pressable> : null}
                </View>
              ))}
            </View>
          ) : scanning ? null : (
            <Text style={styles.hint}>{!savedDevicesLoaded ? 'Loading saved computers…' : mode === 'pair' ? 'No new computers found yet. Put yours in pairing mode, then scan.' : 'No saved computers yet. Pair your computer once to keep it here.'}</Text>
          )}

          <SecondaryButton
            label={mode === 'saved' ? 'Pair a new computer' : 'Back to saved computers'}
            disabled={connecting || !savedDevicesLoaded}
            onPress={() => {
              stopScan();
              const next = mode === 'saved' ? 'pair' : 'saved';
              setMode(next);
              if (next === 'pair') scan({ mode: 'pair' });
            }}
            style={styles.backButton}
          />

          <SecondaryButton label="Back" onPress={onClose} style={styles.backButton} />
        </>
      )}

      {!downloading && status !== 'done' ? <ConnectionHelp key={connectedDevice?.id || 'scan'} suunto={showSuuntoHint} /> : null}
      <DownloadConsole log={log} onClear={clearLog} />
    </Card>
  );
}

const styles = StyleSheet.create({
  card: {},
  title: { color: colors.text, fontSize: 18, fontWeight: '700' },
  body: { color: colors.muted, fontSize: 14, lineHeight: 21, marginTop: 8 },
  scanButton: { marginTop: 14 },
  backButton: { marginTop: 12 },
  removeButton: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start', paddingHorizontal: 12 },
  flexButton: { flex: 1 },
  doneActions: { gap: 10, marginTop: 16 },
  help: { borderTopColor: colors.line, borderTopWidth: StyleSheet.hairlineWidth, marginTop: 16 },
  disclosure: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between', minHeight: 44, gap: 8 },
  errorTitle: { color: colors.danger, fontSize: 15, fontWeight: '700' },
  errorBody: { color: colors.text, fontSize: 13, lineHeight: 20, marginTop: 6 },
  errorDetailLabel: { color: colors.danger, fontSize: 13, fontWeight: '600' },
  linkRow: { marginTop: 10, alignItems: 'center' },
  linkText: { color: colors.cyan, fontSize: 12, fontWeight: '700' },
  error: {
    backgroundColor: 'rgba(255,127,127,0.1)',
    borderColor: 'rgba(255,127,127,0.35)',
    borderRadius: radii.sm,
    borderWidth: 1,
    color: colors.danger,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 12,
    padding: 10,
  },
  scanningRow: { alignItems: 'center', flexDirection: 'row', gap: 10, marginTop: 16 },
  scanningText: { color: colors.text, flex: 1, fontSize: 13, fontWeight: '700' },
  stopText: { color: colors.cyan, fontSize: 13, fontWeight: '800' },
  hint: { color: colors.faint, fontSize: 11, marginTop: 12 },
  suuntoHint: {
    backgroundColor: 'rgba(112,221,246,0.08)',
    borderColor: 'rgba(112,221,246,0.3)',
    borderRadius: radii.sm,
    borderWidth: 1,
    color: colors.muted,
    fontSize: 12,
    lineHeight: 17,
    marginTop: 12,
    padding: 10,
  },
  progressText: { color: colors.muted, fontSize: 12, marginTop: 8 },
  timeSyncOk: { color: colors.good, fontSize: 12, fontWeight: '700', marginTop: 8, textAlign: 'center' },
  timeSyncErrorText: { color: colors.danger, fontSize: 12, fontWeight: '700', marginTop: 8, textAlign: 'center' },
  deviceList: { gap: 8, marginTop: 14 },
  explorer: { borderColor: colors.line, borderTopWidth: 1, marginTop: 16, paddingTop: 12 },
  gasBox: { backgroundColor: 'rgba(112,226,163,0.08)', borderColor: 'rgba(112,226,163,0.3)', borderRadius: radii.sm, borderWidth: 1, marginTop: 12, padding: 12 },
  gasLabel: { color: colors.good, fontSize: 10, fontWeight: '900', letterSpacing: 1 },
  gasValue: { color: colors.text, fontSize: 26, fontWeight: '900', marginTop: 2 },
  gasSub: { color: colors.muted, fontSize: 13, fontWeight: '700' },
  outcome: { fontSize: 13, fontWeight: '700', lineHeight: 19, marginTop: 10 },
  deviceRow: {
    alignItems: 'center',
    backgroundColor: colors.backgroundRaised,
    borderColor: colors.lineStrong,
    borderRadius: radii.md,
    borderWidth: 1,
    flexDirection: 'row',
    justifyContent: 'space-between',
    minHeight: 56,
    paddingHorizontal: 13,
    paddingVertical: 10,
  },
  rowDisabled: { opacity: 0.5 },
  pressed: { opacity: 0.75 },
  deviceInfo: { flex: 1 },
  deviceName: { color: colors.text, fontSize: 14, fontWeight: '800' },
  deviceId: { color: colors.faint, fontSize: 11, marginTop: 2 },
  signal: { flexDirection: 'row', gap: 3 },
  signalDot: { backgroundColor: colors.line, borderRadius: 2, height: 12, width: 4 },
  signalDotOn: { backgroundColor: colors.cyan },
  connectedBox: {
    backgroundColor: 'rgba(112,226,163,0.08)',
    borderColor: 'rgba(112,226,163,0.3)',
    borderRadius: radii.md,
    borderWidth: 1,
    marginTop: 14,
    padding: 13,
  },
  connectedLabel: { color: colors.good, fontSize: 10, fontWeight: '900', letterSpacing: 1.2 },
  connectedName: { color: colors.text, fontSize: 16, fontWeight: '900', marginBottom: 8, marginTop: 4 },
});
