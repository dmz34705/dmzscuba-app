import Slider from '@react-native-community/slider';
import { DIVE_DAY_LEVELS, DIVE_DAY_DURATIONS } from '../lib/locationLog/diveDay';
import { useEffect, useState } from 'react';
import { Alert, Modal, Pressable, StyleSheet, Switch, Text, View } from 'react-native';

import MenuPage from '../components/MenuPage';
import { SETTINGS_SECTIONS } from '../application/navigation';
import { StatusBanner } from '../components/ScreenLayout';
import { GroupedSection, NavigationRow, SecondaryButton } from '../components/Ui';
import {
  captureCurrentLocationBreadcrumb,
  startDiveDay,
  endDiveDay,
  ensureLocationTracking,
  getLocationTrackingStatus,
  getLocationRecordingSummary,
  startLocationTracking,
  stopLocationTracking,
} from '../lib/locationLog/locationTrackingService';
import { clearLocationPoints } from '../lib/locationLog/storage';
import { colors, spacing } from '../theme';
import { DEFAULT_PROFILE_COLORS } from '../lib/appSettings';
import { restoreJsonBackup } from '../lib/diveLog/storage';
import { shareLogbookExport } from '../features/diveLog/shareLogbookExport';
import GearAdviceSheet from '../features/gearChecklist/GearAdviceSheet';
import { backupNow, devBackupStatus, devBackupsAvailable, listDevBackups, reloadApp, restoreDevBackup } from '../lib/devBackup';
import {
  choosePortableBackup,
  portableBackupDescription,
  restorePortableBackup,
  sharePortableBackup,
} from '../lib/portableBackup';

async function restoreLogbookFile() {
  let DocumentPicker;
  let FileSystem;
  try {
    DocumentPicker = require('expo-document-picker');
    FileSystem = require('expo-file-system');
  } catch {
    throw new Error('File restore is available in a full app build, not Expo Go.');
  }
  const result = await DocumentPicker.getDocumentAsync({ type: 'application/json', copyToCacheDirectory: true });
  if (result.canceled) return null;
  const file = new FileSystem.File(result.assets[0].uri);
  const summary = await restoreJsonBackup(await file.text());
  return summary;
}

function LogbookExportCard() {
  const [busy, setBusy] = useState(false);
  const run = async (action) => {
    setBusy(true);
    try { await action(); }
    catch (error) { Alert.alert('Logbook backup', error?.message || 'The operation could not be completed.'); }
    finally { setBusy(false); }
  };
  return (
    <View>
      <Text style={[styles.settingBody, styles.sectionContent]}>JSON backup includes all computer profiles. Restore adds dives while keeping the current logbook.</Text>
      <NavigationRow disabled={busy} title="Save JSON backup" body="All dive records and samples" onPress={() => run(() => shareLogbookExport('json', null, 'full', true))} />
      <NavigationRow disabled={busy} title="Export CSV" body="Dive summaries for spreadsheets" onPress={() => run(() => shareLogbookExport('csv'))} />
      <NavigationRow disabled={busy} title="Export UDDF" body="Dive interchange file" onPress={() => run(() => shareLogbookExport('uddf'))} />
      <NavigationRow disabled={busy} title="Restore JSON backup" body="Add dives from a saved file" onPress={() => run(async () => {
        const result = await restoreLogbookFile();
        if (result) Alert.alert('Restore complete', `${result.importedDives.length} dives added. Existing dives were kept.`);
      })} last />
      {busy ? <Text accessibilityLiveRegion="polite" style={[styles.settingBody, styles.sectionContent]}>Working…</Text> : null}
    </View>
  );
}

function PortableBackupCard() {
  const [busy, setBusy] = useState('');
  const save = async () => {
    setBusy('Preparing app records…');
    try {
      const result = await sharePortableBackup({
        onProgress: ({ done, total }) => setBusy(`Adding files ${done} of ${total}…`),
      });
      Alert.alert('Backup prepared', `${portableBackupDescription(result.counts)} included. Keep the .dmzbackup file you saved from the share sheet.`);
    } catch (error) {
      Alert.alert('Complete backup', error?.message || 'The backup could not be created.');
    } finally { setBusy(''); }
  };
  const choose = async () => {
    setBusy('Opening Files…');
    try {
      const selected = await choosePortableBackup();
      setBusy('');
      if (!selected) return;
      const { manifest } = selected;
      Alert.alert(
        'Restore complete app backup?',
        `Replace this app’s local data with the backup from ${backupWhen(manifest.createdAt)}?\n\n${portableBackupDescription(manifest.counts)}\n\nYou’ll sign in again after restore.`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Restore everything',
            style: 'destructive',
            onPress: async () => {
              setBusy('Staging backup…');
              try {
                await restorePortableBackup(selected.uri, {
                  onProgress: ({ done, total }) => setBusy(`Restoring files ${done} of ${total}…`),
                });
                Alert.alert('Restore complete', 'The app will reload with the restored data. Sign in again to reconnect cloud data.', [
                  { text: 'Reload app', onPress: reloadApp },
                ]);
              } catch (error) {
                Alert.alert('Complete restore', error?.message || 'The backup could not be restored.');
              } finally { setBusy(''); }
            },
          },
        ],
      );
    } catch (error) {
      setBusy('');
      Alert.alert('Complete restore', error?.message || 'The selected backup could not be opened.');
    }
  };
  return (
    <View>
      <Text style={[styles.settingBody, styles.sectionContent]}>
        Creates one .dmzbackup file containing all local app records, dive profiles, photos, PDFs, and attachments. Sign-in credentials are never included.
      </Text>
      <NavigationRow disabled={Boolean(busy)} title="Save complete backup" body="Choose where to keep one portable file" onPress={save} />
      <NavigationRow disabled={Boolean(busy)} title="Restore complete backup" body="Choose a .dmzbackup file from Files" onPress={choose} last />
      {busy ? <Text accessibilityLiveRegion="polite" style={[styles.settingBody, styles.sectionContent]}>{busy}</Text> : null}
    </View>
  );
}

// Development builds: every app record and photo, copied to the computer through Metro (src/lib/devBackup.js).
const REASONS = { manual: 'Manual', automatic: 'Automatic', 'before-restore': 'Before a restore' };
const backupWhen = (iso) => { const date = new Date(iso); return Number.isFinite(date.getTime()) ? date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : iso; };
const backupContents = (counts = {}) => [`${counts.dives || 0} dives`, `${counts.gear || 0} gear items`, `${counts.photos || 0} photos`].join(' · ');
function DevBackupCard() {
  const [status, setStatus] = useState(null);
  const [backups, setBackups] = useState([]);
  const [busy, setBusy] = useState('');
  const refresh = async () => {
    const next = await devBackupStatus();
    setStatus(next);
    setBackups(next.reachable ? await listDevBackups().catch(() => []) : []);
  };
  useEffect(() => { refresh(); }, []);
  const backup = async () => {
    setBusy('Backing up…');
    try {
      const result = await backupNow('manual', { onProgress: ({ sent, total }) => setBusy(`Uploading files ${sent} of ${total}…`) });
      Alert.alert('Backed up', `${backupContents(result.counts)} saved on your computer.`);
      await refresh();
    } catch (error) { Alert.alert('Backup', error?.message || 'The backup could not be completed.'); }
    finally { setBusy(''); }
  };
  const restore = (item) => Alert.alert('Restore this backup?', `Replace everything on this phone with the backup from ${backupWhen(item.createdAt)} (${backupContents(item.counts)}). What's here now is backed up first.`, [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Restore', style: 'destructive', onPress: async () => {
      setBusy('Restoring…');
      try {
        await restoreDevBackup(item.id, { onProgress: ({ done, total }) => setBusy(`Downloading files ${done} of ${total}…`) });
        Alert.alert('Restored', 'The app will reload with the restored data.', [{ text: 'OK', onPress: reloadApp }]);
      } catch (error) { Alert.alert('Restore', error?.message || 'The restore could not be completed. Your data was not changed.'); }
      finally { setBusy(''); }
    } },
  ]);
  const latest = backups[0];
  return (
    <View>
      <Text style={[styles.settingBody, styles.sectionContent]}>
        {status == null ? 'Checking for your computer…'
          : status.reachable ? `Everything — logbook, gear locker, photos, and settings — is copied to ${status.dir} on your computer, automatically when you leave the app and whenever you tap Back up now. Deleting the app never touches it.${latest ? ` Last backup: ${backupWhen(latest.createdAt)}.` : ' No backups yet.'}`
            : status.error || 'Your computer isn\'t reachable. Start the development server (npx expo start) and open the app from it to back up or restore.'}
      </Text>
      <NavigationRow disabled={Boolean(busy) || !status?.reachable} title="Back up now" body="Copy all app data and photos to your computer" onPress={backup} last={!backups.length} />
      {backups.slice(0, 8).map((item, index) => (
        <NavigationRow key={item.id} disabled={Boolean(busy)} title={`${backupWhen(item.createdAt)} · ${REASONS[item.reason] || item.reason}`} body={`${backupContents(item.counts)} · tap to restore`}
          onPress={() => restore(item)} last={index === Math.min(backups.length, 8) - 1} />
      ))}
      {busy ? <Text accessibilityLiveRegion="polite" style={[styles.settingBody, styles.sectionContent]}>{busy}</Text> : null}
    </View>
  );
}

function SettingChoices({ label, body, value, onChange, choices, last = false }) {
  return (
    <View style={[styles.settingRow, last && styles.settingRowLast]}>
      <View style={styles.settingCopy}>
        <Text style={styles.settingTitle}>{label}</Text>
        <Text style={styles.settingBody}>{body}</Text>
      </View>
      <View style={styles.choices}>
        {choices.map(({ key, label: choiceLabel }) => (
          <SecondaryButton key={key} label={choiceLabel} onPress={() => onChange(key)} selected={value === key} style={styles.choice} />
        ))}
      </View>
    </View>
  );
}

function ColorChoices({ label, value, onChange, choices }) {
  return (
    <View style={styles.colorChoiceRow}>
      <Text style={styles.settingTitle}>{label}</Text>
      <View style={styles.colorChoices}>
        {choices.map((color) => (
          <Pressable
            accessibilityLabel={`${label} ${color}`}
            accessibilityRole="button"
            accessibilityState={{ selected: value === color }}
            key={color}
            onPress={() => onChange(color)}
            style={[styles.colorSwatch, { backgroundColor: color }, value === color && styles.colorSwatchSelected]}
          />
        ))}
      </View>
    </View>
  );
}

// Self-contained: the async permission dance and its transient feedback
// ("requesting…", "denied — here's why") are UI-only state that doesn't
// belong in the persisted settings blob, which only records the user's
// on/off intent.
function LocationLoggingCard({ enabled, onChange }) {
  const [available, setAvailable] = useState(true); // assume yes until checked, to avoid a flash of "unavailable"
  const [running, setRunning] = useState(false);
  const [statusKnown, setStatusKnown] = useState(false);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState('');
  const [recording, setRecording] = useState(null);
  const [level, setLevel] = useState(1);
  const [hours, setHours] = useState(8);
  const [clock, setClock] = useState(Date.now());
  useEffect(() => {
    let active = true;
    const refresh = () => { setClock(Date.now()); getLocationRecordingSummary().then((value) => { if (active) setRecording(value); }); };
    const timer = setInterval(refresh, 15000);
    return () => { active = false; clearInterval(timer); };
  }, []);
  const changeDiveDay = async (stop = false) => {
    setPending(true);
    setNotice('');
    try {
      if (stop) await endDiveDay();
      else await startDiveDay(DIVE_DAY_LEVELS[level].key, hours);
      setRecording(await getLocationRecordingSummary());
    } catch (error) { setNotice(error.message || 'Could not change Dive Day recording.'); }
    finally { setPending(false); }
  };
  const remaining = recording?.diveDay ? Math.max(0, Math.ceil((recording.diveDay.expiresAt - clock) / 60000)) : 0;

  useEffect(() => {
    let active = true;
    getLocationRecordingSummary().then((value) => { if (active) setRecording(value); });
    (enabled ? ensureLocationTracking() : getLocationTrackingStatus()).then((status) => {
      if (!active) return;
      setAvailable(status.available);
      setRunning(status.running);
      setStatusKnown(true);
      if (enabled && status.available && !status.running) {
        setNotice(!status.servicesEnabled
          ? 'Location Services are off, so no dive-site breadcrumbs are being recorded.'
          : status.permission === 'foreground-only'
            ? 'Background tracking is not active. Set Location to “Always” for DMZ Scuba in iPhone Settings, then turn this off and on again.'
            : status.permission === 'denied'
              ? 'Location permission is not active. Turn this off and on again to request it.'
              : 'Background tracking is not active. Turn this off and on again to restart it.');
      }
    });
    return () => { active = false; };
  }, [enabled]);

  const handleToggle = async (value) => {
    setNotice('');
    if (!value) {
      setPending(true);
      await stopLocationTracking();
      setPending(false);
      setRunning(false);
      onChange(false);
      return;
    }
    setPending(true);
    const { started, permission } = await startLocationTracking();
    setPending(false);
    if (started) {
      setRunning(true);
      onChange(true);
      return;
    }
    onChange(false);
    setNotice(
      permission === 'foreground-only'
        ? 'Location was allowed only "While Using the App." This feature needs "Always" — enable it for DMZ Scuba in iPhone Settings → Privacy & Security → Location Services.'
        : 'Location access was not granted, so this couldn’t turn on. You can allow it later in iPhone Settings → Privacy & Security → Location Services.',
    );
  };

  if (!available) {
    return (
      <View style={styles.sectionContent}>
        <Text style={styles.settingBody}>
          Dive site suggestions need the full app build (not Expo Go) to log location in the background.
        </Text>
      </View>
    );
  }

  return (
    <View style={styles.sectionContent}>
      <View style={styles.switchRow}>
        <View style={styles.settingCopy}>
          <Text style={styles.settingTitle}>Suggest dive sites from location</Text>
          <Text style={styles.settingBody}>
            Logs a coarse location breadcrumb in the background — just enough to tell which dive site or
            marina you were near. When you sync a dive computer, matching entries will offer to link that
            location to the dive. Off by default; nothing is logged unless this is on.
          </Text>
        </View>
        <Switch
          accessibilityLabel="Suggest dive sites from location"
          disabled={pending}
          onValueChange={handleToggle}
          thumbColor={enabled ? colors.cyan : colors.faint}
          trackColor={{ false: colors.surfaceSoft, true: 'rgba(112,221,246,0.38)' }}
          value={enabled}
        />
      </View>
      {enabled && statusKnown && running ? (
        <Text style={styles.locationActive}>Background tracking is active.</Text>
      ) : null}
      {enabled && running ? <View style={{ marginTop: spacing.md }}>
        <SecondaryButton label="Record precise location now" disabled={pending} onPress={async () => {
          setPending(true);
          try {
            const point = await captureCurrentLocationBreadcrumb({ precise: true });
            setNotice(point ? `Location saved${point.accuracyMeters != null ? ` (reported accuracy ±${Math.round(point.accuracyMeters)} m)` : ''}.`
              : 'No location fix available. Check permissions and try again outside.');
            setRecording(await getLocationRecordingSummary());
          } finally { setPending(false); }
        }} />
        <Text style={styles.settingTitle}>Dive Day recording</Text>
        <Text style={styles.settingBody}>Temporarily record more precise, frequent locations. Your normal breadcrumb logging stays enabled afterward. Accuracy and delivery depend on your phone and permissions; iOS controls update timing.</Text>
        <Text style={styles.settingTitle}>{DIVE_DAY_LEVELS[level].label}</Text>
        <Slider minimumValue={0} maximumValue={2} step={1} value={level} onValueChange={setLevel}
          disabled={pending} accessibilityLabel="Dive Day recording detail"
          minimumTrackTintColor={colors.cyan} thumbTintColor={colors.cyan} />
        <Text style={styles.settingBody}>{DIVE_DAY_LEVELS[level].description}</Text>
        <Text style={styles.settingBody}>All three levels request precise fixes. More frequent updates use more battery.</Text>
        <View style={styles.choices}>{DIVE_DAY_DURATIONS.map((duration) => <SecondaryButton key={duration} label={`${duration} hr`}
          selected={hours === duration} disabled={pending} onPress={() => setHours(duration)} style={styles.choice} />)}</View>
        <SecondaryButton label={remaining ? 'Apply and restart timer' : 'Start Dive Day'} disabled={pending} onPress={() => changeDiveDay()} />
        {remaining ? <>
          <Text accessibilityLiveRegion="polite" style={styles.locationActive}>{DIVE_DAY_LEVELS.find((item) => item.key === recording.diveDay.level)?.label} active · {Math.floor(remaining / 60)} hr {remaining % 60} min remaining</Text>
          <SecondaryButton label="Stop Dive Day now" disabled={pending} onPress={() => changeDiveDay(true)} />
        </> : null}
        <Text style={styles.settingBody}>Returns to normal logging when the timer ends. If your phone pauses the app, this happens when recording resumes. Phone history stays on this device for up to 90 days; older points are trimmed as history fills. App backups may include it.</Text>
      </View> : null}
      {notice ? <Text style={styles.locationNotice}>{notice}</Text> : null}
      <SecondaryButton label="Delete saved phone locations" disabled={pending} onPress={() => Alert.alert(
        'Delete phone location history?', 'This removes the phone breadcrumb history on this device. Locations already linked to dives stay in your logbook.',
        [{ text: 'Cancel', style: 'cancel' }, { text: 'Delete history', style: 'destructive', onPress: async () => {
          setPending(true);
          try { await clearLocationPoints(); setRecording(await getLocationRecordingSummary()); }
          catch { setNotice('Could not delete saved locations. Please try again.'); }
          finally { setPending(false); }
        } }],
      )} />
      {recording ? <Text style={styles.settingBody}>
        {recording.lastRecordedAt
          ? `${recording.pointCount} locations saved. Latest: ${new Date(recording.lastRecordedAt).toLocaleString()}.`
          : 'No phone locations have been recorded yet.'}
      </Text> : null}
    </View>
  );
}

export default function SettingsScreen({ accountEmail = '', authStatus = 'signedOut', settings, onChange, syncStatus = 'local', onBack, section = null, onOpenSection, onRunFirstTimeSetup }) {
  const [temperaturePreferencesOpen, setTemperaturePreferencesOpen] = useState(false);
  const update = (key, value) => onChange({ ...settings, [key]: value });
  const signedIn = authStatus === 'signedIn';
  const syncCopy = syncStatus === 'saving'
    ? 'Saving changes to your DMZ Scuba account…'
    : syncStatus === 'error'
      ? 'Saved on this device. Account sync will retry automatically.'
      : signedIn
        ? `Synced with ${accountEmail || 'your DMZ Scuba account'}.`
        : 'Saved on this device. Sign in from Account to carry these settings to another device.';
  return (
    <MenuPage title={SETTINGS_SECTIONS[section] || 'Settings'} onBack={onBack} backLabel={section ? 'Settings' : 'More'}>
      {!section ? <>
        <GroupedSection title="Preferences">
          <NavigationRow title="Run personal setup" body={settings.firstTimeSetup?.status === 'skipped' ? 'Skipped previously · configure personalization' : 'Units, dive preferences, baseline and optional features'} onPress={onRunFirstTimeSetup} />
          <NavigationRow title="Temperature & gear preferences" body="Tell Atlas what you actually wear in each water-temperature range" onPress={() => setTemperaturePreferencesOpen(true)} />
          <NavigationRow title="Units" body={`Depth: ${settings.depthUnit} · Pressure: ${settings.pressureUnit} · Volume: ${settings.gasVolumeUnit} · Temperature: °${settings.temperatureUnit}`} onPress={() => onOpenSection('units')} />
          <NavigationRow title="Calculator preferences" body={settings.trimixMode ? 'Trimix enabled' : 'Recreational nitrox'} onPress={() => onOpenSection('calculator')} />
          <NavigationRow title="Dive profile graph" body="Line colors, weight, and photo pins" onPress={() => onOpenSection('graph')} last />
        </GroupedSection>
        <GroupedSection title="Logbook & privacy">
          <SettingChoices label="Dive detail layout" body="Visual highlights the shape of your dive. Compact puts the numbers first. Both include the map and full profile." value={settings.diveDetailLayout} onChange={(value) => update('diveDetailLayout', value)} choices={[{ key: 'visual', label: 'Visual' }, { key: 'compact', label: 'Compact' }]} />
          <NavigationRow title="Export & backup" body="Save or restore the complete app and logbook" onPress={() => onOpenSection('backup')} />
          <NavigationRow title="Location" body={settings.locationLoggingEnabled ? 'Dive site suggestions enabled' : 'Dive site suggestions off'} onPress={() => onOpenSection('location')} last />
        </GroupedSection>
        <StatusBanner
          body={syncCopy}
          label={signedIn ? 'ACCOUNT SYNC' : 'LOCAL SETTINGS'}
          style={styles.syncStatus}
          tone={syncStatus === 'error' ? 'warning' : signedIn ? 'success' : 'info'}
        />

      </> : null}
        {section === 'calculator' ? <GroupedSection title="Calculator mode">
          <View style={styles.sectionContent}>
          <View style={styles.switchRow}>
            <View style={styles.settingCopy}>
              <Text style={styles.settingTitle}>Trimix mode</Text>
              <Text style={styles.settingBody}>Show helium fields, trimix blending steps, END, and helium tissue calculations.</Text>
            </View>
            <Switch
              accessibilityLabel="Trimix mode"
              onValueChange={(value) => update('trimixMode', value)}
              thumbColor={settings.trimixMode ? colors.cyan : colors.faint}
              trackColor={{ false: colors.surfaceSoft, true: 'rgba(112,221,246,0.38)' }}
              value={settings.trimixMode}
            />
          </View>
          <View style={styles.modeStatus}>
            <Text style={styles.modeStatusLabel}>{settings.trimixMode ? 'TRIMIX ENABLED' : 'RECREATIONAL NITROX'}</Text>
            <Text style={styles.modeStatusText}>{settings.trimixMode ? 'Helium controls are visible in supported calculator tools.' : 'Helium controls stay hidden to keep the core tools clear for newer divers.'}</Text>
          </View>
        </View>
        </GroupedSection> : null}

        {section === 'units' ? <GroupedSection title="Default units">
          <View style={styles.sectionContent}>
          <SettingChoices label="Depth" body="Dive depth, MOD, EAD, END, and ceilings." value={settings.depthUnit} onChange={(value) => update('depthUnit', value)} choices={[{ key: 'ft', label: 'Feet' }, { key: 'm', label: 'Meters' }]} />
          <SettingChoices label="Pressure" body="Cylinder pressure and gas-blending instructions." value={settings.pressureUnit} onChange={(value) => update('pressureUnit', value)} choices={[{ key: 'psi', label: 'PSI' }, { key: 'bar', label: 'Bar' }]} />
          <SettingChoices label="Gas volume" body="RMV, gas-used, and required-gas results." value={settings.gasVolumeUnit} onChange={(value) => update('gasVolumeUnit', value)} choices={[{ key: 'ft³', label: 'ft³' }, { key: 'L', label: 'Liters' }]} />
          <SettingChoices last label="Temperature" body="Water, weather, and future exposure tools." value={settings.temperatureUnit} onChange={(value) => update('temperatureUnit', value)} choices={[{ key: 'F', label: '°F' }, { key: 'C', label: '°C' }]} />
        </View>
        </GroupedSection> : null}

        {section === 'location' ? <GroupedSection title="Dive site suggestions">
          <LocationLoggingCard enabled={settings.locationLoggingEnabled} onChange={(value) => update('locationLoggingEnabled', value)} />
        </GroupedSection> : null}

        {section === 'graph' ? <GroupedSection title="Dive profile graph">
          <View style={styles.sectionContent}>
          <Text style={styles.settingBody}>Choose the trace colors and line weight used by the interactive dive profile. These settings do not change stored dive data.</Text>
          <ColorChoices label="Depth" value={settings.profileColors?.depth || DEFAULT_PROFILE_COLORS.depth} onChange={(value) => update('profileColors', { ...settings.profileColors, depth: value })} choices={['#70DDF6', '#5DA9E9', '#FFFFFF', '#D98CFF']} />
          <ColorChoices label="Temperature" value={settings.profileColors?.temperature || DEFAULT_PROFILE_COLORS.temperature} onChange={(value) => update('profileColors', { ...settings.profileColors, temperature: value })} choices={['#FFB36A', '#FF7F7F', '#FFE27A', '#FFFFFF']} />
          <ColorChoices label="Tank pressure" value={settings.profileColors?.pressure || DEFAULT_PROFILE_COLORS.pressure} onChange={(value) => update('profileColors', { ...settings.profileColors, pressure: value })} choices={['#F0C84B', '#70E2A3', '#70DDF6', '#FFFFFF']} />
          <ColorChoices label="ppO₂" value={settings.profileColors?.oxygen || DEFAULT_PROFILE_COLORS.oxygen} onChange={(value) => update('profileColors', { ...settings.profileColors, oxygen: value })} choices={['#70E2A3', '#70DDF6', '#FFB36A', '#FFFFFF']} />
          <ColorChoices label="Setpoint" value={settings.profileColors?.setpoint || DEFAULT_PROFILE_COLORS.setpoint} onChange={(value) => update('profileColors', { ...settings.profileColors, setpoint: value })} choices={['#70E2A3', '#D98CFF', '#70DDF6', '#FFFFFF']} />
          <ColorChoices label="Grid" value={settings.profileColors?.grid || DEFAULT_PROFILE_COLORS.grid} onChange={(value) => update('profileColors', { ...settings.profileColors, grid: value })} choices={['#6F8DA2', '#A7C4D8', '#3C6A85', '#FFFFFF']} />
          <SettingChoices label="Line weight" body="Applies to depth, temperature, pressure, and oxygen traces." value={settings.profileLineWidth || 2.75} onChange={(value) => update('profileLineWidth', value)} choices={[{ key: 1.5, label: 'Thin' }, { key: 2.75, label: 'Standard' }, { key: 4, label: 'Bold' }]} />
          <SettingChoices label="Photos" body="Pins mark where each photo was taken; previews pop up a thumbnail as you drag past one." value={settings.profilePhotoMode || 'previews'} onChange={(value) => update('profilePhotoMode', value)} choices={[{ key: 'off', label: 'Off' }, { key: 'pins', label: 'Pins' }, { key: 'previews', label: 'Previews' }]} last />
        </View>
        </GroupedSection> : null}

        {section === 'backup' ? <GroupedSection title="Complete app backup">
          <PortableBackupCard />
        </GroupedSection> : null}
        {section === 'backup' && devBackupsAvailable() ? <GroupedSection title="Automatic computer backups · development">
          <DevBackupCard />
        </GroupedSection> : null}
        {section === 'backup' ? <GroupedSection title="Logbook backup">
          <LogbookExportCard />
        </GroupedSection> : null}

        {section === 'units' || section === 'calculator' ? <Text style={styles.footer}>Changing a default affects newly opened calculators. Values already entered on an open screen are not overwritten.</Text> : null}
        <Modal visible={temperaturePreferencesOpen} animationType="slide" onRequestClose={() => setTemperaturePreferencesOpen(false)}>
          {temperaturePreferencesOpen ? <GearAdviceSheet preferencesOnly appSettings={settings} onClose={() => setTemperaturePreferencesOpen(false)} /> : null}
        </Modal>
    </MenuPage>
  );
}

const styles = StyleSheet.create({
  syncStatus: { marginBottom: spacing.lg },
  sectionContent: { padding: spacing.md },
  switchRow: { alignItems: 'center', flexDirection: 'row', gap: 14 },
  settingRow: { borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth, paddingBottom: 16, paddingTop: 16 },
  settingRowLast: { borderBottomWidth: 0, paddingBottom: 2 },
  settingCopy: { flex: 1 },
  settingTitle: { color: colors.text, fontSize: 15, fontWeight: '800' },
  settingBody: { color: colors.muted, fontSize: 13, lineHeight: 19, marginTop: 4 },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 7, marginTop: 11 },
  colorChoiceRow: { borderBottomColor: colors.line, borderBottomWidth: 1, paddingBottom: 12, paddingTop: 12 },
  colorChoices: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 10 },
  colorSwatch: { borderColor: colors.lineStrong, borderRadius: 14, borderWidth: 2, height: 44, width: 44 },
  colorSwatchSelected: { borderColor: colors.text, borderWidth: 3, transform: [{ scale: 1.12 }] },
  choice: { flex: 1, minHeight: 44, minWidth: 70, paddingVertical: 8 },
  modeStatus: { borderTopColor: colors.line, borderTopWidth: StyleSheet.hairlineWidth, marginTop: 15, paddingTop: 12 },
  modeStatusLabel: { color: colors.cyan, fontSize: 9, fontWeight: '900', letterSpacing: 1.1 },
  modeStatusText: { color: colors.muted, fontSize: 11, lineHeight: 16, marginTop: 4 },
  locationNotice: {
    backgroundColor: 'rgba(255,127,127,0.1)',
    borderColor: 'rgba(255,127,127,0.35)',
    borderRadius: 10,
    borderWidth: 1,
    color: colors.danger,
    fontSize: 11,
    lineHeight: 16,
    marginTop: 12,
    padding: 10,
  },
  locationActive: { color: colors.good, fontSize: 11, fontWeight: '800', marginTop: 12 },
  footer: { color: colors.faint, fontSize: 12, lineHeight: 18, marginHorizontal: 2, textAlign: 'center' },
});
