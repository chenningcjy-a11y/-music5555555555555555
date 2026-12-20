import {
  AudioDspSettings,
  EqPresetName,
  FontPresetId,
  LiquidGlassPresetId,
  LiquidTypographySettings,
  LyricJumpStyle,
  MusicLabSettings,
  PersonalizationSettings,
  PlaybackPrefs,
  TrackColorPalette,
} from '../types/music';

export const EQ_BANDS: { freq: number; label: string }[] = [
  { freq: 60, label: '60Hz' },
  { freq: 150, label: '150Hz' },
  { freq: 400, label: '400Hz' },
  { freq: 1000, label: '1kHz' },
  { freq: 2400, label: '2.4kHz' },
  { freq: 6000, label: '6kHz' },
  { freq: 15000, label: '15kHz' },
];

export const EQ_PRESETS: Record<
  Exclude<EqPresetName, '自定义'>,
  [number, number, number, number, number, number, number]
> = {
  标准: [0, 0, 0, 0, 0, 0, 0],
  流行: [-1, 2, 4, 3, 1, 2, 3],
  摇滚: [5, 3, -1, 1, 3, 5, 4],
  古典: [4, 2, 0, 1, 2, 3, 5],
  爵士: [3, 2, 1, 2, 3, 2, 3],
  电子: [6, 4, 1, -1, 2, 4, 5],
  人声增强: [-3, -1, 2, 5, 6, 3, 1],
  低音增强: [7, 5, 2, 0, 0, 1, 1],
};

export const DEFAULT_AUDIO_SETTINGS: AudioDspSettings = {
  masterEnabled: true,
  qualityMode: 'auto',
  surroundEnabled: false,
  surroundWidth: 65,
  surroundIntensity: 55,
  headphoneOptimize: true,
  eqPreset: '标准',
  eqGains: [0, 0, 0, 0, 0, 0, 0],
  bassBoost: 0,
  trebleBoost: 0,
  vocalEnhance: 0,
  reverbMix: 0,
  stereoWidth: 50,
  loudnessNormalization: true,
  vocalAccompanimentBalance: 0,
  stemModeActive: false,
  vocalGain: 100,
  instrumentalGain: 100,
  vocalMuted: false,
  instrumentalMuted: false,
};

export const DEFAULT_MUSIC_LAB_SETTINGS: MusicLabSettings = {
  enabled: false,
  targetSampleRateHz: 48000,
  bitDepth: 24,
  ditherAmount: 0,
  playbackRate: 1.0,
  preservesPitch: true,
  fineTuneCents: 0,
  highpassHz: 20,
  highpassQ: 0.7,
  lowpassHz: 20000,
  lowpassQ: 0.7,
  midFocusFreqHz: 1400,
  midFocusGainDb: 0,
  subBassHarmonic: 0,
  airPresenceGainDb: 0,
  tubeDrive: 0,
  compressorThresholdDb: -12,
  compressorRatio: 2.5,
  compressorAttackMs: 8,
  compressorReleaseMs: 180,
  stereoPan: 0,
  labStereoWidth: 100,
  haasDelayMs: 0,
  echoDelayMs: 220,
  echoFeedback: 25,
  echoMix: 0,
  reverbDecaySec: 1.8,
  reverbWet: 0,
  monoFold: false,
  phaseInvertRight: false,
  outputTrimDb: 0,
};

export const DEFAULT_LIQUID_TYPOGRAPHY: LiquidTypographySettings = {
  enabled: false,
  presetId: 'original',
  fontPreset: 'follow',
  placementMode: 'custom',
  targets: {
    lyrics: true,
    playerTitles: true,
    navigation: false,
    headers: false,
    cards: false,
  },
  fontScalePct: 100,
  fontWeight: 500,
  letterSpacingEm: 0,
  lineHeight: 1.45,
  glassTranslucencyPct: 78,
  glassBlurPx: 18,
  specularIntensityPct: 82,
  refractionChromaticPct: 36,
  depthShadowPct: 64,
  liquidTintStrengthPct: 42,
  glassBackdropPill: false,
};

export interface LiquidTypographyPresetDef {
  id: Exclude<LiquidGlassPresetId, 'custom'>;
  name: string;
  subtitle: string;
  values: Omit<LiquidTypographySettings, 'placementMode' | 'targets' | 'fontPreset'>;
}

export const LIQUID_TYPOGRAPHY_PRESETS: LiquidTypographyPresetDef[] = [
  {
    id: 'original',
    name: '原样还原',
    subtitle: '关闭液态光学效果，保持系统初始干净排版',
    values: {
      enabled: false,
      presetId: 'original',
      fontScalePct: 100,
      fontWeight: 500,
      letterSpacingEm: 0,
      lineHeight: 1.45,
      glassTranslucencyPct: 100,
      glassBlurPx: 0,
      specularIntensityPct: 0,
      refractionChromaticPct: 0,
      depthShadowPct: 0,
      liquidTintStrengthPct: 0,
      glassBackdropPill: false,
    },
  },
  {
    id: 'ios27-crystal',
    name: 'iOS 27 通透水晶',
    subtitle: '清澈晶透字形配顶部镜面高光与纯光学折射质感',
    values: {
      enabled: true,
      presetId: 'ios27-crystal',
      fontScalePct: 104,
      fontWeight: 550,
      letterSpacingEm: 0.01,
      lineHeight: 1.48,
      glassTranslucencyPct: 84,
      glassBlurPx: 18,
      specularIntensityPct: 88,
      refractionChromaticPct: 34,
      depthShadowPct: 68,
      liquidTintStrengthPct: 40,
      glassBackdropPill: false,
    },
  },
  {
    id: 'ios27-frost',
    name: '极地冰雾磨砂',
    subtitle: '柔润冰雾透光字形，漫射柔光与高对比度景深',
    values: {
      enabled: true,
      presetId: 'ios27-frost',
      fontScalePct: 102,
      fontWeight: 600,
      letterSpacingEm: 0.015,
      lineHeight: 1.5,
      glassTranslucencyPct: 90,
      glassBlurPx: 24,
      specularIntensityPct: 74,
      refractionChromaticPct: 18,
      depthShadowPct: 76,
      liquidTintStrengthPct: 26,
      glassBackdropPill: false,
    },
  },
  {
    id: 'ios27-prism',
    name: '虹彩棱镜折射',
    subtitle: '强化字体边缘光学色散与主题流彩辉光，纯净无框',
    values: {
      enabled: true,
      presetId: 'ios27-prism',
      fontScalePct: 108,
      fontWeight: 600,
      letterSpacingEm: 0.02,
      lineHeight: 1.52,
      glassTranslucencyPct: 76,
      glassBlurPx: 20,
      specularIntensityPct: 96,
      refractionChromaticPct: 82,
      depthShadowPct: 70,
      liquidTintStrengthPct: 78,
      glassBackdropPill: false,
    },
  },
  {
    id: 'ios27-velvet',
    name: '夜幕悬浮轻羽',
    subtitle: '无衬底纯光学悬浮字效，轻量通透高雅字距',
    values: {
      enabled: true,
      presetId: 'ios27-velvet',
      fontScalePct: 104,
      fontWeight: 450,
      letterSpacingEm: 0.03,
      lineHeight: 1.56,
      glassTranslucencyPct: 86,
      glassBlurPx: 14,
      specularIntensityPct: 72,
      refractionChromaticPct: 24,
      depthShadowPct: 82,
      liquidTintStrengthPct: 35,
      glassBackdropPill: false,
    },
  },
];

export function resolveFontFamilyCss(preset: FontPresetId): string {
  switch (preset) {
    case 'editorial':
      return '"Fraunces", "Lora", "Songti SC", "SimSun", serif';
    case 'rounded':
      return '"DM Sans", "Outfit", "PingFang SC", "Noto Sans SC", sans-serif';
    case 'mono':
      return '"JetBrains Mono", monospace';
    case 'classic':
      return 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    case 'modern':
    default:
      return '"Plus Jakarta Sans", "PingFang SC", "Noto Sans SC", sans-serif';
  }
}

export function resolveLiquidTypography(
  personalization?: Partial<PersonalizationSettings> | null
): LiquidTypographySettings {
  const raw = personalization?.liquidTypography;
  return {
    ...DEFAULT_LIQUID_TYPOGRAPHY,
    ...(raw || {}),
    targets: {
      ...DEFAULT_LIQUID_TYPOGRAPHY.targets,
      ...(raw?.targets || {}),
    },
  };
}

export const DEFAULT_PERSONALIZATION: PersonalizationSettings = {
  themePreset: 'adaptive',
  fontPreset: 'modern',
  liquidTypography: DEFAULT_LIQUID_TYPOGRAPHY,
  followCoverColor: true,
  dynamicBackgroundGlow: true,
  glowIntensity: 75,
  animationIntensity: 'balanced',
  reducedMotion: false,
  enableGlassBlur: true,
  showBackgroundBlobs: true,
  showBackgroundRipples: true,
  showBilingualLyrics: true,
  showWordSync: true,
  lyricJumpStyle: 'silk',
  showVinylParticles: false,
  showLiquidWave: true,
  aiTranslationEngine: 'default',
  aiTranslationModel: '',
  importMode: 'lean',
  mvBackgroundEnabled: true,
  mvStandaloneOnly: false,
  mvBlurPx: 0,
  mvOpacityPct: 100,
  mvUiFadeInSec: 1.0,
  mvUiFadeOutSec: 1.0,
};

export const DEFAULT_PLAYBACK_PREFS: PlaybackPrefs = {
  volume: 0.85,
  muted: false,
  shuffle: false,
  repeat: 'all',
};

export const DEFAULT_PALETTE: TrackColorPalette = {
  primary: '#e8437f',
  secondary: '#8b3dff',
  deep: '#1b0610',
  rgbPrimary: [232, 67, 127],
  rgbSecondary: [139, 61, 255],
};

export const LYRIC_JUMP_STYLE_OPTIONS: {
  id: LyricJumpStyle;
  name: string;
  tag: string;
  desc: string;
}[] = [
  {
    id: 'silk',
    name: '丝滑流韵',
    tag: '经典优雅',
    desc: '柔顺阻尼曲线轻盈推移，如丝绸拂过般自然落位，耐看且沉浸',
  },
  {
    id: 'spring',
    name: '灵动弹性',
    tag: 'Q弹跃动',
    desc: '带细腻回弹过冲的活力弹跳，当前歌词轻快上跃，节奏感鲜明',
  },
  {
    id: 'wave',
    name: '律动波浪',
    tag: '涟漪起伏',
    desc: '伴随弧线微摆与层叠错峰涟漪依次浮起，灵动如水波荡漾',
  },
  {
    id: 'bloom',
    name: '光影绽放',
    tag: '电影景深',
    desc: '从柔雾景深中轻柔聚焦缩放绽放，呈现影院级聚光字幕质感',
  },
  {
    id: 'glide',
    name: '轻盈跃升',
    tag: '羽翼舒展',
    desc: '斜向轻跃并微倾归正，带有悬浮呼吸感，适合抒情与空灵曲风',
  },
];

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const totalSec = Math.floor(seconds);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb < 1) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${mb.toFixed(1)} MB`;
}

export function formatSampleRate(hz?: number): string {
  if (!hz) return '未知';
  return `${(hz / 1000).toFixed(hz % 1000 === 0 ? 0 : 1)} kHz`;
}

export function formatBitrate(bps?: number): string {
  if (!bps) return '未知';
  return `${Math.round(bps / 1000)} kbps`;
}
