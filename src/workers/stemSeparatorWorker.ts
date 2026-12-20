import * as ort from 'onnxruntime-web';
import {
  accumulateChunk,
  buildChunkPlan,
  CHUNK_OVERLAP_SAMPLES,
  createMdxScratchBuffers,
  encodeStereoWav,
  finalizeStems,
  finalizeStemsEnsemble,
  finalizeStemsFromInstrumental,
  getMdxModelDescriptor,
  getPresetRefineDefaults,
  MdxSingleModelSpec,
  stftChunkToTensor,
  tensorToIstftChunk,
} from '../audio/mdxDsp';
import type { StemSeparationRefineOptions } from '../types/music';
import { getCachedModelBytes, saveCachedModelBytes } from '../services/storage';

export type WorkerInMessage =
  | {
      type: 'start';
      taskId: string;
      trackId: string;
      leftBuffer: ArrayBuffer;
      rightBuffer: ArrayBuffer;
      duration: number;
      refineOptions?: StemSeparationRefineOptions;
    }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'cancel' };

export type WorkerOutMessage =
  | {
      type: 'progress';
      taskId: string;
      status: 'downloading-model' | 'decoding' | 'separating' | 'encoding' | 'paused';
      progress: number;
      stageLabel: string;
      detailLabel?: string;
      stepLabel?: string;
      currentChunk?: number;
      totalChunks?: number;
      estimatedRemainingSec?: number | null;
      engineLabel?: string;
    }
  | {
      type: 'completed';
      taskId: string;
      trackId: string;
      vocalWavBuffer: ArrayBuffer;
      instrumentalWavBuffer: ArrayBuffer;
      engineUsed: 'local-webgpu' | 'local-wasm';
      duration: number;
      mdxModelId?: string;
      mdxModelName?: string;
    }
  | {
      type: 'cancelled';
      taskId: string;
    }
  | {
      type: 'error';
      taskId: string;
      error: string;
    };

let cachedModelId: string | null = null;
let cachedSession: ort.InferenceSession | null = null;
let cachedEngineType: 'local-webgpu' | 'local-wasm' | null = null;

let isPaused = false;
let isCancelled = false;
let resumeResolvers: Array<() => void> = [];

function waitWhilePaused(): Promise<void> {
  if (!isPaused || isCancelled) return Promise.resolve();
  return new Promise((resolve) => {
    resumeResolvers.push(resolve);
  });
}

function wakeResumeWaiters(): void {
  const list = resumeResolvers;
  resumeResolvers = [];
  for (const fn of list) fn();
}

async function releaseCachedSession(): Promise<void> {
  if (cachedSession) {
    try {
      const releasable = cachedSession as ort.InferenceSession & {
        release?: () => Promise<void>;
      };
      if (typeof releasable.release === 'function') {
        await releasable.release();
      }
    } catch {
      // ignore release failure
    }
  }
  cachedModelId = null;
  cachedSession = null;
  cachedEngineType = null;
}

async function downloadModelInWorker(
  taskId: string,
  spec: MdxSingleModelSpec
): Promise<ArrayBuffer> {
  const existing = await getCachedModelBytes(spec.id);
  if (existing && (existing.byteLength === spec.sizeBytes || existing.byteLength > 20_000_000)) {
    return existing;
  }

  self.postMessage({
    type: 'progress',
    taskId,
    status: 'downloading-model',
    progress: 2,
    stageLabel: `首次使用正在下载本地 AI 模型 (${spec.id})`,
    detailLabel: `约 ${(spec.sizeBytes / (1024 * 1024)).toFixed(1)} MB · 独立 Web Worker 线程加载`,
    engineLabel: '本地 Web Worker',
  } satisfies WorkerOutMessage);

  const res = await fetch(`/api/stems/model?modelId=${encodeURIComponent(spec.id)}`);
  if (!res.ok) {
    throw new Error(`下载 AI 模型失败 (${res.status})`);
  }

  const totalHeader = Number(res.headers.get('Content-Length') || spec.sizeBytes);
  if (!res.body) {
    const buf = await res.arrayBuffer();
    await saveCachedModelBytes(spec.id, buf);
    return buf;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;

  while (true) {
    if (isCancelled) {
      await reader.cancel().catch(() => {});
      throw new DOMException('用户已取消任务', 'AbortError');
    }
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      received += value.byteLength;
      const pct = Math.min(20, Math.round((received / totalHeader) * 20));
      self.postMessage({
        type: 'progress',
        taskId,
        status: 'downloading-model',
        progress: Math.max(2, pct),
        stageLabel: `正在下载本地 AI 分离模型 (${spec.id})`,
        detailLabel: `${(received / (1024 * 1024)).toFixed(1)} MB / ${(
          totalHeader /
          (1024 * 1024)
        ).toFixed(1)} MB`,
        engineLabel: '本地 Web Worker',
      } satisfies WorkerOutMessage);
    }
  }

  const combined = new Uint8Array(received);
  let offset = 0;
  for (const c of chunks) {
    combined.set(c, offset);
    offset += c.byteLength;
  }
  await saveCachedModelBytes(spec.id, combined.buffer);
  return combined.buffer;
}

async function createWasmSession(modelBytes: ArrayBuffer): Promise<ort.InferenceSession> {
  return ort.InferenceSession.create(new Uint8Array(modelBytes), {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
}

async function ensureWorkerSession(
  taskId: string,
  spec: MdxSingleModelSpec,
  forceWasm = false
): Promise<{
  session: ort.InferenceSession;
  engineUsed: 'local-webgpu' | 'local-wasm';
  modelBytes: ArrayBuffer;
}> {
  ort.env.wasm.wasmPaths = '/ort-wasm/';
  const supportsSab =
    typeof SharedArrayBuffer !== 'undefined' &&
    Boolean((globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated);
  ort.env.wasm.numThreads = supportsSab
    ? Math.min(4, navigator.hardwareConcurrency || 2)
    : 1;

  const modelBytes = await downloadModelInWorker(taskId, spec);
  if (isCancelled) throw new DOMException('用户已取消任务', 'AbortError');

  if (
    cachedSession &&
    cachedEngineType &&
    cachedModelId === spec.id &&
    (!forceWasm || cachedEngineType === 'local-wasm')
  ) {
    return { session: cachedSession, engineUsed: cachedEngineType, modelBytes };
  }

  await releaseCachedSession();

  self.postMessage({
    type: 'progress',
    taskId,
    status: 'decoding',
    progress: 22,
    stageLabel: `正在初始化 ${spec.id} 推理会话`,
    detailLabel: forceWasm
      ? '使用 WebAssembly 兼容模式推理'
      : '检测 WebGPU / WebAssembly 硬件加速',
    engineLabel: '本地 Web Worker',
  } satisfies WorkerOutMessage);

  if (!forceWasm) {
    const navGpu = (
      navigator as unknown as { gpu?: { requestAdapter?: () => Promise<unknown> } }
    ).gpu;
    if (navGpu && typeof navGpu.requestAdapter === 'function') {
      try {
        const adapter = await navGpu.requestAdapter();
        if (adapter) {
          const gpuSession = await ort.InferenceSession.create(
            new Uint8Array(modelBytes),
            {
              executionProviders: ['webgpu'],
              graphOptimizationLevel: 'all',
            }
          );
          cachedModelId = spec.id;
          cachedSession = gpuSession;
          cachedEngineType = 'local-webgpu';
          return { session: gpuSession, engineUsed: 'local-webgpu', modelBytes };
        }
      } catch {
        // Fallback to WASM
      }
    }
  }

  const wasmSession = await createWasmSession(modelBytes);
  cachedModelId = spec.id;
  cachedSession = wasmSession;
  cachedEngineType = 'local-wasm';
  return { session: wasmSession, engineUsed: 'local-wasm', modelBytes };
}

async function runSingleModelPassInWorker(params: {
  taskId: string;
  spec: MdxSingleModelSpec;
  mixL: Float32Array;
  mixR: Float32Array;
  overlapSamples: number;
  passIndex: number;
  totalPasses: number;
}): Promise<{
  accL: Float32Array;
  accR: Float32Array;
  weightAcc: Float32Array;
  engineUsed: 'local-webgpu' | 'local-wasm';
}> {
  const { taskId, spec, mixL, mixR, overlapSamples, passIndex, totalPasses } = params;
  let { session, engineUsed } = await ensureWorkerSession(taskId, spec, false);

  const getEngineLabel = (eng: 'local-webgpu' | 'local-wasm') =>
    eng === 'local-webgpu'
      ? '本地 Web Worker · WebGPU'
      : '本地 Web Worker · WASM';

  const totalSamples = mixL.length;
  const plan = buildChunkPlan(totalSamples, overlapSamples, spec);
  const totalChunks = plan.length;

  const accL = new Float32Array(totalSamples);
  const accR = new Float32Array(totalSamples);
  const weightAcc = new Float32Array(totalSamples);

  const chunkLen = spec.chunkSamples;
  const chunkInL = new Float32Array(chunkLen);
  const chunkInR = new Float32Array(chunkLen);
  const chunkOutL = new Float32Array(chunkLen);
  const chunkOutR = new Float32Array(chunkLen);
  const tensorData = new Float32Array(1 * 4 * spec.dimF * spec.framesPerChunk);
  const dspScratch = createMdxScratchBuffers(spec);

  const passSpan = 67 / totalPasses;
  const passBaseProgress = 25 + passIndex * passSpan;
  const passTag =
    totalPasses > 1
      ? `阶段 ${passIndex + 1}/${totalPasses} (${spec.id}) · `
      : '';

  let elapsedMsSum = 0;
  let completedChunks = 0;

  for (let idx = 0; idx < totalChunks; idx++) {
    if (isCancelled) {
      throw new DOMException('用户已取消任务', 'AbortError');
    }

    if (isPaused) {
      self.postMessage({
        type: 'progress',
        taskId,
        status: 'paused',
        progress: Math.round(passBaseProgress + (idx / Math.max(1, totalChunks)) * passSpan),
        stageLabel: `本地推理已暂停 (${idx}/${totalChunks})`,
        detailLabel: '等待点击「继续」恢复推理（请保持当前标签页打开）',
        stepLabel: `${idx}/${totalChunks}`,
        currentChunk: idx,
        totalChunks,
        estimatedRemainingSec: null,
        engineLabel: getEngineLabel(engineUsed),
      } satisfies WorkerOutMessage);
      await waitWhilePaused();
      if (isCancelled) {
        throw new DOMException('用户已取消任务', 'AbortError');
      }
    }

    const item = plan[idx];
    const currentAvgSec =
      completedChunks >= 1
        ? Math.max(
            1,
            Math.round(
              ((totalChunks - completedChunks) * (elapsedMsSum / completedChunks)) / 1000
            )
          )
        : null;

    self.postMessage({
      type: 'progress',
      taskId,
      status: 'separating',
      progress: Math.round(passBaseProgress + (idx / Math.max(1, totalChunks)) * passSpan),
      stageLabel: `${passTag}本地 Web Worker 正在分离 (${idx + 1}/${totalChunks})`,
      detailLabel: `${spec.id} · 分段 ${idx + 1} / ${totalChunks}`,
      stepLabel: `${idx + 1}/${totalChunks}`,
      currentChunk: idx + 1,
      totalChunks,
      estimatedRemainingSec: currentAvgSec,
      engineLabel: getEngineLabel(engineUsed),
    } satisfies WorkerOutMessage);

    await new Promise((r) => setTimeout(r, 0));
    if (isCancelled) {
      throw new DOMException('用户已取消任务', 'AbortError');
    }

    const t0 = performance.now();
    chunkInL.fill(0);
    chunkInR.fill(0);
    chunkInL.set(mixL.subarray(item.start, item.end), 0);
    chunkInR.set(mixR.subarray(item.start, item.end), 0);

    stftChunkToTensor(chunkInL, chunkInR, tensorData, dspScratch, spec);
    const inputTensor = new ort.Tensor('float32', tensorData, [
      1,
      4,
      spec.dimF,
      spec.framesPerChunk,
    ]);

    const inputName = session.inputNames?.[0] || 'input';
    const outputName = session.outputNames?.[0] || 'output';

    let outputMap: ort.InferenceSession.OnnxValueMapType;
    try {
      outputMap = await session.run({ [inputName]: inputTensor });
    } catch (runErr) {
      // Automatic runtime fallback from WebGPU to WASM if GPU shaders/ops fail mid-run
      if (engineUsed === 'local-webgpu') {
        const wasmRes = await ensureWorkerSession(taskId, spec, true);
        session = wasmRes.session;
        engineUsed = wasmRes.engineUsed;
        const wInput = session.inputNames?.[0] || 'input';
        outputMap = await session.run({ [wInput]: inputTensor });
      } else {
        throw runErr;
      }
    }

    if (isCancelled) {
      throw new DOMException('用户已取消任务', 'AbortError');
    }

    const outTensor = (outputMap[outputName] || Object.values(outputMap)[0])
      .data as Float32Array;
    tensorToIstftChunk(
      outTensor,
      chunkOutL,
      chunkOutR,
      spec.compensate,
      dspScratch,
      spec
    );
    accumulateChunk(
      item,
      totalChunks,
      chunkOutL,
      chunkOutR,
      accL,
      accR,
      weightAcc,
      overlapSamples,
      spec
    );

    elapsedMsSum += Math.max(1, performance.now() - t0);
    completedChunks++;
  }

  return { accL, accR, weightAcc, engineUsed };
}

self.onmessage = async (event: MessageEvent<WorkerInMessage>) => {
  const msg = event.data;
  if (msg.type === 'pause') {
    isPaused = true;
    return;
  }
  if (msg.type === 'resume') {
    isPaused = false;
    wakeResumeWaiters();
    return;
  }
  if (msg.type === 'cancel') {
    isCancelled = true;
    isPaused = false;
    wakeResumeWaiters();
    return;
  }

  if (msg.type !== 'start') return;

  isPaused = false;
  isCancelled = false;
  const { taskId, trackId, leftBuffer, rightBuffer, duration, refineOptions } = msg;

  try {
    const mixL = new Float32Array(leftBuffer);
    const mixR = new Float32Array(rightBuffer);

    const modelDescriptor = getMdxModelDescriptor(refineOptions?.mdxModelId);
    const presetDefaults = getPresetRefineDefaults(
      refineOptions?.qualityPreset || 'balanced'
    );
    const overlapSamples =
      refineOptions?.overlapSamples ?? presetDefaults.overlapSamples ?? CHUNK_OVERLAP_SAMPLES;

    let vocalL: Float32Array;
    let vocalR: Float32Array;
    let instL: Float32Array;
    let instR: Float32Array;
    let finalEngineUsed: 'local-webgpu' | 'local-wasm' = 'local-wasm';

    if (modelDescriptor.isEnsemble && modelDescriptor.models.length >= 2) {
      const vocSpec = modelDescriptor.models[0];
      const instSpec = modelDescriptor.models[1];

      const vocPass = await runSingleModelPassInWorker({
        taskId,
        spec: vocSpec,
        mixL,
        mixR,
        overlapSamples,
        passIndex: 0,
        totalPasses: 2,
      });

      const instPass = await runSingleModelPassInWorker({
        taskId,
        spec: instSpec,
        mixL,
        mixR,
        overlapSamples,
        passIndex: 1,
        totalPasses: 2,
      });

      finalEngineUsed = instPass.engineUsed;

      self.postMessage({
        type: 'progress',
        taskId,
        status: 'encoding',
        progress: 94,
        stageLabel: '正在融合双模型结果并封装人声/伴奏 WAV 音轨',
        detailLabel: `${vocSpec.id} + ${instSpec.id} 双模型互补精修`,
        stepLabel: '2/2',
        estimatedRemainingSec: 1,
        engineLabel:
          finalEngineUsed === 'local-webgpu'
            ? '本地 Web Worker · WebGPU'
            : '本地 Web Worker · WASM',
      } satisfies WorkerOutMessage);

      const finalized = finalizeStemsEnsemble(
        mixL,
        mixR,
        vocPass.accL,
        vocPass.accR,
        vocPass.weightAcc,
        instPass.accL,
        instPass.accR,
        instPass.weightAcc,
        refineOptions
      );
      vocalL = finalized.vocalL;
      vocalR = finalized.vocalR;
      instL = finalized.instL;
      instR = finalized.instR;
    } else {
      const spec = modelDescriptor.models[0];
      const pass = await runSingleModelPassInWorker({
        taskId,
        spec,
        mixL,
        mixR,
        overlapSamples,
        passIndex: 0,
        totalPasses: 1,
      });

      finalEngineUsed = pass.engineUsed;

      self.postMessage({
        type: 'progress',
        taskId,
        status: 'encoding',
        progress: 94,
        stageLabel: '正在应用频谱精修并封装人声/伴奏 WAV 音轨',
        detailLabel: refineOptions?.aiAdvisorSummary
          ? `AI 协同策略：${refineOptions.aiAdvisorSummary.slice(0, 48)}`
          : `${modelDescriptor.name} · 44.1kHz / 16-bit 立体声输出`,
        estimatedRemainingSec: 1,
        engineLabel:
          finalEngineUsed === 'local-webgpu'
            ? '本地 Web Worker · WebGPU'
            : '本地 Web Worker · WASM',
      } satisfies WorkerOutMessage);

      const finalized =
        spec.primaryStem === 'instrumental'
          ? finalizeStemsFromInstrumental(
              mixL,
              mixR,
              pass.accL,
              pass.accR,
              pass.weightAcc,
              refineOptions
            )
          : finalizeStems(
              mixL,
              mixR,
              pass.accL,
              pass.accR,
              pass.weightAcc,
              refineOptions
            );
      vocalL = finalized.vocalL;
      vocalR = finalized.vocalR;
      instL = finalized.instL;
      instR = finalized.instR;
    }

    const vocalWav = encodeStereoWav(vocalL, vocalR, modelDescriptor.sampleRate);
    const instWav = encodeStereoWav(instL, instR, modelDescriptor.sampleRate);

    const vCopy = vocalWav.slice().buffer;
    const iCopy = instWav.slice().buffer;

    (
      self as unknown as {
        postMessage(message: WorkerOutMessage, transfer: Transferable[]): void;
      }
    ).postMessage(
      {
        type: 'completed',
        taskId,
        trackId,
        vocalWavBuffer: vCopy,
        instrumentalWavBuffer: iCopy,
        engineUsed: finalEngineUsed,
        duration,
        mdxModelId: modelDescriptor.id,
        mdxModelName: modelDescriptor.name,
      } satisfies WorkerOutMessage,
      [vCopy, iCopy]
    );
  } catch (err) {
    if (isCancelled || (err instanceof DOMException && err.name === 'AbortError')) {
      self.postMessage({ type: 'cancelled', taskId } satisfies WorkerOutMessage);
    } else {
      self.postMessage({
        type: 'error',
        taskId,
        error: err instanceof Error ? err.message : '本地 Web Worker 分离失败',
      } satisfies WorkerOutMessage);
    }
  }
};
