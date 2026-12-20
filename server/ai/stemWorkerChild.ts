import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import {
  accumulateChunk,
  buildChunkPlan,
  CHUNK_OVERLAP_SAMPLES,
  createMdxScratchBuffers,
  DEFAULT_MDX_MODEL_ID,
  encodeStereoWav,
  finalizeStems,
  finalizeStemsEnsemble,
  finalizeStemsFromInstrumental,
  getMdxModelDescriptor,
  getPresetRefineDefaults,
  stftChunkToTensor,
  tensorToIstftChunk,
} from '../../src/audio/mdxDsp.ts';
import type {
  BuiltInMdxModelId,
  StemSeparationRefineOptions,
} from '../../src/types/music.ts';
import { ensureSingleServerModelCached } from './stemModelCache.ts';

export interface StemWorkerStartPayload {
  type: 'start';
  jobId: string;
  jobDir: string;
  inputFileName: string;
  vocalFileName: string;
  instrumentalFileName: string;
  ckptFileName: string;
  sourceTrackTitle?: string;
  mdxModelId?: BuiltInMdxModelId;
  refineOptions?: StemSeparationRefineOptions;
}

export type StemWorkerParentMessage =
  | StemWorkerStartPayload
  | { type: 'pause' }
  | { type: 'cancel' };

export type StemWorkerChildMessage =
  | {
      type: 'progress';
      status: 'downloading-model' | 'decoding' | 'separating' | 'encoding';
      progress: number;
      stageLabel: string;
      detailLabel?: string;
      stepLabel?: string;
      currentChunk?: number;
      totalChunks?: number;
      estimatedRemainingSec?: number | null;
      mdxModelId?: BuiltInMdxModelId;
      mdxModelName?: string;
    }
  | {
      type: 'paused';
      progress: number;
      stageLabel: string;
      detailLabel?: string;
      stepLabel?: string;
      currentChunk?: number;
      totalChunks?: number;
    }
  | { type: 'cancelled'; stageLabel: string }
  | {
      type: 'completed';
      vocalFileName: string;
      instrumentalFileName: string;
      vocalSizeBytes: number;
      instrumentalSizeBytes: number;
      stageLabel: string;
      detailLabel?: string;
    }
  | { type: 'error'; error: string };

const CKPT_MAGIC_V2 = Buffer.from('LCK2');

interface CheckpointPayloadV2 {
  passIdx: number;
  nextChunkIdx: number;
  totalSamples: number;
  elapsedMsSum: number;
  completedChunks: number;
  acc1L: Float32Array;
  acc1R: Float32Array;
  weight1: Float32Array;
  acc2L: Float32Array;
  acc2R: Float32Array;
  weight2: Float32Array;
}

async function saveCheckpoint(ckptPath: string, data: CheckpointPayloadV2): Promise<void> {
  const header = Buffer.alloc(28);
  CKPT_MAGIC_V2.copy(header, 0);
  header.writeUInt32LE(data.passIdx, 4);
  header.writeUInt32LE(data.nextChunkIdx, 8);
  header.writeUInt32LE(data.totalSamples, 12);
  header.writeDoubleLE(data.elapsedMsSum, 16);
  header.writeUInt32LE(data.completedChunks, 24);

  const toBuf = (arr: Float32Array) =>
    Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);

  const tmpPath = `${ckptPath}.tmp`;
  await fsp.writeFile(
    tmpPath,
    Buffer.concat([
      header,
      toBuf(data.acc1L),
      toBuf(data.acc1R),
      toBuf(data.weight1),
      toBuf(data.acc2L),
      toBuf(data.acc2R),
      toBuf(data.weight2),
    ])
  );
  await fsp.rename(tmpPath, ckptPath);
}

async function loadCheckpoint(
  ckptPath: string,
  expectedSamples: number
): Promise<CheckpointPayloadV2 | null> {
  try {
    const buf = await fsp.readFile(ckptPath);
    if (buf.byteLength < 28) return null;
    if (!buf.subarray(0, 4).equals(CKPT_MAGIC_V2)) return null;
    const passIdx = buf.readUInt32LE(4);
    const nextChunkIdx = buf.readUInt32LE(8);
    const totalSamples = buf.readUInt32LE(12);
    if (totalSamples !== expectedSamples) return null;
    const elapsedMsSum = buf.readDoubleLE(16);
    const completedChunks = buf.readUInt32LE(24);

    const vecBytes = totalSamples * 4;
    if (buf.byteLength < 28 + vecBytes * 6) return null;

    const readVec = (slot: number) => {
      const out = new Float32Array(totalSamples);
      const off = 28 + vecBytes * slot;
      Buffer.from(out.buffer).set(buf.subarray(off, off + vecBytes));
      return out;
    };

    return {
      passIdx,
      nextChunkIdx,
      totalSamples,
      elapsedMsSum,
      completedChunks,
      acc1L: readVec(0),
      acc1R: readVec(1),
      weight1: readVec(2),
      acc2L: readVec(3),
      acc2R: readVec(4),
      weight2: readVec(5),
    };
  } catch {
    return null;
  }
}

/**
 * Decodes via ffmpeg directly to a temporary f32le file on disk, then streams it
 * in 4MB blocks into `left` and `right` Float32Arrays to avoid multi-hundred-MB
 * Buffer.concat heap spikes that trigger Cloud Run container OOM / HTTP 503.
 */
async function decodeTo44kStereoFloat32LowMem(
  inputPath: string,
  jobDir: string
): Promise<{ left: Float32Array; right: Float32Array }> {
  const pcmPath = path.join(jobDir, `decode_${process.pid}_${Date.now()}.f32`);
  try {
    await new Promise<void>((resolve, reject) => {
      const ff = spawn('ffmpeg', [
        '-y',
        '-v',
        'error',
        '-i',
        inputPath,
        '-f',
        'f32le',
        '-acodec',
        'pcm_f32le',
        '-ar',
        '44100',
        '-ac',
        '2',
        pcmPath,
      ]);

      let errText = '';
      ff.stderr.on('data', (d: Buffer) => {
        errText += d.toString();
      });
      ff.on('error', reject);
      ff.on('close', (code) => {
        if (code !== 0) {
          reject(new Error(`音频解码失败: ${errText || `ffmpeg exit ${code}`}`));
        } else {
          resolve();
        }
      });
    });

    const stat = await fsp.stat(pcmPath);
    const totalSamples = Math.floor(stat.size / 8);
    if (totalSamples <= 0) {
      throw new Error('音频解码为空，请确认文件未损坏');
    }

    const left = new Float32Array(totalSamples);
    const right = new Float32Array(totalSamples);
    const fd = await fsp.open(pcmPath, 'r');
    try {
      const blockSamples = 262_144; // ~2MB interleaved buffer
      const blockBuf = Buffer.allocUnsafe(blockSamples * 8);
      let sampleOffset = 0;
      let fileOffset = 0;

      while (sampleOffset < totalSamples) {
        const toReadBytes = Math.min(blockBuf.length, (totalSamples - sampleOffset) * 8);
        const { bytesRead } = await fd.read(blockBuf, 0, toReadBytes, fileOffset);
        if (bytesRead <= 0) break;

        const frames = Math.floor(bytesRead / 8);
        const f32 = new Float32Array(blockBuf.buffer, blockBuf.byteOffset, frames * 2);
        for (let i = 0; i < frames; i++) {
          left[sampleOffset + i] = f32[i * 2];
          right[sampleOffset + i] = f32[i * 2 + 1];
        }
        sampleOffset += frames;
        fileOffset += frames * 8;
      }
    } finally {
      await fd.close();
    }

    return { left, right };
  } finally {
    await fsp.rm(pcmPath, { force: true }).catch(() => {});
  }
}

async function encodeWavToLosslessFlacFile(
  wavBuf: Uint8Array,
  flacPath: string
): Promise<number | null> {
  try {
    await new Promise<void>((resolve, reject) => {
      const ff = spawn('ffmpeg', [
        '-y',
        '-v',
        'error',
        '-f',
        'wav',
        '-i',
        'pipe:0',
        '-c:a',
        'flac',
        '-compression_level',
        '5',
        flacPath,
      ]);

      let errText = '';
      ff.stderr.on('data', (d: Buffer) => {
        errText += d.toString();
      });
      ff.on('error', reject);
      ff.stdin.on('error', () => {});
      ff.on('close', (code) => {
        if (code !== 0) {
          reject(new Error(errText || `ffmpeg flac exit ${code}`));
        } else {
          resolve();
        }
      });

      ff.stdin.end(Buffer.from(wavBuf.buffer, wavBuf.byteOffset, wavBuf.byteLength));
    });

    const stat = await fsp.stat(flacPath);
    if (stat.size > 0 && stat.size < wavBuf.byteLength) {
      return stat.size;
    }
    await fsp.rm(flacPath, { force: true }).catch(() => {});
    return null;
  } catch {
    await fsp.rm(flacPath, { force: true }).catch(() => {});
    return null;
  }
}

export async function runStemWorkerJob(
  payload: StemWorkerStartPayload,
  controls: {
    isPaused: () => boolean;
    isCancelled: () => boolean;
    emit: (msg: StemWorkerChildMessage) => void;
  }
): Promise<void> {
  const inputPath = path.join(payload.jobDir, payload.inputFileName);
  const ckptPath = path.join(payload.jobDir, payload.ckptFileName);

  try {
    if (controls.isCancelled()) {
      controls.emit({ type: 'cancelled', stageLabel: '任务已取消' });
      return;
    }
    if (controls.isPaused()) {
      controls.emit({ type: 'paused', progress: 0, stageLabel: '任务已暂停' });
      return;
    }

    const descriptor = getMdxModelDescriptor(
      payload.refineOptions?.mdxModelId || payload.mdxModelId || DEFAULT_MDX_MODEL_ID
    );

    if (!fs.existsSync(inputPath)) {
      throw new Error('服务端原始音频缓存文件不存在，请重新提交任务');
    }

    controls.emit({
      type: 'progress',
      status: 'downloading-model',
      progress: 3,
      stageLabel: `正在准备服务端 AI 模型 (${descriptor.shortLabel})`,
      detailLabel: '校验或下载 UVR MDX-Net 神经网络权重',
      mdxModelId: descriptor.id,
      mdxModelName: descriptor.name,
    });

    for (let i = 0; i < descriptor.models.length; i++) {
      const spec = descriptor.models[i];
      await ensureSingleServerModelCached(spec, ({ downloadedBytes, totalBytes }) => {
        const pct =
          totalBytes > 0
            ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
            : 0;
        const dlMb = (downloadedBytes / (1024 * 1024)).toFixed(1);
        const totMb = (totalBytes / (1024 * 1024)).toFixed(1);
        controls.emit({
          type: 'progress',
          status: 'downloading-model',
          progress: Math.max(3, Math.min(7, Math.round(3 + (pct / 100) * 4))),
          stageLabel: `正在下载服务端 AI 模型 (${spec.id} · ${pct}% · ${dlMb}/${totMb} MB)`,
          detailLabel: `模型权重组件 ${i + 1}/${descriptor.models.length}`,
          mdxModelId: descriptor.id,
          mdxModelName: descriptor.name,
        });
      });
      if (controls.isCancelled()) {
        controls.emit({ type: 'cancelled', stageLabel: '任务已取消' });
        return;
      }
      if (controls.isPaused()) {
        controls.emit({ type: 'paused', progress: 5, stageLabel: '任务已暂停' });
        return;
      }
    }

    controls.emit({
      type: 'progress',
      status: 'decoding',
      progress: 8,
      stageLabel: '正在解码音频为 44.1kHz 立体声',
      detailLabel: payload.sourceTrackTitle || payload.inputFileName,
      mdxModelId: descriptor.id,
      mdxModelName: descriptor.name,
    });

    const decodeStartedAt = Date.now();
    const decodeHeartbeat = setInterval(() => {
      if (controls.isCancelled() || controls.isPaused()) return;
      const elapsedSec = Math.max(1, Math.round((Date.now() - decodeStartedAt) / 1000));
      controls.emit({
        type: 'progress',
        status: 'decoding',
        progress: 8,
        stageLabel: `正在解码音频为 44.1kHz 立体声 (${elapsedSec}s)`,
        detailLabel: payload.sourceTrackTitle || payload.inputFileName,
        mdxModelId: descriptor.id,
        mdxModelName: descriptor.name,
      });
    }, 1000);

    let mixL: Float32Array;
    let mixR: Float32Array;
    try {
      const decoded = await decodeTo44kStereoFloat32LowMem(inputPath, payload.jobDir);
      mixL = decoded.left;
      mixR = decoded.right;
    } finally {
      clearInterval(decodeHeartbeat);
    }
    if (controls.isCancelled()) {
      controls.emit({ type: 'cancelled', stageLabel: '任务已取消' });
      return;
    }

    const presetDefaults = getPresetRefineDefaults(
      payload.refineOptions?.qualityPreset || 'balanced'
    );
    const effectiveOverlap =
      payload.refineOptions?.overlapSamples ??
      presetDefaults.overlapSamples ??
      CHUNK_OVERLAP_SAMPLES;

    const totalSamples = mixL.length;
    const plan = buildChunkPlan(totalSamples, effectiveOverlap, descriptor.models[0]);
    const chunksPerPass = plan.length;
    const totalPasses = descriptor.models.length;
    const grandTotalChunks = chunksPerPass * totalPasses;

    let acc1L: Float32Array = new Float32Array(totalSamples);
    let acc1R: Float32Array = new Float32Array(totalSamples);
    let weight1: Float32Array = new Float32Array(totalSamples);
    let acc2L: Float32Array = new Float32Array(totalPasses > 1 ? totalSamples : 0);
    let acc2R: Float32Array = new Float32Array(totalPasses > 1 ? totalSamples : 0);
    let weight2: Float32Array = new Float32Array(totalPasses > 1 ? totalSamples : 0);

    let startPassIdx = 0;
    let startChunkIdx = 0;
    let elapsedMsSum = 0;
    let completedChunks = 0;

    const existingCkpt = await loadCheckpoint(ckptPath, totalSamples);
    if (
      existingCkpt &&
      existingCkpt.passIdx < totalPasses &&
      existingCkpt.nextChunkIdx <= chunksPerPass
    ) {
      startPassIdx = existingCkpt.passIdx;
      startChunkIdx = existingCkpt.nextChunkIdx;
      elapsedMsSum = existingCkpt.elapsedMsSum;
      completedChunks = existingCkpt.completedChunks;
      acc1L = existingCkpt.acc1L;
      acc1R = existingCkpt.acc1R;
      weight1 = existingCkpt.weight1;
      if (totalPasses > 1) {
        acc2L = existingCkpt.acc2L;
        acc2R = existingCkpt.acc2R;
        weight2 = existingCkpt.weight2;
      }
    }

    const ortMod = await import('onnxruntime-node');
    const ort = (ortMod as unknown as { default?: typeof ortMod }).default?.Tensor
      ? (ortMod as unknown as { default: typeof ortMod }).default
      : ortMod;

    const cpuCount = Math.max(1, os.cpus()?.length || 2);
    // Keep at most 2 intra-op threads and disable C++ arena pre-pinning so Express/Cloud Run
    // always retains CPU headroom and RAM stays safely under container limits.
    const intraThreads = Math.max(1, Math.min(2, cpuCount));
    let currentProgress = 10;

    for (let passIdx = startPassIdx; passIdx < totalPasses; passIdx++) {
      const spec = descriptor.models[passIdx];
      const modelPath = await ensureSingleServerModelCached(spec);

      controls.emit({
        type: 'progress',
        status: 'decoding',
        progress: 9,
        stageLabel: `正在加载 AI 模型并初始化推理引擎 (${spec.id})`,
        detailLabel: `首次编译优化神经网络图需要数秒`,
        mdxModelId: descriptor.id,
        mdxModelName: descriptor.name,
      });

      const sessionInitStartedAt = Date.now();
      const sessionHeartbeat = setInterval(() => {
        if (controls.isCancelled() || controls.isPaused()) return;
        const elapsedSec = Math.max(1, Math.round((Date.now() - sessionInitStartedAt) / 1000));
        controls.emit({
          type: 'progress',
          status: 'decoding',
          progress: 9,
          stageLabel: `正在加载 AI 模型并初始化推理引擎 (${spec.id} · ${elapsedSec}s)`,
          detailLabel: `优化神经网络推理图，完成后立即开始分段分离`,
          mdxModelId: descriptor.id,
          mdxModelName: descriptor.name,
        });
      }, 1000);

      let session: Awaited<ReturnType<typeof ort.InferenceSession.create>>;
      try {
        session = await ort.InferenceSession.create(modelPath, {
          executionProviders: ['cpu'],
          enableCpuMemArena: false,
          graphOptimizationLevel: 'all',
          intraOpNumThreads: intraThreads,
          interOpNumThreads: 1,
        });
      } finally {
        clearInterval(sessionHeartbeat);
      }

      try {
        const inputName = session.inputNames?.[0] || 'input';
        const outputName = session.outputNames?.[0] || 'output';

        const chunkLen = spec.chunkSamples;
        const chunkInL = new Float32Array(chunkLen);
        const chunkInR = new Float32Array(chunkLen);
        const chunkOutL = new Float32Array(chunkLen);
        const chunkOutR = new Float32Array(chunkLen);
        const tensorData = new Float32Array(1 * 4 * spec.dimF * spec.framesPerChunk);
        const dspScratch = createMdxScratchBuffers(spec);

        const targetAccL = passIdx === 0 ? acc1L : acc2L;
        const targetAccR = passIdx === 0 ? acc1R : acc2R;
        const targetW = passIdx === 0 ? weight1 : weight2;
        const passStartChunk = passIdx === startPassIdx ? startChunkIdx : 0;

        for (let idx = passStartChunk; idx < chunksPerPass; idx++) {
          if (controls.isCancelled()) {
            controls.emit({ type: 'cancelled', stageLabel: '任务已取消' });
            return;
          }

          const globalIdx = passIdx * chunksPerPass + idx;

          if (controls.isPaused()) {
            await saveCheckpoint(ckptPath, {
              passIdx,
              nextChunkIdx: idx,
              totalSamples,
              elapsedMsSum,
              completedChunks,
              acc1L,
              acc1R,
              weight1,
              acc2L,
              acc2R,
              weight2,
            });
            controls.emit({
              type: 'paused',
              progress: currentProgress,
              stageLabel: `已暂停分离 (${globalIdx}/${grandTotalChunks})`,
              detailLabel: '已保存分段进度，点击「继续」可从断点恢复',
              stepLabel: `${globalIdx}/${grandTotalChunks}`,
              currentChunk: globalIdx,
              totalChunks: grandTotalChunks,
            });
            return;
          }

          const stageLabel =
            totalPasses > 1
              ? `双模型协同分离 · 阶段 ${passIdx + 1}/${totalPasses} (${globalIdx + 1}/${grandTotalChunks})`
              : `正在分离人声与伴奏 (${globalIdx + 1}/${grandTotalChunks})`;
          const detailLabel = payload.refineOptions?.aiProviderName
            ? `${payload.refineOptions.aiProviderName} 协同 + ${spec.id} · 分段 ${globalIdx + 1}/${grandTotalChunks}`
            : `${spec.name} · 分段 ${globalIdx + 1}/${grandTotalChunks}`;

          if (globalIdx === 0 || idx === passStartChunk) {
            currentProgress = Math.max(
              currentProgress,
              Math.round(10 + ((globalIdx + 0.1) / grandTotalChunks) * 82)
            );
            controls.emit({
              type: 'progress',
              status: 'separating',
              progress: currentProgress,
              stageLabel,
              detailLabel,
              stepLabel: `${globalIdx + 1}/${grandTotalChunks}`,
              currentChunk: globalIdx + 1,
              totalChunks: grandTotalChunks,
              estimatedRemainingSec: null,
            });
          }

          const item = plan[idx];
          const chunkT0 = performance.now();
          const estChunkMs =
            completedChunks > 0 ? Math.max(1500, elapsedMsSum / completedChunks) : 11_000;
          const chunkHeartbeat = setInterval(() => {
            if (controls.isCancelled() || controls.isPaused()) return;
            const runningMs = performance.now() - chunkT0;
            const subFrac = Math.min(0.88, runningMs / estChunkMs);
            const smoothPct = Math.round(10 + ((globalIdx + subFrac) / grandTotalChunks) * 82);
            if (smoothPct > currentProgress) currentProgress = smoothPct;
            const remainingChunks = Math.max(0, grandTotalChunks - (globalIdx + subFrac));
            const eta =
              completedChunks > 0
                ? Math.max(1, Math.round((remainingChunks * estChunkMs) / 1000))
                : null;
            controls.emit({
              type: 'progress',
              status: 'separating',
              progress: currentProgress,
              stageLabel: `${stageLabel} · 运算中 ${Math.max(1, Math.round(runningMs / 1000))}s`,
              detailLabel,
              stepLabel: `${globalIdx + 1}/${grandTotalChunks}`,
              currentChunk: globalIdx + 1,
              totalChunks: grandTotalChunks,
              estimatedRemainingSec: eta,
            });
          }, 1000);

          let outputs: Awaited<ReturnType<typeof session.run>>;
          try {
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
            outputs = await session.run({ [inputName]: inputTensor });
          } finally {
            clearInterval(chunkHeartbeat);
          }

          if (controls.isCancelled()) {
            controls.emit({ type: 'cancelled', stageLabel: '任务已取消' });
            return;
          }

          const outTensor = outputs[outputName]?.data as Float32Array;
          if (!outTensor) {
            throw new Error(`模型 ${spec.id} 推理输出张量无效`);
          }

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
            chunksPerPass,
            chunkOutL,
            chunkOutR,
            targetAccL,
            targetAccR,
            targetW,
            effectiveOverlap,
            spec
          );

          const chunkElapsedMs = Math.max(1, performance.now() - chunkT0);
          elapsedMsSum += chunkElapsedMs;
          completedChunks++;

          const remainingChunks = Math.max(0, grandTotalChunks - (globalIdx + 1));
          const avgChunkMs = elapsedMsSum / completedChunks;
          const eta =
            remainingChunks > 0
              ? Math.max(1, Math.round((remainingChunks * avgChunkMs) / 1000))
              : 1;
          currentProgress = Math.max(
            currentProgress,
            Math.round(10 + ((globalIdx + 1) / grandTotalChunks) * 82)
          );

          if (controls.isPaused()) {
            await saveCheckpoint(ckptPath, {
              passIdx,
              nextChunkIdx: idx + 1,
              totalSamples,
              elapsedMsSum,
              completedChunks,
              acc1L,
              acc1R,
              weight1,
              acc2L,
              acc2R,
              weight2,
            });
            controls.emit({
              type: 'paused',
              progress: currentProgress,
              stageLabel: `已暂停分离 (${globalIdx + 1}/${grandTotalChunks})`,
              detailLabel: '已保存分段进度，点击「继续」可从断点恢复',
              stepLabel: `${globalIdx + 1}/${grandTotalChunks}`,
              currentChunk: globalIdx + 1,
              totalChunks: grandTotalChunks,
            });
            return;
          }

          controls.emit({
            type: 'progress',
            status: 'separating',
            progress: currentProgress,
            stageLabel,
            detailLabel,
            stepLabel: `${globalIdx + 1}/${grandTotalChunks}`,
            currentChunk: globalIdx + 1,
            totalChunks: grandTotalChunks,
            estimatedRemainingSec: eta,
          });

          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      } finally {
        await session.release().catch(() => {});
      }
    }

    controls.emit({
      type: 'progress',
      status: 'encoding',
      progress: 94,
      stageLabel: payload.refineOptions?.aiProviderName
        ? `正在执行 ${payload.refineOptions.aiProviderName} 声学残余降噪与无损音轨封装`
        : '正在执行零相位去串音优化与无损 FLAC 封装',
      detailLabel: '44.1kHz 立体声零延迟无损压缩（加速传输与本地缓存）',
      estimatedRemainingSec: 1,
      stepLabel: `${grandTotalChunks}/${grandTotalChunks}`,
      currentChunk: grandTotalChunks,
      totalChunks: grandTotalChunks,
    });

    const stems =
      descriptor.isEnsemble && totalPasses >= 2
        ? finalizeStemsEnsemble(
            mixL,
            mixR,
            acc1L,
            acc1R,
            weight1,
            acc2L,
            acc2R,
            weight2,
            payload.refineOptions
          )
        : descriptor.models[0].primaryStem === 'instrumental'
        ? finalizeStemsFromInstrumental(
            mixL,
            mixR,
            acc1L,
            acc1R,
            weight1,
            payload.refineOptions
          )
        : finalizeStems(mixL, mixR, acc1L, acc1R, weight1, payload.refineOptions);

    // Encode & write sequentially so both multi-MB buffers aren't resident simultaneously.
    // Prefer lossless FLAC (-compression_level 5) when smaller than raw PCM WAV.
    let vocalFileName = 'vocal.flac';
    let vocalSizeBytes = 0;
    const vocalWav = encodeStereoWav(stems.vocalL, stems.vocalR, 44100);
    const vocalFlacSize = await encodeWavToLosslessFlacFile(
      vocalWav,
      path.join(payload.jobDir, vocalFileName)
    );
    if (vocalFlacSize !== null) {
      vocalSizeBytes = vocalFlacSize;
    } else {
      vocalFileName = payload.vocalFileName || 'vocal.wav';
      vocalSizeBytes = vocalWav.byteLength;
      await fsp.writeFile(path.join(payload.jobDir, vocalFileName), vocalWav);
    }

    let instrumentalFileName = 'instrumental.flac';
    let instrumentalSizeBytes = 0;
    const instWav = encodeStereoWav(stems.instL, stems.instR, 44100);
    const instFlacSize = await encodeWavToLosslessFlacFile(
      instWav,
      path.join(payload.jobDir, instrumentalFileName)
    );
    if (instFlacSize !== null) {
      instrumentalSizeBytes = instFlacSize;
    } else {
      instrumentalFileName = payload.instrumentalFileName || 'instrumental.wav';
      instrumentalSizeBytes = instWav.byteLength;
      await fsp.writeFile(path.join(payload.jobDir, instrumentalFileName), instWav);
    }

    await Promise.all([
      fsp.rm(inputPath, { force: true }).catch(() => {}),
      fsp.rm(ckptPath, { force: true }).catch(() => {}),
    ]);

    controls.emit({
      type: 'completed',
      vocalFileName,
      instrumentalFileName,
      vocalSizeBytes,
      instrumentalSizeBytes,
      stageLabel: payload.refineOptions?.aiProviderName
        ? `${payload.refineOptions.aiProviderName} 协同音源分离完成`
        : '服务端 AI 音源分离完成',
      detailLabel:
        payload.refineOptions?.aiAdvisorSummary ||
        `已由 ${descriptor.name} 生成独立 Vocal 与 Instrumental 音轨`,
    });
  } catch (err) {
    if (controls.isCancelled()) {
      controls.emit({ type: 'cancelled', stageLabel: '任务已取消' });
    } else {
      controls.emit({
        type: 'error',
        error: err instanceof Error ? err.message : '服务端 AI 分离失败',
      });
    }
  }
}

// IPC entrypoint when spawned via child_process.fork
const runningAsChild = typeof process.send === 'function' && process.argv[1]?.includes('stemWorkerChild');
if (runningAsChild) {
  let paused = false;
  let cancelled = false;

  process.on('message', (msg: StemWorkerParentMessage) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'pause') {
      paused = true;
      return;
    }
    if (msg.type === 'cancel') {
      cancelled = true;
      return;
    }
    if (msg.type === 'start') {
      void runStemWorkerJob(msg, {
        isPaused: () => paused,
        isCancelled: () => cancelled,
        emit: (out) => {
          try {
            process.send?.(out);
          } catch {
            // Parent disconnected
          }
        },
      }).finally(() => {
        setTimeout(() => process.exit(0), 50);
      });
    }
  });
}
