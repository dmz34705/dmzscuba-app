import { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { colors, radii } from '../../theme';
import { Field } from './parts';

// Descriptive cylinder labels only; no volume/working-pressure assumptions.
const SIZES = [
  ['AL80', 'AL 80'], ['Steel100', 'Steel 100'], ['AL100', 'AL 100'],
  ['AL63', 'AL 63'], ['Steel80', 'Steel 80'], ['Steel120', 'Steel 120'],
  ['12 L', '12 L'], ['15 L', '15 L'],
];

export default function TankSizePicker({ value, onChange }) {
  const [custom, setCustom] = useState(Boolean(value && !SIZES.some(([size]) => size === value)));
  return <View style={{ marginBottom: 12 }}>
    <Text style={styles.heading}>Tank size</Text>
    <View style={styles.options}>
      {SIZES.map(([size, label]) => {
        const selected = !custom && value === size;
        return <Pressable key={size} accessibilityRole="button" accessibilityState={{ selected }} onPress={() => { setCustom(false); onChange(size); }} style={[styles.option, selected && styles.selected]}>
          <Text style={[styles.label, selected && { color: colors.cyan }]}>{label}</Text>
        </Pressable>;
      })}
      <Pressable accessibilityRole="button" accessibilityState={{ selected: custom }} onPress={() => { setCustom(true); if (!custom) onChange(''); }} style={[styles.option, custom && styles.selected]}>
        <Text style={[styles.label, custom && { color: colors.cyan }]}>Custom</Text>
      </Pressable>
    </View>
    {custom ? <Field label="Custom tank size" value={value} onChangeText={onChange} placeholder="e.g. LP85 or 10 L" style={{ marginTop: 10, marginBottom: 0 }} /> : null}
  </View>;
}

const styles = StyleSheet.create({
  heading: { color: colors.muted, fontSize: 12, fontWeight: '700', marginBottom: 6 },
  options: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  option: { minHeight: 44, paddingHorizontal: 12, justifyContent: 'center', borderWidth: 1, borderColor: colors.lineStrong, borderRadius: radii.sm, backgroundColor: colors.surface },
  selected: { borderColor: colors.cyan, backgroundColor: 'rgba(112, 221, 246, 0.16)' },
  label: { color: colors.text, fontSize: 14, fontWeight: '700' },
});
