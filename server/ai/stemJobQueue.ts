import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { ChildProcess, fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { getMdxModelDescriptor } from '../../src/audio/mdxDsp.ts';
import type {
  BuiltInMdxModelId,
  StemSeparationRefineOptions,
} from '../../src/types/music.ts';
import {
  JOBS_ROOT,
  UPLOADS_ROOT,
  ensureServerModelCached,
  ensureSingleServerModelCached,
  getServerModelStatus,
} from './stemModelCache.ts';
import type {
  StemWorkerChildMessage,
  StemWorkerStartPayload,
} from './stemWorkerChild.ts';

export {
  ensureServerModelCached,
  ensureSingleServerModelCached,
  getServerModelStatus,
};

export type ServerStemJobStatus =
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

export interface ServerStemJobPublic {
  id: string;
  taskId?: string;
  sourceTrackId?: string;
  sourceTrackTitle?: string;
  sourceTrackArtist?: string;
  mdxModelId?: BuiltInMdxModelId;
  mdxModelName?: string;
  status: ServerStemJobStatus;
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

interface ServerStemJobInternal extends ServerStemJobPublic {
  jobDir: string;
  inputFileName: string;
  vocalFileName: string;
  instrumentalFileName: string;
  ckptFileName: string;
}

const JOB_TTL_MS = 24 * 60 * 60 * 1000;
const UPLOAD_TTL_MS = 2 * 60 * 60 * 1000;

interface StemUploadSessionMeta {
  uploadId: string;
  ext: string;
  totalSize: number;
  totalChunks: number;
  taskId?: string;
  sourceTrackId?: string;
  sourceTrackTitle?: string;
  sourceTrackArtist?: string;
  refineOptions?: StemSeparationRefineOptions;
  createdAt: number;
}

const jobsMap = new Map<string, ServerStemJobInternal>();
const uploadSessionsMap = new Map<string, StemUploadSessionMeta>();
const pendingQueue: string[] = [];
let activeRunningJobId: string | null = null;
let activeChildProc: ChildProcess | null = null;
let initialized = false;

const __stemQueueFilename = fileURLToPath(import.meta.url);
const __stemQueueDirname = path.dirname(__stemQueueFilename);
const WORKER_SCRIPT_PATH = path.join(__stemQueueDirname, 'stemWorkerChild.ts');

// Helper utilities (model caching lives in stemModelCache.ts)

function toPublicJob(job: ServerStemJobInternal): ServerStemJobPublic {
  return {
    id: job.id,
    taskId: job.taskId,
    sourceTrackId: job.sourceTrackId,
    sourceTrackTitle: job.sourceTrackTitle,
    sourceTrackArtist: job.sourceTrackArtist,
    mdxModelId: job.mdxModelId,
    mdxModelName: job.mdxModelName,
    status: job.status,
    progress: job.progress,
    stageLabel: job.stageLabel,
    detailLabel: job.detailLabel,
    stepLabel: job.stepLabel,
    currentChunk: job.currentChunk,
    totalChunks: job.totalChunks,
    estimatedRemainingSec: job.estimatedRemainingSec,
    paused: job.paused,
    cancelled: job.cancelled,
    error: job.error,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    vocalReady: job.vocalReady,
    instrumentalReady: job.instrumentalReady,
    vocalSizeBytes: job.vocalSizeBytes,
    instrumentalSizeBytes: job.instrumentalSizeBytes,
    refineOptions: job.refineOptions,
  };
}

async function persistJobManifest(job: ServerStemJobInternal): Promise<void> {
  try {
    await fsp.mkdir(job.jobDir, { recursive: true });
    const manifestPath = path.join(job.jobDir, 'job.json');
    await fsp.writeFile(manifestPath, JSON.stringify(job, null, 2), 'utf8');
  } catch {
    // Non-fatal if job folder was already deleted
  }
}

// Manifest persistence only (checkpoints are managed in stemWorkerChild.ts)

export async function initStemJobQueue(): Promise<void> {
  if (initialized) return;
  initialized = true;
  await Promise.all([
    fsp.mkdir(JOBS_ROOT, { recursive: true }),
    fsp.mkdir(UPLOADS_ROOT, { recursive: true }),
  ]);
  const now = Date.now();

  const uploadEntries = await fsp.readdir(UPLOADS_ROOT, { withFileTypes: true }).catch(() => []);
  for (const entry of uploadEntries) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(UPLOADS_ROOT, entry.name);
    const metaPath = path.join(dir, 'meta.json');
    try {
      const stat = await fsp.stat(dir);
      const raw = await fsp.readFile(metaPath, 'utf8').catch(() => '');
      const parsed = raw ? (JSON.parse(raw) as StemUploadSessionMeta) : null;
      const createdAt = parsed?.createdAt || stat.mtimeMs || now;
      if (now - createdAt > UPLOAD_TTL_MS || !parsed?.uploadId) {
        await fsp.rm(dir, { recursive: true, force: true });
      } else {
        uploadSessionsMap.set(parsed.uploadId, parsed);
      }
    } catch {
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  const entries = await fsp.readdir(JOBS_ROOT, { withFileTypes: true }).catch(() => []);

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const jobDir = path.join(JOBS_ROOT, entry.name);
    const manifestPath = path.join(jobDir, 'job.json');
    try {
      const raw = await fsp.readFile(manifestPath, 'utf8');
      const parsed = JSON.parse(raw) as ServerStemJobInternal;
      if (!parsed?.id) continue;

      if (now - (parsed.createdAt || now) > JOB_TTL_MS) {
        await fsp.rm(jobDir, { recursive: true, force: true });
        continue;
      }

      const vocalPath = path.join(jobDir, parsed.vocalFileName || 'vocal.wav');
      const instPath = path.join(jobDir, parsed.instrumentalFileName || 'instrumental.wav');
      const inputPath = path.join(jobDir, parsed.inputFileName || 'input.bin');
      const ckptPath = path.join(jobDir, parsed.ckptFileName || 'ckpt.bin');

      if (parsed.status === 'completed') {
        const vExists = fs.existsSync(vocalPath);
        const iExists = fs.existsSync(instPath);
        if (!vExists || !iExists) {
          parsed.status = 'interrupted';
          parsed.stageLabel = '分离结果文件已丢失';
          parsed.error = '服务端分离输出文件缺失，请重试任务';
        }
      } else if (
        ['queued', 'downloading-model', 'decoding', 'separating', 'encoding'].includes(
          parsed.status
        )
      ) {
        if (fs.existsSync(inputPath) && fs.existsSync(ckptPath)) {
          parsed.status = 'paused';
          parsed.paused = true;
          parsed.stageLabel = `服务端重启前已保存进度 (${parsed.stepLabel || ''})，点击继续`;
          parsed.estimatedRemainingSec = null;
        } else if (fs.existsSync(inputPath)) {
          parsed.status = 'interrupted';
          parsed.stageLabel = '服务端重启导致处理中断（可重试继续）';
          parsed.error = '服务端进程重启导致任务中断，原始音频仍保留，点击重试可继续执行。';
          parsed.estimatedRemainingSec = null;
        } else {
          parsed.status = 'interrupted';
          parsed.stageLabel = '服务端重启导致任务中断';
          parsed.error = '服务端重启前任务尚未完成，请重新提交。';
          parsed.estimatedRemainingSec = null;
        }
        await persistJobManifest(parsed);
      }

      parsed.jobDir = jobDir;
      jobsMap.set(parsed.id, parsed);
    } catch {
      // Ignore corrupt job directories
    }
  }
}

function buildCleanWorkerExecArgv(): string[] {
  const args = process.execArgv.slice();
  const clean: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-e' || a === '--eval') {
      i++;
      continue;
    }
    clean.push(a);
  }
  return clean;
}

async function runJobExecution(job: ServerStemJobInternal): Promise<void> {
  const inputPath = path.join(job.jobDir, job.inputFileName);
  const ckptPath = path.join(job.jobDir, job.ckptFileName);

  if (job.cancelled) {
    job.status = 'cancelled';
    job.finishedAt = Date.now();
    await persistJobManifest(job);
    return;
  }
  if (job.paused) {
    job.status = 'paused';
    await persistJobManifest(job);
    return;
  }

  job.startedAt = job.startedAt || Date.now();
  job.status = 'downloading-model';
  job.progress = Math.max(job.progress, 2);
  job.stageLabel = '正在启动独立隔离 AI 推理进程';
  await persistJobManifest(job);

  const payload: StemWorkerStartPayload = {
    type: 'start',
    jobId: job.id,
    jobDir: job.jobDir,
    inputFileName: job.inputFileName,
    vocalFileName: job.vocalFileName,
    instrumentalFileName: job.instrumentalFileName,
    ckptFileName: job.ckptFileName,
    sourceTrackTitle: job.sourceTrackTitle,
    mdxModelId: job.mdxModelId,
    refineOptions: job.refineOptions,
  };

  let terminalReceived = false;
  let lastPersistAt = 0;
  let stderrTail = '';

  const handleWorkerMessage = (msg: StemWorkerChildMessage) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'progress') {
      job.status = msg.status;
      job.progress = Math.max(job.progress, msg.progress);
      job.stageLabel = msg.stageLabel;
      if (msg.detailLabel !== undefined) job.detailLabel = msg.detailLabel;
      if (msg.stepLabel !== undefined) job.stepLabel = msg.stepLabel;
      if (msg.currentChunk !== undefined) job.currentChunk = msg.currentChunk;
      if (msg.totalChunks !== undefined) job.totalChunks = msg.totalChunks;
      if (msg.estimatedRemainingSec !== undefined) {
        job.estimatedRemainingSec = msg.estimatedRemainingSec;
      }
      if (msg.mdxModelId) job.mdxModelId = msg.mdxModelId;
      if (msg.mdxModelName) job.mdxModelName = msg.mdxModelName;

      const now = Date.now();
      if (now - lastPersistAt > 2500) {
        lastPersistAt = now;
        void persistJobManifest(job);
      }
      return;
    }

    if (msg.type === 'paused') {
      terminalReceived = true;
      job.status = 'paused';
      job.paused = true;
      job.progress = Math.max(job.progress, msg.progress);
      job.stageLabel = msg.stageLabel;
      if (msg.detailLabel !== undefined) job.detailLabel = msg.detailLabel;
      if (msg.stepLabel !== undefined) job.stepLabel = msg.stepLabel;
      if (msg.currentChunk !== undefined) job.currentChunk = msg.currentChunk;
      if (msg.totalChunks !== undefined) job.totalChunks = msg.totalChunks;
      job.estimatedRemainingSec = null;
      void persistJobManifest(job);
      return;
    }

    if (msg.type === 'cancelled') {
      terminalReceived = true;
      job.status = 'cancelled';
      job.cancelled = true;
      job.stageLabel = msg.stageLabel;
      job.estimatedRemainingSec = null;
      job.finishedAt = Date.now();
      void persistJobManifest(job);
      return;
    }

    if (msg.type === 'completed') {
      terminalReceived = true;
      if (msg.vocalFileName) job.vocalFileName = msg.vocalFileName;
      if (msg.instrumentalFileName) job.instrumentalFileName = msg.instrumentalFileName;
      job.vocalReady = true;
      job.instrumentalReady = true;
      job.vocalSizeBytes = msg.vocalSizeBytes;
      job.instrumentalSizeBytes = msg.instrumentalSizeBytes;
      job.progress = 100;
      job.status = 'completed';
      job.stageLabel = msg.stageLabel;
      if (msg.detailLabel !== undefined) job.detailLabel = msg.detailLabel;
      job.estimatedRemainingSec = 0;
      job.finishedAt = Date.now();
      void persistJobManifest(job);
      return;
    }

    if (msg.type === 'error') {
      terminalReceived = true;
      job.status = 'error';
      job.error = msg.error;
      job.stageLabel = '服务端 AI 分离失败';
      job.estimatedRemainingSec = null;
      job.finishedAt = Date.now();
      void persistJobManifest(job);
    }
  };

  await new Promise<void>((resolve) => {
    const child = fork(WORKER_SCRIPT_PATH, [], {
      cwd: process.cwd(),
      execArgv: buildCleanWorkerExecArgv(),
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    });
    activeChildProc = child;

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-1000);
    });

    child.on('message', (msg: StemWorkerChildMessage) => {
      handleWorkerMessage(msg);
    });

    child.on('error', (err) => {
      if (!terminalReceived) {
        terminalReceived = true;
        job.status = 'error';
        job.error = err.message || '服务端 AI 工作进程启动失败';
        job.stageLabel = '服务端 AI 分离失败';
        job.estimatedRemainingSec = null;
        job.finishedAt = Date.now();
        void persistJobManifest(job);
      }
      if (activeChildProc === child) activeChildProc = null;
      resolve();
    });

    child.on('exit', async (code, signal) => {
      if (activeChildProc === child) activeChildProc = null;
      if (!terminalReceived) {
        if (job.cancelled) {
          job.status = 'cancelled';
          job.stageLabel = '任务已取消';
          job.finishedAt = Date.now();
        } else if (job.paused || (fs.existsSync(inputPath) && fs.existsSync(ckptPath))) {
          job.status = 'interrupted';
          job.stageLabel = '服务端隔离推理进程中断（已保留断点，可继续重试）';
          job.error = `推理子进程提前退出 (${signal || `code ${code}`})，原始音频与进度断点已保留。`;
        } else {
          job.status = 'error';
          job.stageLabel = '服务端 AI 分离进程异常终止';
          job.error = stderrTail.trim()
            ? `推理进程异常退出 (${signal || `code ${code}`}): ${stderrTail.trim().slice(-240)}`
            : `推理进程异常退出 (${signal || `code ${code}`})`;
          job.finishedAt = Date.now();
        }
        job.estimatedRemainingSec = null;
        await persistJobManifest(job);
      }
      resolve();
    });

    child.send(payload);
    if (job.paused) {
      child.send({ type: 'pause' });
    }
    if (job.cancelled) {
      child.send({ type: 'cancel' });
    }
  });
}

function pumpQueue(): void {
  if (activeRunningJobId) return;

  while (pendingQueue.length > 0) {
    const nextId = pendingQueue.shift()!;
    const job = jobsMap.get(nextId);
    if (!job || job.cancelled || job.paused || job.status === 'completed') {
      continue;
    }

    activeRunningJobId = nextId;
    void runJobExecution(job).finally(() => {
      if (activeRunningJobId === nextId) {
        activeRunningJobId = null;
      }
      pumpQueue();
    });
    return;
  }
}

async function createAndEnqueueStemJob(params: {
  jobId: string;
  jobDir: string;
  inputFileName: string;
  ext: string;
  taskId?: string;
  sourceTrackId?: string;
  sourceTrackTitle?: string;
  sourceTrackArtist?: string;
  refineOptions?: StemSeparationRefineOptions;
}): Promise<ServerStemJobPublic> {
  const descriptor = getMdxModelDescriptor(params.refineOptions?.mdxModelId);

  const job: ServerStemJobInternal = {
    id: params.jobId,
    taskId: params.taskId,
    sourceTrackId: params.sourceTrackId,
    sourceTrackTitle: params.sourceTrackTitle,
    sourceTrackArtist: params.sourceTrackArtist,
    mdxModelId: descriptor.id,
    mdxModelName: descriptor.name,
    status: 'queued',
    progress: 0,
    stageLabel: activeRunningJobId
      ? '等待后台队列调度（已有分离任务正在执行）'
      : '正在初始化服务端 AI 分离任务',
    detailLabel: params.sourceTrackTitle
      ? `曲目：${params.sourceTrackTitle} · ${descriptor.shortLabel}`
      : descriptor.name,
    estimatedRemainingSec: null,
    paused: false,
    cancelled: false,
    createdAt: Date.now(),
    vocalReady: false,
    instrumentalReady: false,
    refineOptions: {
      ...params.refineOptions,
      mdxModelId: descriptor.id,
    },
    jobDir: params.jobDir,
    inputFileName: params.inputFileName,
    vocalFileName: 'vocal.wav',
    instrumentalFileName: 'instrumental.wav',
    ckptFileName: 'ckpt.bin',
  };

  jobsMap.set(params.jobId, job);
  await persistJobManifest(job);

  pendingQueue.push(params.jobId);
  pumpQueue();

  return toPublicJob(job);
}

export async function enqueueServerStemJob(params: {
  audioBuffer: Buffer;
  ext: string;
  taskId?: string;
  sourceTrackId?: string;
  sourceTrackTitle?: string;
  sourceTrackArtist?: string;
  refineOptions?: StemSeparationRefineOptions;
}): Promise<ServerStemJobPublic> {
  await initStemJobQueue();

  const jobId = crypto.randomUUID();
  const jobDir = path.join(JOBS_ROOT, jobId);
  await fsp.mkdir(jobDir, { recursive: true });

  const safeExt = (params.ext || 'bin').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) || 'bin';
  const inputFileName = `input.${safeExt}`;
  await fsp.writeFile(path.join(jobDir, inputFileName), params.audioBuffer);

  return createAndEnqueueStemJob({
    jobId,
    jobDir,
    inputFileName,
    ext: safeExt,
    taskId: params.taskId,
    sourceTrackId: params.sourceTrackId,
    sourceTrackTitle: params.sourceTrackTitle,
    sourceTrackArtist: params.sourceTrackArtist,
    refineOptions: params.refineOptions,
  });
}

export async function enqueueServerStemJobFromFile(params: {
  inputFilePath: string;
  ext: string;
  taskId?: string;
  sourceTrackId?: string;
  sourceTrackTitle?: string;
  sourceTrackArtist?: string;
  refineOptions?: StemSeparationRefineOptions;
}): Promise<ServerStemJobPublic> {
  await initStemJobQueue();

  const jobId = crypto.randomUUID();
  const jobDir = path.join(JOBS_ROOT, jobId);
  await fsp.mkdir(jobDir, { recursive: true });

  const safeExt = (params.ext || 'bin').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) || 'bin';
  const inputFileName = `input.${safeExt}`;
  const targetPath = path.join(jobDir, inputFileName);
  try {
    await fsp.rename(params.inputFilePath, targetPath);
  } catch {
    await fsp.copyFile(params.inputFilePath, targetPath);
    await fsp.rm(params.inputFilePath, { force: true }).catch(() => {});
  }

  return createAndEnqueueStemJob({
    jobId,
    jobDir,
    inputFileName,
    ext: safeExt,
    taskId: params.taskId,
    sourceTrackId: params.sourceTrackId,
    sourceTrackTitle: params.sourceTrackTitle,
    sourceTrackArtist: params.sourceTrackArtist,
    refineOptions: params.refineOptions,
  });
}

async function getUploadSessionMeta(uploadId: string): Promise<StemUploadSessionMeta | null> {
  const cached = uploadSessionsMap.get(uploadId);
  if (cached) return cached;
  const safeId = uploadId.replace(/[^a-zA-Z0-9-]/g, '');
  if (!safeId || safeId !== uploadId) return null;
  const metaPath = path.join(UPLOADS_ROOT, safeId, 'meta.json');
  try {
    const raw = await fsp.readFile(metaPath, 'utf8');
    const parsed = JSON.parse(raw) as StemUploadSessionMeta;
    if (parsed?.uploadId === uploadId) {
      uploadSessionsMap.set(uploadId, parsed);
      return parsed;
    }
  } catch {
    // Missing or invalid session
  }
  return null;
}

export async function createStemUploadSession(params: {
  ext: string;
  totalSize: number;
  totalChunks: number;
  taskId?: string;
  sourceTrackId?: string;
  sourceTrackTitle?: string;
  sourceTrackArtist?: string;
  refineOptions?: StemSeparationRefineOptions;
}): Promise<{ uploadId: string }> {
  await initStemJobQueue();

  const totalSize = Math.floor(Number(params.totalSize));
  const totalChunks = Math.floor(Number(params.totalChunks));
  if (!Number.isFinite(totalSize) || totalSize <= 0 || totalSize > 150 * 1024 * 1024) {
    throw new Error('音频文件大小超出服务端允许范围 (0 ~ 150 MB)');
  }
  if (!Number.isFinite(totalChunks) || totalChunks < 1 || totalChunks > 256) {
    throw new Error('分片数量参数无效');
  }

  const uploadId = crypto.randomUUID();
  const safeExt = (params.ext || 'bin').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) || 'bin';
  const sessionDir = path.join(UPLOADS_ROOT, uploadId);
  await fsp.mkdir(path.join(sessionDir, 'chunks'), { recursive: true });

  const meta: StemUploadSessionMeta = {
    uploadId,
    ext: safeExt,
    totalSize,
    totalChunks,
    taskId: params.taskId,
    sourceTrackId: params.sourceTrackId,
    sourceTrackTitle: params.sourceTrackTitle,
    sourceTrackArtist: params.sourceTrackArtist,
    refineOptions: params.refineOptions,
    createdAt: Date.now(),
  };

  await fsp.writeFile(path.join(sessionDir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf8');
  uploadSessionsMap.set(uploadId, meta);
  return { uploadId };
}

export async function appendStemUploadChunk(
  uploadId: string,
  chunkIndex: number,
  chunkBuffer: Buffer
): Promise<{ chunkIndex: number; totalChunks: number; bytes: number }> {
  await initStemJobQueue();
  const meta = await getUploadSessionMeta(uploadId);
  if (!meta) {
    throw new Error('上传会话不存在或已过期，请重新开始分离任务');
  }
  if (
    !Number.isInteger(chunkIndex) ||
    chunkIndex < 0 ||
    chunkIndex >= meta.totalChunks
  ) {
    throw new Error(`分片索引越界 (${chunkIndex}/${meta.totalChunks})`);
  }
  if (!Buffer.isBuffer(chunkBuffer) || chunkBuffer.byteLength === 0) {
    throw new Error(`分片 #${chunkIndex} 数据为空`);
  }

  const chunksDir = path.join(UPLOADS_ROOT, meta.uploadId, 'chunks');
  const partPath = path.join(chunksDir, `${chunkIndex}.part`);
  const tmpPath = `${partPath}.tmp-${process.pid}-${Date.now()}`;
  await fsp.writeFile(tmpPath, chunkBuffer);
  await fsp.rename(tmpPath, partPath);

  return {
    chunkIndex,
    totalChunks: meta.totalChunks,
    bytes: chunkBuffer.byteLength,
  };
}

export async function commitStemUploadSession(
  uploadId: string
): Promise<ServerStemJobPublic> {
  await initStemJobQueue();
  const meta = await getUploadSessionMeta(uploadId);
  if (!meta) {
    throw new Error('上传会话不存在或已过期，请重新发起分离任务');
  }

  const sessionDir = path.join(UPLOADS_ROOT, meta.uploadId);
  const chunksDir = path.join(sessionDir, 'chunks');
  const assembledPath = path.join(sessionDir, `assembled.${meta.ext}`);

  let assembledBytes = 0;
  for (let i = 0; i < meta.totalChunks; i++) {
    const partPath = path.join(chunksDir, `${i}.part`);
    if (!fs.existsSync(partPath)) {
      throw new Error(`服务端缺少音频分片 #${i + 1}/${meta.totalChunks}，请重试上传`);
    }
    const stat = await fsp.stat(partPath);
    assembledBytes += stat.size;
  }

  if (assembledBytes <= 0) {
    throw new Error('合并后的音频分片为空');
  }

  const outStream = fs.createWriteStream(assembledPath);
  let outStreamErr: Error | null = null;
  const onOutError = (err: Error) => {
    outStreamErr = err;
  };
  outStream.once('error', onOutError);

  try {
    for (let i = 0; i < meta.totalChunks; i++) {
      const partPath = path.join(chunksDir, `${i}.part`);
      const inStream = fs.createReadStream(partPath);
      for await (const chunk of inStream) {
        if (outStreamErr) throw outStreamErr;
        if (!outStream.write(chunk)) {
          await new Promise<void>((resolve, reject) => {
            const onDrain = () => {
              outStream.off('error', onWriteErr);
              resolve();
            };
            const onWriteErr = (err: Error) => {
              outStream.off('drain', onDrain);
              reject(err);
            };
            outStream.once('drain', onDrain);
            outStream.once('error', onWriteErr);
          });
        }
      }
      if (outStreamErr) throw outStreamErr;
    }

    await new Promise<void>((resolve, reject) => {
      if (outStreamErr) {
        reject(outStreamErr);
        return;
      }
      const onFinish = () => {
        outStream.off('error', onEndErr);
        resolve();
      };
      const onEndErr = (err: Error) => {
        outStream.off('finish', onFinish);
        reject(err);
      };
      outStream.once('finish', onFinish);
      outStream.once('error', onEndErr);
      outStream.end();
    });
  } catch (err) {
    outStream.destroy();
    throw err;
  } finally {
    outStream.off('error', onOutError);
  }

  const job = await enqueueServerStemJobFromFile({
    inputFilePath: assembledPath,
    ext: meta.ext,
    taskId: meta.taskId,
    sourceTrackId: meta.sourceTrackId,
    sourceTrackTitle: meta.sourceTrackTitle,
    sourceTrackArtist: meta.sourceTrackArtist,
    refineOptions: meta.refineOptions,
  });

  uploadSessionsMap.delete(meta.uploadId);
  await fsp.rm(sessionDir, { recursive: true, force: true }).catch(() => {});
  return job;
}

export async function abortStemUploadSession(uploadId: string): Promise<void> {
  const safeId = uploadId.replace(/[^a-zA-Z0-9-]/g, '');
  if (!safeId || safeId !== uploadId) return;
  uploadSessionsMap.delete(uploadId);
  await fsp.rm(path.join(UPLOADS_ROOT, safeId), { recursive: true, force: true }).catch(() => {});
}

export async function createCompletedRemoteStemJob(params: {
  taskId?: string;
  sourceTrackId?: string;
  sourceTrackTitle?: string;
  sourceTrackArtist?: string;
  serviceName?: string;
  vocalBuffer: Buffer;
  instrumentalBuffer: Buffer;
}): Promise<ServerStemJobPublic> {
  await initStemJobQueue();

  const jobId = crypto.randomUUID();
  const jobDir = path.join(JOBS_ROOT, jobId);
  await fsp.mkdir(jobDir, { recursive: true });

  const vocalFileName = 'vocal.wav';
  const instrumentalFileName = 'instrumental.wav';
  await Promise.all([
    fsp.writeFile(path.join(jobDir, vocalFileName), params.vocalBuffer),
    fsp.writeFile(path.join(jobDir, instrumentalFileName), params.instrumentalBuffer),
  ]);

  const now = Date.now();
  const job: ServerStemJobInternal = {
    id: jobId,
    taskId: params.taskId,
    sourceTrackId: params.sourceTrackId,
    sourceTrackTitle: params.sourceTrackTitle,
    sourceTrackArtist: params.sourceTrackArtist,
    status: 'completed',
    progress: 100,
    stageLabel: params.serviceName
      ? `${params.serviceName} 分离完成`
      : '外部 AI 分离完成',
    detailLabel: '已保存独立 Vocal 与 Instrumental 音轨',
    estimatedRemainingSec: 0,
    paused: false,
    cancelled: false,
    createdAt: now,
    startedAt: now,
    finishedAt: now,
    vocalReady: true,
    instrumentalReady: true,
    vocalSizeBytes: params.vocalBuffer.byteLength,
    instrumentalSizeBytes: params.instrumentalBuffer.byteLength,
    jobDir,
    inputFileName: 'input.bin',
    vocalFileName,
    instrumentalFileName,
    ckptFileName: 'ckpt.bin',
  };

  jobsMap.set(jobId, job);
  await persistJobManifest(job);
  return toPublicJob(job);
}

export async function getServerStemJob(jobId: string): Promise<ServerStemJobPublic | null> {
  await initStemJobQueue();
  const job = jobsMap.get(jobId);
  return job ? toPublicJob(job) : null;
}

export async function listServerStemJobs(): Promise<ServerStemJobPublic[]> {
  await initStemJobQueue();
  return Array.from(jobsMap.values())
    .sort((a, b) => b.createdAt - a.createdAt)
    .map(toPublicJob);
}

export async function pauseServerStemJob(jobId: string): Promise<ServerStemJobPublic | null> {
  await initStemJobQueue();
  const job = jobsMap.get(jobId);
  if (!job) return null;
  if (['completed', 'cancelled', 'error'].includes(job.status)) {
    return toPublicJob(job);
  }

  job.paused = true;
  if (activeRunningJobId === jobId && activeChildProc?.connected) {
    activeChildProc.send({ type: 'pause' });
  }
  if (job.status === 'queued') {
    job.status = 'paused';
    job.stageLabel = '已暂停分离（排队中）';
    job.detailLabel = '点击「继续」将重新加入后台队列';
    await persistJobManifest(job);
  } else {
    job.stageLabel = '正在当前分段结束后暂停…';
    await persistJobManifest(job);
  }
  return toPublicJob(job);
}

export async function resumeServerStemJob(jobId: string): Promise<ServerStemJobPublic | null> {
  await initStemJobQueue();
  const job = jobsMap.get(jobId);
  if (!job) return null;
  if (job.status === 'completed' || job.status === 'cancelled') {
    return toPublicJob(job);
  }

  const inputPath = path.join(job.jobDir, job.inputFileName);
  if (!fs.existsSync(inputPath)) {
    throw new Error('原始音频文件已不存在，无法继续，请重新发起分离任务');
  }

  job.paused = false;
  job.cancelled = false;
  job.error = undefined;
  job.status = 'queued';
  job.stageLabel = activeRunningJobId
    ? '已恢复，等待后台分离队列调度'
    : '已恢复，准备继续 AI 分离';
  await persistJobManifest(job);

  if (!pendingQueue.includes(jobId) && activeRunningJobId !== jobId) {
    pendingQueue.push(jobId);
  }
  pumpQueue();
  return toPublicJob(job);
}

export async function cancelServerStemJob(jobId: string): Promise<ServerStemJobPublic | null> {
  await initStemJobQueue();
  const job = jobsMap.get(jobId);
  if (!job) return null;

  job.cancelled = true;
  job.paused = false;
  if (activeRunningJobId === jobId && activeChildProc?.connected) {
    activeChildProc.send({ type: 'cancel' });
  }
  if (job.status === 'queued' || job.status === 'paused' || job.status === 'interrupted') {
    job.status = 'cancelled';
    job.stageLabel = '任务已取消';
    job.estimatedRemainingSec = null;
    job.finishedAt = Date.now();
    await persistJobManifest(job);
    await Promise.all([
      fsp.rm(path.join(job.jobDir, job.inputFileName), { force: true }).catch(() => {}),
      fsp.rm(path.join(job.jobDir, job.ckptFileName), { force: true }).catch(() => {}),
    ]);
  } else if (job.status !== 'completed') {
    job.stageLabel = '正在取消任务…';
    await persistJobManifest(job);
  }
  return toPublicJob(job);
}

export async function deleteServerStemJob(jobId: string): Promise<boolean> {
  await initStemJobQueue();
  const job = jobsMap.get(jobId);
  if (!job) return false;
  job.cancelled = true;
  if (activeRunningJobId === jobId && activeChildProc?.connected) {
    activeChildProc.send({ type: 'cancel' });
  }
  jobsMap.delete(jobId);
  await fsp.rm(job.jobDir, { recursive: true, force: true }).catch(() => {});
  return true;
}

export async function getServerStemDownloadPath(
  jobId: string,
  stem: string
): Promise<string | null> {
  await initStemJobQueue();
  const job = jobsMap.get(jobId);
  if (!job || job.status !== 'completed') return null;
  const fileName =
    stem === 'vocal'
      ? job.vocalFileName
      : stem === 'instrumental'
      ? job.instrumentalFileName
      : null;
  if (!fileName) return null;
  const fullPath = path.join(job.jobDir, fileName);
  return fs.existsSync(fullPath) ? fullPath : null;
}
