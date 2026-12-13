import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ScreenHeader, SectionLabel } from '../components/AppShell';
import { Card, PrimaryButton, SecondaryButton } from '../components/Ui';
import { identifyPhoto } from '../lib/lensApi';
import LensDetails from '../features/diveLens/LensDetails';
import LensPhotoCrop from '../features/diveLens/LensPhotoCrop';
import { buildLensContext } from '../features/diveLens/lensContext';
import { prepareLensPhoto } from '../features/diveLens/preparePhoto';
import { findDivePhotoMatches, photoCapturedAt } from '../lib/diveLog/photoMatching';
import { loadAll, loadDive, saveDive } from '../lib/diveLog/storage';
import { colors, radii, shadow, spacing } from '../theme';

const CONFIDENCE_LABEL = { high: 'High confidence', medium: 'Medium confidence', low: 'Low confidence' };
const CATEGORY_LABEL = { marine_life: 'MARINE LIFE', gear: 'DIVE GEAR', unclear: 'UNIDENTIFIED' };

async function prepareAnalysisAsset(asset, crop) {
  return prepareLensPhoto(asset, ImageManipulator, crop);
}

function PickerOption({ icon, title, body, onPress }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={onPress} style={({ pressed }) => [styles.pickerOption, pressed && styles.pressed]}>
      <Text style={styles.pickerIcon}>{icon}</Text>
      <View style={styles.pickerCopy}>
        <Text style={styles.pickerTitle}>{title}</Text>
        <Text style={styles.pickerBody}>{body}</Text>
      </View>
    </Pressable>
  );
}

export default function DiveLensScreen({ onBack, onSignIn, signedIn = false, initialPhoto = null, initialDiveId = null }) {
  const insets = useSafeAreaInsets();
  const scrollRef = useRef(null);
  const [cropInteracting, setCropInteracting] = useState(false);
  const handleCropInteraction = useCallback((active) => {
    // Update the native scroll view immediately, as well as its React prop,
    // so a vertical crop drag cannot start scrolling between renders.
    scrollRef.current?.setNativeProps({ scrollEnabled: !active });
    setCropInteracting(active);
  }, []);
  const [photo, setPhoto] = useState(null);
  const [analysisPreviewUri, setAnalysisPreviewUri] = useState(null);
  const [status, setStatus] = useState('idle');
  const [result, setResult] = useState(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [diveMatch, setDiveMatch] = useState(null);
  const [linking, setLinking] = useState(false);
  const [linked, setLinked] = useState(false);

  const suggestDiveLink = async (asset, capturedAtOverride = null) => {
    const capturedAt = photoCapturedAt(asset, capturedAtOverride);
    if (initialDiveId && asset.uri === initialPhoto?.uri) {
      const dive = await loadDive(initialDiveId);
      if (dive) {
        setDiveMatch({ dive, asset, capturedAt, alreadyLinked: true });
        setLinked(true);
        return { context: buildLensContext(dive, capturedAt) };
      }
    }
    if (!capturedAt) return null;
    const matches = findDivePhotoMatches(asset, await loadAll(), capturedAt);
    if (matches[0]) setDiveMatch({ ...matches[0], asset, capturedAt });
    return matches[0] ? { match: matches[0], context: buildLensContext(matches[0].dive, capturedAt) } : null;
  };

  const runIdentify = async (asset, capturedAtOverride = null, crop = null) => {
    setPhoto(asset);
    setAnalysisPreviewUri(null);
    setResult(null);
    setDiveMatch(null);
    setLinked(false);
    setErrorMessage('');
    setStatus('loading');
    try {
      // Resolve a timestamp-matched dive alongside image prep. The coarse
      // context (water type, site label, month, nearby taxa) is sent with the
      // request; exact coordinates never leave the phone.
      const [analysisAsset, diveEvidence] = await Promise.all([
        prepareAnalysisAsset(asset, crop),
        suggestDiveLink(asset, capturedAtOverride),
      ]);
      setAnalysisPreviewUri(analysisAsset.analysisUri);
      const identified = await identifyPhoto({
        base64: analysisAsset.base64,
        mimeType: analysisAsset.mimeType || 'image/jpeg',
        context: diveEvidence?.context || null,
      });
      setResult(identified);
      setStatus('result');
    } catch (error) {
      setErrorMessage(error?.message || 'That photo could not be analyzed. Try a clearer, closer shot.');
      setStatus('error');
    }
  };

  const takePhoto = async () => {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) {
      Alert.alert('Camera access needed', 'Enable camera access for DMZ Scuba in your device settings to use Dive Lens.');
      return;
    }
    const capture = await ImagePicker.launchCameraAsync({ quality: 0.9, allowsEditing: true });
    if (capture.canceled || !capture.assets?.[0]) return;
    await runIdentify(capture.assets[0], new Date().toISOString());
  };

  const pickPhoto = async () => {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      Alert.alert('Photo access needed', 'Enable photo library access for DMZ Scuba in your device settings to use Dive Lens.');
      return;
    }
    const picked = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      exif: true,
      quality: 0.9,
      allowsEditing: true,
    });
    if (picked.canceled || !picked.assets?.[0]) return;
    await runIdentify(picked.assets[0]);
  };

  const linkToDive = async () => {
    if (!diveMatch?.dive?.id || !photo?.uri || linking) return;
    setLinking(true);
    try {
      const current = await loadDive(diveMatch.dive.id);
      if (!current) return;
      const photoId = photo.assetId || photo.uri;
      const existing = Array.isArray(current.photos) ? current.photos : [];
      if (!existing.some((item) => item.id === photoId || item.uri === photo.uri)) {
        await saveDive({
          ...current,
          photos: [...existing, {
            id: photoId,
            uri: photo.uri,
            assetId: photo.assetId || null,
            capturedAt: diveMatch.capturedAt,
            linkedAt: new Date().toISOString(),
            source: 'dive-lens',
          }],
        });
      }
      setLinked(true);
    } finally {
      setLinking(false);
    }
  };

  const reset = () => {
    setPhoto(null);
    setResult(null);
    setErrorMessage('');
    setStatus('idle');
  };

  return (
    <View style={styles.screen}>
      <ScreenHeader title="Dive Lens" onBack={onBack} />
      <ScrollView ref={scrollRef} scrollEnabled={!cropInteracting} contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 32 }]} showsVerticalScrollIndicator={false}>
        {status === 'idle' && (
          <>
            <SectionLabel>AI PHOTO ID</SectionLabel>
            <Text style={styles.title}>What am I looking at?</Text>
            <Text style={styles.subtitle}>Explore marine-life profiles or identify dive gear by type, configuration, and—when visible—brand and model.</Text>

            {signedIn ? (
              <>
                {initialPhoto ? (
                  <Card>
                    <LensPhotoCrop key={initialPhoto.uri} asset={initialPhoto} onInteractionChange={handleCropInteraction} onIdentify={(asset, crop) => runIdentify(asset, initialPhoto.capturedAt, crop)} />
                  </Card>
                ) : null}
                <PickerOption icon="📷" title="Take a photo" body="Use your camera to capture a creature or gear now." onPress={takePhoto} />
                <PickerOption icon="🖼️" title="Choose from library" body="Analyze a photo you already have saved." onPress={pickPhoto} />
              </>
            ) : (
              <Card style={styles.tipCard}>
                <Text style={styles.tipTitle}>Sign in to use Dive Lens</Text>
                <Text style={styles.tipBody}>{onSignIn ? 'Sign in to identify marine life and dive gear in your photos.' : 'Sign in from Account, then return to this photo to identify marine life or dive gear.'}</Text>
                <PrimaryButton label={onSignIn ? 'Sign in' : 'Back to photo'} onPress={onSignIn || onBack} style={styles.signInButton} />
              </Card>
            )}

            <Card style={styles.tipCard}>
              <Text style={styles.tipTitle}>Tips for a good ID</Text>
              <Text style={styles.tipBody}>For gear, include the complete item and keep logos or model labels readable. For marine life, show distinctive markings, fins, and body shape without approaching or disturbing it. One sharp subject works best.</Text>
            </Card>
            <Text style={styles.disclaimer}>AI identification is for educational purposes only. Never touch unfamiliar marine life—verify anything safety-critical, like a possible venomous or hazardous species, with your instructor or dive guide.</Text>
          </>
        )}

        {status !== 'idle' && photo && (
          <View style={styles.previewShell}>
            <Image source={{ uri: analysisPreviewUri || photo.uri }} style={styles.previewImage} resizeMode="contain" />
            {status === 'loading' && (
              <View style={styles.previewOverlay}>
                <ActivityIndicator color={colors.cyan} size="large" />
                <Text style={styles.previewOverlayText}>Identifying…</Text>
              </View>
            )}
          </View>
        )}

        {status === 'error' && (
          <Card style={styles.errorCard}>
            <Text style={styles.errorTitle}>Couldn’t identify that photo</Text>
            <Text style={styles.errorBody}>{errorMessage}</Text>
            <View style={styles.resultActions}>
              <SecondaryButton label={initialPhoto ? 'Adjust crop' : 'Try again'} onPress={reset} style={styles.resultButton} />
            </View>
          </Card>
        )}

        {status === 'result' && result && (
          <>
            <Card style={styles.resultCard}>
              <View style={styles.resultBadgeRow}>
                <View style={styles.categoryBadge}><Text style={styles.categoryBadgeText}>{CATEGORY_LABEL[result.category]}</Text></View>
                <Text style={styles.confidenceText}>{CONFIDENCE_LABEL[result.confidence]}</Text>
              </View>
              <Text style={styles.resultName}>{result.commonName}</Text>
              {result.scientificName && <Text style={styles.resultScientific}>{result.scientificName}</Text>}
              {result.description ? <Text style={styles.resultDescription}>{result.description}</Text> : null}
              {result.identificationLevel ? <Text style={styles.identificationLevel}>Identification level: {result.identificationLevel}</Text> : null}
            </Card>

            {result.safetyNote && (
              <Card style={styles.safetyCard}>
                <Text style={styles.safetyLabel}>⚠ SAFETY NOTE</Text>
                <Text style={styles.safetyBody}>{result.safetyNote}</Text>
              </Card>
            )}

            <LensDetails result={result} />

            {diveMatch && (
              <Card style={styles.linkCard}>
                <Text style={styles.linkLabel}>PHOTO + DIVE LOG</Text>
                <Text style={styles.linkTitle}>{linked ? 'Photo linked to this dive' : 'This photo may belong to a logged dive'}</Text>
                <Text style={styles.linkBody}>
                  {diveMatch.dive.site?.name || 'Logged dive'} · {new Date(diveMatch.dive.startTime).toLocaleDateString()}
                  {'\n'}{diveMatch.alreadyLinked ? 'Opened from this dive’s photos' : `Timestamp match: ${diveMatch.confidence === 'high' ? 'inside the dive' : 'near the dive'}`}
                </Text>
                {!linked && (
                  <View style={styles.linkActions}>
                    <PrimaryButton label={linking ? 'Linking…' : 'Link to this dive'} onPress={linkToDive} disabled={linking} style={styles.linkButton} />
                    <SecondaryButton label="Not now" onPress={() => setDiveMatch(null)} style={styles.linkButton} />
                  </View>
                )}
              </Card>
            )}

            {result.funFact && (
              <Card style={styles.factCard}>
                <Text style={styles.factLabel}>DID YOU KNOW</Text>
                <Text style={styles.factBody}>{result.funFact}</Text>
              </Card>
            )}

            <View style={styles.resultActions}>
              {initialPhoto ? <SecondaryButton label="Back to photo" onPress={onBack} style={styles.resultButtonFlex} /> : null}
              <PrimaryButton label={initialPhoto ? 'Adjust crop' : 'Scan another'} onPress={reset} style={styles.resultButtonFlex} />
            </View>
            <Text style={styles.disclaimer}>{result.category === 'gear'
              ? 'AI visual identification—not manufacturer verification or a gear inspection. A photo cannot establish condition, service status, compatibility, or safe operation. Confirm the label and manufacturer documentation before relying on an identification.'
              : 'AI-generated reference information, not a verified species record. Identification and ranges can be wrong. Do not touch marine life; verify safety-critical identification with your dive guide.'}</Text>
          </>
        )}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { backgroundColor: colors.background, flex: 1 },
  content: { paddingHorizontal: spacing.md, paddingTop: spacing.lg },
  title: { color: colors.text, fontSize: 29, fontWeight: '900', letterSpacing: -0.7, lineHeight: 34 },
  subtitle: { color: colors.muted, fontSize: 14, lineHeight: 21, marginBottom: spacing.lg, marginTop: 8 },
  pickerOption: { alignItems: 'center', backgroundColor: colors.surface, borderColor: colors.line, borderRadius: radii.lg, borderWidth: 1, flexDirection: 'row', marginBottom: 12, minHeight: 84, padding: 16, ...shadow },
  pickerIcon: { fontSize: 30, marginRight: 14, width: 36 },
  pickerCopy: { flex: 1 },
  pickerTitle: { color: colors.text, fontSize: 16, fontWeight: '800' },
  pickerBody: { color: colors.muted, fontSize: 12, lineHeight: 17, marginTop: 3 },
  pressed: { opacity: 0.8, transform: [{ scale: 0.99 }] },
  tipCard: { backgroundColor: '#0B2838', borderColor: 'rgba(112,221,246,.34)', marginTop: 4 },
  tipTitle: { color: colors.cyan, fontSize: 12, fontWeight: '900', letterSpacing: 0.6 },
  tipBody: { color: colors.text, fontSize: 13, lineHeight: 19, marginTop: 6 },
  signInButton: { marginTop: 14 },
  disclaimer: { color: colors.faint, fontSize: 11, lineHeight: 17, marginHorizontal: 4, marginTop: 16, textAlign: 'center' },
  previewShell: { borderColor: colors.lineStrong, borderRadius: radii.lg, borderWidth: 1, marginBottom: 12, overflow: 'hidden', ...shadow },
  previewImage: { backgroundColor: colors.surface, height: 280, width: '100%' },
  previewOverlay: { alignItems: 'center', backgroundColor: 'rgba(2,10,18,0.68)', bottom: 0, justifyContent: 'center', left: 0, position: 'absolute', right: 0, top: 0 },
  previewOverlayText: { color: colors.text, fontSize: 13, fontWeight: '800', marginTop: 10 },
  errorCard: { borderColor: 'rgba(255,127,127,0.4)' },
  errorTitle: { color: colors.danger, fontSize: 16, fontWeight: '800' },
  errorBody: { color: colors.muted, fontSize: 13, lineHeight: 19, marginTop: 6 },
  resultCard: {},
  resultBadgeRow: { alignItems: 'center', flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
  identificationLevel: { color: colors.muted, fontSize: 12, marginTop: 10, textTransform: 'capitalize' },
  categoryBadge: { backgroundColor: 'rgba(112,221,246,0.12)', borderColor: colors.cyan, borderRadius: radii.pill, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 5 },
  categoryBadgeText: { color: colors.cyan, fontSize: 10, fontWeight: '900', letterSpacing: 1 },
  confidenceText: { color: colors.muted, fontSize: 11, fontWeight: '700' },
  resultName: { color: colors.text, fontSize: 24, fontWeight: '900', letterSpacing: -0.4, marginTop: 12 },
  resultScientific: { color: colors.muted, fontSize: 14, fontStyle: 'italic', marginTop: 2 },
  resultDescription: { color: colors.text, fontSize: 14, lineHeight: 21, marginTop: 12 },
  safetyCard: { backgroundColor: 'rgba(255,127,127,0.08)', borderColor: 'rgba(255,127,127,0.4)' },
  safetyLabel: { color: colors.danger, fontSize: 11, fontWeight: '900', letterSpacing: 1 },
  safetyBody: { color: colors.text, fontSize: 13, lineHeight: 19, marginTop: 6 },
  factCard: { backgroundColor: '#0B2838', borderColor: 'rgba(112,221,246,.34)' },
  factLabel: { color: colors.cyan, fontSize: 10, fontWeight: '900', letterSpacing: 1.2 },
  factBody: { color: colors.text, fontSize: 13, lineHeight: 19, marginTop: 6 },
  linkCard: { backgroundColor: '#0B2838', borderColor: 'rgba(112,221,246,.34)' },
  linkLabel: { color: colors.cyan, fontSize: 10, fontWeight: '900', letterSpacing: 1.2 },
  linkTitle: { color: colors.text, fontSize: 16, fontWeight: '800', marginTop: 8 },
  linkBody: { color: colors.muted, fontSize: 13, lineHeight: 20, marginTop: 6 },
  linkActions: { flexDirection: 'row', gap: 9, marginTop: 12 },
  linkButton: { flex: 1 },
  resultActions: { flexDirection: 'row', gap: 9, marginTop: 4 },
  resultButton: { flex: 1 },
  resultButtonFlex: { flex: 1 },
});
