import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  Dimensions,
  FlatList,
  Image,
  Keyboard,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import * as ImagePicker from 'expo-image-picker';
import * as MediaLibrary from 'expo-media-library/legacy';
import Svg, { Circle, Defs, LinearGradient as SvgGradient, Stop, Line, Path, Text as SvgText } from 'react-native-svg';

import DiveAtlasCard from '../features/diveLocation/DiveAtlasCard';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { catalogSite } from '../features/oceanAtlas/catalog';
import { destinationProfile } from '../features/oceanAtlas/destinationProfiles';
import AtlasLocationPicker from '../features/diveLocation/AtlasLocationPicker';
import { editedDiveSite } from '../features/diveLocation/manualLocation';

import { ScreenHeader, SectionLabel } from '../components/AppShell';
import { ContentState } from '../components/ScreenLayout';
import DiveLensScreen from './DiveLensScreen';
import { useReducedMotion } from '../components/Motion';
import { FormError } from '../components/AccountForm';
import { InlineIosPicker, formatDateDisplay, useDatePicker } from '../components/DateField';
import { Card, GroupedSection, NavigationRow, PrimaryButton, SecondaryButton, Stat } from '../components/Ui';
import FeatureIcon from '../features/catalog/FeatureIcon';
import useDiveLog, { ALL_DIVES_KEY } from '../features/diveLog/useDiveLog';
import useDiveListSort from '../features/diveLog/useDiveListSort';
import { NUMBER_KEYBOARD_ACCESSORY_ID, usesNumberKeyboard } from '../lib/numberKeyboard';
import { screenOrientation as ScreenOrientation } from '../lib/screenOrientation';
import {
  DIVE_MODES,
  DIVE_TYPES,
  WATER_TYPES,
  createDive,
  defaultGasLabel,
  mergeGas,
  normalizeDive,
  shiftIso,
} from '../lib/diveLog/schema';
import {
  DEFAULT_DIVE_FILTER,
  countActiveFilters,
  filterDiveRows,
  sanitizeDiveFilter,
} from '../lib/diveLog/filterDives';
import { describeDiveSort, sortDiveRows } from '../lib/diveLog/sortDives';
import { computeDiveLogStats } from '../lib/diveLog/stats';
import { computeDiveTrends } from '../lib/diveLog/diveTrends';
import { deriveDiveTrips, formatTripDateRange } from '../lib/diveLog/trips';
import { shareTripReport } from '../features/diveLog/shareTripReport';
import { indexRowFromDive } from '../lib/diveLog/storage';
import { buildTripDebrief, matchPlanToTrip } from '../features/diveIntelligence/model';
import { loadPlannerState } from '../features/planner/usePlanner';
import {
  averageDepth,
  combinedConsumption,
  surfaceConsumption,
  tankPressuresFromSamples,
} from '../lib/diveLog/logAnalytics';
import { validateDiveRecord } from '../lib/diveLog/validation';
import {
  depthToInput,
  formatCoordinates,
  formatDate,
  formatDepth,
  formatDuration,
  formatGasLabel,
  formatPressure,
  formatTemperature,
  formatTime,
  formatTimeOfDay,
  formatVolume,
  formatWeight,
  minutesToInput,
  parseDepthInput,
  parseNumberInput,
  parsePressureInput,
  parseTemperatureInput,
  parseVolumeInput,
  parseWeightInput,
  pressureToInput,
  temperatureToInput,
  volumeToInput,
  weightToInput,
} from '../lib/diveLog/format';
import { buildLogProfileGeometry } from '../lib/diveLog/profileChart';
import {
  DEFAULT_GALLERY_COLUMNS,
  DEFAULT_GALLERY_SORT,
  GALLERY_GRID_GAP,
  GALLERY_SORTS,
  galleryColumnsForPinch,
  galleryVisibleRows,
  galleryTileSize,
  sortGalleryPhotos,
} from '../lib/diveLog/galleryPhotos';
import { isManagedDivePhotoUri, persistDivePhoto, repairDivePhoto } from '../lib/diveLog/photoStorage';
import {
  buildPhotoImportPlan,
  depthAtPhotoTime,
  photoProfileMarkers,
  findDivePhotoMatches,
  manualDivePhotoMatch,
  photoCapturedAt,
  dedupePhotoAssets,
} from '../lib/diveLog/photoMatching';
import { hiddenDataSections, sectionIsVisible } from '../lib/diveLog/diveModeFields';
import { getLibdivecomputerVersion } from '../../modules/dive-computer-bridge';
import { DEFAULT_PROFILE_COLORS, DEFAULT_PROFILE_DISPLAY } from '../lib/appSettings';
import { captureCurrentLocationBreadcrumb, getLocationRecordingSummary } from '../lib/locationLog/locationTrackingService';
import DiveComputerDownloadPanel from '../features/diveComputerDownload/DiveComputerDownloadPanel';
import useDiveComputerDownload from '../features/diveComputerDownload/useDiveComputerDownload';
import DiveShareCardScreen from '../features/diveShareCard/DiveShareCardScreen';
import DivePhotoShareScreen from '../features/divePhotoShare/DivePhotoShareScreen';
import DiveFilterSheet from '../features/diveLog/DiveFilterSheet';
import { clearPendingReview, hasPendingReview } from '../features/diveComputerDownload/downloadReviewFlag';
import { colors, radii, shadow, spacing } from '../theme';
import { shareLogbookExport } from '../features/diveLog/shareLogbookExport';

const DIVE_MODE_LABELS = { oc: 'Open circuit', ccr: 'Closed circuit', scr: 'Semi-closed', gauge: 'Gauge', freedive: 'Freedive' };
const WATER_TYPE_LABELS = { salt: 'Salt', fresh: 'Fresh' };

// ---------------------------------------------------------------------------
// Form <-> record mapping
// ---------------------------------------------------------------------------

function pad2(value) {
  return String(value).padStart(2, '0');
}

function todayDateInput() {
  const now = new Date();
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

function isoToDateInput(iso) {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return '';
  const date = new Date(time);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function combineDateTime(dateText, timeText) {
  const date = String(dateText || '').trim();
  const time = String(timeText || '').trim() || '00:00';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return '';
  const parsed = new Date(`${date}T${/^\d{1,2}:\d{2}$/.test(time) ? time : '00:00'}`);
  return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString();
}

function splitList(text) {
  return String(text || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function blankForm() {
  return {
    date: todayDateInput(),
    time: '',
    number: '',
    siteName: '',
    siteLink: null,
    location: '',
    country: '',
    latitude: '',
    longitude: '',
    operator: '',
    buddies: '',
    durationMin: '',
    surfaceIntervalMin: '',
    maxDepth: '',
    avgDepth: '',
    waterType: '',
    waterTypeConfirmed: false,
    tempSurface: '',
    tempMin: '',
    tempMax: '',
    visibility: '',
    // Always at least one cylinder: its mix doubles as the dive's gas even
    // when no pressures were recorded, so there is always something to label
    // the dive with.
    cylinders: [blankCylinder()],
    weight: '',
    suit: '',
    diveMode: '',
    types: [],
    rating: 0,
    notes: '',
    tags: '',
  };
}

export function blankCylinder() {
  return { o2: '21', he: '0', volume: '', workPressure: '', start: '', end: '' };
}

function recordToForm(record, units) {
  const mixes = record.gas.mixes.length ? record.gas.mixes : [{ o2: 0.21, he: 0 }];
  // One editable cylinder per stored tank, each carrying the mix it points at.
  // A dive with a mix but no cylinder still gets a row, so its gas is editable.
  const cylinders = (record.gas.tanks.length ? record.gas.tanks : [null]).map((tank, index) => {
    const mix = mixes[tank?.mixIndex ?? index] || mixes[0];
    return {
      o2: String(Math.round(mix.o2 * 100)),
      he: String(Math.round(mix.he * 100)),
      volume: volumeToInput(tank?.volumeLiters, units.gasVolumeUnit, tank?.workPressureBar),
      workPressure: pressureToInput(tank?.workPressureBar, units.pressureUnit),
      start: pressureToInput(tank?.startBar, units.pressureUnit),
      end: pressureToInput(tank?.endBar, units.pressureUnit),
    };
  });
  return {
    date: isoToDateInput(record.startTime) || todayDateInput(),
    time: formatTime(record.startTime),
    number: record.number != null ? String(record.number) : '',
    siteName: record.site.name,
    siteLink: record.site,
    location: record.site.location,
    country: record.site.country,
    latitude: record.site.latitude != null ? String(record.site.latitude) : '',
    longitude: record.site.longitude != null ? String(record.site.longitude) : '',
    operator: record.operator,
    buddies: record.buddies.join(', '),
    durationMin: minutesToInput(record.durationSeconds),
    surfaceIntervalMin: minutesToInput(record.surfaceIntervalSeconds),
    maxDepth: depthToInput(record.water.maxDepthMeters, units.depthUnit),
    avgDepth: depthToInput(record.water.avgDepthMeters, units.depthUnit),
    waterType: record.water.type || '',
    waterTypeConfirmed: Boolean(record.water.typeConfirmed),
    tempSurface: temperatureToInput(record.water.tempSurfaceC, units.temperatureUnit),
    tempMin: temperatureToInput(record.water.tempMinC, units.temperatureUnit),
    tempMax: temperatureToInput(record.water.tempMaxC, units.temperatureUnit),
    visibility: depthToInput(record.water.visibilityMeters, units.depthUnit),
    cylinders: cylinders.length ? cylinders : [blankCylinder()],
    weight: weightToInput(record.gear.weightKg, 'kg'),
    suit: record.gear.exposureSuit,
    diveMode: record.diveMode || '',
    types: [...record.types],
    rating: record.rating || 0,
    notes: record.notes,
    tags: record.tags.join(', '),
  };
}

function formToRecordPartial(form, units) {
  // Each cylinder carries its own mix, but two cylinders of the same gas are
  // one mix on the record — otherwise a twinset would report "Air" twice and
  // double-count in the gas-mix trends.
  const mixes = [];
  const mixIndexOf = (o2Fraction, heFraction) => {
    const found = mixes.findIndex((entry) => entry.o2 === o2Fraction && entry.he === heFraction);
    if (found !== -1) return found;
    mixes.push({ o2: o2Fraction, he: heFraction, label: defaultGasLabel(o2Fraction, heFraction) });
    return mixes.length - 1;
  };

  const cylinders = Array.isArray(form.cylinders) && form.cylinders.length ? form.cylinders : [blankCylinder()];
  const tanks = [];
  for (const cylinder of cylinders) {
    const o2 = parseNumberInput(cylinder.o2);
    const he = parseNumberInput(cylinder.he);
    const mixIndex = mixIndexOf(o2 == null ? 0.21 : o2 / 100, he == null ? 0 : he / 100);

    const startBar = parsePressureInput(cylinder.start, units.pressureUnit);
    const endBar = parsePressureInput(cylinder.end, units.pressureUnit);
    const workPressureBar = parsePressureInput(cylinder.workPressure, units.pressureUnit);
    // In imperial units the cylinder "size" is a gas capacity that only
    // converts to a water volume once we know the working pressure, so parse
    // that first.
    const volumeLiters = parseVolumeInput(cylinder.volume, units.gasVolumeUnit, workPressureBar);
    if (startBar == null && endBar == null && volumeLiters == null && workPressureBar == null) continue;
    tanks.push({ volumeLiters, workPressureBar, startBar, endBar, mixIndex });
  }

  const startTime = combineDateTime(form.date, form.time);
  const parsedStart = Date.parse(startTime);
  const durationMin = parseNumberInput(form.durationMin);
  const surfaceMin = parseNumberInput(form.surfaceIntervalMin);

  return {
    number: parseNumberInput(form.number),
    startTime,
    timezoneOffsetMinutes: Number.isNaN(parsedStart) ? null : -new Date(parsedStart).getTimezoneOffset(),
    durationSeconds: durationMin != null ? Math.round(durationMin * 60) : 0,
    surfaceIntervalSeconds: form.surfaceIntervalMin.trim() && surfaceMin != null ? Math.round(surfaceMin * 60) : null,
    site: editedDiveSite({
      name: form.siteName.trim(),
      location: form.location.trim(),
      country: form.country.trim(),
      latitude: parseNumberInput(form.latitude),
      longitude: parseNumberInput(form.longitude),
    }, form.siteLink),
    operator: form.operator.trim(),
    buddies: splitList(form.buddies),
    water: {
      type: form.waterType || null,
      typeConfirmed: Boolean(form.waterType && form.waterTypeConfirmed),
      maxDepthMeters: parseDepthInput(form.maxDepth, units.depthUnit) || 0,
      avgDepthMeters: parseDepthInput(form.avgDepth, units.depthUnit),
      tempSurfaceC: parseTemperatureInput(form.tempSurface, units.temperatureUnit),
      tempMinC: parseTemperatureInput(form.tempMin, units.temperatureUnit),
      tempMaxC: parseTemperatureInput(form.tempMax, units.temperatureUnit),
      visibilityMeters: parseDepthInput(form.visibility, units.depthUnit),
    },
    gas: { mixes, tanks },
    diveMode: form.diveMode || null,
    types: form.types,
    gear: { weightKg: parseWeightInput(form.weight, 'kg'), exposureSuit: form.suit.trim(), notes: '' },
    rating: form.rating || null,
    notes: form.notes.trim(),
    tags: splitList(form.tags),
  };
}

// ---------------------------------------------------------------------------
// Shared field components
// ---------------------------------------------------------------------------

function Field({ label, value, onChangeText, suffix, placeholder, helper, keyboardType = 'default', autoCapitalize = 'sentences' }) {
  const numberKeyboard = usesNumberKeyboard(keyboardType);
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <View style={styles.inputShell}>
        <TextInput
          accessibilityLabel={label}
          autoCapitalize={autoCapitalize}
          autoCorrect={false}
          inputAccessoryViewID={numberKeyboard ? NUMBER_KEYBOARD_ACCESSORY_ID : undefined}
          keyboardType={keyboardType}
          onChangeText={onChangeText}
          onSubmitEditing={numberKeyboard ? Keyboard.dismiss : undefined}
          placeholder={placeholder}
          placeholderTextColor={colors.faint}
          returnKeyType={numberKeyboard ? 'done' : undefined}
          style={styles.input}
          value={value}
        />
        {suffix ? <Text style={styles.inputSuffix}>{suffix}</Text> : null}
      </View>
      {helper ? <Text style={styles.fieldHelper}>{helper}</Text> : null}
    </View>
  );
}

function DateOnlyField({ label, value, onChangeText, helper }) {
  const picker = useDatePicker({ value, onChange: onChangeText });
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <Pressable accessibilityLabel={label} accessibilityRole="button" onPress={picker.openPicker} style={styles.inputShell}>
        <Text numberOfLines={1} style={value ? styles.input : [styles.input, styles.inputPlaceholder]}>{value ? formatDateDisplay(value) : 'Select date'}</Text>
      </Pressable>
      <InlineIosPicker onChange={onChangeText} picker={picker} />
      {helper ? <Text style={styles.fieldHelper}>{helper}</Text> : null}
    </View>
  );
}

function ChoiceRow({ label, options, value, onChange, allowClear = true }) {
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <ScrollView horizontal contentContainerStyle={styles.choiceRow} showsHorizontalScrollIndicator={false}>
        {options.map((option) => (
          <SecondaryButton
            key={option.key}
            label={option.label}
            onPress={() => onChange(allowClear && value === option.key ? '' : option.key)}
            selected={value === option.key}
            style={styles.choice}
          />
        ))}
      </ScrollView>
    </View>
  );
}

function TagToggles({ label, options, selected, onToggle }) {
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <View style={styles.tagWrap}>
        {options.map((option) => (
          <SecondaryButton
            key={option}
            label={option}
            onPress={() => onToggle(option)}
            selected={selected.includes(option)}
            style={styles.tag}
          />
        ))}
      </View>
    </View>
  );
}

function RatingRow({ value, onChange }) {
  return (
    <View style={styles.field}>
      <Text style={styles.fieldLabel}>Rating</Text>
      <View style={styles.ratingRow}>
        {[1, 2, 3, 4, 5].map((star) => (
          <SecondaryButton
            key={star}
            label={star <= value ? '★' : '☆'}
            onPress={() => onChange(value === star ? 0 : star)}
            selected={star <= value}
            style={styles.ratingStar}
          />
        ))}
      </View>
    </View>
  );
}

function FormSection({ title, children }) {
  return (
    <Card style={styles.formCard}>
      <Text style={styles.formCardTitle}>{title}</Text>
      {children}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Profile chart (only present for imported / downloaded dives)
// ---------------------------------------------------------------------------

function ProfileMetric({ label, value, accent = colors.text, style }) {
  if (!value) return null;
  return (
    <View style={[styles.profileMetric, style]}>
      <Text style={styles.profileMetricLabel}>{label}</Text>
      <Text style={[styles.profileMetricValue, { color: accent }]}>{value}</Text>
    </View>
  );
}

function nearestSampleAt(samples, seconds) {
  if (!samples?.length) return null;
  let low = 0;
  let high = samples.length - 1;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (samples[mid].t < seconds) low = mid + 1;
    else high = mid;
  }
  const after = samples[low];
  const before = samples[Math.max(0, low - 1)];
  return Math.abs((before?.t ?? Infinity) - seconds) <= Math.abs((after?.t ?? Infinity) - seconds)
    ? before
    : after;
}

function profilePointAtX(points, x) {
  if (!points?.length) return null;
  let low = 0;
  let high = points.length - 1;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (points[mid].x < x) low = mid + 1;
    else high = mid;
  }
  const after = points[low];
  const before = points[Math.max(0, low - 1)];
  if (!before || before === after || after.x === before.x) return { ...after, x };
  const ratio = Math.max(0, Math.min(1, (x - before.x) / (after.x - before.x)));
  return {
    x,
    t: before.t + (after.t - before.t) * ratio,
    depth: before.depth + (after.depth - before.depth) * ratio,
    y: before.y + (after.y - before.y) * ratio,
  };
}

function formatProfileTime(seconds) {
  const total = Math.max(0, Math.round(seconds || 0));
  const minutes = Math.floor(total / 60);
  return `${minutes}:${String(total % 60).padStart(2, '0')}`;
}

const EMPTY_MARKERS = [];
const PHOTO_MODE_OPTIONS = [
  { key: 'off', label: 'Off' },
  { key: 'pins', label: 'Pins' },
  { key: 'previews', label: 'Previews' },
];

// Pin heads stand just above the trace; near the surface, where there is no
// room above, they hang below it instead.
function pinHeadY(y, chartHeight) {
  return y - 13 >= 6 ? y - 13 : Math.min(chartHeight - 6, y + 13);
}

function nearestPhotoMarker(markers, x, reach) {
  let best = null;
  for (const marker of markers) {
    const distance = Math.abs(marker.x - x);
    if (distance <= reach && (!best || distance < Math.abs(best.x - x))) best = marker;
  }
  return best;
}

function scrubHint(scrubPoint, activeMarker, photoPreviews, markerCount) {
  if (activeMarker) return photoPreviews ? 'Photo taken here · tap the preview to open it' : 'Photo taken here';
  if (scrubPoint) return 'Showing the nearest recorded sample';
  return markerCount ? 'Touch and drag across the chart · pins mark your photos' : 'Touch and drag across the chart to inspect the dive';
}

// Small thumbnail over the photo pin under the cursor. Sits above the pin, or
// below it when the pin is too close to the top, and never leaves the chart.
function PhotoPinPreview({ marker, chartWidth, chartHeight, size, onPress }) {
  const headY = pinHeadY(marker.y, chartHeight);
  const above = headY - size - 8;
  const top = above >= 0 ? above : Math.min(chartHeight - size, headY + 10);
  const left = Math.max(0, Math.min(chartWidth - size, marker.x - size / 2));
  return (
    <Pressable
      accessibilityLabel="Open this photo"
      accessibilityRole="imagebutton"
      disabled={!onPress}
      onPress={onPress}
      style={[styles.photoPinPreview, { height: size, left, top, width: size }]}
    >
      <Image source={{ uri: marker.uri }} style={styles.photoPinImage} />
    </Pressable>
  );
}

// The live readout: every value under the cursor in one strip, each with the
// colour of the line it reads from. With no cursor it shows the dive summary
// instead (duration, max depth, ...), labelled as such and slightly dimmed.
function ReadoutCell({ label, value, color, idle, fullscreen, width }) {
  return (
    <View style={[styles.readoutCell, fullscreen && styles.readoutCellFullscreen, { borderLeftColor: color, width }]}>
      <Text numberOfLines={1} style={styles.readoutLabel}>{label}</Text>
      <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} style={[styles.readoutValue, fullscreen && styles.readoutValueFullscreen, idle && styles.readoutValueIdle]}>{value}</Text>
    </View>
  );
}

// A toggle chip that doubles as the legend entry for its line.
function DisplayChip({ label, color, on, onPress }) {
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{ checked: on }}
      accessibilityLabel={`${label} on the profile`}
      hitSlop={4}
      onPress={onPress}
      style={({ pressed }) => [styles.displayChip, on && styles.displayChipOn, pressed && styles.pressed]}
    >
      <View style={[styles.displaySwatch, { backgroundColor: on ? color : colors.line }]} />
      <Text style={[styles.displayChipText, on && styles.displayChipTextOn]}>{label}</Text>
    </Pressable>
  );
}

function DisplaySegments({ label, value, options, onChange }) {
  return (
    <View style={styles.displayRow}>
      <Text style={styles.displayRowLabel}>{label}</Text>
      <View style={styles.photoModeSegments}>
        {options.map((option) => {
          const selected = value === option.key;
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected }}
              hitSlop={6}
              key={String(option.key)}
              onPress={() => onChange(option.key)}
              style={[styles.photoModeSegment, selected && styles.photoModeSegmentOn]}
            >
              <Text style={[styles.photoModeText, selected && styles.photoModeTextOn]}>{option.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

const READOUT_GAP = 6;
const LINE_WEIGHT_OPTIONS = [{ key: 1.5, label: 'Thin' }, { key: 2.75, label: 'Standard' }, { key: 4, label: 'Bold' }];
const CURVE_OPTIONS = [{ key: 'sharp', label: 'Sharp' }, { key: 'smooth', label: 'Smooth' }];
const DEFAULT_PROFILE_PREFS = Object.freeze({
  temperature: true, pressure: true, oxygen: true, depthFill: true, grid: true, curve: 'sharp', lineWidth: 2.75, photoMode: 'previews',
});

function ProfileChart({ samples, maxDepthMeters, depthUnit, pressureUnit, temperatureUnit, pressureSeries = [], availableWidth = null, fullscreen = false, onExpand, onClose, headerDetails = null, chartColors = DEFAULT_PROFILE_COLORS, prefs = DEFAULT_PROFILE_PREFS, onPrefsChange, photoMarkers = EMPTY_MARKERS, focusPhotoId = null, onOpenPhoto }) {
  const { width, height } = useWindowDimensions();
  // The card's real inner width, measured from the readout row once laid out.
  // Until then, an estimate from the window — the measurement keeps the plot
  // from running into the card's padding.
  const [innerWidth, setInnerWidth] = useState(null);
  const contentWidth = Math.max(240, availableWidth != null ? availableWidth - spacing.md * 2 : width - spacing.md * 4);
  const chartWidth = innerWidth ?? contentWidth;
  // Landscape phones have much less usable vertical space than their pixel
  // dimensions suggest. Keep the plot inside the modal instead of letting the
  // card clip its bottom edge below the safe area.
  const chartHeight = fullscreen ? Math.max(140, Math.min(260, height - 250)) : 204;
  const { lineWidth, photoMode } = prefs;
  const geometry = useMemo(
    () => buildLogProfileGeometry(samples, chartWidth, chartHeight, { maxDepthMeters, markers: photoMarkers, curve: prefs.curve }),
    [chartWidth, chartHeight, samples, maxDepthMeters, photoMarkers, prefs.curve],
  );
  const { maxBar, airPaths } = useMemo(() => {
    const withAir = pressureSeries.filter((series) => (series.samples || []).some((sample) => sample?.pressureBar > 0));
    const maxPressure = Math.max(0, ...withAir.flatMap((series) => (series.samples || []).map((sample) => sample?.pressureBar || 0)));
    return {
      maxBar: maxPressure,
      airPaths: withAir.map((series) => ({
        ...series,
        pressureSamples: (series.samples || []).filter((sample) => Number.isFinite(sample?.t) && Number.isFinite(sample?.pressureBar)),
        path: geometry.pressureOverlay?.(series.samples, maxPressure) || '',
      })).filter((series) => series.path),
    };
  }, [geometry, pressureSeries]);
  const temperatureSamples = useMemo(
    () => (samples || []).filter((sample) => Number.isFinite(sample?.t) && Number.isFinite(sample?.tempC)),
    [samples],
  );
  const [scrubX, setScrubX] = useState(null);
  const [customizing, setCustomizing] = useState(false);
  const touchOriginRef = useRef(null);
  // Opened from a gallery photo: start with the cursor on that photo's pin.
  // Only once — after that the cursor is wherever the diver drags it.
  const focusedRef = useRef(null);
  useEffect(() => {
    if (!focusPhotoId || focusedRef.current === focusPhotoId) return;
    const marker = geometry.markers.find((m) => m.id === focusPhotoId);
    if (!marker) return;
    focusedRef.current = focusPhotoId;
    setScrubX(marker.x);
  }, [focusPhotoId, geometry.markers]);

  const handleScrub = useCallback((event) => {
    const x = Math.max(0, Math.min(chartWidth, event.nativeEvent.locationX));
    setScrubX(x);
  }, [chartWidth]);

  const shouldStartHorizontalScrub = useCallback((event) => {
    const origin = touchOriginRef.current;
    if (!origin) return false;
    const dx = Math.abs(event.nativeEvent.pageX - origin.x);
    const dy = Math.abs(event.nativeEvent.pageY - origin.y);
    return dx > 4 && dx > dy;
  }, []);

  if (!geometry.linePath) return null;

  const showTemperature = geometry.hasTemp && prefs.temperature;
  const showOxygen = geometry.hasOxygen && prefs.oxygen;
  const showPressure = airPaths.length > 0 && prefs.pressure;
  const showPins = photoMode !== 'off';
  const photoPreviews = photoMode === 'previews';
  const change = (patch) => onPrefsChange?.(patch);

  const scrubPoint = scrubX == null ? null : profilePointAtX(geometry.points, scrubX);
  const idle = !scrubPoint;
  const profileOrigin = geometry.points[0]?.t || 0;
  const selectedSeconds = scrubPoint?.t ?? null;
  // Pins are hidden entirely in 'off' mode; the markers are still placed so a
  // dive opened from a photo can start the cursor at that photo's moment.
  const activeMarker = scrubPoint && showPins ? nearestPhotoMarker(geometry.markers, scrubPoint.x, fullscreen ? 16 : 12) : null;

  // Readout values: nearest recorded sample under the cursor, or the dive's
  // summary when nothing is selected.
  const readout = [];
  readout.push({
    key: 'time',
    label: idle ? 'Duration' : 'Time',
    value: idle ? formatProfileTime(geometry.durationSeconds) : formatProfileTime(scrubPoint.t - profileOrigin),
    color: colors.white,
  });
  readout.push({
    key: 'depth',
    label: idle ? 'Deepest' : 'Depth',
    value: formatDepth(idle ? geometry.maxDepthMeters : scrubPoint.depth, depthUnit),
    color: chartColors.depth,
  });
  if (showTemperature) {
    const temperature = idle
      ? temperatureSamples.reduce((min, sample) => Math.min(min, sample.tempC), Infinity)
      : nearestSampleAt(temperatureSamples, selectedSeconds)?.tempC;
    readout.push({
      key: 'temp',
      label: idle ? 'Min temp' : 'Temp',
      value: Number.isFinite(temperature) ? formatTemperature(temperature, temperatureUnit) : '—',
      color: chartColors.temperature,
    });
  }
  if (showOxygen) {
    // Read from the geometry's own points so it stays on the scale the trace
    // is drawn against.
    const ppo2 = idle
      ? geometry.ppo2Points.reduce((max, p) => Math.max(max, p.v), 0) || null
      : nearestSampleAt(geometry.ppo2Points.map((p) => ({ t: p.t, ppo2: p.v })), selectedSeconds)?.ppo2 ?? null;
    readout.push({
      key: 'ppo2',
      label: idle ? 'Max ppO₂' : 'ppO₂',
      value: ppo2 != null ? `${ppo2.toFixed(2)} bar` : '—',
      color: chartColors.oxygen,
    });
  }
  if (showPressure) {
    for (const series of airPaths) {
      const pressure = idle
        ? series.pressureSamples[series.pressureSamples.length - 1]?.pressureBar
        : nearestSampleAt(series.pressureSamples, selectedSeconds)?.pressureBar;
      const name = airPaths.length > 1 ? series.label : 'Tank';
      readout.push({
        key: `tank-${series.label}`,
        label: idle ? `${name} end` : name,
        value: Number.isFinite(pressure) ? formatPressure(pressure, pressureUnit) : '—',
        color: series.color,
      });
    }
  }

  // Up to four values share one row (all of them in landscape); more wrap
  // three to a row. Widths are computed rather than left to flex so every
  // cell in a row is the same size whatever its value.
  const perRow = fullscreen ? readout.length : (readout.length <= 4 ? readout.length : 3);
  const readoutCellWidth = Math.floor((chartWidth - READOUT_GAP * (perRow - 1)) / perRow);

  const displayChips = (
    <>
      <DisplayChip label="Fill" color={chartColors.depth} on={prefs.depthFill} onPress={() => change({ depthFill: !prefs.depthFill })} />
      {geometry.hasTemp ? <DisplayChip label="Temp" color={chartColors.temperature} on={prefs.temperature} onPress={() => change({ temperature: !prefs.temperature })} /> : null}
      {airPaths.length ? <DisplayChip label={airPaths.length > 1 ? 'Tank pressures' : 'Tank pressure'} color={airPaths[0].color} on={prefs.pressure} onPress={() => change({ pressure: !prefs.pressure })} /> : null}
      {geometry.hasOxygen ? <DisplayChip label="ppO₂" color={chartColors.oxygen} on={prefs.oxygen} onPress={() => change({ oxygen: !prefs.oxygen })} /> : null}
      <DisplayChip label="Grid" color={chartColors.grid} on={prefs.grid} onPress={() => change({ grid: !prefs.grid })} />
    </>
  );
  const styleRows = (
    <>
      <DisplaySegments label="Line" value={lineWidth} options={LINE_WEIGHT_OPTIONS} onChange={(value) => change({ lineWidth: value })} />
      <DisplaySegments label="Curve" value={prefs.curve} options={CURVE_OPTIONS} onChange={(value) => change({ curve: value })} />
    </>
  );
  const photoRow = geometry.markers.length
    ? <DisplaySegments label="Photos" value={photoMode} options={PHOTO_MODE_OPTIONS} onChange={(value) => change({ photoMode: value })} />
    : null;

  return (
    <Card style={[styles.profileCard, fullscreen && styles.profileCardFullscreen]}>
      <View style={[styles.profileHeader, fullscreen && styles.profileHeaderFullscreen]}>
        <View>
          <Text style={styles.profileEyebrow}>DIVE PROFILE</Text>
          <Text style={styles.profileTitle}>Depth over time</Text>
        </View>
        {headerDetails ? <View style={styles.profileHeaderDetails}>{headerDetails}</View> : null}
        <View style={styles.profileHeaderActions}>
          {onExpand ? (
            <Pressable accessibilityLabel="Expand dive profile" accessibilityRole="button" hitSlop={8} onPress={onExpand} style={({ pressed }) => [styles.expandButton, pressed && styles.pressed]}>
              <Text style={styles.expandIcon}>⛶</Text>
            </Pressable>
          ) : null}
          {onClose ? (
            <Pressable accessibilityLabel="Close full-screen profile" accessibilityRole="button" hitSlop={8} onPress={onClose} style={({ pressed }) => [styles.fullscreenClose, pressed && styles.pressed]}>
              <Text style={styles.fullscreenCloseText}>✕</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
      <View
        accessibilityLiveRegion="polite"
        onLayout={(event) => {
          const measured = Math.round(event.nativeEvent.layout.width);
          if (measured > 0 && measured !== innerWidth) setInnerWidth(measured);
        }}
        style={styles.readout}
      >
        {readout.map((cell) => (
          <ReadoutCell key={cell.key} label={cell.label} value={cell.value} color={cell.color} idle={idle} fullscreen={fullscreen} width={readoutCellWidth} />
        ))}
      </View>
      <View style={[styles.chartPlotWrap, fullscreen && styles.chartPlotFullscreen]}>
      <View
        accessibilityLabel="Interactive dive profile. Touch and drag to inspect readings."
        accessibilityRole="adjustable"
        onMoveShouldSetResponder={(event) => fullscreen || shouldStartHorizontalScrub(event)}
        onMoveShouldSetResponderCapture={() => fullscreen}
        onResponderGrant={handleScrub}
        onResponderMove={handleScrub}
        onResponderRelease={() => { touchOriginRef.current = null; }}
        onResponderTerminationRequest={() => false}
        onStartShouldSetResponder={() => fullscreen}
        onStartShouldSetResponderCapture={() => fullscreen}
        onTouchStart={(event) => {
          touchOriginRef.current = { x: event.nativeEvent.pageX, y: event.nativeEvent.pageY };
          if (fullscreen) handleScrub(event);
        }}
        style={styles.chartPlot}
      >
        <Svg pointerEvents="none" width={chartWidth} height={chartHeight + 18}>
          <Line x1="0" y1="0" x2={chartWidth} y2="0" stroke={chartColors.grid} strokeWidth="1" />
          {geometry.depthTicks.map((tick) => (
            <Fragment key={`depth-${tick.meters}`}>
              {prefs.grid ? <Line x1="0" y1={tick.y} x2={chartWidth} y2={tick.y} stroke={chartColors.grid} opacity="0.28" strokeWidth="1" /> : null}
              <SvgText x="5" y={Math.max(10, tick.y - 5)} fill={chartColors.grid} fontSize="8" fontWeight="800">
                {formatDepth(tick.meters, depthUnit)}
              </SvgText>
            </Fragment>
          ))}
          {prefs.grid ? geometry.timeTicks.map((tick) => (
            <Line key={`t-${tick.seconds}`} x1={tick.x} y1="0" x2={tick.x} y2={chartHeight} stroke={chartColors.grid} opacity="0.2" strokeWidth="1" />
          )) : null}
          {prefs.depthFill ? <Path d={geometry.areaPath} fill={chartColors.depth} opacity="0.12" /> : null}
          <Path d={geometry.linePath} fill="none" stroke={chartColors.depth} strokeWidth={lineWidth} strokeLinejoin="round" />
          {showTemperature ? <Path d={geometry.tempPath} fill="none" opacity="0.9" stroke={chartColors.temperature} strokeWidth={lineWidth} strokeLinejoin="round" /> : null}
          {showOxygen && geometry.setpointPath ? (
            <Path d={geometry.setpointPath} fill="none" opacity="0.75" stroke={chartColors.setpoint} strokeDasharray="5,4" strokeWidth={Math.max(1, lineWidth - 1)} />
          ) : null}
          {showOxygen && geometry.ppo2Path ? (
            <Path d={geometry.ppo2Path} fill="none" opacity="0.95" stroke={chartColors.oxygen} strokeLinejoin="round" strokeWidth={lineWidth} />
          ) : null}
          {showPressure && airPaths.map((series) => (
            <Path key={series.label} d={series.path} fill="none" opacity="0.9" stroke={series.color} strokeWidth={lineWidth} strokeLinejoin="round" />
          ))}
          {showPressure ? (
            <>
              <SvgText x={chartWidth - 5} y="11" fill={chartColors.pressure} fontSize="8" fontWeight="800" textAnchor="end">{formatPressure(maxBar, pressureUnit)}</SvgText>
              <SvgText x={chartWidth - 5} y={chartHeight - 5} fill={chartColors.pressure} fontSize="8" fontWeight="800" textAnchor="end">0</SvgText>
            </>
          ) : null}
          {scrubPoint ? (
            <>
              <Line x1={scrubPoint.x} y1="0" x2={scrubPoint.x} y2={chartHeight} stroke={colors.white} strokeWidth="1" strokeDasharray="4 3" />
              <Line x1="0" y1={scrubPoint.y} x2={chartWidth} y2={scrubPoint.y} stroke={colors.white} strokeWidth="1" strokeDasharray="4 3" />
              <Circle cx={scrubPoint.x} cy={scrubPoint.y} r="4" fill={colors.background} stroke={colors.white} strokeWidth="2" />
            </>
          ) : null}
          {showPins && geometry.markers.map((marker) => {
            const active = marker === activeMarker;
            const headY = pinHeadY(marker.y, chartHeight);
            return (
              <Fragment key={`photo-${marker.id}`}>
                <Line x1={marker.x} y1={marker.y} x2={marker.x} y2={headY} stroke={colors.white} strokeWidth={active ? 1.5 : 1} opacity={active ? 1 : 0.7} />
                <Circle cx={marker.x} cy={headY} r={active ? 6 : 4} fill={active ? colors.white : chartColors.depth} stroke={colors.background} strokeWidth="1.5" />
              </Fragment>
            );
          })}
          {geometry.timeTicks.map((tick) => (
            <SvgText key={`tl-${tick.seconds}`} x={tick.x} y={chartHeight + 13} fill={colors.faint} fontSize="8" fontWeight="700" textAnchor="middle">
              {`${Math.round(tick.seconds / 60)}m`}
            </SvgText>
          ))}
        </Svg>
      </View>
      {activeMarker && photoPreviews ? (
        <PhotoPinPreview
          marker={activeMarker}
          chartWidth={chartWidth}
          chartHeight={chartHeight}
          size={fullscreen ? 84 : 72}
          onPress={onOpenPhoto ? () => onOpenPhoto(activeMarker.index) : undefined}
        />
      ) : null}
      </View>
      <Text style={styles.scrubHint}>{scrubHint(scrubPoint, activeMarker, photoPreviews, showPins ? geometry.markers.length : 0)}</Text>
      {onPrefsChange ? (
        fullscreen ? (
          // Landscape has no height to spare: every control on one scrolling row.
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.displayStripFullscreen}>
            {displayChips}
            {photoRow}
            {styleRows}
          </ScrollView>
        ) : (
          <View style={styles.displayPanel}>
            <View style={styles.displayPanelHeader}>
              <Text style={styles.displayPanelTitle}>SHOW</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: customizing }}
                hitSlop={8}
                onPress={() => setCustomizing((open) => !open)}
              >
                <Text style={styles.displayCustomize}>{customizing ? 'Done' : 'Customize'}</Text>
              </Pressable>
            </View>
            <View style={styles.displayChips}>{displayChips}</View>
            {photoRow}
            {customizing ? <View style={styles.displayStyleRows}>{styleRows}</View> : null}
          </View>
        )
      ) : null}
    </Card>
  );
}

// Full-screen profile rotation. The screen is turned to landscape *before*
// the modal is presented: presenting first and locking after leaves iOS 27
// with a portrait modal over a landscape scene (or, if the modal only allows
// landscape, no orientation in common and an abort).
function waitForLandscape(timeoutMs = 900) {
  return new Promise((resolve) => {
    const { width, height } = Dimensions.get('window');
    if (width > height) { resolve(); return; }
    let subscription = null;
    const done = () => { clearTimeout(timer); subscription?.remove(); resolve(); };
    const timer = setTimeout(done, timeoutMs);
    subscription = Dimensions.addEventListener('change', ({ window }) => {
      if (window.width > window.height) done();
    });
  });
}

async function openLandscapeProfile() {
  let previous = ScreenOrientation.OrientationLock.PORTRAIT_UP;
  try {
    previous = await ScreenOrientation.getOrientationLockAsync();
    await ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE);
    await waitForLandscape();
  } catch (error) {
    if (typeof __DEV__ !== 'undefined' && __DEV__) console.log('[dive-log] landscape profile unavailable:', error?.message);
  }
  return previous;
}

function closeLandscapeProfile(previous) {
  const restorable = previous != null
    && previous !== ScreenOrientation.OrientationLock.UNKNOWN
    && previous !== ScreenOrientation.OrientationLock.OTHER;
  ScreenOrientation.lockAsync(restorable ? previous : ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
}

function FullscreenProfile({ dive, samples, maxDepthMeters, durationSeconds, temperatures, mixLabel, computerLabel, units, pressureSeries, onClose, chartColors, photoMarkers, prefs, onPrefsChange }) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  // The landscape lock is taken by openLandscapeProfile before this mounts
  // and released by closeLandscapeProfile — see there for why.

  // During an orientation transition the safe-area provider can briefly
  // report zero for the Dynamic Island edge. Reserve a 56pt landscape gutter
  // on both sides so controls and chart labels never sit beneath the cutout.
  const leftPadding = Math.max(insets.left, spacing.sm, 56);
  const rightPadding = Math.max(insets.right, spacing.sm, 56);
  const modalWidth = Math.max(280, width - leftPadding - rightPadding - spacing.lg * 2);
  const location = [dive?.site?.name, dive?.site?.location, dive?.site?.country].filter(Boolean).join(' · ');
  const siteDisplay = dive?.number != null ? `#${dive.number} · ${location || 'Unnamed dive'}` : (location || 'Unnamed dive');
  const headerDetails = (
    <View style={styles.fullscreenMeta}>
      <View style={styles.fullscreenMetaRow}>
        <View style={[styles.fullscreenMetaItem, styles.fullscreenMetaCol1]}>
          <Text style={styles.fullscreenMetaLabel}>DATE</Text>
          <Text numberOfLines={1} style={styles.fullscreenMetaValue}>{formatDate(dive?.startTime) || '—'}</Text>
        </View>
        <View style={[styles.fullscreenMetaItem, styles.fullscreenMetaCol2]}>
          <Text style={styles.fullscreenMetaLabel}>START</Text>
          <Text numberOfLines={1} style={styles.fullscreenMetaValue}>{formatTimeOfDay(dive?.startTime) || '—'}</Text>
        </View>
        <View style={[styles.fullscreenMetaItem, styles.fullscreenMetaCol3]}>
          <Text style={styles.fullscreenMetaLabel}>SITE</Text>
          <Text numberOfLines={1} style={styles.fullscreenMetaValue}>{siteDisplay}</Text>
        </View>
        <View style={[styles.fullscreenMetaItem, styles.fullscreenMetaCol4]}>
          <Text style={styles.fullscreenMetaLabel}>DURATION</Text>
          <Text numberOfLines={1} style={styles.fullscreenMetaValue}>{formatDuration(durationSeconds)}</Text>
        </View>
      </View>
      <View style={styles.fullscreenMetaRow}>
        <View style={[styles.fullscreenMetaItem, styles.fullscreenMetaCol1]}>
          <Text style={styles.fullscreenMetaLabel}>MAX DEPTH</Text>
          <Text numberOfLines={1} style={styles.fullscreenMetaValue}>{formatDepth(maxDepthMeters, units.depthUnit)}</Text>
        </View>
        <View style={[styles.fullscreenMetaItem, styles.fullscreenMetaCol2]}>
          <Text style={styles.fullscreenMetaLabel}>WATER TEMP</Text>
          <Text numberOfLines={1} style={styles.fullscreenMetaValue}>{temperatures?.min != null && temperatures?.max != null ? `${formatTemperature(temperatures.min, units.temperatureUnit)}–${formatTemperature(temperatures.max, units.temperatureUnit)}` : '—'}</Text>
        </View>
        <View style={[styles.fullscreenMetaItem, styles.fullscreenMetaCol3]}>
          <Text style={styles.fullscreenMetaLabel}>GAS</Text>
          <Text numberOfLines={1} style={styles.fullscreenMetaValue}>{mixLabel || 'Air'}</Text>
        </View>
        <View style={[styles.fullscreenMetaItem, styles.fullscreenMetaCol4]}>
          <Text style={styles.fullscreenMetaLabel}>COMPUTER</Text>
          <Text numberOfLines={1} style={styles.fullscreenMetaValue}>{computerLabel || 'Manual log'}</Text>
        </View>
      </View>
    </View>
  );
  return (
    <Modal
      animationType="fade"
      onRequestClose={onClose}
      presentationStyle="fullScreen"
      statusBarTranslucent
      // Portrait stays listed as a safety net: if the landscape lock could
      // not be taken, a landscape-only modal over a portrait-locked app has no
      // orientation in common and iOS 27 aborts the presentation.
      supportedOrientations={['portrait', 'landscape-left', 'landscape-right']}
      visible
    >
      <View style={[styles.fullscreenProfile, {
        paddingBottom: Math.max(insets.bottom, spacing.xs),
        paddingLeft: leftPadding,
        paddingRight: rightPadding,
        // In landscape, iOS reports the notch/status inset on the top edge
        // even though it is already accounted for by the horizontal inset.
        // Using it here creates the large unused band above the profile.
        paddingTop: spacing.xs,
      }]}
      >
        <ProfileChart
          availableWidth={modalWidth}
          depthUnit={units.depthUnit}
          fullscreen
          maxDepthMeters={maxDepthMeters}
          onClose={onClose}
          headerDetails={headerDetails}
          photoMarkers={photoMarkers}
          prefs={prefs}
          onPrefsChange={onPrefsChange}
          pressureSeries={pressureSeries}
          pressureUnit={units.pressureUnit}
          samples={samples}
          temperatureUnit={units.temperatureUnit}
          chartColors={chartColors}
        />
      </View>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// List view
// ---------------------------------------------------------------------------

function StatSummaryCard({ stats, units, onPress }) {
  const deepest = stats.deepestMeters ? formatDepth(stats.deepestMeters, units.depthUnit) : null;
  const firstYear = stats.firstDiveDate ? new Date(stats.firstDiveDate).getFullYear() : null;
  const lastYear = stats.lastDiveDate ? new Date(stats.lastDiveDate).getFullYear() : null;
  const range = firstYear ? (firstYear === lastYear ? String(firstYear) : `${firstYear}–${lastYear}`) : null;
  const sub = [deepest ? `Deepest ${deepest}` : null, range].filter(Boolean).join('  ·  ');
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="See logbook stats"
      onPress={onPress}
      style={({ pressed }) => [styles.spotlight, pressed && styles.pressed]}
    >
      <LinearGradient
        colors={['rgba(16,55,81,0.98)', 'rgba(7,24,40,0.98)']}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
      <View style={styles.spotlightIcon}><FeatureIcon name="logbook" /></View>
      <View style={styles.spotlightCopy}>
        <Text style={styles.spotlightEyebrow}>YOUR LOGBOOK</Text>
        <Text style={styles.spotlightTitle}>
          {`${stats.totalDives} ${stats.totalDives === 1 ? 'dive' : 'dives'}`}
          {stats.totalBottomTimeSeconds ? `  ·  ${formatDuration(stats.totalBottomTimeSeconds)}` : ''}
        </Text>
        <Text style={styles.spotlightBody} numberOfLines={1}>{sub || 'View stats'}</Text>
      </View>
      <Text style={styles.spotlightArrow}>›</Text>
    </Pressable>
  );
}

function LogbookViewTabs({ active, onChange }) {
  const reducedMotion = useReducedMotion();
  const [width, setWidth] = useState(0);
  const activeIndex = active === 'trips' ? 1 : active === 'gallery' ? 2 : active === 'stats' ? 3 : 0;
  const position = useRef(new Animated.Value(activeIndex)).current;
  const tabs = [
    { key: 'dives', label: 'Dives' },
    { key: 'trips', label: 'Trips' },
    { key: 'gallery', label: 'Gallery' },
    { key: 'stats', label: 'Stats' },
  ];

  useEffect(() => {
    if (reducedMotion) {
      position.setValue(activeIndex);
      return;
    }
    Animated.spring(position, {
      damping: 27,
      mass: 0.72,
      stiffness: 330,
      toValue: activeIndex,
      useNativeDriver: true,
    }).start();
  }, [activeIndex, position, reducedMotion]);

  const tabWidth = width > 8 ? (width - 8) / tabs.length : 0;
  return (
    <View
      accessibilityRole="tablist"
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={styles.logbookTabs}
    >
      {tabWidth ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.logbookTabIndicator,
            {
              width: tabWidth,
              transform: [{
                translateX: Animated.multiply(position, tabWidth),
              }],
            },
          ]}
        />
      ) : null}
      {tabs.map((tab) => {
        const selected = tab.key === active;
        return (
          <Pressable
            key={tab.key}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            onPress={() => onChange(tab.key)}
            style={({ pressed }) => [styles.logbookTab, pressed && styles.pressed]}
          >
            <Text style={[styles.logbookTabText, selected && styles.logbookTabTextOn]}>{tab.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function PhotoOrganizerRow({ onPress, last = false }) {
  return (
    <NavigationRow
      accent={colors.good}
      accessibilityLabel="Choose and match photos"
      icon={<FeatureIcon name="lens" />}
      title="Auto-sort dive photos"
      body="Match camera-roll photos to dives by capture time"
      onPress={onPress}
      last={last}
    />
  );
}

function LogbookQuickActions({ onMatchPhotos }) {
  return (
    <GroupedSection title="Organize">
      <PhotoOrganizerRow onPress={onMatchPhotos} last />
    </GroupedSection>
  );
}

// Adding dives: downloading from a dive computer is the main path, manual entry the fallback.
// Without Bluetooth download support (e.g. a build without libdivecomputer), manual entry leads.
function AddDivesActions({ available, computer, onDownload, onManual, style }) {
  if (!available) return <PrimaryButton label="Log a dive" onPress={onManual} style={style} />;
  const detail = computer ? `Last used: ${computer.label}` : 'Pair over Bluetooth to pull in your dives';
  return (
    <View style={style}>
      <Pressable accessibilityRole="button" accessibilityLabel={`Download from dive computer. ${detail}`} onPress={onDownload} style={({ pressed }) => [styles.downloadHero, pressed && styles.downloadHeroPressed]}>
        <LinearGradient colors={[colors.accent, colors.accentDark]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />
        <View style={styles.downloadHeroIcon}><FeatureIcon name="dive-computer" /></View>
        <View style={styles.downloadHeroCopy}>
          <Text style={styles.downloadHeroTitle}>Download from dive computer</Text>
          <Text style={styles.downloadHeroBody} numberOfLines={1}>{detail}</Text>
        </View>
        <Text style={styles.downloadHeroChevron}>›</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="Log a dive manually" onPress={onManual} style={({ pressed }) => [styles.manualLink, pressed && styles.downloadHeroPressed]}>
        <Text style={styles.manualLinkPlus}>+</Text>
        <Text style={styles.manualLinkText}>Log a dive manually</Text>
      </Pressable>
    </View>
  );
}

function diveMonthLabel(iso) {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return '';
  return new Date(time).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}

function TrendArrow({ slope, goodDirection = 'down' }) {
  if (slope == null || Math.abs(slope) < 0.001) return <Text style={styles.trendFlat}>→ steady</Text>;
  const improving = goodDirection === 'down' ? slope < 0 : slope > 0;
  return (
    <Text style={improving ? styles.trendGood : styles.trendBad}>
      {slope < 0 ? '▼' : '▲'} {improving ? 'improving' : 'watch'}
    </Text>
  );
}

function formatTotalDescent(meters, unit) {
  const value = unit === 'ft' ? meters * 3.28084 : meters;
  return `${Math.round(value).toLocaleString()} ${unit}`;
}

function StatsView({ trends, stats, units, title = 'Your diving, measured.', showHousekeeping = true, onRecheck, rechecking, deletedCount, onPurge, onEraseAll, onDiagnostic, onHealthCheck, onRestoreBackup }) {
  const sacUnit = units.pressureUnit;
  return (
    <>
      <SectionLabel>NERD STATS</SectionLabel>
      <Text style={styles.title}>{title}</Text>

      <Card style={styles.summaryCard}>
        <Text style={styles.detailCardTitle}>Totals</Text>
        <View style={styles.statGrid}>
          <Stat label="Dives" value={String(trends.diveCount)} style={styles.statCell} />
          <Stat label="Bottom time" value={formatDuration(trends.totalBottomTimeSeconds)} style={styles.statCell} />
          <Stat label="Deepest" value={stats.deepestMeters ? formatDepth(stats.deepestMeters, units.depthUnit) : '—'} style={styles.statCell} />
          <Stat
            label="Total descent"
            value={stats.descentProfileDives ? formatTotalDescent(stats.totalDescentMeters, units.depthUnit) : '—'}
            style={styles.statCell}
          />
          <Stat label="Fast-ascent dives" value={String(trends.fastAscentDives)} style={styles.statCell} />
        </View>
        <Text style={styles.statNote}>
          Total descent adds every deeper movement in your recorded profiles. Ascents do not reduce it.
          {stats.descentProfileDives ? ` Based on ${stats.descentProfileDives.toLocaleString()} ${stats.descentProfileDives === 1 ? 'dive' : 'dives'} with profile data.` : ' Profile data is required.'}
        </Text>
      </Card>

      <Card style={styles.detailCard}>
        <Text style={styles.detailCardTitle}>Gas consumption</Text>
        <DetailRow label="Transmitter dives" value={`${trends.transmitterDiveCount || 0} of ${trends.diveCount}`} />
        <DetailRow
          label="Average SAC"
          value={trends.sac.mean != null
            ? `${formatPressure(trends.sac.mean, sacUnit)}/min`
            : trends.transmitterDiveCount
              ? 'Pressure recorded · consumption unavailable'
              : 'No transmitter data yet'}
        />
        <DetailRow label="Average RMV" value={trends.rmv.mean != null ? `${trends.rmv.mean.toFixed(1)} L/min` : ''} />
        {trends.sac.mean != null ? (
          <View style={styles.trendRow}><Text style={styles.trendLabel}>Over time</Text><TrendArrow slope={trends.sac.trendPerDive} goodDirection="down" /></View>
        ) : null}
      </Card>

      <Card style={styles.detailCard}>
        <Text style={styles.detailCardTitle}>Safety score</Text>
        <DetailRow label="All dives" value={trends.safety.mean != null ? `${Math.round(trends.safety.mean)} / 100` : 'No profile data yet'} />
        <DetailRow label="Last 10" value={trends.safety.recentMean != null ? `${trends.safety.recentMean} / 100` : ''} />
        {trends.safety.mean != null ? (
          <View style={styles.trendRow}><Text style={styles.trendLabel}>Trend</Text><TrendArrow slope={trends.safety.trendPerDive} goodDirection="up" /></View>
        ) : null}
      </Card>

      <Card style={styles.detailCard}>
        <Text style={styles.detailCardTitle}>Average depth</Text>
        <DetailRow label="Across all dives" value={trends.avgDepth.mean != null ? formatDepth(trends.avgDepth.mean, units.depthUnit) : ''} />
      </Card>

      {trends.gasMix.length ? (
        <Card style={styles.detailCard}>
          <Text style={styles.detailCardTitle}>Gas mixes</Text>
          {trends.gasMix.map((g) => (
            <DetailRow key={g.label} label={g.label} value={`${g.count} ${g.count === 1 ? 'dive' : 'dives'}`} />
          ))}
        </Card>
      ) : null}

      {showHousekeeping ? <Card style={styles.detailCard}>
        <Text style={styles.detailCardTitle}>Housekeeping</Text>
        <Text style={styles.reviewBody}>
          Re-check every dive for the same dive logged twice — e.g. one computer
          split a dive another saw as one.
        </Text>
        <SecondaryButton
          label={rechecking ? 'Checking…' : 'Check for duplicate dives'}
          onPress={onRecheck}
          disabled={rechecking}
          style={styles.primaryCta}
        />
        <SecondaryButton
          label={deletedCount ? `Purge ${deletedCount} deleted ${deletedCount === 1 ? 'dive' : 'dives'}` : 'Purge deleted dives'}
          onPress={onPurge}
          disabled={!deletedCount}
          style={styles.primaryCta}
        />
        <Text style={styles.engineNote}>
          A merge leaves the absorbed duplicate here as an empty, hidden record;
          seeing one item after merging is expected. Purge removes those hidden
          records and clears per-computer sync markers.
        </Text>
        <Pressable onPress={onDiagnostic} hitSlop={8} style={styles.reviewSkip}>
          <Text style={styles.reviewSkipText}>Share logbook diagnostic (dev)</Text>
        </Pressable>
        <Pressable onPress={onHealthCheck} hitSlop={8} style={styles.reviewSkip}>
          <Text style={styles.reviewSkipText}>Run health check</Text>
        </Pressable>
        <Pressable onPress={onRestoreBackup} hitSlop={8} style={styles.reviewSkip}>
          <Text style={styles.reviewSkipText}>Restore a backup</Text>
        </Pressable>
        <Pressable onPress={onEraseAll} hitSlop={8} style={styles.reviewSkip}>
          <Text style={[styles.reviewSkipText, { color: colors.danger }]}>Erase the entire logbook (dev)</Text>
        </Pressable>
      </Card> : null}
    </>
  );
}

function TripListView({ trips, units, onOpen }) {
  if (!trips.length) {
    return (
      <Card style={styles.emptyCard}>
        <Text style={styles.emptyTitle}>No trips yet</Text>
        <Text style={styles.emptyBody}>Trips appear automatically as soon as your logbook has dated dives.</Text>
      </Card>
    );
  }
  return (
    <>
      <SectionLabel>AUTOMATIC TRIPS</SectionLabel>
      <Text style={styles.title}>Your dive trips.</Text>
      <Text style={styles.subtitle}>A new trip begins after more than 72 hours without a dive.</Text>
      <View style={styles.tripList}>
        {trips.map((trip) => {
          const stats = computeDiveLogStats(trip.rows);
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`${trip.name}, ${formatTripDateRange(trip.startTime, trip.endTime)}`}
              key={trip.id}
              onPress={() => onOpen(trip.id)}
              style={({ pressed }) => [styles.tripCard, pressed && styles.pressed]}
            >
              <View style={styles.tripCardCopy}>
                <Text style={styles.tripDate}>{formatTripDateRange(trip.startTime, trip.endTime)}</Text>
                <Text numberOfLines={1} style={styles.tripName}>{trip.name}</Text>
                <Text style={styles.tripMeta}>
                  {`${trip.rows.length} ${trip.rows.length === 1 ? 'dive' : 'dives'} · ${trip.diveDays} ${trip.diveDays === 1 ? 'day' : 'days'}`}
                  {stats.totalBottomTimeSeconds ? ` · ${formatDuration(stats.totalBottomTimeSeconds)}` : ''}
                  {stats.deepestMeters ? ` · ${formatDepth(stats.deepestMeters, units.depthUnit)}` : ''}
                </Text>
              </View>
              <Text style={styles.tripChevron}>›</Text>
            </Pressable>
          );
        })}
      </View>
    </>
  );
}

function comparisonLabel(comparison, formatter) {
  if (!comparison) return '';
  const direction = comparison.percent > 0 ? 'higher' : comparison.percent < 0 ? 'lower' : 'the same as';
  const amount = Math.abs(comparison.percent);
  return `${formatter(comparison.actual)} · ${amount < 1 ? 'about the same as' : `${Math.round(amount)}% ${direction}`} your baseline`;
}

function TripDebriefCard({ debrief, units }) {
  const { actual, baseline, comparisons, plan } = debrief;
  return (
    <>
      <SectionLabel>TRIP DEBRIEF</SectionLabel>
      <Card style={styles.tripDebriefCard}>
        <View style={styles.tripDebriefHead}>
          <View style={styles.tripDebriefMark}><Text style={styles.tripDebriefMarkText}>DMZ</Text></View>
          <View style={styles.tripCardCopy}>
            <Text style={styles.detailCardTitle}>What this trip added</Text>
            <Text style={styles.tripDebriefEvidence}>{debrief.evidence}</Text>
          </View>
        </View>
        {plan ? <DetailRow label="Matched plan" value={plan.title} /> : null}
        {plan ? <DetailRow label="Plan vs. actual" value={plan.dives ? `${actual.dives} logged · ${plan.dives} planned` : `${actual.dives} logged · no planned count`} /> : null}
        {plan?.targetDepthMeters != null && actual.maxDepth != null ? <DetailRow label="Depth plan" value={`${formatDepth(actual.maxDepth, units.depthUnit)} actual max · ${formatDepth(plan.targetDepthMeters, units.depthUnit)} target`} /> : null}
        {plan?.bottomTimeMinutes != null && actual.dives ? <DetailRow label="Time plan" value={`${formatDuration(actual.durationSeconds / actual.dives)} average · ${Math.round(plan.bottomTimeMinutes)} min target`} /> : null}
        {comparisons.sac ? <DetailRow label="SAC vs. baseline" value={comparisonLabel(comparisons.sac, (value) => `${formatPressure(value, units.pressureUnit)}/min`)} /> : null}
        {comparisons.depth ? <DetailRow label="Depth vs. baseline" value={comparisonLabel(comparisons.depth, (value) => formatDepth(value, units.depthUnit))} /> : null}
        {comparisons.temperature ? <DetailRow label="Temperature vs. baseline" value={comparisonLabel(comparisons.temperature, (value) => formatTemperature(value, units.temperatureUnit))} /> : null}
        <DetailRow label="Transmitter coverage" value={`${actual.transmitterDives} of ${actual.dives} dives`} />
        <DetailRow label="Fast-ascent dives" value={String(actual.fastAscentDives)} />
        {baseline.diveCount ? <DetailRow label="Personal baseline" value={`${baseline.confidence.label} · ${baseline.diveCount} earlier ${baseline.scope === 'site' ? 'site' : 'personal'} ${baseline.diveCount === 1 ? 'dive' : 'dives'}`} /> : baseline.manualFields.length ? <DetailRow label="Personal baseline" value="Starting values · personal setup answers" /> : null}
        <Text style={styles.tripDebriefNote}>Comparisons describe recorded data; they do not diagnose fitness, decompression stress, or whether a dive was safe.</Text>
      </Card>
    </>
  );
}

const TRIP_NAME_PREFIX = '@dmz-scuba/trip-name/v1/';

function tripDestination(row) {
  const linked = row.siteId ? catalogSite(row.siteId) : null;
  const latitude = row.siteLatitude ?? linked?.latitude;
  const longitude = row.siteLongitude ?? linked?.longitude;
  if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
    const profile = destinationProfile({ latitude, longitude });
    if (profile) return profile.name;
  }
  return (row.siteLocation || linked?.region || linked?.country || '').split(',')[0].trim();
}

function TripDetailView({ trip, renameTrip, namesLoaded, units, getDive, onOpenDive, allRows, manualBaseline }) {
  const [fullRows, setFullRows] = useState(null);
  const [nameDraft, setNameDraft] = useState(null);
  const [savingName, setSavingName] = useState(false);
  const [sharingTrip, setSharingTrip] = useState(false);
  const [exportingReport, setExportingReport] = useState(false);
  const reportExporting = useRef(false);
  const [tripPhotos, setTripPhotos] = useState([]);
  const [matchedPlan, setMatchedPlan] = useState(null);
  useEffect(() => {
    let active = true;
    setFullRows(null);
    setMatchedPlan(null);
    setTripPhotos([]);
    setSharingTrip(false);
    if (!trip) return () => { active = false; };
    Promise.all([
      Promise.all(trip.rows.map((row) => getDive(row.id))),
      loadPlannerState().catch(() => ({ plans: [] })),
    ])
      .then(([bundles, planner]) => {
        if (!active) return;
        setFullRows(bundles.map((bundle, index) => (
          bundle?.dive ? indexRowFromDive(bundle.dive, bundle.logs) : trip.rows[index]
        )));
        setTripPhotos(bundles.flatMap(bundle => bundle?.dive?.photos || []).filter(photo => photo?.uri));
        setMatchedPlan(matchPlanToTrip(trip, planner.plans));
      })
      .catch(() => { if (active) setFullRows(trip.rows); });
    return () => { active = false; };
  }, [getDive, trip]);
  if (!trip) return null;
  const saveName = async (value) => {
    setSavingName(true);
    try {
      await renameTrip(trip, value.trim());
      setNameDraft(null);
    } catch {
      Alert.alert('Could not save trip name', 'Please try again.');
    } finally {
      setSavingName(false);
    }
  };
  const statRows = fullRows || trip.rows;
  const stats = computeDiveLogStats(statRows);
  const trends = computeDiveTrends(statRows);
  const debrief = fullRows ? buildTripDebrief(fullRows, allRows, matchedPlan, manualBaseline) : null;
  const exportReport = async () => {
    if (reportExporting.current) return;
    reportExporting.current = true;
    setExportingReport(true);
    try {
      const bundles = await Promise.all(trip.rows.map(row => getDive(row.id)));
      if (bundles.some(bundle => !bundle?.dive)) throw new Error('Some dives could not be loaded. Please try again so the report includes the complete trip.');
      await shareTripReport(trip, bundles, { units });
    } catch (error) {
      Alert.alert('Could not export trip report', error?.message || 'Please try again.');
    } finally {
      reportExporting.current = false;
      setExportingReport(false);
    }
  };
  const chooseTripShare = () => Alert.alert('Share trip', 'Share a photo card or a detailed PDF with trip totals, daily dives, profiles and logbook notes. The report includes saved buddy names and notes.', [
    { text: 'Photo card', onPress: () => setSharingTrip(true) },
    { text: 'Detailed PDF report', onPress: exportReport },
    { text: 'Cancel', style: 'cancel' },
  ]);
  return (
    <>
      <View style={styles.tripDetailHead}>
        <Text style={styles.tripDate}>{formatTripDateRange(trip.startTime, trip.endTime)}</Text>
        <Text style={styles.tripDetailTitle}>{trip.name}</Text>
        {nameDraft === null ? <SecondaryButton label="Rename trip" disabled={!namesLoaded} onPress={() => setNameDraft(trip.name)} /> : <>
          <TextInput accessibilityLabel="Trip name" autoFocus maxLength={72} style={{ color: colors.text, padding: 12, fontSize: 18 }} value={nameDraft} onChangeText={setNameDraft} placeholder={trip.suggestedName} placeholderTextColor={colors.muted} />
          <PrimaryButton label="Save name" disabled={savingName || !nameDraft.trim()} onPress={() => saveName(nameDraft)} />
          <SecondaryButton label={'Use suggestion · ' + trip.suggestedName} disabled={savingName} onPress={() => saveName('')} />
          <SecondaryButton label="Cancel" disabled={savingName} onPress={() => setNameDraft(null)} />
        </>}
        <Text style={styles.tripMeta}>{`${trip.rows.length} ${trip.rows.length === 1 ? 'dive' : 'dives'} across ${trip.diveDays} ${trip.diveDays === 1 ? 'day' : 'days'}`}</Text>
      </View>
      <PrimaryButton label={exportingReport ? 'Preparing trip report…' : 'Share trip'} onPress={chooseTripShare} disabled={!fullRows || exportingReport} />
      {sharingTrip ? <DiveShareCardScreen onClose={() => setSharingTrip(false)} trip={{
        title: trip.name, date: formatTripDateRange(trip.startTime, trip.endTime), days: trip.diveDays,
        photos: [...new Map(tripPhotos.map(photo => [photo.uri, photo])).values()],
        depths: [...statRows].sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime)).map(row => row.maxDepthMeters),
        sites: [...new Set(statRows.map(row => row.siteName).filter(name => name && name !== trip.name))].slice(0, 3).join('  ·  '),
        metrics: [
          ['DIVES', String(trip.rows.length)],
          ...(stats.totalBottomTimeSeconds > 0 ? [['BOTTOM TIME', formatDuration(stats.totalBottomTimeSeconds)]] : []),
          ...(stats.deepestMeters > 0 ? [['MAX DEPTH', formatDepth(stats.deepestMeters, units.depthUnit)]] : []),
          ...(trip.siteCount ? [['SITES', String(trip.siteCount)]] : []),
          ...(stats.longestSeconds ? [['LONGEST DIVE', formatDuration(stats.longestSeconds)]] : []),
        ],
      }} /> : null}
      {fullRows ? (
        <>
          <TripDebriefCard debrief={debrief} units={units} />
          <StatsView
            stats={stats}
            trends={trends}
            units={units}
            title="This trip, measured."
            showHousekeeping={false}
          />
        </>
      ) : (
        <View style={styles.tripStatsLoading}>
          <ActivityIndicator color={colors.cyan} size="small" />
          <Text style={styles.tripStatsLoadingText}>Reading computer logs…</Text>
        </View>
      )}
      <SectionLabel>DIVES ON THIS TRIP</SectionLabel>
      <View style={styles.diveList}>
        {trip.rows.map((row, index) => (
          <DiveListCard
            key={row.id}
            row={row}
            units={units}
            last={index === trip.rows.length - 1}
            onPress={() => onOpenDive(row.id)}
          />
        ))}
      </View>
    </>
  );
}

function DiveListCard({ row, units, onPress, onLongPress, selectable, selected, last = false }) {
  const dateLabel = formatDate(row.startTime) || 'Undated dive';
  const timeLabel = formatTimeOfDay(row.startTime) || '';
  // Keep the site, date and measurements on separate lines so long site names
  // remain readable and same-day dives stay distinguishable.
  const lead = [dateLabel, timeLabel].filter(Boolean).join(' · ');
  const title = row.siteName || lead;
  const meta = [formatDepth(row.maxDepthMeters, units.depthUnit), formatDuration(row.durationSeconds)].join('  ·  ');
  return (
    <Pressable
      accessibilityRole={selectable ? 'checkbox' : 'button'}
      accessibilityState={selectable ? { checked: selected } : undefined}
      accessibilityLabel={[title, row.siteName ? lead : null, meta].filter(Boolean).join('. ')}
      onPress={onPress}
      onLongPress={onLongPress}
      style={({ pressed }) => [styles.diveRow, !last && styles.diveRowBorder, selected && styles.diveRowSelected, pressed && styles.navRowPressed]}
    >
      {selectable ? (
        <View style={[styles.checkCircle, selected && styles.checkCircleOn]}>
          {selected ? <Text style={styles.checkMark}>✓</Text> : null}
        </View>
      ) : null}
      <View style={styles.diveRowCopy}>
        <Text style={styles.diveRowTitle}>{title}</Text>
        {row.siteName ? <Text style={styles.diveRowDate}>{lead}</Text> : null}
        <View style={styles.diveRowMetaLine}>
          <Text style={styles.diveRowMeta}>{meta}</Text>
          {row.rating ? <Text style={styles.diveRowRating}>{'★'.repeat(row.rating)}</Text> : null}
        </View>
      </View>
      {selectable ? null : <Text style={styles.diveRowChevron}>›</Text>}
    </Pressable>
  );
}

const RANK_LABELS = { 1: 'Primary', 2: 'Secondary', 3: 'Tertiary' };

function folderIcon(kind) {
  return kind === 'computer' ? 'dive-computer' : 'logbook';
}

function FolderCard({ folder, onPress, onSetRank, last = false }) {
  const bits = [`${folder.count} ${folder.count === 1 ? 'dive' : 'dives'}`];
  if (folder.lastDiveDate) bits.push(`last ${formatDate(folder.lastDiveDate)}`);
  const rankable = folder.kind === 'computer' && onSetRank;
  const pickRank = rankable
    ? () => {
      Alert.alert(folder.label, 'Priority for the data shown on dives recorded by more than one computer.', [
        { text: 'Primary', onPress: () => onSetRank(folder.key, 1) },
        { text: 'Secondary', onPress: () => onSetRank(folder.key, 2) },
        { text: 'Tertiary', onPress: () => onSetRank(folder.key, 3) },
        { text: 'Not ranked', onPress: () => onSetRank(folder.key, null) },
        { text: 'Cancel', style: 'cancel' },
      ]);
    }
    : undefined;
  return (
    <NavigationRow
      accent={folder.kind === 'all' ? colors.cyan : colors.muted}
      icon={<FeatureIcon name={folderIcon(folder.kind)} />}
      title={folder.label}
      body={[folder.sublabel, bits.join('  ·  ')].filter(Boolean).join('  ·  ')}
      right={rankable && folder.rank ? <Text style={styles.rankBadge}>{RANK_LABELS[folder.rank]}</Text> : null}
      onPress={onPress}
      onLongPress={pickRank}
      last={last}
    />
  );
}

function SelectionBar({ count, total, allSelected, onToggleAll, onDelete, onMerge, onExport, onEdit }) {
  return (
    <Card style={styles.selectionBar}>
      <View style={styles.selectionTopRow}>
        <Text style={styles.selectionCount}>{count ? `${count} selected` : 'Select dives'}</Text>
        <Pressable onPress={onToggleAll} hitSlop={8} style={({ pressed }) => pressed && styles.pressed}>
          <Text style={styles.selectionToggleText}>{allSelected ? 'Deselect all' : `Select all (${total})`}</Text>
        </Pressable>
      </View>
      <View style={styles.selectionActions}>
        {count ? (
          <Pressable accessibilityRole="button" onPress={onEdit} hitSlop={8} style={({ pressed }) => [styles.selectionChip, pressed && styles.pressed]}>
            <Text style={styles.selectionChipText}>Edit</Text>
          </Pressable>
        ) : null}
        {count ? (
          <Pressable accessibilityRole="button" onPress={onExport} hitSlop={8} style={({ pressed }) => [styles.selectionChip, pressed && styles.pressed]}>
            <Text style={styles.selectionChipText}>Export</Text>
          </Pressable>
        ) : null}
        {count >= 2 ? (
          <Pressable accessibilityRole="button" onPress={onMerge} hitSlop={8} style={({ pressed }) => [styles.selectionChip, pressed && styles.pressed]}>
            <Text style={styles.selectionChipText}>Merge</Text>
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          disabled={count === 0}
          onPress={onDelete}
          hitSlop={8}
          style={({ pressed }) => [styles.selectionChip, styles.selectionDeleteChip, count === 0 && styles.selectionDeleteOff, pressed && styles.pressed]}
        >
          <Text style={[styles.selectionDeleteText, count === 0 && styles.selectionDeleteTextOff]}>Delete</Text>
        </Pressable>
      </View>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Cross-computer match review (post-download)
// ---------------------------------------------------------------------------

function offsetLabel(minutes) {
  const sign = minutes > 0 ? '+' : '−';
  const abs = Math.abs(minutes);
  if (abs >= 1440) {
    const d = Math.floor(abs / 1440);
    const h = Math.round((abs % 1440) / 60);
    return `${sign}${d}d ${h}h`;
  }
  return `${sign}${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, '0')}`;
}

function ReconcileCard({ proposal, onResolve }) {
  const conflict = Math.abs(proposal.offsetMinutes) >= 1;
  const range = proposal.firstDate === proposal.lastDate
    ? formatDate(proposal.firstDate)
    : `${formatDate(proposal.firstDate)} – ${formatDate(proposal.lastDate)}`;
  return (
    <Card style={styles.reviewCard}>
      <Text style={styles.reviewTitle}>Two computers, one trip</Text>
      <Text style={styles.reviewBody}>
        <Text style={styles.reviewStrong}>{proposal.sharedDiveCount}</Text>
        {proposal.sharedDiveCount === 1 ? ' dive was ' : ' dives were '}
        recorded by both <Text style={styles.reviewStrong}>{proposal.deviceNameA}</Text> and{' '}
        <Text style={styles.reviewStrong}>{proposal.deviceNameB}</Text>
        {conflict
          ? <Text>, with clocks about {offsetLabel(proposal.offsetMinutes).replace(/^[+−]/, '')} apart.</Text>
          : <Text>. Their clocks agree.</Text>}
      </Text>
      <Text style={styles.reviewMeta}>
        {range || '—'}   ·   {proposal.confidence === 'high' ? `${proposal.anchors} matched dives` : 'low confidence — check carefully'}
      </Text>

      {conflict ? (
        <>
          <Text style={styles.reviewQuestion}>Which computer&apos;s clock is correct?</Text>
          <View style={styles.reviewActions}>
            <SecondaryButton label={proposal.deviceNameA} onPress={() => onResolve(proposal, 'merge', { correctDeviceKey: proposal.deviceKeyA })} style={styles.reviewButton} />
            <SecondaryButton label={proposal.deviceNameB} onPress={() => onResolve(proposal, 'merge', { correctDeviceKey: proposal.deviceKeyB })} style={styles.reviewButton} />
          </View>
        </>
      ) : (
        <View style={styles.reviewActions}>
          <PrimaryButton label={`Merge ${proposal.sharedDiveCount} ${proposal.sharedDiveCount === 1 ? 'dive' : 'dives'}`} onPress={() => onResolve(proposal, 'merge', {})} style={styles.reviewButton} />
        </View>
      )}
      <Pressable onPress={() => onResolve(proposal, 'separate')} hitSlop={8} style={styles.reviewSkip}>
        <Text style={styles.reviewSkipText}>These are different dives — leave them</Text>
      </Pressable>
    </Card>
  );
}

function MatchReviewCard({ proposal, onResolve }) {
  if (proposal.kind === 'reconcile') return <ReconcileCard proposal={proposal} onResolve={onResolve} />;
  const conflict = Math.abs(proposal.offsetMinutes) >= 1;
  const nAbsorb = (proposal.absorbDiveIds || []).length;
  const body = proposal.kind === 'spanning-merge'
    ? (
      <>
        <Text style={styles.reviewStrong}>{nAbsorb} dives</Text> from{' '}
        <Text style={styles.reviewStrong}>{proposal.matchDeviceName}</Text> together match one continuous dive from{' '}
        <Text style={styles.reviewStrong}>{proposal.newDeviceName}</Text>
      </>
    ) : proposal.kind === 'fragment'
      ? (
        <>
          A shorter dive from <Text style={styles.reviewStrong}>{proposal.newDeviceName}</Text> is part of a longer dive from{' '}
          <Text style={styles.reviewStrong}>{proposal.matchDeviceName}</Text>
        </>
      )
      : (
        <>
          A dive from <Text style={styles.reviewStrong}>{proposal.newDeviceName}</Text> lines up with one from{' '}
          <Text style={styles.reviewStrong}>{proposal.matchDeviceName}</Text>
        </>
      );
  const newDate = formatDate(proposal.newReportedStart);
  const matchDate = formatDate(proposal.matchStart);
  return (
    <Card style={styles.reviewCard}>
      <Text style={styles.reviewTitle}>
        {proposal.kind === 'spanning-merge' || proposal.kind === 'fragment' ? 'One dive, split in two?' : 'Same dive, two computers?'}
      </Text>
      <Text style={styles.reviewBody}>
        {body}
        {conflict ? <Text> — but their clocks differ by {offsetLabel(proposal.offsetMinutes)}.</Text> : <Text>.</Text>}
      </Text>
      <Text style={styles.reviewMeta}>
        {proposal.newDeviceName}: {newDate || '—'}   ·   {proposal.matchDeviceName}: {matchDate || '—'}
      </Text>
      <Text style={styles.reviewMeta}>{`match confidence ${Math.round(proposal.score * 100)}%`}</Text>
      {proposal.implausibleClock ? (
        <Text style={styles.reviewWarn}>
          ⚠ That is a very large clock difference. Check the dates and profiles really are the same dive before merging.
        </Text>
      ) : null}

      {conflict ? (
        <>
          <Text style={styles.reviewQuestion}>Which clock is correct?</Text>
          <View style={styles.reviewActions}>
            <SecondaryButton
              label={proposal.matchDeviceName}
              onPress={() => onResolve(proposal, 'merge', { correctDeviceKey: proposal.matchDeviceKey })}
              style={styles.reviewButton}
            />
            <SecondaryButton
              label={proposal.newDeviceName}
              onPress={() => onResolve(proposal, 'merge', { correctDeviceKey: proposal.newDeviceKey })}
              style={styles.reviewButton}
            />
          </View>
        </>
      ) : (
        <View style={styles.reviewActions}>
          <PrimaryButton label="Merge — same dive" onPress={() => onResolve(proposal, 'merge', {})} style={styles.reviewButton} />
        </View>
      )}
      <Pressable onPress={() => onResolve(proposal, 'separate')} hitSlop={8} style={styles.reviewSkip}>
        <Text style={styles.reviewSkipText}>Not the same dive — keep separate</Text>
      </Pressable>
    </Card>
  );
}

function MatchReview({ proposals, onResolve, onDone }) {
  return (
    <>
      <SectionLabel>REVIEW</SectionLabel>
      <Text style={styles.title}>Matching dives across computers</Text>
      <Text style={styles.subtitle}>
        {proposals.length} {proposals.length === 1 ? 'pair' : 'pairs'} to check. Merged dives count once.
      </Text>
      {proposals.map((p) => (
        <MatchReviewCard key={p.id} proposal={p} onResolve={onResolve} />
      ))}
      <SecondaryButton label="Done" onPress={onDone} style={styles.cancelButton} />
    </>
  );
}

// ---------------------------------------------------------------------------
// Detail view
// ---------------------------------------------------------------------------

function DetailRow({ label, value }) {
  if (value == null || value === '' || value === '—') return null;
  return (
    <View style={styles.detailRow}>
      <Text style={styles.detailRowLabel}>{label}</Text>
      <Text style={styles.detailRowValue}>{value}</Text>
    </View>
  );
}

// A tappable, collapsible card: closed by default so the detail screen reads
// as one page of at-a-glance stats instead of a long stack of fully-open
// sections. `defaultExpanded` lets a caller open a section up front when it
// carries something actionable (e.g. multiple computers to switch between).
function DetailCard({ title, defaultExpanded = false, children }) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const hasContent = Array.isArray(children) ? children.some(Boolean) : Boolean(children);
  if (!hasContent) return null;
  return (
    <Card style={styles.detailCard}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        hitSlop={4}
        onPress={() => setExpanded((current) => !current)}
        style={({ pressed }) => [styles.detailCardHeader, pressed && styles.pressed]}
      >
        <Text style={styles.detailCardTitle}>{title}</Text>
        <Text style={styles.detailCardChevron}>{expanded ? '▾' : '▸'}</Text>
      </Pressable>
      {expanded ? children : null}
    </Card>
  );
}

// Renders just the per-computer rows (no Card/title of its own) so it can sit
// inside the shared "Computer analytics" section alongside the analytics rows.
function LogRows({ logs, primaryLog, units, onShowLog }) {
  if (!logs.length) return null;
  const multi = logs.length > 1;
  return (
    <>
      <Text style={styles.detailSubhead}>
        {multi ? `Recorded by ${logs.length} computers` : 'Recorded by'}
      </Text>
      {logs.map((log) => {
        let name = `${log.device.vendor} ${log.device.product}`.trim() || 'Dive computer';
        if (log.fusedFrom > 1) name += ` (${log.fusedFrom} recordings joined)`;
        const bits = [formatDepth(log.water.maxDepthMeters, units.depthUnit), formatDuration(log.durationSeconds)];
        if (logHasAir(log)) bits.push('air');
        if (log.timeCorrectionMinutes) {
          const sign = log.timeCorrectionMinutes > 0 ? '+' : '−';
          const abs = Math.abs(log.timeCorrectionMinutes);
          bits.push(`clock ${sign}${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, '0')}`);
        }
        const shown = log.id === primaryLog?.id;
        const tappable = multi && !!onShowLog;
        return (
          <Pressable
            key={log.id}
            disabled={!tappable}
            onPress={tappable ? () => onShowLog(log.id) : undefined}
            style={({ pressed }) => [styles.logRow, shown && styles.logRowShown, pressed && styles.pressed]}
          >
            <View style={styles.logRowMain}>
              <Text style={[styles.logRowName, shown && styles.logRowNameShown]}>
                {name}{shown ? '  ·  showing' : ''}
              </Text>
              {log.device.serial ? <Text style={styles.logRowSerial}>SN {log.device.serial}</Text> : null}
            </View>
            <Text style={styles.logRowMeta}>{bits.join('  ·  ')}</Text>
          </Pressable>
        );
      })}
    </>
  );
}

// "Which computer's clock was right?" — in the Edit dive screen, only when the
// computers on this dive were lined up by shifting one of them. The computer
// with no correction is the one currently trusted; tapping another makes it
// the trusted one instead (DiveLogScreen confirms first, see handleFixClock).
function ClockReferencePicker({ logs, onFixClock }) {
  if (!onFixClock || logs.length < 2 || !logs.some((log) => log.timeCorrectionMinutes)) return null;
  return (
    <>
      <Text style={styles.detailSubhead}>Which clock was right?</Text>
      <View style={styles.clockChoices}>
        {logs.map((log) => {
          const trusted = !log.timeCorrectionMinutes;
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: trusted }}
              disabled={trusted}
              key={log.id}
              onPress={() => onFixClock(log)}
              style={({ pressed }) => [styles.clockChoice, trusted && styles.clockChoiceOn, pressed && styles.pressed]}
            >
              <Text numberOfLines={1} style={[styles.clockChoiceText, trusted && styles.clockChoiceTextOn]}>
                {trusted ? '✓ ' : ''}{computerName(log)}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <Text style={styles.detailHint}>
        The computers were lined up by shifting one clock. If the wrong one was treated as right, tap the computer whose clock was actually right.
      </Text>
    </>
  );
}

/** "+1:00" / "−0:30" for a clock shift in minutes. */
function formatClockShift(minutes) {
  const abs = Math.abs(Math.round(minutes));
  return `${minutes < 0 ? '−' : '+'}${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, '0')}`;
}

const PRESSURE_COLORS = ['#F0C84B', '#70E2A3', '#FF9F7F']; // per air-bearing computer

function logHasAir(log) {
  return (log?.gas?.tanks || []).some((t) => t?.startBar != null || t?.endBar != null)
    || (log?.profile?.samples || []).some((s) => s?.pressureBar != null);
}
function computerName(log) {
  return `${log?.device?.vendor || ''} ${log?.device?.product || ''}`.trim() || 'Dive computer';
}

function temperatureSummary(water, samples) {
  const sampled = (samples || []).map((sample) => sample?.tempC).filter(Number.isFinite);
  return {
    surface: water?.tempSurfaceC ?? null,
    min: water?.tempMinC ?? (sampled.length ? Math.min(...sampled) : null),
    max: water?.tempMaxC ?? (sampled.length ? Math.max(...sampled) : null),
  };
}

function DiveHero({ dive, samples, values, compact, onShare, depthUnit }) {
  const trace = useMemo(() => !compact && samples.length > 1 ? buildLogProfileGeometry(samples, 340, 98, {}) : null, [compact, samples]);
  const location = [dive.site.location, dive.site.country].filter(Boolean).join(', ');
  const dateTime = [formatDate(dive.startTime), formatTimeOfDay(dive.startTime)].filter(Boolean).join('  ·  ');
  // Without a site name, the date and time become the title itself instead
  // of a placeholder — so the meta line below only needs to add location,
  // rather than repeating the date/time it would otherwise duplicate.
  const title = dive.site.name || dateTime || 'Unnamed dive';
  const meta = dive.site.name ? [dateTime, location].filter(Boolean).join('  ·  ') : location;
  if (compact) return <Card style={styles.diveHero}>
    <Text style={styles.diveHeroEyebrow}>{dive.number != null ? 'DIVE ' + dive.number : 'DIVE LOG'}</Text>
    <Text style={styles.diveHeroTitle}>{title}</Text>
    {meta ? <Text style={styles.diveHeroMeta}>{meta}</Text> : null}
  </Card>;
  const cover = dive.photos?.find(photo => photo?.uri)?.uri;
  const peak = trace?.points?.reduce((best, point) => !best || point.depth > best.depth ? point : best, null);
  const gold = '#FFD495';
  return (
    <LinearGradient colors={['#185368', '#082837', '#061722']} style={styles.divePoster}>
      <View style={{ minHeight: cover ? 192 : 116, justifyContent: 'space-between' }}>
        {cover ? <Image accessible={false} source={{ uri: cover }} style={StyleSheet.absoluteFill} resizeMode="cover" /> : null}
        <LinearGradient style={StyleSheet.absoluteFill} colors={cover ? ['#03121dbb', '#03121d44', '#082837fa', '#082837'] : ['#05324422', '#082837']} />
        <View style={styles.posterBar}>
          <Text style={styles.posterBadge}>{dive.number != null ? 'DIVE  /  ' + String(dive.number).padStart(3, '0') : 'DIVE LOG'}</Text>
          {onShare ? <Pressable accessibilityRole="button" accessibilityLabel="Share dive" onPress={onShare} style={styles.posterShare}>
            <Text style={{ color: 'white', fontWeight: '700' }}>Share  ↗</Text>
          </Pressable> : null}
        </View>
        <View style={{ paddingHorizontal: 19, paddingTop: 20, paddingBottom: 12 }}>
          <Text accessibilityRole="header" style={styles.posterTitle}>{title}</Text>
          {meta ? <Text style={{ color: '#D1E7EF', lineHeight: 20, marginTop: 5 }}>{meta}</Text> : null}
        </View>
      </View>
      {trace?.linePath && peak ? <>
        <Svg accessible={false} width="100%" height={126} viewBox="-14 -9 368 126" preserveAspectRatio="none">
          <Defs>
            <SvgGradient id="waterColumn" x1="0%" y1="0%" x2="0%" y2="100%">
              <Stop offset="0%" stopColor="#53EEDD" stopOpacity={0.4} />
              <Stop offset="100%" stopColor="#1488D5" stopOpacity={0.04} />
            </SvgGradient>
          </Defs>
          {[0, 32, 64, 96].map(y => <Line key={y} x1={0} x2={340} y1={y} y2={y} stroke="#BDEAF5" strokeOpacity={y ? 0.12 : 0.4} strokeDasharray={y ? '2 5' : undefined} />)}
          <Path d={trace.areaPath} fill="url(#waterColumn)" />
          <Line x1={peak.x} x2={peak.x} y1={0} y2={peak.y} stroke={gold} strokeOpacity={0.65} strokeDasharray="3 4" />
          <Path d={trace.linePath} stroke="#45EADB" strokeWidth={7} opacity={0.11} fill="none" />
          <Path d={trace.linePath} stroke="#81F5E4" strokeWidth={2} strokeLinejoin="round" fill="none" />
          <Circle cx={peak.x} cy={peak.y} r={10} fill={gold} opacity={0.2} />
          <Circle cx={peak.x} cy={peak.y} r={5} fill={gold} stroke="#092231" strokeWidth={2} />
        </Svg>
        <Text style={{ color: gold, paddingHorizontal: 19, fontSize: 13, fontWeight: '600' }}>
          ●  Deepest sample  ·  {formatDepth(peak.depth, depthUnit)} at {formatProfileTime(peak.t - trace.points[0].t)}
        </Text>
      </> : null}
      <View style={styles.posterNumbers}>
        {[[values.depth, 'MAX DEPTH'], [values.time, 'DIVE TIME']].map(([value, label]) => value ? <View key={label} style={{ flexGrow: 1 }}>
          <Text style={styles.diveHeroEyebrow}>{label}</Text>
          <Text style={styles.posterTitle}>{value}</Text>
        </View> : null)}
      </View>
    </LinearGradient>
  );
}

// The numbers a diver checks first, directly beneath the dive heading.
function KeyStats({ compact, water, phys, temperatures, mix, pressure, sac, units }) {
  const waterTemp = temperatures.min != null && temperatures.min === temperatures.max
    ? formatTemperature(temperatures.min, units.temperatureUnit)
    : temperatures.min != null && temperatures.max != null
    ? `${formatTemperature(temperatures.min, units.temperatureUnit)}–${formatTemperature(temperatures.max, units.temperatureUnit)}`
    : (temperatures.surface != null ? formatTemperature(temperatures.surface, units.temperatureUnit) : null);
  const hasAny = water.maxDepthMeters != null || phys.durationSeconds != null || waterTemp != null
    || mix || pressure != null || sac != null;
  if (!hasAny) return null;
  return (
    <View style={styles.keyStats}>
      {compact ? <>
        <ProfileMetric style={styles.keyStat} label="Max depth" value={formatDepth(water.maxDepthMeters, units.depthUnit)} accent={colors.cyan} />
        <ProfileMetric style={styles.keyStat} label="Duration" value={formatDuration(phys.durationSeconds)} />
      </> : null}
      <ProfileMetric style={styles.keyStat} label="Water temp" value={waterTemp} />
      <ProfileMetric style={styles.keyStat} label="Gas" value={mix ? formatGasLabel(mix) : null} />
      <ProfileMetric style={styles.keyStat} label="Pressure" value={pressure != null ? formatPressure(pressure, units.pressureUnit) : null} />
      <ProfileMetric style={styles.keyStat} label="SAC" value={sac != null ? `${formatPressure(sac, units.pressureUnit)}/min` : null} />
    </View>
  );
}

function DiveDetail({ appSettings, account, onOpenSettings, dive, logs = [], primaryLog, units, onShowLog, onRemovePhoto, chartColors, focusPhotoId = null, profilePrefs, onProfilePrefsChange, signedIn }) {
  const [profileFullscreen, setProfileFullscreen] = useState(false);
  const previousLockRef = useRef(null);
  const openFullscreen = useCallback(async () => {
    previousLockRef.current = await openLandscapeProfile();
    setProfileFullscreen(true);
  }, []);
  const closeFullscreen = useCallback(() => {
    setProfileFullscreen(false);
    closeLandscapeProfile(previousLockRef.current);
  }, []);
  const [viewerIndex, setViewerIndex] = useState(null);
  const [sharePhoto, setSharePhoto] = useState(null);
  // Physical data comes from the shown computer's log; user's own fields from the Dive.
  const phys = primaryLog || dive;
  // A computer log may legitimately omit individual condition fields. Keep the
  // editable Dive value as a per-field fallback so a diver can complete an old
  // or sparse download without the log's nulls hiding their entry.
  const recordedWater = primaryLog?.water || {};
  const water = primaryLog
    ? Object.fromEntries(Object.entries({ ...dive.water, ...recordedWater }).map(([key, value]) => [
      key,
      value ?? dive.water?.[key] ?? null,
    ]))
    : dive.water;
  // Per field, not wholesale: a computer without a transmitter reports no
  // cylinder pressures, and taking its gas whole would hide the start/end
  // pressures entered by hand — the same trap the water merge above avoids.
  const gas = mergeGas(primaryLog?.gas, dive.gas);
  const mix = gas.mixes?.[0];
  const tanks = gas.tanks || [];
  const tank = tanks[0];
  const samples = primaryLog?.profile?.samples || [];
  const temperatures = temperatureSummary(water, samples);
  const analytics = primaryLog?.analytics;
  const shownName = primaryLog ? computerName(primaryLog) : null;
  const diveMode = phys.diveMode || dive.diveMode || 'oc';
  const hiddenSections = hiddenDataSections(diveMode, { ...dive, gas: gas });

  // Air pressure: which computer(s) recorded it.
  const airLogs = logs.filter(logHasAir);
  const airSeries = airLogs.map((log, i) => {
    const logSamples = log.profile?.samples || [];
    const logTank = log.gas?.tanks?.[0] || null;
    // Some computers send a full pressure curve but leave the tank's begin/end
    // fields at zero. Recover them from the curve, or the entire gas section
    // stays blank on a dive that obviously has transmitter data.
    const fromCurve = tankPressuresFromSamples(logSamples);
    const effectiveTank = {
      ...(logTank || {}),
      startBar: logTank?.startBar ?? fromCurve.startBar,
      endBar: logTank?.endBar ?? fromCurve.endBar,
    };
    return {
      label: computerName(log),
      color: i === 0 ? chartColors.pressure : PRESSURE_COLORS[i % PRESSURE_COLORS.length],
      samples: logSamples,
      tank: effectiveTank,
      analytics: log.analytics,
      // The computer's own SAC when it produced one, otherwise derived from
      // the pressures we just recovered.
      consumption: surfaceConsumption({
        startBar: effectiveTank.startBar,
        endBar: effectiveTank.endBar,
        durationSeconds: log.durationSeconds ?? dive.durationSeconds,
        avgDepthMeters: log.water?.avgDepthMeters ?? dive.water?.avgDepthMeters ?? averageDepth(logSamples),
        tankVolumeLiters: effectiveTank.volumeLiters,
      }),
    };
  });
  const tankForNumbers = airSeries[0]?.tank || tank;
  const gasUsedBar = tankForNumbers && tankForNumbers.startBar != null && tankForNumbers.endBar != null
    ? tankForNumbers.startBar - tankForNumbers.endBar : null;
  const gasUsedLiters = gasUsedBar != null && tankForNumbers.volumeLiters ? gasUsedBar * tankForNumbers.volumeLiters : null;

  // Without a transmitter there is no airSeries, but the dive form still takes
  // a start and end pressure by hand — and that is enough to derive SAC and
  // RMV, provided we know how deep the dive averaged. Fall back to the profile
  // when the average depth wasn't typed in, so a computer without a
  // transmitter still gets real consumption numbers.
  const avgDepthForGas = water.avgDepthMeters ?? (samples.length ? averageDepth(samples) : null);
  const manualConsumption = useMemo(
    () => combinedConsumption(tanks, { durationSeconds: phys.durationSeconds, avgDepthMeters: avgDepthForGas }),
    [tanks, phys.durationSeconds, avgDepthForGas],
  );
  const handEnteredTanks = manualConsumption.perTank.filter(
    (entry) => tanks[entry.index]?.startBar != null || tanks[entry.index]?.endBar != null,
  );

  const shownSeries = airSeries.find((s) => s.label === shownName) || airSeries[0] || null;
  const photoMarkers = useMemo(
    () => photoProfileMarkers(dive.photos, dive.startTime, samples),
    [dive.photos, dive.startTime, samples],
  );
  // Opened from a gallery photo: show photo previews for this visit, whatever
  // the saved setting, so that photo's thumbnail is up under the cursor. The
  // saved setting is left alone; picking a photo mode here replaces the
  // override and is saved as usual.
  const [photoModeOverride, setPhotoModeOverride] = useState(focusPhotoId ? 'previews' : null);
  useEffect(() => { setPhotoModeOverride(focusPhotoId ? 'previews' : null); }, [focusPhotoId, dive.id]);
  const chartPrefs = useMemo(
    () => (photoModeOverride && profilePrefs ? { ...profilePrefs, photoMode: photoModeOverride } : profilePrefs),
    [photoModeOverride, profilePrefs],
  );
  const changeChartPrefs = useCallback((patch) => {
    if (patch.photoMode !== undefined) setPhotoModeOverride(null);
    onProfilePrefsChange?.(patch);
  }, [onProfilePrefsChange]);
  const primarySac = shownSeries?.analytics?.sacBarPerMin
    ?? shownSeries?.consumption?.sacBarPerMin
    ?? manualConsumption.sacBarPerMin
    ?? null;
  const pressureForTile = tankForNumbers?.endBar ?? tankForNumbers?.startBar ?? null;

  const [shareOpen, setShareOpen] = useState(false);
  // The profile photos are placed on: the shown computer's, or the dive's own
  // when that log has none.
  const photoSamples = samples.length > 1 ? samples : (dive.profile?.samples || []);
  // Everything the share card can draw, already formatted in the user's units
  // — the card owns layout and which of these appear, never unit choice. Keys
  // in `values` match shareCardOptions.STAT_FIELDS; a null means this dive
  // simply doesn't have that number, and the card drops it.
  const shareCardData = {
    samples,
    maxDepthMeters: water.maxDepthMeters,
    photos: Array.isArray(dive.photos) ? dive.photos : [],
    title: dive.site.name || 'Scuba dive',
    subtitle: [formatDate(dive.startTime), formatTimeOfDay(dive.startTime)].filter(Boolean).join(' · '),
    depthTop: formatDepth(0, units.depthUnit),
    depthBottom: water.maxDepthMeters != null ? formatDepth(water.maxDepthMeters, units.depthUnit) : '',
    values: {
      time: phys.durationSeconds != null ? formatDuration(phys.durationSeconds) : null,
      depth: water.maxDepthMeters != null ? formatDepth(water.maxDepthMeters, units.depthUnit) : null,
      temp: temperatures.min != null ? formatTemperature(temperatures.min, units.temperatureUnit) : null,
      gas: mix ? formatGasLabel(mix) : null,
      pressure: tankForNumbers?.startBar != null && tankForNumbers?.endBar != null
        ? `${formatPressure(tankForNumbers.startBar, units.pressureUnit)} → ${formatPressure(tankForNumbers.endBar, units.pressureUnit)}`
        : null,
      sac: primarySac != null ? `${formatPressure(primarySac, units.pressureUnit)}/min` : null,
    },
  };

  const compact = appSettings.diveDetailLayout === 'compact';
  const atlasCard = <DiveAtlasCard key={dive.id} site={dive.site} {...{ appSettings, account, signedIn, onOpenSettings }} />;
  return (
    <>
      <DiveHero depthUnit={units.depthUnit} onShare={samples.length ? () => setShareOpen(true) : null} compact={compact} dive={dive} samples={photoSamples} values={shareCardData.values} />
      {!compact ? atlasCard : null}
      <KeyStats compact={compact} water={water} phys={phys} temperatures={temperatures} mix={mix} pressure={pressureForTile} sac={primarySac} units={units} />

      {compact ? atlasCard : null}
      {shareOpen ? <DiveShareCardScreen dive={shareCardData} onClose={() => setShareOpen(false)} /> : null}

      {samples.length ? (
        <>
          {compact ? <SecondaryButton label="Share dive" onPress={() => setShareOpen(true)} style={styles.shareButton} /> : null}
          <ProfileChart
            samples={samples}
            photoMarkers={photoMarkers}
            prefs={chartPrefs}
            onPrefsChange={changeChartPrefs}
            onOpenPhoto={setViewerIndex}
            focusPhotoId={focusPhotoId}
            maxDepthMeters={water.maxDepthMeters}
            depthUnit={units.depthUnit}
            pressureUnit={units.pressureUnit}
            temperatureUnit={units.temperatureUnit}
            pressureSeries={airSeries}
            onExpand={ScreenOrientation ? openFullscreen : undefined}
            chartColors={chartColors}
          />
        </>
      ) : null}

      {/* Right under the profile: which computer the chart is drawn from, and
          what each one recorded, read best next to the curve itself. */}
      {sectionIsVisible(diveMode, 'computerAnalytics') ? <DetailCard title="Computer analytics" defaultExpanded={logs.length > 1}>
        {analytics ? (
          <>
            <DetailRow label="Max ascent rate" value={analytics.ascentRateMaxMPerMin != null ? `${analytics.ascentRateMaxMPerMin} m/min` : ''} />
            <DetailRow label="Sawtooth" value={analytics.sawtoothIndex ? `${analytics.sawtoothIndex} m extra descent` : ''} />
            <DetailRow label="Safety score" value={analytics.safetyScore != null ? `${analytics.safetyScore} / 100` : ''} />
            <DetailRow label="Deco model" value={analytics.decoModelType ? `${analytics.decoModelType.toUpperCase()}${analytics.gfLow != null ? ` ${analytics.gfLow}/${analytics.gfHigh}` : ''}` : ''} />
            <DetailRow label="Max ceiling" value={analytics.ceilingMaxMeters != null ? formatDepth(analytics.ceilingMaxMeters, units.depthUnit) : ''} />
            <DetailRow label="CNS" value={analytics.cnsEndPct != null ? `${Math.round(analytics.cnsEndPct)}%` : ''} />
          </>
        ) : null}
        {logs.length ? <LogRows logs={logs} primaryLog={primaryLog} units={units} onShowLog={onShowLog} /> : null}
      </DetailCard> : null}

      {profileFullscreen ? (
        <FullscreenProfile
          computerLabel={shownName}
          dive={dive}
          durationSeconds={phys.durationSeconds}
          maxDepthMeters={water.maxDepthMeters}
          mixLabel={mix ? formatGasLabel(mix) : null}
          onClose={closeFullscreen}
          photoMarkers={photoMarkers}
          prefs={chartPrefs}
          onPrefsChange={changeChartPrefs}
          pressureSeries={airSeries}
          samples={samples}
          temperatures={temperatures}
          units={units}
          chartColors={chartColors}
        />
      ) : null}

      {logs.length > 1 && shownName ? (
        <Text style={styles.detailShownFrom}>Showing {shownName}&apos;s data — tap a computer in Computer analytics above to switch</Text>
      ) : null}

      <DetailCard title="Site & conditions">
        <DetailRow label="Date" value={formatDate(dive.startTime)} />
        <DetailRow label="Time" value={formatTimeOfDay(dive.startTime)} />
        <DetailRow label="Dive number" value={dive.number != null ? String(dive.number) : ''} />
        <DetailRow label="Site" value={dive.site.name} />
        <DetailRow label="Location" value={[dive.site.location, dive.site.country].filter(Boolean).join(', ')} />
        <DetailRow label="Coordinates" value={formatCoordinates(dive.site.latitude, dive.site.longitude)} />
        {['entry', 'exit', 'computer'].map((key) => dive.locations?.[key] ? <DetailRow key={key}
          label={key === 'computer' ? 'Computer GPS' : `${key === 'entry' ? 'Entry' : 'Exit'} (${dive.locations[key].source === 'phone' ? 'phone observation' : 'GPS'})`}
          value={`${formatCoordinates(dive.locations[key].latitude, dive.locations[key].longitude)}${dive.locations[key].accuracyMeters != null ? ` ±${Math.round(dive.locations[key].accuracyMeters)} m` : ''}`} /> : null)}
        <DetailRow label="Operator" value={dive.operator} />
        <DetailRow label="Buddies" value={dive.buddies.join(', ')} />
        <DetailRow label="Avg depth" value={water.avgDepthMeters != null ? formatDepth(water.avgDepthMeters, units.depthUnit) : ''} />
        <DetailRow label="Surface interval" value={dive.surfaceIntervalSeconds != null ? formatDuration(dive.surfaceIntervalSeconds) : ''} />
        <DetailRow label="Water" value={water.type ? WATER_TYPE_LABELS[water.type] : ''} />
        <DetailRow label="Surface temperature" value={temperatures.surface != null ? formatTemperature(temperatures.surface, units.temperatureUnit) : ''} />
        <DetailRow label="Minimum temperature" value={temperatures.min != null ? formatTemperature(temperatures.min, units.temperatureUnit) : ''} />
        <DetailRow label="Maximum temperature" value={temperatures.max != null ? formatTemperature(temperatures.max, units.temperatureUnit) : ''} />
        <DetailRow label="Visibility" value={water.visibilityMeters != null ? formatDepth(water.visibilityMeters, units.depthUnit) : ''} />
      </DetailCard>

      {dive.photos?.length ? (
        <DetailCard title={'Dive photos (' + dive.photos.length + ')'} defaultExpanded>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.photoStrip}>
            {dive.photos.map((photo, i) => (
              <Pressable
                key={photo.id}
                onPress={() => setViewerIndex(i)}
                accessibilityRole="button"
                accessibilityLabel="View linked dive photo"
                style={styles.divePhotoWrap}
              >
                <Image source={{ uri: photo.uri }} style={styles.divePhoto} />
                <View style={styles.divePhotoExpand}><Text style={styles.divePhotoExpandIcon}>⤢</Text></View>
              </Pressable>
            ))}
          </ScrollView>
          <Text style={styles.divePhotoHint}>Open a photo to identify it with Dive Lens, see its dive context, or share it.</Text>
        </DetailCard>
      ) : null}

      {viewerIndex != null && dive.photos?.length ? (
        <PhotoViewerModal
          photos={dive.photos}
          signedIn={signedIn}
          diveId={dive.id}
          index={Math.min(viewerIndex, dive.photos.length - 1)}
          onIndex={setViewerIndex}
          onClose={() => { setSharePhoto(null); setViewerIndex(null); }}
          onShare={setSharePhoto}
          overlay={sharePhoto ? (
            <DivePhotoShareScreen
              dive={{
                samples: photoSamples,
                maxDepthMeters: water.maxDepthMeters,
                photoSeconds: depthAtPhotoTime(sharePhoto.capturedAt, dive.startTime, photoSamples)?.offsetSeconds ?? null,
                siteName: dive.site?.name || '',
                location: [dive.site?.location, dive.site?.country].filter(Boolean).join(', '),
                dateLabel: formatDate(sharePhoto.capturedAt || dive.startTime),
                formatDepth: (meters) => formatDepth(meters, units.depthUnit),
                formatElapsed: formatDuration,
              }}
              onClose={() => setSharePhoto(null)}
              photo={sharePhoto}
            />
          ) : null}
          renderMeta={(photo) => (
            <PhotoMetaBody
              depthState={depthAtPhotoTime(
                photo.capturedAt,
                dive.startTime,
                photoSamples,
              )}
              siteName={dive.site?.name}
              whenIso={photo.capturedAt}
              fallbackDate={dive.startTime}
              maxDepthMeters={water.maxDepthMeters}
              units={units}
            />
          )}
          onRemove={(target) => {
            Alert.alert('Remove this photo?', 'It stays in your camera roll — only the link to this dive is removed.', [
              { text: 'Cancel', style: 'cancel' },
              {
                text: 'Remove',
                style: 'destructive',
                onPress: () => {
                  const remaining = dive.photos.length - 1;
                  if (remaining <= 0) setViewerIndex(null);
                  else setViewerIndex((idx) => Math.min(idx, remaining - 1));
                  onRemovePhoto?.(target);
                },
              },
            ]);
          }}
        />
      ) : null}

      {/* Always open. Gating this on "has gas data" was worse than useless:
          with no pressures recorded the card collapsed and hid the empty-state
          hint that explains why it is empty, so the screen looked identical
          whether the feature worked or not. */}
      {sectionIsVisible(diveMode, 'gasEquipment') ? <DetailCard defaultExpanded title="Gas & equipment">
        <DetailRow label="Mix" value={mix ? formatGasLabel(mix) : ''} />
        <DetailRow label="Dive mode" value={phys.diveMode ? DIVE_MODE_LABELS[phys.diveMode] : ''} />
        <DetailRow label="Cylinder" value={tank?.volumeLiters != null ? formatVolume(tank.volumeLiters, units.gasVolumeUnit, tank.workPressureBar) : ''} />
        <DetailRow label="Working pressure" value={tank?.workPressureBar != null ? formatPressure(tank.workPressureBar, units.pressureUnit) : ''} />
        <DetailRow label="Weight" value={dive.gear.weightKg != null ? formatWeight(dive.gear.weightKg, 'kg') : ''} />
        <DetailRow label="Exposure suit" value={dive.gear.exposureSuit} />
        {/* Nothing recorded either way. Every pressure row hides itself when
            empty, so without this the card just ends — which reads as the app
            losing the numbers rather than never having had them. */}
        {!airSeries.length && !handEnteredTanks.length ? (
          <Text style={styles.detailHint}>
            No cylinder pressures recorded for this dive. Add a start and end pressure in Edit to get
            gas used, SAC and RMV.
          </Text>
        ) : null}
        {/* No transmitter: show what was entered by hand, per cylinder, and
            what can be derived from it — rather than dropping it silently. */}
        {!airSeries.length && handEnteredTanks.length ? (
          <>
            {handEnteredTanks.map((entry) => {
              const source = tanks[entry.index];
              const entryMix = gas.mixes?.[source.mixIndex ?? 0];
              return (
                <View key={entry.index}>
                  {handEnteredTanks.length > 1 ? (
                    <Text style={styles.airFrom}>
                      {`Cylinder ${entry.index + 1}${entryMix ? ` · ${formatGasLabel(entryMix)}` : ''}`}
                      {source.volumeLiters ? ` · ${formatVolume(source.volumeLiters, units.gasVolumeUnit, source.workPressureBar)}` : ''}
                    </Text>
                  ) : null}
                  <DetailRow
                    label="Pressure"
                    value={`${source.startBar != null ? formatPressure(source.startBar, units.pressureUnit) : '—'} → ${source.endBar != null ? formatPressure(source.endBar, units.pressureUnit) : '—'}`}
                  />
                  <DetailRow
                    label="Gas used"
                    value={entry.usedBar != null ? formatPressure(entry.usedBar, units.pressureUnit) : ''}
                  />
                  <DetailRow
                    label="SAC"
                    value={entry.sacBarPerMin != null ? `${formatPressure(entry.sacBarPerMin, units.pressureUnit)}/min` : ''}
                  />
                  <DetailRow
                    label="RMV"
                    value={entry.rmvLitersPerMin != null ? `${entry.rmvLitersPerMin.toFixed(1)} L/min` : ''}
                  />
                </View>
              );
            })}
            {handEnteredTanks.length > 1 ? (
              <>
                <Text style={styles.airFrom}>All cylinders</Text>
                <DetailRow
                  label="Free gas used"
                  value={manualConsumption.usedLiters != null ? formatVolume(manualConsumption.usedLiters, units.gasVolumeUnit) : ''}
                />
                <DetailRow
                  label="Total RMV"
                  value={manualConsumption.rmvLitersPerMin != null ? `${manualConsumption.rmvLitersPerMin.toFixed(1)} L/min` : ''}
                />
                {/* Only shown when every cylinder is the same size: bar/min
                    out of a 7 L pony and a 15 L twin are different amounts of
                    gas, so a summed SAC across mixed sizes would be a lie. */}
                {manualConsumption.sacBarPerMin != null ? (
                  <DetailRow
                    label="Total SAC"
                    value={`${formatPressure(manualConsumption.sacBarPerMin, units.pressureUnit)}/min`}
                  />
                ) : (
                  <Text style={styles.detailHint}>
                    Cylinders are different sizes, so RMV is the comparable number — SAC in
                    {` ${units.pressureUnit}`}/min only adds up across matching cylinders.
                  </Text>
                )}
              </>
            ) : null}
            {avgDepthForGas == null ? (
              <Text style={styles.detailHint}>Add an average depth to get SAC and RMV from these pressures.</Text>
            ) : null}
          </>
        ) : null}
        {airSeries.length ? airSeries.map((s) => (
          <View key={s.label}>
            <Text style={[styles.airFrom, { color: s.color }]}>
              {airSeries.length > 1 ? `● ${s.label}` : `From ${s.label}`}
            </Text>
            <DetailRow
              label="Pressure"
              value={s.tank && (s.tank.startBar != null || s.tank.endBar != null)
                ? `${s.tank.startBar != null ? formatPressure(s.tank.startBar, units.pressureUnit) : '—'} → ${s.tank.endBar != null ? formatPressure(s.tank.endBar, units.pressureUnit) : '—'}`
                : ''}
            />
            <DetailRow
              label="Gas used"
              value={s.tank?.startBar != null && s.tank?.endBar != null && s.tank.startBar > s.tank.endBar
                ? formatPressure(s.tank.startBar - s.tank.endBar, units.pressureUnit)
                : ''}
            />
            <DetailRow
              label="SAC"
              value={(s.analytics?.sacBarPerMin ?? s.consumption.sacBarPerMin) != null
                ? `${formatPressure(s.analytics?.sacBarPerMin ?? s.consumption.sacBarPerMin, units.pressureUnit)}/min`
                : ''}
            />
            <DetailRow
              label="RMV"
              value={(s.analytics?.rmvLitersPerMin ?? s.consumption.rmvLitersPerMin) != null
                ? `${(s.analytics?.rmvLitersPerMin ?? s.consumption.rmvLitersPerMin).toFixed(1)} L/min`
                : ''}
            />
          </View>
        )) : null}
        {airSeries.length ? (
          <>
            <DetailRow label="Gas used" value={gasUsedBar != null ? formatPressure(gasUsedBar, units.pressureUnit) : ''} />
            <DetailRow label="Free gas used" value={gasUsedLiters != null ? formatVolume(gasUsedLiters, units.gasVolumeUnit) : ''} />
          </>
        ) : null}
      </DetailCard> : null}

      {hiddenSections.length ? (
        <DetailCard title="Additional recorded data" defaultExpanded>
          <Text style={styles.detailHint}>
            This dive is marked {DIVE_MODE_LABELS[diveMode] || 'open circuit'}, so some sections are not part of the normal view. Existing recorded values remain available here and are never deleted.
          </Text>
          <DetailRow label="Hidden sections" value={hiddenSections.join(', ')} />
          {hiddenSections.includes('gasEquipment') ? (
            <>
              <DetailRow label="Recorded mix" value={mix ? formatGasLabel(mix) : ''} />
              <DetailRow label="Recorded cylinders" value={tanks.length ? String(tanks.length) : ''} />
            </>
          ) : null}
          {hiddenSections.includes('gear') ? (
            <>
              <DetailRow label="Weight" value={dive.gear.weightKg != null ? formatWeight(dive.gear.weightKg, 'kg') : ''} />
              <DetailRow label="Exposure suit" value={dive.gear.exposureSuit} />
            </>
          ) : null}
        </DetailCard>
      ) : null}

      <DetailCard title="Notes & tags" defaultExpanded={Boolean(dive.notes)}>
        <DetailRow label="Rating" value={dive.rating ? '★'.repeat(dive.rating) : ''} />
        <DetailRow label="Types" value={dive.types.join(', ')} />
        <DetailRow label="Tags" value={dive.tags.join(', ')} />
        {dive.notes ? <Text style={styles.detailNotes}>{dive.notes}</Text> : null}
      </DetailCard>

      <Text style={styles.detailSource}>
        {logs.length
          ? `${logs.length} computer ${logs.length === 1 ? 'log' : 'logs'} attached`
          : dive.source === 'import' ? 'Imported from a file' : 'Logged manually'}
      </Text>
    </>
  );
}

// ---------------------------------------------------------------------------
// Edit view
// ---------------------------------------------------------------------------

function DiveEditForm({ form, units, onChange, error }) {
  const [locationPickerOpen, setLocationPickerOpen] = useState(false);
  const selectLocation = site => {
    onChange({ ...form, siteName: site.name, location: site.location, country: site.country,
      latitude: String(site.latitude), longitude: String(site.longitude), siteLink: site });
    setLocationPickerOpen(false);
  };
  const set = (key) => (value) => onChange({ ...form, [key]: value });
  const setCylinders = (cylinders) => onChange({ ...form, cylinders });
  const setCylinder = (index, key) => (value) => setCylinders(
    form.cylinders.map((cylinder, i) => (i === index ? { ...cylinder, [key]: value } : cylinder)),
  );
  const toggleType = (type) => onChange({
    ...form,
    types: form.types.includes(type) ? form.types.filter((item) => item !== type) : [...form.types, type],
  });
  const { depthUnit, pressureUnit, temperatureUnit, gasVolumeUnit } = units;

  return (
    <>
      <FormError message={error} />
      {locationPickerOpen ? <AtlasLocationPicker
        initialSite={{ latitude: parseNumberInput(form.latitude), longitude: parseNumberInput(form.longitude) }}
        onCancel={() => setLocationPickerOpen(false)} onSelect={selectLocation} /> : null}

      <FormSection title="When & where">
        <View style={styles.twoColumn}>
          <DateOnlyField label="Date" onChangeText={set('date')} value={form.date} />
          <Field label="Time" value={form.time} onChangeText={set('time')} placeholder="HH:MM" keyboardType="numbers-and-punctuation" />
        </View>
        <View style={styles.twoColumn}>
          <Field label="Dive number" value={form.number} onChangeText={set('number')} keyboardType="number-pad" />
          <Field label="Operator / boat" value={form.operator} onChangeText={set('operator')} />
        </View>
        <SecondaryButton label="Choose site or drop pin on atlas" onPress={() => setLocationPickerOpen(true)} />
        <Field label="Site name" value={form.siteName} onChangeText={set('siteName')} />
        <View style={styles.twoColumn}>
          <Field label="Location" value={form.location} onChangeText={set('location')} />
          <Field label="Country" value={form.country} onChangeText={set('country')} />
        </View>
        <View style={styles.twoColumn}>
          <Field label="Latitude" value={form.latitude} onChangeText={set('latitude')} keyboardType="numbers-and-punctuation" />
          <Field label="Longitude" value={form.longitude} onChangeText={set('longitude')} keyboardType="numbers-and-punctuation" />
        </View>
        <Field label="Buddies" value={form.buddies} onChangeText={set('buddies')} helper="Separate names with commas" />
      </FormSection>

      <FormSection title="Dive profile">
        <ChoiceRow
          label="Dive mode"
          options={DIVE_MODES.map((mode) => ({ key: mode, label: DIVE_MODE_LABELS[mode] }))}
          value={form.diveMode}
          onChange={set('diveMode')}
        />
      </FormSection>

      <FormSection title="Depths & time">
        <View style={styles.twoColumn}>
          <Field label="Max depth" value={form.maxDepth} onChangeText={set('maxDepth')} suffix={depthUnit} keyboardType="decimal-pad" />
          <Field label="Avg depth" value={form.avgDepth} onChangeText={set('avgDepth')} suffix={depthUnit} keyboardType="decimal-pad" />
        </View>
        <View style={styles.twoColumn}>
          <Field label="Duration" value={form.durationMin} onChangeText={set('durationMin')} suffix="min" keyboardType="decimal-pad" />
          <Field label="Surface interval" value={form.surfaceIntervalMin} onChangeText={set('surfaceIntervalMin')} suffix="min" keyboardType="decimal-pad" />
        </View>
      </FormSection>

      <FormSection title="Conditions">
        <ChoiceRow
          label="Water type"
          options={WATER_TYPES.map((type) => ({ key: type, label: WATER_TYPE_LABELS[type] }))}
          value={form.waterType}
          // Choosing a water type here is the diver confirming it, which Dive
          // Lens trusts over an imported dive computer salinity setting.
          onChange={(value) => onChange({ ...form, waterType: value, waterTypeConfirmed: Boolean(value) })}
        />
        <Field label="Surface temperature" value={form.tempSurface} onChangeText={set('tempSurface')} suffix={`°${temperatureUnit}`} keyboardType="numbers-and-punctuation" />
        <View style={styles.twoColumn}>
          <Field label="Minimum temperature" value={form.tempMin} onChangeText={set('tempMin')} suffix={`°${temperatureUnit}`} keyboardType="numbers-and-punctuation" />
          <Field label="Maximum temperature" value={form.tempMax} onChangeText={set('tempMax')} suffix={`°${temperatureUnit}`} keyboardType="numbers-and-punctuation" />
        </View>
        <Field label="Visibility" value={form.visibility} onChangeText={set('visibility')} suffix={depthUnit} keyboardType="decimal-pad" />
        <RatingRow value={form.rating} onChange={set('rating')} />
      </FormSection>

      {sectionIsVisible(form.diveMode || 'oc', 'gasEquipment') ? <FormSection title="Gas & cylinders">
        {form.cylinders.map((cylinder, index) => (
          <View key={index} style={index > 0 ? styles.cylinderBlock : null}>
            {form.cylinders.length > 1 ? (
              <View style={styles.cylinderHeader}>
                <Text style={styles.cylinderTitle}>{`Cylinder ${index + 1}`}</Text>
                <Pressable
                  accessibilityLabel={`Remove cylinder ${index + 1}`}
                  accessibilityRole="button"
                  hitSlop={8}
                  onPress={() => setCylinders(form.cylinders.filter((_, i) => i !== index))}
                >
                  <Text style={styles.cylinderRemove}>Remove</Text>
                </Pressable>
              </View>
            ) : null}
            <View style={styles.twoColumn}>
              <Field label="Oxygen" value={cylinder.o2} onChangeText={setCylinder(index, 'o2')} suffix="%" keyboardType="decimal-pad" />
              <Field label="Helium" value={cylinder.he} onChangeText={setCylinder(index, 'he')} suffix="%" keyboardType="decimal-pad" />
            </View>
            <View style={styles.twoColumn}>
              <Field label="Cylinder size" value={cylinder.volume} onChangeText={setCylinder(index, 'volume')} suffix={gasVolumeUnit} keyboardType="decimal-pad" helper={gasVolumeUnit === 'ft³' ? 'Capacity at working pressure' : undefined} />
              <Field label="Working pressure" value={cylinder.workPressure} onChangeText={setCylinder(index, 'workPressure')} suffix={pressureUnit} keyboardType="decimal-pad" />
            </View>
            <View style={styles.twoColumn}>
              <Field label="Start pressure" value={cylinder.start} onChangeText={setCylinder(index, 'start')} suffix={pressureUnit} keyboardType="decimal-pad" />
              <Field label="End pressure" value={cylinder.end} onChangeText={setCylinder(index, 'end')} suffix={pressureUnit} keyboardType="decimal-pad" />
            </View>
          </View>
        ))}
        <SecondaryButton
          label="Add a cylinder"
          onPress={() => setCylinders([...form.cylinders, blankCylinder()])}
          style={styles.addCylinder}
        />
      </FormSection> : null}

      {sectionIsVisible(form.diveMode || 'oc', 'gear') ? <FormSection title="Gear">
        <View style={styles.twoColumn}>
          <Field label="Weight" value={form.weight} onChangeText={set('weight')} suffix="kg" keyboardType="decimal-pad" />
          <Field label="Exposure suit" value={form.suit} onChangeText={set('suit')} />
        </View>
      </FormSection> : null}

      <FormSection title="Notes & tags">
        <TagToggles label="Dive types" options={DIVE_TYPES} selected={form.types} onToggle={toggleType} />
        <Field label="Notes" value={form.notes} onChangeText={set('notes')} />
        <Field label="Tags" value={form.tags} onChangeText={set('tags')} helper="Separate tags with commas" />
      </FormSection>
    </>
  );
}

// ---------------------------------------------------------------------------
// Screen
// ---------------------------------------------------------------------------

// One editable field in the bulk-edit sheet: a checkbox that reveals its input
// only when switched on, so an untouched row can't silently overwrite anything.
function BulkEditRow({ label, on, onToggle, children }) {
  return (
    <View style={styles.bulkRow}>
      <Pressable
        onPress={onToggle}
        hitSlop={6}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: on }}
        style={styles.bulkToggle}
      >
        <View style={[styles.bulkCheck, on && styles.bulkCheckOn]}>
          {on ? <Text style={styles.bulkCheckMark}>✓</Text> : null}
        </View>
        <Text style={styles.bulkRowLabel}>{label}</Text>
      </Pressable>
      {on ? <View style={styles.bulkRowBody}>{children}</View> : null}
    </View>
  );
}

// Batch-edit the trip-level fields of several selected dives at once. Never
// exposes per-dive numbers (depth, duration, temps, gas) — those can't be
// shared across a selection.
function BulkEditSheet({ count, saving, onCancel, onApply }) {
  const [locationPickerOpen, setLocationPickerOpen] = useState(false);
  const [on, setOn] = useState(() => new Set());
  const [v, setV] = useState({
    siteName: '', location: '', country: '', operator: '', selectedSite: null,
    suit: '', buddies: '', tag: '', waterType: 'salt', shift: '',
  });
  const toggle = (key) => setOn((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  const set = (key) => (text) => setV((prev) => ({ ...prev, [key]: text }));
  const label = `${count} ${count === 1 ? 'dive' : 'dives'}`;

  return (
    <Modal animationType="slide" transparent visible onRequestClose={onCancel}>
      <View style={styles.photoReviewBackdrop}>
        <View style={styles.photoReviewSheet}>
          <Text accessibilityRole="header" style={styles.photoReviewTitle}>Edit {label}</Text>
          <Text style={styles.photoReviewPrivacy}>
            Only the rows you switch on change. Depth, duration, temperature and gas are per-dive and never touched.
          </Text>
          <ScrollView
            style={styles.photoReviewList}
            contentContainerStyle={styles.photoReviewListContent}
            keyboardShouldPersistTaps="handled"
          >
            <BulkEditRow label="Dive site / map pin" on={on.has('selectedSite')} onToggle={() => toggle('selectedSite')}>
              <Text style={styles.photoReviewPrivacy}>{v.selectedSite ? `${v.selectedSite.name || 'Dropped pin'} · ${v.selectedSite.latitude.toFixed(5)}, ${v.selectedSite.longitude.toFixed(5)}` : 'Choose one location for all selected dives.'}</Text>
              <SecondaryButton label="Choose site or drop pin on atlas" onPress={() => setLocationPickerOpen(true)} />
            </BulkEditRow>
            <BulkEditRow label="Site name" on={on.has('siteName')} onToggle={() => toggle('siteName')}>
              <Field label="Site name" value={v.siteName} onChangeText={set('siteName')} placeholder="e.g. Palancar Gardens" />
            </BulkEditRow>
            <BulkEditRow label="Location / region" on={on.has('location')} onToggle={() => toggle('location')}>
              <Field label="Location" value={v.location} onChangeText={set('location')} placeholder="e.g. Cozumel" />
            </BulkEditRow>
            <BulkEditRow label="Country" on={on.has('country')} onToggle={() => toggle('country')}>
              <Field label="Country" value={v.country} onChangeText={set('country')} placeholder="e.g. Mexico" />
            </BulkEditRow>
            <BulkEditRow label="Operator / boat" on={on.has('operator')} onToggle={() => toggle('operator')}>
              <Field label="Operator" value={v.operator} onChangeText={set('operator')} placeholder="e.g. Aldora Divers" />
            </BulkEditRow>
            <BulkEditRow label="Water type" on={on.has('waterType')} onToggle={() => toggle('waterType')}>
              <View style={styles.bulkChips}>
                {WATER_TYPES.map((wt) => (
                  <Pressable
                    key={wt}
                    onPress={() => set('waterType')(wt)}
                    style={[styles.bulkChip, v.waterType === wt && styles.bulkChipOn]}
                  >
                    <Text style={[styles.bulkChipText, v.waterType === wt && styles.bulkChipTextOn]}>
                      {WATER_TYPE_LABELS[wt] || wt}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </BulkEditRow>
            <BulkEditRow label="Buddies (replaces the list)" on={on.has('buddies')} onToggle={() => toggle('buddies')}>
              <Field label="Buddies" value={v.buddies} onChangeText={set('buddies')} placeholder="comma separated" />
            </BulkEditRow>
            <BulkEditRow label="Exposure suit" on={on.has('suit')} onToggle={() => toggle('suit')}>
              <Field label="Suit" value={v.suit} onChangeText={set('suit')} placeholder="e.g. 5 mm full" />
            </BulkEditRow>
            <BulkEditRow label="Add a tag" on={on.has('tag')} onToggle={() => toggle('tag')}>
              <Field label="Tag" value={v.tag} onChangeText={set('tag')} placeholder="e.g. cozumel-2025" autoCapitalize="none" />
            </BulkEditRow>
            <BulkEditRow label="Shift the time" on={on.has('shift')} onToggle={() => toggle('shift')}>
              <Field
                label="Minutes (− earlier, + later)"
                value={v.shift}
                onChangeText={set('shift')}
                placeholder="e.g. -90"
                keyboardType="numbers-and-punctuation"
                suffix="min"
              />
            </BulkEditRow>
          </ScrollView>
          <PrimaryButton
            label={saving ? 'Applying…' : on.size ? `Apply to ${label}` : 'Switch on what to change'}
            onPress={() => onApply({ fields: [...on], values: v })}
            disabled={saving || on.size === 0 || (on.has('selectedSite') && !v.selectedSite)}
            style={styles.photoReviewAction}
          />
          <SecondaryButton label="Cancel" onPress={onCancel} disabled={saving} style={styles.photoReviewAction} />
          {locationPickerOpen ? <AtlasLocationPicker initialSite={v.selectedSite}
            onCancel={() => setLocationPickerOpen(false)} onSelect={site => {
              setV(prev => ({ ...prev, selectedSite: site }));
              setLocationPickerOpen(false);
            }} /> : null}
        </View>
      </View>
    </Modal>
  );
}

function matchStatusLabel(match) {
  if (!match) return 'This photo will not be linked';
  if (match.confidence === 'manual') return 'Assigned by you';
  return match.confidence === 'high' ? 'During this dive' : 'Near this dive';
}

function BatchPhotoReviewModal({ review, dives, units, saving, progress, onCancel, onConfirm, onReassign }) {
  // When set, the sheet shows the dive picker for this item instead of the list.
  const [assignFor, setAssignFor] = useState(null);
  const matched = review.items.filter((item) => item.match);
  const unmatched = review.items.length - matched.length;
  const assigningItem = assignFor ? review.items.find((item) => item.id === assignFor) : null;

  const pick = (dive) => {
    onReassign(assignFor, dive ? manualDivePhotoMatch(dive, assigningItem?.capturedAt) : null);
    setAssignFor(null);
  };

  return (
    <Modal
      animationType="slide"
      transparent
      visible
      onRequestClose={progress ? () => {} : assignFor ? () => setAssignFor(null) : onCancel}
    >
      <View style={styles.photoReviewBackdrop}>
        <View style={styles.photoReviewSheet}>
          {progress ? (
            <View style={styles.photoProgress}>
              <ActivityIndicator size="large" color={colors.cyan} />
              <Text style={styles.photoProgressTitle}>Linking photos…</Text>
              <Text style={styles.photoProgressMeta}>{progress.done} of {progress.total}</Text>
              <Text style={styles.photoProgressHint}>Keep DMZ Scuba open until this finishes.</Text>
            </View>
          ) : assigningItem ? (
            <>
              <Text accessibilityRole="header" style={styles.photoReviewTitle}>Choose a dive</Text>
              <Text style={styles.photoReviewSummary}>
                {assigningItem.capturedAt ? new Date(assigningItem.capturedAt).toLocaleString() : 'No capture timestamp'}
              </Text>
              <ScrollView style={styles.photoReviewList} contentContainerStyle={styles.photoReviewListContent}>
                {assigningItem.match ? (
                  <Pressable onPress={() => pick(null)} style={[styles.photoReviewRow, styles.photoAssignRow]}>
                    <Text style={styles.photoAssignClear}>Don&apos;t link this photo</Text>
                  </Pressable>
                ) : null}
                {dives.map((dive, index) => {
                  const active = assigningItem.match?.dive?.id === dive.id;
                  return (
                    <Pressable
                      key={dive.id}
                      onPress={() => pick(dive)}
                      style={[styles.photoReviewRow, styles.photoAssignRow, index > 0 && styles.photoReviewDivider, active && styles.photoAssignActive]}
                    >
                      <View style={styles.photoReviewCopy}>
                        <Text numberOfLines={1} style={styles.photoReviewName}>{dive.siteName || 'Unnamed site'}</Text>
                        <Text style={styles.photoReviewMeta}>
                          {formatDate(dive.startTime)}
                          {dive.maxDepthMeters != null ? ' · ' + formatDepth(dive.maxDepthMeters, units.depthUnit) : ''}
                        </Text>
                      </View>
                      {active ? <Text style={styles.photoAssignCheck}>✓</Text> : null}
                    </Pressable>
                  );
                })}
              </ScrollView>
              <SecondaryButton label="Back" onPress={() => setAssignFor(null)} style={styles.photoReviewAction} />
            </>
          ) : (
            <>
              <Text accessibilityRole="header" style={styles.photoReviewTitle}>Review photo matches</Text>
              <Text style={styles.photoReviewSummary}>
                {matched.length} to link · {unmatched} not linked{review.skippedCount ? ` · ${review.skippedCount} duplicate${review.skippedCount === 1 ? '' : 's'} skipped` : ''}
              </Text>
              <Text style={styles.photoReviewPrivacy}>Matching used photo timestamps on this device. No photos were uploaded. Tap a photo to change its dive.</Text>
              <ScrollView style={styles.photoReviewList} contentContainerStyle={styles.photoReviewListContent}>
                {review.items.map((item, index) => (
                  <Pressable
                    key={item.id}
                    onPress={() => setAssignFor(item.id)}
                    disabled={saving}
                    style={[styles.photoReviewRow, index > 0 && styles.photoReviewDivider]}
                  >
                    <Image source={{ uri: item.asset.uri }} style={styles.photoReviewThumb} />
                    <View style={styles.photoReviewCopy}>
                      <Text numberOfLines={1} style={styles.photoReviewName}>
                        {item.match ? (item.match.dive.siteName || 'Logged dive') : 'No dive match'}
                      </Text>
                      <Text style={styles.photoReviewMeta}>
                        {item.capturedAt ? new Date(item.capturedAt).toLocaleString() : 'No capture timestamp'}
                      </Text>
                      <Text style={item.match ? styles.photoReviewMatched : styles.photoReviewUnmatched}>
                        {matchStatusLabel(item.match)}
                      </Text>
                    </View>
                    <Text style={styles.photoReviewChange}>{item.match ? 'Change' : 'Choose'}</Text>
                  </Pressable>
                ))}
              </ScrollView>
              {matched.length ? (
                <PrimaryButton
                  label={saving ? 'Linking photos…' : 'Link ' + matched.length + (matched.length === 1 ? ' photo' : ' photos')}
                  onPress={onConfirm}
                  disabled={saving}
                  style={styles.photoReviewAction}
                />
              ) : null}
              <SecondaryButton label={matched.length ? 'Cancel' : 'Done'} onPress={onCancel} disabled={saving} style={styles.photoReviewAction} />
            </>
          )}
        </View>
      </View>
    </Modal>
  );
}

function PhotoViewerPage({ photo, width }) {
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setLoading(true);
    setFailed(false);
  }, [photo.uri, attempt]);

  return (
    <View style={[styles.photoViewerPage, { width }]}>
      <Image
        key={`${photo.uri}#${attempt}`}
        source={{ uri: photo.uri }}
        style={styles.photoViewerImage}
        resizeMode="contain"
        onLoadStart={() => { setLoading(true); setFailed(false); }}
        onLoadEnd={() => setLoading(false)}
        onError={() => { setLoading(false); setFailed(true); }}
      />
      {loading ? (
        <View style={styles.photoViewerStatus} pointerEvents="none">
          <ActivityIndicator color={colors.cyan} />
          <Text style={styles.photoViewerStatusText}>Loading full-resolution photo…</Text>
        </View>
      ) : null}
      {failed ? (
        <View style={styles.photoViewerStatus}>
          <Text style={styles.photoViewerErrorTitle}>Photo unavailable</Text>
          <Text style={styles.photoViewerStatusText}>It may still need to download from iCloud or the original link may need recovery.</Text>
          <SecondaryButton label="Try again" onPress={() => setAttempt((value) => value + 1)} style={styles.photoViewerRetry} />
        </View>
      ) : null}
    </View>
  );
}

function PhotoViewerModal({ photos, index, onIndex, onClose, onRemove, onShare, renderMeta, overlay = null, signedIn = false, diveId = null }) {
  const { width } = useWindowDimensions();
  const [lensPhoto, setLensPhoto] = useState(null);
  const insets = useSafeAreaInsets();
  const listRef = useRef(null);
  const current = photos[index] || null;

  // Keep the pager on the active photo when the index changes from outside
  // (e.g. a photo was removed and the list shifted).
  useEffect(() => {
    listRef.current?.scrollToIndex({ index, animated: false });
  }, [index, width]);

  if (!current) return null;
  return (
    <Modal animationType="fade" transparent visible onRequestClose={onClose}>
      <View style={styles.photoViewerBackdrop}>
        <View style={[styles.photoViewerBar, { paddingTop: Math.max(insets.top, 12) }]}>
          <Text style={styles.photoViewerCount}>{index + 1} / {photos.length}</Text>
          <Pressable onPress={onClose} style={styles.photoViewerDone} accessibilityRole="button" accessibilityLabel="Close photo">
            <Text style={styles.photoViewerClose}>Done</Text>
          </Pressable>
        </View>
        <FlatList
          ref={listRef}
          data={photos}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          initialScrollIndex={index}
          initialNumToRender={1}
          maxToRenderPerBatch={1}
          windowSize={3}
          removeClippedSubviews
          keyExtractor={(photo, itemIndex) => `${photo.id || photo.uri}#${itemIndex}`}
          getItemLayout={(_, itemIndex) => ({ length: width, offset: width * itemIndex, index: itemIndex })}
          renderItem={({ item }) => <PhotoViewerPage photo={item} width={width} />}
          onScrollToIndexFailed={({ index: failedIndex }) => {
            listRef.current?.scrollToOffset({ offset: failedIndex * width, animated: false });
          }}
          onMomentumScrollEnd={(e) => {
            const next = Math.round(e.nativeEvent.contentOffset.x / width);
            if (next !== index) onIndex(next);
          }}
          style={styles.photoViewerPager}
        />
        <ScrollView style={styles.photoViewerFooter} contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, spacing.lg) }}>
        {renderMeta ? <View style={styles.photoViewerMeta}>{renderMeta(current)}</View> : null}
        {onShare || onRemove ? (
          <View style={styles.photoViewerActions}>
            <SecondaryButton label="Identify with Dive Lens" onPress={() => setLensPhoto(current)} style={styles.photoViewerShareButton} />
            {onShare ? (
              <PrimaryButton
                label="Customize & share"
                onPress={() => onShare(current)}
                style={styles.photoViewerShareButton}
              />
            ) : null}
            {onRemove ? (
              <Pressable
                accessibilityLabel="Remove from this dive"
                accessibilityRole="button"
                hitSlop={8}
                onPress={() => onRemove(current)}
                style={({ pressed }) => [styles.photoViewerRemove, pressed && styles.pressed]}
              >
                <Text style={styles.photoViewerRemoveText}>Remove from this dive</Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
        </ScrollView>
        {/* The photo share editor: its own full-screen Modal, mounted inside
            this one so iOS presents it on top of the viewer. */}
        {overlay}
        {lensPhoto ? (
          <Modal animationType="slide" visible onRequestClose={() => setLensPhoto(null)}>
            <DiveLensScreen initialPhoto={lensPhoto} initialDiveId={diveId || lensPhoto.diveId} signedIn={signedIn} onBack={() => setLensPhoto(null)} />
          </Modal>
        ) : null}
      </View>
    </Modal>
  );
}

// The dive-data footer under a photo in the viewer: how deep the diver was when
// the shutter fired (interpolated from the profile), the site + date, and
// optionally a jump to the full dive. `depthState`: undefined = still resolving,
// null = no usable profile, else { depthMeters, offsetSeconds }.
function PhotoMetaBody({ depthState, siteName, whenIso, fallbackDate, maxDepthMeters, units, onOpenDive }) {
  const site = siteName || 'Logged dive';
  const when = whenIso ? new Date(whenIso).toLocaleString() : (fallbackDate ? formatDate(fallbackDate) : '');
  const maxDepth = maxDepthMeters != null ? formatDepth(maxDepthMeters, units.depthUnit) : null;
  return (
    <>
      <Text style={styles.galleryMetaPrimary}>
        {depthState === undefined
          ? 'Finding depth…'
          : depthState
            ? `≈ ${formatDepth(depthState.depthMeters, units.depthUnit)} when taken · ${formatDuration(Math.max(0, Math.round(depthState.offsetSeconds)))} into the dive`
            : (maxDepth ? `Max depth ${maxDepth}` : 'Depth not recorded for this dive')}
      </Text>
      <Text style={styles.galleryMetaSecondary}>{[site, when].filter(Boolean).join(' · ')}</Text>
      {onOpenDive ? (
        <Pressable
          accessibilityRole="button"
          hitSlop={8}
          onPress={onOpenDive}
          style={({ pressed }) => [styles.galleryMetaButton, pressed && styles.pressed]}
        >
          <Text style={styles.galleryMetaButtonText}>Open this dive →</Text>
        </Pressable>
      ) : null}
    </>
  );
}

// Gallery variant: pulls the dive (cached) to get its profile, then renders the
// shared footer with a jump to the dive.
function GalleryPhotoMeta({ photo, row, getDive, units, onOpenDive }) {
  const [depth, setDepth] = useState(undefined); // undefined = loading, null = n/a

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const bundle = await getDive(photo.diveId);
        const fromLog = (bundle?.logs || [])
          .map((log) => log?.profile?.samples)
          .find((s) => Array.isArray(s) && s.length > 1);
        const samples = fromLog || bundle?.dive?.profile?.samples || [];
        const start = bundle?.dive?.startTime || photo.diveStartTime;
        if (active) setDepth(depthAtPhotoTime(photo.capturedAt, start, samples));
      } catch {
        if (active) setDepth(null);
      }
    })();
    return () => { active = false; };
  }, [photo, getDive]);

  return (
    <PhotoMetaBody
      depthState={depth}
      siteName={row?.siteName}
      whenIso={photo.capturedAt}
      fallbackDate={row?.startTime}
      maxDepthMeters={row?.maxDepthMeters}
      units={units}
      onOpenDive={onOpenDive}
    />
  );
}

// The gallery only keeps lightweight photo/index rows in memory. Resolve the
// full dive when sharing starts so the overlay gets the same profile, timing,
// site, and unit-aware labels as it does from the dive detail screen.
function GalleryPhotoShareOverlay({ photo, getDive, units, onClose }) {
  const [shareDive, setShareDive] = useState(null);
  const [error, setError] = useState('');
  const { capturedAt, diveId, diveStartTime } = photo;

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const bundle = await getDive(diveId);
        if (!bundle?.dive) throw new Error('The dive linked to this photo could not be opened.');
        const dive = bundle.dive;
        const samples = (bundle.logs || [])
          .map((log) => log?.profile?.samples)
          .find((value) => Array.isArray(value) && value.length > 1)
          || dive.profile?.samples
          || [];
        const startTime = dive.startTime || diveStartTime;
        if (active) {
          setShareDive({
            samples,
            maxDepthMeters: dive.water?.maxDepthMeters,
            photoSeconds: depthAtPhotoTime(capturedAt, startTime, samples)?.offsetSeconds ?? null,
            siteName: dive.site?.name || '',
            location: [dive.site?.location, dive.site?.country].filter(Boolean).join(', '),
            dateLabel: formatDate(capturedAt || startTime),
            formatDepth: (meters) => formatDepth(meters, units.depthUnit),
            formatElapsed: formatDuration,
          });
        }
      } catch (loadError) {
        if (active) setError(loadError?.message || 'The dive details could not be loaded.');
      }
    })();
    return () => { active = false; };
  }, [capturedAt, diveId, diveStartTime, getDive, units.depthUnit]);

  if (shareDive) {
    return <DivePhotoShareScreen dive={shareDive} onClose={onClose} photo={photo} />;
  }

  // Stay inside the already-presented photo viewer while the dive is loading.
  // Presenting a temporary native Modal and immediately replacing it with the
  // editor's Modal can leave iOS mid-transition with an unresponsive backdrop.
  return (
    <View style={styles.galleryShareLoading}>
      <View style={styles.galleryShareLoadingCard}>
        {error ? (
          <>
            <Text style={styles.photoViewerErrorTitle}>Couldn’t prepare this photo</Text>
            <Text style={styles.photoViewerStatusText}>{error}</Text>
            <SecondaryButton label="Close" onPress={onClose} style={styles.photoViewerRetry} />
          </>
        ) : (
          <>
            <ActivityIndicator color={colors.cyan} />
            <Text style={styles.photoViewerStatusText}>Loading dive profile…</Text>
          </>
        )}
      </View>
    </View>
  );
}

// The all-photos gallery: every linked photo across the logbook in a grid,
// narrowed by the same dive filter the list uses (matched by diveId), each
// photo carrying its dive's data.
function PhotoGalleryView({
  rows, filter, filterActiveCount, onOpenFilter, onClearFilter,
  loadGalleryPhotos, getDive, units, onOpenDive, onImport, onRepair, repairing, scrollState, signedIn,
}) {
  const { width } = useWindowDimensions();
  const [photos, setPhotos] = useState(null); // null = still loading
  const [photoError, setPhotoError] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [viewerIndex, setViewerIndex] = useState(null);
  const [sharePhoto, setSharePhoto] = useState(null);
  const [sortKey, setSortKey] = useState(DEFAULT_GALLERY_SORT);
  const [columnCount, setColumnCount] = useState(DEFAULT_GALLERY_COLUMNS);
  const [gridWidth, setGridWidth] = useState(0);
  // Where the grid starts inside the logbook's scroll content, for working
  // out which of its rows are on screen.
  const [gridTop, setGridTop] = useState(0);
  const [rowWindow, setRowWindow] = useState({ startRow: 0, endRow: 0 });
  const columnCountRef = useRef(DEFAULT_GALLERY_COLUMNS);
  const pinchRef = useRef(null);

  const pinchResponder = useMemo(() => {
    const distance = (touches) => {
      if (!touches || touches.length < 2) return 0;
      return Math.hypot(
        touches[0].pageX - touches[1].pageX,
        touches[0].pageY - touches[1].pageY,
      );
    };
    const begin = (touches) => {
      const startDistance = distance(touches);
      pinchRef.current = startDistance > 0
        ? { startDistance, startColumns: columnCountRef.current }
        : null;
    };
    const end = () => { pinchRef.current = null; };
    return PanResponder.create({
      onStartShouldSetPanResponderCapture: (event) => event.nativeEvent.touches?.length >= 2,
      onMoveShouldSetPanResponderCapture: (event) => event.nativeEvent.touches?.length >= 2,
      onPanResponderGrant: (event) => begin(event.nativeEvent.touches),
      onPanResponderMove: (event) => {
        const touches = event.nativeEvent.touches;
        if (!pinchRef.current && touches?.length >= 2) begin(touches);
        const pinch = pinchRef.current;
        const currentDistance = distance(touches);
        if (!pinch || !currentDistance) return;
        const next = galleryColumnsForPinch(
          pinch.startColumns,
          currentDistance / pinch.startDistance,
        );
        if (next !== columnCountRef.current) {
          columnCountRef.current = next;
          setColumnCount(next);
        }
      },
      onPanResponderRelease: end,
      onPanResponderTerminate: end,
      onPanResponderTerminationRequest: () => false,
    });
  }, []);

  useEffect(() => {
    let active = true;
    setPhotoError(false);
    setPhotos(null);
    loadGalleryPhotos().then((list) => { if (active) setPhotos(list); }).catch(() => { if (active) setPhotoError(true); });
    return () => { active = false; };
  }, [loadGalleryPhotos, loadAttempt]);

  const diveById = useMemo(() => {
    const map = new Map();
    for (const row of rows) map.set(row.id, row);
    return map;
  }, [rows]);

  const matchingIds = useMemo(
    () => new Set(filterDiveRows(rows, filter).map((row) => row.id)),
    [rows, filter],
  );
  const total = (photos || []).length;
  const visible = useMemo(() => {
    const kept = (photos || []).filter((photo) => matchingIds.has(photo.diveId));
    return sortGalleryPhotos(kept, diveById, sortKey);
  }, [photos, matchingIds, diveById, sortKey]);
  const diveCount = useMemo(() => new Set(visible.map((p) => p.diveId)).size, [visible]);
  const hasLegacyPhotoLinks = (photos || []).some((photo) => !isManagedDivePhotoUri(photo.uri));

  const availableGridWidth = gridWidth || Math.max(0, width - spacing.lg * 2);
  const tile = galleryTileSize(availableGridWidth, columnCount);
  const rowHeight = tile + GALLERY_GRID_GAP;
  const totalRows = Math.ceil(visible.length / columnCount);

  // Photos load and unload with the scroll: only rows near the screen mount
  // their images (galleryVisibleRows bounds how many), and every other row is
  // an empty placeholder of the same height, so the grid is full length from
  // the start and the scroll never jumps. Re-renders only when the window
  // actually moves, which is every couple of rows rather than every frame.
  const windowInputs = useRef(null);
  windowInputs.current = { count: visible.length, columns: columnCount, rowHeight, gridTop };
  const updateWindow = useCallback(() => {
    const next = galleryVisibleRows({
      ...windowInputs.current,
      scrollY: scrollState?.y ?? 0,
      viewportHeight: scrollState?.viewport || Dimensions.get('window').height,
    });
    setRowWindow((prev) => (prev.startRow === next.startRow && prev.endRow === next.endRow ? prev : next));
  }, [scrollState]);
  useEffect(() => {
    if (!scrollState) return undefined;
    scrollState.listeners.add(updateWindow);
    return () => { scrollState.listeners.delete(updateWindow); };
  }, [scrollState, updateWindow]);
  useEffect(updateWindow, [updateWindow, visible.length, columnCount, rowHeight, gridTop]);

  if (photoError) return <ContentState title="Couldn’t load your photos" body="Your linked photos haven’t been changed. Try loading them again." action="Try again" onAction={() => setLoadAttempt((value) => value + 1)} />;
  if (photos == null) return <ContentState busy title="Loading your photos" body="Gathering the moments linked to your dives." />;

  return (
    <>
      <SecondaryButton label="Match camera roll photos" onPress={onImport} style={styles.galleryImport} />
      {hasLegacyPhotoLinks ? (
        <SecondaryButton
          label={repairing ? 'Recovering photo links…' : 'Recover missing photo links'}
          onPress={onRepair}
          disabled={repairing}
          style={styles.galleryImport}
        />
      ) : null}

      <View style={styles.galleryBar}>
        <Text style={styles.gallerySummary}>
          {filterActiveCount ? `${visible.length} of ${total} photos` : `${visible.length} ${visible.length === 1 ? 'photo' : 'photos'}`}
          {diveCount ? ` · ${diveCount} ${diveCount === 1 ? 'dive' : 'dives'}` : ''}
        </Text>
        <Pressable onPress={onOpenFilter} hitSlop={8} accessibilityRole="button" style={[styles.galleryFilterBtn, filterActiveCount && styles.galleryFilterBtnOn]}>
          <Text style={[styles.galleryFilterText, filterActiveCount && styles.galleryFilterTextOn]}>
            Filter{filterActiveCount ? ` · ${filterActiveCount}` : ''}
          </Text>
        </Pressable>
      </View>

      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.gallerySortRow} style={styles.gallerySortScroll}>
        {GALLERY_SORTS.map((s) => (
          <Pressable
            key={s.key}
            onPress={() => setSortKey(s.key)}
            accessibilityRole="button"
            accessibilityState={{ selected: s.key === sortKey }}
            style={[styles.gallerySortChip, s.key === sortKey && styles.gallerySortChipOn]}
          >
            <Text style={[styles.gallerySortChipText, s.key === sortKey && styles.gallerySortChipTextOn]}>{s.label}</Text>
          </Pressable>
        ))}
        {filterActiveCount ? (
          <Pressable onPress={onClearFilter} hitSlop={6} style={styles.gallerySortChip}>
            <Text style={styles.galleryClear}>Clear filters</Text>
          </Pressable>
        ) : null}
      </ScrollView>

      {visible.length === 0 ? (
        <ContentState title={total === 0 ? 'Your dives, in pictures' : 'No photos match these filters'} body={total === 0 ? 'Match photos from your camera roll to see where and when each moment happened.' : 'Clear the filters to see all your linked dive photos.'} action={total === 0 ? 'Match photos to dives' : 'Clear filters'} onAction={total === 0 ? onImport : onClearFilter} />
      ) : (
        <>
          <View style={styles.galleryZoomHint}>
            <Text style={styles.galleryZoomHintText}>Pinch to resize</Text>
            <Text style={styles.galleryZoomHintText}>{columnCount} across</Text>
          </View>
          <View
            {...pinchResponder.panHandlers}
            onLayout={(event) => {
              setGridWidth(event.nativeEvent.layout.width);
              setGridTop(event.nativeEvent.layout.y);
            }}
            style={[styles.galleryGrid, { gap: GALLERY_GRID_GAP }]}
          >
            {/* Rows above the window. Height minus one gap: the grid's own gap
                is added after it. */}
            {rowWindow.startRow > 0 ? (
              <View style={{ height: rowWindow.startRow * rowHeight - GALLERY_GRID_GAP, width: '100%' }} />
            ) : null}
            {visible.slice(rowWindow.startRow * columnCount, rowWindow.endRow * columnCount).map((photo, offset) => {
              const i = rowWindow.startRow * columnCount + offset;
              const row = diveById.get(photo.diveId);
              return (
                <Pressable
                  key={photo.id + '#' + i}
                  onPress={() => setViewerIndex(i)}
                  accessibilityRole="button"
                  accessibilityLabel={`Photo from ${row?.siteName || 'a dive'}`}
                  style={[styles.galleryTile, { width: tile, height: tile }]}
                >
                  <Image source={{ uri: photo.uri }} style={styles.galleryThumb} />
                  <View style={styles.galleryTileTag}>
                    <Text numberOfLines={1} style={styles.galleryTileText}>
                      {row?.siteName || (row ? formatDate(row.startTime) : 'Dive')}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
            {/* Rows below the window. */}
            {rowWindow.endRow < totalRows ? (
              <View style={{ height: (totalRows - rowWindow.endRow) * rowHeight - GALLERY_GRID_GAP, width: '100%' }} />
            ) : null}
          </View>
        </>
      )}

      {viewerIndex != null && visible[viewerIndex] ? (
        <PhotoViewerModal
          photos={visible}
          signedIn={signedIn}
          index={Math.min(viewerIndex, visible.length - 1)}
          onIndex={setViewerIndex}
          onClose={() => { setSharePhoto(null); setViewerIndex(null); }}
          onShare={setSharePhoto}
          overlay={sharePhoto ? (
            <GalleryPhotoShareOverlay
              getDive={getDive}
              onClose={() => setSharePhoto(null)}
              photo={sharePhoto}
              units={units}
            />
          ) : null}
          renderMeta={(photo) => (
            <GalleryPhotoMeta
              photo={photo}
              row={diveById.get(photo.diveId)}
              getDive={getDive}
              units={units}
              onOpenDive={() => { setViewerIndex(null); onOpenDive(photo.diveId, photo.id); }}
            />
          )}
        />
      ) : null}
    </>
  );
}

export default function DiveLogScreen({ account = null, appSettings = {}, onChangeSettings = () => {}, onBack, onOpenSettings = () => {}, initialDiveId = null, initialAction = null, initialFolder = null, signedIn = false }) {
  const insets = useSafeAreaInsets();
  const {
    loaded, rows, stats, trends, deletedCount, computerPriority, setComputerRank, folders, knownComputerKeys, pendingProposals,
    getDive, addDive, updateDive, attachPhotosToDive, removePhotoFromDive, replacePhotoOnDive, loadGalleryPhotos, deleteDive, deleteDives, bulkEditDives, importComputerLogs, finishImport, getLocationSuggestions, resolveLocationSuggestion, resolveProposal, previewClockFix, setCorrectClock, clearProposals,
    recheckDuplicates, mergeDivesManual, splitDiveRecord, purgeDeletedDownloads, eraseAllDiveData, dumpDiagnostic,
    runHealthCheck, repairHealthProblems,
    getSnapshots, restoreBackup,
  } = useDiveLog();
  const [rechecking, setRechecking] = useState(false);
  const [locationSuggestionQueue, setLocationSuggestionQueue] = useState([]);
  const locationAlertOpenRef = useRef(false);
  const deferLocationSuggestionsRef = useRef(false);
  const reviewTokenRef = useRef(null);
  const reviewRunningRef = useRef(false);
  const [reviewRetry, setReviewRetry] = useState(0);

  const enqueueLocationSuggestions = useCallback(async ({ recheckSites = false } = {}) => {
    // Background delivery can be paused by iOS while the phone is stationary.
    // A fresh foreground point at download time gives the correlator a reliable
    // site/marina breadcrumb without widening its one-hour safety window.
    if (appSettings.locationLoggingEnabled) await captureCurrentLocationBreadcrumb();
    // Includes dive-site links for dives that already have coordinates, which need no phone location.
    const suggestions = await getLocationSuggestions({ recheckSites });
    if (suggestions.length) setLocationSuggestionQueue(suggestions);
    else if (!appSettings.locationLoggingEnabled) {
      Alert.alert('Phone location logging is off', 'Enable location logging in Settings → Location to record locations for future dives.');
    } else {
      const evidence = await getLocationRecordingSummary();
      Alert.alert('No location to link',
        (evidence.lastRecordedAt
          ? `Latest saved phone location: ${new Date(evidence.lastRecordedAt).toLocaleString()}. No additional site matches or unhandled breadcrumbs within one hour of a dive window were found.`
          : 'No phone locations have been recorded. A past dive location cannot be recovered from the phone’s current location.')
        + (!evidence.running || evidence.permission !== 'granted'
          ? '\nCheck Settings → Location and allow “Always” location access.' : ''));
    }
  }, [appSettings.locationLoggingEnabled, getLocationSuggestions]);

  useEffect(() => {
    const suggestion = locationSuggestionQueue[0];
    if (!suggestion || locationAlertOpenRef.current) return;
    locationAlertOpenRef.current = true;
    const minutes = Math.round(suggestion.distanceMs / 60000);
    const timing = suggestion.distanceMs === 0
      ? 'during the dive window'
      : `${minutes} ${minutes === 1 ? 'minute' : 'minutes'} from the dive`;
    const finish = async (accept, site = null) => {
      try {
        await resolveLocationSuggestion(suggestion, accept, site);
      } catch (error) {
        Alert.alert('Could not link location', error?.message || 'The phone location was not saved.');
      } finally {
        locationAlertOpenRef.current = false;
        setLocationSuggestionQueue((current) => current.filter((item) => item.id !== suggestion.id));
      }
    };
    const match = suggestion.match;
    if (match) {
      // A dive site at this spot: link the dive to it (counted on the atlas), with the evidence spelled out.
      const distance = (meters) => (meters == null ? '' : meters < 1000 ? `${meters} m` : `${(meters / 1000).toFixed(1)} km`);
      const where = [match.site.name, match.site.area].filter(Boolean).join(' · ');
      const why = match.reason === 'planned'
        ? `Your planned dive for this day${match.distanceMeters != null ? ` (phone ${distance(match.distanceMeters)} away)` : ''}.`
        : match.reason === 'territory'
          ? `Suggested from the nearest site's inferred area (${distance(match.distanceMeters)} from its map pin). Nearby site areas meet between their pins; this is an estimate to review.`
          : `Your ${suggestion.type === 'location' ? 'phone was' : 'dive is'} ${distance(match.distanceMeters)} from this site${suggestion.type === 'location' ? `, ${timing}` : ''}.`;
      const proof = suggestion.logged && suggestion.type === 'location' && match.reason !== 'territory' ? '\nDive computer + phone location: this will count as a verified dive.' : '';
      const short = (name) => (name.length > 32 ? `${name.slice(0, 31)}…` : name);
      Alert.alert(
        suggestion.type === 'site' ? 'Link this dive to a site?' : 'Is this where you dived?',
        `${suggestion.siteName || formatDate(suggestion.diveStartTime) || 'Downloaded dive'}\n\n${where}\n${why}${proof}`,
        [
          { text: 'Skip', style: 'cancel', onPress: () => finish(false) },
          ...(suggestion.type === 'location' ? [{ text: 'Link location only', onPress: () => finish(true, null) }] : []),
          ...(match.alternatives || []).map((alternative) => ({ text: `${short(alternative.site.name)} instead`, onPress: () => finish(true, alternative) })),
          { text: `Link to ${short(match.site.name)}`, onPress: () => finish(true, match) },
        ],
      );
      return;
    }
    Alert.alert(
      'Link phone location to this dive?',
      `${suggestion.siteName || suggestion.nearbySiteName || formatDate(suggestion.diveStartTime) || 'Downloaded dive'}\n`
        + (suggestion.nearbySiteName && !suggestion.siteName
          ? `Nearby site: ${suggestion.nearbySiteName}${suggestion.nearbySiteDistanceMeters != null ? ` (${suggestion.nearbySiteDistanceMeters} m away)` : ''}\n`
          : '')
        + `${suggestion.latitude.toFixed(5)}, ${suggestion.longitude.toFixed(5)} · recorded ${timing}`,
      [
        { text: 'Skip', style: 'cancel', onPress: () => finish(false) },
        { text: 'Link location', onPress: () => finish(true) },
      ],
    );
  }, [locationSuggestionQueue, resolveLocationSuggestion]);

  // The dive-computer transfer runs in a module-level singleton, so it survives
  // leaving this screen. Each time a download settles (here, or in the
  // background) pull the new dives into the index and re-run cross-computer
  // reconciliation — split-dive detection, clock-offset merges, "Recorded by".
  // Edge-triggered: one run per settle, and again on remount if a background
  // download finished while this screen was gone.
  const download = useDiveComputerDownload();
  const handledDownloadRef = useRef(null);
  useEffect(() => {
    if (!loaded) return;
    const s = download.status;
    if (['downloading', 'connecting', 'scanning'].includes(s)) {
      handledDownloadRef.current = null;
      return;
    }
    if (reviewRunningRef.current) return;
    reviewRunningRef.current = true;
    (async () => {
      try {
        const pendingReview = await hasPendingReview();
        if (!pendingReview) return;
        if (handledDownloadRef.current === pendingReview) return;
        await finishImport();
        const result = await recheckDuplicates();
        handledDownloadRef.current = pendingReview;
        if (result.proposals > 0) {
          reviewTokenRef.current = pendingReview;
          deferLocationSuggestionsRef.current = true;
        } else {
          await enqueueLocationSuggestions();
          await clearPendingReview(pendingReview);
        }
      } catch (e) {
        handledDownloadRef.current = null;
        if (typeof __DEV__ !== 'undefined' && __DEV__) console.log('[dive-log] post-download reconcile failed:', e?.message);
        Alert.alert('Dive review could not finish', e?.message || 'Your downloaded dives are saved. Please retry the review.', [
          { text: 'Later', style: 'cancel' },
          { text: 'Retry', onPress: () => setReviewRetry((value) => value + 1) },
        ]);
      } finally {
        reviewRunningRef.current = false;
      }
    })();
  }, [loaded, download.status, finishImport, recheckDuplicates, enqueueLocationSuggestions, reviewRetry]);

  const units = useMemo(() => ({
    depthUnit: appSettings.depthUnit === 'm' ? 'm' : 'ft',
    pressureUnit: appSettings.pressureUnit === 'bar' ? 'bar' : 'psi',
    temperatureUnit: appSettings.temperatureUnit === 'C' ? 'C' : 'F',
    gasVolumeUnit: appSettings.gasVolumeUnit === 'L' ? 'L' : 'ft³',
  }), [appSettings.depthUnit, appSettings.pressureUnit, appSettings.temperatureUnit, appSettings.gasVolumeUnit]);
  const chartColors = appSettings.profileColors || DEFAULT_PROFILE_COLORS;
  const lineWidth = appSettings.profileLineWidth || 2.75;
  // Everything the interactive profile lets the diver choose, as one object.
  // Saved in app settings so the inline and full-screen charts always agree.
  const profilePrefs = useMemo(() => ({
    ...DEFAULT_PROFILE_DISPLAY,
    ...appSettings.profileDisplay,
    lineWidth,
    photoMode: appSettings.profilePhotoMode || 'previews',
  }), [appSettings.profileDisplay, appSettings.profilePhotoMode, lineWidth]);
  const changeProfilePrefs = useCallback((patch) => onChangeSettings((current) => {
    const { lineWidth: nextLineWidth, photoMode: nextPhotoMode, ...display } = patch;
    return {
      ...current,
      ...(nextLineWidth !== undefined ? { profileLineWidth: nextLineWidth } : {}),
      ...(nextPhotoMode !== undefined ? { profilePhotoMode: nextPhotoMode } : {}),
      profileDisplay: { ...current.profileDisplay, ...display },
    };
  }), [onChangeSettings]);

  const libdcVersion = useMemo(() => getLibdivecomputerVersion(), []);

  const [view, setView] = useState(initialDiveId ? 'detail' : 'list');
  const [folderKey, setFolderKey] = useState(null);
  const [selectedId, setSelectedId] = useState(initialDiveId);
  const [selectedTripId, setSelectedTripId] = useState(null);
  const [detailReturnView, setDetailReturnView] = useState(null);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  const [photoImportReview, setPhotoImportReview] = useState(null);
  const [photoImportSaving, setPhotoImportSaving] = useState(false);
  const [photoLinkProgress, setPhotoLinkProgress] = useState(null);
  const [photoScanning, setPhotoScanning] = useState(null);
  const [photoRepairing, setPhotoRepairing] = useState(false);
  const [galleryReloadKey, setGalleryReloadKey] = useState(0);
  const [bulkEditOpen, setBulkEditOpen] = useState(false);
  const [bulkSaving, setBulkSaving] = useState(false);

  const activeFolder = useMemo(
    () => folders.find((f) => f.key === folderKey) || null,
    [folders, folderKey],
  );
  const [tripNames, setTripNames] = useState(null);
  useEffect(() => {
    let active = true;
    async function loadNames() {
      const keys = (await AsyncStorage.getAllKeys()).filter(key => key.startsWith(TRIP_NAME_PREFIX));
      const pairs = keys.length ? await AsyncStorage.multiGet(keys) : [];
      if (active) setTripNames(Object.fromEntries(pairs));
    }
    loadNames().catch(() => Alert.alert('Could not load saved trip names', 'Reopen the logbook to retry.'));
    return () => { active = false; };
  }, []);
  const trips = useMemo(() => deriveDiveTrips(rows, undefined, tripDestination).map(trip => {
    // Anchor an override to a dive so importing another day preserves the name.
    const anchor = trip.rows.find(row => tripNames?.[TRIP_NAME_PREFIX + row.id]) || trip.rows[trip.rows.length - 1];
    const nameKey = TRIP_NAME_PREFIX + anchor.id;
    return { ...trip, nameKey, suggestedName: trip.name, name: tripNames?.[nameKey] || trip.name };
  }), [rows, tripNames]);
  const renameTrip = async (trip, name) => {
    if (name) await AsyncStorage.setItem(trip.nameKey, name);
    else await AsyncStorage.removeItem(trip.nameKey);
    setTripNames(current => ({ ...current, [trip.nameKey]: name }));
  };
  const selectedTrip = useMemo(
    () => trips.find((trip) => trip.id === selectedTripId) || null,
    [selectedTripId, trips],
  );
  // One ScrollView hosts the logbook's lightweight routes. Keep an independent
  // offset per route so a newly opened trip/detail starts at zero while Back can
  // restore the list the diver was browsing instead of leaking one page's
  // scroll position into another.
  const contentScrollRef = useRef(null);
  const scrollOffsetsRef = useRef(new Map());
  const scrollRouteKey = view === 'trip'
    ? `trip:${selectedTripId || ''}`
    : view === 'detail'
      ? `detail:${selectedId || ''}`
      : view === 'list'
        ? `list:${folderKey || 'home'}`
        : view;
  const activeScrollRouteRef = useRef(scrollRouteKey);
  useEffect(() => {
    activeScrollRouteRef.current = scrollRouteKey;
    const frame = requestAnimationFrame(() => {
      contentScrollRef.current?.scrollTo({
        y: scrollOffsetsRef.current.get(scrollRouteKey) || 0,
        animated: false,
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [scrollRouteKey]);
  // The gallery follows the scroll to decide which photos to load. A ref with
  // listeners rather than state, so scrolling doesn't re-render this screen.
  const galleryScrollRef = useRef({ y: 0, viewport: 0, listeners: new Set() });
  const notifyGalleryScroll = () => galleryScrollRef.current.listeners.forEach((listener) => listener());
  const rememberScrollOffset = useCallback((event) => {
    scrollOffsetsRef.current.set(activeScrollRouteRef.current, event.nativeEvent.contentOffset.y);
    galleryScrollRef.current.y = event.nativeEvent.contentOffset.y;
    notifyGalleryScroll();
  }, []);
  const rememberScrollViewport = useCallback((event) => {
    galleryScrollRef.current.viewport = event.nativeEvent.layout.height;
    notifyGalleryScroll();
  }, []);
  const [filter, setFilter] = useState(DEFAULT_DIVE_FILTER);
  const [filterOpen, setFilterOpen] = useState(false);
  // What is in the search box, as typed. The filter keeps a trimmed copy;
  // feeding that back into the box would swallow every space as it is typed.
  const [searchText, setSearchText] = useState('');
  const applyFilter = useCallback((patch) => {
    setFilter((current) => sanitizeDiveFilter({ ...current, ...patch }));
  }, []);
  const changeSearchText = useCallback((text) => {
    setSearchText(text);
    applyFilter({ text });
  }, [applyFilter]);
  const clearFilter = useCallback(() => {
    setSearchText('');
    setFilter(DEFAULT_DIVE_FILTER);
  }, []);

  const { setSort, sort } = useDiveListSort();

  const folderRows = activeFolder ? activeFolder.rows : rows;
  const listRows = useMemo(
    () => sortDiveRows(filterDiveRows(folderRows, filter), sort),
    [folderRows, filter, sort],
  );
  const activeFilterCount = useMemo(() => countActiveFilters(filter), [filter]);
  // The folder grid is a browsing view; a search in progress means the user is
  // looking for one dive, so drop straight to the matching list.
  const showFolderGrid = loaded && rows.length > 0 && !activeFolder && !activeFilterCount;

  const exitSelect = useCallback(() => {
    setSelectMode(false);
    setSelectedIds(new Set());
  }, []);

  // Leaving the list, or switching folders, drops any in-progress selection.
  useEffect(() => { exitSelect(); }, [view, folderKey, exitSelect]);

  // Surface the post-download match review once the panel closes; leave it when
  // every proposal has been resolved.
  useEffect(() => {
    if (pendingProposals.length && download.status !== 'downloading' && view !== 'review') setView('review');
    else if (view === 'review' && !pendingProposals.length) setView('list');
  }, [view, pendingProposals.length, download.status]);

  useEffect(() => {
    if (pendingProposals.length || !deferLocationSuggestionsRef.current) return;
    deferLocationSuggestionsRef.current = false;
    enqueueLocationSuggestions().then(async () => {
      await clearPendingReview(reviewTokenRef.current);
      reviewTokenRef.current = null;
    }).catch((error) => {
      if (typeof __DEV__ !== 'undefined' && __DEV__) console.log('[location-log] suggestion scan failed:', error?.message);
    });
  }, [pendingProposals.length, enqueueLocationSuggestions]);

  const toggleSelected = useCallback((id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  const enterSelect = useCallback((id) => {
    setSelectMode(true);
    setSelectedIds(new Set(id ? [id] : []));
  }, []);

  const visibleIds = useMemo(() => listRows.map((r) => r.id), [listRows]);
  const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id));

  const toggleSelectAll = useCallback(() => {
    setSelectedIds(allSelected ? new Set() : new Set(visibleIds));
  }, [allSelected, visibleIds]);

  const handleDeleteSelected = useCallback(() => {
    const ids = [...selectedIds];
    if (!ids.length) return;
    Alert.alert(
      `Delete ${ids.length} ${ids.length === 1 ? 'dive' : 'dives'}?`,
      'This removes them from your logbook on this device.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => { await deleteDives(ids); exitSelect(); },
        },
      ],
    );
  }, [deleteDives, exitSelect, selectedIds]);

  const handleMergeSelected = useCallback(() => {
    const ids = [...selectedIds];
    if (ids.length < 2) return;
    Alert.alert(
      `Merge ${ids.length} dives into one?`,
      'Use this when these are really one dive recorded more than once. The computer logs stay; the dive counts once.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Merge', onPress: async () => { await mergeDivesManual(ids); exitSelect(); } },
      ],
    );
  }, [exitSelect, mergeDivesManual, selectedIds]);

  const handleBulkEdit = useCallback(async ({ fields, values }) => {
    const ids = [...selectedIds];
    const set = new Set(fields);
    const buildPatch = (dive) => {
      const patch = {};
      if (set.has('selectedSite') || set.has('siteName') || set.has('location') || set.has('country')) {
        patch.site = { ...(set.has('selectedSite') ? values.selectedSite : dive.site) };
        if (set.has('siteName')) patch.site.name = values.siteName.trim();
        if (set.has('location')) patch.site.location = values.location.trim();
        if (set.has('country')) patch.site.country = values.country.trim();
        patch.site = editedDiveSite(patch.site, set.has('selectedSite') ? values.selectedSite : dive.site);
      }
      if (set.has('operator')) patch.operator = values.operator.trim();
      if (set.has('waterType')) patch.water = { ...dive.water, type: values.waterType, typeConfirmed: Boolean(values.waterType) };
      if (set.has('suit')) patch.gear = { ...dive.gear, exposureSuit: values.suit.trim() };
      if (set.has('buddies')) {
        patch.buddies = values.buddies.split(',').map((s) => s.trim()).filter(Boolean);
      }
      if (set.has('tag')) {
        const tag = values.tag.trim();
        if (tag) patch.tags = Array.from(new Set([...(dive.tags || []), tag]));
      }
      if (set.has('shift')) {
        const minutes = parseInt(values.shift, 10);
        if (Number.isFinite(minutes) && minutes !== 0) patch.startTime = shiftIso(dive.startTime, minutes);
      }
      return patch;
    };
    setBulkSaving(true);
    try {
      const n = await bulkEditDives(ids, buildPatch);
      setBulkEditOpen(false);
      exitSelect();
      setGalleryReloadKey((k) => k + 1);
      Alert.alert('Dives updated', `${n} ${n === 1 ? 'dive was' : 'dives were'} updated.`);
    } catch (error) {
      Alert.alert('Could not update dives', error?.message || 'The batch edit failed.');
    } finally {
      setBulkSaving(false);
    }
  }, [bulkEditDives, exitSelect, selectedIds]);

  const beginPhotoImport = useCallback(async () => {
    // Paint the waiting state *before* presenting the native picker. The picker
    // covers our app while it is open, then reveals this already-mounted
    // overlay while iCloud/original-asset work finishes and matching begins.
    setPhotoScanning({ phase: 'choosing', count: 0 });
    try {
      // Keep web's picker call in the original user gesture; browsers may block
      // it after an async pause. Native needs a moment for the overlay to paint.
      if (Platform.OS !== 'web') await new Promise((resolve) => setTimeout(resolve, 64));
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        Alert.alert('Photo access needed', 'Enable photo library access for DMZ Scuba in device settings to match photos with dives.');
        return;
      }
      const picked = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsMultipleSelection: true,
        orderedSelection: true,
        selectionLimit: 0,
        exif: true,
        quality: 1,
      });
      if (picked.canceled || !picked.assets?.length) return;

      setPhotoScanning({ phase: 'processing', count: picked.assets.length });
      // Let the revealed overlay update with the selected count before doing
      // synchronous timestamp matching over a potentially large batch.
      await new Promise((resolve) => setTimeout(resolve, 64));
      const linkedPhotos = await loadGalleryPhotos();
      const deduped = dedupePhotoAssets(picked.assets, linkedPhotos);
      const items = [];
      for (let index = 0; index < deduped.assets.length; index += 1) {
        const asset = deduped.assets[index];
        const capturedAt = photoCapturedAt(asset);
        const match = capturedAt ? findDivePhotoMatches(asset, rows, capturedAt)[0] || null : null;
        items.push({
          id: asset.assetId || asset.uri || 'selected-photo-' + index,
          asset,
          capturedAt,
          match,
        });
        // Yield every few photos so the thread never locks up on a big batch.
        if (index % 6 === 5) await new Promise((resolve) => setTimeout(resolve, 0));
      }
      setPhotoImportReview({ items, skippedCount: deduped.skipped });
    } catch (error) {
      Alert.alert('Could not read photos', error?.message || 'The selected photos could not be prepared for matching.');
    } finally {
      setPhotoScanning(null);
    }
  }, [loadGalleryPhotos, rows]);

  const reassignPhotoMatch = useCallback((itemId, match) => {
    setPhotoImportReview((prev) => (prev ? {
      items: prev.items.map((item) => (item.id === itemId ? { ...item, match } : item)),
    } : prev));
  }, []);

  const confirmPhotoImport = useCallback(async () => {
    if (!photoImportReview || photoImportSaving) return;
    const plan = buildPhotoImportPlan(photoImportReview.items);
    const total = plan.reduce((sum, group) => sum + group.photos.length, 0);
    setPhotoImportSaving(true);
    setPhotoLinkProgress({ total, done: 0 });
    try {
      let done = 0;
      for (const { diveId, photos } of plan) {
        // A picker URI may point to the OS cache or the camera roll. Copy each
        // confirmed photo before saving its link, so a later cache eviction or
        // photo-library permission change cannot turn this into a blank tile.
        const durablePhotos = [];
        for (const photo of photos) {
          // Keep the loop sequential: large camera images otherwise cause a
          // temporary memory/disk spike on phones with many selected photos.
          // eslint-disable-next-line no-await-in-loop
          durablePhotos.push(await persistDivePhoto(photo));
        }
        await attachPhotosToDive(diveId, durablePhotos);
        done += photos.length;
        setPhotoLinkProgress({ total, done });
      }
      setPhotoImportReview(null);
      setGalleryReloadKey((k) => k + 1);
      Alert.alert('Photos linked', total + (total === 1 ? ' photo was added to its dive.' : ' photos were added to their dives.'));
    } catch (error) {
      Alert.alert('Could not link photos', error?.message || 'The selected photos could not be added to the logbook.');
    } finally {
      setPhotoImportSaving(false);
      setPhotoLinkProgress(null);
    }
  }, [attachPhotosToDive, photoImportReview, photoImportSaving]);

  const recoverMissingPhotoLinks = useCallback(async () => {
    if (photoRepairing) return;
    const linkedPhotos = await loadGalleryPhotos();
    const legacyPhotos = linkedPhotos.filter((photo) => !isManagedDivePhotoUri(photo.uri));
    if (!legacyPhotos.length) return;
    let permission = null;
    const resolveAssetInfo = async (assetId) => {
      if (!permission) permission = await MediaLibrary.requestPermissionsAsync(false, ['photo']);
      if (!permission.granted) throw new Error('Photo library access was not granted.');
      return MediaLibrary.getAssetInfoAsync(assetId);
    };
    setPhotoRepairing(true);
    try {
      let recovered = 0;
      let unavailable = 0;
      for (const photo of legacyPhotos) {
        try {
          // eslint-disable-next-line no-await-in-loop
          const durablePhoto = await repairDivePhoto(photo, resolveAssetInfo);
          // eslint-disable-next-line no-await-in-loop
          await replacePhotoOnDive(photo.diveId, photo.id, durablePhoto);
          recovered += 1;
        } catch {
          unavailable += 1;
        }
      }
      setGalleryReloadKey((key) => key + 1);
      Alert.alert(
        recovered ? 'Photo links recovered' : 'No photos could be recovered',
        `${recovered} ${recovered === 1 ? 'photo was' : 'photos were'} copied into DMZ Scuba’s on-device storage.`
          + (unavailable ? ` ${unavailable} ${unavailable === 1 ? 'photo could' : 'photos could'} not be found in the photo library; re-link ${unavailable === 1 ? 'it' : 'them'} manually if the original still exists.` : ''),
      );
    } finally {
      setPhotoRepairing(false);
    }
  }, [loadGalleryPhotos, photoRepairing, replacePhotoOnDive]);

  const chooseExportFormat = useCallback((ids = null) => {
    const count = ids?.length || rows.length;
    const title = `Export ${count === rows.length && !ids ? 'all dives' : `${count} ${count === 1 ? 'dive' : 'dives'}`}`;
    const openFormatMenu = (detail) => Alert.alert(title, detail === 'full'
      ? 'Full detail includes every computer log and profile sample. Full CSV uses one row per sample.'
      : 'Summary includes dive-level fields and keeps the file small.', [
      { text: 'Cancel', style: 'cancel' },
      ...['json', 'csv', 'uddf'].map((kind) => ({
        text: kind === 'json' ? 'JSON backup' : kind.toUpperCase(),
        onPress: async () => {
          try { await shareLogbookExport(kind, ids, detail); }
          catch (error) { Alert.alert('Export failed', error?.message || 'The export could not be shared.'); }
        },
      })),
    ]);
    Alert.alert(title, 'Choose how much data to include.', [
      { text: 'Summary', onPress: () => openFormatMenu('summary') },
      { text: 'Full detail', onPress: () => openFormatMenu('full') },
      { text: 'Cancel', style: 'cancel' },
    ]);
  }, [rows.length]);

  const [record, setRecord] = useState(null);   // the Dive
  const [logs, setLogs] = useState([]);          // its attached ComputerLogs
  const [shownLogId, setShownLogId] = useState(null); // user tapped a computer in "Recorded by"
  const [form, setForm] = useState(null);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  // The log whose data the detail view shows: the user's pick, else the
  // highest-ranked computer, else the record's stored primary / longest.
  const primaryLog = useMemo(() => {
    if (shownLogId) {
      const picked = logs.find((l) => l.id === shownLogId);
      if (picked) return picked;
    }
    const rank = (dk) => {
      const i = computerPriority.indexOf(dk);
      return i === -1 ? 999 : i;
    };
    return [...logs].sort((a, b) => (
      rank(a.deviceKey) - rank(b.deviceKey) || (b.durationSeconds || 0) - (a.durationSeconds || 0)
    ))[0]
      || logs.find((l) => l.id === record?.primaryLogId)
      || null;
  }, [logs, record, shownLogId, computerPriority]);

  useEffect(() => {
    if (view !== 'detail' || !selectedId) return;
    let active = true;
    setRecord(null);
    setLogs([]);
    setShownLogId(null);
    getDive(selectedId).then((bundle) => {
      if (!active) return;
      setRecord(bundle?.dive || null);
      setLogs(bundle?.logs || []);
    });
    return () => { active = false; };
  }, [getDive, selectedId, view]);

  const openList = useCallback(() => {
    setView('list');
    setSelectedId(null);
    setDetailReturnView(null);
    setRecord(null);
    setLogs([]);
    setForm(null);
    setFormError('');
  }, []);

  // The photo a dive was opened from (gallery), so its pin starts out shown.
  const [focusPhotoId, setFocusPhotoId] = useState(null);
  const openDetail = useCallback((id, returnView = null, photoId = null) => {
    setFocusPhotoId(photoId);
    setSelectedId(id);
    setDetailReturnView(returnView);
    setView('detail');
  }, []);

  const openTrip = useCallback((id) => {
    setSelectedTripId(id);
    setView('trip');
  }, []);

  const openNew = useCallback(() => {
    setForm(blankForm());
    setRecord(null);
    setLogs([]);
    setSelectedId(null);
    setFormError('');
    setView('edit');
  }, []);

  // Opened from a shortcut (Home): go straight to logging a dive or downloading from a computer.
  useEffect(() => {
    if (initialAction === 'new') openNew();
    else if (initialAction === 'download') setView('download');
    else if (initialAction === 'folder' && initialFolder) setFolderKey(initialFolder);
  }, [initialAction, initialFolder, openNew]);

  const openEdit = useCallback(() => {
    if (!record) return;
    setForm(recordToForm(record, units));
    setFormError('');
    setView('edit');
  }, [record, units]);

  const handleBack = useCallback(() => {
    if (view === 'list' && selectMode) { exitSelect(); return; }
    if (view === 'edit') {
      if (selectedId) { setView('detail'); setForm(null); setFormError(''); }
      else openList();
      return;
    }
    if (view === 'detail' && initialDiveId && selectedId === initialDiveId) { onBack?.(); return; }
    if (view === 'detail' && detailReturnView === 'trip' && selectedTrip) {
      setSelectedId(null); setDetailReturnView(null); setView('trip'); return;
    }
    if (view === 'trip') { setView('trips'); return; }
    if (view === 'detail' || view === 'download' || view === 'stats' || view === 'gallery' || view === 'trips') { openList(); return; }
    if (view === 'review') { clearProposals(); openList(); return; }
    if (view === 'list' && activeFolder) { setFolderKey(null); return; }
    onBack?.();
  }, [activeFolder, clearProposals, detailReturnView, exitSelect, initialDiveId, onBack, openList, selectMode, selectedId, selectedTrip, view]);

  const handleSave = useCallback(async () => {
    if (!form) return;
    const partial = formToRecordPartial(form, units);
    const candidate = selectedId && record
      ? normalizeDive({ ...record, ...partial, id: record.id, createdAt: record.createdAt })
      : createDive(partial);
    const error = validateDiveRecord(candidate);
    if (error) { setFormError(error); return; }

    setSaving(true);
    try {
      const saved = selectedId ? await updateDive(selectedId, partial) : await addDive(partial);
      const bundle = await getDive(saved.id);
      setRecord(bundle?.dive || saved);
      setLogs(bundle?.logs || []);
      setSelectedId(saved.id);
      setForm(null);
      setFormError('');
      setView('detail');
    } finally {
      setSaving(false);
    }
  }, [addDive, form, getDive, record, selectedId, units, updateDive]);

  const handleDelete = useCallback(() => {
    if (!selectedId) return;
    Alert.alert('Delete this dive?', 'This removes the dive from your logbook on this device.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => { await deleteDive(selectedId); openList(); },
      },
    ]);
  }, [deleteDive, openList, selectedId]);

  const handleRemovePhoto = useCallback(async (photo) => {
    if (!record || !photo) return;
    try {
      const saved = await removePhotoFromDive(record.id, photo.id);
      if (saved) setRecord(saved);
      setGalleryReloadKey((k) => k + 1);
    } catch (error) {
      Alert.alert('Could not remove photo', error?.message || 'The photo link could not be removed.');
    }
  }, [record, removePhotoFromDive]);

  const handleFixClock = useCallback(async (log) => {
    if (!record || !log) return;
    try {
      const preview = await previewClockFix(record.id, log.id);
      if (!preview) return;
      const name = computerName(log);
      const shift = formatClockShift(preview.shiftMinutes);
      const newStart = new Date(Date.parse(record.startTime) + preview.shiftMinutes * 60000);
      const others = preview.sharedDiveIds.filter((id) => id !== record.id);
      const apply = async (ids) => {
        try {
          await setCorrectClock(ids, preview.device);
          const bundle = await getDive(record.id);
          if (bundle) {
            setRecord(bundle.dive);
            setLogs(bundle.logs);
            // The edit form has its own copy of the date and time; bring just
            // those in line, or saving the form would put the old start back.
            // Anything else already typed into the form is kept.
            const fresh = recordToForm(bundle.dive, units);
            setForm((current) => (current ? { ...current, date: fresh.date, time: fresh.time } : current));
          }
          setGalleryReloadKey((k) => k + 1);
        } catch (error) {
          Alert.alert('Could not change the clock', error?.message || 'Nothing was changed.');
        }
      };
      const buttons = [{ text: 'Cancel', style: 'cancel' }];
      if (others.length) {
        buttons.push({ text: `All ${others.length + 1} dives with this mix-up`, onPress: () => apply([record.id, ...others]) });
      }
      buttons.push({ text: others.length ? 'This dive only' : 'Use this clock', onPress: () => apply([record.id]) });
      Alert.alert(
        `Use the ${name}’s clock?`,
        `The ${name} goes back to its own recorded time, and the other computer moves ${shift} so they stay lined up. `
          + `This dive’s start time becomes ${formatDate(newStart.toISOString())} · ${formatTimeOfDay(newStart.toISOString())}.`
          + (others.length
            ? `\n\nThe same clock choice was applied to ${others.length} other ${others.length === 1 ? 'dive' : 'dives'} with these computers — usually the rest of that trip.`
            : '')
          + '\n\nA backup is saved first.',
        buttons,
      );
    } catch (error) {
      Alert.alert('Could not check the clocks', error?.message || 'Nothing was changed.');
    }
  }, [getDive, previewClockFix, record, setCorrectClock, units]);

  const handleSplit = useCallback(() => {
    if (!selectedId || logs.length < 2) return;
    Alert.alert(
      'Split this dive by computer?',
      'Use this when the attached computer logs are not the same physical dive. They will stay separate during future duplicate checks.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Split — not the same dive', onPress: async () => { await splitDiveRecord(selectedId); openList(); } },
      ],
    );
  }, [logs.length, openList, selectedId, splitDiveRecord]);

  const headerTitle = view === 'edit'
    ? (selectedId ? 'Edit dive' : 'Log a dive')
    : view === 'detail'
      ? 'Dive details'
      : view === 'download'
        ? 'Dive computer'
        : view === 'review'
          ? 'Review matches'
          : view === 'stats'
            ? 'Stats'
            : view === 'trips'
              ? 'Trips'
              : view === 'trip'
                ? (selectedTrip?.name || 'Trip')
            : view === 'gallery'
              ? 'Dive photos'
              : (view === 'list' && activeFolder ? activeFolder.label : 'Dive Log');

  const canSelect = view === 'list' && loaded && !showFolderGrid && listRows.length > 0;
  const headerAction = selectMode
    ? <SecondaryButton label="Done" onPress={exitSelect} style={styles.headerButton} />
    : canSelect
      ? <SecondaryButton label="Select" onPress={() => enterSelect(null)} style={styles.headerButton} />
      : undefined;

  return (
    <View style={styles.screen}>
      <ScreenHeader eyebrow="DMZ SCUBA TOOLS" title={headerTitle} onBack={handleBack} action={headerAction} />
      {selectMode ? (
        <View style={styles.selectionDock}>
          <SelectionBar
            count={selectedIds.size}
            total={listRows.length}
            allSelected={allSelected}
            onToggleAll={toggleSelectAll}
            onDelete={handleDeleteSelected}
            onMerge={handleMergeSelected}
            onEdit={() => setBulkEditOpen(true)}
            onExport={() => chooseExportFormat([...selectedIds])}
          />
        </View>
      ) : null}
      <ScrollView
        ref={contentScrollRef}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.content, { paddingBottom: Math.max(insets.bottom, 16) + 32 }]}
        onLayout={rememberScrollViewport}
        onScroll={rememberScrollOffset}
        scrollEventThrottle={16}
        showsVerticalScrollIndicator={false}
      >
        {view !== 'download' && (download.status === 'downloading' || download.status === 'connecting') ? (
          <Pressable style={styles.dlBanner} onPress={() => setView('download')}>
            <View style={styles.dlBannerDot} />
            <Text style={styles.dlBannerText} numberOfLines={1}>
              {download.status === 'connecting'
                ? `Connecting to ${download.connectedDevice?.name || 'dive computer'}…`
                : `Downloading${download.connectedDevice ? ` from ${download.connectedDevice.name}` : ''}`
                  + (download.summary ? ` · ${download.summary.downloaded} read, ${download.summary.saved} new` : '…')}
            </Text>
            <Text style={styles.dlBannerCta}>View</Text>
          </Pressable>
        ) : null}

        {view === 'list' && loaded ? <SecondaryButton label="Review dive site matches"
          onPress={() => enqueueLocationSuggestions({ recheckSites: true })} /> : null}

        {view === 'list' && appSettings.locationLoggingEnabled ? (
          <Pressable style={styles.locationBanner} onPress={onOpenSettings}>
            <View style={styles.locationBannerDot} />
            <Text style={styles.locationBannerText} numberOfLines={1}>
              Logging location in the background to suggest dive site matches
            </Text>
            <Text style={styles.locationBannerCta}>Settings</Text>
          </Pressable>
        ) : null}

        {loaded && !selectMode && (view === 'list' || view === 'trips' || view === 'gallery' || view === 'stats') ? (
          <LogbookViewTabs
            active={view === 'trips' ? 'trips' : view === 'gallery' ? 'gallery' : view === 'stats' ? 'stats' : 'dives'}
            onChange={(next) => {
              if (next === 'dives') openList();
              else setView(next);
            }}
          />
        ) : null}

        {view === 'list' && (
          <>
            {!loaded ? (
              <ContentState busy title="Opening your logbook" body="Loading your dives and totals." />
            ) : showFolderGrid ? (
              <>
                <StatSummaryCard stats={stats} units={units} onPress={() => setView('stats')} />

                <AddDivesActions
                  available={Boolean(libdcVersion)}
                  computer={folders.find((f) => f.kind === 'computer') || null}
                  onDownload={() => setView('download')}
                  onManual={openNew}
                  style={styles.gridPrimary}
                />

                <GroupedSection title="YOUR DIVES">
                  {folders.filter((f) => f.kind === 'all').map((folder, i, arr) => (
                    <FolderCard
                      key={folder.key}
                      folder={folder}
                      onPress={() => setFolderKey(folder.key)}
                      last={i === arr.length - 1}
                    />
                  ))}
                </GroupedSection>

                {folders.some((f) => f.kind === 'computer') ? (
                  <GroupedSection title="BY COMPUTER">
                    {folders.filter((f) => f.kind === 'computer').map((folder, i, arr) => (
                      <FolderCard
                        key={folder.key}
                        folder={folder}
                        onPress={() => setFolderKey(folder.key)}
                        onSetRank={setComputerRank}
                        last={i === arr.length - 1}
                      />
                    ))}
                  </GroupedSection>
                ) : null}

                {folders.some((f) => f.kind === 'manual') && folders.some((f) => f.kind === 'computer') ? (
                  <GroupedSection title="MANUAL ENTRIES">
                    {folders.filter((f) => f.kind === 'manual').map((folder, i, arr) => (
                      <FolderCard
                        key={folder.key}
                        folder={folder}
                        onPress={() => setFolderKey(folder.key)}
                        last={i === arr.length - 1}
                      />
                    ))}
                  </GroupedSection>
                ) : null}

                <LogbookQuickActions onMatchPhotos={beginPhotoImport} />
              </>
            ) : (
              <>
                <View style={styles.listHead}>
                  <View style={styles.listHeadCopy}>
                    <Text style={styles.listHeadEyebrow} numberOfLines={1}>
                      {(activeFolder?.kind === 'computer' ? 'COMPUTER DIVES' : activeFolder?.kind === 'manual' ? 'MANUAL DIVES' : 'DIVE HISTORY')}
                      {`  ·  ${listRows.length} ${listRows.length === 1 ? 'dive' : 'dives'}`}
                    </Text>
                    <Text style={styles.listHeadTitle} numberOfLines={1}>{activeFolder?.label || 'All dives'}</Text>
                    {activeFolder?.sublabel ? <Text style={styles.listHeadSerial}>{activeFolder.sublabel}</Text> : null}
                  </View>
                  {!selectMode && rows.length ? (
                    <Pressable accessibilityRole="button" accessibilityLabel="Export all dives" onPress={() => chooseExportFormat()} hitSlop={8}>
                      <Text style={styles.listHeadAction}>Export</Text>
                    </Pressable>
                  ) : null}
                </View>
                {!selectMode ? (
                  <View style={styles.toolbar}>
                    <TextInput
                      accessibilityLabel="Search dives"
                      autoCapitalize="none"
                      autoCorrect={false}
                      clearButtonMode="while-editing"
                      onChangeText={changeSearchText}
                      placeholder="Search site, buddy, tag, notes, date"
                      placeholderTextColor={colors.faint}
                      returnKeyType="search"
                      style={styles.searchInput}
                      value={searchText}
                    />
                    <View style={styles.toolbarActions}>
                      <Pressable
                        accessibilityLabel="Filter dives"
                        accessibilityRole="button"
                        onPress={() => setFilterOpen(true)}
                        style={[styles.toolbarButton, activeFilterCount > 0 && styles.toolbarButtonOn]}
                      >
                        <Text style={[styles.toolbarButtonText, activeFilterCount > 0 && styles.toolbarButtonTextOn]}>
                          {activeFilterCount > 0 ? `Filters · ${activeFilterCount}` : 'Filter'}
                        </Text>
                      </Pressable>
                      <Pressable
                        accessibilityLabel={`Sorted by ${describeDiveSort(sort)}. Change sorting.`}
                        accessibilityRole="button"
                        onPress={() => setFilterOpen(true)}
                        style={styles.toolbarButton}
                      >
                        <Text numberOfLines={1} style={styles.toolbarButtonText}>{describeDiveSort(sort)}</Text>
                      </Pressable>
                    </View>
                  </View>
                ) : null}
                {!selectMode && activeFilterCount ? (
                  <Text style={styles.filterNote}>{`${listRows.length} of ${folderRows.length} shown`}</Text>
                ) : null}
                {listRows.length === 0 ? (
                  <Card style={styles.emptyCard}>
                    <Text style={styles.emptyTitle}>
                      {activeFilterCount ? 'No dives match' : 'No dives logged yet'}
                    </Text>
                    <Text style={styles.emptyBody}>
                      {activeFilterCount
                        ? `${folderRows.length} ${folderRows.length === 1 ? 'dive is' : 'dives are'} hidden by the filters you've set.`
                        : (libdcVersion ? 'Download your dives from your dive computer — or log one by hand — to start building your history and totals.' : 'Add your first dive to start building your history and totals.')}
                    </Text>
                    {activeFilterCount ? (
                      <SecondaryButton label="Clear filters" onPress={clearFilter} style={styles.clearFiltersButton} />
                    ) : null}
                  </Card>
                ) : (
                  <View style={styles.diveList}>
                    {listRows.map((row, index) => {
                      const month = diveMonthLabel(row.startTime);
                      const previousMonth = diveMonthLabel(listRows[index - 1]?.startTime);
                      const showMonth = sort.key === 'date' && month && month !== previousMonth;
                      return (
                        <Fragment key={row.id}>
                          {showMonth ? <Text style={[styles.monthDivider, index === 0 && styles.monthDividerFirst]}>{month}</Text> : null}
                          <DiveListCard
                            row={row}
                            units={units}
                            selectable={selectMode}
                            selected={selectedIds.has(row.id)}
                            last={index === listRows.length - 1}
                            onPress={() => (selectMode ? toggleSelected(row.id) : openDetail(row.id))}
                            onLongPress={() => (selectMode ? toggleSelected(row.id) : enterSelect(row.id))}
                          />
                        </Fragment>
                      );
                    })}
                  </View>
                )}
                {!selectMode ? (
                  <AddDivesActions
                    available={Boolean(libdcVersion)}
                    computer={activeFolder?.kind === 'computer' ? activeFolder : folders.find((f) => f.kind === 'computer') || null}
                    onDownload={() => setView('download')}
                    onManual={openNew}
                    style={styles.primaryCta}
                  />
                ) : null}
              </>
            )}
          </>
        )}

        {photoImportReview ? (
          <BatchPhotoReviewModal
            review={photoImportReview}
            dives={rows}
            units={units}
            saving={photoImportSaving}
            progress={photoLinkProgress}
            onCancel={() => setPhotoImportReview(null)}
            onConfirm={confirmPhotoImport}
            onReassign={reassignPhotoMatch}
          />
        ) : null}

        {bulkEditOpen ? (
          <BulkEditSheet
            count={selectedIds.size}
            saving={bulkSaving}
            onCancel={() => setBulkEditOpen(false)}
            onApply={handleBulkEdit}
          />
        ) : null}

        {filterOpen ? (
          <DiveFilterSheet
            filter={filter}
            matchCount={listRows.length}
            onChange={applyFilter}
            onClear={clearFilter}
            onClose={() => setFilterOpen(false)}
            onSortChange={setSort}
            sort={sort}
            units={units}
          />
        ) : null}

        {view === 'download' && (
          <DiveComputerDownloadPanel onClose={() => setView('list')} />
        )}

        {view === 'gallery' && (
          <PhotoGalleryView
            signedIn={signedIn}
            key={galleryReloadKey}
            rows={rows}
            filter={filter}
            filterActiveCount={activeFilterCount}
            onOpenFilter={() => setFilterOpen(true)}
            onClearFilter={clearFilter}
            loadGalleryPhotos={loadGalleryPhotos}
            getDive={getDive}
            units={units}
            onOpenDive={(id, photoId) => openDetail(id, null, photoId)}
            onImport={beginPhotoImport}
            onRepair={recoverMissingPhotoLinks}
            repairing={photoRepairing}
            scrollState={galleryScrollRef.current}
          />
        )}

        {view === 'trips' && (
          <TripListView trips={trips} units={units} onOpen={openTrip} />
        )}

        {view === 'trip' && (
          <TripDetailView renameTrip={renameTrip} namesLoaded={tripNames !== null}
            allRows={rows}
            manualBaseline={appSettings.diveBaseline}
            trip={selectedTrip}
            units={units}
            getDive={getDive}
            onOpenDive={(id) => openDetail(id, 'trip')}
          />
        )}

        {view === 'review' && (
          <MatchReview
            proposals={pendingProposals}
            onResolve={async (...args) => {
              try { await resolveProposal(...args); }
              catch (error) { Alert.alert('Could not resolve these dives', error?.message || 'Please retry.'); }
            }}
            onDone={() => { reviewTokenRef.current = null; clearProposals(); setView('list'); }}
          />
        )}

        {view === 'stats' && (
          <StatsView
            trends={trends}
            stats={stats}
            units={units}
            rechecking={rechecking}
            deletedCount={deletedCount}
            onPurge={() => {
              Alert.alert(
                `Purge ${deletedCount} deleted ${deletedCount === 1 ? 'dive' : 'dives'}?`,
                'A recently merged dive may leave one empty hidden record here. Purge removes hidden records and clears the per-computer sync markers so deleted downloads can be imported again.',
                [
                  { text: 'Cancel', style: 'cancel' },
                  { text: 'Purge', style: 'destructive', onPress: async () => { const n = await purgeDeletedDownloads(); Alert.alert('Purged', `Removed ${n} ${n === 1 ? 'dive' : 'dives'}.`); } },
                ],
              );
            }}
            onDiagnostic={async () => {
              try {
                const text = await dumpDiagnostic();
                await Share.share({ message: text });
              } catch (e) {
                Alert.alert('Diagnostic failed', e?.message || 'Could not build the report.');
              }
            }}
            onHealthCheck={async () => {
              try {
                const result = await runHealthCheck();
                const report = result.ok
                  ? 'Dive logbook health check: OK\nNo relationship or index problems found.'
                  : `Dive logbook health check: ${result.problems.length} problem(s)\n\n${result.problems.map((p) => `${p.code}${p.diveId ? ` dive=${p.diveId}` : ''}${p.logId ? ` log=${p.logId}` : ''}: ${p.detail}`).join('\n')}`;
                await Share.share({ message: report });
                if (!result.ok) {
                  Alert.alert('Logbook problems found', `${result.problems.length} problem(s) found. Repair the mechanically-fixable issues now?`, [
                    { text: 'Not now', style: 'cancel' },
                    { text: 'Repair', onPress: async () => {
                      const repaired = await repairHealthProblems();
                      Alert.alert(repaired.ok ? 'Repair complete' : 'Repair incomplete', repaired.ok
                        ? `Applied ${repaired.repaired} repair action(s).`
                        : `${repaired.problems.length} problem(s) still need attention.`);
                    } },
                  ]);
                }
              } catch (e) {
                Alert.alert('Health check failed', e?.message || 'Could not inspect the logbook.');
              }
            }}
            onRestoreBackup={async () => {
              try {
                const snapshots = await getSnapshots();
                if (!snapshots.length) {
                  Alert.alert('No backups yet', 'Backups are created automatically before purging or combining more than two dives.');
                  return;
                }
                Alert.alert('Restore a logbook backup', 'Choose a backup. Your current logbook records will be replaced.', [
                  ...snapshots.map((snapshot) => ({
                    text: `${new Date(snapshot.createdAt).toLocaleString()} · ${snapshot.keyCount} keys`,
                    onPress: () => Alert.alert('Restore this backup?', 'This replaces the current dives, logs, index, and sync metadata.', [
                      { text: 'Cancel', style: 'cancel' },
                      { text: 'Restore', style: 'destructive', onPress: async () => {
                        await restoreBackup(snapshot.id);
                        Alert.alert('Backup restored', 'The logbook was restored successfully.');
                      } },
                    ]),
                  })),
                  { text: 'Cancel', style: 'cancel' },
                ]);
              } catch (e) {
                Alert.alert('Restore failed', e?.message || 'Could not restore the backup.');
              }
            }}
            onEraseAll={() => {
              Alert.alert(
                'Erase the entire logbook?',
                'Deletes every dive, computer log, and sync marker on this device — including the v1 backup. Cannot be undone.',
                [
                  { text: 'Cancel', style: 'cancel' },
                  { text: 'Erase everything', style: 'destructive', onPress: async () => { await eraseAllDiveData(); setView('list'); } },
                ],
              );
            }}
            onRecheck={async () => {
              setRechecking(true);
              try {
                const { proposals, fused, autoMerged } = await recheckDuplicates({ reconsiderSeparations: true });
                if (proposals > 0) {
                  setView('review');
                } else {
                  const did = (fused || 0) + (autoMerged || 0);
                  Alert.alert(
                    did ? 'Merged' : 'No duplicates found',
                    did
                      ? `Combined ${did} ${did === 1 ? 'dive' : 'dives'} recorded by more than one computer. Nothing left to review.`
                      : 'Every dive looks unique.',
                  );
                }
              } finally {
                setRechecking(false);
              }
            }}
          />
        )}

        {view === 'detail' && (
          record ? (
            <>
              <DiveDetail {...{ appSettings, account, onOpenSettings }} signedIn={signedIn} dive={record} logs={logs} primaryLog={primaryLog} units={units} onShowLog={setShownLogId} onRemovePhoto={handleRemovePhoto} chartColors={chartColors} focusPhotoId={focusPhotoId} profilePrefs={profilePrefs} onProfilePrefsChange={changeProfilePrefs} />
              <View style={styles.detailActions}>
                <SecondaryButton label="Edit" onPress={openEdit} style={styles.detailActionButton} />
                <SecondaryButton label="Export" onPress={() => chooseExportFormat([record.id])} style={styles.detailActionButton} />
                {logs.length > 1 ? <SecondaryButton label="Split — not the same dive" onPress={handleSplit} style={styles.detailActionButton} /> : null}
                <SecondaryButton label="Delete" onPress={handleDelete} style={styles.detailActionButton} />
              </View>
            </>
          ) : (
            <ContentState busy title="Opening this dive" body="Loading its profile, photos and notes." />
          )
        )}

        {view === 'edit' && form && (
          <>
            <DiveEditForm form={form} units={units} onChange={setForm} error={formError} />
            {selectedId && logs.length > 1 && logs.some((log) => log.timeCorrectionMinutes) ? (
              <DetailCard title="Computer clocks" defaultExpanded>
                <ClockReferencePicker logs={logs} onFixClock={handleFixClock} />
              </DetailCard>
            ) : null}
            <PrimaryButton label={saving ? 'Saving…' : 'Save dive'} onPress={handleSave} disabled={saving} style={styles.primaryCta} />
            <SecondaryButton label="Cancel" onPress={handleBack} style={styles.cancelButton} />
          </>
        )}
      </ScrollView>

      {/* A plain overlay, not a <Modal>: presenting a native modal in the same
          beat the image picker is dismissing hangs the app on iOS. */}
      {photoScanning ? (
        <View style={styles.photoScanOverlay} pointerEvents="auto">
          <View style={styles.photoScanCard}>
            <ActivityIndicator size="large" color={colors.cyan} />
            <Text style={styles.photoScanText}>
              {photoScanning.phase === 'choosing'
                ? 'Loading photos…'
                : photoScanning.count > 0
                ? `Reading ${photoScanning.count} ${photoScanning.count === 1 ? 'photo' : 'photos'}…`
                : 'Reading photos…'}
            </Text>
            {photoScanning.phase === 'choosing' ? null : (
              <Text style={styles.photoScanHint}>Preparing originals and matching capture times to your dives</Text>
            )}
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  photoReviewBackdrop: { backgroundColor: 'rgba(0,0,0,0.7)', flex: 1, justifyContent: 'flex-end' },
  photoReviewSheet: { backgroundColor: colors.background, borderColor: colors.lineStrong, borderTopLeftRadius: 22, borderTopRightRadius: 22, borderWidth: 1, maxHeight: '85%', padding: spacing.lg },
  photoReviewTitle: { color: colors.text, fontSize: 22, fontWeight: '900' },
  photoReviewSummary: { color: colors.cyan, fontSize: 14, fontWeight: '800', marginTop: 6 },
  photoReviewPrivacy: { color: colors.muted, fontSize: 12, lineHeight: 18, marginTop: 8 },
  photoReviewList: { marginVertical: 14 },
  photoReviewListContent: { paddingBottom: 4 },
  photoReviewRow: { alignItems: 'center', flexDirection: 'row', gap: 12, paddingVertical: 10 },
  photoReviewDivider: { borderTopColor: colors.line, borderTopWidth: StyleSheet.hairlineWidth },
  photoReviewThumb: { backgroundColor: colors.surface, borderRadius: 10, height: 62, width: 62 },
  photoReviewCopy: { flex: 1 },
  photoReviewName: { color: colors.text, fontSize: 14, fontWeight: '800' },
  photoReviewMeta: { color: colors.muted, fontSize: 11, marginTop: 3 },
  photoReviewMatched: { color: colors.cyan, fontSize: 11, fontWeight: '700', marginTop: 4 },
  photoReviewUnmatched: { color: colors.faint, fontSize: 11, marginTop: 4 },
  photoReviewChange: { color: colors.cyan, fontSize: 12, fontWeight: '800' },
  bulkRow: { borderTopColor: colors.line, borderTopWidth: StyleSheet.hairlineWidth, paddingVertical: 10 },
  bulkToggle: { alignItems: 'center', flexDirection: 'row', gap: 10 },
  bulkCheck: { alignItems: 'center', borderColor: colors.lineStrong, borderRadius: 6, borderWidth: 1.5, height: 22, justifyContent: 'center', width: 22 },
  bulkCheckOn: { backgroundColor: colors.cyan, borderColor: colors.cyan },
  bulkCheckMark: { color: colors.background, fontSize: 13, fontWeight: '900' },
  bulkRowLabel: { color: colors.text, fontSize: 14, fontWeight: '700' },
  bulkRowBody: { marginTop: 8, paddingLeft: 32 },
  bulkChips: { flexDirection: 'row', gap: 8 },
  bulkChip: { backgroundColor: colors.surface, borderColor: colors.line, borderRadius: radii.sm, borderWidth: 1, paddingHorizontal: 16, paddingVertical: 8 },
  bulkChipOn: { backgroundColor: 'rgba(112,221,246,0.16)', borderColor: colors.cyan },
  bulkChipText: { color: colors.muted, fontSize: 13, fontWeight: '700' },
  bulkChipTextOn: { color: colors.cyan },
  photoReviewAction: { marginTop: 8 },
  photoAssignRow: { minHeight: 52 },
  photoAssignActive: { backgroundColor: colors.surface, borderRadius: 10 },
  photoAssignCheck: { color: colors.cyan, fontSize: 16, fontWeight: '900' },
  photoAssignClear: { color: colors.faint, fontSize: 14, fontWeight: '700' },
  photoScanOverlay: { alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.55)', bottom: 0, justifyContent: 'center', left: 0, position: 'absolute', right: 0, top: 0, zIndex: 20 },
  photoScanCard: { alignItems: 'center', backgroundColor: colors.background, borderColor: colors.lineStrong, borderRadius: 18, borderWidth: 1, gap: 10, paddingHorizontal: 32, paddingVertical: 28 },
  photoScanText: { color: colors.text, fontSize: 15, fontWeight: '800', marginTop: 4 },
  photoScanHint: { color: colors.muted, fontSize: 12 },
  photoProgress: { alignItems: 'center', gap: 8, paddingHorizontal: spacing.lg, paddingVertical: 40 },
  photoProgressTitle: { color: colors.text, fontSize: 17, fontWeight: '800', marginTop: 6 },
  photoProgressMeta: { color: colors.cyan, fontSize: 14, fontWeight: '800' },
  photoProgressHint: { color: colors.muted, fontSize: 12, textAlign: 'center' },
  photoViewerBackdrop: { backgroundColor: 'rgba(0,0,0,0.94)', flex: 1 },
  photoViewerBar: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: spacing.lg, paddingTop: spacing.lg },
  photoViewerCount: { color: 'rgba(255,255,255,0.7)', fontSize: 13, fontWeight: '700' },
  photoViewerClose: { color: colors.cyan, fontSize: 15, fontWeight: '800' },
  photoViewerDone: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' },
  photoViewerPager: { flex: 1, minHeight: 100 },
  photoViewerFooter: { flexGrow: 0, maxHeight: '50%' },
  photoViewerPage: { alignItems: 'center', height: '100%', justifyContent: 'center' },
  photoViewerImage: { height: '100%', width: '100%' },
  photoViewerStatus: { alignItems: 'center', backgroundColor: 'rgba(4,18,27,0.92)', borderRadius: 16, gap: 10, left: spacing.xl, padding: spacing.lg, position: 'absolute', right: spacing.xl },
  photoViewerErrorTitle: { color: colors.text, fontSize: 17, fontWeight: '900' },
  photoViewerStatusText: { color: colors.muted, fontSize: 13, lineHeight: 19, textAlign: 'center' },
  photoViewerRetry: { alignSelf: 'stretch', marginTop: 4 },
  photoViewerActions: {
    alignItems: 'center',
    backgroundColor: 'rgba(5,11,20,0.92)',
    borderTopColor: colors.line,
    borderTopWidth: StyleSheet.hairlineWidth,
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
  },
  photoViewerShareButton: { alignSelf: 'stretch' },
  photoViewerRemove: { minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.md, paddingVertical: spacing.xs },
  photoViewerRemoveText: { color: colors.danger, fontSize: 12, fontWeight: '700' },
  photoViewerMeta: { gap: 4, paddingHorizontal: spacing.lg, paddingTop: spacing.md },
  galleryShareLoading: {
    alignItems: 'center',
    backgroundColor: 'rgba(2,6,11,0.94)',
    bottom: 0,
    justifyContent: 'center',
    left: 0,
    padding: spacing.xl,
    position: 'absolute',
    right: 0,
    top: 0,
    zIndex: 30,
  },
  galleryShareLoadingCard: {
    alignItems: 'center',
    backgroundColor: colors.backgroundRaised,
    borderColor: colors.lineStrong,
    borderRadius: radii.lg,
    borderWidth: 1,
    gap: spacing.md,
    maxWidth: 360,
    padding: spacing.xl,
    width: '100%',
  },
  galleryImport: { marginBottom: 14 },
  galleryBar: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between' },
  gallerySummary: { color: colors.text, fontSize: 13, fontWeight: '800' },
  galleryFilterBtn: { borderColor: colors.line, borderRadius: radii.sm, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 6 },
  galleryFilterBtnOn: { backgroundColor: 'rgba(112,221,246,0.16)', borderColor: colors.cyan },
  galleryFilterText: { color: colors.muted, fontSize: 13, fontWeight: '800' },
  galleryFilterTextOn: { color: colors.cyan },
  gallerySortScroll: { flexGrow: 0, marginTop: 10 },
  gallerySortRow: { alignItems: 'center', gap: 8, paddingRight: 12 },
  gallerySortChip: { backgroundColor: colors.surface, borderColor: colors.line, borderRadius: radii.pill, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 7 },
  gallerySortChipOn: { backgroundColor: 'rgba(112,221,246,0.16)', borderColor: colors.cyan },
  gallerySortChipText: { color: colors.muted, fontSize: 12, fontWeight: '700' },
  gallerySortChipTextOn: { color: colors.cyan },
  galleryClear: { color: colors.faint, fontSize: 12, fontWeight: '700' },
  galleryZoomHint: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 10 },
  galleryZoomHintText: { color: colors.faint, fontSize: 10, fontWeight: '700' },
  galleryGrid: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 6 },
  galleryTile: { borderRadius: 10, overflow: 'hidden' },
  galleryThumb: { backgroundColor: colors.surface, height: '100%', width: '100%' },
  galleryTileTag: { backgroundColor: 'rgba(0,0,0,0.5)', bottom: 0, left: 0, paddingHorizontal: 4, paddingVertical: 2, position: 'absolute', right: 0 },
  galleryTileText: { color: '#fff', fontSize: 9, fontWeight: '700' },
  galleryMetaPrimary: { color: colors.cyan, fontSize: 13, fontWeight: '800' },
  galleryMetaSecondary: { color: 'rgba(255,255,255,0.7)', fontSize: 12 },
  galleryMetaButton: { alignSelf: 'flex-start', marginTop: 3, paddingVertical: 5 },
  galleryMetaButtonText: { color: colors.cyan, fontSize: 12, fontWeight: '800' },
  photoStrip: { gap: 10, paddingVertical: 4 },
  divePhotoWrap: { borderRadius: 12, overflow: 'hidden' },
  divePhoto: { borderRadius: 12, height: 140, width: 140 },
  divePhotoExpand: { backgroundColor: 'rgba(0,0,0,0.45)', borderRadius: 10, bottom: 6, paddingHorizontal: 5, paddingVertical: 1, position: 'absolute', right: 6 },
  divePhotoExpandIcon: { color: '#fff', fontSize: 13, fontWeight: '900' },
  divePhotoHint: { color: colors.faint, fontSize: 11, marginTop: 8 },
  screen: { backgroundColor: colors.background, flex: 1 },
  content: { paddingHorizontal: spacing.lg, paddingTop: spacing.lg },
  title: { color: colors.text, fontSize: 29, fontWeight: '900', letterSpacing: -0.7, lineHeight: 33 },
  subtitle: { color: colors.muted, fontSize: 14, lineHeight: 21, marginBottom: spacing.lg, marginTop: 9 },
  muted: { color: colors.muted, fontSize: 13, marginTop: spacing.md },
  headerButton: { minHeight: 40, minWidth: 40, paddingHorizontal: 12, paddingVertical: 8 },

  logbookTabs: {
    backgroundColor: colors.surface, borderColor: colors.line, borderRadius: radii.md, borderWidth: 1,
    flexDirection: 'row', marginBottom: spacing.lg, overflow: 'hidden', padding: 4,
  },
  logbookTabIndicator: { backgroundColor: 'rgba(112,221,246,0.14)', borderRadius: 10, bottom: 4, left: 4, position: 'absolute', top: 4 },
  logbookTab: { alignItems: 'center', borderRadius: 10, flex: 1, minHeight: 38, justifyContent: 'center', paddingHorizontal: 8, zIndex: 1 },
  logbookTabText: { color: colors.faint, fontSize: 13, fontWeight: '800' },
  logbookTabTextOn: { color: colors.cyan },
  statGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 12 },
  statCell: { flexBasis: '30%', flexGrow: 1, minHeight: 70, paddingHorizontal: 9 },
  statNote: { color: colors.muted, fontSize: 12, lineHeight: 17, marginTop: 10 },
  summaryCard: { backgroundColor: '#0B2838', borderColor: 'rgba(112,221,246,.28)', padding: 14 },

  // folder-grid summary spotlight (Home SpotlightCard language)
  spotlight: {
    alignItems: 'center', borderColor: colors.line, borderRadius: radii.lg, borderWidth: 1,
    flexDirection: 'row', marginBottom: spacing.lg, minHeight: 96, overflow: 'hidden', padding: 14,
  },
  spotlightIcon: {
    alignItems: 'center', backgroundColor: 'rgba(112,221,246,0.08)', borderColor: colors.line,
    borderRadius: 14, borderWidth: 1, height: 52, justifyContent: 'center', width: 52,
  },
  spotlightCopy: { flex: 1, paddingHorizontal: 12 },
  spotlightEyebrow: { color: colors.cyan, fontSize: 9, fontWeight: '900', letterSpacing: 1.2 },
  spotlightTitle: { color: colors.text, fontSize: 17, fontWeight: '900', marginTop: 4 },
  spotlightBody: { color: colors.muted, fontSize: 12, lineHeight: 16, marginTop: 4 },
  spotlightArrow: { color: colors.cyan, fontSize: 24, fontWeight: '300' },
  gridPrimary: { marginBottom: spacing.lg },
  downloadHero: { alignItems: 'center', borderRadius: 18, flexDirection: 'row', gap: 12, minHeight: 72, overflow: 'hidden', paddingHorizontal: 14, paddingVertical: 12 },
  downloadHeroPressed: { opacity: 0.85, transform: [{ scale: 0.99 }] },
  downloadHeroIcon: { alignItems: 'center', backgroundColor: 'rgba(5,11,20,0.45)', borderRadius: 14, height: 48, justifyContent: 'center', width: 48 },
  downloadHeroCopy: { flex: 1 },
  downloadHeroTitle: { color: colors.white, fontSize: 16, fontWeight: '800' },
  downloadHeroBody: { color: 'rgba(255,255,255,0.82)', fontSize: 12, marginTop: 3 },
  downloadHeroChevron: { color: colors.white, fontSize: 28, fontWeight: '300', marginTop: -2 },
  manualLink: { alignItems: 'center', borderColor: colors.lineStrong, borderRadius: 14, borderWidth: 1, flexDirection: 'row', gap: 8, justifyContent: 'center', marginTop: 10, minHeight: 46 },
  manualLinkPlus: { color: colors.cyan, fontSize: 20, fontWeight: '500', marginTop: -2 },
  manualLinkText: { color: colors.text, fontSize: 14, fontWeight: '700' },
  rankBadge: { color: colors.cyan, fontSize: 11, fontWeight: '800', letterSpacing: 0.3 },
  trendRow: { alignItems: 'center', borderTopColor: colors.line, borderTopWidth: 1, flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 9 },
  trendLabel: { color: colors.muted, fontSize: 12 },
  trendGood: { color: colors.good, fontSize: 12, fontWeight: '800' },
  trendBad: { color: colors.warning, fontSize: 12, fontWeight: '800' },
  trendFlat: { color: colors.faint, fontSize: 12, fontWeight: '700' },

  tripList: { gap: 10, marginBottom: spacing.lg },
  tripCard: {
    alignItems: 'center', backgroundColor: colors.surface, borderColor: colors.line,
    borderRadius: radii.md, borderWidth: 1, flexDirection: 'row', minHeight: 94,
    paddingHorizontal: 14, paddingVertical: 13,
  },
  tripCardCopy: { flex: 1, minWidth: 0 },
  tripDate: { color: colors.cyan, fontSize: 11, fontWeight: '900', letterSpacing: 0.7, textTransform: 'uppercase' },
  tripName: { color: colors.text, fontSize: 18, fontWeight: '900', marginTop: 5 },
  tripMeta: { color: colors.muted, fontSize: 12, fontWeight: '600', lineHeight: 17, marginTop: 5 },
  tripChevron: { color: colors.cyan, fontSize: 26, fontWeight: '300', marginLeft: 12 },
  tripDetailHead: { marginBottom: spacing.lg },
  tripDetailTitle: { color: colors.text, fontSize: 28, fontWeight: '900', letterSpacing: -0.6, marginTop: 5 },
  tripStatsLoading: { alignItems: 'center', gap: 10, justifyContent: 'center', minHeight: 150 },
  tripStatsLoadingText: { color: colors.muted, fontSize: 12, fontWeight: '700' },
  tripDebriefCard: { marginBottom: spacing.lg, overflow: 'hidden' },
  tripDebriefHead: { alignItems: 'center', borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', gap: 12, paddingBottom: 13 },
  tripDebriefMark: { alignItems: 'center', backgroundColor: 'rgba(112,221,246,0.12)', borderColor: `${colors.cyan}55`, borderRadius: 12, borderWidth: 1, height: 42, justifyContent: 'center', width: 42 },
  tripDebriefMarkText: { color: colors.cyan, fontSize: 10, fontWeight: '900', letterSpacing: 0.8 },
  tripDebriefEvidence: { color: colors.muted, fontSize: 12, lineHeight: 17, marginTop: 3 },
  tripDebriefNote: { color: colors.faint, fontSize: 10, lineHeight: 15, paddingTop: 11 },

  // dive rows — a single clipped surface container, hairline-separated rows
  diveList: {
    backgroundColor: colors.surface, borderColor: colors.line, borderRadius: radii.md,
    borderWidth: 1, marginBottom: spacing.md, overflow: 'hidden',
  },
  diveRow: { alignItems: 'center', flexDirection: 'row', gap: 12, minHeight: 62, paddingHorizontal: 13, paddingVertical: 10 },
  diveRowBorder: { borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth },
  diveRowSelected: { backgroundColor: 'rgba(112,221,246,0.08)' },
  diveRowCopy: { flex: 1, minWidth: 0 },
  diveRowTitle: { color: colors.text, fontSize: 16, fontWeight: '700' },
  diveRowDate: { color: colors.muted, fontSize: 13, marginTop: 4 },
  diveRowMetaLine: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 },
  diveRowMeta: { color: colors.muted, fontSize: 12, fontWeight: '600', flexShrink: 1 },
  diveRowRating: { color: colors.gold, fontSize: 11 },
  diveRowChevron: { color: colors.faint, fontSize: 22, fontWeight: '300' },
  navRowPressed: { backgroundColor: colors.surfaceSoft },
  monthDivider: {
    backgroundColor: 'rgba(3,13,23,0.55)', borderBottomColor: colors.line,
    borderBottomWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line, borderTopWidth: StyleSheet.hairlineWidth,
    color: colors.faint, fontSize: 10, fontWeight: '900', letterSpacing: 1.1,
    paddingHorizontal: 13, paddingVertical: 7, textTransform: 'uppercase',
  },
  monthDividerFirst: { borderTopWidth: 0 },
  pressed: { opacity: 0.6 },

  checkCircle: {
    alignItems: 'center', borderColor: colors.lineStrong, borderRadius: radii.pill, borderWidth: 2,
    height: 24, justifyContent: 'center', width: 24,
  },
  checkCircleOn: { backgroundColor: colors.cyan, borderColor: colors.cyan },
  checkMark: { color: colors.black, fontSize: 14, fontWeight: '900' },

  selectionDock: {
    backgroundColor: colors.background,
    borderBottomColor: colors.line,
    borderBottomWidth: StyleSheet.hairlineWidth,
    paddingBottom: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingTop: 4,
    zIndex: 10,
  },
  selectionBar: { gap: 10, padding: 12 },
  selectionTopRow: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between' },
  selectionCount: { color: colors.text, fontSize: 14, fontWeight: '800' },
  selectionToggleText: { color: colors.cyan, fontSize: 13, fontWeight: '800' },
  selectionActions: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  selectionChip: {
    backgroundColor: 'rgba(112,221,246,0.12)', borderColor: 'rgba(112,221,246,0.4)', borderRadius: radii.sm,
    borderWidth: 1, paddingHorizontal: 14, paddingVertical: 7,
  },
  selectionChipText: { color: colors.cyan, fontSize: 13, fontWeight: '800' },
  selectionDeleteChip: { backgroundColor: 'rgba(255,127,127,0.12)', borderColor: 'rgba(255,127,127,0.4)', marginLeft: 'auto' },
  selectionDeleteOff: { opacity: 0.4 },
  selectionDeleteText: { color: colors.danger, fontSize: 13, fontWeight: '800' },
  selectionDeleteTextOff: { color: colors.muted },
  listHead: { alignItems: 'flex-start', flexDirection: 'row', gap: 12, marginBottom: 12, paddingHorizontal: 2 },
  listHeadCopy: { flex: 1, minWidth: 0 },
  listHeadEyebrow: { color: colors.cyan, fontSize: 10, fontWeight: '900', letterSpacing: 1.1 },
  listHeadTitle: { color: colors.text, fontSize: 20, fontWeight: '900', letterSpacing: -0.3, marginTop: 3 },
  listHeadSerial: { color: colors.faint, fontSize: 11, fontWeight: '700', marginTop: 3 },
  listHeadAction: { color: colors.cyan, fontSize: 12, fontWeight: '800', marginTop: 2 },
  toolbar: { gap: 8, marginBottom: 10 },
  searchInput: {
    backgroundColor: colors.surface,
    borderColor: colors.line,
    borderRadius: radii.sm,
    borderWidth: 1,
    color: colors.text,
    fontSize: 14,
    fontWeight: '600',
    paddingHorizontal: 12,
    paddingVertical: 10,
    width: '100%',
  },
  toolbarActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  toolbarButton: {
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderColor: colors.lineStrong,
    borderRadius: radii.sm,
    borderWidth: 1,
    flex: 1,
    justifyContent: 'center',
    minHeight: 38,
    paddingHorizontal: 13,
    paddingVertical: 8,
  },
  toolbarButtonOn: { backgroundColor: colors.cyan, borderColor: colors.cyan },
  toolbarButtonText: { color: colors.muted, fontSize: 12, fontWeight: '800' },
  toolbarButtonTextOn: { color: colors.black },
  filterNote: { color: colors.faint, fontSize: 11, fontWeight: '700', marginBottom: 10, paddingHorizontal: 3 },
  clearFiltersButton: { marginTop: spacing.md },
  detailHint: { color: colors.faint, fontSize: 11, lineHeight: 16, marginTop: 4 },
  cylinderBlock: { borderTopColor: colors.line, borderTopWidth: StyleSheet.hairlineWidth, marginTop: spacing.md, paddingTop: spacing.md },
  cylinderHeader: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between', marginBottom: spacing.xs },
  cylinderTitle: { color: colors.muted, fontSize: 12, fontWeight: '800', letterSpacing: 0.8, textTransform: 'uppercase' },
  cylinderRemove: { color: colors.danger, fontSize: 12, fontWeight: '800' },
  addCylinder: { marginTop: spacing.md },
  emptyCard: { alignItems: 'center', paddingVertical: 26 },
  emptyTitle: { color: colors.text, fontSize: 16, fontWeight: '800' },
  emptyBody: { color: colors.muted, fontSize: 13, lineHeight: 19, marginTop: 6, textAlign: 'center' },

  primaryCta: { marginTop: 8 },
  dlBanner: {
    alignItems: 'center',
    backgroundColor: 'rgba(112,226,163,0.1)',
    borderColor: 'rgba(112,226,163,0.35)',
    borderRadius: radii.md,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 9,
    marginBottom: 14,
    paddingHorizontal: 13,
    paddingVertical: 10,
  },
  dlBannerDot: { backgroundColor: colors.good, borderRadius: 4, height: 8, width: 8 },
  dlBannerText: { color: colors.text, flex: 1, fontSize: 12, fontWeight: '700' },
  dlBannerCta: { color: colors.good, fontSize: 12, fontWeight: '900' },
  locationBanner: {
    alignItems: 'center',
    backgroundColor: 'rgba(112,221,246,0.08)',
    borderColor: 'rgba(112,221,246,0.3)',
    borderRadius: radii.md,
    borderWidth: 1,
    flexDirection: 'row',
    gap: 9,
    marginBottom: 14,
    paddingHorizontal: 13,
    paddingVertical: 10,
  },
  locationBannerDot: { backgroundColor: colors.cyan, borderRadius: 4, height: 8, width: 8 },
  locationBannerText: { color: colors.muted, flex: 1, fontSize: 12, fontWeight: '700' },
  locationBannerCta: { color: colors.cyan, fontSize: 12, fontWeight: '900' },

  reviewCard: { borderColor: 'rgba(112,221,246,.28)', gap: 4, marginTop: 12 },
  reviewTitle: { color: colors.text, fontSize: 15, fontWeight: '900' },
  reviewBody: { color: colors.muted, fontSize: 13, lineHeight: 19, marginTop: 4 },
  reviewStrong: { color: colors.text, fontWeight: '800' },
  reviewMeta: { color: colors.faint, fontSize: 11, marginTop: 4 },
  reviewWarn: { color: colors.warning, fontSize: 12, fontWeight: '700', lineHeight: 17, marginTop: 8 },
  reviewQuestion: { color: colors.text, fontSize: 12, fontWeight: '800', marginTop: 10 },
  reviewActions: { flexDirection: 'row', gap: 9, marginTop: 8 },
  reviewButton: { flex: 1 },
  reviewSkip: { alignItems: 'center', marginTop: 10 },
  reviewSkipText: { color: colors.cyan, fontSize: 12, fontWeight: '700' },
  engineNote: { color: colors.faint, fontSize: 11, marginTop: 12, textAlign: 'center' },
  cancelButton: { marginTop: 10 },

  detailCard: { paddingTop: 14 },
  detailCardHeader: { alignItems: 'center', flexDirection: 'row', gap: 12, minHeight: 44, justifyContent: 'space-between', marginBottom: 6 },
  detailCardTitle: { color: colors.text, fontSize: 16, fontWeight: '700', flex: 1 },
  detailCardChevron: { color: colors.faint, fontSize: 13, fontWeight: '900' },
  detailSubhead: { color: colors.faint, fontSize: 10, fontWeight: '900', letterSpacing: 0.7, marginTop: 12, textTransform: 'uppercase' },
  detailRow: { borderTopColor: colors.line, borderTopWidth: 1, flexDirection: 'row', gap: 12, justifyContent: 'space-between', paddingVertical: 9 },
  detailRowLabel: { color: colors.muted, fontSize: 13, flex: 1 },
  detailRowValue: { color: colors.text, flex: 1, fontSize: 13, fontWeight: '700', textAlign: 'right' },
  detailNotes: { borderTopColor: colors.line, borderTopWidth: 1, color: colors.text, fontSize: 13, lineHeight: 20, marginTop: 4, paddingTop: 9 },
  detailSource: { color: colors.faint, fontSize: 11, marginBottom: 8, marginTop: 4, textAlign: 'center' },
  detailActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 6 },
  detailActionButton: { flexGrow: 1, minWidth: 100 },
  detailShownFrom: { color: colors.cyan, fontSize: 11, fontWeight: '700', marginBottom: 8 },
  shareButton: { marginBottom: 12 },
  divePoster: { borderRadius: 22, overflow: 'hidden', borderColor: '#285062', borderWidth: 1, marginBottom: 12 },
  posterBar: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 18, paddingTop: 12 },
  posterBadge: { color: '#B0FFF0', fontWeight: '900', letterSpacing: 2, fontSize: 12, backgroundColor: '#061B26DD', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 16, overflow: 'hidden' },
  posterShare: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 22, backgroundColor: '#061B26DD', borderColor: '#FFFFFF44', borderWidth: 1 },
  posterTitle: { color: '#F5FCFF', fontSize: 31, fontWeight: '800', letterSpacing: -0.8, fontVariant: ['tabular-nums'] },
  posterNumbers: { flexDirection: 'row', flexWrap: 'wrap', gap: 16, margin: 19, marginTop: 15, paddingTop: 15, borderTopWidth: 1, borderTopColor: '#285062' },
  diveHero: { backgroundColor: colors.surface, borderColor: colors.line, padding: 18 },
  diveHeroEyebrow: { color: colors.cyan, fontSize: 10, fontWeight: '900', letterSpacing: 1.5, marginBottom: 6 },
  diveHeroTitle: { color: colors.text, fontSize: 25, fontWeight: '900', letterSpacing: -0.5, lineHeight: 29 },
  diveHeroMeta: { color: colors.muted, fontSize: 12, lineHeight: 18, marginTop: 6 },
  profileMetric: { backgroundColor: 'rgba(2,10,18,.52)', borderColor: colors.line, borderRadius: radii.md, borderWidth: 1, flexBasis: '46%', flexGrow: 1, minHeight: 66, paddingHorizontal: 11, paddingVertical: 10 },
  profileMetricLabel: { color: colors.muted, fontSize: 12, fontWeight: '600' },
  profileMetricValue: { fontSize: 16, fontWeight: '900', marginTop: 4 },
  // Two readable columns; tiles wrap as the available width shrinks.
  keyStats: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 12 },
  keyStat: { flexBasis: '46%', minWidth: 120, minHeight: 74 },
  // The per-computer rows override this colour to match their trace; the
  // hand-entered cylinder headings rely on the default.
  airFrom: { color: colors.muted, fontSize: 11, fontWeight: '800', marginTop: 8 },
  logRow: { borderTopColor: colors.line, borderRadius: 8, borderTopWidth: 1, paddingHorizontal: 6, paddingVertical: 9 },
  logRowShown: { backgroundColor: 'rgba(112,221,246,0.07)' },
  logRowMain: { alignItems: 'baseline', flexDirection: 'row', gap: 8, justifyContent: 'space-between' },
  logRowName: { color: colors.text, fontSize: 13, fontWeight: '800' },
  logRowNameShown: { color: colors.cyan },
  logRowSerial: { color: colors.faint, fontSize: 10, fontWeight: '700' },
  logRowMeta: { color: colors.muted, fontSize: 11, marginTop: 3 },
  clockChoices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  clockChoice: {
    borderColor: colors.line,
    borderRadius: radii.pill,
    borderWidth: 1,
    maxWidth: '100%',
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  clockChoiceOn: { backgroundColor: 'rgba(112,221,246,0.14)', borderColor: colors.cyan },
  clockChoiceText: { color: colors.muted, fontSize: 12, fontWeight: '800' },
  clockChoiceTextOn: { color: colors.cyan },


  profileCard: { overflow: 'hidden', paddingTop: 15 },
  profileCardFullscreen: { borderRadius: radii.lg, flex: 1, marginBottom: 0, paddingBottom: 8, paddingHorizontal: 12, paddingTop: 10 },
  profileHeader: { alignItems: 'flex-start', flexDirection: 'row', justifyContent: 'space-between', marginBottom: 8 },
  profileHeaderFullscreen: { alignItems: 'center', marginBottom: 6 },
  profileHeaderDetails: { flex: 1, marginHorizontal: 18, minWidth: 0 },
  profileHeaderActions: { alignItems: 'center', flexDirection: 'row', gap: 10 },
  profileEyebrow: { color: colors.cyan, fontSize: 9, fontWeight: '900', letterSpacing: 1.3 },
  profileTitle: { color: colors.text, fontSize: 17, fontWeight: '900', marginTop: 3 },
  expandButton: { alignItems: 'center', backgroundColor: 'rgba(112,221,246,.1)', borderColor: colors.lineStrong, borderRadius: radii.sm, borderWidth: 1, height: 34, justifyContent: 'center', width: 38 },
  expandIcon: { color: colors.cyan, fontSize: 21, fontWeight: '800', lineHeight: 23 },
  scrubHint: { color: colors.faint, fontSize: 9, marginBottom: 2, marginTop: 6, textAlign: 'center' },
  chartPlot: { marginTop: 4 },
  readout: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 2, marginTop: 2 },
  readoutCell: { backgroundColor: 'rgba(2,10,18,.52)', borderColor: colors.line, borderLeftWidth: 3, borderRadius: radii.sm, borderWidth: 1, paddingHorizontal: 8, paddingVertical: 7 },
  readoutCellFullscreen: { paddingVertical: 5 },
  readoutLabel: { color: colors.faint, fontSize: 8, fontWeight: '900', letterSpacing: 0.7, textTransform: 'uppercase' },
  readoutValue: { color: colors.text, fontSize: 16, fontVariant: ['tabular-nums'], fontWeight: '900', marginTop: 2 },
  readoutValueFullscreen: { fontSize: 14 },
  readoutValueIdle: { color: colors.muted },
  displayPanel: { borderTopColor: colors.line, borderTopWidth: 1, gap: 9, marginTop: 6, paddingTop: 10 },
  displayPanelHeader: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between' },
  displayPanelTitle: { color: colors.faint, fontSize: 8, fontWeight: '900', letterSpacing: 1 },
  displayCustomize: { color: colors.cyan, fontSize: 11, fontWeight: '800' },
  displayChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  displayChip: { alignItems: 'center', backgroundColor: 'rgba(2,10,18,.4)', borderColor: colors.line, borderRadius: radii.pill, borderWidth: 1, flexDirection: 'row', gap: 6, paddingHorizontal: 10, paddingVertical: 6 },
  displayChipOn: { backgroundColor: 'rgba(112,221,246,.1)', borderColor: colors.lineStrong },
  displaySwatch: { borderRadius: 2, height: 3, width: 14 },
  displayChipText: { color: colors.faint, fontSize: 11, fontWeight: '800' },
  displayChipTextOn: { color: colors.text },
  displayStyleRows: { gap: 9 },
  displayRow: { alignItems: 'center', flexDirection: 'row', gap: 10, justifyContent: 'space-between' },
  displayRowLabel: { color: colors.muted, fontSize: 11, fontWeight: '800' },
  displayStripFullscreen: { alignItems: 'center', gap: 8, paddingTop: 4 },
  chartPlotWrap: { position: 'relative' },
  photoPinPreview: { backgroundColor: colors.background, borderColor: colors.white, borderRadius: radii.sm, borderWidth: 2, marginTop: 4, overflow: 'hidden', position: 'absolute' },
  photoPinImage: { height: '100%', width: '100%' },
  photoModeSegments: { borderColor: colors.line, borderRadius: radii.sm, borderWidth: 1, flexDirection: 'row', overflow: 'hidden' },
  photoModeSegment: { paddingHorizontal: 7, paddingVertical: 3 },
  photoModeSegmentOn: { backgroundColor: colors.line },
  photoModeText: { color: colors.faint, fontSize: 10, fontWeight: '700' },
  photoModeTextOn: { color: colors.text },
  chartPlotFullscreen: { alignSelf: 'center' },
  fullscreenProfile: { backgroundColor: colors.background, flex: 1 },
  // No flex here: this is the sole child of a column-direction parent
  // (profileHeaderDetails) with no fixed height. `flex: 1` implies
  // flexBasis: 0%, which made Yoga size this box as if it had no content —
  // its two rows still painted, but overflowed past the (near-zero) box
  // instead of pushing the header taller, landing on top of the overlay
  // toggles rendered right after it. Sizing to content keeps the header
  // (and the space reserved after it) tall enough for both rows.
  fullscreenMeta: { gap: 5, marginVertical: 1, minWidth: 0 },
  fullscreenMetaRow: { alignItems: 'center', flexDirection: 'row', gap: 14, minWidth: 0 },
  fullscreenMetaItem: { minWidth: 0 },
  // Both metadata rows share these column weights so the block reads as a
  // 2x4 table: max depth under date, water temp under start, and so on. The
  // trailing columns carry more weight because site names, gas mixes and
  // computer models are the longest values in the block.
  fullscreenMetaCol1: { flex: 1 },
  fullscreenMetaCol2: { flex: 1 },
  fullscreenMetaCol3: { flex: 1.35 },
  fullscreenMetaCol4: { flex: 1.5 },
  fullscreenMetaLabel: { color: colors.faint, fontSize: 7, fontWeight: '900', letterSpacing: 0.8, marginBottom: 2 },
  fullscreenMetaValue: { color: colors.muted, fontSize: 10, fontWeight: '800' },
  fullscreenClose: { alignItems: 'center', backgroundColor: colors.surfaceSoft, borderColor: colors.lineStrong, borderRadius: radii.pill, borderWidth: 1, height: 36, justifyContent: 'center', width: 36 },
  fullscreenCloseText: { color: colors.text, fontSize: 17, fontWeight: '800' },

  formCard: {},
  formCardTitle: { color: colors.cyan, fontSize: 11, fontWeight: '900', letterSpacing: 1.2, marginBottom: 12, textTransform: 'uppercase' },
  field: { flexGrow: 1, flexBasis: '46%', marginBottom: 12 },
  fieldLabel: { color: colors.muted, fontSize: 11, fontWeight: '800', letterSpacing: 0.4, marginBottom: 6, textTransform: 'uppercase' },
  inputShell: { alignItems: 'center', backgroundColor: colors.backgroundRaised, borderColor: colors.lineStrong, borderRadius: radii.md, borderWidth: 1, flexDirection: 'row', minHeight: 47, paddingHorizontal: 11 },
  input: { color: colors.text, flex: 1, fontSize: 16, fontWeight: '700', paddingVertical: 10 },
  inputPlaceholder: { color: colors.faint },
  inputSuffix: { color: colors.cyan, fontSize: 11, fontWeight: '800', marginLeft: 7 },
  fieldHelper: { color: colors.faint, fontSize: 10, lineHeight: 14, marginTop: 4 },
  twoColumn: { flexDirection: 'row', flexWrap: 'wrap', gap: 9 },
  choiceRow: { gap: 7, paddingBottom: 2 },
  choice: { minHeight: 40, paddingHorizontal: 12, paddingVertical: 8 },
  tagWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  tag: { minHeight: 38, paddingHorizontal: 11, paddingVertical: 7 },
  ratingRow: { flexDirection: 'row', gap: 7 },
  ratingStar: { minHeight: 42, minWidth: 46, paddingHorizontal: 8, paddingVertical: 8 },
});
