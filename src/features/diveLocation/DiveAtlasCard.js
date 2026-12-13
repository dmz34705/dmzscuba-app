import { useState } from 'react';
import { Image, Modal, Pressable, Text, View } from 'react-native';
import { catalogSite } from '../oceanAtlas/catalog';
import { validDiveCoordinate } from './manualLocation';

// Web Mercator at coastal scale. Wrap longitude across the date line.
function Preview({ latitude, longitude }) {
  const [width, measure] = useState(0);
  const [failed, fail] = useState(false);
  const n = 4096;
  if (failed || Math.abs(latitude) > 85.0511) return <Text style={{ color: '#bed4dc', padding: 12 }}>Map preview unavailable · Open Atlas for the location</Text>;
  const x = n * (longitude + 180) / 360;
  const y = n * (1 - Math.asinh(Math.tan(latitude * Math.PI / 180)) / Math.PI) / 2;
  const tiles = [];
  for (let i = Math.floor(x - width / 512); i <= x + width / 512; i++) {
    for (let j = Math.floor(y - 72 / 256); j <= y + 72 / 256; j++) {
      if (j < 0 || j >= n) continue;
      const uri = 'https://tile.openstreetmap.org/12/' + ((i + n) % n) + '/' + j + '.png';
      tiles.push(<Image accessible={false} key={uri} source={{ uri, headers: { 'User-Agent': 'DMZScuba/0.1 (www.dmzscuba.com)' } }} onError={() => fail(true)}
        style={{ position: 'absolute', width: 256, height: 256, left: width / 2 + (i - x) * 256, top: 72 + (j - y) * 256 }} />);
    }
  }
  return <View onLayout={e => measure(e.nativeEvent.layout.width)} style={{ height: 144, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }}>
    {width ? tiles : null}
    <View style={{ padding: 7, borderRadius: 24, backgroundColor: '#00354c55' }}>
      <View style={{ width: 20, height: 20, borderRadius: 10, borderWidth: 3, borderColor: 'white', backgroundColor: '#df2946' }} />
    </View>
    <Text style={{ position: 'absolute', right: 0, bottom: 0, backgroundColor: '#ffffffef', color: '#123', fontSize: 10, padding: 3 }}>© OpenStreetMap contributors</Text>
  </View>;
}

export default function DiveAtlasCard({ site, onOpenSettings, ...props }) {
  const [open, setOpen] = useState(false);
  const linked = site.siteId && site.siteSource !== 'mine' ? catalogSite(site.siteId) : null;
  const point = validDiveCoordinate(site.latitude, site.longitude) ? site : linked;
  const focus = validDiveCoordinate(point?.latitude, point?.longitude)
    ? { latitude: point.latitude, longitude: point.longitude, siteId: linked?.id || site.siteId, name: site.name || linked?.name || 'Logged dive' } : null;
  // Load only on demand. Atlas can itself open a logbook record.
  const Atlas = open ? require('../../screens/OceanAtlasScreen').default : null;
  return <>
    <Pressable accessibilityRole="button" accessibilityLabel={focus ? 'Open ' + focus.name + ' in Ocean Atlas' : 'Browse Ocean Atlas'}
      onPress={() => setOpen(true)} style={{ borderRadius: 16, overflow: 'hidden', backgroundColor: '#102535', marginBottom: 12 }}>
      {focus ? <Preview {...focus} /> : null}
      <View style={{ padding: 14 }}>
        <Text style={{ color: '#87edea', fontWeight: '800', fontSize: 16 }}>{focus ? 'Open site in Ocean Atlas  →' : 'Browse Ocean Atlas  →'}</Text>
        <Text style={{ color: '#bfd3df', marginTop: 4, fontSize: 13 }}>{focus
          ? focus.latitude.toFixed(5) + '°,  ' + focus.longitude.toFixed(5) + '°'
          : 'Edit this dive to choose a site or drop a pin.'}</Text>
      </View>
    </Pressable>
    {open ? <Modal animationType="slide" onRequestClose={() => setOpen(false)}>
      <Atlas {...props} focus={focus} onBack={() => setOpen(false)} onOpenSettings={() => { setOpen(false); onOpenSettings?.(); }} />
    </Modal> : null}
  </>;
}
