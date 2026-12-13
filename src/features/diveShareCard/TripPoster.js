import { forwardRef } from 'react';
import { Image, Platform, StyleSheet, Text, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';

import { getShareCardTheme } from './themes';

const mono = Platform.select({ ios: 'Menlo', android: 'monospace' });
const serif = Platform.select({ ios: 'Georgia', android: 'serif' });
const titleFonts = { techy: mono, blueprint: mono, mono, elegant: serif, sunset: serif };

export default forwardRef(function TripPoster({ trip, themeKey, options, textScale, coverZoom, width, height, photoUri, onPhotoReady, onPhotoError }, ref) {
  const unit = width / 360;
  const ink = '#F4F6E9';
  const theme = getShareCardTheme(themeKey);
  const mint = theme.swatch[1];
  const summary = options.detailKey === 'summary';
  const deepest = trip.depths.reduce((max, depth) => Math.max(max, depth || 0), 0);
  const chart = summary && deepest > 0 && trip.depths.length > 1 && trip.depths.length <= 64;
  const square = height <= width;

  const type = (size, color, weight) => ({ fontSize: size * unit * textScale, color, fontWeight: weight });
  const caption = { ...type(9, mint, '800'), letterSpacing: 1.3 * unit };
  return <View ref={ref} collapsable={false} style={{ width, height, overflow: 'hidden', backgroundColor: '#064457' }}>
    <LinearGradient colors={theme.gradient} style={StyleSheet.absoluteFill} />
    {photoUri ? <Image key={photoUri} source={{ uri: photoUri }} onLoad={onPhotoReady} onError={onPhotoError} resizeMode="cover" style={{ width, height, position: 'absolute', transform: [{ scale: coverZoom }] }} /> : null}
    <LinearGradient colors={[theme.gradient[2] + '99', theme.gradient[0] + '22', theme.gradient[1] + 'DD', theme.gradient[2]]} locations={[0, 0.25, 0.66, 1]} style={StyleSheet.absoluteFill} />
    <View style={{ flex: 1, padding: 23 * unit, justifyContent: 'space-between' }}>
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Text allowFontScaling={false} numberOfLines={1} style={[caption, { flexShrink: 1, marginRight: 8 }]}>{options.watermark}</Text>
        <Text allowFontScaling={false} style={caption}>{trip.days} DIVE {trip.days === 1 ? 'DAY' : 'DAYS'}</Text>
      </View>
      <View>
        <Text allowFontScaling={false} style={type(13, ink, '600')}>{trip.date}</Text>
        <Text allowFontScaling={false} adjustsFontSizeToFit numberOfLines={2} style={{ ...type(square ? 35 : 44, ink, '700'), fontFamily: titleFonts[themeKey], letterSpacing: -1.5 * unit, marginVertical: 6 * unit }}>{trip.title}</Text>
        {summary && trip.sites ? <Text allowFontScaling={false} numberOfLines={2} style={type(14, mint, '500')}>{trip.sites}</Text> : null}
        {chart ? <View style={{ marginTop: 12 * unit }}>
          <Text allowFontScaling={false} style={caption}>MAX DEPTH BY DIVE</Text>
          <View style={{ flexDirection: 'row', height: (square ? 22 : 35) * unit, alignItems: 'flex-start', gap: unit, marginTop: 4 * unit, borderTopWidth: 1, borderColor: mint }}>
            {trip.depths.map((depth, index) => <View key={index} style={{ flex: 1, maxWidth: 22 * unit, height: depth > 0 ? (square ? 20 : 32) * unit * depth / deepest : 0, backgroundColor: mint, opacity: depth === deepest ? 1 : 0.6 }} />)}
          </View>
        </View> : null}
        <View style={{ flexDirection: 'row', borderTopWidth: 1, borderTopColor: mint, paddingTop: 13 * unit, marginTop: 21 * unit, gap: 7 * unit }}>
          {trip.metrics.map(([label, value]) => <View key={label} style={{ flex: 1 }}>
            <Text allowFontScaling={false} adjustsFontSizeToFit numberOfLines={1} style={type(23, ink, '800')}>{value}</Text>
            <Text allowFontScaling={false} numberOfLines={1} adjustsFontSizeToFit style={caption}>{label}</Text>
          </View>)}
        </View>
      </View>
    </View>
  </View>;
});
