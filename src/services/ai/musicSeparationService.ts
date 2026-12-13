import {
  encodeStereoWav,
  getPresetRefineDefaults,
  MDX_MODEL_CONFIG,
} from '../../audio/mdxDsp';
import { StemServiceKind } from '../../types/ai';
import {
  SeparationEngineMode,
  StemSeparationQuality,
  StemSeparationRefineOptions,
  TrackMetadata,
  TrackStemsRecord,
} from '../../types/music';
import { formatFileSize, formatTime } from '../../utils/constants';
import { getAudioBlob, saveTrackStems } from '../storage';
import { fetchStemServices } from './providerManager';

const SUPPORTED_FORMATS = new Set([
  'MP3',
  'FLAC',
  'WAV',
  'AAC',
  'M4A',
  'OGG',
  'OPUS',
  'WEBM',
]);

export interface ServerStemJobDto {
  id: string;
  taskId?: string;
  sourceTrackId?: string;
  sourceTrackTitle?: string;
  sourceTrackArtist?: string;
  status:
    | 'queued'
    | 'downloading-model'
    | 'decoding'
    | 'separating'
    | 'encoding'
    | 'paused'
    | 'completed'
    | 'cancelled'
    | 'interrupted'
    | 'error';
  progress: number;
  stageLabel: string;
  detailLabel?: string;
  stepLabel?: string;
  currentChunk?: number;
  totalChunks?: number;
  estimatedRemainingSec: number | null;
  paused: boolean;
  cancelled: boolean;
  error?: string;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  vocalReady: boolean;
  instrumentalReady: boolean;
  vocalSizeBytes?: number;
  instrumentalSizeBytes?: number;
  refineOptions?: StemSeparationRefineOptions;
}

export interface TrackSeparationPreflight {
  ok: boolean;
  format: string;
  fileSizeBytes: number;
  durationSec: number;
  serviceId?: string;
  serviceName: string;
  serviceKind: StemServiceKind;
  aiProviderId?: string;
  qualityPreset?: StemSeparationQuality;
  error?: string;
}

export async function checkStemSeparationPreflight(
  track: TrackMetadata | null,
  options?: {
    serviceIdOverride?: string;
    aiProviderIdOverride?: string;
  }
): Promise<TrackSeparationPreflight> {
  if (!track) {
    return {
      ok: false,
      format: '-',
      fileSizeBytes: 0,
      durationSec: 0,
      serviceName: '未选择曲目',
      serviceKind: 'none',
      error: '请先选择一首本地音频曲目',
    };
  }

  const fmt = (track.format || '').toUpperCase();
  if (!SUPPORTED_FORMATS.has(fmt)) {
    return {
      ok: false,
      format: fmt || '未知',
      fileSizeBytes: track.fileSize,
      durationSec: track.duration,
      serviceName: '-',
      serviceKind: 'none',
      error: `格式 ${fmt || '未知'} 不受支持，请导入 MP3 / FLAC / WAV / AAC / M4A / OGG / OPUS 文件`,
    };
  }

  if (track.fileSize > 140 * 1024 * 1024) {
    return {
      ok: false,
      format: fmt,
      fileSizeBytes: track.fileSize,
      durationSec: track.duration,
      serviceName: '-',
      serviceKind: 'none',
      error: `文件体积过大 (${formatFileSize(track.fileSize)})，单曲上限为 140 MB`,
    };
  }

  if (track.duration > 15 * 60) {
    return {
      ok: false,
      format: fmt,
      fileSizeBytes: track.fileSize,
      durationSec: track.duration,
      serviceName: '-',
      serviceKind: 'none',
      error: `音频时长 (${formatTime(track.duration)}) 超过 15 分钟处理限制`,
    };
  }

  const stemConfig = await fetchStemServices();
  const targetId = options?.serviceIdOverride || stemConfig.activeStemServiceId;
  const active = stemConfig.services.find((s) => s.id === targetId);

  if (!active || !active.enabled || active.kind === 'none') {
    return {
      ok: false,
      format: fmt,
      fileSizeBytes: track.fileSize,
      durationSec: track.duration,
      serviceId: active?.id,
      serviceName: active?.name || '未配置',
      serviceKind: 'none',
      error:
        '尚未启用任何独立音源分离服务。请前往「API 服务管理」开启内置 UVR MDX-Net、自定义 AI 声学协同分离，或配置自定义 HTTP 分离服务。',
    };
  }

  if (active.kind === 'remote-demucs-http' && !active.baseUrl) {
    return {
      ok: false,
      format: fmt,
      fileSizeBytes: track.fileSize,
      durationSec: track.duration,
      serviceId: active.id,
      serviceName: active.name,
      serviceKind: active.kind,
      error: `外部 / 自定义 HTTP 分离服务「${active.name}」尚未配置 Base URL。`,
    };
  }

  return {
    ok: true,
    format: fmt,
    fileSizeBytes: track.fileSize,
    durationSec: track.duration,
    serviceId: active.id,
    serviceName: active.name,
    serviceKind: active.kind,
    aiProviderId: options?.aiProviderIdOverride ?? active.aiProviderId,
    qualityPreset: active.qualityPreset || 'balanced',
  };
}

export async function hasWorkingWebGpu(): Promise<boolean> {
  try {
    const nav = navigator as unknown as {
      gpu?: { requestAdapter?: () => Promise<unknown | null> };
    };
    if (!nav.gpu || typeof nav.gpu.requestAdapter !== 'function') return false;
    const adapter = await nav.gpu.requestAdapter();
    return Boolean(adapter);
  } catch {
    return false;
  }
}

export async function resolveEffectiveSeparationBackend(
  mode: SeparationEngineMode,
  serviceKind: StemServiceKind
): Promise<'server' | 'local-worker' | 'remote-demucs-http'> {
  if (serviceKind === 'remote-demucs-http') return 'remote-demucs-http';
  if (mode === 'local') return 'local-worker';
  if (mode === 'server') return 'server';
  const gpuReady = await hasWorkingWebGpu();
  return gpuReady ? 'local-worker' : 'server';
}

export async function decodeAudioBlobTo44kStereo(
  blob: Blob
): Promise<{ left: Float32Array; right: Float32Array; duration: number }> {
  const arrayBuffer = await blob.arrayBuffer();
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext })
      .webkitAudioContext;
  const decodeCtx = new AudioCtx();
  let decoded: AudioBuffer;
  try {
    decoded = await decodeCtx.decodeAudioData(arrayBuffer);
  } finally {
    await decodeCtx.close().catch(() => {});
  }

  const targetRate = MDX_MODEL_CONFIG.sampleRate;
  const duration = decoded.duration;
  const targetFrames = Math.max(1, Math.ceil(duration * targetRate));

  if (decoded.sampleRate === targetRate && decoded.numberOfChannels >= 2) {
    return {
      left: new Float32Array(decoded.getChannelData(0)),
      right: new Float32Array(decoded.getChannelData(1)),
      duration,
    };
  }

  const offline = new OfflineAudioContext(2, targetFrames, targetRate);
  const src = offline.createBufferSource();
  src.buffer = decoded;
  src.connect(offline.destination);
  src.start(0);
  const rendered = await offline.startRendering();

  return {
    left: new Float32Array(rendered.getChannelData(0)),
    right: new Float32Array(rendered.getChannelData(1)),
    duration,
  };
}

export interface AcousticSeparationMetrics {
  peakDb: number;
  rmsDb: number;
  dynamicCrestDb: number;
  stereoWidthRatio: number;
  subBassRatio: number;
  highAirRatio: number;
}

function uint8ToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(
      String.fromCharCode(...bytes.subarray(i, Math.min(i + chunkSize, bytes.length)))
    );
  }
  return btoa(parts.join(''));
}

export function computeAcousticMetricsFromStereo(
  left: Float32Array,
  right: Float32Array
): AcousticSeparationMetrics {
  const len = Math.min(left.length, right.length);
  if (len === 0) {
    return {
      peakDb: -60,
      rmsDb: -60,
      dynamicCrestDb: 0,
      stereoWidthRatio: 0.25,
      subBassRatio: 0.2,
      highAirRatio: 0.15,
    };
  }

  const step = Math.max(1, Math.floor(len / 90_000));
  let peak = 0;
  let midSq = 0;
  let sideSq = 0;
  let subSq = 0;
  let airSq = 0;
  let totalSq = 0;
  let lpState = 0;
  let prevMid = 0;
  let count = 0;

  for (let i = 0; i < len; i += step) {
    const l = left[i];
    const r = right[i];
    const absL = l < 0 ? -l : l;
    const absR = r < 0 ? -r : r;
    if (absL > peak) peak = absL;
    if (absR > peak) peak = absR;

    const mid = 0.5 * (l + r);
    const side = 0.5 * (l - r);
    midSq += mid * mid;
    sideSq += side * side;
    totalSq += 0.5 * (l * l + r * r);

    // Simple 1-pole approximation for sub-bass vs high-frequency energy
    lpState = lpState * 0.94 + mid * 0.06;
    const diff = mid - prevMid;
    prevMid = mid;
    subSq += lpState * lpState;
    airSq += diff * diff;
    count++;
  }

  const rms = Math.sqrt(totalSq / Math.max(1, count));
  const peakDb = Number((20 * Math.log10(Math.max(1e-5, peak))).toFixed(1));
  const rmsDb = Number((20 * Math.log10(Math.max(1e-5, rms))).toFixed(1));
  const dynamicCrestDb = Number(Math.max(0, peakDb - rmsDb).toFixed(1));
  const stereoWidthRatio = Number(
    (Math.sqrt(sideSq) / Math.max(1e-6, Math.sqrt(midSq) + Math.sqrt(sideSq))).toFixed(3)
  );
  const subBassRatio = Number(
    Math.min(1, Math.sqrt(subSq / Math.max(1, totalSq))).toFixed(3)
  );
  const highAirRatio = Number(
    Math.min(1, Math.sqrt(airSq / Math.max(1, totalSq))).toFixed(3)
  );

  return {
    peakDb,
    rmsDb,
    dynamicCrestDb,
    stereoWidthRatio,
    subBassRatio,
    highAirRatio,
  };
}

async function extractCompactSeparationTelemetryAndClip(
  audioBlob: Blob,
  includeAudioClip: boolean
): Promise<{
  metrics: AcousticSeparationMetrics;
  audioBase64?: string;
  audioMimeType?: string;
}> {
  const arr = await audioBlob.arrayBuffer();
  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext: typeof AudioContext })
      .webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    const decoded = await ctx.decodeAudioData(arr.slice(0));
    const ch0 = decoded.getChannelData(0);
    const ch1 = decoded.numberOfChannels > 1 ? decoded.getChannelData(1) : ch0;
    const metrics = computeAcousticMetricsFromStereo(ch0, ch1);

    if (!includeAudioClip) {
      return { metrics };
    }

    const clipSec = Math.min(18, decoded.duration);
    const targetRate = 22050;
    const targetSamples = Math.max(1, Math.floor(clipSec * targetRate));
    const startOffset = decoded.duration > 40 ? 15 : 0;

    const offline = new OfflineAudioContext(2, targetSamples, targetRate);
    const src = offline.createBufferSource();
    src.buffer = decoded;
    src.connect(offline.destination);
    src.start(0, startOffset, clipSec);
    const rendered = await offline.startRendering();

    const wavBuf = encodeStereoWav(
      rendered.getChannelData(0),
      rendered.getChannelData(1),
      targetRate
    );
    return {
      metrics,
      audioBase64: uint8ToBase64(wavBuf),
      audioMimeType: 'audio/wav',
    };
  } finally {
    await ctx.close().catch(() => {});
  }
}

export async function requestAiSeparationPlan(params: {
  track: TrackMetadata;
  audioBlob: Blob;
  providerId?: string;
  qualityPreset: StemSeparationQuality;
  includeAudioClip: boolean;
  signal?: AbortSignal;
}): Promise<{
  refineOptions: StemSeparationRefineOptions;
  providerName: string;
  modelUsed: string;
  usedAudioInput: boolean;
}> {
  const { metrics, audioBase64, audioMimeType } =
    await extractCompactSeparationTelemetryAndClip(
      params.audioBlob,
      params.includeAudioClip
    );

  const res = await fetch('/api/ai/tasks/stem-separation-plan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      providerId: params.providerId,
      qualityPreset: params.qualityPreset,
      acousticMetrics: metrics,
      audioBase64,
      audioMimeType,
      trackInfo: {
        title: params.track.title,
        artist: params.track.artist,
        album: params.track.album,
        duration: params.track.duration,
        format: params.track.format,
        sampleRate: params.track.sampleRate,
        bitrate: params.track.bitrate,
        lyricsSnippet: params.track.lyricsRaw?.slice(0, 800),
      },
    }),
    signal: params.signal,
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.profile) {
    throw new Error(json.error || `AI 声学分离规划失败 (${res.status})`);
  }

  const presetDefaults = getPresetRefineDefaults(params.qualityPreset);
  const p = json.profile as Record<string, unknown>;
  const refineOptions: StemSeparationRefineOptions = {
    qualityPreset: params.qualityPreset,
    subBassCutoffHz:
      typeof p.subBassCutoffHz === 'number'
        ? p.subBassCutoffHz
        : presetDefaults.subBassCutoffHz,
    bleedSuppression:
      typeof p.bleedSuppression === 'number'
        ? p.bleedSuppression
        : presetDefaults.bleedSuppression,
    centerVocalFocus:
      typeof p.centerVocalFocus === 'number'
        ? p.centerVocalFocus
        : presetDefaults.centerVocalFocus,
    deEsserStrength:
      typeof p.deEsserStrength === 'number'
        ? p.deEsserStrength
        : presetDefaults.deEsserStrength,
    reverbTailKeep:
      typeof p.reverbTailKeep === 'number'
        ? p.reverbTailKeep
        : presetDefaults.reverbTailKeep,
    overlapSamples: presetDefaults.overlapSamples,
    aiProviderName: String(json.providerName || '自定义 AI'),
    aiModelUsed: String(json.modelUsed || ''),
    aiAdvisorSummary:
      typeof p.reasoning === 'string' ? p.reasoning : undefined,
  };

  return {
    refineOptions,
    providerName: String(json.providerName || '自定义 AI'),
    modelUsed: String(json.modelUsed || ''),
    usedAudioInput: Boolean(json.usedAudioInput),
  };
}

export async function submitServerStemJob(params: {
  taskId: string;
  track: TrackMetadata;
  audioBlob: Blob;
  refineOptions?: StemSeparationRefineOptions;
  signal?: AbortSignal;
}): Promise<ServerStemJobDto> {
  const ext = (params.track.format || 'bin').toLowerCase();
  const qs = new URLSearchParams({
    ext,
    taskId: params.taskId,
    trackId: params.track.id,
    title: params.track.title,
    artist: params.track.artist,
  });
  if (params.refineOptions) {
    qs.set('refine', JSON.stringify(params.refineOptions));
  }

  const res = await fetch(`/api/stems/separate?${qs.toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: params.audioBlob,
    signal: params.signal,
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.jobId) {
    throw new Error(json.error || `提交服务端分离任务失败 (${res.status})`);
  }
  return json.job as ServerStemJobDto;
}

export async function fetchServerStemJobStatus(
  jobId: string,
  signal?: AbortSignal
): Promise<{ statusCode: number; job: ServerStemJobDto | null; error?: string }> {
  const res = await fetch(`/api/stems/job/${encodeURIComponent(jobId)}`, { signal });
  if (res.status === 404) {
    return { statusCode: 404, job: null, error: '服务端分离任务不存在或已过期' };
  }
  if (!res.ok) {
    const errJson = await res.json().catch(() => ({}));
    return {
      statusCode: res.status,
      job: null,
      error: errJson.error || `查询服务端任务状态失败 (${res.status})`,
    };
  }
  const job = (await res.json()) as ServerStemJobDto;
  return { statusCode: 200, job };
}

export async function pauseServerStemJobApi(jobId: string): Promise<ServerStemJobDto> {
  const res = await fetch(`/api/stems/job/${encodeURIComponent(jobId)}/pause`, {
    method: 'POST',
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || '暂停服务端任务失败');
  return json.job as ServerStemJobDto;
}

export async function resumeServerStemJobApi(jobId: string): Promise<ServerStemJobDto> {
  const res = await fetch(`/api/stems/job/${encodeURIComponent(jobId)}/resume`, {
    method: 'POST',
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || '恢复服务端任务失败');
  return json.job as ServerStemJobDto;
}

export async function cancelServerStemJobApi(jobId: string): Promise<void> {
  await fetch(`/api/stems/job/${encodeURIComponent(jobId)}/cancel`, {
    method: 'POST',
  }).catch(() => {});
}

export async function deleteServerStemJobApi(jobId: string): Promise<void> {
  await fetch(`/api/stems/job/${encodeURIComponent(jobId)}`, {
    method: 'DELETE',
  }).catch(() => {});
}

export async function downloadServerStemsAndSave(params: {
  jobId: string;
  trackId: string;
  duration: number;
  refineOptions?: StemSeparationRefineOptions;
  customModelId?: string;
  customModelName?: string;
  signal?: AbortSignal;
}): Promise<TrackStemsRecord> {
  const [vocalRes, instRes] = await Promise.all([
    fetch(`/api/stems/job/${encodeURIComponent(params.jobId)}/download/vocal`, {
      signal: params.signal,
    }),
    fetch(`/api/stems/job/${encodeURIComponent(params.jobId)}/download/instrumental`, {
      signal: params.signal,
    }),
  ]);

  if (!vocalRes.ok || !instRes.ok) {
    throw new Error('下载分离后的人声与伴奏音轨失败');
  }

  const [vocalBlob, instrumentalBlob] = await Promise.all([
    vocalRes.blob(),
    instRes.blob(),
  ]);

  const modelName = params.customModelName
    ? params.customModelName
    : params.refineOptions?.aiProviderName
    ? `${params.refineOptions.aiProviderName} 协同 + ${MDX_MODEL_CONFIG.name}`
    : MDX_MODEL_CONFIG.name;

  const record: TrackStemsRecord = {
    trackId: params.trackId,
    vocalBlob,
    instrumentalBlob,
    modelId: params.customModelId || MDX_MODEL_CONFIG.id,
    modelName,
    engineUsed: 'server-onnx',
    duration: params.duration,
    createdAt: Date.now(),
    qualityPreset: params.refineOptions?.qualityPreset,
    aiAdvisorSummary: params.refineOptions?.aiAdvisorSummary,
  };

  await saveTrackStems(record);
  return record;
}

export async function executeRemoteDemucsSeparation(params: {
  taskId?: string;
  track: TrackMetadata;
  serviceId?: string;
  serviceName: string;
  signal?: AbortSignal;
}): Promise<TrackStemsRecord> {
  const audioBlob = await getAudioBlob(params.track.id);
  if (!audioBlob) {
    throw new Error('本地曲库中未找到该曲目的音频数据');
  }

  const ext = (params.track.format || 'wav').toLowerCase();
  const qs = new URLSearchParams({
    filename: `${params.track.title}.${ext}`,
    trackId: params.track.id,
    title: params.track.title,
    artist: params.track.artist,
  });
  if (params.taskId) qs.set('taskId', params.taskId);
  if (params.serviceId) qs.set('serviceId', params.serviceId);

  const res = await fetch(`/api/ai/stem-remote/separate?${qs.toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: audioBlob,
    signal: params.signal,
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.jobId) {
    throw new Error(json.error || `外部分离服务失败 (${res.status})`);
  }

  return await downloadServerStemsAndSave({
    jobId: json.jobId,
    trackId: params.track.id,
    duration: params.track.duration,
    customModelId: 'remote-demucs',
    customModelName: String(json.serviceName || params.serviceName),
    signal: params.signal,
  });
}
