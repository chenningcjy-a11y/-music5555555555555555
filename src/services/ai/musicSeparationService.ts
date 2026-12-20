import {
  encodeStereoWav,
  getMdxModelDescriptor,
  getPresetRefineDefaults,
  MDX_MODEL_CONFIG,
} from '../../audio/mdxDsp';
import { StemServiceKind } from '../../types/ai';
import {
  BuiltInMdxModelId,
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
  mdxModelId?: BuiltInMdxModelId;
  mdxModelName?: string;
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
  // Default 'auto' and explicit 'server' both prefer the reliable multi-threaded Node ONNX + ffmpeg backend
  // with persistent checkpoints and multi-mirror model downloads.
  return 'server';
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

const UPLOAD_CHUNK_BYTES = 2 * 1024 * 1024;
const DOWNLOAD_CHUNK_BYTES = 2 * 1024 * 1024;
const SLICE_STALL_TIMEOUT_MS = 20_000;

function isTransientStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

async function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function readHttpErrorMessage(res: Response, fallback: string): Promise<string> {
  const raw = await res.text().catch(() => '');
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as { error?: unknown };
      if (typeof parsed?.error === 'string' && parsed.error.trim()) {
        return parsed.error.trim();
      }
    } catch {
      const plain = raw
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 140);
      if (plain) {
        return `${fallback} (HTTP ${res.status}: ${plain})`;
      }
    }
  }
  return `${fallback} (HTTP ${res.status})`;
}

async function fetchWithRetry(
  url: string,
  initFactory: () => RequestInit,
  options: { maxAttempts?: number; signal?: AbortSignal; errorFallback: string }
): Promise<Response> {
  const maxAttempts = options.maxAttempts ?? 3;
  let lastError: Error | null = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (options.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    try {
      const res = await fetch(url, initFactory());
      if (res.ok || res.status === 206) {
        return res;
      }
      const msg = await readHttpErrorMessage(res, options.errorFallback);
      const err = new Error(msg);
      if (!isTransientStatus(res.status) || attempt >= maxAttempts) {
        throw err;
      }
      lastError = err;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw err;
      }
      lastError = err instanceof Error ? err : new Error(options.errorFallback);
      if (attempt >= maxAttempts) {
        throw lastError;
      }
    }
    await sleepWithAbort(600 * Math.pow(2, attempt - 1), options.signal);
  }

  throw lastError || new Error(options.errorFallback);
}

async function uploadChunkWithProgress(params: {
  url: string;
  chunk: Blob;
  signal?: AbortSignal;
  onBytes: (loadedInChunk: number) => void;
  errorFallback: string;
}): Promise<void> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (params.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    try {
      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        let settled = false;
        let lastByteAt = Date.now();
        let stallTimer: ReturnType<typeof setInterval> | null = null;

        const cleanup = () => {
          if (stallTimer) {
            clearInterval(stallTimer);
            stallTimer = null;
          }
          params.signal?.removeEventListener('abort', onAbort);
        };

        const finishErr = (err: Error & { retryable?: boolean }) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err);
        };

        const onAbort = () => {
          xhr.abort();
          finishErr(new DOMException('Aborted', 'AbortError'));
        };
        params.signal?.addEventListener('abort', onAbort, { once: true });

        stallTimer = setInterval(() => {
          if (Date.now() - lastByteAt > SLICE_STALL_TIMEOUT_MS) {
            xhr.abort();
            const err = new Error(`${params.errorFallback} (上传连接超时，正在重试)`) as Error & {
              retryable?: boolean;
            };
            err.retryable = true;
            finishErr(err);
          }
        }, 2000);

        xhr.open('POST', params.url, true);
        xhr.setRequestHeader('Content-Type', 'application/octet-stream');

        xhr.upload.onprogress = (ev) => {
          lastByteAt = Date.now();
          if (ev.lengthComputable || ev.loaded > 0) {
            params.onBytes(Math.min(params.chunk.size, ev.loaded));
          }
        };

        xhr.onload = () => {
          if (settled) return;
          if (xhr.status >= 200 && xhr.status < 300) {
            settled = true;
            cleanup();
            params.onBytes(params.chunk.size);
            resolve();
            return;
          }
          let msg = `${params.errorFallback} (HTTP ${xhr.status})`;
          try {
            const parsed = JSON.parse(xhr.responseText || '{}') as { error?: unknown };
            if (typeof parsed?.error === 'string' && parsed.error.trim()) {
              msg = parsed.error.trim();
            }
          } catch {
            // ignore
          }
          const err = new Error(msg) as Error & { retryable?: boolean };
          err.retryable = isTransientStatus(xhr.status);
          finishErr(err);
        };

        xhr.onerror = () => {
          const err = new Error(`${params.errorFallback} (网络中断)`) as Error & {
            retryable?: boolean;
          };
          err.retryable = true;
          finishErr(err);
        };

        xhr.onabort = () => {
          if (params.signal?.aborted) {
            finishErr(new DOMException('Aborted', 'AbortError'));
          }
        };

        xhr.send(params.chunk);
      });
      return;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        throw err;
      }
      params.onBytes(0);
      const retryable = (err as { retryable?: boolean })?.retryable !== false;
      if (!retryable || attempt >= 3) {
        throw err;
      }
      await sleepWithAbort(600 * Math.pow(2, attempt - 1), params.signal);
    }
  }
}

export async function submitServerStemJob(params: {
  taskId: string;
  track: TrackMetadata;
  audioBlob: Blob;
  refineOptions?: StemSeparationRefineOptions;
  signal?: AbortSignal;
  onUploadProgress?: (info: {
    sentBytes: number;
    totalBytes: number;
    chunkIndex: number;
    totalChunks: number;
    speedBytesPerSec?: number;
  }) => void;
}): Promise<ServerStemJobDto> {
  const ext = (params.track.format || 'bin').toLowerCase();
  const totalBytes = params.audioBlob.size;
  if (totalBytes <= 0) {
    throw new Error('音频文件为空，无法上传至服务器');
  }

  const totalChunks = Math.max(1, Math.ceil(totalBytes / UPLOAD_CHUNK_BYTES));

  const initRes = await fetchWithRetry(
    '/api/stems/upload/init',
    () => ({
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        ext,
        totalSize: totalBytes,
        totalChunks,
        taskId: params.taskId,
        trackId: params.track.id,
        title: params.track.title,
        artist: params.track.artist,
        refineOptions: params.refineOptions,
      }),
      signal: params.signal,
    }),
    { maxAttempts: 3, signal: params.signal, errorFallback: '初始化服务端上传会话失败' }
  );

  const initJson = (await initRes.json().catch(() => ({}))) as {
    uploadId?: string;
    error?: string;
  };
  if (!initJson.uploadId) {
    throw new Error(initJson.error || '服务端未返回有效的上传会话 ID');
  }
  const uploadId = initJson.uploadId;
  const uploadStartedAt = Date.now();
  let lastEmitAt = 0;

  let committed = false;
  try {
    for (let idx = 0; idx < totalChunks; idx++) {
      if (params.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const start = idx * UPLOAD_CHUNK_BYTES;
      const end = Math.min(totalBytes, start + UPLOAD_CHUNK_BYTES);
      const chunkSlice = params.audioBlob.slice(start, end);

      await uploadChunkWithProgress({
        url: `/api/stems/upload/${encodeURIComponent(uploadId)}/chunk?index=${idx}`,
        chunk: chunkSlice,
        signal: params.signal,
        errorFallback: `上传音频分片 ${idx + 1}/${totalChunks} 失败`,
        onBytes: (loadedInChunk) => {
          const sentBytes = Math.min(end, start + loadedInChunk);
          const now = Date.now();
          if (loadedInChunk < chunkSlice.size && now - lastEmitAt < 120) return;
          lastEmitAt = now;
          const elapsedSec = Math.max(0.2, (now - uploadStartedAt) / 1000);
          params.onUploadProgress?.({
            sentBytes,
            totalBytes,
            chunkIndex: idx + 1,
            totalChunks,
            speedBytesPerSec: sentBytes > 0 ? sentBytes / elapsedSec : 0,
          });
        },
      });
    }

    const commitRes = await fetchWithRetry(
      `/api/stems/upload/${encodeURIComponent(uploadId)}/commit`,
      () => ({
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: '{}',
        signal: params.signal,
      }),
      {
        maxAttempts: 3,
        signal: params.signal,
        errorFallback: '提交服务端分离任务失败',
      }
    );

    const commitJson = (await commitRes.json().catch(() => ({}))) as {
      jobId?: string;
      job?: ServerStemJobDto;
      error?: string;
    };
    if (!commitJson.jobId || !commitJson.job) {
      throw new Error(commitJson.error || '服务端未返回有效的分离任务信息');
    }
    committed = true;
    return commitJson.job;
  } finally {
    if (!committed) {
      void fetch(`/api/stems/upload/${encodeURIComponent(uploadId)}`, {
        method: 'DELETE',
      }).catch(() => {});
    }
  }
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
    return {
      statusCode: res.status,
      job: null,
      error: await readHttpErrorMessage(res, '查询服务端任务状态失败'),
    };
  }
  const job = (await res.json()) as ServerStemJobDto;
  return { statusCode: 200, job };
}

export async function pauseServerStemJobApi(jobId: string): Promise<ServerStemJobDto> {
  const res = await fetch(`/api/stems/job/${encodeURIComponent(jobId)}/pause`, {
    method: 'POST',
  });
  if (!res.ok) {
    throw new Error(await readHttpErrorMessage(res, '暂停服务端任务失败'));
  }
  const json = await res.json();
  return json.job as ServerStemJobDto;
}

export async function resumeServerStemJobApi(jobId: string): Promise<ServerStemJobDto> {
  const res = await fetch(`/api/stems/job/${encodeURIComponent(jobId)}/resume`, {
    method: 'POST',
  });
  if (!res.ok) {
    throw new Error(await readHttpErrorMessage(res, '恢复服务端任务失败'));
  }
  const json = await res.json();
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

async function readResponseBlobWithProgress(
  res: Response,
  fallbackMimeType: string,
  onBytesDelta: (deltaBytes: number) => void,
  stallAbortController?: AbortController
): Promise<Blob> {
  const mimeType =
    res.headers.get('content-type')?.split(';')[0]?.trim() || fallbackMimeType;

  if (!res.body) {
    const blob = await res.blob();
    if (blob.size > 0) {
      onBytesDelta(blob.size);
    }
    return blob.type ? blob : new Blob([blob], { type: mimeType });
  }

  const reader = res.body.getReader();
  const chunks: ArrayBuffer[] = [];
  let stallTimer: ReturnType<typeof setTimeout> | null = null;
  let stalled = false;

  const resetStallTimer = () => {
    if (stallTimer) clearTimeout(stallTimer);
    stallTimer = setTimeout(() => {
      stalled = true;
      stallAbortController?.abort();
      void reader.cancel().catch(() => {});
    }, SLICE_STALL_TIMEOUT_MS);
  };

  resetStallTimer();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      resetStallTimer();
      if (value && value.byteLength > 0) {
        chunks.push(value.slice().buffer);
        onBytesDelta(value.byteLength);
      }
    }
  } catch (err) {
    if (stalled) {
      throw new Error('下载分片连接超时，正在自动重试');
    }
    throw err;
  } finally {
    if (stallTimer) clearTimeout(stallTimer);
  }
  return new Blob(chunks, { type: mimeType });
}

function linkAbortSignals(
  parent: AbortSignal | undefined,
  child: AbortController
): () => void {
  if (!parent) return () => {};
  if (parent.aborted) {
    child.abort();
    return () => {};
  }
  const onAbort = () => child.abort();
  parent.addEventListener('abort', onAbort, { once: true });
  return () => parent.removeEventListener('abort', onAbort);
}

async function fetchStemBlobWithRange(
  url: string,
  expectedSizeBytes: number | undefined,
  signal?: AbortSignal,
  onSliceProgress?: (loadedBytes: number, totalBytes: number) => void
): Promise<Blob> {
  let totalBytes = expectedSizeBytes && expectedSizeBytes > 0 ? expectedSizeBytes : 0;
  let committedBytes = 0;
  let inFlightBytes = 0;
  let lastEmitAt = 0;

  const emitProgress = (force = false) => {
    const now = Date.now();
    if (!force && now - lastEmitAt < 100) return;
    lastEmitAt = now;
    const loadedBytes = committedBytes + inFlightBytes;
    const effectiveTotal = totalBytes > 0 ? Math.max(totalBytes, loadedBytes) : loadedBytes;
    onSliceProgress?.(loadedBytes, effectiveTotal);
  };

  const fetchRangeSlice = async (
    rangeHeader: string | null,
    errorFallback: string
  ): Promise<{ blob: Blob; status: number; contentRange: string | null; mimeType: string }> => {
    let lastErr: unknown = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      const sliceCtrl = new AbortController();
      const unlink = linkAbortSignals(signal, sliceCtrl);
      inFlightBytes = 0;
      try {
        const res = await fetch(url, {
          headers: rangeHeader ? { Range: rangeHeader } : undefined,
          cache: 'no-store',
          signal: sliceCtrl.signal,
        });
        if (!res.ok && res.status !== 206) {
          const msg = await readHttpErrorMessage(res, errorFallback);
          const err = new Error(msg);
          if (!isTransientStatus(res.status) || attempt >= 3) {
            throw err;
          }
          lastErr = err;
        } else {
          const headerLen = Number(res.headers.get('Content-Length') || '0');
          const contentRange = res.headers.get('Content-Range');
          if (contentRange) {
            const m = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(contentRange.trim());
            if (m && m[3] !== '*') {
              totalBytes = Number(m[3]);
            }
          } else if (res.status === 200 && headerLen > 0) {
            totalBytes = headerLen;
          }

          const mimeType =
            res.headers.get('content-type')?.split(';')[0]?.trim() || 'audio/flac';
          const blob = await readResponseBlobWithProgress(
            res,
            mimeType,
            (delta) => {
              inFlightBytes += delta;
              emitProgress(false);
            },
            sliceCtrl
          );
          committedBytes += blob.size;
          inFlightBytes = 0;
          emitProgress(true);
          return { blob, status: res.status, contentRange, mimeType };
        }
      } catch (err) {
        inFlightBytes = 0;
        if (signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        emitProgress(true);
        lastErr = err;
        if (attempt >= 3) {
          throw err;
        }
      } finally {
        unlink();
      }
      await sleepWithAbort(600 * Math.pow(2, attempt - 1), signal);
    }
    throw lastErr instanceof Error ? lastErr : new Error(errorFallback);
  };

  if (totalBytes > 0 && totalBytes <= DOWNLOAD_CHUNK_BYTES) {
    try {
      const direct = await fetchRangeSlice(null, '下载分离音轨失败');
      if (direct.blob.size > 0) totalBytes = direct.blob.size;
      emitProgress(true);
      return direct.blob;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err;
      committedBytes = 0;
      inFlightBytes = 0;
    }
  }

  const firstEnd =
    totalBytes > 0
      ? Math.min(DOWNLOAD_CHUNK_BYTES - 1, totalBytes - 1)
      : DOWNLOAD_CHUNK_BYTES - 1;

  const first = await fetchRangeSlice(
    `bytes=0-${firstEnd}`,
    '分段下载分离音轨失败'
  );

  if (first.status === 200) {
    totalBytes = first.blob.size;
    emitProgress(true);
    return first.blob;
  }

  let rangeEnd = first.blob.size - 1;
  if (first.contentRange) {
    const m = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(first.contentRange.trim());
    if (m) {
      rangeEnd = Math.max(rangeEnd, Number(m[2]));
      if (m[3] !== '*') {
        totalBytes = Number(m[3]);
      }
    }
  }

  if (totalBytes <= 0 || rangeEnd + 1 >= totalBytes) {
    return new Blob([first.blob], { type: first.mimeType });
  }

  // Sequential 2 MiB slices per stem (2 total concurrent streams across vocal + instrumental)
  // prevents proxy buffering bursts and TCP head-of-line stalls while keeping smooth live progress.
  const parts: Blob[] = [first.blob];
  let cursor = rangeEnd + 1;
  while (cursor < totalBytes) {
    const end = Math.min(cursor + DOWNLOAD_CHUNK_BYTES - 1, totalBytes - 1);
    const slice = await fetchRangeSlice(
      `bytes=${cursor}-${end}`,
      '分段下载分离音轨失败'
    );
    parts.push(slice.blob);
    cursor = end + 1;
  }

  emitProgress(true);
  return new Blob(parts, { type: first.mimeType });
}

export async function downloadServerStemsAndSave(params: {
  jobId: string;
  trackId: string;
  duration: number;
  vocalSizeBytes?: number;
  instrumentalSizeBytes?: number;
  refineOptions?: StemSeparationRefineOptions;
  mdxModelId?: string;
  mdxModelName?: string;
  customModelId?: string;
  customModelName?: string;
  signal?: AbortSignal;
  onDownloadProgress?: (info: {
    phase: 'downloading' | 'saving';
    downloadedBytes: number;
    totalBytes: number;
    speedBytesPerSec?: number;
  }) => void;
}): Promise<TrackStemsRecord> {
  const vocalUrl = `/api/stems/job/${encodeURIComponent(params.jobId)}/download/vocal`;
  const instUrl = `/api/stems/job/${encodeURIComponent(params.jobId)}/download/instrumental`;

  let vLoaded = 0;
  let iLoaded = 0;
  let vTotal = params.vocalSizeBytes || 0;
  let iTotal = params.instrumentalSizeBytes || 0;
  const startedAt = Date.now();
  let lastProgressAt = 0;
  const speedSamples: Array<{ t: number; bytes: number }> = [{ t: startedAt, bytes: 0 }];

  const emitDownloadProgress = (force = false) => {
    const now = Date.now();
    const downloadedBytes = vLoaded + iLoaded;
    const totalBytes = Math.max(downloadedBytes, vTotal + iTotal);
    if (!force && now - lastProgressAt < 120 && downloadedBytes < totalBytes) {
      return;
    }
    lastProgressAt = now;

    speedSamples.push({ t: now, bytes: downloadedBytes });
    while (speedSamples.length > 2 && now - speedSamples[0].t > 3500) {
      speedSamples.shift();
    }
    const oldest = speedSamples[0];
    const windowSec = Math.max(0.2, (now - oldest.t) / 1000);
    const windowBytes = Math.max(0, downloadedBytes - oldest.bytes);
    const avgSec = Math.max(0.2, (now - startedAt) / 1000);
    const speedBytesPerSec =
      windowBytes > 0 ? windowBytes / windowSec : downloadedBytes > 0 ? downloadedBytes / avgSec : 0;

    params.onDownloadProgress?.({
      phase: 'downloading',
      downloadedBytes,
      totalBytes,
      speedBytesPerSec,
    });
  };

  const [vocalBlob, instrumentalBlob] = await Promise.all([
    fetchStemBlobWithRange(vocalUrl, params.vocalSizeBytes, params.signal, (loaded, total) => {
      vLoaded = loaded;
      if (total > 0) vTotal = total;
      emitDownloadProgress(loaded >= total && total > 0);
    }),
    fetchStemBlobWithRange(instUrl, params.instrumentalSizeBytes, params.signal, (loaded, total) => {
      iLoaded = loaded;
      if (total > 0) iTotal = total;
      emitDownloadProgress(loaded >= total && total > 0);
    }),
  ]);

  const combinedBytes = vocalBlob.size + instrumentalBlob.size;
  params.onDownloadProgress?.({
    phase: 'saving',
    downloadedBytes: combinedBytes,
    totalBytes: combinedBytes,
  });

  const descriptor = getMdxModelDescriptor(
    params.mdxModelId || params.refineOptions?.mdxModelId
  );
  const resolvedBaseName = params.mdxModelName || descriptor.name;

  const modelName = params.customModelName
    ? params.customModelName
    : params.refineOptions?.aiProviderName
    ? `${params.refineOptions.aiProviderName} 协同 + ${resolvedBaseName}`
    : resolvedBaseName;

  const record: TrackStemsRecord = {
    trackId: params.trackId,
    vocalBlob,
    instrumentalBlob,
    modelId: params.customModelId || descriptor.id,
    modelName,
    engineUsed: 'server-onnx',
    duration: params.duration,
    createdAt: Date.now(),
    qualityPreset: params.refineOptions?.qualityPreset,
    aiAdvisorSummary: params.refineOptions?.aiAdvisorSummary,
    refineOptions: params.refineOptions,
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
