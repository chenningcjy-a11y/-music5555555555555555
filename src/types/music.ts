export type NavPage =
  | 'player'
  | 'search'
  | 'album-cover'
  | 'library'
  | 'stems'
  | 'playlists'
  | 'lyrics'
  | 'mv'
  | 'ai-mv-sync'
  | 'audio'
  | 'music-lab'
  | 'ai'
  | 'tasks'
  | 'fonts'
  | 'karaoke'
  | 'settings';

export type RepeatMode = 'off' | 'all' | 'one';

export type QualityMode = 'original' | 'high' | 'lossless' | 'auto';

export type EqPresetName =
  | '标准'
  | '流行'
  | '摇滚'
  | '古典'
  | '爵士'
  | '电子'
  | '人声增强'
  | '低音增强'
  | '自定义';

export type ThemePresetId = 'burgundy' | 'violet' | 'emerald' | 'adaptive';

export type AnimationIntensity = 'low' | 'balanced' | 'high';

export type LyricJumpStyle = 'silk' | 'spring' | 'wave' | 'bloom' | 'glide';

export interface LyricWord {
  time: number; // seconds
  text: string;
}

export interface LyricLine {
  id: string;
  time: number; // seconds
  text: string;
  translation?: string;
  words?: LyricWord[]; // Populated ONLY when true word-level timestamps exist
}

export interface TrackColorPalette {
  primary: string; // hex e.g. #e8437f
  secondary: string; // hex e.g. #7c2ae8
  deep: string; // hex dark tint e.g. #210712
  rgbPrimary: [number, number, number];
  rgbSecondary: [number, number, number];
}

export interface TrackMetadata {
  id: string;
  title: string;
  artist: string;
  composer?: string;
  album: string;
  duration: number; // seconds
  format: string; // MP3, FLAC, WAV, AAC, M4A, OGG, OPUS
  mimeType: string;
  fileSize: number; // bytes
  bitrate?: number; // bps
  sampleRate?: number; // Hz
  bitsPerSample?: number; // e.g. 16, 24
  channels?: number;
  coverDataUrl?: string;
  palette: TrackColorPalette;
  favorite: boolean;
  lyricsRaw?: string;
  lyricsOffsetMs: number;
  addedAt: number;
  isDemo?: boolean;
}

export interface ArtistAvatarCandidate {
  url: string;
  source: string;
  label?: string;
}

export interface ArtistAvatarRecord {
  artistKey: string;
  artistName: string;
  dataUrl?: string;
  sourceUrl?: string;
  sourceName?: string;
  candidates?: ArtistAvatarCandidate[];
  fetchedAt: number;
  notFound?: boolean;
  isCustom?: boolean;
}

export interface Playlist {
  id: string;
  name: string;
  description?: string;
  trackIds: string[];
  createdAt: number;
  updatedAt: number;
}

export interface AudioDspSettings {
  masterEnabled: boolean;
  qualityMode: QualityMode;
  surroundEnabled: boolean;
  surroundWidth: number; // 0 to 100
  surroundIntensity: number; // 0 to 100
  headphoneOptimize: boolean;
  eqPreset: EqPresetName;
  eqGains: [number, number, number, number, number, number, number]; // dB for 60, 150, 400, 1k, 2.4k, 6k, 15k
  bassBoost: number; // 0 to 12 dB
  trebleBoost: number; // 0 to 12 dB
  vocalEnhance: number; // 0 to 10 dB
  reverbMix: number; // 0 to 100 %
  stereoWidth: number; // 0 to 100 %
  loudnessNormalization: boolean;
  vocalAccompanimentBalance: number; // -100 (vocal 0%, bg 100%) to 0 (both 100%) to +100 (vocal 100%, bg 0%)
  stemModeActive: boolean; // false = 原始音频, true = 分离音频 (AI 双轨混音)
  vocalGain: number; // 0 to 200 (%)
  instrumentalGain: number; // 0 to 200 (%)
  vocalMuted: boolean;
  instrumentalMuted: boolean;
}

export interface SavedAudioPreset {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  settings: AudioDspSettings;
}

export type SeparationEngineMode = 'auto' | 'local' | 'server';

export type BuiltInMdxModelId =
  | 'UVR-MDX-NET-Voc_FT'
  | 'UVR-MDX-NET-Inst_HQ_5'
  | 'UVR-MDX-NET-Inst_HQ_4'
  | 'UVR-MDX-NET-Inst_HQ_3'
  | 'UVR_MDXNET_Main'
  | 'Kim_Vocal_2'
  | 'Kim_Vocal_1'
  | 'UVR_MDXNET_KARA_2'
  | 'UVR-MDX-Ensemble'
  | 'UVR-MDX-HQ5-Ensemble'
  | 'UVR-MDX-Kim-Ensemble';

export type StemSeparationQuality =
  | 'ultra-clean'
  | 'balanced'
  | 'preserve-harmony';

export interface StemSeparationRefineOptions {
  mdxModelId?: BuiltInMdxModelId;
  qualityPreset?: StemSeparationQuality;
  subBassCutoffHz?: number;
  bleedSuppression?: number;
  centerVocalFocus?: number;
  deEsserStrength?: number;
  reverbTailKeep?: number;
  overlapSamples?: number;
  aiProviderName?: string;
  aiModelUsed?: string;
  aiAdvisorSummary?: string;
}

export type SeparationStatus =
  | 'idle'
  | 'downloading-model'
  | 'decoding'
  | 'separating'
  | 'encoding'
  | 'completed'
  | 'cancelled'
  | 'error';

export interface TrackStemsRecord {
  versionId?: string;
  trackId: string;
  vocalBlob: Blob;
  instrumentalBlob: Blob;
  modelId: string;
  modelName: string;
  engineUsed: 'local-webgpu' | 'local-wasm' | 'server-onnx';
  duration: number;
  createdAt: number;
  qualityPreset?: StemSeparationQuality;
  aiAdvisorSummary?: string;
  refineOptions?: StemSeparationRefineOptions;
}

export interface TrackStemsMeta {
  versionId?: string;
  trackId: string;
  modelId: string;
  modelName: string;
  engineUsed: 'local-webgpu' | 'local-wasm' | 'server-onnx';
  duration: number;
  createdAt: number;
  vocalSizeBytes: number;
  instrumentalSizeBytes: number;
  qualityPreset?: StemSeparationQuality;
  aiAdvisorSummary?: string;
  refineOptions?: StemSeparationRefineOptions;
}

export interface SeparationProgressState {
  status: SeparationStatus;
  trackId: string | null;
  progress: number; // 0..100
  stageLabel: string;
  detailLabel?: string;
  engineLabel?: string;
  error?: string;
}

export type FontPresetId = 'modern' | 'editorial' | 'rounded' | 'mono' | 'classic';

export type LiquidGlassPresetId =
  | 'original'
  | 'ios27-crystal'
  | 'ios27-frost'
  | 'ios27-prism'
  | 'ios27-velvet'
  | 'custom';

export type LiquidGlassPlacementMode = 'all' | 'custom';

export type LiquidGlassTargetKey =
  | 'lyrics'
  | 'playerTitles'
  | 'navigation'
  | 'headers'
  | 'cards';

export type LiquidTypographyTargets = Record<LiquidGlassTargetKey, boolean>;

export interface LiquidTypographySettings {
  enabled: boolean;
  presetId: LiquidGlassPresetId;
  fontPreset: FontPresetId | 'follow';
  placementMode: LiquidGlassPlacementMode;
  targets: LiquidTypographyTargets;
  fontScalePct: number; // 80 to 145
  fontWeight: number; // 300 to 800
  letterSpacingEm: number; // -0.04 to 0.14
  lineHeight: number; // 1.15 to 1.95
  glassTranslucencyPct: number; // 15 to 100
  glassBlurPx: number; // 0 to 32
  specularIntensityPct: number; // 0 to 100
  refractionChromaticPct: number; // 0 to 100
  depthShadowPct: number; // 0 to 100
  liquidTintStrengthPct: number; // 0 to 100
  glassBackdropPill: boolean; // iOS 27 optical refractive plate behind active lyrics/labels
  textureMode?: LiquidButtonTexture; // matches fullscreen button texture: crystal | frosted | prism
  tintMode?: LiquidButtonTint; // matches fullscreen button tint: cover | clear | rose
  motionMode?: LiquidButtonMotion; // matches fullscreen button motion: jelly | subtle | static
  followButtonStyle?: boolean; // default true: keep font optics synced with fullscreen button settings
}

export interface PersonalizationSettings {
  themePreset: ThemePresetId;
  fontPreset: FontPresetId;
  customGlobalFont?: {
    family: string;
    label?: string;
    category?: string;
    cssUrl?: string;
    fallback?: string;
  } | null;
  liquidTypography?: LiquidTypographySettings;
  followCoverColor: boolean;
  dynamicBackgroundGlow: boolean;
  glowIntensity: number; // 0 to 100
  animationIntensity: AnimationIntensity;
  reducedMotion?: boolean;
  enableGlassBlur?: boolean; // Toggle heavy backdrop-filter blur effects globally
  showBackgroundBlobs?: boolean; // Toggle 4 large animated background gradient blobs
  showBackgroundRipples?: boolean; // Toggle fullscreen background ripple canvas
  showBilingualLyrics: boolean;
  showWordSync: boolean;
  lyricJumpStyle?: LyricJumpStyle;
  showVinylParticles?: boolean;
  showLiquidWave: boolean;
  aiTranslationEngine?: string; // providerId or 'default'
  aiTranslationModel?: string;
  importMode?: 'lean' | 'full'; // 'lean' = 仅导入音源与封面 (精简导入)
  mvBackgroundEnabled?: boolean;
  mvShowOnMainPage?: boolean; // Show MV softly on the main player page without entering fullscreen
  mvStandaloneOnly?: boolean;
  mvBlurPx?: number;
  mvOpacityPct?: number;
  mvUiFadeInSec?: number; // Global UI fade-in duration/lead time (s) before music resumes
  mvUiFadeOutSec?: number; // Global UI fade-out duration/lead time (s) before mid-break or outro
  mvSkipIntro?: boolean; // Global skip MV intro directly to song start
  mvSkipMidBreak?: boolean; // Global skip all MV mid-break segments
  mvSkipOutro?: boolean; // Global skip MV outro and play next song immediately
  liquidButtonTexture?: LiquidButtonTexture;
  liquidButtonTint?: LiquidButtonTint;
  liquidButtonMotion?: LiquidButtonMotion;
}

export type LiquidButtonTexture = 'crystal' | 'frosted' | 'prism';
export type LiquidButtonTint = 'cover' | 'clear' | 'rose';
export type LiquidButtonMotion = 'jelly' | 'subtle' | 'static';

export interface MvMidBreakRange {
  id: string;
  label?: string;
  audioTriggerSec: number; // Song audio timestamp (s) where music pauses for MV non-audio segment
  mvStartSec: number; // MV timestamp (s) where non-audio segment begins
  mvEndSec: number; // MV timestamp (s) where singing/music resumes
}

export interface TrackMvTimelineConfig {
  introEnabled: boolean;
  introEndSec: number; // MV time (s) where song audio 0:00 begins
  midBreaks: MvMidBreakRange[];
  outroEnabled: boolean;
  outroEndSec?: number; // Optional MV end timestamp; defaults to full video duration
  fadeTransitionSec: number; // Lead/fade time (s) for UI & background blur transition
  syncOffsetSec: number; // Fine manual sync offset (s)
  playbackRateAdjust: number; // Micro speed trim (0.98 ~ 1.02)
}

export type MvTheaterPhase = 'normal' | 'intro' | 'mid-break' | 'outro';

export interface TrackMvMeta {
  id: string;
  trackId: string;
  title: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  durationSec: number;
  sourceType: 'local' | 'url';
  externalUrl?: string;
  addedAt: number;
  isActive: boolean;
  blurPx: number;
  opacityPct: number;
  timeline: TrackMvTimelineConfig;
}

export interface TrackMvRecord extends TrackMvMeta {
  videoBlob?: Blob;
}

export interface PlaybackPrefs {
  volume: number; // 0 to 1
  muted: boolean;
  shuffle: boolean;
  repeat: RepeatMode;
  lastTrackId?: string;
}

export interface AudioAnalysisFrame {
  bass: number; // 0..1
  mid: number; // 0..1
  high: number; // 0..1
  volume: number; // 0..1
  frequencies: Uint8Array;
  waveform: Uint8Array;
}

export interface PendingMvTimelineRecord {
  id: string;
  trackId?: string;
  trackTitle?: string;
  trackArtist?: string;
  mvTitle: string;
  fileName: string;
  mimeType?: string;
  fileSizeBytes?: number;
  durationSec?: number;
  blurPx: number;
  opacityPct: number;
  timeline: TrackMvTimelineConfig;
  savedAt: number;
}

export interface BackupSelectionOptions {
  includeTracksMeta: boolean;
  includeTrackAudio: boolean;
  includePlaylists: boolean;
  includeMvTimelines: boolean;
  includeMvVideos: boolean;
  includeStems: boolean;
  includeAudioSettings: boolean;
  includePersonalization: boolean;
  includeAiData: boolean;
}

export type WebMusicSourceId = 'netease' | 'joox' | 'kuwo' | 'kugou' | 'audius';

export interface WebSongSearchResult {
  id: string;
  source: WebMusicSourceId;
  sourceLabel: string;
  title: string;
  artist: string;
  album: string;
  durationSec?: number;
  picId?: string;
  picUrl?: string;
  urlId: string;
  lyricId?: string;
}

export interface WebSongResolveResult {
  ok: boolean;
  source: WebMusicSourceId;
  urlId: string;
  audioUrl: string;
  bitrateKbps?: number;
  sizeBytes?: number;
  mimeType: string;
  isLikelyTrial?: boolean;
  coverUrl?: string;
  lyricsRaw?: string;
  error?: string;
}

export interface AlbumCoverCandidate {
  id: string;
  url: string;
  thumbUrl: string;
  title: string;
  artist: string;
  album: string;
  source: string;
  resolution?: string;
  releaseYear?: string;
}

export interface MusicLabSettings {
  enabled: boolean;
  // Sampling & Quantization
  targetSampleRateHz: number; // 6000 to 48000 Hz
  bitDepth: number; // 4 to 24 bits
  ditherAmount: number; // 0 to 100 %
  playbackRate: number; // 0.5 to 2.0 x
  preservesPitch: boolean;
  fineTuneCents: number; // -1200 to +1200 cents (applies to stem buffer sources / varispeed mode)
  // Frequency Filters & Harmonics
  highpassHz: number; // 20 to 2000 Hz
  highpassQ: number; // 0.5 to 10
  lowpassHz: number; // 800 to 20000 Hz
  lowpassQ: number; // 0.5 to 10
  midFocusFreqHz: number; // 300 to 5000 Hz
  midFocusGainDb: number; // -12 to +12 dB
  subBassHarmonic: number; // 0 to 100 %
  airPresenceGainDb: number; // -12 to +12 dB
  // Saturation & Dynamics
  tubeDrive: number; // 0 to 100 %
  compressorThresholdDb: number; // -48 to 0 dB
  compressorRatio: number; // 1 to 20
  compressorAttackMs: number; // 1 to 100 ms
  compressorReleaseMs: number; // 40 to 800 ms
  // Space, Delay & Channel Matrix
  stereoPan: number; // -100 to +100
  labStereoWidth: number; // 0 to 200 %
  haasDelayMs: number; // 0 to 35 ms
  echoDelayMs: number; // 40 to 800 ms
  echoFeedback: number; // 0 to 75 %
  echoMix: number; // 0 to 65 %
  reverbDecaySec: number; // 0.4 to 5.5 s
  reverbWet: number; // 0 to 80 %
  monoFold: boolean;
  phaseInvertRight: boolean;
  outputTrimDb: number; // -12 to +6 dB
}


