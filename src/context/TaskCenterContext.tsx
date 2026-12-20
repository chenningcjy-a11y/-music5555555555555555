import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  DEFAULT_MDX_MODEL_ID,
  getMdxModelDescriptor,
  getPresetRefineDefaults,
  normalizeBuiltInMdxModelId,
} from '../audio/mdxDsp';
import { fetchProviders, inferClientModelCapabilities } from '../services/ai';
import {
  cancelServerStemJobApi,
  checkStemSeparationPreflight,
  decodeAudioBlobTo44kStereo,
  deleteServerStemJobApi,
  downloadServerStemsAndSave,
  executeRemoteDemucsSeparation,
  fetchServerStemJobStatus,
  pauseServerStemJobApi,
  requestAiSeparationPlan,
  resolveEffectiveSeparationBackend,
  resumeServerStemJobApi,
  ServerStemJobDto,
  submitServerStemJob,
} from '../services/ai/musicSeparationService';
import { buildStandalonePlayerHtml } from '../services/standalonePlayerHtml';
import {
  STAGE_QUALITY_DIMENSIONS,
  StageRenderController,
  StageRenderPausedError,
  StageVideoQuality,
  startStageVideoRender,
  verifyMvExportCheckpoint,
} from '../services/stageVideoRenderer';
import {
  clearAiTasks,
  clearMvExportCheckpoint,
  deleteAiTaskById,
  deleteMvExportResultAndCheckpoints,
  getAllAiTasks,
  getAudioBlob,
  getMvBlobById,
  getMvExportResult,
  getMvRecordById,
  getTrackById,
  getTrackMvs,
  loadMvExportCheckpoint,
  saveAiTask,
  saveMvExportCheckpoint,
  saveMvExportResult,
  saveTrackStems,
} from '../services/storage';
import {
  AiTaskCategory,
  AiTaskRecord,
  AiTaskStageLog,
  AiTaskStatus,
  MvExportResultMeta,
  MvExportTaskConfig,
} from '../types/ai';
import {
  AnimationIntensity,
  BuiltInMdxModelId,
  FontPresetId,
  SeparationEngineMode,
  StemSeparationQuality,
  StemSeparationRefineOptions,
  TrackMetadata,
  TrackMvRecord,
  TrackStemsRecord,
} from '../types/music';
import { formatFileSize, formatTime } from '../utils/constants';
import {
  buildZipBlob,
  sanitizeFileName,
  saveEntriesToDirectoryHandle,
  triggerBlobDownload,
  ZipPackageEntry,
} from '../utils/zipStoreBuilder';
import type { WorkerInMessage, WorkerOutMessage } from '../workers/stemSeparatorWorker';
import { useMusic } from './MusicContext';

export function isActiveTaskStatus(status: AiTaskStatus): boolean {
  return (
    status === 'queued' ||
    status === 'running' ||
    status === 'paused' ||
    status === 'awaiting_confirmation'
  );
}

export function isRunningOrQueuedStatus(status: AiTaskStatus): boolean {
  return status === 'queued' || status === 'running' || status === 'paused';
}

async function resolveHydratedMvRecord(
  trackId: string,
  preferredMvId?: string | null,
  candidate?: TrackMvRecord | null
): Promise<TrackMvRecord | null> {
  const hydrateRecord = async (
    rec: TrackMvRecord | null | undefined
  ): Promise<TrackMvRecord | null> => {
    if (!rec) return null;
    if (rec.videoBlob && rec.videoBlob.size > 0) return rec;
    if (rec.sourceType === 'local') {
      const blob = await getMvBlobById(rec.id);
      if (blob && blob.size > 0) {
        return { ...rec, videoBlob: blob };
      }
    }
    if (rec.externalUrl) return rec;
    return null;
  };

  const hydratedCandidate = await hydrateRecord(candidate);
  if (hydratedCandidate) return hydratedCandidate;

  if (preferredMvId) {
    const byId = await hydrateRecord(await getMvRecordById(preferredMvId));
    if (byId) return byId;
  }

  const allMvs = await getTrackMvs(trackId);
  const prioritized = [
    ...allMvs.filter((m) => m.isActive),
    ...allMvs.filter((m) => !m.isActive),
  ];
  for (const item of prioritized) {
    const hydrated = await hydrateRecord(item);
    if (hydrated) return hydrated;
  }

  return null;
}

async function inspectMvAndVerifyCheckpoint(params: {
  taskId: string;
  trackId: string;
  rawConfig: MvExportTaskConfig;
  mvCandidate?: TrackMvRecord | null;
  forceMvIfTrackHasOne?: boolean;
}) {
  const { taskId, trackId, rawConfig, mvCandidate, forceMvIfTrackHasOne } = params;
  const hydratedMv = await resolveHydratedMvRecord(
    trackId,
    rawConfig.mvId,
    mvCandidate || null
  );
  const hasStoredMv = Boolean(
    hydratedMv && (hydratedMv.videoBlob || hydratedMv.externalUrl)
  );
  const effectiveIncludeMv = Boolean(
    rawConfig.includeMvInVideo ||
      rawConfig.mvId ||
      (forceMvIfTrackHasOne && hasStoredMv)
  );

  const effectiveConfig: MvExportTaskConfig = {
    ...rawConfig,
    includeMvInVideo: effectiveIncludeMv,
    mvId: effectiveIncludeMv && hydratedMv ? hydratedMv.id : null,
  };

  const dims =
    STAGE_QUALITY_DIMENSIONS[effectiveConfig.quality as StageVideoQuality] ||
    STAGE_QUALITY_DIMENSIONS['720p'];
  const cp = await loadMvExportCheckpoint(taskId);
  if (!cp) {
    return {
      effectiveConfig,
      hydratedMv: effectiveIncludeMv ? hydratedMv : null,
      hasStoredMv,
      checkpoint: null,
      hadStaleCheckpoint: false,
      mvLoadedInCheckpoint: false,
      reason: '暂无已保存断点',
    };
  }

  const validation = verifyMvExportCheckpoint({
    meta: cp.meta,
    batches: cp.batches,
    expectedWidth: dims.width,
    expectedHeight: dims.height,
    expectedFps: effectiveConfig.fps,
    expectMv: effectiveIncludeMv,
    expectedMvId: hydratedMv?.id || null,
  });

  if (!validation.valid || (effectiveIncludeMv && !validation.mvLoaded)) {
    await clearMvExportCheckpoint(taskId);
    return {
      effectiveConfig,
      hydratedMv: effectiveIncludeMv ? hydratedMv : null,
      hasStoredMv,
      checkpoint: null,
      hadStaleCheckpoint: true,
      mvLoadedInCheckpoint: false,
      reason: validation.reason,
    };
  }

  return {
    effectiveConfig,
    hydratedMv: effectiveIncludeMv ? hydratedMv : null,
    hasStoredMv,
    checkpoint: cp,
    hadStaleCheckpoint: false,
    mvLoadedInCheckpoint: validation.mvLoaded,
    reason: validation.reason,
  };
}

interface TaskRunnerHandle {
  kind: 'server-stem' | 'local-worker-stem' | 'abort-controller' | 'mv-export';
  abortController?: AbortController;
  worker?: Worker;
  mvController?: StageRenderController;
  paused?: boolean;
  cancelled?: boolean;
}

export interface EnqueueMvExportParams {
  track: TrackMetadata;
  mvRecord?: TrackMvRecord | null;
  config: MvExportTaskConfig;
  directoryHandle?: FileSystemDirectoryHandle | null;
}

interface BeginAdHocTaskParams {
  taskName: string;
  category: AiTaskCategory;
  providerName: string;
  modelName: string;
  track?: TrackMetadata | null;
  trackTitle?: string;
  replayPayload?: AiTaskRecord['replayPayload'];
}

interface TaskCenterContextValue {
  tasks: AiTaskRecord[];
  selectedTaskId: string | null;
  setSelectedTaskId: (id: string | null) => void;
  hasLocalBackgroundTask: boolean;
  runningCount: number;
  queuedCount: number;
  completedCount: number;
  failedCount: number;

  enqueueStemSeparationTask: (
    track: TrackMetadata,
    options?: {
      engineMode?: SeparationEngineMode;
      serviceId?: string;
      aiProviderId?: string;
      qualityPreset?: StemSeparationQuality;
      mdxModelId?: BuiltInMdxModelId;
    }
  ) => Promise<string>;
  enqueueMvExportTask: (params: EnqueueMvExportParams) => Promise<string>;
  getActiveStemTaskForTrack: (trackId: string) => AiTaskRecord | undefined;
  getLatestStemTaskForTrack: (trackId: string) => AiTaskRecord | undefined;
  getLatestMvExportTaskForTrack: (trackId: string) => AiTaskRecord | undefined;
  downloadMvExportResult: (taskId: string) => Promise<boolean>;

  beginAdHocTask: (params: BeginAdHocTaskParams) => {
    task: AiTaskRecord;
    signal: AbortSignal;
  };
  updateTask: (taskId: string, patch: Partial<AiTaskRecord>, logStage?: string) => void;
  finishTask: (
    taskId: string,
    status: AiTaskStatus,
    extra?: Partial<AiTaskRecord>
  ) => void;

  pauseTask: (taskId: string) => Promise<void>;
  resumeTask: (taskId: string) => Promise<void>;
  cancelTask: (taskId: string) => Promise<void>;
  retryTask: (taskId: string) => Promise<void>;
  deleteTaskRecord: (taskId: string) => Promise<void>;
  deleteTaskStemResult: (taskId: string) => Promise<void>;
  deleteTaskMvExportResult: (taskId: string) => Promise<number>;
  clearCompletedOrAllTasks: () => Promise<void>;
  reloadTasksFromStorage: () => Promise<void>;
}

const TaskCenterContext = createContext<TaskCenterContextValue | null>(null);

async function dataUrlToBlobHelper(
  dataUrl: string
): Promise<{ blob: Blob; ext: string } | null> {
  try {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    const mime = blob.type || 'image/png';
    const ext =
      mime.includes('jpeg') || mime.includes('jpg')
        ? 'jpg'
        : mime.includes('webp')
        ? 'webp'
        : 'png';
    return { blob, ext };
  } catch {
    return null;
  }
}

function makeTaskId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `task-${crypto.randomUUID()}`;
  }
  return `task-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function appendStageLog(
  existing: AiTaskStageLog[] | undefined,
  stage: string,
  detail?: string
): AiTaskStageLog[] {
  const logs = existing ? [...existing] : [];
  const last = logs[logs.length - 1];
  if (last && last.stage === stage && last.detail === detail) {
    return logs;
  }
  logs.push({ timestamp: Date.now(), stage, detail });
  return logs.slice(-40);
}

function mapServerStatusToTaskStatus(status: ServerStemJobDto['status']): AiTaskStatus {
  switch (status) {
    case 'queued':
      return 'queued';
    case 'paused':
      return 'paused';
    case 'completed':
      return 'completed';
    case 'cancelled':
      return 'cancelled';
    case 'interrupted':
      return 'interrupted';
    case 'error':
      return 'error';
    default:
      return 'running';
  }
}

export const TaskCenterProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const {
    tracks,
    separationEngineMode,
    refreshStemMetas,
    removeTrackStems,
    showToast,
  } = useMusic();

  const [tasks, setTasks] = useState<AiTaskRecord[]>([]);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);

  const tasksRef = useRef<AiTaskRecord[]>([]);
  tasksRef.current = tasks;

  const tracksRef = useRef<TrackMetadata[]>(tracks);
  tracksRef.current = tracks;

  const runnersRef = useRef<Map<string, TaskRunnerHandle>>(new Map());
  const localQueueRef = useRef<Array<() => Promise<void>>>([]);
  const localWorkerBusyRef = useRef(false);
  const mvExportQueueRef = useRef<Array<() => Promise<void>>>([]);
  const mvExportBusyRef = useRef(false);
  const mvExportDirHandlesRef = useRef<Map<string, FileSystemDirectoryHandle>>(new Map());
  const hydratedRef = useRef(false);

  const upsertTaskState = useCallback(
    (
      taskId: string,
      updater: (prev: AiTaskRecord) => AiTaskRecord,
      persist = true
    ) => {
      setTasks((prev) =>
        prev.map((item) => {
          if (item.id !== taskId) return item;
          const next = updater(item);
          if (persist) {
            void saveAiTask(next);
          }
          return next;
        })
      );
    },
    []
  );

  const updateTask = useCallback(
    (
      taskId: string,
      patch: Partial<AiTaskRecord>,
      logStage?: string,
      persist = true
    ) => {
      upsertTaskState(
        taskId,
        (item) => ({
          ...item,
          ...patch,
          stageLogs: logStage
            ? appendStageLog(
                item.stageLogs,
                logStage,
                patch.resultSummary || patch.stageLabel
              )
            : item.stageLogs,
        }),
        persist
      );
    },
    [upsertTaskState]
  );

  const finishTask = useCallback(
    (taskId: string, status: AiTaskStatus, extra?: Partial<AiTaskRecord>) => {
      runnersRef.current.delete(taskId);
      upsertTaskState(taskId, (item) => {
        const nextStage =
          extra?.stageLabel ||
          (status === 'completed'
            ? '任务已完成'
            : status === 'cancelled'
            ? '任务已取消'
            : status === 'interrupted'
            ? '任务已中断'
            : '任务执行失败');
        return {
          ...item,
          ...extra,
          status,
          finishedAt: extra?.finishedAt ?? Date.now(),
          progress: status === 'completed' ? 100 : extra?.progress ?? item.progress,
          estimatedRemainingSec: status === 'completed' ? 0 : null,
          stageLogs: appendStageLog(
            item.stageLogs,
            nextStage,
            extra?.errorMessage || extra?.resultSummary
          ),
        };
      });
    },
    [upsertTaskState]
  );

  const syncCompletedServerJobToLocal = useCallback(
    async (params: {
      taskId: string;
      jobId: string;
      job: ServerStemJobDto;
      sourceTrackId: string;
      sourceTrackTitle: string;
      durationSec: number;
      refineOptions?: StemSeparationRefineOptions;
      signal: AbortSignal;
      fromReconcile?: boolean;
    }) => {
      const {
        taskId,
        jobId,
        job,
        sourceTrackId,
        sourceTrackTitle,
        durationSec,
        refineOptions,
        signal,
        fromReconcile,
      } = params;

      const expectedTotal =
        (job.vocalSizeBytes || 0) + (job.instrumentalSizeBytes || 0);
      updateTask(taskId, {
        status: 'running',
        progress: 94,
        stageLabel:
          expectedTotal > 0
            ? `正在下载人声与伴奏音轨 (0% · 0 B / ${formatFileSize(expectedTotal)})`
            : '正在从服务器下载人声与伴奏音轨…',
        stepLabel: job.stepLabel,
        currentChunk: job.currentChunk,
        totalChunks: job.totalChunks,
        estimatedRemainingSec: expectedTotal > 0 ? Math.max(2, Math.ceil(expectedTotal / (2 * 1024 * 1024))) : 5,
      });

      const effectiveRefine = refineOptions || job.refineOptions;
      let lastDownloadPersistAt = 0;
      const record = await downloadServerStemsAndSave({
        jobId,
        trackId: sourceTrackId,
        duration: durationSec,
        vocalSizeBytes: job.vocalSizeBytes,
        instrumentalSizeBytes: job.instrumentalSizeBytes,
        refineOptions: effectiveRefine,
        mdxModelId: job.mdxModelId || effectiveRefine?.mdxModelId,
        mdxModelName: job.mdxModelName,
        signal,
        onDownloadProgress: ({
          phase,
          downloadedBytes,
          totalBytes,
          speedBytesPerSec,
        }) => {
          if (phase === 'saving') {
            updateTask(taskId, {
              status: 'running',
              progress: 98,
              estimatedRemainingSec: 1,
              stageLabel: `正在写入浏览器本地曲库缓存 (${formatFileSize(totalBytes)})…`,
            });
            return;
          }
          const pct =
            totalBytes > 0
              ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
              : 0;
          const speedLabel =
            speedBytesPerSec && speedBytesPerSec > 1024
              ? ` · ${formatFileSize(speedBytesPerSec)}/s`
              : '';
          const etaSec =
            speedBytesPerSec &&
            speedBytesPerSec > 1024 &&
            totalBytes > downloadedBytes
              ? Math.max(1, Math.ceil((totalBytes - downloadedBytes) / speedBytesPerSec))
              : null;

          const now = Date.now();
          const shouldPersist = pct >= 100 || now - lastDownloadPersistAt >= 2500;
          if (shouldPersist) lastDownloadPersistAt = now;

          updateTask(
            taskId,
            {
              status: 'running',
              progress: Math.max(94, Math.min(98, Math.round(94 + (pct / 100) * 4))),
              estimatedRemainingSec: etaSec,
              stageLabel:
                totalBytes > 0
                  ? `正在下载人声与伴奏音轨 (${pct}% · ${formatFileSize(downloadedBytes)} / ${formatFileSize(totalBytes)}${speedLabel})`
                  : `正在下载人声与伴奏音轨 (${formatFileSize(downloadedBytes)}${speedLabel})…`,
            },
            undefined,
            shouldPersist
          );
        },
      });

      updateTask(taskId, {
        status: 'running',
        progress: 99,
        estimatedRemainingSec: 1,
        stageLabel: '正在预解码音轨到播放器引擎…',
      });

      await refreshStemMetas(sourceTrackId, !fromReconcile);

      const stemMeta = {
        trackId: sourceTrackId,
        modelId: record.modelId,
        modelName: record.modelName,
        engineUsed: record.engineUsed,
        duration: record.duration,
        createdAt: record.createdAt,
        vocalSizeBytes: record.vocalBlob.size,
        instrumentalSizeBytes: record.instrumentalBlob.size,
        qualityPreset: record.qualityPreset,
        aiAdvisorSummary: record.aiAdvisorSummary,
      };

      finishTask(taskId, 'completed', {
        stageLabel: fromReconcile
          ? '人声与伴奏分离完成（后台已完成并恢复结果）'
          : '人声与伴奏分离完成',
        resultSummary: `已生成「${sourceTrackTitle}」的独立人声与伴奏音轨 (${record.modelName})`,
        stemMeta,
      });
      if (!fromReconcile) {
        showToast(`「${sourceTrackTitle}」人声与伴奏分离完成`);
      }
    },
    [finishTask, refreshStemMetas, showToast, updateTask]
  );

  const pollServerJobUntilTerminal = useCallback(
    async (
      taskId: string,
      jobId: string,
      sourceTrackId: string,
      sourceTrackTitle: string,
      durationSec: number,
      refineOptions?: StemSeparationRefineOptions,
      options?: { rethrowOnLostServerJob?: boolean }
    ) => {
      const ctrl = new AbortController();
      runnersRef.current.set(taskId, {
        kind: 'server-stem',
        abortController: ctrl,
      });

      let consecutiveErrors = 0;
      let consecutive404 = 0;
      let lastPersistedAt = 0;
      let lastPersistedSig = '';
      const MAX_TRANSIENT_ERRORS = 8;
      const MAX_404_RETRIES = 3;

      while (!ctrl.signal.aborted) {
        try {
          const res = await fetchServerStemJobStatus(jobId, ctrl.signal);
          if (ctrl.signal.aborted) return;

          if (!res.job) {
            if (res.statusCode === 404) {
              consecutive404++;
              if (consecutive404 < MAX_404_RETRIES) {
                await new Promise((r) => setTimeout(r, 1200));
                continue;
              }
              const lostErrMsg =
                res.error || '服务端任务已过期或服务重启导致中断，可点击重试重新执行。';
              if (options?.rethrowOnLostServerJob) {
                const err = new Error(lostErrMsg);
                err.name = 'ServerJobLostError';
                throw err;
              }
              finishTask(taskId, 'interrupted', {
                stageLabel: '服务端任务记录不存在或已过期',
                errorMessage: lostErrMsg,
              });
              return;
            }

            // Transient server errors (503 Service Unavailable, 502, 504, 429, 500, etc.)
            consecutive404 = 0;
            consecutiveErrors++;
            if (consecutiveErrors < MAX_TRANSIENT_ERRORS) {
              updateTask(taskId, {
                status: 'running',
                stageLabel: `服务端短暂忙碌，正在自动重连查询进度 (${consecutiveErrors}/${MAX_TRANSIENT_ERRORS} · HTTP ${res.statusCode})`,
              });
              const waitMs = Math.min(5000, 1200 * consecutiveErrors);
              await new Promise((r) => setTimeout(r, waitMs));
              continue;
            }

            const errMsg =
              res.error || `查询服务端任务状态失败 (HTTP ${res.statusCode})`;
            if (options?.rethrowOnLostServerJob) {
              const err = new Error(errMsg);
              err.name = 'ServerJobLostError';
              throw err;
            }
            finishTask(taskId, 'interrupted', {
              stageLabel: '无法连接服务端任务状态接口',
              errorMessage: errMsg,
            });
            return;
          }

          consecutiveErrors = 0;
          consecutive404 = 0;
          const job = res.job;
          const mappedStatus = mapServerStatusToTaskStatus(job.status);

          if (job.status === 'paused') {
            runnersRef.current.delete(taskId);
            updateTask(
              taskId,
              {
                status: 'paused',
                progress: job.progress,
                stageLabel: job.stageLabel,
                stepLabel: job.stepLabel,
                currentChunk: job.currentChunk,
                totalChunks: job.totalChunks,
                estimatedRemainingSec: null,
              },
              job.stageLabel
            );
            return;
          }

          if (job.status === 'cancelled') {
            finishTask(taskId, 'cancelled', {
              stageLabel: job.stageLabel || '任务已取消',
              errorMessage: '用户取消任务',
            });
            return;
          }

          if (job.status === 'interrupted') {
            finishTask(taskId, 'interrupted', {
              stageLabel: job.stageLabel || '服务端处理中断',
              errorMessage: job.error || '服务端进程中断，请点击重试继续分离',
            });
            return;
          }

          if (job.status === 'error') {
            finishTask(taskId, 'error', {
              stageLabel: job.stageLabel || '服务端音源分离失败',
              errorMessage: job.error || '服务端音源分离失败',
            });
            return;
          }

          if (job.status === 'completed') {
            await syncCompletedServerJobToLocal({
              taskId,
              jobId,
              job,
              sourceTrackId,
              sourceTrackTitle,
              durationSec,
              refineOptions,
              signal: ctrl.signal,
            });
            return;
          }

          const progressVal = Math.min(
            96,
            Math.max(
              job.status === 'queued' || job.status === 'downloading-model' ? 8 : 0,
              job.progress
            )
          );
          const nowMs = Date.now();
          const sig = `${mappedStatus}|${job.stageLabel}|${job.currentChunk ?? ''}|${job.totalChunks ?? ''}`;
          const shouldPersist = sig !== lastPersistedSig || nowMs - lastPersistedAt >= 2800;
          if (shouldPersist) {
            lastPersistedSig = sig;
            lastPersistedAt = nowMs;
          }

          updateTask(
            taskId,
            {
              status: mappedStatus,
              progress: progressVal,
              stageLabel: job.stageLabel,
              stepLabel: job.stepLabel,
              currentChunk: job.currentChunk,
              totalChunks: job.totalChunks,
              estimatedRemainingSec: job.estimatedRemainingSec,
            },
            undefined,
            shouldPersist
          );

          await new Promise((r) => setTimeout(r, 1500));
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            return;
          }
          if (err instanceof Error && err.name === 'ServerJobLostError') {
            throw err;
          }
          consecutiveErrors++;
          if (consecutiveErrors >= MAX_TRANSIENT_ERRORS) {
            const errMsg = err instanceof Error ? err.message : '网络中断，请稍后重试';
            if (options?.rethrowOnLostServerJob) {
              const wrapped = new Error(errMsg);
              wrapped.name = 'ServerJobLostError';
              throw wrapped;
            }
            finishTask(taskId, 'interrupted', {
              stageLabel: '无法连接服务端任务状态接口',
              errorMessage: errMsg,
            });
            return;
          }
          updateTask(taskId, {
            status: 'running',
            stageLabel: `网络连接波动，正在自动重试 (${consecutiveErrors}/${MAX_TRANSIENT_ERRORS})`,
          });
          await new Promise((r) =>
            setTimeout(r, Math.min(5000, 1200 * consecutiveErrors))
          );
        }
      }
    },
    [finishTask, syncCompletedServerJobToLocal, updateTask]
  );

  const pumpLocalWorkerQueue = useCallback(() => {
    if (localWorkerBusyRef.current) return;
    const nextJob = localQueueRef.current.shift();
    if (!nextJob) return;
    localWorkerBusyRef.current = true;
    void nextJob().finally(() => {
      localWorkerBusyRef.current = false;
      pumpLocalWorkerQueue();
    });
  }, []);

  const launchServerStemExecution = useCallback(
    async (
      taskId: string,
      track: TrackMetadata,
      refineOptions?: StemSeparationRefineOptions,
      options?: { rethrowBeforeJobCreated?: boolean }
    ) => {
      const ctrl = new AbortController();
      runnersRef.current.set(taskId, {
        kind: 'server-stem',
        abortController: ctrl,
      });

      let serverJobCreated = false;
      try {
        updateTask(
          taskId,
          {
            status: 'running',
            progress: 1,
            stageLabel: '正在读取曲目音频准备分段上传至服务器',
            engineLabel: refineOptions?.aiProviderName
              ? `${refineOptions.aiProviderName} 协同 · 服务端 ONNX Runtime`
              : '服务端 ONNX Runtime (后台持久化队列)',
          },
          '提交服务端后台队列'
        );

        const audioBlob = await getAudioBlob(track.id);
        if (!audioBlob) {
          throw new Error('本地曲库中未找到该曲目的音频数据');
        }

        let lastUploadPersistAt = 0;
        const job = await submitServerStemJob({
          taskId,
          track,
          audioBlob,
          refineOptions,
          signal: ctrl.signal,
          onUploadProgress: ({
            sentBytes,
            totalBytes,
            chunkIndex,
            totalChunks,
            speedBytesPerSec,
          }) => {
            const pct = Math.min(100, Math.round((sentBytes / Math.max(1, totalBytes)) * 100));
            const taskProgress = Math.max(1, Math.min(8, Math.round(1 + (pct / 100) * 7)));
            const speedLabel =
              speedBytesPerSec && speedBytesPerSec > 1024
                ? ` · ${formatFileSize(speedBytesPerSec)}/s`
                : '';
            const now = Date.now();
            const shouldPersist = pct >= 100 || now - lastUploadPersistAt >= 2000;
            if (shouldPersist) lastUploadPersistAt = now;

            updateTask(
              taskId,
              {
                status: 'running',
                progress: taskProgress,
                stageLabel:
                  totalChunks > 1
                    ? `正在上传音频至服务器 (${pct}% · ${formatFileSize(sentBytes)} / ${formatFileSize(totalBytes)} · 分片 ${chunkIndex}/${totalChunks}${speedLabel})`
                    : `正在上传音频至服务器 (${pct}% · ${formatFileSize(sentBytes)} / ${formatFileSize(totalBytes)}${speedLabel})`,
              },
              undefined,
              shouldPersist
            );
          },
        });
        serverJobCreated = true;

        // Respect if user cancelled right during upload
        const runner = runnersRef.current.get(taskId);
        if (!runner || runner.cancelled) {
          await cancelServerStemJobApi(job.id);
          return;
        }

        updateTask(
          taskId,
          {
            backendJobId: job.id,
            status: mapServerStatusToTaskStatus(job.status),
            progress: Math.max(8, job.progress),
            stageLabel: job.stageLabel || '音频上传完成，正在启动服务端分离引擎…',
            estimatedRemainingSec: job.estimatedRemainingSec,
          },
          `服务端已接收任务 (Job: ${job.id.slice(0, 8)})`
        );

        await pollServerJobUntilTerminal(
          taskId,
          job.id,
          track.id,
          track.title,
          track.duration,
          refineOptions,
          { rethrowOnLostServerJob: options?.rethrowBeforeJobCreated }
        );
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          finishTask(taskId, 'cancelled', {
            stageLabel: '任务已取消',
            errorMessage: '用户取消任务',
          });
          return;
        }
        if (
          options?.rethrowBeforeJobCreated &&
          (!serverJobCreated ||
            (err instanceof Error && err.name === 'ServerJobLostError'))
        ) {
          throw err;
        }
        finishTask(taskId, 'error', {
          stageLabel: '服务端音源分离失败',
          errorMessage: err instanceof Error ? err.message : '提交或执行分离失败',
        });
      }
    },
    [finishTask, pollServerJobUntilTerminal, updateTask]
  );

  const launchLocalWorkerStemExecution = useCallback(
    (
      taskId: string,
      track: TrackMetadata,
      allowServerFallback: boolean,
      refineOptions?: StemSeparationRefineOptions
    ) => {
      const runnerHandle: TaskRunnerHandle = {
        kind: 'local-worker-stem',
        paused: false,
        cancelled: false,
      };
      runnersRef.current.set(taskId, runnerHandle);

      const run = async () => {
        if (runnerHandle.cancelled) return;

        try {
          updateTask(
            taskId,
            {
              status: 'running',
              progress: 8,
              stageLabel: '正在解码音频为 44.1kHz 立体声波形',
              engineLabel: refineOptions?.aiProviderName
                ? `${refineOptions.aiProviderName} 协同 · 本地 Web Worker`
                : '本地 Web Worker (独立线程)',
            },
            '本地解码音频'
          );

          const audioBlob = await getAudioBlob(track.id);
          if (!audioBlob) {
            throw new Error('本地曲库中未找到该曲目的音频数据');
          }

          const decoded = await decodeAudioBlobTo44kStereo(audioBlob);
          if (runnerHandle.cancelled) return;

          const worker = new Worker(
            new URL('../workers/stemSeparatorWorker.ts', import.meta.url),
            { type: 'module' }
          );
          runnerHandle.worker = worker;

          await new Promise<void>((resolve, reject) => {
            worker.onmessage = async (ev: MessageEvent<WorkerOutMessage>) => {
              const data = ev.data;
              if (data.type === 'progress') {
                updateTask(taskId, {
                  status: data.status === 'paused' ? 'paused' : 'running',
                  progress: data.progress,
                  stageLabel: data.stageLabel,
                  stepLabel: data.stepLabel,
                  currentChunk: data.currentChunk,
                  totalChunks: data.totalChunks,
                  estimatedRemainingSec: data.estimatedRemainingSec ?? null,
                  engineLabel: data.engineLabel,
                });
                return;
              }

              if (data.type === 'cancelled') {
                worker.terminate();
                finishTask(taskId, 'cancelled', {
                  stageLabel: '任务已取消',
                  errorMessage: '用户取消任务',
                });
                resolve();
                return;
              }

              if (data.type === 'error') {
                worker.terminate();
                reject(new Error(data.error));
                return;
              }

              if (data.type === 'completed') {
                worker.terminate();
                const vocalBlob = new Blob([data.vocalWavBuffer], { type: 'audio/wav' });
                const instrumentalBlob = new Blob([data.instrumentalWavBuffer], {
                  type: 'audio/wav',
                });
                const completedDescriptor = getMdxModelDescriptor(
                  data.mdxModelId || refineOptions?.mdxModelId
                );
                const baseModelName = data.mdxModelName || completedDescriptor.name;
                const resolvedModelName = refineOptions?.aiProviderName
                  ? `${refineOptions.aiProviderName} 协同 + ${baseModelName}`
                  : baseModelName;
                const record: TrackStemsRecord = {
                  trackId: track.id,
                  vocalBlob,
                  instrumentalBlob,
                  modelId: completedDescriptor.id,
                  modelName: resolvedModelName,
                  engineUsed: data.engineUsed,
                  duration: data.duration,
                  createdAt: Date.now(),
                  qualityPreset: refineOptions?.qualityPreset,
                  aiAdvisorSummary: refineOptions?.aiAdvisorSummary,
                  refineOptions,
                };
                await saveTrackStems(record);
                await refreshStemMetas(track.id, true);

                finishTask(taskId, 'completed', {
                  stageLabel: '本地 AI 音源分离完成',
                  resultSummary: `已生成「${track.title}」的独立人声与伴奏音轨 (${resolvedModelName})`,
                  stemMeta: {
                    versionId: record.versionId,
                    trackId: track.id,
                    modelId: record.modelId,
                    modelName: record.modelName,
                    engineUsed: record.engineUsed,
                    duration: record.duration,
                    createdAt: record.createdAt,
                    vocalSizeBytes: vocalBlob.size,
                    instrumentalSizeBytes: instrumentalBlob.size,
                    qualityPreset: record.qualityPreset,
                    aiAdvisorSummary: record.aiAdvisorSummary,
                    refineOptions: record.refineOptions,
                  },
                });
                showToast(`「${track.title}」人声与伴奏分离完成`);
                resolve();
              }
            };

            worker.onerror = (err) => {
              worker.terminate();
              reject(new Error(err.message || '本地 Web Worker 执行异常'));
            };

            const leftBuf = decoded.left.buffer.slice(0) as ArrayBuffer;
            const rightBuf = decoded.right.buffer.slice(0) as ArrayBuffer;
            const startMsg: WorkerInMessage = {
              type: 'start',
              taskId,
              trackId: track.id,
              leftBuffer: leftBuf,
              rightBuffer: rightBuf,
              duration: decoded.duration,
              refineOptions,
            };
            worker.postMessage(startMsg, [leftBuf, rightBuf]);
          });
        } catch (err) {
          if (runnerHandle.cancelled) {
            finishTask(taskId, 'cancelled', {
              stageLabel: '任务已取消',
              errorMessage: '用户取消任务',
            });
            return;
          }
          if (allowServerFallback) {
            updateTask(
              taskId,
              {
                stageLabel: '本地浏览器推理受限，已自动转入服务端后台队列',
                engineLabel: '服务端 ONNX Runtime',
              },
              '自动回退至服务端分离队列'
            );
            await launchServerStemExecution(taskId, track, refineOptions);
          } else {
            finishTask(taskId, 'error', {
              stageLabel: '本地浏览器音源分离失败',
              errorMessage:
                err instanceof Error ? err.message : '本地推理失败，建议改用服务端队列',
            });
          }
        }
      };

      localQueueRef.current.push(run);
      pumpLocalWorkerQueue();
    },
    [
      finishTask,
      launchServerStemExecution,
      pumpLocalWorkerQueue,
      refreshStemMetas,
      showToast,
      updateTask,
    ]
  );

  const launchRemoteDemucsExecution = useCallback(
    async (
      taskId: string,
      track: TrackMetadata,
      serviceId: string | undefined,
      serviceName: string
    ) => {
      const ctrl = new AbortController();
      runnersRef.current.set(taskId, {
        kind: 'abort-controller',
        abortController: ctrl,
      });

      try {
        updateTask(
          taskId,
          {
            status: 'running',
            progress: 18,
            stageLabel: `正在上传音频至自定义分离服务 (${serviceName})`,
            engineLabel: serviceName,
          },
          `上传至 ${serviceName}`
        );

        const record = await executeRemoteDemucsSeparation({
          taskId,
          track,
          serviceId,
          serviceName,
          signal: ctrl.signal,
        });

        await refreshStemMetas(track.id, true);
        finishTask(taskId, 'completed', {
          stageLabel: '自定义 HTTP AI 音源分离完成',
          resultSummary: `已生成「${track.title}」的独立人声与伴奏音轨 (${record.modelName})`,
          stemMeta: {
            trackId: track.id,
            modelId: record.modelId,
            modelName: record.modelName,
            engineUsed: record.engineUsed,
            duration: record.duration,
            createdAt: record.createdAt,
            vocalSizeBytes: record.vocalBlob.size,
            instrumentalSizeBytes: record.instrumentalBlob.size,
          },
        });
        showToast(`「${track.title}」人声与伴奏分离完成`);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          finishTask(taskId, 'cancelled', {
            stageLabel: '任务已取消',
            errorMessage: '用户取消任务',
          });
        } else {
          finishTask(taskId, 'error', {
            stageLabel: '自定义 HTTP 音源分离失败',
            errorMessage: err instanceof Error ? err.message : '外部分离服务失败',
          });
        }
      }
    },
    [finishTask, refreshStemMetas, showToast, updateTask]
  );

  const executeStemPipeline = useCallback(
    async (params: {
      taskId: string;
      track: TrackMetadata;
      effectiveMode: SeparationEngineMode;
      resolvedBackend: 'server' | 'local-worker' | 'remote-demucs-http';
      serviceId?: string;
      serviceName: string;
      serviceKind: 'builtin-mdx' | 'custom-ai-hybrid' | 'remote-demucs-http' | 'none';
      aiProviderId?: string;
      qualityPreset: StemSeparationQuality;
      mdxModelId?: BuiltInMdxModelId;
    }) => {
      const {
        taskId,
        track,
        effectiveMode,
        resolvedBackend,
        serviceId,
        serviceName,
        serviceKind,
        aiProviderId,
        qualityPreset,
        mdxModelId,
      } = params;

      if (resolvedBackend === 'remote-demucs-http') {
        await launchRemoteDemucsExecution(taskId, track, serviceId, serviceName);
        return;
      }

      const chosenModelId = normalizeBuiltInMdxModelId(mdxModelId || DEFAULT_MDX_MODEL_ID);
      const chosenDescriptor = getMdxModelDescriptor(chosenModelId);
      let refineOptions: StemSeparationRefineOptions = {
        ...getPresetRefineDefaults(qualityPreset),
        mdxModelId: chosenModelId,
      };
      const useAiAdvisor =
        serviceKind === 'custom-ai-hybrid' || Boolean(aiProviderId);

      if (useAiAdvisor) {
        const planCtrl = new AbortController();
        runnersRef.current.set(taskId, {
          kind: 'abort-controller',
          abortController: planCtrl,
        });

        try {
          updateTask(
            taskId,
            {
              status: 'running',
              progress: 4,
              stageLabel: '正在调用自定义 AI 分析曲目声学特征与分离策略…',
            },
            '启动自定义 AI 声学策略规划'
          );

          const audioBlob = await getAudioBlob(track.id);
          if (!audioBlob) {
            throw new Error('本地曲库中未找到该曲目的音频数据');
          }

          let includeAudioClip = false;
          try {
            const pData = await fetchProviders();
            const chosen =
              (aiProviderId
                ? pData.providers.find((p) => p.id === aiProviderId)
                : null) ||
              pData.providers.find((p) => p.id === pData.defaultProviderId) ||
              pData.providers[0];
            if (chosen) {
              includeAudioClip = Boolean(
                inferClientModelCapabilities(chosen.kind, chosen.model)
                  .audioInputAnalysis
              );
            }
          } catch {
            includeAudioClip = false;
          }

          const plan = await requestAiSeparationPlan({
            track,
            audioBlob,
            providerId: aiProviderId,
            qualityPreset,
            includeAudioClip,
            signal: planCtrl.signal,
          });

          if (planCtrl.signal.aborted) {
            finishTask(taskId, 'cancelled', {
              stageLabel: '任务已取消',
              errorMessage: '用户取消任务',
            });
            return;
          }

          refineOptions = {
            ...plan.refineOptions,
            mdxModelId: chosenModelId,
          };
          updateTask(
            taskId,
            {
              providerName: `${plan.providerName} · 协同`,
              modelName: `${plan.providerName} 协同 + ${chosenDescriptor.name}`,
              stageLabel: `已应用 ${plan.providerName} 声学分离策略，正在进入分离推理…`,
            },
            `AI 声学分离策略已生成 (${plan.modelUsed || plan.providerName})`
          );
        } catch (err) {
          if (
            planCtrl.signal.aborted ||
            (err instanceof DOMException && err.name === 'AbortError')
          ) {
            finishTask(taskId, 'cancelled', {
              stageLabel: '任务已取消',
              errorMessage: '用户取消任务',
            });
            return;
          }
          const reason = err instanceof Error ? err.message : 'AI 接口调用异常';
          refineOptions = {
            ...getPresetRefineDefaults(qualityPreset),
            mdxModelId: chosenModelId,
            aiAdvisorSummary: `AI 策略规划未响应（${reason}），已自动切换为「${qualityPreset}」精细自适应声学参数`,
          };
          updateTask(
            taskId,
            {
              stageLabel: 'AI 策略规划未响应，已自动回退至预设声学优化参数',
            },
            `AI 策略回退：${reason}`
          );
        }
      }

      if (resolvedBackend === 'local-worker') {
        launchLocalWorkerStemExecution(
          taskId,
          track,
          effectiveMode === 'auto',
          refineOptions
        );
      } else if (effectiveMode === 'auto') {
        try {
          await launchServerStemExecution(taskId, track, refineOptions, {
            rethrowBeforeJobCreated: true,
          });
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') {
            return;
          }
          const reason = err instanceof Error ? err.message : '服务端上传连接异常';
          updateTask(
            taskId,
            {
              status: 'running',
              progress: 4,
              stageLabel: '服务端上传受限，已自动切换为本地离线 AI 分离',
              engineLabel: refineOptions?.aiProviderName
                ? `${refineOptions.aiProviderName} 协同 · 本地 Web Worker`
                : '本地 Web Worker (独立线程)',
            },
            `服务端上传失败 (${reason})，自动切换至本地 Web Worker 离线分离`
          );
          launchLocalWorkerStemExecution(taskId, track, false, refineOptions);
        }
      } else {
        await launchServerStemExecution(taskId, track, refineOptions);
      }
    },
    [
      finishTask,
      launchLocalWorkerStemExecution,
      launchRemoteDemucsExecution,
      launchServerStemExecution,
      updateTask,
    ]
  );

  const enqueueStemSeparationTask = useCallback(
    async (
      track: TrackMetadata,
      options?: {
        engineMode?: SeparationEngineMode;
        serviceId?: string;
        aiProviderId?: string;
        qualityPreset?: StemSeparationQuality;
        mdxModelId?: BuiltInMdxModelId;
      }
    ): Promise<string> => {
      const effectiveMode = options?.engineMode || separationEngineMode;
      const preflight = await checkStemSeparationPreflight(track, {
        serviceIdOverride: options?.serviceId,
        aiProviderIdOverride: options?.aiProviderId,
      });
      if (!preflight.ok) {
        const msg = preflight.error || '音源分离前置检查未通过';
        showToast(msg);
        throw new Error(msg);
      }

      const resolvedBackend = await resolveEffectiveSeparationBackend(
        effectiveMode,
        preflight.serviceKind
      );
      const effectiveQuality: StemSeparationQuality =
        options?.qualityPreset ||
        preflight.qualityPreset ||
        (preflight.serviceKind === 'custom-ai-hybrid' ? 'ultra-clean' : 'balanced');
      const effectiveAiProviderId = options?.aiProviderId ?? preflight.aiProviderId;
      const effectiveMdxModelId = normalizeBuiltInMdxModelId(
        options?.mdxModelId || DEFAULT_MDX_MODEL_ID
      );
      const modelDescriptor = getMdxModelDescriptor(effectiveMdxModelId);

      const now = Date.now();
      const taskId = makeTaskId();
      const initialTask: AiTaskRecord = {
        id: taskId,
        taskName: `人声与伴奏分离 · ${track.title}`,
        category: 'stem_separation',
        providerName: preflight.serviceName,
        modelName:
          preflight.serviceKind === 'remote-demucs-http'
            ? preflight.serviceName
            : preflight.serviceKind === 'custom-ai-hybrid'
            ? `自定义 AI 协同 + ${modelDescriptor.name}`
            : modelDescriptor.name,
        sourceTrackId: track.id,
        sourceTrackTitle: track.title,
        sourceTrackArtist: track.artist,
        sourceTrackAlbum: track.album,
        sourceTrackCoverUrl: track.coverDataUrl,
        trackTitle: track.title,
        sourceFileInfo: {
          format: track.format,
          fileSizeBytes: track.fileSize,
          durationSec: track.duration,
          sampleRate: track.sampleRate,
          bitrate: track.bitrate,
          fileIdentifier: `${track.id}.${(track.format || 'audio').toLowerCase()}`,
        },
        engineMode:
          preflight.serviceKind === 'remote-demucs-http'
            ? 'remote-demucs-http'
            : preflight.serviceKind === 'custom-ai-hybrid'
            ? 'custom-ai-hybrid'
            : effectiveMode,
        engineLabel:
          resolvedBackend === 'remote-demucs-http'
            ? preflight.serviceName
            : preflight.serviceKind === 'custom-ai-hybrid'
            ? `自定义 AI 协同 · ${resolvedBackend === 'server' ? '服务端 ONNX' : '本地 Web Worker'}`
            : resolvedBackend === 'server'
            ? '服务端 ONNX Runtime'
            : '本地 Web Worker',
        createdAt: now,
        startedAt: now,
        status: 'queued',
        progress: 0,
        stageLabel: '已加入独立后台任务队列',
        estimatedRemainingSec: null,
        stageLogs: [
          {
            timestamp: now,
            stage: '创建独立音源分离任务',
            detail: `${track.title} — ${track.artist} (${preflight.format} · 模型 ${modelDescriptor.shortLabel} · 策略 ${effectiveQuality})`,
          },
        ],
        replayPayload: {
          category: 'stem_separation',
          targetTrackId: track.id,
          engineMode: effectiveMode,
          serviceId: preflight.serviceId,
          aiProviderId: effectiveAiProviderId,
          qualityPreset: effectiveQuality,
          mdxModelId: effectiveMdxModelId,
        },
      };

      setTasks((prev) => [initialTask, ...prev].slice(0, 200));
      await saveAiTask(initialTask);

      void executeStemPipeline({
        taskId,
        track,
        effectiveMode,
        resolvedBackend,
        serviceId: preflight.serviceId,
        serviceName: preflight.serviceName,
        serviceKind: preflight.serviceKind,
        aiProviderId: effectiveAiProviderId,
        qualityPreset: effectiveQuality,
        mdxModelId: effectiveMdxModelId,
      });

      showToast(`已为「${track.title}」创建独立分离任务`);
      return taskId;
    },
    [executeStemPipeline, separationEngineMode, showToast]
  );

  const beginAdHocTask = useCallback((params: BeginAdHocTaskParams) => {
    const ctrl = new AbortController();
    const now = Date.now();
    const taskId = makeTaskId();
    const snapTrack = params.track || null;
    const task: AiTaskRecord = {
      id: taskId,
      taskName: params.taskName,
      category: params.category,
      providerName: params.providerName,
      modelName: params.modelName,
      sourceTrackId: snapTrack?.id,
      sourceTrackTitle: snapTrack?.title || params.trackTitle,
      sourceTrackArtist: snapTrack?.artist,
      sourceTrackAlbum: snapTrack?.album,
      sourceTrackCoverUrl: snapTrack?.coverDataUrl,
      sourceFileInfo: snapTrack
        ? {
            format: snapTrack.format,
            fileSizeBytes: snapTrack.fileSize,
            durationSec: snapTrack.duration,
            sampleRate: snapTrack.sampleRate,
            bitrate: snapTrack.bitrate,
          }
        : undefined,
      trackTitle: snapTrack?.title || params.trackTitle,
      createdAt: now,
      startedAt: now,
      status: 'running',
      progress: 10,
      stageLabel: '正在向 AI 服务发起推理请求',
      estimatedRemainingSec: null,
      stageLogs: [
        {
          timestamp: now,
          stage: '创建 AI 任务',
          detail: `${params.providerName} · ${params.modelName}`,
        },
      ],
      replayPayload: params.replayPayload,
    };

    runnersRef.current.set(taskId, {
      kind: 'abort-controller',
      abortController: ctrl,
    });
    setTasks((prev) => [task, ...prev].slice(0, 200));
    void saveAiTask(task);
    return { task, signal: ctrl.signal };
  }, []);

  const pumpMvExportQueue = useCallback(() => {
    if (mvExportBusyRef.current) return;
    const nextJob = mvExportQueueRef.current.shift();
    if (!nextJob) return;
    mvExportBusyRef.current = true;
    void nextJob().finally(() => {
      mvExportBusyRef.current = false;
      pumpMvExportQueue();
    });
  }, []);

  const launchMvExportExecution = useCallback(
    (
      taskId: string,
      track: TrackMetadata,
      mvRecordInput: TrackMvRecord | null,
      config: MvExportTaskConfig,
      resumeFromCheckpoint: boolean
    ) => {
      const runnerHandle: TaskRunnerHandle = {
        kind: 'mv-export',
        paused: false,
        cancelled: false,
      };
      runnersRef.current.set(taskId, runnerHandle);

      const run = async () => {
        if (runnerHandle.cancelled || runnerHandle.paused) return;

        let latestPercent = 0;
        let hasCheckpointSaved = false;

        try {
          updateTask(
            taskId,
            {
              status: 'running',
              errorMessage: undefined,
              stageLabel: resumeFromCheckpoint
                ? '正在检测断点是否已载入 MV 及素材完整性…'
                : '正在加载原曲音频与 MV 素材…',
            },
            resumeFromCheckpoint ? '检测 MV 载入状态与断点缓存' : '开始后台 MV 导出任务'
          );

          const audioBlob = await getAudioBlob(track.id);
          if (!audioBlob) {
            throw new Error('本地曲库中未找到该曲目的音频数据，无法导出。');
          }

          const inspection = await inspectMvAndVerifyCheckpoint({
            taskId,
            trackId: track.id,
            rawConfig: config,
            mvCandidate: mvRecordInput,
            forceMvIfTrackHasOne: resumeFromCheckpoint,
          });
          const effectiveConfig = inspection.effectiveConfig;
          const mvRecord = inspection.hydratedMv;

          if (effectiveConfig.includeMvInVideo && (!mvRecord || (!mvRecord.videoBlob && !mvRecord.externalUrl))) {
            throw new Error(
              '未能装载该歌曲的 MV 视频资源，已中止后台导出以避免生成纯封面视频，请在曲库或 MV 页面重新关联后重试。'
            );
          }

          let loadedCp: Awaited<ReturnType<typeof loadMvExportCheckpoint>> = null;
          if (resumeFromCheckpoint) {
            if (inspection.checkpoint) {
              loadedCp = inspection.checkpoint;
              hasCheckpointSaved = true;
              latestPercent = Math.min(
                96,
                Math.round(
                  (loadedCp.meta.nextFrameIdx / Math.max(1, loadedCp.meta.totalFrames)) * 96
                )
              );
              updateTask(
                taskId,
                {
                  status: 'running',
                  progress: latestPercent,
                  mvExportConfig: effectiveConfig,
                  hasResumableCheckpoint: true,
                  stageLabel: effectiveConfig.includeMvInVideo
                    ? `已检测断点已载入 MV（${latestPercent}%），正在继续下载合成…`
                    : `已检测断点完整（${latestPercent}%），正在继续合成…`,
                },
                effectiveConfig.includeMvInVideo
                  ? '检测已载入 MV，继续断点导出'
                  : '检测断点有效，继续导出'
              );
            } else {
              loadedCp = null;
              hasCheckpointSaved = false;
              latestPercent = 0;
              updateTask(
                taskId,
                {
                  status: 'running',
                  progress: 0,
                  mvExportConfig: effectiveConfig,
                  hasResumableCheckpoint: false,
                  stageLabel: inspection.hadStaleCheckpoint
                    ? `检测到旧断点未载入完整 MV（${inspection.reason}），已自动清除并重新从头下载…`
                    : '未检测到含 MV 的有效断点，正在从头下载导出（强制载入 MV）…',
                },
                inspection.hadStaleCheckpoint
                  ? '检测未载入 MV，已清除旧断点并重新下载'
                  : '未找到断点，从头重新导出 MV'
              );
              if (inspection.hadStaleCheckpoint) {
                showToast(
                  `「${track.title}」检测到旧断点未载入 MV，已自动清除并重新从头下载`
                );
              }
            }
          }

          if (runnerHandle.cancelled) {
            await clearMvExportCheckpoint(taskId);
            finishTask(taskId, 'cancelled', {
              stageLabel: '已取消导出',
              errorMessage: '用户手动取消导出',
              hasResumableCheckpoint: false,
            });
            return;
          }

          if (runnerHandle.paused) {
            updateTask(taskId, {
              status: 'paused',
              hasResumableCheckpoint: hasCheckpointSaved,
              stageLabel: hasCheckpointSaved
                ? `已暂停导出 · 已保留 ${latestPercent}% 断点进度`
                : '已暂停导出',
              estimatedRemainingSec: null,
            });
            return;
          }

          let lastUiCommitPerf = -1000;
          let lastUiPct = -1;
          const renderWallStartPerf = performance.now();
          const startPct = loadedCp
            ? Math.min(96, Math.round((loadedCp.meta.nextFrameIdx / Math.max(1, loadedCp.meta.totalFrames)) * 96))
            : 0;

          const ctrl = startStageVideoRender({
            track,
            audioBlob,
            mvRecord: effectiveConfig.includeMvInVideo ? mvRecord : null,
            includeMvInVideo: Boolean(effectiveConfig.includeMvInVideo && mvRecord),
            includeMvIntro: effectiveConfig.includeMvIntro,
            includeMvMidBreaks: effectiveConfig.includeMvMidBreaks,
            includeMvOutro: effectiveConfig.includeMvOutro,
            showBilingual: effectiveConfig.showBilingual,
            showWordSync: effectiveConfig.showWordSync,
            fontPreset: (effectiveConfig.fontPreset as FontPresetId | undefined) || 'modern',
            animationIntensity: effectiveConfig.animationIntensity as AnimationIntensity,
            quality: effectiveConfig.quality as StageVideoQuality,
            fps: effectiveConfig.fps,
            startOffsetSec:
              effectiveConfig.durationMode === 'custom' ? effectiveConfig.startOffsetSec : 0,
            clipDurationSec:
              effectiveConfig.durationMode === 'custom' ? effectiveConfig.clipDurationSec : null,
            mvUiFadeInSec: effectiveConfig.mvUiFadeInSec,
            mvUiFadeOutSec: effectiveConfig.mvUiFadeOutSec,
            previewCanvas: null,
            monitorMuted: true,
            checkpointTaskId: taskId,
            resumeCheckpoint: loadedCp,
            onCheckpoint: async (meta, newBatch) => {
              await saveMvExportCheckpoint(meta, newBatch);
              hasCheckpointSaved = true;
            },
            onProgress: (info) => {
              const roundedPct = Math.max(0, Math.min(99, Math.round(info.percent)));
              latestPercent = roundedPct;
              const nowP = performance.now();
              if (roundedPct !== lastUiPct && (nowP - lastUiCommitPerf >= 320 || roundedPct >= 99)) {
                lastUiCommitPerf = nowP;
                lastUiPct = roundedPct;
                let etaSec: number | null = null;
                const elapsedWall = (nowP - renderWallStartPerf) / 1000;
                const deltaPct = roundedPct - startPct;
                if (elapsedWall > 2 && deltaPct >= 1 && roundedPct < 98) {
                  etaSec = Math.max(
                    1,
                    Math.round((elapsedWall * (98 - roundedPct)) / deltaPct)
                  );
                }
                updateTask(taskId, {
                  status: 'running',
                  progress: roundedPct,
                  stageLabel: info.phaseLabel,
                  engineLabel: info.engineLabel,
                  hasResumableCheckpoint: hasCheckpointSaved,
                  estimatedRemainingSec: etaSec,
                });
              }
            },
          });

          runnerHandle.mvController = ctrl;
          if (runnerHandle.cancelled) {
            ctrl.cancel();
          } else if (runnerHandle.paused) {
            ctrl.pause();
          }

          const result = await ctrl.promise;
          runnerHandle.mvController = undefined;

          if (runnerHandle.cancelled) {
            await clearMvExportCheckpoint(taskId);
            finishTask(taskId, 'cancelled', {
              stageLabel: '已取消导出',
              errorMessage: '用户手动取消导出',
              hasResumableCheckpoint: false,
            });
            return;
          }

          if (result.alignmentVerification) {
            updateTask(
              taskId,
              {
                status: 'running',
                progress: 99,
                stageLabel: result.alignmentVerification.summary,
              },
              `自动校验 MV 与音歌词对齐 · ${result.alignmentVerification.summary}`
            );
          }

          const folderName = sanitizeFileName(
            `${track.title} - ${track.artist}`,
            'LuminaTrack'
          );
          const audioExt =
            (track.format || 'mp3').toLowerCase().replace(/[^a-z0-9]/g, '') || 'mp3';
          const safeTitle = sanitizeFileName(track.title, 'track');
          const videoFileName = `${safeTitle} - 网页同款播放效果视频.${result.extension}`;

          let finalBlob = result.videoBlob;
          let finalFileName = videoFileName;
          let finalMimeType = result.mimeType;
          let savedFolderName: string | undefined;
          let manifestPaths: Array<{ path: string; sizeText: string }> = [
            { path: videoFileName, sizeText: formatFileSize(result.videoBlob.size) },
          ];

          if (config.deliveryMode !== 'video-only') {
            updateTask(
              taskId,
              {
                status: 'running',
                progress: 98,
                stageLabel: `正在后台打包「${folderName}/」歌曲文件夹…`,
              },
              '打包离线歌曲文件夹'
            );

            const audioRelPath = `音频/${folderName}.${audioExt}`;
            let coverRelPath = '';
            let coverBlobInfo: { blob: Blob; ext: string } | null = null;
            if (track.coverDataUrl) {
              coverBlobInfo = await dataUrlToBlobHelper(track.coverDataUrl);
              if (coverBlobInfo) {
                coverRelPath = `专辑封面/${safeTitle}.${coverBlobInfo.ext}`;
              }
            }

            const lyricsRelPath = track.lyricsRaw?.trim() ? `歌词/${safeTitle}.lrc` : '';
            let mvRelPath = '';
            if (mvRecord?.videoBlob) {
              const mvExt =
                mvRecord.fileName
                  .split('.')
                  .pop()
                  ?.toLowerCase()
                  .replace(/[^a-z0-9]/g, '') || 'mp4';
              mvRelPath = `MV/${safeTitle} - MV.${mvExt}`;
            }

            const htmlStr = buildStandalonePlayerHtml({
              track,
              audioRelPath: `./${audioRelPath}`,
              mvRelPath: mvRelPath ? `./${mvRelPath}` : undefined,
              mvMeta: mvRecord || null,
              coverRelPath: coverRelPath ? `./${coverRelPath}` : undefined,
              lyricsRelPath: lyricsRelPath ? `./${lyricsRelPath}` : undefined,
              videoRelPath: `./${videoFileName}`,
              fontPreset: (config.fontPreset as FontPresetId | undefined) || 'modern',
              showBilingual: config.showBilingual,
            });

            const entries: ZipPackageEntry[] = [
              { path: `${folderName}/${videoFileName}`, data: result.videoBlob },
              { path: `${folderName}/音乐播放器 - ${safeTitle}.html`, data: htmlStr },
              { path: `${folderName}/${audioRelPath}`, data: audioBlob },
            ];

            if (mvRecord?.videoBlob && mvRelPath) {
              entries.push({ path: `${folderName}/${mvRelPath}`, data: mvRecord.videoBlob });
              entries.push({
                path: `${folderName}/MV/mv-timeline.json`,
                data: JSON.stringify(mvRecord.timeline, null, 2),
              });
            }
            if (coverBlobInfo && coverRelPath) {
              entries.push({ path: `${folderName}/${coverRelPath}`, data: coverBlobInfo.blob });
            }
            if (lyricsRelPath && track.lyricsRaw) {
              entries.push({ path: `${folderName}/${lyricsRelPath}`, data: track.lyricsRaw });
            }

            manifestPaths = entries.map((e) => ({
              path: e.path,
              sizeText:
                typeof e.data === 'string'
                  ? formatFileSize(new Blob([e.data]).size)
                  : formatFileSize(
                      e.data instanceof Uint8Array ? e.data.byteLength : e.data.size
                    ),
            }));

            const pickedDir = mvExportDirHandlesRef.current.get(taskId);
            if (config.deliveryMode === 'local-dir' && pickedDir) {
              const saved = await saveEntriesToDirectoryHandle(
                pickedDir,
                folderName,
                entries
              );
              savedFolderName = saved.folderName;
              mvExportDirHandlesRef.current.delete(taskId);
            } else {
              let lastZipUiPct = -1;
              finalBlob = await buildZipBlob(entries, (p01) => {
                const pct = Math.round(p01 * 100);
                if (pct !== lastZipUiPct && pct % 10 === 0) {
                  lastZipUiPct = pct;
                  updateTask(taskId, {
                    status: 'running',
                    progress: 99,
                    stageLabel: `正在流式校验并打包「${folderName}.zip」(${pct}%)…`,
                  });
                }
              });
              finalFileName = `${folderName}.zip`;
              finalMimeType = 'application/zip';
            }
          }

          await saveMvExportResult({
            taskId,
            fileName: finalFileName,
            mimeType: finalMimeType,
            sizeBytes: finalBlob.size,
            blob: finalBlob,
            createdAt: Date.now(),
          });

          if (!savedFolderName) {
            triggerBlobDownload(finalBlob, finalFileName);
          }

          await clearMvExportCheckpoint(taskId);

          const resultMeta: MvExportResultMeta = {
            fileName: finalFileName,
            mimeType: finalMimeType,
            sizeBytes: finalBlob.size,
            durationSec: result.durationSec,
            width: result.width,
            height: result.height,
            fps: result.fps,
            deliveryMode: config.deliveryMode,
            manifestPaths,
            savedToLocalFolderName: savedFolderName,
            createdAt: Date.now(),
            alignmentVerification: result.alignmentVerification,
          };

          const alignTag = result.alignmentVerification
            ? ` · ${result.alignmentVerification.summary}`
            : '';

          finishTask(taskId, 'completed', {
            stageLabel: savedFolderName
              ? `后台导出完成并已写入「${savedFolderName}」${
                  result.alignmentVerification?.passed ? '（对齐校验通过）' : ''
                }`
              : `后台导出完成并已触发下载：${finalFileName}${
                  result.alignmentVerification?.passed ? '（对齐校验通过）' : ''
                }`,
            resultSummary: `${result.width}×${result.height} · ${result.fps} fps · ${formatTime(
              result.durationSec
            )} · ${formatFileSize(finalBlob.size)}${alignTag}`,
            mvExportResult: resultMeta,
            hasResumableCheckpoint: false,
          });
          showToast(
            savedFolderName
              ? `「${track.title}」导出完成并写入「${savedFolderName}」${
                  result.alignmentVerification?.passed ? '（MV 与音歌词对齐校验通过）' : ''
                }`
              : `「${track.title}」MV 导出完成，已自动开始下载${
                  result.alignmentVerification?.passed ? '（MV 与音歌词对齐校验通过）' : ''
                }`
          );
        } catch (err) {
          runnerHandle.mvController = undefined;
          mvExportDirHandlesRef.current.delete(taskId);
          if (err instanceof StageRenderPausedError || runnerHandle.paused) {
            runnersRef.current.delete(taskId);
            updateTask(
              taskId,
              {
                status: 'paused',
                hasResumableCheckpoint: hasCheckpointSaved,
                estimatedRemainingSec: null,
                stageLabel: hasCheckpointSaved
                  ? `已暂停导出 · 已保留 ${latestPercent}% 断点进度，点击「继续」可续传`
                  : '已暂停导出（可在任务中心继续）',
              },
              '暂停并保存导出断点'
            );
            return;
          }
          const msg = err instanceof Error ? err.message : '导出失败';
          if (runnerHandle.cancelled || msg.includes('已取消')) {
            await clearMvExportCheckpoint(taskId);
            finishTask(taskId, 'cancelled', {
              stageLabel: '已取消导出',
              errorMessage: '用户手动取消导出任务',
              hasResumableCheckpoint: false,
            });
          } else {
            finishTask(taskId, 'error', {
              stageLabel: 'MV 导出失败',
              errorMessage: msg,
              hasResumableCheckpoint: hasCheckpointSaved,
            });
            showToast(`「${track.title}」MV 导出失败：${msg}`);
          }
        }
      };

      mvExportQueueRef.current.push(run);
      pumpMvExportQueue();
    },
    [finishTask, pumpMvExportQueue, showToast, updateTask]
  );

  const enqueueMvExportTask = useCallback(
    async ({
      track,
      mvRecord,
      config,
      directoryHandle,
    }: EnqueueMvExportParams): Promise<string> => {
      const now = Date.now();
      const taskId = makeTaskId();
      if (directoryHandle) {
        mvExportDirHandlesRef.current.set(taskId, directoryHandle);
      }

      let hydratedMv: TrackMvRecord | null = null;
      if (config.includeMvInVideo) {
        hydratedMv = await resolveHydratedMvRecord(track.id, config.mvId, mvRecord || null);
        if (!hydratedMv || (!hydratedMv.videoBlob && !hydratedMv.externalUrl)) {
          throw new Error(
            '未能装载该曲目的完整 MV 视频资源，请重新关联 MV 文件后再导出。'
          );
        }
      }

      const effectiveConfig: MvExportTaskConfig = {
        ...config,
        mvId: hydratedMv ? hydratedMv.id : null,
      };

      const segmentTags: string[] = [];
      if (effectiveConfig.includeMvInVideo && hydratedMv) {
        if (effectiveConfig.includeMvIntro) segmentTags.push('前瞻');
        if (effectiveConfig.includeMvMidBreaks) segmentTags.push('中段剧情');
        if (effectiveConfig.includeMvOutro) segmentTags.push('尾声');
      }
      const segmentText =
        effectiveConfig.includeMvInVideo && hydratedMv
          ? segmentTags.length > 0
            ? `含 MV（${segmentTags.join(' + ')}）`
            : '含 MV（仅主歌同步画面）'
          : '纯网页舞台视觉';

      const task: AiTaskRecord = {
        id: taskId,
        taskName: `导出合成 · ${track.title}`,
        category: 'mv_export',
        providerName: 'WebCodecs 离线合成引擎',
        modelName: `${effectiveConfig.quality.toUpperCase()} · ${effectiveConfig.fps} fps`,
        sourceTrackId: track.id,
        sourceTrackTitle: track.title,
        sourceTrackArtist: track.artist,
        sourceTrackAlbum: track.album,
        sourceTrackCoverUrl: track.coverDataUrl,
        trackTitle: track.title,
        sourceFileInfo: {
          format: track.format,
          fileSizeBytes: track.fileSize,
          durationSec: track.duration,
          sampleRate: track.sampleRate,
          bitrate: track.bitrate,
          fileIdentifier: `${track.id}.${(track.format || 'audio').toLowerCase()}`,
        },
        engineMode: 'local',
        engineLabel: segmentText,
        createdAt: now,
        startedAt: now,
        status: 'queued',
        progress: 0,
        stageLabel: '已加入后台导出队列，切歌或切换页面均不会中断…',
        estimatedRemainingSec: null,
        mvExportConfig: effectiveConfig,
        hasResumableCheckpoint: false,
        stageLogs: [
          {
            timestamp: now,
            stage: '创建后台 MV 导出任务',
            detail: `${effectiveConfig.quality.toUpperCase()} · ${effectiveConfig.fps} fps · ${segmentText}`,
          },
        ],
        replayPayload: {
          category: 'mv_export',
          targetTrackId: track.id,
        },
      };

      setTasks((prev) => [task, ...prev].slice(0, 200));
      await saveAiTask(task);
      launchMvExportExecution(taskId, track, hydratedMv, effectiveConfig, false);
      return taskId;
    },
    [launchMvExportExecution]
  );

  const downloadMvExportResult = useCallback(
    async (taskId: string): Promise<boolean> => {
      const rec = await getMvExportResult(taskId);
      if (!rec) {
        showToast('本地暂存的导出文件已清理，可点击「重新导出」再次生成');
        return false;
      }
      triggerBlobDownload(rec.blob, rec.fileName);
      showToast(`已开始下载：${rec.fileName}`);
      return true;
    },
    [showToast]
  );

  const pauseTask = useCallback(
    async (taskId: string) => {
      const task = tasksRef.current.find((t) => t.id === taskId);
      if (!task) return;

      if (task.backendJobId) {
        try {
          const job = await pauseServerStemJobApi(task.backendJobId);
          // Stop active poll loop gently without cancelling on server
          const runner = runnersRef.current.get(taskId);
          if (runner?.abortController) {
            runner.abortController.abort();
            runnersRef.current.delete(taskId);
          }
          updateTask(
            taskId,
            {
              status: 'paused',
              stageLabel: job.stageLabel || '已暂停分离',
              estimatedRemainingSec: null,
            },
            '暂停服务端任务'
          );
          showToast(`已暂停「${task.sourceTrackTitle || task.taskName}」`);
        } catch (err) {
          showToast(err instanceof Error ? err.message : '暂停任务失败');
        }
        return;
      }

      const runner = runnersRef.current.get(taskId);
      if (runner?.kind === 'local-worker-stem' && runner.worker) {
        runner.paused = true;
        runner.worker.postMessage({ type: 'pause' } satisfies WorkerInMessage);
        updateTask(
          taskId,
          { status: 'paused', stageLabel: '正在当前分段结束后暂停…' },
          '请求暂停本地推理'
        );
        return;
      }

      if (runner?.kind === 'mv-export') {
        runner.paused = true;
        if (runner.mvController) {
          runner.mvController.pause();
          updateTask(
            taskId,
            {
              status: 'paused',
              stageLabel: '正在保存当前关键帧断点并暂停导出…',
              estimatedRemainingSec: null,
            },
            '请求暂停导出并保存断点'
          );
        } else {
          runnersRef.current.delete(taskId);
          updateTask(
            taskId,
            {
              status: 'paused',
              stageLabel: '已暂停排队导出',
              estimatedRemainingSec: null,
            },
            '暂停排队中的导出任务'
          );
        }
      }
    },
    [showToast, updateTask]
  );

  const resumeTask = useCallback(
    async (taskId: string) => {
      const task = tasksRef.current.find((t) => t.id === taskId);
      if (!task) return;

      if (task.backendJobId && task.sourceTrackId) {
        try {
          const job = await resumeServerStemJobApi(task.backendJobId);
          updateTask(
            taskId,
            {
              status: mapServerStatusToTaskStatus(job.status),
              stageLabel: job.stageLabel || '已恢复，等待继续执行',
              errorMessage: undefined,
            },
            '恢复服务端分离任务'
          );
          void pollServerJobUntilTerminal(
            taskId,
            task.backendJobId,
            task.sourceTrackId,
            task.sourceTrackTitle || task.taskName,
            task.sourceFileInfo?.durationSec || 0
          );
          showToast(`已恢复「${task.sourceTrackTitle || task.taskName}」`);
        } catch (err) {
          showToast(err instanceof Error ? err.message : '恢复任务失败');
        }
        return;
      }

      if (task.category === 'mv_export' && task.mvExportConfig) {
        const activeRunner = runnersRef.current.get(taskId);
        if (activeRunner && activeRunner.mvController && !activeRunner.paused) {
          return;
        }
        const targetTrackId = task.sourceTrackId || task.mvExportConfig.trackId;
        const targetTrack =
          tracksRef.current.find((t) => t.id === targetTrackId) ||
          (await getTrackById(targetTrackId));
        if (!targetTrack) {
          showToast('曲库中已找不到该任务对应的原始歌曲，无法继续导出');
          return;
        }

        const inspection = await inspectMvAndVerifyCheckpoint({
          taskId,
          trackId: targetTrack.id,
          rawConfig: task.mvExportConfig,
          forceMvIfTrackHasOne: true,
        });

        if (
          inspection.effectiveConfig.includeMvInVideo &&
          (!inspection.hydratedMv ||
            (!inspection.hydratedMv.videoBlob && !inspection.hydratedMv.externalUrl))
        ) {
          showToast('未能装载该曲目的 MV 视频文件，请先重新关联 MV 后再导出');
          return;
        }

        const canContinueFromCheckpoint = Boolean(inspection.checkpoint);
        if (canContinueFromCheckpoint) {
          const cpPct = Math.min(
            96,
            Math.round(
              (inspection.checkpoint!.meta.nextFrameIdx /
                Math.max(1, inspection.checkpoint!.meta.totalFrames)) *
                96
            )
          );
          updateTask(
            taskId,
            {
              status: 'queued',
              progress: cpPct,
              errorMessage: undefined,
              mvExportConfig: inspection.effectiveConfig,
              hasResumableCheckpoint: true,
              stageLabel: inspection.effectiveConfig.includeMvInVideo
                ? `已检测已载入 MV（${cpPct}%），正在加入队列继续下载…`
                : `已检测断点完整（${cpPct}%），正在加入队列继续导出…`,
            },
            '检测已载入 MV，从断点继续下载'
          );
          launchMvExportExecution(
            taskId,
            targetTrack,
            inspection.hydratedMv,
            inspection.effectiveConfig,
            true
          );
          showToast(`已确认 MV 断点完整，继续导出「${targetTrack.title}」`);
        } else {
          updateTask(
            taskId,
            {
              status: 'queued',
              progress: 0,
              errorMessage: undefined,
              mvExportConfig: inspection.effectiveConfig,
              hasResumableCheckpoint: false,
              estimatedRemainingSec: null,
              stageLabel: inspection.hadStaleCheckpoint
                ? `检测到旧断点未载入 MV（${inspection.reason}），已自动重置并重新从头下载…`
                : '未检测到有效 MV 断点，正在重新从头开始下载（含 MV）…',
            },
            '未检测到已载入 MV 的有效断点，重新从头下载'
          );
          launchMvExportExecution(
            taskId,
            targetTrack,
            inspection.hydratedMv,
            inspection.effectiveConfig,
            false
          );
          showToast(
            inspection.hadStaleCheckpoint
              ? `检测到「${targetTrack.title}」断点未载入 MV，已自动重新从头下载`
              : `正在重新从头下载「${targetTrack.title}」（含 MV）`
          );
        }
        return;
      }

      const runner = runnersRef.current.get(taskId);
      if (runner?.kind === 'local-worker-stem' && runner.worker) {
        runner.paused = false;
        runner.worker.postMessage({ type: 'resume' } satisfies WorkerInMessage);
        updateTask(taskId, { status: 'running', stageLabel: '继续本地分离…' }, '恢复本地推理');
      }
    },
    [launchMvExportExecution, pollServerJobUntilTerminal, showToast, updateTask]
  );

  const cancelTask = useCallback(
    async (taskId: string) => {
      const task = tasksRef.current.find((t) => t.id === taskId);
      if (!task) return;

      const runner = runnersRef.current.get(taskId);
      if (runner) {
        runner.cancelled = true;
        if (runner.worker) {
          runner.worker.postMessage({ type: 'cancel' } satisfies WorkerInMessage);
        }
        if (runner.mvController) {
          runner.mvController.cancel();
        }
        runner.abortController?.abort();
        runnersRef.current.delete(taskId);
      }

      if (task.category === 'mv_export') {
        mvExportDirHandlesRef.current.delete(taskId);
        await clearMvExportCheckpoint(taskId);
      }

      if (task.backendJobId) {
        await cancelServerStemJobApi(task.backendJobId);
      }

      finishTask(taskId, 'cancelled', {
        stageLabel: '已取消任务',
        errorMessage: '用户手动取消任务',
        hasResumableCheckpoint: false,
      });
      showToast(`已取消任务「${task.sourceTrackTitle || task.taskName}」`);
    },
    [finishTask, showToast]
  );

  const retryTask = useCallback(
    async (taskId: string) => {
      const task = tasksRef.current.find((t) => t.id === taskId);
      if (!task) return;

      if (task.category === 'mv_export' && task.mvExportConfig) {
        const targetTrackId = task.sourceTrackId || task.mvExportConfig.trackId;
        const targetTrack =
          tracksRef.current.find((t) => t.id === targetTrackId) ||
          (await getTrackById(targetTrackId));
        if (!targetTrack) {
          showToast('曲库中已找不到该任务对应的原始歌曲，无法重新导出');
          return;
        }
        await clearMvExportCheckpoint(taskId);
        const hydratedMv = await resolveHydratedMvRecord(
          targetTrack.id,
          task.mvExportConfig.mvId
        );
        const hasStoredMv = Boolean(
          hydratedMv && (hydratedMv.videoBlob || hydratedMv.externalUrl)
        );
        const effectiveConfig: MvExportTaskConfig = {
          ...task.mvExportConfig,
          includeMvInVideo: Boolean(task.mvExportConfig.includeMvInVideo || hasStoredMv),
          mvId:
            (task.mvExportConfig.includeMvInVideo || hasStoredMv) && hydratedMv
              ? hydratedMv.id
              : null,
        };
        updateTask(
          taskId,
          {
            status: 'queued',
            progress: 0,
            startedAt: Date.now(),
            finishedAt: undefined,
            errorMessage: undefined,
            mvExportResult: undefined,
            mvExportConfig: effectiveConfig,
            hasResumableCheckpoint: false,
            estimatedRemainingSec: null,
            stageLabel: effectiveConfig.includeMvInVideo
              ? '正在从头重新开始后台 MV 导出（强制装载 MV）…'
              : '正在从头重新开始后台导出…',
          },
          '用户发起重新导出'
        );
        launchMvExportExecution(taskId, targetTrack, hydratedMv, effectiveConfig, false);
        return;
      }

      if (task.category === 'stem_separation') {
        const targetTrackId = task.sourceTrackId || task.replayPayload?.targetTrackId;
        const targetTrack = tracksRef.current.find((t) => t.id === targetTrackId);
        if (!targetTrack) {
          showToast('曲库中已找不到该任务关联的原始歌曲，无法重新分离');
          return;
        }
        const replayServiceId = task.replayPayload?.serviceId;
        const replayAiProviderId = task.replayPayload?.aiProviderId;
        const preflight = await checkStemSeparationPreflight(targetTrack, {
          serviceIdOverride: replayServiceId,
          aiProviderIdOverride: replayAiProviderId,
        });
        if (!preflight.ok) {
          showToast(preflight.error || '音源分离前置检查未通过');
          return;
        }

        const effectiveMode =
          task.replayPayload?.engineMode ||
          (task.engineMode === 'local' || task.engineMode === 'server'
            ? task.engineMode
            : separationEngineMode);
        const resolvedBackend = await resolveEffectiveSeparationBackend(
          effectiveMode,
          preflight.serviceKind
        );
        const effectiveQuality: StemSeparationQuality =
          task.replayPayload?.qualityPreset ||
          preflight.qualityPreset ||
          (preflight.serviceKind === 'custom-ai-hybrid' ? 'ultra-clean' : 'balanced');

        updateTask(
          taskId,
          {
            status: 'queued',
            progress: 0,
            startedAt: Date.now(),
            finishedAt: undefined,
            backendJobId: undefined,
            errorMessage: undefined,
            stepLabel: undefined,
            currentChunk: undefined,
            totalChunks: undefined,
            estimatedRemainingSec: null,
            stageLabel: '正在重新提交独立分离任务',
          },
          '用户发起重试'
        );

        void executeStemPipeline({
          taskId,
          track: targetTrack,
          effectiveMode,
          resolvedBackend,
          serviceId: preflight.serviceId,
          serviceName: preflight.serviceName,
          serviceKind: preflight.serviceKind,
          aiProviderId: replayAiProviderId ?? preflight.aiProviderId,
          qualityPreset: effectiveQuality,
          mdxModelId: task.replayPayload?.mdxModelId,
        });
        return;
      }

      showToast('请在 AI 智能中心重新发起此指令');
    },
    [
      executeStemPipeline,
      launchMvExportExecution,
      separationEngineMode,
      showToast,
      updateTask,
    ]
  );

  const deleteTaskRecord = useCallback(
    async (taskId: string) => {
      const task = tasksRef.current.find((t) => t.id === taskId);
      if (task && isRunningOrQueuedStatus(task.status)) {
        await cancelTask(taskId);
      }
      if (task?.backendJobId) {
        void deleteServerStemJobApi(task.backendJobId);
      }
      mvExportDirHandlesRef.current.delete(taskId);
      await deleteAiTaskById(taskId);
      setTasks((prev) => prev.filter((t) => t.id !== taskId));
      setSelectedTaskId((prev) => (prev === taskId ? null : prev));
      showToast('已删除任务记录（曲库中的原始歌曲已保留）');
    },
    [cancelTask, showToast]
  );

  const deleteTaskStemResult = useCallback(
    async (taskId: string) => {
      const task = tasksRef.current.find((t) => t.id === taskId);
      if (!task?.sourceTrackId) return;
      if (task.stemMeta?.versionId) {
        await removeTrackStems(task.sourceTrackId, task.stemMeta.versionId);
      } else {
        await removeTrackStems(task.sourceTrackId);
      }
      if (task.backendJobId) {
        void deleteServerStemJobApi(task.backendJobId);
      }
      updateTask(
        taskId,
        {
          stemMeta: undefined,
          resultSummary: '该条分离音轨缓存已被用户清理（原始歌曲及其他分离版本保留）',
        },
        '清理分离结果音轨'
      );
    },
    [removeTrackStems, updateTask]
  );

  const deleteTaskMvExportResult = useCallback(
    async (taskId: string): Promise<number> => {
      const task = tasksRef.current.find((t) => t.id === taskId);
      const prevSize = task?.mvExportResult?.sizeBytes || 0;
      const freedFromStorage = await deleteMvExportResultAndCheckpoints(taskId);
      const freedBytes = Math.max(freedFromStorage, prevSize);
      const freedLabel = freedBytes > 0 ? formatFileSize(freedBytes) : '本地缓存';

      if (task) {
        updateTask(
          taskId,
          {
            hasResumableCheckpoint: false,
            mvExportResult: task.mvExportResult
              ? {
                  ...task.mvExportResult,
                  sizeBytes: 0,
                  cacheDeletedAt: Date.now(),
                }
              : undefined,
            resultSummary: `已删除已下载的 MV 成品，释放了 ${freedLabel} 本地存储与内存占用（曲库原曲保留）`,
          },
          '删除已下载 MV 成品并释放本地内存'
        );
      }
      showToast(`已删除已下载的 MV，释放 ${freedLabel} 本地内存与存储`);
      return freedBytes;
    },
    [showToast, updateTask]
  );

  const clearCompletedOrAllTasks = useCallback(async () => {
    const keepActive = tasksRef.current.filter(
      (t) =>
        isRunningOrQueuedStatus(t.status) ||
        (t.category === 'mv_export' && t.status === 'interrupted')
    );
    if (keepActive.length === 0) {
      await clearAiTasks();
      setTasks([]);
      setSelectedTaskId(null);
      showToast('已清空任务记录');
      return;
    }
    const keepIds = new Set(keepActive.map((t) => t.id));
    const removeIds = tasksRef.current.filter((t) => !keepIds.has(t.id)).map((t) => t.id);
    for (const id of removeIds) {
      await deleteAiTaskById(id);
    }
    setTasks(keepActive);
    showToast('已清空已结束的任务记录，进行中及可续传任务继续保留');
  }, [showToast]);

  const reconcileAndHydrateTasks = useCallback(async () => {
    try {
      const stored = await getAllAiTasks();
      setTasks(stored);

      for (const task of stored) {
        if (task.category === 'mv_export') {
          if (
            task.status === 'running' ||
            task.status === 'queued' ||
            task.status === 'paused' ||
            task.status === 'interrupted'
          ) {
            const targetTrackId = task.sourceTrackId || task.mvExportConfig?.trackId || '';
            const rawCfg = task.mvExportConfig;
            let hasValidCp = false;
            let preservedPct = task.progress;
            let invalidReason: string | null = null;
            let nextCfg = rawCfg;

            if (targetTrackId && rawCfg) {
              const inspection = await inspectMvAndVerifyCheckpoint({
                taskId: task.id,
                trackId: targetTrackId,
                rawConfig: rawCfg,
                forceMvIfTrackHasOne: true,
              });
              nextCfg = inspection.effectiveConfig;
              if (inspection.checkpoint) {
                hasValidCp = true;
                preservedPct = Math.max(
                  task.progress,
                  Math.min(
                    96,
                    Math.round(
                      (inspection.checkpoint.meta.nextFrameIdx /
                        Math.max(1, inspection.checkpoint.meta.totalFrames)) *
                        96
                    )
                  )
                );
              } else {
                hasValidCp = false;
                preservedPct = 0;
                if (inspection.hadStaleCheckpoint) {
                  invalidReason = inspection.reason;
                }
              }
            } else {
              await clearMvExportCheckpoint(task.id);
              preservedPct = 0;
            }

            if (task.status === 'running' || task.status === 'queued') {
              finishTask(task.id, 'interrupted', {
                progress: hasValidCp ? preservedPct : 0,
                mvExportConfig: nextCfg,
                hasResumableCheckpoint: hasValidCp,
                stageLabel: hasValidCp
                  ? `页面中断 · 已检测已载入 MV（${preservedPct}%），点击「继续导出」即可接着下载`
                  : invalidReason
                  ? '页面中断 · 旧断点未载入完整 MV（已清理），点击「继续导出」将重新从头下载含 MV'
                  : '页面刷新或关闭导致导出中断（点击「继续导出」将从头下载含 MV）',
                errorMessage: hasValidCp
                  ? '页面意外刷新或关闭，系统已校验本地断点确已载入 MV 视频流与编码头；点击「继续导出」即可无缝续传。'
                  : invalidReason
                  ? `检测到崩溃前保存的断点未完整载入 MV（${invalidReason}），系统已自动清除旧断点；点击「继续导出」将重新从头合成并保证包含 MV。`
                  : '页面中断前尚未生成已校验含 MV 的断点，点击「继续导出」将立即从头重新合成（含 MV）。',
              });
            } else if (
              Boolean(task.hasResumableCheckpoint) !== hasValidCp ||
              (!hasValidCp && task.progress > 0 && invalidReason)
            ) {
              updateTask(task.id, {
                progress: hasValidCp ? preservedPct : 0,
                mvExportConfig: nextCfg,
                hasResumableCheckpoint: hasValidCp,
                ...(invalidReason
                  ? {
                      stageLabel:
                        '检测到旧断点未载入完整 MV（已清理），点击「继续导出」将重新从头下载',
                      errorMessage: `检测到保存的断点未完整载入 MV（${invalidReason}），已自动清理旧断点，点击「继续导出」将重新从头下载含 MV 视频。`,
                    }
                  : {}),
              });
            }
          }
          continue;
        }

        if (!isRunningOrQueuedStatus(task.status)) continue;

        if (task.backendJobId && task.sourceTrackId) {
          const res = await fetchServerStemJobStatus(task.backendJobId).catch(() => ({
            statusCode: 0,
            job: null,
            error: '无法连接服务端',
          }));

          if (!res.job) {
            if (res.statusCode === 404) {
              finishTask(task.id, 'interrupted', {
                stageLabel: '服务端任务已中断或过期',
                errorMessage:
                  '页面恢复时未能找到对应的服务端分离任务（可能服务已重启或已过期），可点击重试重新执行。',
              });
            } else {
              void pollServerJobUntilTerminal(
                task.id,
                task.backendJobId,
                task.sourceTrackId,
                task.sourceTrackTitle || task.taskName,
                task.sourceFileInfo?.durationSec || 0
              );
            }
            continue;
          }

          const job = res.job;
          if (job.status === 'completed') {
            if (!runnersRef.current.has(task.id)) {
              const ctrl = new AbortController();
              runnersRef.current.set(task.id, {
                kind: 'server-stem',
                abortController: ctrl,
              });
              const backendJobId = task.backendJobId;
              const sourceTrackId = task.sourceTrackId;
              void syncCompletedServerJobToLocal({
                taskId: task.id,
                jobId: backendJobId,
                job,
                sourceTrackId,
                sourceTrackTitle: task.sourceTrackTitle || task.taskName,
                durationSec: task.sourceFileInfo?.durationSec || 0,
                signal: ctrl.signal,
                fromReconcile: true,
              }).catch((err) => {
                if (err instanceof DOMException && err.name === 'AbortError') {
                  return;
                }
                finishTask(task.id, 'error', {
                  stageLabel: '恢复下载分离结果失败',
                  errorMessage: err instanceof Error ? err.message : '下载音轨失败',
                });
              });
            }
            continue;
          }

          if (job.status === 'paused') {
            updateTask(task.id, {
              status: 'paused',
              progress: job.progress,
              stageLabel: job.stageLabel,
              stepLabel: job.stepLabel,
              currentChunk: job.currentChunk,
              totalChunks: job.totalChunks,
              estimatedRemainingSec: null,
            });
            continue;
          }

          if (
            job.status === 'cancelled' ||
            job.status === 'error' ||
            job.status === 'interrupted'
          ) {
            finishTask(task.id, mapServerStatusToTaskStatus(job.status), {
              stageLabel: job.stageLabel,
              errorMessage: job.error,
            });
            continue;
          }

          // Still actively queued or running on server -> resume live polling cleanly
          updateTask(task.id, {
            status: mapServerStatusToTaskStatus(job.status),
            progress: job.progress,
            stageLabel: job.stageLabel,
            stepLabel: job.stepLabel,
            currentChunk: job.currentChunk,
            totalChunks: job.totalChunks,
            estimatedRemainingSec: job.estimatedRemainingSec,
          });

          void pollServerJobUntilTerminal(
            task.id,
            task.backendJobId,
            task.sourceTrackId,
            task.sourceTrackTitle || task.taskName,
            task.sourceFileInfo?.durationSec || 0,
            job.refineOptions
          );
        } else {
          // Browser-local worker or non-persisted fetch was interrupted by page reload
          finishTask(task.id, 'interrupted', {
            stageLabel: '页面刷新或关闭导致本地任务中断',
            errorMessage:
              '浏览器本地执行任务无法跨越页面刷新继续运行；如需后台持久化处理，推荐使用服务端引擎或点击重试。',
          });
        }
      }
    } catch (err) {
      console.warn('Task center hydration warning:', err);
    }
  }, [finishTask, pollServerJobUntilTerminal, refreshStemMetas, updateTask]);

  useEffect(() => {
    if (hydratedRef.current) return;
    hydratedRef.current = true;
    void reconcileAndHydrateTasks();
  }, [reconcileAndHydrateTasks]);

  const reloadTasksFromStorage = useCallback(async () => {
    const stored = await getAllAiTasks();
    setTasks(stored);
  }, []);

  // Warn before unloading tab when a browser-local Web Worker or MV export is actively running
  const hasLocalBackgroundTask = useMemo(
    () =>
      tasks.some(
        (t) =>
          (t.status === 'running' || t.status === 'queued') &&
          !t.backendJobId &&
          (t.category === 'stem_separation' || t.category === 'mv_export')
      ),
    [tasks]
  );

  useEffect(() => {
    if (!hasLocalBackgroundTask) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasLocalBackgroundTask]);

  const getActiveStemTaskForTrack = useCallback(
    (trackId: string) =>
      tasks.find(
        (t) =>
          t.category === 'stem_separation' &&
          t.sourceTrackId === trackId &&
          isRunningOrQueuedStatus(t.status)
      ),
    [tasks]
  );

  const getLatestStemTaskForTrack = useCallback(
    (trackId: string) =>
      tasks.find(
        (t) => t.category === 'stem_separation' && t.sourceTrackId === trackId
      ),
    [tasks]
  );

  const getLatestMvExportTaskForTrack = useCallback(
    (trackId: string) =>
      tasks.find((t) => t.category === 'mv_export' && t.sourceTrackId === trackId),
    [tasks]
  );

  const runningCount = useMemo(
    () => tasks.filter((t) => t.status === 'running').length,
    [tasks]
  );
  const queuedCount = useMemo(
    () => tasks.filter((t) => t.status === 'queued' || t.status === 'paused').length,
    [tasks]
  );
  const completedCount = useMemo(
    () => tasks.filter((t) => t.status === 'completed').length,
    [tasks]
  );
  const failedCount = useMemo(
    () =>
      tasks.filter(
        (t) =>
          t.status === 'error' ||
          t.status === 'interrupted' ||
          t.status === 'needs_resubmit'
      ).length,
    [tasks]
  );

  const value = useMemo<TaskCenterContextValue>(
    () => ({
      tasks,
      selectedTaskId,
      setSelectedTaskId,
      hasLocalBackgroundTask,
      runningCount,
      queuedCount,
      completedCount,
      failedCount,
      enqueueStemSeparationTask,
      enqueueMvExportTask,
      getActiveStemTaskForTrack,
      getLatestStemTaskForTrack,
      getLatestMvExportTaskForTrack,
      downloadMvExportResult,
      beginAdHocTask,
      updateTask,
      finishTask,
      pauseTask,
      resumeTask,
      cancelTask,
      retryTask,
      deleteTaskRecord,
      deleteTaskStemResult,
      deleteTaskMvExportResult,
      clearCompletedOrAllTasks,
      reloadTasksFromStorage,
    }),
    [
      tasks,
      selectedTaskId,
      hasLocalBackgroundTask,
      runningCount,
      queuedCount,
      completedCount,
      failedCount,
      enqueueStemSeparationTask,
      enqueueMvExportTask,
      getActiveStemTaskForTrack,
      getLatestStemTaskForTrack,
      getLatestMvExportTaskForTrack,
      downloadMvExportResult,
      beginAdHocTask,
      updateTask,
      finishTask,
      pauseTask,
      resumeTask,
      cancelTask,
      retryTask,
      deleteTaskRecord,
      deleteTaskStemResult,
      deleteTaskMvExportResult,
      clearCompletedOrAllTasks,
      reloadTasksFromStorage,
    ]
  );

  return (
    <TaskCenterContext.Provider value={value}>
      {children}
    </TaskCenterContext.Provider>
  );
};

export function useTaskCenter(): TaskCenterContextValue {
  const ctx = useContext(TaskCenterContext);
  if (!ctx) throw new Error('useTaskCenter must be used within TaskCenterProvider');
  return ctx;
}
