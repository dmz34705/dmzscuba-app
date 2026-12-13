import { useEffect, useState } from 'react';
import { ActivityIndicator, Image, StyleSheet, Text, View } from 'react-native';
import Slider from '@react-native-community/slider';
import * as ImageManipulator from 'expo-image-manipulator';
import CropSurface from '../divePhotoShare/CropSurface';
import { cropFrameRatio, cropLayout, DEFAULT_CROP, MAX_ZOOM, normalizeCrop } from '../divePhotoShare/photoOverlayOptions';
import { PrimaryButton, SecondaryButton } from '../../components/Ui';
import { colors } from '../../theme';

export default function LensPhotoCrop({ asset, onIdentify, onInteractionChange }) {
  const [size, setSize] = useState(null);
  const [error, setError] = useState('');
  const [crop, setCrop] = useState(DEFAULT_CROP);
  const [availableWidth, setAvailableWidth] = useState(0);
  useEffect(() => () => onInteractionChange?.(false), [onInteractionChange]);

  useEffect(() => {
    let active = true;
    const context = ImageManipulator.ImageManipulator.manipulate(asset.uri);
    let image;
    (async () => {
      try {
        image = await context.renderAsync();
        if (!(image.width > 0 && image.height > 0)) throw new Error('Photo could not be opened.');
        if (active) setSize({ width: image.width, height: image.height });
      } catch {
        if (active) setError('Couldn’t open the crop preview. You can still try the full photo.');
      } finally {
        image?.release();
        context.release();
      }
    })();
    return () => { active = false; };
  }, [asset.uri]);

  const ratio = size ? cropFrameRatio(crop, size) : 1;
  const width = Math.min(availableWidth, 340 / ratio);
  const height = width * ratio;
  const layout = size && width > 0 ? cropLayout(crop, size, width, height) : null;
  const update = (next) => setCrop(normalizeCrop(next, size));

  return (
    <View onLayout={(event) => setAvailableWidth(event.nativeEvent.layout.width)}>
      <Text style={styles.title}>Frame your subject</Text>
      <Text style={styles.hint}>Pinch to zoom and drag to center the creature or gear. Only the area inside the frame is sent for identification.</Text>
      {layout ? (
        <View style={styles.center}>
          <CropSurface enabled crop={crop} onCropChange={update} photoSize={size} frameWidth={width} frameHeight={height} onInteractionChange={onInteractionChange}>
            <View style={[styles.frame, { width, height }]}>
              <Image source={{ uri: asset.uri }} accessibilityLabel="Photo crop for identification" resizeMode="stretch" style={{ position: 'absolute', width: layout.imageWidth, height: layout.imageHeight, left: layout.left + layout.offsetX, top: layout.top + layout.offsetY }} />
              <View pointerEvents="none" style={styles.outline} />
            </View>
          </CropSurface>
        </View>
      ) : error ? <Text style={styles.hint}>{error}</Text> : <ActivityIndicator color={colors.cyan} style={styles.loading} />}
      {size ? (
        <>
          <Text style={styles.zoom}>Zoom · {crop.zoom.toFixed(1)}×</Text>
          <View
            onTouchStartCapture={() => onInteractionChange?.(true)}
            onTouchEndCapture={(event) => { if (event.nativeEvent.touches.length === 0) onInteractionChange?.(false); }}
            onTouchCancelCapture={() => onInteractionChange?.(false)}
          >
            <Slider accessibilityLabel="Identification photo zoom" minimumValue={1} maximumValue={MAX_ZOOM} value={crop.zoom} onSlidingStart={() => onInteractionChange?.(true)} onSlidingComplete={() => onInteractionChange?.(false)} onValueChange={(zoom) => update({ ...crop, zoom })} minimumTrackTintColor={colors.cyan} maximumTrackTintColor={colors.line} thumbTintColor={colors.cyan} />
          </View>
          <View style={styles.actions}>
            <SecondaryButton label="Original shape" selected={crop.aspectKey === 'original'} onPress={() => update({ ...crop, aspectKey: 'original' })} style={styles.button} />
            <SecondaryButton label="Square" selected={crop.aspectKey === 'square'} onPress={() => update({ ...crop, aspectKey: 'square' })} style={styles.button} />
          </View>
          <SecondaryButton label="Reset crop" onPress={() => setCrop(DEFAULT_CROP)} style={styles.reset} />
        </>
      ) : null}
      <PrimaryButton label="Identify this photo" disabled={!layout && !error} onPress={() => onIdentify(asset, layout ? crop : null)} />
      <Text style={styles.footnote}>Your original photo stays unchanged.</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  title: { color: colors.text, fontSize: 18, fontWeight: '800' },
  hint: { color: colors.muted, fontSize: 13, lineHeight: 19, marginVertical: 10 },
  center: { alignItems: 'center' },
  frame: { overflow: 'hidden', backgroundColor: colors.background },
  outline: { ...StyleSheet.absoluteFillObject, borderColor: colors.cyan, borderWidth: 1 },
  loading: { marginVertical: 32 },
  zoom: { color: colors.text, fontSize: 13, marginTop: 14 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 8 },
  button: { flex: 1 },
  reset: { marginVertical: 10 },
  footnote: { color: colors.muted, fontSize: 11, textAlign: 'center', marginTop: 10 },
});
