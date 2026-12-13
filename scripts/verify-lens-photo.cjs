const assert = require('node:assert/strict');
const { loadSourceModule } = require('./lib/load-source-module.cjs');
const { prepareLensPhoto, MAX_LENS_IMAGE_CHARS } = loadSourceModule('./src/features/diveLens/preparePhoto.js', './src');
const { lensCropRect } = loadSourceModule('./src/features/diveLens/analysisCrop.js', './src');

function engine(width, height, sizes = [100], fail = false) {
  const resize = [], released = [], crops = [], actions = [];
  let saves = 0;
  const context = {
    reset() { actions.push('reset'); },
    crop(value) { crops.push(value); actions.push('crop'); },
    resize(value) { resize.push(value); actions.push('resize'); }, release() { released.push('context'); },
    async renderAsync() {
      return { width, height, release() { released.push('image'); }, async saveAsync(options) {
        assert.equal(options.format, 'jpeg');
        if (fail) throw new Error('Decode failure');
        return { base64: 'a'.repeat(sizes[Math.min(saves++, sizes.length - 1)]) };
      } };
    },
  };
  return { resize, released, crops, actions, ImageManipulator: { manipulate: () => context }, SaveFormat: { JPEG: 'jpeg' } };
}
(async () => {
  const crop = { aspectKey: 'original', zoom: 4, panX: 0, panY: 0 };
  assert.deepEqual(lensCropRect(crop, { width: 6000, height: 4000 }), { originX: 2250, originY: 1500, width: 1500, height: 1000 });
  const focused = engine(6000, 4000);
  const originalAsset = { uri: 'file://gallery', assetId: 'original-id', capturedAt: 'saved-time' };
  const analysis = await prepareLensPhoto(originalAsset, focused, crop);
  assert.deepEqual(focused.actions, ['reset', 'crop', 'resize'], 'Crop the source before reducing the AI upload.');
  assert.deepEqual(focused.crops[0], { originX: 2250, originY: 1500, width: 1500, height: 1000 });
  assert.equal(analysis.uri, originalAsset.uri);
  assert.equal(analysis.assetId, originalAsset.assetId);
  assert.equal(analysis.capturedAt, originalAsset.capturedAt);
  const tight = engine(1200, 800);
  await prepareLensPhoto(originalAsset, tight, crop);
  assert.deepEqual(tight.resize, [], 'Do not upscale a small crop.');
  for (const size of [{ width: 6000, height: 4000 }, { width: 4000, height: 6000 }]) {
    for (const panX of [-100, 0, 100]) for (const panY of [-100, 0, 100]) {
      const rect = lensCropRect({ ...crop, aspectKey: 'square', panX, panY }, size);
      assert.equal(rect.width, rect.height);
      assert.ok(rect.originX >= 0 && rect.originY >= 0);
      assert.ok(rect.originX + rect.width <= size.width && rect.originY + rect.height <= size.height);
    }
  }
  const cropRetry = engine(6000, 4000, [MAX_LENS_IMAGE_CHARS + 1, 100]);
  await prepareLensPhoto(originalAsset, cropRetry, crop);
  assert.deepEqual(cropRetry.actions, ['reset', 'crop', 'resize', 'reset', 'crop', 'resize'], 'Each retry starts from the original source crop.');
  for (const [w, h, expected] of [[6000, 4000, { width: 1280 }], [4000, 6000, { height: 1280 }]]) {
    const native = engine(w, h);
    const result = await prepareLensPhoto({ uri: 'file://original', capturedAt: 'saved-time' }, native);
    assert.deepEqual(native.resize, [expected]);
    assert.equal(result.uri, 'file://original');
    assert.equal(result.capturedAt, 'saved-time');
    assert.equal(result.mimeType, 'image/jpeg');
    assert.equal(native.released.length, 3);
  }
  const small = engine(640, 480);
  await prepareLensPhoto({ uri: 'file://small', width: 9000 }, small);
  assert.deepEqual(small.resize, [], 'Use decoded dimensions; do not upscale small images.');
  const retry = engine(6000, 4000, [MAX_LENS_IMAGE_CHARS + 1, 100]);
  await prepareLensPhoto({ uri: 'file://large' }, retry);
  assert.deepEqual(retry.resize, [{ width: 1280 }, { width: 960 }]);
  const oversized = engine(6000, 4000, [MAX_LENS_IMAGE_CHARS + 1]);
  await assert.rejects(prepareLensPhoto({ uri: 'file://large' }, oversized), /could not be reduced/);
  assert.equal(oversized.released.length, 4);
  const failed = engine(1000, 1000, [100], true);
  await assert.rejects(prepareLensPhoto({ uri: 'file://broken' }, failed), /Decode failure/);
  assert.equal(failed.released.length, 3);
  console.log('Lens photo preparation checks passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
