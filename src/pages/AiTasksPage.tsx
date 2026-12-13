import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Disc3,
  Download,
  ExternalLink,
  Info,
  ListChecks,
  Loader2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Square,
  Trash2,
  XCircle,
} from 'lucide-react';
import { TaskDetailView } from '../components/tasks/TaskDetailView';
import { useConfirmDialog } from '../context/ConfirmDialogContext';
import { useMusic } from '../context/MusicContext';
import { isRunningOrQueuedStatus, useTaskCenter } from '../context/TaskCenterContext';
import { AiTaskCategory, AiTaskRecord, AiTaskStatus } from '../types/ai';
import { formatFileSize, formatTime } from '../utils/constants';

type TaskFilterTab = 'all' | 'active' | 'completed' | 'failed';

const CATEGORY_LABELS: Record<AiTaskCategory, string> = {
  stem_separation: '人声与伴奏分离',
  mv_export: 'MV 与舞台视频导出',
  audio_analysis: 'AI 歌曲分析',
  lyrics_assistant: 'AI 歌词处理',
  dsp_tuning: 'AI 智能调音',
  audio_processing: 'AI 音频处理',
  intent_routing: 'AI 智能调度',
  custom: '自定义 AI 任务',
};

const STATUS_DISPLAY: Record<
  AiTaskStatus,
  { label: string; colorClass: string }
> = {
  queued: { label: '等待队列', colorClass: 'text-amber-300' },
  running: { label: '正在执行', colorClass: 'text-sky-300' },
  paused: { label: '已暂停', colorClass: 'text-violet-300' },
  awaiting_confirmation: { label: '待确认', colorClass: 'text-amber-200' },
  completed: { label: '已完成', colorClass: 'text-emerald-300' },
  cancelled: { label: '已取消', colorClass: 'text-white/55' },
  interrupted: { label: '已中断', colorClass: 'text-amber-300' },
  needs_resubmit: { label: '等待重新提交', colorClass: 'text-amber-300' },
  error: { label: '执行失败', colorClass: 'text-rose-300' },
};

function renderStatusIcon(status: AiTaskStatus) {
  switch (status) {
    case 'running':
      return <Loader2 className="w-4 h-4 text-sky-300 animate-spin shrink-0" />;
    case 'queued':
      return <Clock className="w-4 h-4 text-amber-300 shrink-0" />;
    case 'paused':
      return <Pause className="w-4 h-4 text-violet-300 shrink-0" />;
    case 'completed':
      return <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0" />;
    case 'cancelled':
      return <XCircle className="w-4 h-4 text-white/50 shrink-0" />;
    default:
      return <AlertCircle className="w-4 h-4 text-rose-300 shrink-0" />;
  }
}

export const AiTasksPage: React.FC = () => {
  const { tracks, currentTrack, activePalette, showToast } = useMusic();
  const { confirmDanger } = useConfirmDialog();
  const {
    tasks,
    selectedTaskId,
    setSelectedTaskId,
    hasLocalBackgroundTask,
    runningCount,
    queuedCount,
    completedCount,
    failedCount,
    enqueueStemSeparationTask,
    downloadMvExportResult,
    pauseTask,
    resumeTask,
    cancelTask,
    retryTask,
    deleteTaskRecord,
    deleteTaskMvExportResult,
    clearCompletedOrAllTasks,
  } = useTaskCenter();

  const [filterTab, setFilterTab] = useState<TaskFilterTab>('all');
  const [launcherTrackId, setLauncherTrackId] = useState<string>('');
  const [launching, setLaunching] = useState(false);

  useEffect(() => {
    if (!launcherTrackId && tracks.length > 0) {
      setLauncherTrackId(currentTrack?.id || tracks[0].id);
    } else if (launcherTrackId && !tracks.some((t) => t.id === launcherTrackId)) {
      setLauncherTrackId(tracks[0]?.id || '');
    }
  }, [tracks, currentTrack, launcherTrackId]);

  const selectedTask = useMemo(
    () => tasks.find((t) => t.id === selectedTaskId) || null,
    [tasks, selectedTaskId]
  );

  const filteredTasks = useMemo(() => {
    switch (filterTab) {
      case 'active':
        return tasks.filter(
          (t) =>
            isRunningOrQueuedStatus(t.status) ||
            t.status === 'awaiting_confirmation'
        );
      case 'completed':
        return tasks.filter((t) => t.status === 'completed');
      case 'failed':
        return tasks.filter(
          (t) =>
            t.status === 'error' ||
            t.status === 'interrupted' ||
            t.status === 'needs_resubmit' ||
            t.status === 'cancelled'
        );
      default:
        return tasks;
    }
  }, [tasks, filterTab]);

  const handleQuickCreateStemTask = async () => {
    const track = tracks.find((t) => t.id === launcherTrackId);
    if (!track) {
      showToast('请先在「我的音乐」导入歌曲后再创建分离任务');
      return;
    }
    setLaunching(true);
    try {
      await enqueueStemSeparationTask(track);
    } catch {
      // Toast already shown in enqueueStemSeparationTask
    } finally {
      setLaunching(false);
    }
  };

  if (selectedTask) {
    return (
      <div className="min-h-full px-4 sm:px-6 lg:px-10 py-6 pb-24 md:pb-12">
        <TaskDetailView
          task={selectedTask}
          onBack={() => setSelectedTaskId(null)}
        />
      </div>
    );
  }

  return (
    <div className="min-h-full px-4 sm:px-6 lg:px-10 py-6 pb-24 md:pb-12 space-y-6">
      {/* Header + Quick Independent Task Launcher */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div
            className="w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 border border-white/15"
            style={{
              background: `linear-gradient(135deg, ${activePalette.primary}45, ${activePalette.secondary}45)`,
            }}
          >
            <ListChecks className="w-5 h-5 text-white" />
          </div>
          <div>
            <h1 className="font-display text-2xl sm:text-3xl font-semibold text-white">
              AI 任务中心
            </h1>
            <p className="text-xs sm:text-sm text-white/60 mt-1">
              所有音源分离、MV 舞台视频合成导出与 AI 处理任务均以独立 Task ID 后台队列执行；切歌、切页不会打断，MV 导出定时保存编码断点，页面意外中断后也可继续
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {tracks.length > 0 && (
            <div className="flex items-center gap-2 bg-black/30 border border-white/12 rounded-2xl p-1.5">
              <select
                value={launcherTrackId}
                onChange={(e) => setLauncherTrackId(e.target.value)}
                aria-label="选择要创建分离任务的歌曲"
                className="bg-transparent text-xs text-white px-2.5 py-1.5 outline-none max-w-[200px] sm:max-w-[260px] truncate cursor-pointer"
              >
                {tracks.map((t) => (
                  <option key={t.id} value={t.id} className="bg-[#180713] text-white">
                    {t.title} — {t.artist}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={launching || !launcherTrackId}
                onClick={() => void handleQuickCreateStemTask()}
                className="min-h-[36px] px-3.5 py-1.5 rounded-xl text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-45 whitespace-nowrap shrink-0"
                style={{
                  background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
                }}
              >
                <Plus className="w-3.5 h-3.5" />
                <span>创建分离任务</span>
              </button>
            </div>
          )}

          {tasks.length > 0 && (
            <button
              type="button"
              onClick={async () => {
                const ok = await confirmDanger({
                  title: '清空已结束的任务记录',
                  message: '确定要删除所有已完成、已取消或失败的任务记录及其中缓存的导出文件吗？',
                  detail: '进行中或可断点续传的 MV 任务将被保留；曲库中的原始歌曲与 MV 源文件不受影响。',
                  confirmLabel: '确认清空',
                });
                if (ok) await clearCompletedOrAllTasks();
              }}
              className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white/[0.06] hover:bg-rose-500/20 border border-white/12 text-xs text-white/75 hover:text-rose-200 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>清空已结束</span>
            </button>
          )}
        </div>
      </div>

      {/* Explicit Browser Local Worker / MV Export Limitation Banner */}
      {hasLocalBackgroundTask && (
        <div className="rounded-2xl bg-amber-500/12 border border-amber-400/25 px-4 py-3 flex items-start gap-2.5 text-xs text-amber-100">
          <Info className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
          <p className="leading-relaxed">
            检测到本地后台任务（音源分离或 MV 导出）正在运行：请尽量保持当前标签页开启，切歌或切换其他应用页面不会中断任务。MV 导出任务每隔数秒会自动保存编码断点，即使页面意外刷新或关闭，重新打开页面后仍可在任务中心点击「继续导出」恢复进度。
          </p>
        </div>
      )}

      {/* Top 4 Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="rounded-2xl bg-white/[0.045] backdrop-blur-xl border border-white/10 p-4">
          <span className="text-xs text-white/55 block">正在运行</span>
          <span className="font-mono-tabular text-2xl font-bold text-sky-300 mt-1.5 block">
            {runningCount}
          </span>
        </div>
        <div className="rounded-2xl bg-white/[0.045] backdrop-blur-xl border border-white/10 p-4">
          <span className="text-xs text-white/55 block">等待中 / 已暂停</span>
          <span className="font-mono-tabular text-2xl font-bold text-amber-300 mt-1.5 block">
            {queuedCount}
          </span>
        </div>
        <div className="rounded-2xl bg-white/[0.045] backdrop-blur-xl border border-white/10 p-4">
          <span className="text-xs text-white/55 block">已完成</span>
          <span className="font-mono-tabular text-2xl font-bold text-emerald-300 mt-1.5 block">
            {completedCount}
          </span>
        </div>
        <div className="rounded-2xl bg-white/[0.045] backdrop-blur-xl border border-white/10 p-4">
          <span className="text-xs text-white/55 block">失败 / 中断</span>
          <span className="font-mono-tabular text-2xl font-bold text-rose-300 mt-1.5 block">
            {failedCount}
          </span>
        </div>
      </div>

      {/* Filter Tabs */}
      <div className="flex flex-wrap items-center gap-1.5 p-1 rounded-2xl bg-black/30 border border-white/10 w-fit">
        {(
          [
            { id: 'all', label: `全部任务 (${tasks.length})` },
            { id: 'active', label: `进行中 (${runningCount + queuedCount})` },
            { id: 'completed', label: `已完成 (${completedCount})` },
            { id: 'failed', label: '失败 / 中断' },
          ] as { id: TaskFilterTab; label: string }[]
        ).map((tab) => {
          const active = filterTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilterTab(tab.id)}
              className={`min-h-[38px] px-4 py-1.5 rounded-xl text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                active
                  ? 'bg-white/16 text-white shadow-sm'
                  : 'text-white/60 hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* Task Cards */}
      {filteredTasks.length === 0 ? (
        <section className="rounded-3xl bg-white/[0.04] border border-white/10 p-10 text-center space-y-2.5">
          <p className="text-sm font-medium text-white/80">
            {filterTab === 'all' ? '暂无 AI 后台任务记录' : '当前筛选分类下暂无任务'}
          </p>
          <p className="text-xs text-white/50 max-w-lg mx-auto leading-relaxed">
            您可以在上方选择任意曲库歌曲点击「创建分离任务」，或在播放页 / MV 剧场点击下载效果视频，也可在「音质与音效」及「AI 智能中心」发起音乐分析与歌词翻译。
          </p>
        </section>
      ) : (
        <div className="space-y-3.5">
          {filteredTasks.map((task: AiTaskRecord) => {
            const st = STATUS_DISPLAY[task.status];
            const displayTitle =
              task.sourceTrackTitle || task.trackTitle || task.taskName;
            const createdStr = new Date(
              task.createdAt || task.startedAt
            ).toLocaleString('zh-CN', { hour12: false });
            const canResumeMvInterrupted =
              task.category === 'mv_export' && task.status === 'interrupted';

            return (
              <article
                key={task.id}
                className="rounded-3xl bg-white/[0.045] backdrop-blur-xl border border-white/10 hover:border-white/20 transition-colors p-4 sm:p-5 space-y-3.5"
              >
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  {/* Immutable Source Snapshot */}
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="w-14 h-14 rounded-2xl overflow-hidden shrink-0 bg-gradient-to-br from-rose-900/50 via-purple-900/50 to-black/70 border border-white/12 flex items-center justify-center">
                      {task.sourceTrackCoverUrl ? (
                        <img
                          src={task.sourceTrackCoverUrl}
                          alt={displayTitle}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Disc3 className="w-6 h-6 text-white/45" />
                      )}
                    </div>

                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        {renderStatusIcon(task.status)}
                        <span className={`font-semibold ${st.colorClass}`}>
                          {st.label}
                        </span>
                        <span className="text-white/35" aria-hidden="true">
                          ·
                        </span>
                        <span className="text-white/75">
                          {CATEGORY_LABELS[task.category]}
                        </span>
                        <span className="text-white/35" aria-hidden="true">
                          ·
                        </span>
                        <span className="font-mono-tabular text-white/50">
                          {createdStr}
                        </span>
                      </div>

                      <h3 className="text-sm sm:text-base font-semibold text-white truncate">
                        {displayTitle}
                      </h3>

                      <p className="text-xs text-white/55 truncate">
                        {task.sourceTrackArtist
                          ? `${task.sourceTrackArtist} · `
                          : ''}
                        {task.engineLabel || task.providerName} · {task.modelName}
                        {task.sourceFileInfo
                          ? ` · ${task.sourceFileInfo.format} ${formatFileSize(
                              task.sourceFileInfo.fileSizeBytes
                            )} (${formatTime(task.sourceFileInfo.durationSec)})`
                          : ''}
                      </p>
                    </div>
                  </div>

                  {/* Card Actions */}
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {(task.category === 'stem_separation' ||
                      task.category === 'mv_export') &&
                      (task.status === 'running' || task.status === 'queued') && (
                        <button
                          type="button"
                          onClick={() => void pauseTask(task.id)}
                          className="min-h-[38px] px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/16 border border-white/12 text-xs font-medium text-white flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                        >
                          <Pause className="w-3.5 h-3.5" />
                          <span>暂停</span>
                        </button>
                      )}

                    {(task.status === 'paused' || canResumeMvInterrupted) && (
                      <button
                        type="button"
                        onClick={() => void resumeTask(task.id)}
                        className="min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                        style={{
                          background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
                        }}
                      >
                        <Play className="w-3.5 h-3.5" fill="currentColor" />
                        <span>
                          {task.category === 'mv_export' ? '继续导出' : '继续'}
                        </span>
                      </button>
                    )}

                    {(task.status === 'running' ||
                      task.status === 'queued' ||
                      task.status === 'paused') && (
                      <button
                        type="button"
                        onClick={async () => {
                          const ok = await confirmDanger({
                            title: '取消当前任务',
                            message: `确定要取消任务「${displayTitle}」吗？`,
                            detail:
                              task.category === 'mv_export'
                                ? '取消后将终止合成并丢弃临时断点进度，后续需重新导出。'
                                : '取消后任务将立即停止，当前进度不会保留。',
                            confirmLabel: '确认取消任务',
                            tone: 'warning',
                          });
                          if (ok) await cancelTask(task.id);
                        }}
                        className="min-h-[38px] px-3 py-1.5 rounded-xl bg-rose-600/80 hover:bg-rose-500 text-xs font-medium text-white flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                      >
                        <Square className="w-3 h-3" fill="currentColor" />
                        <span>取消</span>
                      </button>
                    )}

                    {(task.status === 'error' ||
                      task.status === 'interrupted' ||
                      task.status === 'needs_resubmit' ||
                      task.status === 'cancelled') && (
                      <button
                        type="button"
                        onClick={async () => {
                          if (canResumeMvInterrupted && task.hasResumableCheckpoint) {
                            const ok = await confirmDanger({
                              title: '放弃旧断点并重新导出',
                              message: `任务「${displayTitle}」已有 ${task.progress}% 的可续传断点，确定要放弃断点从头重新导出吗？`,
                              detail: '如需接着下载，请点击「继续导出」按钮。',
                              confirmLabel: '确认从头导出',
                              tone: 'warning',
                            });
                            if (!ok) return;
                          }
                          await retryTask(task.id);
                        }}
                        className={
                          canResumeMvInterrupted
                            ? 'min-h-[38px] px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/16 border border-white/12 text-xs font-medium text-white flex items-center gap-1.5 cursor-pointer whitespace-nowrap'
                            : 'min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer whitespace-nowrap'
                        }
                        style={
                          canResumeMvInterrupted
                            ? undefined
                            : {
                                background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
                              }
                        }
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>
                          {task.category === 'mv_export'
                            ? '重新导出'
                            : task.status === 'needs_resubmit'
                            ? '重新提交'
                            : '重试'}
                        </span>
                      </button>
                    )}

                    {task.status === 'completed' &&
                      (task.category === 'mv_export' ? (
                        task.mvExportResult && !task.mvExportResult.cacheDeletedAt ? (
                          <>
                            <button
                              type="button"
                              onClick={() => void downloadMvExportResult(task.id)}
                              className="min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                              style={{
                                background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
                              }}
                            >
                              <Download className="w-3.5 h-3.5" />
                              <span>下载文件</span>
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                const sizeText =
                                  task.mvExportResult && task.mvExportResult.sizeBytes > 0
                                    ? formatFileSize(task.mvExportResult.sizeBytes)
                                    : '缓存文件';
                                const ok = await confirmDanger({
                                  title: '删除已下载的 MV 成品',
                                  message: `确定要删除「${displayTitle}」已下载的 MV 成品（${sizeText}）吗？`,
                                  detail:
                                    '删除后将立即释放该 MV 导出成品占用的本地存储与内存；曲库中的原曲及关联的原始 MV 视频不会被删除，需要时可随时重新导出。',
                                  confirmLabel: '确认删除并释放内存',
                                });
                                if (ok) await deleteTaskMvExportResult(task.id);
                              }}
                              title="删除已下载的 MV 成品文件，立即释放本地存储与内存占用"
                              className="min-h-[38px] px-3 py-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-400/25 text-xs font-medium text-rose-200 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>
                                删除已下载 MV
                                {task.mvExportResult.sizeBytes > 0
                                  ? ` (${formatFileSize(task.mvExportResult.sizeBytes)})`
                                  : ''}
                              </span>
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void retryTask(task.id)}
                            className="min-h-[38px] px-3.5 py-1.5 rounded-xl bg-white/10 hover:bg-white/16 border border-white/12 text-xs font-medium text-white flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>重新导出 MV</span>
                          </button>
                        )
                      ) : (
                        <button
                          type="button"
                          onClick={() => setSelectedTaskId(task.id)}
                          className="min-h-[38px] px-3.5 py-1.5 rounded-xl text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                          style={{
                            background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
                          }}
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>查看结果</span>
                        </button>
                      ))}

                    <button
                      type="button"
                      onClick={() => setSelectedTaskId(task.id)}
                      className="min-h-[38px] px-3 py-1.5 rounded-xl bg-white/8 hover:bg-white/14 border border-white/12 text-xs text-white/85 cursor-pointer whitespace-nowrap"
                    >
                      查看详情
                    </button>

                    <button
                      type="button"
                      onClick={async () => {
                        const ok = await confirmDanger({
                          title: '删除任务记录',
                          message: `确定要删除任务「${displayTitle}」的记录吗？`,
                          detail:
                            task.category === 'mv_export'
                              ? '删除任务记录会同时清理该任务关联的导出 MV 缓存及断点；曲库中的原始歌曲与 MV 源文件将被保留。'
                              : '仅删除任务记录（曲库中的原始歌曲将被保留）。',
                          confirmLabel: '确认删除记录',
                        });
                        if (ok) await deleteTaskRecord(task.id);
                      }}
                      title="仅删除任务记录（保留曲库中的原始歌曲）"
                      className="min-h-[38px] px-3 py-1.5 rounded-xl bg-white/[0.04] hover:bg-rose-500/20 border border-white/10 text-xs text-white/60 hover:text-rose-200 flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>删除记录</span>
                    </button>
                  </div>
                </div>

                {/* Progress Bar & Real Step / ETA */}
                <div className="space-y-1.5 pt-1 border-t border-white/8">
                  <div className="flex items-center justify-between gap-3 text-xs">
                    <span className="text-white/80 truncate">
                      {task.stageLabel || st.label}
                      {task.stepLabel ? ` · 分段 ${task.stepLabel}` : ''}
                    </span>
                    <div className="flex items-center gap-3 shrink-0 font-mono-tabular text-white/80">
                      {task.estimatedRemainingSec != null &&
                        task.estimatedRemainingSec > 0 &&
                        task.status === 'running' && (
                          <span className="text-white/55">
                            约剩 {task.estimatedRemainingSec}s
                          </span>
                        )}
                      <span className="font-semibold">{task.progress}%</span>
                    </div>
                  </div>

                  <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{
                        width: `${Math.max(
                          task.status === 'queued' ? 2 : 0,
                          task.progress
                        )}%`,
                        background:
                          task.status === 'error'
                            ? '#f43f5e'
                            : task.status === 'completed'
                            ? '#10b981'
                            : `linear-gradient(90deg, ${activePalette.primary}, ${activePalette.secondary})`,
                      }}
                    />
                  </div>

                  {(task.errorMessage || task.resultSummary) && (
                    <p
                      className={`text-[11px] leading-relaxed pt-0.5 ${
                        task.errorMessage ? 'text-rose-200/90' : 'text-white/55'
                      }`}
                    >
                      {task.errorMessage || task.resultSummary}
                    </p>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
};
