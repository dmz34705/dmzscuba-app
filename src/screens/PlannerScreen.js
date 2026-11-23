import { useEffect, useMemo, useState } from 'react';
import { Alert, BackHandler, Linking, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ScreenHeader } from '../components/AppShell';
import { ContentState } from '../components/ScreenLayout';
import useKeyboardOverlap from '../components/useKeyboardOverlap';
import DateField from '../components/DateField';
import { ProgressBar } from '../components/Ui';
import { GEAR_CATEGORIES, checklistEntriesForItem, includedWithSelection, setupProgress, sortGear } from '../features/gearChecklist/model';
import PolicyEditor from '../features/insurance/PolicyEditor';
import { insuranceTypeLabel, policiesForPlan, policyTermForDate, policyTitle, renewalPeriodLabel } from '../features/insurance/model';
import useInsurance from '../features/insurance/useInsurance';
import FlightBookingEditor from '../features/planner/FlightBookingEditor';
import { PolicyCard } from './InsuranceScreen';
import Glyph from '../features/planner/Glyph';
import ImportReviewSheet from '../features/planner/bookingImport/ImportReviewSheet';
import ImportSheet from '../features/planner/bookingImport/ImportSheet';
import { applyImport, planImport } from '../features/planner/bookingImport/planImport';
import PlanEditor from '../features/planner/PlanEditor';
import SegmentEditor from '../features/planner/SegmentEditor';
import { sharePlanPdf } from '../features/planner/sharePlanPdf';
import usePlanner from '../features/planner/usePlanner';
import { buildDiveBrief, diveBriefAssumptionCount } from '../features/diveIntelligence/model';
import DiveBriefEditor from '../features/diveIntelligence/DiveBriefEditor';
import { formatDepth, formatDuration as formatDiveDuration, formatPressure, formatTemperature } from '../lib/diveLog/format';
import { planDives } from '../features/siteDives/siteMatch';
import {
  MIN_CONNECTION_MINUTES, SEGMENT_TYPES, STATUS_LABELS, airportKey, bookingFlights, cardsFor, certLabel, createBookingId, emptyPlan, flightConnections,
  currentTripDay, formatDay, formatDuration, formatRange, formatTime, normalizePlan, normalizeSegment, parseDay, planPhase, planTimeline, planTitle, readinessSummary,
  replaceFlights, sortPlans, suggestedSegmentType, todayString, withPlanPacking,
} from '../features/planner/model';
import { colors, radii, spacing } from '../theme';

const TONES = { danger: colors.danger, warning: colors.warning, info: colors.cyan, good: colors.good };
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

function DateBlock({ date, tone = colors.cyan }) {
  const day = parseDay(date);
  return (
    <View style={[styles.dateBlock, { borderColor: `${tone}55` }]}>
      <Text style={[styles.dateMonth, { color: tone }]}>{day ? MONTHS[day.getUTCMonth()] : '—'}</Text>
      <Text style={styles.dateDay}>{day ? day.getUTCDate() : '?'}</Text>
    </View>
  );
}

function Pill({ label, tone = colors.cyan }) {
  return <View style={[styles.pill, { borderColor: `${tone}66`, backgroundColor: `${tone}14` }]}><Text style={[styles.pillText, { color: tone }]}>{label}</Text></View>;
}

function Section({ title, action, onAction, children }) {
  return (
    <View style={styles.section}>
      <View style={styles.sectionHead}>
        <Text accessibilityRole="header" style={styles.sectionTitle}>{title}</Text>
        {action ? <Pressable accessibilityRole="button" hitSlop={10} onPress={onAction}><Text style={styles.sectionAction}>{action}</Text></Pressable> : null}
      </View>
      {children}
    </View>
  );
}

function Row({ label, value, onPress, last }) {
  if (!value) return null;
  return (
    <Pressable accessibilityRole={onPress ? 'button' : undefined} disabled={!onPress} onPress={onPress} style={({ pressed }) => [styles.row, !last && styles.rowBorder, pressed && styles.rowPressed]}>
      <Text style={styles.rowLabel}>{label}</Text>
      <Text style={[styles.rowValue, onPress && styles.link]} numberOfLines={2}>{value}</Text>
    </Pressable>
  );
}

// --- list -------------------------------------------------------------------
function PlanRow({ plan, alerts, onPress, last, logged = 0 }) {
  const phase = planPhase(plan);
  const summary = readinessSummary(alerts);
  const cancelled = plan.status === 'cancelled';
  const sub = [plan.kind === 'trip' ? formatRange(plan.startDate, plan.endDate) : [formatDay(plan.startDate, { weekday: true }), formatTime(plan.startTime)].filter(Boolean).join(' · '), plan.operator.name].filter(Boolean).join(' · ');
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${planTitle(plan)}, ${sub}`} onPress={onPress} style={({ pressed }) => [styles.planRow, !last && styles.rowBorder, pressed && styles.rowPressed]}>
      <DateBlock date={plan.startDate} tone={cancelled || phase.key === 'past' ? colors.faint : plan.kind === 'trip' ? colors.gold : colors.cyan} />
      <View style={styles.flex}>
        <Text style={[styles.planTitle, cancelled && styles.struck]} numberOfLines={1}>{planTitle(plan)}</Text>
        <Text style={styles.planSub} numberOfLines={1}>{sub}</Text>
        {phase.key !== 'past' && !cancelled ? (
          <View style={styles.planMeta}>
            <Text style={styles.planPhase}>{phase.label}</Text>
            <View style={[styles.dot, { backgroundColor: TONES[summary.tone] }]} />
            <Text style={[styles.planReady, { color: TONES[summary.tone] }]}>{summary.label}</Text>
          </View>
        ) : <Text style={[styles.planPhase, logged && !cancelled ? { color: colors.good } : null]}>{cancelled ? 'Cancelled' : logged ? `Dived ✓ · ${logged} ${logged === 1 ? 'dive' : 'dives'} logged` : phase.label}</Text>}
      </View>
      <Text style={styles.chevron}>›</Text>
    </Pressable>
  );
}

function NextUp({ plan, alerts, onPress }) {
  const phase = planPhase(plan);
  const summary = readinessSummary(alerts);
  const trip = plan.kind === 'trip';
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [pressed && styles.pressed]}>
      <LinearGradient colors={trip ? ['#2A2410', '#0B1C2E'] : ['#0E3550', '#0B1C2E']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.hero}>
        <View style={styles.heroTop}>
          <Text style={[styles.heroEyebrow, { color: trip ? colors.gold : colors.cyan }]}>NEXT UP · {trip ? 'DIVE TRIP' : 'DIVE DAY'}</Text>
          <Text style={styles.heroCountdown}>{phase.label}</Text>
        </View>
        <Text style={styles.heroTitle} numberOfLines={2}>{planTitle(plan)}</Text>
        <Text style={styles.heroSub}>{trip ? formatRange(plan.startDate, plan.endDate) : [formatDay(plan.startDate, { weekday: true, year: true }), formatTime(plan.startTime)].filter(Boolean).join(' · ')}</Text>
        {plan.destination.name && plan.title ? <Text style={styles.heroSub}>{plan.destination.name}</Text> : null}
        <View style={[styles.heroStatus, { borderColor: `${TONES[summary.tone]}55` }]}>
          <View style={[styles.dot, { backgroundColor: TONES[summary.tone] }]} />
          <Text style={[styles.heroStatusLabel, { color: TONES[summary.tone] }]}>{summary.label}</Text>
          <Text style={styles.heroStatusText} numberOfLines={2}>{summary.headline}</Text>
        </View>
      </LinearGradient>
    </Pressable>
  );
}

function KindPicker({ visible, onPick, onClose }) {
  const insets = useSafeAreaInsets();
  const Option = ({ kind, title, body, tone }) => (
    <Pressable accessibilityRole="button" onPress={() => onPick(kind)} style={({ pressed }) => [styles.kindOption, { borderColor: `${tone}55` }, pressed && styles.pressed]}>
      <View style={[styles.kindIcon, { backgroundColor: `${tone}18` }]}><Glyph color={tone} name={kind === 'trip' ? 'flight' : 'diving'} size={22} /></View>
      <View style={styles.flex}><Text style={styles.kindTitle}>{title}</Text><Text style={styles.kindBody}>{body}</Text></View>
    </Pressable>
  );
  return (
    <Modal animationType="fade" onRequestClose={onClose} transparent visible={visible}>
      <Pressable onPress={onClose} style={styles.backdrop}>
        <Pressable onPress={(e) => e.stopPropagation()} style={[styles.pickerSheet, { paddingBottom: insets.bottom + spacing.md }]}>
          <Text style={styles.pickerTitle}>What are you planning?</Text>
          <Option body="A shore dive, a charter or a local boat trip — one day, one plan." kind="day" title="Dive day" tone={colors.cyan} />
          <Option body="Travel, stays and dive days, with timing and paperwork checks." kind="trip" title="Dive trip" tone={colors.gold} />
        </Pressable>
      </Pressable>
    </Modal>
  );
}

// --- plan detail --------------------------------------------------------------
const ACTION_LABELS = { gear: 'Open Gear Locker', setup: 'Choose setup', account: 'Open profile', logbook: 'Open logbook', requirements: 'Edit requirements', insurance: 'Sort out insurance' };

function AlertRow({ alert, onAction, last }) {
  const tone = TONES[alert.tone];
  const label = ACTION_LABELS[alert.action];
  return (
    <View style={[styles.alert, !last && styles.rowBorder]}>
      <View style={[styles.alertBar, { backgroundColor: tone }]} />
      <View style={styles.flex}>
        <Text style={styles.alertTitle}>{alert.title}</Text>
        <Text style={styles.alertDetail}>{alert.detail}</Text>
        {label ? <Pressable accessibilityRole="button" hitSlop={8} onPress={() => onAction(alert.action)}><Text style={[styles.alertAction, { color: tone }]}>{label} ›</Text></Pressable> : null}
      </View>
    </View>
  );
}

function LegRow({ leg, onPress, variant = 'start' }) {
  const type = SEGMENT_TYPES[leg.type];
  const time = variant === 'end' ? formatTime(leg.endTime) : formatTime(leg.startTime);
  const name = leg.title || leg.provider || type.label;
  const car = leg.type === 'car';
  const title = variant === 'continuing' ? `${car ? 'Rental car' : leg.type === 'liveaboard' ? 'On board' : 'Staying'} · ${name}` : variant === 'end' ? `${car ? 'Return car' : leg.type === 'stay' ? 'Check out' : 'Disembark'} · ${name}` : car && !leg.title ? `Pick up car · ${name}` : name;
  const route = leg.type === 'flight' || leg.type === 'drive' || leg.type === 'transfer' || leg.type === 'ferry' || (car && leg.to && leg.to !== leg.from) ? [leg.from, leg.to].filter(Boolean).join(' → ') : leg.from;
  const arrival = variant === 'start' && leg.endTime && (leg.type === 'flight' || leg.type === 'drive' || leg.type === 'transfer' || leg.type === 'ferry') ? `arrives ${formatTime(leg.endTime)}${leg.endDate && leg.endDate !== leg.startDate ? ` (${formatDay(leg.endDate)})` : ''}` : '';
  const sub = variant === 'start' ? [route, arrival, leg.type !== 'flight' && leg.provider && leg.provider !== title ? leg.provider : leg.type === 'flight' ? leg.provider : '', leg.dives ? `${leg.dives} dives` : '', leg.reference ? `Conf. ${leg.reference}` : ''].filter(Boolean).join(' · ') : '';
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.leg, variant !== 'start' && styles.legQuiet, pressed && styles.rowPressed]}>
      <View style={styles.legTime}><Text style={styles.legTimeText}>{time || (variant === 'start' ? '—' : '')}</Text></View>
      <View style={[styles.legIcon, variant !== 'start' && styles.legIconQuiet]}><Glyph color={variant === 'start' ? colors.cyan : colors.faint} name={leg.type} size={16} /></View>
      <View style={styles.flex}>
        <Text style={[styles.legTitle, variant !== 'start' && styles.legTitleQuiet]} numberOfLines={2}>{title}</Text>
        {sub ? <Text style={styles.legSub} numberOfLines={3}>{sub}</Text> : null}
      </View>
    </Pressable>
  );
}

function PackingList({ setup, items, extraIds = [], onToggle }) {
  const extras = new Set(extraIds);
  const byId = new Map(items.map((item) => [item.id, item]));
  const packedWith = includedWithSelection(setup.itemIds, items, setup.accessoryChoices);
  const checked = new Set(setup.checkedIds);
  const entries = setup.itemIds.map((id) => byId.get(id)).filter((item) => item && !packedWith.has(item.id));
  if (!entries.length) return <Text style={styles.empty}>This setup has no gear yet. Add equipment to it in your Gear Locker, or add gear for just this trip below.</Text>;
  return entries.map((item, index) => {
    const { itemKey, parts } = checklistEntriesForItem(item, items, setup);
    // As in the Gear Locker: the item counts as packed when it and every part are, and ticking it
    // ticks (or clears) them all at once; parts can still be ticked one by one.
    const allKeys = [itemKey, ...parts.map((part) => part.key)];
    const allChecked = allKeys.every((key) => checked.has(key));
    const someChecked = allKeys.some((key) => checked.has(key));
    const Check = ({ keys, on, partial, label, meta, nested }) => (
      <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: partial ? 'mixed' : on }} onPress={() => onToggle(keys, !on)} style={({ pressed }) => [styles.check, nested && styles.checkNested, pressed && styles.rowPressed]}>
        <View style={[styles.box, on && styles.boxOn, partial && styles.boxPartial]}>{on ? <Glyph color={colors.background} name="check" size={14} /> : partial ? <View style={styles.boxDash} /> : null}</View>
        <View style={styles.flex}>
          <Text style={[styles.checkLabel, on && styles.checkDone, nested && styles.checkLabelNested]} numberOfLines={1}>{label}</Text>
          {meta ? <Text style={styles.checkMeta} numberOfLines={1}>{meta}</Text> : null}
        </View>
      </Pressable>
    );
    const parentMeta = [extras.has(item.id) ? 'Added for this trip' : '', item.category, parts.length ? `${parts.length} part${parts.length === 1 ? '' : 's'}${someChecked && !allChecked ? ' · partly packed' : ''}` : ''].filter(Boolean).join(' · ');
    return (
      <View key={item.id} style={index < entries.length - 1 && styles.rowBorder}>
        <Check keys={parts.length ? allKeys : [itemKey]} label={item.name} meta={parentMeta} on={parts.length ? allChecked : checked.has(itemKey)} partial={parts.length > 0 && someChecked && !allChecked} />
        {parts.map((part) => <Check key={part.key} keys={[part.key]} label={part.label} meta={part.meta} nested on={checked.has(part.key)} />)}
      </View>
    );
  });
}

function SetupPicker({ visible, setups, items, value, onPick, onClose }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal animationType="fade" onRequestClose={onClose} transparent visible={visible}>
      <Pressable onPress={onClose} style={styles.backdrop}>
        <Pressable onPress={(e) => e.stopPropagation()} style={[styles.pickerSheet, { paddingBottom: insets.bottom + spacing.md }]}>
          <Text style={styles.pickerTitle}>Which gear are you bringing?</Text>
          <ScrollView style={styles.pickerList}>
            {setups.map((setup) => {
              const progress = setupProgress(setup, items);
              return (
                <Pressable key={setup.id} accessibilityRole="radio" accessibilityState={{ checked: setup.id === value }} onPress={() => onPick(setup.id)} style={({ pressed }) => [styles.setupOption, setup.id === value && styles.setupOptionOn, pressed && styles.pressed]}>
                  <View style={styles.flex}><Text style={styles.kindTitle}>{setup.name}</Text><Text style={styles.kindBody}>{setup.type} · {progress.total} items to pack</Text></View>
                  {setup.id === value ? <Glyph name="check" /> : null}
                </Pressable>
              );
            })}
            {!setups.length ? <Text style={styles.empty}>No setups yet. Create one in your Gear Locker — a setup is the gear you take on a dive, with its own packing checklist.</Text> : null}
            {value ? <Pressable accessibilityRole="button" onPress={() => onPick('')} style={styles.setupNone}><Text style={styles.sectionAction}>No setup</Text></Pressable> : null}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

// The trip's day-by-day timeline. `onAddToDay` adds a row under each day (the itinerary builder);
// without it the days read as a plain overview.
function ItineraryDays({ plan, onEditLeg, onAddToDay }) {
  const timeline = planTimeline(plan);
  const connections = flightConnections(plan);
  return (
    <>
      {timeline.days.map((day) => (
        <View key={day.date} style={styles.day}>
          <Text style={styles.dayLabel}>DAY {day.index} · {formatDay(day.date, { weekday: true }).toUpperCase()}</Text>
          {day.entries.map(({ leg, variant }) => (
            <View key={`${leg.id}-${variant}`}>
              <LegRow leg={leg} onPress={() => onEditLeg(leg)} variant={variant} />
              {variant === 'start' && connections.has(leg.id) ? <LayoverRow {...connections.get(leg.id)} /> : null}
            </View>
          ))}
          {!day.entries.length && !onAddToDay ? <Text style={styles.dayEmpty}>Nothing planned</Text> : null}
          {onAddToDay ? (
            <Pressable accessibilityLabel={`Add to day ${day.index}`} accessibilityRole="button" onPress={() => onAddToDay(day)} style={({ pressed }) => [styles.dayAdd, pressed && styles.rowPressed]}>
              <Text style={styles.dayAddText}>+ Add to this day</Text>
            </Pressable>
          ) : null}
        </View>
      ))}
      {timeline.undated.map((leg) => <LegRow key={leg.id} leg={leg} onPress={() => onEditLeg(leg)} />)}
    </>
  );
}

function LayoverRow({ minutes, airport }) {
  const tone = minutes < 0 ? colors.danger : minutes < MIN_CONNECTION_MINUTES ? colors.warning : colors.faint;
  return (
    <View style={styles.layover}>
      <View style={[styles.layoverLine, { backgroundColor: tone }]} />
      <Text style={[styles.layoverText, { color: tone }]}>{minutes < 0 ? 'Flight times overlap' : `${formatDuration(minutes)} layover${airport ? ` in ${airportKey(airport)}` : ''}`}</Text>
    </View>
  );
}

function ItineraryBuilder({ plan, isNew, onEditLeg, onAdd, onImport, onDone }) {
  const timeline = planTimeline(plan);
  const lastDay = timeline.days.at(-1)?.date || plan.startDate;
  const legs = plan.segments.length;
  return (
    <View style={styles.screen}>
      <ScreenHeader eyebrow={isNew ? 'NEW TRIP · ITINERARY' : 'ITINERARY'} onBack={onDone} title={isNew ? 'Build your itinerary' : 'Edit itinerary'} />
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.builderLead}>{[plan.destination.name, formatRange(plan.startDate, plan.endDate)].filter(Boolean).join(' · ')}</Text>
        <Text style={styles.builderHelp}>Add drives, flights, transfers, stays and dive days to the day they happen. Tap anything already here to change or remove it.</Text>
        <View style={styles.quickRow}>
          <Pressable accessibilityRole="button" onPress={() => onAdd({ type: 'flight', startDate: plan.startDate })} style={({ pressed }) => [styles.quickButton, pressed && styles.pressed]}>
            <Glyph name="flight" />
            <View style={styles.flex}><Text style={styles.quickTitle}>Add flights</Text><Text style={styles.quickBody}>Connections & return</Text></View>
          </Pressable>
          {onImport ? (
            <Pressable accessibilityRole="button" onPress={onImport} style={({ pressed }) => [styles.quickButton, pressed && styles.pressed]}>
              <Glyph name="import" />
              <View style={styles.flex}><Text style={styles.quickTitle}>Import booking</Text><Text style={styles.quickBody}>Flights, hotel, car, tours</Text></View>
            </Pressable>
          ) : null}
        </View>
        <View style={styles.card}>
          <ItineraryDays onAddToDay={(day) => onAdd({ type: suggestedSegmentType(day, lastDay), startDate: day.date })} onEditLeg={onEditLeg} plan={plan} />
          <Pressable accessibilityRole="button" onPress={() => onAdd({ type: legs ? 'diving' : 'other', startDate: lastDay })} style={({ pressed }) => [styles.addRow, pressed && styles.rowPressed]}>
            <Text style={styles.sectionAction}>{plan.endDate ? '+ Add something else' : '+ Add to a later day'}</Text>
          </Pressable>
        </View>
        {!plan.endDate ? <Text style={styles.hint}>No return date yet — days appear as you add legs. Set one with Edit on the trip page.</Text> : null}
        <View style={styles.footerActions}>
          {isNew && !legs ? <Pressable accessibilityRole="button" onPress={onDone} style={({ pressed }) => [styles.footerButton, pressed && styles.pressed]}><Text style={styles.footerText}>Skip for now</Text></Pressable> : null}
          <Pressable accessibilityRole="button" onPress={onDone} style={({ pressed }) => [styles.footerButton, styles.footerPrimary, pressed && styles.pressed]}>
            <Text style={[styles.footerText, styles.footerPrimaryText]}>{isNew && !legs ? 'Done' : `Done · ${legs} ${legs === 1 ? 'item' : 'items'}`}</Text>
          </Pressable>
        </View>
        {isNew ? <Text style={styles.hint}>You can come back to this any time with Edit itinerary on the trip page.</Text> : null}
      </ScrollView>
    </View>
  );
}

// The compact entry point on the plan page; the full checks live in the Readiness Center.
function ReadinessCard({ plan, summary, setupProgressValue, onPress }) {
  const tone = TONES[summary.tone];
  const doneTasks = plan.tasks.filter((entry) => entry.done).length;
  const meta = [
    setupProgressValue ? `Packed ${setupProgressValue.total ? Math.round(setupProgressValue.ratio * 100) : 0}%` : 'No gear setup',
    plan.tasks.length ? `${doneTasks}/${plan.tasks.length} to-dos` : '',
  ].filter(Boolean).join(' · ');
  return (
    <Pressable accessibilityLabel={`Readiness Center, ${summary.label}`} accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.card, styles.readinessCard, { borderColor: `${tone}55` }, pressed && styles.pressed]}>
      <View style={[styles.readinessBadge, { backgroundColor: `${tone}1F` }]}><View style={[styles.dot, styles.dotLarge, { backgroundColor: tone }]} /></View>
      <View style={styles.flex}>
        <Text style={styles.readinessEyebrow}>READINESS CENTER</Text>
        <Text style={[styles.readinessLabel, { color: tone }]}>{summary.label}</Text>
        <Text style={styles.planSub} numberOfLines={2}>{summary.tone === 'good' ? meta : summary.headline}</Text>
        {summary.tone !== 'good' ? <Text style={styles.readinessMeta} numberOfLines={1}>{meta}</Text> : null}
      </View>
      <Text style={styles.chevron}>›</Text>
    </Pressable>
  );
}

function DayOfTripCard({ day, onEditLeg, onEditItinerary, onDirections }) {
  const focus = day.current || day.next;
  const focusName = focus ? (focus.leg.title || focus.leg.provider || SEGMENT_TYPES[focus.leg.type].label) : '';
  const focusTime = focus ? formatTime(focus.variant === 'end' ? focus.leg.endTime : focus.leg.startTime) : '';
  const directionPlace = focus ? (day.current ? focus.leg.to || focus.leg.from : focus.leg.from || focus.leg.to) : '';
  return (
    <Section title="Today">
      <View style={[styles.card, styles.todayCard]}>
        <View style={styles.todayHead}>
          <View style={styles.flex}>
            <Text style={styles.todayEyebrow}>DAY {day.index} · {day.label.toUpperCase()}</Text>
            <Text style={styles.todayTitle}>{formatDay(day.date, { weekday: true, year: true })}</Text>
          </View>
          <View style={styles.todayLive}><View style={styles.todayLiveDot} /><Text style={styles.todayLiveText}>TODAY</Text></View>
        </View>
        {focus ? (
          <View style={styles.todayFocus}>
            <Text style={styles.todayFocusLabel}>{day.current ? 'HAPPENING NOW' : 'NEXT UP'}</Text>
            <Text style={styles.todayFocusTitle}>{[focusTime, focusName].filter(Boolean).join(' · ')}</Text>
            <Text style={styles.todayFocusMeta}>{[
              [focus.leg.from, focus.leg.to].filter(Boolean).join(' → '),
              focus.leg.provider,
              focus.leg.reference ? `Conf. ${focus.leg.reference}` : '',
            ].filter(Boolean).join(' · ')}</Text>
          </View>
        ) : <Text style={styles.todayEmpty}>{day.entries.length ? 'Today’s timed items are complete.' : 'Nothing is scheduled today yet.'}</Text>}
        <View style={styles.todaySchedule}>
          {day.entries.length ? day.entries.map(({ leg, variant }) => <LegRow key={`${leg.id}-${variant}`} leg={leg} onPress={() => onEditLeg(leg)} variant={variant} />)
            : <Text style={styles.dayEmpty}>Add a drive, flight, check-in, dive or anything else you need today.</Text>}
        </View>
        <View style={styles.todayActions}>
          {directionPlace ? <Pressable accessibilityRole="button" onPress={() => onDirections(directionPlace)} style={({ pressed }) => [styles.todayButton, pressed && styles.pressed]}><Text style={styles.todayButtonText}>Directions</Text></Pressable> : null}
          <Pressable accessibilityRole="button" onPress={onEditItinerary} style={({ pressed }) => [styles.todayButton, styles.todayButtonPrimary, pressed && styles.pressed]}><Text style={[styles.todayButtonText, styles.todayButtonPrimaryText]}>{day.entries.length ? 'Update today' : '+ Add today'}</Text></Pressable>
        </View>
      </View>
    </Section>
  );
}

function DiveBriefCard({ brief, plan, units, onConfigure }) {
  const baseline = brief.baseline;
  const profile = plan.diveProfile || {};
  const hasProfile = profile.targetDepthMeters != null || profile.bottomTimeMinutes != null;
  const assumptionCount = diveBriefAssumptionCount(profile);
  return (
    <Section title="Personal dive brief">
      <View style={[styles.card, styles.intelligenceCard]}>
        <View style={styles.intelligenceHead}>
          <View style={styles.intelligenceMark}><Text style={styles.intelligenceMarkText}>DMZ</Text></View>
          <View style={styles.flex}>
            <Text style={styles.intelligenceTitle}>{baseline.diveCount || baseline.manualFields.length ? `${baseline.confidence.label} · ${baseline.scopeLabel}` : 'Builds from your logbook'}</Text>
            <Text style={styles.intelligenceEvidence}>{brief.evidence}</Text>
          </View>
        </View>
        <Pressable accessibilityRole="button" onPress={onConfigure} style={({ pressed }) => [styles.intelligenceSetup, pressed && styles.pressed]}>
          <View style={styles.flex}>
            <Text style={styles.intelligenceSetupTitle}>{assumptionCount === 4 ? 'Planning assumptions complete' : 'Set up this dive brief'}</Text>
            <Text style={styles.intelligenceSetupMeta}>{assumptionCount === 4 ? 'Depth, time, starting pressure and reserve are set.' : `${assumptionCount} of 4 set · add depth, time, starting pressure and reserve`}</Text>
          </View>
          <Text style={styles.intelligenceSetupAction}>{assumptionCount === 4 ? 'Edit ›' : 'Set up ›'}</Text>
        </Pressable>
        {baseline.avgDepth.mean != null ? <Row label="Your average depth" value={formatDepth(baseline.avgDepth.mean, units.depthUnit)} /> : null}
        {baseline.duration.mean != null ? <Row label="Typical dive time" value={formatDiveDuration(baseline.duration.mean)} /> : null}
        {baseline.temperature.mean != null ? <Row label="Typical minimum temperature" value={formatTemperature(baseline.temperature.mean, units.temperatureUnit)} /> : null}
        {baseline.sac.mean != null ? <Row label="Your average SAC" value={`${formatPressure(baseline.sac.mean, units.pressureUnit)}/min · ${baseline.sac.count} dives`} /> : null}
        {brief.setup ? <Row label="Selected setup" value={brief.setup.name} /> : null}
        {brief.plannedDives ? <Row label="Planned dives" value={String(brief.plannedDives)} /> : null}
        {hasProfile ? <Row label="Planning assumption" value={[profile.targetDepthMeters != null ? formatDepth(profile.targetDepthMeters, units.depthUnit) : '', profile.bottomTimeMinutes ? `${profile.bottomTimeMinutes} min` : ''].filter(Boolean).join(' · ')} /> : null}
        {brief.gas ? (
          <View style={[styles.intelligenceGas, { borderColor: brief.gas.marginBar >= 0 ? `${colors.good}55` : `${colors.warning}66` }]}>
            <Text style={styles.intelligenceGasLabel}>PERSONAL GAS ESTIMATE</Text>
            <Text style={[styles.intelligenceGasValue, { color: brief.gas.marginBar >= 0 ? colors.good : colors.warning }]}>{formatPressure(brief.gas.endBar, units.pressureUnit)} estimated at ascent</Text>
            <Text style={styles.intelligenceGasMeta}>{`${formatPressure(brief.gas.usedBar, units.pressureUnit)} estimated use · ${formatPressure(brief.gas.reserveBar, units.pressureUnit)} reserve · ${brief.gas.method} · ${brief.gas.evidenceLabel}`}</Text>
          </View>
        ) : (
          <Text style={styles.intelligenceHint}>{baseline.sac.count || baseline.rmv.count ? 'Add target depth, time, start pressure and reserve under Edit to calculate a personal gas estimate.' : 'A gas estimate appears after transmitter dives establish a personal baseline and the plan has depth, time and pressure assumptions.'}</Text>
        )}
        <Text style={styles.intelligenceDisclaimer}>Planning reference only. Confirm conditions, reserves, decompression limits, redundancy and the complete plan with your training and dive computer.</Text>
      </View>
    </Section>
  );
}

// Gear Locker items to bring on this plan only, on top of its setup. Ticking here adds or removes
// them from the plan; the setup itself is never changed.
function ExtraGearPicker({ visible, setup, items, value, onSave, onClose }) {
  const insets = useSafeAreaInsets();
  const keyboardOverlap = useKeyboardOverlap();
  const [chosen, setChosen] = useState(new Set(value));
  const [query, setQuery] = useState('');
  useEffect(() => { if (visible) { setChosen(new Set(value)); setQuery(''); } }, [visible]); // eslint-disable-line react-hooks/exhaustive-deps
  const inSetup = new Set([...(setup?.itemIds || []), ...includedWithSelection(setup?.itemIds || [], items, setup?.accessoryChoices || {}).keys()]);
  const search = query.trim().toLowerCase();
  const options = sortGear(items.filter((item) => !inSetup.has(item.id) && item.condition !== 'Retired'
    && (!search || `${item.name} ${item.category} ${item.manufacturer} ${item.model} ${item.serialNumber}`.toLowerCase().includes(search))));
  // Enough to tell two identical tanks apart.
  const describe = (item) => [[item.manufacturer, item.model].filter(Boolean).join(' '), item.capacity, item.serialNumber ? `S/N ${item.serialNumber}` : ''].filter(Boolean).join(' · ');
  const groups = GEAR_CATEGORIES.map((category) => ({ category, items: options.filter((item) => item.category === category) })).filter((group) => group.items.length);
  const other = options.filter((item) => !GEAR_CATEGORIES.includes(item.category));
  if (other.length) groups.push({ category: 'Other', items: other });
  const toggle = (id) => setChosen((current) => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  return (
    <Modal animationType="fade" onRequestClose={onClose} transparent visible={visible}>
      <Pressable onPress={onClose} style={[styles.backdrop, { paddingBottom: keyboardOverlap }]}>
        <Pressable onPress={(e) => e.stopPropagation()} style={[styles.pickerSheet, styles.extraSheet, { paddingBottom: (keyboardOverlap ? 0 : insets.bottom) + spacing.md }]}>
          <Text style={styles.pickerTitle}>Extra gear for this trip</Text>
          <Text style={styles.kindBody}>From your Gear Locker, on top of {setup?.name || 'your setup'}. The setup itself stays as it is.</Text>
          <TextInput accessibilityLabel="Search gear" accessibilityLabel="Search your gear" autoCorrect={false} onChangeText={setQuery} placeholder="Search tanks, lights, test kit…" placeholderTextColor={colors.faint} style={styles.taskInput} value={query} />
          <ScrollView keyboardShouldPersistTaps="handled" style={[styles.pickerList, styles.extraList]}>
            {groups.map((group) => (
              <View key={group.category}>
                <Text style={styles.extraGroup}>{group.category.toUpperCase()}</Text>
                {group.items.map((item) => {
                  const on = chosen.has(item.id);
                  return (
                    <Pressable key={item.id} accessibilityRole="checkbox" accessibilityState={{ checked: on }} onPress={() => toggle(item.id)} style={({ pressed }) => [styles.check, pressed && styles.rowPressed]}>
                      <View style={[styles.box, on && styles.boxOn]}>{on ? <Glyph color={colors.background} name="check" size={14} /> : null}</View>
                      <View style={styles.flex}>
                        <Text style={styles.checkLabel} numberOfLines={1}>{item.name}</Text>
                        {describe(item) ? <Text style={styles.checkMeta} numberOfLines={1}>{describe(item)}</Text> : null}
                      </View>
                    </Pressable>
                  );
                })}
              </View>
            ))}
            {!groups.length ? <Text style={styles.empty}>{search ? 'Nothing in your Gear Locker matches that.' : 'Everything in your Gear Locker is already in this setup.'}</Text> : null}
          </ScrollView>
          <Pressable accessibilityRole="button" onPress={() => onSave([...chosen])} style={({ pressed }) => [styles.footerButton, styles.footerPrimary, styles.extraSave, pressed && styles.pressed]}>
            <Text style={[styles.footerText, styles.footerPrimaryText]}>{chosen.size ? `Bring ${chosen.size} extra ${chosen.size === 1 ? 'item' : 'items'}` : 'No extra gear'}</Text>
          </Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

// Policies on file to attach to this plan (travel, liability…); dive cover is found automatically.
function PolicyPicker({ visible, policies, coverageDate, onPick, onAddNew, onClose }) {
  const insets = useSafeAreaInsets();
  return (
    <Modal animationType="fade" onRequestClose={onClose} transparent visible={visible}>
      <Pressable onPress={onClose} style={styles.backdrop}>
        <Pressable onPress={(e) => e.stopPropagation()} style={[styles.pickerSheet, { paddingBottom: insets.bottom + spacing.md }]}>
          <Text style={styles.pickerTitle}>Attach a policy</Text>
          <ScrollView style={styles.pickerList}>
            {policies.map((policy) => {
              const term = policyTermForDate(policy, coverageDate);
              return (
                <Pressable key={policy.id} accessibilityRole="button" onPress={() => onPick(policy.id)} style={({ pressed }) => [styles.setupOption, pressed && styles.pressed]}>
                  <View style={styles.flex}><Text style={styles.kindTitle}>{policyTitle(policy)}</Text><Text style={styles.kindBody}>{[policy.policyNumber ? `Policy ${policy.policyNumber}` : '', term.endDate ? `through ${formatDay(term.endDate, { year: true })}` : '', policy.autoRenews ? renewalPeriodLabel(policy.renewalMonths) : ''].filter(Boolean).join(' · ') || insuranceTypeLabel(policy.type)}</Text></View>
                </Pressable>
              );
            })}
            {!policies.length ? <Text style={styles.empty}>Every policy you have on file is already on this plan.</Text> : null}
          </ScrollView>
          <Pressable accessibilityRole="button" onPress={onAddNew} style={styles.setupNone}><Text style={styles.sectionAction}>+ Add a new policy</Text></Pressable>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function PlanDetail({ plan, planner, certifications, signedIn, page, isNewTrip, onPage, onEdit, onBack, onOpenTool, units, manualBaseline }) {
  const [segment, setSegment] = useState(null);
  // The flight booking being edited: { flights, previousIds, source?, issues? }.
  const [booking, setBooking] = useState(null);
  const [importing, setImporting] = useState(false);
  // What an import found, fitted to this trip, waiting for review: { review, source, issues }.
  const [imported, setImported] = useState(null);
  const [pickSetup, setPickSetup] = useState(false);
  const [pickExtras, setPickExtras] = useState(false);
  const [briefEditor, setBriefEditor] = useState(false);
  // Insurance: the policy being added or edited ({ policy, attach }) and the attach picker.
  const insuranceStore = useInsurance();
  const [policyEditor, setPolicyEditor] = useState(null);
  const [pickPolicy, setPickPolicy] = useState(false);
  const [task, setTask] = useState('');
  const [sharing, setSharing] = useState(false);
  const alerts = planner.alertsFor(plan);
  const summary = readinessSummary(alerts);
  const phase = planPhase(plan);
  const trip = plan.kind === 'trip';
  const [dayClock, setDayClock] = useState(() => new Date());
  useEffect(() => {
    if (!trip) return undefined;
    const timer = setInterval(() => setDayClock(new Date()), 60000);
    return () => clearInterval(timer);
  }, [trip]);
  const activeDay = currentTripDay(plan, dayClock);
  const setup = planner.gear.setups.find((entry) => entry.id === plan.setupId) || null;
  const coverage = policiesForPlan(plan, planner.insurance);
  const attachable = planner.insurance.filter((policy) => !coverage.auto.includes(policy) && !coverage.attached.includes(policy));
  // This plan's own ticks on the setup's gear list.
  const packing = setup ? withPlanPacking(setup, plan) : null;
  const progress = packing ? setupProgress(packing, planner.gear.items) : null;
  const liveDives = planner.dives.filter((row) => row && !row.deletedAt).length;
  // Dives the logbook has linked to this plan's site on its dates (computer + location → verified).
  const logged = planDives(plan, planner.dives);
  const verifiedCount = logged.filter((row) => row.siteVerification === 'verified').length;
  const diveBrief = useMemo(() => buildDiveBrief(plan, planner.dives, planner.gear, manualBaseline), [plan, planner.dives, planner.gear, manualBaseline]);
  const save = (patch) => planner.savePlan({ ...plan, ...patch }).catch((error) => Alert.alert('Not saved', error?.message || 'Try again.'));
  const act = (action) => {
    if (action === 'gear') onOpenTool('gear-checklist');
    else if (action === 'setup') setPickSetup(true);
    else if (action === 'account') onOpenTool(signedIn ? 'account-profile' : 'account-login');
    else if (action === 'logbook') onOpenTool('dive-log');
    else if (action === 'requirements') onEdit();
    else if (action === 'insurance') setPolicyEditor({ policy: coverage.gaps[0] || null, attach: false });
  };
  const saveSegment = (next) => {
    const segments = plan.segments.some((leg) => leg.id === next.id) ? plan.segments.map((leg) => (leg.id === next.id ? next : leg)) : [...plan.segments, next];
    save({ segments }); setSegment(null);
  };
  const openFlights = (flights, previousIds = [], extra = {}) => setBooking({ flights, previousIds, ...extra });
  const addLeg = (seed) => (seed.type === 'flight'
    ? openFlights([normalizeSegment({ ...seed, booking: createBookingId() })])
    : setSegment({ isNew: true, value: normalizeSegment(seed) }));
  const editLeg = (leg) => {
    if (leg.type !== 'flight') { setSegment({ value: leg }); return; }
    const flights = bookingFlights(plan, leg);
    openFlights(flights, flights.map((entry) => entry.id));
  };
  // Picking Flight in the leg editor: close it, then open the flight editor once it has slid away
  // (iOS won't present a sheet while another is still dismissing).
  const switchToFlights = (draft) => {
    const previousIds = segment?.isNew ? [] : [draft.id];
    setSegment(null);
    setTimeout(() => openFlights([normalizeSegment({ ...draft, booking: createBookingId() })], previousIds), 450);
  };
  // Whatever the import found opens for review once the import sheet has slid away.
  const reviewImport = (result) => {
    setImporting(false);
    const review = planImport(plan, result.items);
    setTimeout(() => setImported({ review, source: result.source, issues: result.issues }), 450);
  };
  const addImported = (rows, extend) => { planner.savePlan(applyImport(plan, rows, extend)).catch((error) => Alert.alert('Not saved', error?.message || 'Try again.')); setImported(null); };
  const saveFlights = (flights) => { save({ segments: replaceFlights(plan.segments, booking.previousIds, flights) }); setBooking(null); };
  const removeFlights = () => { save({ segments: replaceFlights(plan.segments, booking.previousIds, []) }); setBooking(null); };
  const addTask = () => { const label = task.trim(); if (!label) return; save({ tasks: [...plan.tasks, { label }] }); setTask(''); };
  const remove = () => Alert.alert(`Delete “${planTitle(plan)}”?`, 'This removes the plan and its itinerary from this device.', [
    { text: 'Cancel', style: 'cancel' }, { text: 'Delete', style: 'destructive', onPress: () => planner.deletePlan(plan.id).then(onBack) },
  ]);
  const call = (phone) => Linking.openURL(`tel:${phone.replace(/[^+\d]/g, '')}`).catch(() => {});
  const directions = (place) => Linking.openURL(`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`).catch(() => {});
  const sharePdf = async (format) => {
    if (sharing) return;
    setSharing(true);
    try { await sharePlanPdf(plan, { format, insurance: [...coverage.auto, ...coverage.attached] }); }
    catch (error) { Alert.alert('Couldn’t share this plan', error?.message || 'Please try again.'); }
    finally { setSharing(false); }
  };
  // A PDF cannot reflow for the screen it lands on, so the sender picks the layout.
  const share = () => Alert.alert('Share itinerary', 'Phone pages are easy to read on a phone. The document prints and emails on standard paper.', [
    { text: 'For phone', onPress: () => sharePdf('phone') },
    { text: 'For email or print', onPress: () => sharePdf('document') },
    { text: 'Cancel', style: 'cancel' },
  ]);

  const sheets = (
    <>
      <SegmentEditor
        onCancel={() => setSegment(null)}
        onDelete={segment && !segment.isNew ? () => { save({ segments: plan.segments.filter((leg) => leg.id !== segment.value.id) }); setSegment(null); } : null}
        onSave={saveSegment}
        onUseFlightEditor={switchToFlights}
        segment={segment?.value || null}
        visible={Boolean(segment)}
      />
      <FlightBookingEditor
        flights={booking?.flights || null}
        issues={booking?.issues || []}
        onCancel={() => setBooking(null)}
        onDelete={booking?.previousIds.length && !booking.source ? removeFlights : null}
        onSave={saveFlights}
        plan={plan}
        source={booking?.source || ''}
        visible={Boolean(booking)}
      />
      <ImportSheet onCancel={() => setImporting(false)} onResult={reviewImport} plan={plan} signedIn={signedIn} visible={importing} />
      <ImportReviewSheet issues={imported?.issues || []} onCancel={() => setImported(null)} onSave={addImported} plan={plan} review={imported?.review || null} source={imported?.source || ''} visible={Boolean(imported)} />
      <PolicyPicker coverageDate={plan.endDate || plan.startDate || todayString()} onAddNew={() => { setPickPolicy(false); setTimeout(() => setPolicyEditor({ policy: null, attach: true }), 450); }} onClose={() => setPickPolicy(false)} onPick={(policyId) => { save({ insuranceIds: [...plan.insuranceIds, policyId] }); setPickPolicy(false); }} policies={attachable} visible={pickPolicy} />
      <PolicyEditor
        onCancel={() => setPolicyEditor(null)}
        onDelete={policyEditor?.policy?.id ? async () => { await insuranceStore.deletePolicy(policyEditor.policy.id); setPolicyEditor(null); planner.refresh(); } : null}
        onSave={async (draft) => {
          const saved = await insuranceStore.savePolicy(draft);
          // A policy added from a trip goes on it (dive cover is picked up automatically anyway).
          if (policyEditor?.attach && saved.type !== 'dive' && !plan.insuranceIds.includes(saved.id)) await save({ insuranceIds: [...plan.insuranceIds, saved.id] });
          setPolicyEditor(null);
          planner.refresh();
        }}
        policy={policyEditor?.policy || null}
        visible={Boolean(policyEditor)}
      />
      <ExtraGearPicker items={planner.gear.items} onClose={() => setPickExtras(false)} onSave={(extraItemIds) => { save({ extraItemIds }); setPickExtras(false); }} setup={setup} value={plan.extraItemIds} visible={pickExtras} />
      <SetupPicker items={planner.gear.items} onClose={() => setPickSetup(false)} onPick={(setupId) => { save(setupId === plan.setupId ? { setupId } : { setupId, packedIds: [] }); setPickSetup(false); }} setups={planner.gear.setups} value={plan.setupId} visible={pickSetup} />
      <DiveBriefEditor
        onCancel={() => setBriefEditor(false)}
        onSave={(diveProfile) => { save({ diveProfile }); setBriefEditor(false); }}
        plan={plan}
        units={units}
        visible={briefEditor}
      />
    </>
  );

  if (page === 'itinerary' && trip) {
    return (
      <View style={styles.screen}>
        <ItineraryBuilder isNew={isNewTrip} onAdd={addLeg} onDone={() => onPage('overview')} onEditLeg={editLeg} onImport={() => setImporting(true)} plan={plan} />
        {sheets}
      </View>
    );
  }

  if (page === 'readiness') {
    return (
      <View style={styles.screen}>
        <ScreenHeader eyebrow="READINESS CENTER" onBack={() => onPage('overview')} title={planTitle(plan)} />
        <ScrollView contentContainerStyle={styles.content}>
          <Section title="Checks">
            <View style={styles.card}>
              <View style={[styles.summary, alerts.length && styles.rowBorder]}>
                <View style={[styles.dot, styles.dotLarge, { backgroundColor: TONES[summary.tone] }]} />
                <Text style={[styles.summaryLabel, { color: TONES[summary.tone] }]}>{summary.label}</Text>
                {!alerts.length ? <Text style={styles.summaryText}>{plan.status === 'cancelled' ? 'This plan is cancelled.' : phase.key === 'past' ? 'This plan is complete.' : 'Gear, cards and paperwork all check out.'}</Text> : null}
              </View>
              {alerts.map((alert, index) => <AlertRow key={alert.key} alert={alert} last={index === alerts.length - 1} onAction={act} />)}
            </View>
          </Section>

          <DiveBriefCard brief={diveBrief} onConfigure={() => setBriefEditor(true)} plan={plan} units={units} />

          <Section action="Edit" onAction={onEdit} title="Requirements">
            <View style={styles.card}>
              {plan.requirements.certs.map((key) => {
                const cards = certifications ? cardsFor(certifications, key) : null;
                const ok = cards?.length > 0;
                return (
                  <View key={key} style={[styles.row, styles.rowBorder]}>
                    <Text style={styles.rowLabel}>{certLabel(key)}</Text>
                    <Text style={[styles.rowValue, { color: cards == null ? colors.faint : ok ? colors.good : colors.warning }]} numberOfLines={2}>
                      {cards == null ? 'Sign in to check' : ok ? `✓ ${cards[0].agency ? `${cards[0].agency} ` : ''}${cards[0].certificationName}${cards[0].certificationNumber ? ` · ${cards[0].certificationNumber}` : ''}` : 'Not on your profile'}
                    </Text>
                  </View>
                );
              })}
              {plan.requirements.minDives ? <Row label="Logged dives" value={`${plan.requirements.minDives} required · you have ${liveDives}`} /> : null}
              {plan.requirements.recentMonths ? <Row label="Recent dive" value={`Within ${plan.requirements.recentMonths} months`} /> : null}
              {[['insurance', 'Dive insurance'], ['medical', 'Medical statement'], ['waiver', 'Forms & waiver']].filter(([key]) => plan.requirements[key]).map(([key, label]) => {
                const on = plan.confirmed[key];
                if (key === 'insurance' && coverage.covering) {
                  return (
                    <View key={key} style={[styles.check, styles.rowBorder]}>
                      <View style={[styles.box, styles.boxOn]}><Glyph color={colors.background} name="check" size={14} /></View>
                      <View style={styles.flex}><Text style={styles.checkLabel}>{label}</Text><Text style={[styles.checkMeta, { color: colors.good }]}>Covered by {coverage.covering.provider || 'your policy'}{coverage.covering.policyNumber ? ` · ${coverage.covering.policyNumber}` : ''}</Text></View>
                    </View>
                  );
                }
                return (
                  <Pressable key={key} accessibilityRole="checkbox" accessibilityState={{ checked: on }} onPress={() => save({ confirmed: { ...plan.confirmed, [key]: !on } })} style={({ pressed }) => [styles.check, styles.rowBorder, pressed && styles.rowPressed]}>
                    <View style={[styles.box, on && styles.boxOn]}>{on ? <Glyph color={colors.background} name="check" size={14} /> : null}</View>
                    <View style={styles.flex}><Text style={[styles.checkLabel, on && styles.checkDone]}>{label}</Text><Text style={styles.checkMeta}>{on ? 'Done' : 'Tap when it’s sorted'}</Text></View>
                  </Pressable>
                );
              })}
              {!plan.requirements.certs.length && !plan.requirements.minDives && !plan.requirements.recentMonths && !['insurance', 'medical', 'waiver'].some((key) => plan.requirements[key])
                ? <Pressable accessibilityRole="button" onPress={onEdit} style={styles.addRow}><Text style={styles.sectionAction}>+ Add the operator’s requirements</Text></Pressable> : null}
            </View>
          </Section>

          <Section action="+ Attach" onAction={() => setPickPolicy(true)} title="Insurance">
            {[...coverage.auto, ...coverage.attached].map((policy) => (
              <View key={policy.id}>
                <PolicyCard compact coverageDate={plan.endDate || plan.startDate || todayString()} onPress={() => setPolicyEditor({ policy, attach: false })} policy={policy} today={todayString()} />
                {coverage.attached.includes(policy) ? (
                  <Pressable accessibilityRole="button" hitSlop={8} onPress={() => save({ insuranceIds: plan.insuranceIds.filter((id) => id !== policy.id) })} style={styles.detach}><Text style={styles.detachText}>Remove from this {trip ? 'trip' : 'dive'}</Text></Pressable>
                ) : null}
              </View>
            ))}
            {!coverage.auto.length && !coverage.attached.length ? (
              <View style={styles.card}>
                <Pressable accessibilityRole="button" onPress={() => (planner.insurance.length ? setPickPolicy(true) : setPolicyEditor({ policy: { type: 'dive' }, attach: false }))} style={styles.addRow}>
                  <Text style={styles.sectionAction}>{planner.insurance.length ? '+ Attach a policy' : '+ Add your dive insurance'}</Text>
                </Pressable>
              </View>
            ) : null}
            {coverage.auto.length ? <Text style={styles.hint}>Dive accident cover in force on these dates is added automatically.</Text> : null}
          </Section>

          <Section action={setup ? 'Change' : 'Choose'} onAction={() => setPickSetup(true)} title="Gear & packing">
            <View style={styles.card}>
              {setup ? (
                <>
                  <View style={[styles.packHead, styles.rowBorder]}>
                    <View style={styles.flex}><Text style={styles.planTitle}>{setup.name}</Text><Text style={styles.planSub}>{progress.checked} of {progress.total} packed for this {trip ? 'trip' : 'dive'} · also in your Gear Locker</Text></View>
                    <Text style={styles.packPercent}>{progress.total ? Math.round(progress.ratio * 100) : 0}%</Text>
                  </View>
                  <View style={styles.packBar}><ProgressBar color={progress.ratio === 1 ? colors.good : colors.cyan} value={progress.ratio} /></View>
                  <PackingList extraIds={plan.extraItemIds} items={planner.gear.items} onToggle={(keys, checked) => planner.setPacked(plan.id, keys, checked).catch(() => {})} setup={packing} />
                  <Pressable accessibilityRole="button" onPress={() => setPickExtras(true)} style={({ pressed }) => [styles.addRow, styles.addRowSplit, pressed && styles.rowPressed]}><Text style={styles.sectionAction}>{plan.extraItemIds.length ? `Extra gear for this ${trip ? 'trip' : 'dive'} (${plan.extraItemIds.length}) · change` : `+ Add gear for this ${trip ? 'trip' : 'dive'}`}</Text></Pressable>
                  <Pressable accessibilityRole="button" onPress={() => onOpenTool('gear-checklist')} style={({ pressed }) => [styles.addRow, pressed && styles.rowPressed]}><Text style={styles.sectionAction}>Open in Gear Locker ›</Text></Pressable>
                </>
              ) : <Pressable accessibilityRole="button" onPress={() => setPickSetup(true)} style={styles.addRow}><Text style={styles.sectionAction}>+ Choose the gear setup you’re bringing</Text></Pressable>}
            </View>
          </Section>

          {trip ? (
            <Section title="Travel documents">
              <View style={[styles.card, styles.cardPad]}>
                <DateField helper="Many countries require six months’ validity beyond your return." label="Passport expires" onChange={(passportExpiry) => save({ travel: { ...plan.travel, passportExpiry } })} value={plan.travel.passportExpiry} />
              </View>
            </Section>
          ) : null}

          <Section title="To-dos">
            <View style={styles.card}>
              {plan.tasks.map((entry) => (
                <Pressable key={entry.id} accessibilityRole="checkbox" accessibilityState={{ checked: entry.done }} onLongPress={() => save({ tasks: plan.tasks.filter((t) => t.id !== entry.id) })} onPress={() => save({ tasks: plan.tasks.map((t) => (t.id === entry.id ? { ...t, done: !t.done } : t)) })} style={({ pressed }) => [styles.check, styles.rowBorder, pressed && styles.rowPressed]}>
                  <View style={[styles.box, entry.done && styles.boxOn]}>{entry.done ? <Glyph color={colors.background} name="check" size={14} /> : null}</View>
                  <Text style={[styles.checkLabel, styles.flex, entry.done && styles.checkDone]}>{entry.label}</Text>
                </Pressable>
              ))}
              <View style={styles.taskInputRow}>
                <TextInput accessibilityLabel="Add a to-do" maxLength={200} onChangeText={setTask} onSubmitEditing={addTask} placeholder={trip ? 'Notify bank, buy reef-safe sunscreen…' : 'Fill tanks, check tide times…'} placeholderTextColor={colors.faint} returnKeyType="done" style={styles.taskInput} value={task} />
                <Pressable accessibilityRole="button" disabled={!task.trim()} onPress={addTask} style={[styles.taskAdd, !task.trim() && styles.disabled]}><Text style={styles.taskAddText}>Add</Text></Pressable>
              </View>
            </View>
            {plan.tasks.length ? <Text style={styles.hint}>Tap to tick off · long-press to remove</Text> : null}
          </Section>
        </ScrollView>
        {sheets}
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      <ScreenHeader action={<View style={styles.headerActions}><Pressable accessibilityRole="button" disabled={sharing} hitSlop={8} onPress={share} style={[styles.headerButton, sharing && styles.disabled]}><Text style={styles.headerShareText}>{sharing ? 'Preparing…' : 'Share'}</Text></Pressable><Pressable accessibilityRole="button" hitSlop={8} onPress={onEdit} style={styles.headerButton}><Text style={styles.headerButtonText}>Edit</Text></Pressable></View>} eyebrow={trip ? 'DIVE TRIP' : 'DIVE DAY'} onBack={onBack} title={planTitle(plan)} />
      <ScrollView contentContainerStyle={styles.content}>
        <LinearGradient colors={trip ? ['#2A2410', '#0B1C2E'] : ['#0E3550', '#0B1C2E']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={styles.hero}>
          <View style={styles.heroTop}>
            <Pill label={STATUS_LABELS[plan.status].toUpperCase()} tone={plan.status === 'booked' ? colors.good : plan.status === 'cancelled' ? colors.faint : trip ? colors.gold : colors.cyan} />
            <Text style={styles.heroCountdown}>{phase.label}</Text>
          </View>
          <Text style={styles.heroTitle}>{planTitle(plan)}</Text>
          <Text style={styles.heroSub}>{trip ? formatRange(plan.startDate, plan.endDate) : [formatDay(plan.startDate, { weekday: true, year: true }), plan.startTime ? `meet ${formatTime(plan.startTime)}` : ''].filter(Boolean).join(' · ')}</Text>
          {plan.destination.name && plan.title ? <Text style={styles.heroSub}>{plan.destination.name}</Text> : null}
        </LinearGradient>

        {logged.length && !trip ? (
          <Section title="Logged">
            <Pressable accessibilityRole="button" onPress={() => onOpenTool('dive-log')} style={({ pressed }) => [styles.card, styles.dived, pressed && styles.pressed]}>
              <View style={styles.divedBadge}><Glyph color={colors.background} name="check" size={18} /></View>
              <View style={styles.flex}>
                <Text style={styles.divedTitle}>Dived{plan.destination.name ? ` ${plan.destination.name}` : ''}</Text>
                <Text style={styles.planSub}>{logged.length} {logged.length === 1 ? 'dive' : 'dives'} logged{verifiedCount ? ` · ${verifiedCount} verified by dive computer and location` : ''}</Text>
              </View>
              <Text style={styles.chevron}>›</Text>
            </Pressable>
          </Section>
        ) : null}

        {trip && activeDay ? <DayOfTripCard day={activeDay} onDirections={directions} onEditItinerary={() => onPage('itinerary')} onEditLeg={editLeg} /> : null}

        <View style={styles.section}>
          <ReadinessCard onPress={() => onPage('readiness')} plan={plan} setupProgressValue={progress} summary={summary} />
        </View>

        {!trip ? <DiveBriefCard brief={diveBrief} onConfigure={() => setBriefEditor(true)} plan={plan} units={units} /> : null}

        {trip ? (
          <Section title="Itinerary">
            <View style={styles.card}>
              {plan.segments.length ? <ItineraryDays onEditLeg={editLeg} plan={plan} /> : <Text style={styles.empty}>Add drives, flights, transfers, stays and dive days to build the trip day by day.</Text>}
              <Pressable accessibilityRole="button" onPress={() => onPage('itinerary')} style={({ pressed }) => [styles.addRow, pressed && styles.rowPressed]}>
                <Text style={styles.sectionAction}>{plan.segments.length ? 'Edit itinerary ›' : '+ Build your itinerary'}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" onPress={() => setImporting(true)} style={({ pressed }) => [styles.addRow, styles.addRowSplit, pressed && styles.rowPressed]}>
                <Text style={styles.sectionAction}>Import a booking from email</Text>
              </Pressable>
            </View>
          </Section>
        ) : null}

        <Section title={trip ? 'Dive operator' : 'The dive'}>
          <View style={styles.card}>
            {plan.operator.name || plan.operator.meetingPoint || plan.operator.phone || plan.destination.name ? (
              <>
                {!trip ? <Row label="Site" value={[plan.destination.name, plan.destination.custom ? 'My site' : plan.destination.area].filter(Boolean).join(' · ')} /> : null}
                {!trip && Number.isFinite(plan.destination.latitude) ? <Row label="Map" onPress={() => onOpenTool('ocean-atlas', { focus: { siteId: plan.destination.siteId, name: plan.destination.name, latitude: plan.destination.latitude, longitude: plan.destination.longitude } })} value="Open in Ocean Atlas ›" /> : null}
                <Row label={trip ? 'Operator' : 'With'} value={plan.operator.name} />
                {!trip ? <Row label="Meet" value={[plan.startTime ? formatTime(plan.startTime) : '', plan.operator.meetingPoint].filter(Boolean).join(' · ')} /> : null}
                <Row label="Phone" onPress={() => call(plan.operator.phone)} value={plan.operator.phone} />
                <Row label="Email" onPress={() => Linking.openURL(`mailto:${plan.operator.email}`).catch(() => {})} value={plan.operator.email} />
                <Row label="Confirmation" value={plan.operator.confirmation} />
                <Row label="Dives" last value={!trip && plan.dives ? `${plan.dives} planned` : ''} />
              </>
            ) : <Pressable accessibilityRole="button" onPress={onEdit} style={styles.addRow}><Text style={styles.sectionAction}>+ Add operator, meeting point and confirmation</Text></Pressable>}
          </View>
        </Section>

        {plan.notes ? <Section title="Notes"><View style={[styles.card, styles.cardPad]}><Text style={styles.notes}>{plan.notes}</Text></View></Section> : null}

        {trip && logged.length ? (
          <Pressable accessibilityRole="button" onPress={() => onOpenTool('dive-log')} style={({ pressed }) => [styles.tripHistory, pressed && styles.pressed]}>
            <View style={styles.flex}><Text style={styles.tripHistoryTitle}>Logged dives from this trip</Text><Text style={styles.tripHistoryMeta}>{logged.length} in Logbook{verifiedCount ? ` · ${verifiedCount} verified` : ''}</Text></View><Text style={styles.chevron}>›</Text>
          </Pressable>
        ) : null}

        <View style={styles.footerActions}>
          {plan.status !== 'cancelled' ? <Pressable accessibilityRole="button" onPress={() => save({ status: 'cancelled' })} style={({ pressed }) => [styles.footerButton, pressed && styles.pressed]}><Text style={styles.footerText}>Mark cancelled</Text></Pressable>
            : <Pressable accessibilityRole="button" onPress={() => save({ status: 'planned' })} style={({ pressed }) => [styles.footerButton, pressed && styles.pressed]}><Text style={styles.footerText}>Restore plan</Text></Pressable>}
          <Pressable accessibilityRole="button" onPress={remove} style={({ pressed }) => [styles.footerButton, styles.footerDanger, pressed && styles.pressed]}><Text style={[styles.footerText, { color: colors.danger }]}>Delete</Text></Pressable>
        </View>
      </ScrollView>

      {sheets}
    </View>
  );
}

// --- screen -----------------------------------------------------------------
const FILTERS = [['all', 'All'], ['day', 'Dive days'], ['trip', 'Trips']];

export default function PlannerScreen({ account = null, signedIn = false, focusPlanId = null, onBack, onOpenTool, appSettings = {} }) {
  const certifications = signedIn && Array.isArray(account?.certifications) ? account.certifications : null;
  const planner = usePlanner({ certifications });
  const units = useMemo(() => ({
    depthUnit: appSettings.depthUnit === 'm' ? 'm' : 'ft',
    pressureUnit: appSettings.pressureUnit === 'bar' ? 'bar' : 'psi',
    temperatureUnit: appSettings.temperatureUnit === 'C' ? 'C' : 'F',
    gasVolumeUnit: appSettings.gasVolumeUnit === 'L' ? 'L' : 'ft³',
  }), [appSettings.depthUnit, appSettings.gasVolumeUnit, appSettings.pressureUnit, appSettings.temperatureUnit]);
  const [openId, setOpenId] = useState(focusPlanId);
  const [filter, setFilter] = useState('all');
  const [showPast, setShowPast] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [editor, setEditor] = useState(null);
  // Which page of the open plan is showing: the plan itself, its Readiness Center, or the itinerary builder.
  const [page, setPage] = useState('overview');
  const [newTripId, setNewTripId] = useState(null);
  const openPlan = (id) => { setOpenId(id); setPage('overview'); setNewTripId(null); };
  useEffect(() => { if (focusPlanId) openPlan(focusPlanId); }, [focusPlanId]);
  const showPage = (next) => { setPage(next); if (next === 'overview') setNewTripId(null); };

  // Android back steps out of a plan's sub-page, then out of the plan, before leaving the planner.
  useEffect(() => {
    if (!openId) return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (page !== 'overview') showPage('overview'); else openPlan(null);
      return true;
    });
    return () => subscription.remove();
  }, [openId, page]);

  const { upcoming, past } = useMemo(() => sortPlans(planner.plans), [planner.plans]);
  const visible = (list) => list.filter((plan) => filter === 'all' || plan.kind === filter);
  const open = planner.plans.find((plan) => plan.id === openId) || null;
  const next = visible(upcoming)[0] || null;

  const startNew = (kind) => { setChoosing(false); setEditor({ plan: emptyPlan(kind), isNew: true }); };
  const saveEditor = async (draft) => {
    const saved = await planner.savePlan(normalizePlan(draft)).catch((error) => { Alert.alert('Not saved', error?.message || 'Try again.'); return null; });
    if (!saved) return;
    if (editor?.isNew) {
      openPlan(saved.id);
      // A new trip goes straight on to its itinerary; the builder offers Skip for now.
      if (saved.kind === 'trip') { setNewTripId(saved.id); setPage('itinerary'); }
    }
    setEditor(null);
  };

  const editorSheet = <PlanEditor isNew={editor?.isNew} onCancel={() => setEditor(null)} onSave={saveEditor} plan={editor?.plan || null} visible={Boolean(editor)} />;

  if (open) {
    return (
      <>
        <PlanDetail certifications={certifications} isNewTrip={newTripId === open.id} manualBaseline={appSettings.diveBaseline} onBack={() => openPlan(null)} onEdit={() => setEditor({ plan: open })} onOpenTool={onOpenTool} onPage={showPage} page={page} plan={open} planner={planner} signedIn={signedIn} units={units} />
        {editorSheet}
      </>
    );
  }

  const list = visible(upcoming).slice(next ? 1 : 0);
  const pastList = visible(past);
  return (
    <View style={styles.screen}>
      <ScreenHeader action={<Pressable accessibilityLabel="New plan" accessibilityRole="button" hitSlop={10} onPress={() => setChoosing(true)} style={styles.addButton}><Text style={styles.addButtonText}>+</Text></Pressable>} eyebrow="DIVE PLANNER" onBack={onBack} title="Upcoming" />
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.filters}>
          {FILTERS.map(([key, label]) => (
            <Pressable key={key} accessibilityRole="tab" accessibilityState={{ selected: filter === key }} onPress={() => setFilter(key)} style={[styles.filter, filter === key && styles.filterOn]}>
              <Text style={[styles.filterText, filter === key && styles.filterTextOn]}>{label}</Text>
            </Pressable>
          ))}
        </View>

        {!planner.loaded ? <ContentState busy title="Loading your plans" body="Bringing together your itinerary and dive preparation." /> : null}
        {planner.error ? <Text style={[styles.empty, { color: colors.danger }]}>{planner.error}</Text> : null}

        {next ? <NextUp alerts={planner.alertsFor(next)} onPress={() => openPlan(next.id)} plan={next} /> : null}

        {planner.loaded && !next ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyTitle}>{filter === 'trip' ? 'No trips planned' : filter === 'day' ? 'No dive days planned' : 'Nothing planned yet'}</Text>
            <Text style={styles.emptyBody}>Start with a dive day or trip. Bring your itinerary, gear and preparation together in one place.</Text>
            <View style={styles.emptyActions}>
              {filter !== 'trip' ? <Pressable accessibilityRole="button" onPress={() => startNew('day')} style={({ pressed }) => [styles.emptyButton, pressed && styles.pressed]}><Glyph name="diving" /><Text style={styles.emptyButtonText}>Plan a dive day</Text></Pressable> : null}
              {filter !== 'day' ? <Pressable accessibilityRole="button" onPress={() => startNew('trip')} style={({ pressed }) => [styles.emptyButton, pressed && styles.pressed]}><Glyph color={colors.gold} name="flight" /><Text style={styles.emptyButtonText}>Plan a trip</Text></Pressable> : null}
            </View>
          </View>
        ) : null}

        {list.length ? (
          <Section title="Coming up">
            <View style={styles.card}>{list.map((plan, index) => <PlanRow key={plan.id} alerts={planner.alertsFor(plan)} last={index === list.length - 1} onPress={() => openPlan(plan.id)} plan={plan} />)}</View>
          </Section>
        ) : null}

        {pastList.length ? (
          <Section action={showPast ? 'Hide' : `Show ${pastList.length}`} onAction={() => setShowPast((value) => !value)} title="Past & cancelled">
            {showPast ? <View style={styles.card}>{pastList.map((plan, index) => <PlanRow key={plan.id} alerts={[]} last={index === pastList.length - 1} logged={planDives(plan, planner.dives).length} onPress={() => openPlan(plan.id)} plan={plan} />)}</View> : null}
          </Section>
        ) : null}
      </ScrollView>
      <KindPicker onClose={() => setChoosing(false)} onPick={startNew} visible={choosing} />
      {editorSheet}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { backgroundColor: colors.background, flex: 1 },
  content: { padding: spacing.md, paddingBottom: 60 },
  flex: { flex: 1, minWidth: 0 },
  pressed: { opacity: 0.8, transform: [{ scale: 0.99 }] },
  disabled: { opacity: 0.4 },
  addButton: { alignItems: 'center', backgroundColor: colors.surface, borderColor: colors.lineStrong, borderRadius: radii.pill, borderWidth: 1, minHeight: 44, justifyContent: 'center', minWidth: 44 },
  addButtonText: { color: colors.cyan, fontSize: 24, fontWeight: '500', lineHeight: 26 },
  headerButton: { alignItems: 'center', minHeight: 44, justifyContent: 'center', minWidth: 40 },
  headerActions: { alignItems: 'center', flexDirection: 'row', gap: 8 },
  headerButtonText: { color: colors.cyan, fontSize: 15, fontWeight: '800' },
  headerShareText: { color: colors.gold, fontSize: 15, fontWeight: '800' },
  filters: { backgroundColor: colors.backgroundRaised, borderColor: colors.line, borderRadius: radii.md, borderWidth: 1, flexDirection: 'row', marginBottom: spacing.md, padding: 4 },
  filter: { alignItems: 'center', borderRadius: 12, flex: 1, minHeight: 44, justifyContent: 'center' },
  filterOn: { backgroundColor: colors.surfaceSoft },
  filterText: { color: colors.faint, fontSize: 13, fontWeight: '700' },
  filterTextOn: { color: colors.text },
  hero: { borderColor: colors.lineStrong, borderRadius: radii.lg, borderWidth: 1, marginBottom: spacing.lg, padding: spacing.md + 2 },
  heroTop: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'space-between', marginBottom: 10 },
  heroEyebrow: { fontSize: 10, fontWeight: '900', letterSpacing: 1.6 },
  heroCountdown: { color: colors.text, fontSize: 13, fontWeight: '800' },
  heroTitle: { color: colors.text, fontSize: 26, fontWeight: '900', letterSpacing: -0.5, lineHeight: 31 },
  heroSub: { color: colors.muted, fontSize: 14, marginTop: 5 },
  heroStatus: { alignItems: 'center', backgroundColor: 'rgba(2,8,16,0.35)', borderRadius: radii.md, borderWidth: 1, flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 14, padding: 11 },
  heroStatusLabel: { fontSize: 12, fontWeight: '900', letterSpacing: 0.3 },
  heroStatusText: { color: colors.muted, flexBasis: '100%', fontSize: 13, lineHeight: 18 },
  pill: { borderRadius: radii.pill, borderWidth: 1, paddingHorizontal: 9, paddingVertical: 4 },
  pillText: { fontSize: 10, fontWeight: '900', letterSpacing: 1 },
  section: { marginBottom: spacing.lg },
  sectionHead: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between', marginBottom: 9, paddingHorizontal: 2 },
  sectionTitle: { color: colors.muted, fontSize: 14, fontWeight: '600', flexShrink: 1 },
  sectionAction: { color: colors.cyan, fontSize: 13, fontWeight: '800' },
  card: { backgroundColor: colors.surface, borderColor: colors.line, borderRadius: radii.md, borderWidth: 1, overflow: 'hidden' },
  cardPad: { padding: spacing.md, paddingBottom: 2 },
  row: { flexDirection: 'row', gap: 12, minHeight: 50, paddingHorizontal: 14, paddingVertical: 13 },
  rowBorder: { borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth },
  rowPressed: { backgroundColor: colors.surfaceSoft },
  rowLabel: { color: colors.muted, fontSize: 13, fontWeight: '600', flex: 1 },
  rowValue: { color: colors.text, flex: 1, fontSize: 14, fontWeight: '600', lineHeight: 20, textAlign: 'right' },
  link: { color: colors.cyan },
  planRow: { alignItems: 'center', flexDirection: 'row', gap: 13, minHeight: 78, paddingHorizontal: 13, paddingVertical: 12 },
  dateBlock: { alignItems: 'center', backgroundColor: colors.backgroundRaised, borderRadius: 12, borderWidth: 1, height: 52, justifyContent: 'center', width: 50 },
  dateMonth: { fontSize: 10, fontWeight: '900', letterSpacing: 1 },
  dateDay: { color: colors.text, fontSize: 20, fontWeight: '900', marginTop: 1 },
  planTitle: { color: colors.text, fontSize: 16, fontWeight: '700' },
  planSub: { color: colors.muted, fontSize: 13, marginTop: 3 },
  planMeta: { alignItems: 'center', flexDirection: 'row', gap: 6, marginTop: 6 },
  planPhase: { color: colors.faint, fontSize: 12, fontWeight: '700', marginTop: 6 },
  planReady: { fontSize: 12, fontWeight: '800', marginTop: 6 },
  struck: { color: colors.faint, textDecorationLine: 'line-through' },
  chevron: { color: colors.faint, fontSize: 24, fontWeight: '300' },
  dot: { borderRadius: 4, height: 8, marginTop: 6, width: 8 },
  dotLarge: { height: 10, marginTop: 0, width: 10, borderRadius: 5 },
  summary: { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 9, minHeight: 50, paddingHorizontal: 14, paddingVertical: 12 },
  summaryLabel: { fontSize: 14, fontWeight: '900' },
  summaryText: { color: colors.muted, fontSize: 13 },
  alert: { flexDirection: 'row', gap: 12, paddingHorizontal: 14, paddingVertical: 13 },
  alertBar: { borderRadius: 2, width: 3 },
  alertTitle: { color: colors.text, fontSize: 15, fontWeight: '700', lineHeight: 20 },
  alertDetail: { color: colors.muted, fontSize: 13, lineHeight: 19, marginTop: 3 },
  alertAction: { fontSize: 13, fontWeight: '800', marginTop: 8 },
  day: { borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth, paddingBottom: 6, paddingTop: 12 },
  dayLabel: { color: colors.cyan, fontSize: 10, fontWeight: '900', letterSpacing: 1.3, marginBottom: 4, paddingHorizontal: 14 },
  dayEmpty: { color: colors.faint, fontSize: 13, paddingHorizontal: 14, paddingVertical: 8 },
  layover: { alignItems: 'center', flexDirection: 'row', gap: 10, marginLeft: 99, paddingBottom: 4 },
  layoverLine: { borderRadius: 1, height: 18, width: 2 },
  layoverText: { fontSize: 12, fontWeight: '700' },
  quickRow: { flexDirection: 'row', gap: 10, marginBottom: spacing.md },
  quickButton: { alignItems: 'center', backgroundColor: colors.surface, borderColor: colors.lineStrong, borderRadius: radii.md, borderWidth: 1, flex: 1, flexDirection: 'row', gap: 10, minHeight: 60, padding: 12 },
  quickTitle: { color: colors.text, fontSize: 14, fontWeight: '800' },
  quickBody: { color: colors.faint, fontSize: 11, marginTop: 2 },
  dayAdd: { justifyContent: 'center', marginHorizontal: 14, marginTop: 4, minHeight: 40, paddingLeft: 72 },
  dayAddText: { color: colors.cyan, fontSize: 13, fontWeight: '700' },
  todayCard: { borderColor: `${colors.gold}66` },
  todayHead: { alignItems: 'center', backgroundColor: 'rgba(214,184,94,0.08)', borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', gap: 12, padding: 14 },
  todayEyebrow: { color: colors.gold, fontSize: 10, fontWeight: '900', letterSpacing: 1.3 },
  todayTitle: { color: colors.text, fontSize: 18, fontWeight: '900', marginTop: 4 },
  todayLive: { alignItems: 'center', borderColor: `${colors.good}66`, borderRadius: radii.pill, borderWidth: 1, flexDirection: 'row', gap: 6, paddingHorizontal: 9, paddingVertical: 5 },
  todayLiveDot: { backgroundColor: colors.good, borderRadius: 4, height: 7, width: 7 },
  todayLiveText: { color: colors.good, fontSize: 9, fontWeight: '900', letterSpacing: 1 },
  todayFocus: { backgroundColor: colors.backgroundRaised, borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth, padding: 14 },
  todayFocusLabel: { color: colors.cyan, fontSize: 9, fontWeight: '900', letterSpacing: 1.3 },
  todayFocusTitle: { color: colors.text, fontSize: 17, fontWeight: '900', lineHeight: 23, marginTop: 5 },
  todayFocusMeta: { color: colors.muted, fontSize: 12, lineHeight: 17, marginTop: 4 },
  todayEmpty: { color: colors.muted, fontSize: 13, lineHeight: 19, padding: 14 },
  todaySchedule: { borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 3 },
  todayActions: { flexDirection: 'row', gap: 10, padding: 12 },
  todayButton: { alignItems: 'center', borderColor: colors.lineStrong, borderRadius: radii.sm, borderWidth: 1, flex: 1, justifyContent: 'center', minHeight: 44, paddingHorizontal: 10 },
  todayButtonPrimary: { backgroundColor: colors.cyan, borderColor: colors.cyan },
  todayButtonText: { color: colors.cyan, fontSize: 13, fontWeight: '900' },
  todayButtonPrimaryText: { color: colors.background },
  builderLead: { color: colors.text, fontSize: 16, fontWeight: '800', marginBottom: 4, paddingHorizontal: 2 },
  builderHelp: { color: colors.muted, fontSize: 13, lineHeight: 19, marginBottom: spacing.md, paddingHorizontal: 2 },
  readinessCard: { alignItems: 'center', flexDirection: 'row', gap: 13, padding: 14 },
  readinessBadge: { alignItems: 'center', borderRadius: 14, height: 44, justifyContent: 'center', width: 44 },
  readinessEyebrow: { color: colors.muted, fontSize: 10, fontWeight: '900', letterSpacing: 1.4 },
  readinessLabel: { fontSize: 17, fontWeight: '900', marginTop: 3 },
  readinessMeta: { color: colors.faint, fontSize: 12, fontWeight: '700', marginTop: 5 },
  intelligenceCard: { overflow: 'hidden' },
  intelligenceHead: { alignItems: 'center', borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', gap: 12, padding: 14 },
  intelligenceMark: { alignItems: 'center', backgroundColor: 'rgba(112,221,246,0.12)', borderColor: `${colors.cyan}55`, borderRadius: 12, borderWidth: 1, height: 42, justifyContent: 'center', width: 42 },
  intelligenceMarkText: { color: colors.cyan, fontSize: 10, fontWeight: '900', letterSpacing: 0.8 },
  intelligenceTitle: { color: colors.text, fontSize: 15, fontWeight: '800' },
  intelligenceEvidence: { color: colors.muted, fontSize: 12, marginTop: 4 },
  intelligenceSetup: { alignItems: 'center', backgroundColor: 'rgba(112,221,246,0.08)', borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: 'row', gap: 12, minHeight: 62, paddingHorizontal: 14, paddingVertical: 11 },
  intelligenceSetupTitle: { color: colors.text, fontSize: 14, fontWeight: '800' },
  intelligenceSetupMeta: { color: colors.muted, fontSize: 11, lineHeight: 16, marginTop: 3 },
  intelligenceSetupAction: { color: colors.cyan, fontSize: 13, fontWeight: '900' },
  intelligenceGas: { backgroundColor: colors.backgroundRaised, borderRadius: radii.sm, borderWidth: 1, margin: 14, padding: 12 },
  intelligenceGasLabel: { color: colors.muted, fontSize: 9, fontWeight: '900', letterSpacing: 1.2 },
  intelligenceGasValue: { fontSize: 18, fontWeight: '900', marginTop: 5 },
  intelligenceGasMeta: { color: colors.muted, fontSize: 11, lineHeight: 16, marginTop: 5 },
  intelligenceHint: { color: colors.muted, fontSize: 12, lineHeight: 18, paddingHorizontal: 14, paddingTop: 12 },
  intelligenceDisclaimer: { color: colors.faint, fontSize: 10, lineHeight: 15, paddingBottom: 14, paddingHorizontal: 14, paddingTop: 10 },
  tripHistory: { alignItems: 'center', borderTopColor: colors.line, borderTopWidth: StyleSheet.hairlineWidth, flexDirection: 'row', marginBottom: spacing.lg, paddingHorizontal: 4, paddingVertical: 13 },
  tripHistoryTitle: { color: colors.muted, fontSize: 13, fontWeight: '800' },
  tripHistoryMeta: { color: colors.faint, fontSize: 11, marginTop: 3 },
  leg: { alignItems: 'flex-start', flexDirection: 'row', gap: 10, paddingHorizontal: 14, paddingVertical: 9 },
  legQuiet: { paddingVertical: 6 },
  legTime: { paddingTop: 7, width: 62 },
  legTimeText: { color: colors.muted, fontSize: 12, fontWeight: '700' },
  legIcon: { alignItems: 'center', backgroundColor: 'rgba(112,221,246,0.1)', borderRadius: 10, height: 32, justifyContent: 'center', width: 32 },
  legIconQuiet: { backgroundColor: 'transparent' },
  legTitle: { color: colors.text, fontSize: 15, fontWeight: '700', lineHeight: 20, paddingTop: 5 },
  legTitleQuiet: { color: colors.muted, fontSize: 13, fontWeight: '600' },
  legSub: { color: colors.muted, fontSize: 12, lineHeight: 17, marginTop: 2 },
  addRowSplit: { borderTopColor: colors.line, borderTopWidth: StyleSheet.hairlineWidth },
  addRow: { alignItems: 'center', justifyContent: 'center', minHeight: 52, paddingHorizontal: 14 },
  packHead: { alignItems: 'center', flexDirection: 'row', gap: 12, paddingHorizontal: 14, paddingVertical: 12 },
  packPercent: { color: colors.cyan, fontSize: 20, fontWeight: '900' },
  packBar: { paddingHorizontal: 14, paddingVertical: 10 },
  check: { alignItems: 'center', flexDirection: 'row', gap: 12, minHeight: 50, paddingHorizontal: 14, paddingVertical: 10 },
  checkNested: { minHeight: 40, paddingLeft: 48, paddingVertical: 6 },
  box: { alignItems: 'center', borderColor: colors.lineStrong, borderRadius: 7, borderWidth: 1.5, height: 24, justifyContent: 'center', width: 24 },
  boxOn: { backgroundColor: colors.good, borderColor: colors.good },
  boxPartial: { borderColor: colors.good },
  boxDash: { backgroundColor: colors.good, borderRadius: 1, height: 2.5, width: 11 },
  checkLabel: { color: colors.text, fontSize: 15, fontWeight: '600' },
  checkLabelNested: { color: colors.muted, fontSize: 13 },
  checkDone: { color: colors.faint, textDecorationLine: 'line-through' },
  checkMeta: { color: colors.faint, fontSize: 11, marginTop: 2 },
  taskInputRow: { alignItems: 'center', flexDirection: 'row', gap: 8, padding: 10 },
  taskInput: { backgroundColor: colors.backgroundRaised, borderColor: colors.line, borderRadius: radii.sm, borderWidth: 1, color: colors.text, flex: 1, fontSize: 15, minHeight: 44, paddingHorizontal: 12 },
  taskAdd: { alignItems: 'center', backgroundColor: 'rgba(112,221,246,0.14)', borderRadius: radii.sm, justifyContent: 'center', minHeight: 44, paddingHorizontal: 16 },
  taskAddText: { color: colors.cyan, fontSize: 14, fontWeight: '800' },
  hint: { color: colors.faint, fontSize: 11, marginTop: 6, paddingHorizontal: 2 },
  notes: { color: colors.text, fontSize: 14, lineHeight: 21, marginBottom: 14 },
  empty: { color: colors.muted, fontSize: 13, lineHeight: 19, padding: 14 },
  emptyCard: { backgroundColor: colors.surface, borderColor: colors.line, borderRadius: radii.lg, borderWidth: 1, marginBottom: spacing.lg, padding: spacing.lg },
  emptyTitle: { color: colors.text, fontSize: 20, fontWeight: '900' },
  emptyBody: { color: colors.muted, fontSize: 14, lineHeight: 21, marginTop: 8 },
  emptyActions: { gap: 10, marginTop: spacing.md },
  emptyButton: { alignItems: 'center', backgroundColor: colors.backgroundRaised, borderColor: colors.lineStrong, borderRadius: radii.md, borderWidth: 1, flexDirection: 'row', gap: 10, minHeight: 52, paddingHorizontal: 14 },
  emptyButtonText: { color: colors.text, fontSize: 15, fontWeight: '700', flex: 1 },
  dived: { alignItems: 'center', borderColor: 'rgba(112,226,163,0.4)', flexDirection: 'row', gap: 12, padding: 14 },
  divedBadge: { alignItems: 'center', backgroundColor: colors.good, borderRadius: 18, height: 36, justifyContent: 'center', width: 36 },
  divedTitle: { color: colors.text, fontSize: 16, fontWeight: '800' },
  footerActions: { flexDirection: 'row', gap: 10, marginTop: spacing.sm },
  footerButton: { alignItems: 'center', borderColor: colors.lineStrong, borderRadius: radii.md, borderWidth: 1, flex: 1, justifyContent: 'center', minHeight: 48 },
  footerDanger: { borderColor: 'rgba(255,127,127,0.4)' },
  footerPrimary: { backgroundColor: 'rgba(112,221,246,0.14)', borderColor: colors.cyan },
  footerPrimaryText: { color: colors.cyan },
  footerText: { color: colors.muted, fontSize: 14, fontWeight: '800' },
  backdrop: { backgroundColor: 'rgba(2, 8, 16, 0.6)', flex: 1, justifyContent: 'flex-end' },
  pickerSheet: { backgroundColor: colors.backgroundRaised, borderColor: colors.lineStrong, borderTopLeftRadius: radii.lg, borderTopRightRadius: radii.lg, borderWidth: 1, gap: 10, maxHeight: '80%', padding: spacing.md },
  pickerTitle: { color: colors.text, fontSize: 18, fontWeight: '900', marginBottom: 4 },
  pickerList: { flexGrow: 0 },
  kindOption: { alignItems: 'center', backgroundColor: colors.surface, borderRadius: radii.md, borderWidth: 1, flexDirection: 'row', gap: 14, padding: 14 },
  kindIcon: { alignItems: 'center', borderRadius: 12, height: 46, justifyContent: 'center', width: 46 },
  kindTitle: { color: colors.text, fontSize: 16, fontWeight: '800' },
  kindBody: { color: colors.muted, fontSize: 13, lineHeight: 18, marginTop: 3 },
  setupOption: { alignItems: 'center', backgroundColor: colors.surface, borderColor: colors.line, borderRadius: radii.md, borderWidth: 1, flexDirection: 'row', gap: 12, marginBottom: 8, padding: 14 },
  setupOptionOn: { borderColor: colors.cyan },
  extraSheet: { maxHeight: '88%' },
  detach: { alignSelf: 'flex-end', marginBottom: 10, marginTop: -4, paddingHorizontal: 4 },
  detachText: { color: colors.danger, fontSize: 12, fontWeight: '700' },
  extraGroup: { color: colors.muted, fontSize: 10, fontWeight: '900', letterSpacing: 1.2, paddingHorizontal: 14, paddingTop: 12 },
  extraList: { flexShrink: 1 }, // a long locker scrolls; the Bring button stays on screen
  extraSave: { flex: 0, marginTop: 4 },
  setupNone: { alignItems: 'center', minHeight: 44, justifyContent: 'center' },
});
