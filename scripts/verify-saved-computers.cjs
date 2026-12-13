const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const babel = require('@babel/core');
const { loadSourceModule } = require('./lib/load-source-module.cjs');

const root = path.join(__dirname, '..');
const selection = loadSourceModule(path.join(root, 'src/features/diveComputerDownload/deviceSelection.js'), path.join(root, 'src'));
let saved = [{ id: 'mine', name: 'Perdix' }];
let scanCallback;
const connections = [];
let permissions = true;
const manager = {
  stopDeviceScan() {},
  connectedDevices: async () => [],
  startDeviceScan: (_services, _options, callback) => { scanCallback = callback; },
  isDeviceConnected: async () => false,
  connectToDevice: async (id) => {
    connections.push(id);
    const device = { id, name: 'Perdix', isConnected: async () => true };
    device.discoverAllServicesAndCharacteristics = async () => device;
    return device;
  },
  onDeviceDisconnected: () => ({ remove() {} }),
  cancelDeviceConnection: async () => {},
};
const dependencies = {
  './deviceSelection': selection,
  './downloadOutcome': {},
  '../../lib/diveLog/storage': {
    loadKnownDevices: async () => saved.map((d) => ({ ...d })),
    forgetKnownDevice: async (id) => { saved = saved.filter((d) => d.id !== id); },
    saveLastDeviceId: async (name, id) => { saved = [...saved.filter((d) => d.id !== id), { id, name }]; },
    loadFingerprint: async () => null,
  },
  './computerLogFromDownload': {},
  './downloadReviewFlag': {},
  './downloadRunner': { primePairing: async () => {} },
  './diveComputerBle': {
    isBleSupported: true,
    getBleManager: () => manager,
    ensureBlePermissions: async () => permissions,
    waitForPoweredOn: async () => true,
    looksLikeDiveComputer: () => true,
    looksLikeSuunto: () => false,
    labelForKnownService: () => 'Shearwater',
    detectKnownService: async () => ({ timeSync: true }),
  },
};
const code = babel.transformSync(fs.readFileSync(path.join(root, 'src/features/diveComputerDownload/downloadService.js'), 'utf8'), {
  babelrc: false, configFile: false, plugins: ['@babel/plugin-transform-modules-commonjs'],
}).code;
const service = {};
vm.runInNewContext(code, {
  exports: service,
  require: (name) => { assert.ok(name in dependencies, `Unexpected dependency ${name}`); return dependencies[name]; },
  console: { log() {} }, setTimeout: () => 1, clearTimeout() {},
});
const ids = () => Array.from(service.getState().devices, (d) => d.id);

(async () => {
  await service.refreshSavedDevices();
  assert.equal(service.getState().savedDevices[0].id, 'mine');
  assert.equal(connections.length, 0, 'Opening the panel never connects or pairs.');
  await service.scan();
  scanCallback(null, { id: 'stranger', name: 'Perdix', rssi: -20 });
  scanCallback(null, { id: 'mine', name: 'Perdix', rssi: -90 });
  assert.deepEqual(ids(), ['mine'], 'Normal discovery cannot display an unsaved computer.');
  const staleCallback = scanCallback;
  service.stopScan();
  staleCallback(null, { id: 'late', name: 'Perdix' });
  assert.deepEqual(ids(), ['mine'], 'Stopped scans cannot mutate the list.');
  await service.connect('stranger', { name: 'Perdix' });
  assert.equal(service.getState().status, 'error');
  assert.equal(connections.length, 0, 'An unsaved target cannot trigger Bluetooth pairing through normal connect.');
  await service.scan({ mode: 'pair' });
  scanCallback(null, { id: 'stranger', name: 'Perdix', rssi: -20 });
  scanCallback(null, { id: 'other', name: 'Perdix', rssi: -40 });
  scanCallback(null, { id: 'stranger', name: 'Perdix', rssi: -95 });
  assert.deepEqual(ids(), ['stranger', 'other'], 'Signal changes cannot reorder discovery rows.');
  assert.equal(connections.length, 0, 'Pairing discovery still never connects on its own.');
  await Promise.all([
    service.connect('stranger', { name: 'Perdix', pairingConfirmed: true }),
    service.connect('other', { name: 'Perdix', pairingConfirmed: true }),
  ]);
  assert.deepEqual(connections, ['stranger'], 'A second tap cannot start a competing pairing request.');
  assert.equal(service.getState().connectedDevice.id, 'stranger');
  assert.deepEqual(saved.map((d) => d.id), ['mine', 'stranger']);
  await service.disconnect();
  await service.forgetDevice('stranger');
  assert.deepEqual(saved.map((d) => d.id), ['mine']);
  permissions = false;
  await service.connect('mine');
  assert.equal(service.getState().status, 'error');
  assert.deepEqual(connections, ['stranger'], 'Saved shortcuts respect Bluetooth permission.');
  console.log('Saved-computer service checks passed: discovery isolation, stable rows, stale callbacks, explicit pairing, duplicate taps, persistence, removal, and permissions.');
})().catch((error) => { console.error(error); process.exitCode = 1; });
