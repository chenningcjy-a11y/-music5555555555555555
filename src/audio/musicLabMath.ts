import { MusicLabSettings, StemSeparationRefineOptions, TrackStemsMeta } from '../types/music';
import { DEFAULT_MUSIC_LAB_SETTINGS } from '../utils/constants';

export interface MusicLabPreset {
  id: string;
  name: string;
  tag: string;
  description: string;
  patch: Partial<MusicLabSettings>;
}

export function clampNum(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

export function normalizeMusicLabSettings(
  raw?: Partial<MusicLabSettings> | null
): MusicLabSettings {
  const m = { ...DEFAULT_MUSIC_LAB_SETTINGS, ...(raw || {}) };
  return {
    enabled: Boolean(m.enabled),
    targetSampleRateHz: Math.round(clampNum(m.targetSampleRateHz, 6000, 48000)),
    bitDepth: Math.round(clampNum(m.bitDepth, 4, 24)),
    ditherAmount: Math.round(clampNum(m.ditherAmount, 0, 100)),
    playbackRate: Math.round(clampNum(m.playbackRate, 0.5, 2.0) * 100) / 100,
    preservesPitch: Boolean(m.preservesPitch),
    fineTuneCents: Math.round(clampNum(m.fineTuneCents, -1200, 1200)),
    highpassHz: Math.round(clampNum(m.highpassHz, 20, 2000)),
    highpassQ: Math.round(clampNum(m.highpassQ, 0.5, 10) * 10) / 10,
    lowpassHz: Math.round(clampNum(m.lowpassHz, 800, 20000)),
    lowpassQ: Math.round(clampNum(m.lowpassQ, 0.5, 10) * 10) / 10,
    midFocusFreqHz: Math.round(clampNum(m.midFocusFreqHz, 300, 5000)),
    midFocusGainDb: Math.round(clampNum(m.midFocusGainDb, -12, 12) * 10) / 10,
    subBassHarmonic: Math.round(clampNum(m.subBassHarmonic, 0, 100)),
    airPresenceGainDb: Math.round(clampNum(m.airPresenceGainDb, -12, 12) * 10) / 10,
    tubeDrive: Math.round(clampNum(m.tubeDrive, 0, 100)),
    compressorThresholdDb: Math.round(clampNum(m.compressorThresholdDb, -48, 0)),
    compressorRatio: Math.round(clampNum(m.compressorRatio, 1, 20) * 10) / 10,
    compressorAttackMs: Math.round(clampNum(m.compressorAttackMs, 1, 100)),
    compressorReleaseMs: Math.round(clampNum(m.compressorReleaseMs, 40, 800)),
    stereoPan: Math.round(clampNum(m.stereoPan, -100, 100)),
    labStereoWidth: Math.round(clampNum(m.labStereoWidth, 0, 200)),
    haasDelayMs: Math.round(clampNum(m.haasDelayMs, 0, 35) * 10) / 10,
    echoDelayMs: Math.round(clampNum(m.echoDelayMs, 40, 800)),
    echoFeedback: Math.round(clampNum(m.echoFeedback, 0, 75)),
    echoMix: Math.round(clampNum(m.echoMix, 0, 65)),
    reverbDecaySec: Math.round(clampNum(m.reverbDecaySec, 0.4, 5.5) * 10) / 10,
    reverbWet: Math.round(clampNum(m.reverbWet, 0, 80)),
    monoFold: Boolean(m.monoFold),
    phaseInvertRight: Boolean(m.phaseInvertRight),
    outputTrimDb: Math.round(clampNum(m.outputTrimDb, -12, 6) * 10) / 10,
  };
}

/**
 * Pure reference quantizer for testing sample quantization & dither behavior.
 */
export function quantizeSampleValue(
  sample: number,
  bitDepth: number,
  ditherValue = 0
): number {
  const safeBits = clampNum(Math.round(bitDepth), 4, 24);
  if (safeBits >= 24) return clampNum(sample, -1, 1);
  const levels = Math.pow(2, safeBits - 1);
  const stepped = Math.round((sample + ditherValue) * levels) / levels;
  return clampNum(stepped, -1, 1);
}

/**
 * Builds an asymmetric analog tube/tape waveshaper transfer curve for WaveShaperNode.
 */
export function buildTubeSaturationCurve(drivePct: number, samples = 1024): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(new ArrayBuffer(samples * 4));
  const amount = clampNum(drivePct, 0, 100) / 100;
  if (amount <= 0.005) {
    for (let i = 0; i < samples; i++) {
      curve[i] = (i / (samples - 1)) * 2 - 1;
    }
    return curve;
  }
  const k = 1 + amount * 14;
  const norm = Math.tanh(k * 0.85);
  for (let i = 0; i < samples; i++) {
    const x = (i / (samples - 1)) * 2 - 1;
    // Slight even-harmonic asymmetry creates warm tube character
    const biased = x + amount * 0.08 * (x * x);
    curve[i] = clampNum(Math.tanh(biased * k) / Math.max(0.01, norm), -1, 1);
  }
  return curve;
}

export const MUSIC_LAB_PRESETS: MusicLabPreset[] = [
  {
    id: 'reference-clean',
    name: '母带透明直通',
    tag: '48kHz / 24bit',
    description: '高解析原声采样 + 轻柔保护性动态控制，适合精细监听原曲质感',
    patch: {
      ...DEFAULT_MUSIC_LAB_SETTINGS,
      enabled: true,
    },
  },
  {
    id: 'vintage-12bit',
    name: '12-Bit 经典采样机',
    tag: '22kHz / 12bit',
    description: '致敬 90s MPC / SP-1200 硬件采样器，带 22kHz 重采样颗粒感与轻电子管暖色',
    patch: {
      ...DEFAULT_MUSIC_LAB_SETTINGS,
      enabled: true,
      targetSampleRateHz: 22050,
      bitDepth: 12,
      ditherAmount: 35,
      lowpassHz: 11200,
      subBassHarmonic: 24,
      tubeDrive: 28,
      compressorThresholdDb: -16,
      compressorRatio: 4.0,
    },
  },
  {
    id: 'lofi-tape',
    name: 'Lo-Fi 磁带低采',
    tag: '11kHz / 8bit',
    description: '低采样率折叠 + 温暖低通滤波与磁带饱和，一秒进入午夜 Lo-Fi 律动',
    patch: {
      ...DEFAULT_MUSIC_LAB_SETTINGS,
      enabled: true,
      targetSampleRateHz: 11025,
      bitDepth: 8,
      ditherAmount: 45,
      highpassHz: 90,
      lowpassHz: 4600,
      tubeDrive: 44,
      reverbDecaySec: 2.2,
      reverbWet: 22,
      echoDelayMs: 260,
      echoFeedback: 30,
      echoMix: 14,
    },
  },
  {
    id: 'slowed-reverb',
    name: 'Slowed + 巨幕混响',
    tag: '0.84x 变速',
    description: '关闭音高锁定后的经典磁带慢放变调 + 宏大音乐厅混响与立体声扩展',
    patch: {
      ...DEFAULT_MUSIC_LAB_SETTINGS,
      enabled: true,
      playbackRate: 0.84,
      preservesPitch: false,
      lowpassHz: 14500,
      subBassHarmonic: 32,
      labStereoWidth: 132,
      reverbDecaySec: 4.2,
      reverbWet: 38,
      echoDelayMs: 340,
      echoFeedback: 24,
      echoMix: 12,
    },
  },
  {
    id: 'nightcore-speed',
    name: 'Nightcore 疾速升调',
    tag: '1.22x 加速',
    description: '解除音高锁定并提速至 1.22 倍，增强高频空气感与紧凑压缩律动',
    patch: {
      ...DEFAULT_MUSIC_LAB_SETTINGS,
      enabled: true,
      playbackRate: 1.22,
      preservesPitch: false,
      airPresenceGainDb: 4.5,
      compressorThresholdDb: -18,
      compressorRatio: 4.5,
      labStereoWidth: 118,
    },
  },
  {
    id: 'tube-vinyl',
    name: '黑胶电子管暖声',
    tag: '44.1kHz · 模拟韵味',
    description: '保留高采样细腻度同时叠加强化偶次谐波与次低频厚实度，人声丝滑温润',
    patch: {
      ...DEFAULT_MUSIC_LAB_SETTINGS,
      enabled: true,
      targetSampleRateHz: 44100,
      bitDepth: 16,
      ditherAmount: 15,
      highpassHz: 32,
      lowpassHz: 15800,
      midFocusFreqHz: 1200,
      midFocusGainDb: 2.0,
      subBassHarmonic: 38,
      tubeDrive: 36,
      haasDelayMs: 6,
      reverbDecaySec: 1.4,
      reverbWet: 12,
    },
  },
  {
    id: 'telephone-narrow',
    name: '老式电话 / 无线电波',
    tag: '8kHz 窄带',
    description: '极窄带通聚焦人声中频 (380Hz - 3.1kHz) + 8kHz 电话机采样限制',
    patch: {
      ...DEFAULT_MUSIC_LAB_SETTINGS,
      enabled: true,
      targetSampleRateHz: 8000,
      bitDepth: 8,
      ditherAmount: 20,
      highpassHz: 380,
      highpassQ: 1.4,
      lowpassHz: 3100,
      lowpassQ: 1.6,
      midFocusFreqHz: 1600,
      midFocusGainDb: 5.5,
      tubeDrive: 48,
      monoFold: true,
    },
  },
  {
    id: 'stadium-haas',
    name: '体育场超宽空间感',
    tag: 'Haas + 延迟混响',
    description: 'Haas 微延迟声场拉宽至 160%，叠加律动回声与大型空间混响',
    patch: {
      ...DEFAULT_MUSIC_LAB_SETTINGS,
      enabled: true,
      labStereoWidth: 160,
      haasDelayMs: 14,
      echoDelayMs: 280,
      echoFeedback: 34,
      echoMix: 20,
      reverbDecaySec: 3.4,
      reverbWet: 32,
      airPresenceGainDb: 2.5,
    },
  },
];

export interface StemParameterChip {
  label: string;
  value: string;
}

export function formatStemRefineChips(meta: TrackStemsMeta): StemParameterChip[] {
  const chips: StemParameterChip[] = [];
  const opts: StemSeparationRefineOptions | undefined = meta.refineOptions;
  const preset = opts?.qualityPreset || meta.qualityPreset;
  if (preset) {
    chips.push({
      label: '精细策略',
      value:
        preset === 'ultra-clean'
          ? '高纯净降噪'
          : preset === 'preserve-harmony'
          ? '保留和声混响'
          : '均衡标准',
    });
  }
  if (opts?.bleedSuppression !== undefined) {
    chips.push({ label: '串音抑制', value: `${Math.round(opts.bleedSuppression * 100)}%` });
  }
  if (opts?.subBassCutoffHz !== undefined) {
    chips.push({ label: '高通截频', value: `${Math.round(opts.subBassCutoffHz)} Hz` });
  }
  if (opts?.centerVocalFocus !== undefined) {
    chips.push({ label: '人声聚焦', value: `${Math.round(opts.centerVocalFocus * 100)}%` });
  }
  if (opts?.deEsserStrength !== undefined) {
    chips.push({ label: '齿音抑制', value: `${Math.round(opts.deEsserStrength * 100)}%` });
  }
  if (opts?.reverbTailKeep !== undefined) {
    chips.push({ label: '混响保留', value: `${Math.round(opts.reverbTailKeep * 100)}%` });
  }
  if (opts?.overlapSamples !== undefined) {
    chips.push({ label: '重叠窗长', value: `${opts.overlapSamples}` });
  }
  if (opts?.aiProviderName) {
    chips.push({
      label: 'AI 协同',
      value: opts.aiModelUsed ? `${opts.aiProviderName} (${opts.aiModelUsed})` : opts.aiProviderName,
    });
  }
  return chips;
}
