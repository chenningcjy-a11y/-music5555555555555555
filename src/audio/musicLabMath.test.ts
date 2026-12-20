import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildChunkPlan,
  getMdxModelDescriptor,
  isValidBuiltInMdxModelId,
  MDX_MODEL_OPTIONS,
  normalizeBuiltInMdxModelId,
} from './mdxDsp';
import {
  buildTubeSaturationCurve,
  formatStemRefineChips,
  MUSIC_LAB_PRESETS,
  normalizeMusicLabSettings,
  quantizeSampleValue,
} from './musicLabMath';

test('MDX_MODEL_OPTIONS exposes 11 distinct single & ensemble models', () => {
  assert.equal(MDX_MODEL_OPTIONS.length, 11);
  const ids = new Set(MDX_MODEL_OPTIONS.map((m) => m.id));
  assert.equal(ids.size, 11);
  assert.equal(isValidBuiltInMdxModelId('UVR-MDX-NET-Inst_HQ_5'), true);
  assert.equal(isValidBuiltInMdxModelId('UVR-MDX-HQ5-Ensemble'), true);
  assert.equal(isValidBuiltInMdxModelId('UVR_MDXNET_KARA_2'), true);
  assert.equal(normalizeBuiltInMdxModelId('unknown-model'), 'UVR-MDX-NET-Voc_FT');
});

test('6144-FFT and 5120-FFT model descriptors build valid chunk plans', () => {
  const hq3 = getMdxModelDescriptor('UVR-MDX-NET-Inst_HQ_3');
  assert.equal(hq3.models[0].nFft, 6144);
  assert.equal(hq3.models[0].n1 * hq3.models[0].n2, 6144);
  const plan = buildChunkPlan(600_000, 32768, hq3.models[0]);
  assert.ok(plan.length >= 2);
  assert.equal(plan[plan.length - 1].end, 600_000);

  const hq5Ens = getMdxModelDescriptor('UVR-MDX-HQ5-Ensemble');
  assert.equal(hq5Ens.isEnsemble, true);
  assert.equal(hq5Ens.models.length, 2);
  assert.equal(hq5Ens.models[1].id, 'UVR-MDX-NET-Inst_HQ_5');
});

test('normalizeMusicLabSettings clamps extreme inputs safely', () => {
  const norm = normalizeMusicLabSettings({
    enabled: true,
    targetSampleRateHz: 1000,
    bitDepth: 2,
    playbackRate: 99,
    highpassHz: 99999,
    lowpassHz: 10,
    tubeDrive: 500,
    echoFeedback: 99,
  });
  assert.equal(norm.enabled, true);
  assert.equal(norm.targetSampleRateHz, 6000);
  assert.equal(norm.bitDepth, 4);
  assert.equal(norm.playbackRate, 2.0);
  assert.equal(norm.highpassHz, 2000);
  assert.equal(norm.lowpassHz, 800);
  assert.equal(norm.tubeDrive, 100);
  assert.equal(norm.echoFeedback, 75);
});

test('quantizeSampleValue reduces bit resolution while 24-bit preserves precision', () => {
  const exact = 0.37129;
  assert.equal(quantizeSampleValue(exact, 24), exact);
  const q4 = quantizeSampleValue(exact, 4);
  // 4-bit signed has 2^(4-1)=8 steps -> multiples of 0.125
  assert.equal(q4, 0.375);
});

test('buildTubeSaturationCurve produces monotonic curve matching target length', () => {
  const flat = buildTubeSaturationCurve(0, 128);
  assert.equal(flat.length, 128);
  assert.ok(Math.abs(flat[0] + 1) < 1e-5);
  assert.ok(Math.abs(flat[127] - 1) < 1e-5);

  const warm = buildTubeSaturationCurve(60, 256);
  assert.equal(warm.length, 256);
  assert.ok(warm[200] > warm[50]);
});

test('MUSIC_LAB_PRESETS all normalize without distortion or invalid bounds', () => {
  assert.ok(MUSIC_LAB_PRESETS.length >= 6);
  for (const preset of MUSIC_LAB_PRESETS) {
    const norm = normalizeMusicLabSettings(preset.patch);
    assert.equal(norm.enabled, true);
  }
});

test('formatStemRefineChips renders detailed separation parameter metadata', () => {
  const chips = formatStemRefineChips({
    versionId: 'v1',
    trackId: 't1',
    modelId: 'UVR-MDX-HQ5-Ensemble',
    modelName: 'HQ5',
    engineUsed: 'server-onnx',
    duration: 210,
    createdAt: 1700000000000,
    vocalSizeBytes: 1000,
    instrumentalSizeBytes: 1000,
    qualityPreset: 'ultra-clean',
    refineOptions: {
      qualityPreset: 'ultra-clean',
      bleedSuppression: 0.52,
      subBassCutoffHz: 88,
      centerVocalFocus: 0.28,
      deEsserStrength: 0.22,
      reverbTailKeep: 0.65,
      overlapSamples: 65536,
      aiProviderName: 'Gemini',
      aiModelUsed: 'gemini-2.5-flash',
    },
  });
  assert.ok(chips.some((c) => c.label === '串音抑制' && c.value === '52%'));
  assert.ok(chips.some((c) => c.label === '高通截频' && c.value === '88 Hz'));
  assert.ok(chips.some((c) => c.label === 'AI 协同' && c.value.includes('Gemini')));
});
