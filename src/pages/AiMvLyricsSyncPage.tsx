import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AudioLines,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Download,
  Film,
  KeyRound,
  Loader2,
  MessageSquareText,
  Mic,
  Music2,
  Pause,
  Play,
  RotateCcw,
  Search,
  Sparkles,
  Upload,
  Volume2,
  Wand2,
} from 'lucide-react';
import { LyricsSearchModal } from '../components/lyrics/LyricsSearchModal';
import { BUILTIN_GEMINI_PROVIDER_ID, useAi } from '../context/AiContext';
import { useMusic } from '../context/MusicContext';
import {
  buildAlignedLrcFromLines,
  extractAlignableLyricsLines,
  formatLrcTag,
  LOCAL_AUDIO_AI_ID,
  LocalAudioAlignPreset,
  MvLyricsAlignedLine,
  MvLyricsAlignResult,
  runAiMvLyricsAlignment,
} from '../services/ai/mvLyricsAlignService';
import { getTrackMvs } from '../services/storage';
import { TrackMvRecord } from '../types/music';
import { formatTime } from '../utils/constants';

type SyncEngineMode = 'local-audio' | 'builtin-gemini' | 'custom';

const LOCAL_PRESET_OPTIONS: {
  id: LocalAudioAlignPreset;
  label: string;
  desc: string;
}[] = [
  {
    id: 'standard',
    label: '标准均衡听音（推荐）',
    desc: '结合人声频段提取、换气停顿识别与歌曲音轨互相关对准全曲节奏',
  },
  {
    id: 'vocal-focus',
    label: '人声强化提取',
    desc: '强力抑制重鼓点与立体声伴奏，更精准捕捉复杂编曲中的中央人声起音',
  },
  {
    id: 'phrase-snap',
    label: '紧密换气切分',
    desc: '提高短呼吸停顿敏感度，适合快节奏、密集说唱或高频连唱 MV',
  },
];

export const AiMvLyricsSyncPage: React.FC = () => {
  const {
    tracks,
    currentTrack,
    activePalette,
    allMvCountByTrack,
    pauseMainPlayer,
    updateTrackLyrics,
    updateTrackMvConfig,
    uploadTrackMvFile,
    setActivePage,
    showToast,
  } = useMusic();

  const {
    providers,
    selectedModel,
    setSelectedModel,
    openAiCenter,
    beginTask,
    updateTask,
    finishTask,
  } = useAi();

  const [selectedTrackId, setSelectedTrackId] = useState<string>(
    () => currentTrack?.id || tracks[0]?.id || ''
  );

  // Sync default track once library hydrates
  useEffect(() => {
    if (!selectedTrackId && (currentTrack?.id || tracks[0]?.id)) {
      setSelectedTrackId(currentTrack?.id || tracks[0]?.id || '');
    }
  }, [selectedTrackId, currentTrack?.id, tracks]);

  const selectedTrack = useMemo(
    () => tracks.find((t) => t.id === selectedTrackId) || null,
    [tracks, selectedTrackId]
  );

  // Lyrics state for selected track
  const [lyricsText, setLyricsText] = useState<string>('');
  const [searchModalOpen, setSearchModalOpen] = useState(false);
  const lyricsFileInputRef = useRef<HTMLInputElement | null>(null);

  // Alignment execution & result state
  const [isAligning, setIsAligning] = useState(false);
  const [stageLabel, setStageLabel] = useState('');
  const [progressPct, setProgressPct] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [alignResult, setAlignResult] = useState<MvLyricsAlignResult | null>(null);
  const [editableLines, setEditableLines] = useState<MvLyricsAlignedLine[]>([]);
  const [timelineMode, setTimelineMode] = useState<'song' | 'mv'>('song');
  const [syncMvTimelineOnApply, setSyncMvTimelineOnApply] = useState<boolean>(true);
  const [globalOffsetSec, setGlobalOffsetSec] = useState<number>(0);
  const [appliedSuccess, setAppliedSuccess] = useState<boolean>(false);

  useEffect(() => {
    setLyricsText(selectedTrack?.lyricsRaw || '');
    setAlignResult(null);
    setEditableLines([]);
    setGlobalOffsetSec(0);
    setProgressPct(0);
    setStageLabel('');
    setErrorMessage(null);
    setAppliedSuccess(false);
  }, [selectedTrack?.id]);

  // MV records for selected track
  const [trackMvRecords, setTrackMvRecords] = useState<TrackMvRecord[]>([]);
  const [selectedMvId, setSelectedMvId] = useState<string>('');
  const [mvPreviewUrl, setMvPreviewUrl] = useState<string | null>(null);
  const [mvDurationSec, setMvDurationSec] = useState<number>(0);
  const [mvCurrentTime, setMvCurrentTime] = useState<number>(0);
  const [mvPlaying, setMvPlaying] = useState<boolean>(false);
  const [uploadingMv, setUploadingMv] = useState<boolean>(false);

  const mvObjectUrlRef = useRef<string | null>(null);
  const mvVideoRef = useRef<HTMLVideoElement | null>(null);
  const mvFileInputRef = useRef<HTMLInputElement | null>(null);

  const mvCountForTrack = selectedTrackId ? allMvCountByTrack[selectedTrackId] || 0 : 0;

  useEffect(() => {
    let cancelled = false;
    if (!selectedTrackId) {
      setTrackMvRecords([]);
      setSelectedMvId('');
      return;
    }
    getTrackMvs(selectedTrackId)
      .then((list) => {
        if (cancelled) return;
        setTrackMvRecords(list);
        setSelectedMvId((prev) => {
          if (prev && list.some((m) => m.id === prev)) return prev;
          const active = list.find((m) => m.isActive) || list[0];
          return active?.id || '';
        });
      })
      .catch(() => {
        if (!cancelled) setTrackMvRecords([]);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedTrackId, mvCountForTrack]);

  const selectedMv = useMemo(
    () => trackMvRecords.find((m) => m.id === selectedMvId) || null,
    [trackMvRecords, selectedMvId]
  );

  // Hydrate MV video object URL cleanly
  useEffect(() => {
    if (mvObjectUrlRef.current) {
      URL.revokeObjectURL(mvObjectUrlRef.current);
      mvObjectUrlRef.current = null;
    }
    setMvPlaying(false);
    setMvCurrentTime(0);

    if (!selectedMv) {
      setMvPreviewUrl(null);
      setMvDurationSec(0);
      return;
    }

    setMvDurationSec(selectedMv.durationSec || 0);
    if (selectedMv.videoBlob && selectedMv.videoBlob.size > 0) {
      const url = URL.createObjectURL(selectedMv.videoBlob);
      mvObjectUrlRef.current = url;
      setMvPreviewUrl(url);
    } else if (selectedMv.externalUrl) {
      setMvPreviewUrl(selectedMv.externalUrl);
    } else {
      setMvPreviewUrl(null);
    }
  }, [selectedMv]);

  useEffect(() => {
    return () => {
      if (mvObjectUrlRef.current) {
        URL.revokeObjectURL(mvObjectUrlRef.current);
        mvObjectUrlRef.current = null;
      }
    };
  }, []);

  // Engine selection: Zero-API Built-in Audio AI (default!) / Optional Google Built-in Gemini / Custom AI
  const customProviders = useMemo(
    () => providers.filter((p) => p.id !== BUILTIN_GEMINI_PROVIDER_ID),
    [providers]
  );
  const readyCustomCount = useMemo(
    () => customProviders.filter((p) => p.hasKey).length,
    [customProviders]
  );

  const [engineMode, setEngineMode] = useState<SyncEngineMode>('local-audio');
  const [localPreset, setLocalPreset] = useState<LocalAudioAlignPreset>('standard');
  const [customProviderId, setCustomProviderId] = useState<string>('');
  const [customModel, setCustomModel] = useState<string>('');
  const [includeVisualFrames, setIncludeVisualFrames] = useState<boolean>(false);

  // Keep custom provider selection valid
  useEffect(() => {
    if (customProviders.length === 0) return;
    if (!customProviderId || !customProviders.some((p) => p.id === customProviderId)) {
      const ready =
        customProviders.find((p) => p.enabled && p.hasKey) || customProviders[0];
      if (ready) {
        setCustomProviderId(ready.id);
        setCustomModel(ready.model || ready.availableModels[0] || '');
      }
    }
  }, [customProviders, customProviderId]);

  const activeCustomProvider = useMemo(
    () => customProviders.find((p) => p.id === customProviderId) || null,
    [customProviders, customProviderId]
  );

  const abortControllerRef = useRef<AbortController | null>(null);

  const parsedInputLines = useMemo(
    () => extractAlignableLyricsLines(lyricsText),
    [lyricsText]
  );

  const effectiveMvDur =
    mvDurationSec > 0 ? mvDurationSec : selectedMv?.durationSec || 0;
  const effectiveSongDur =
    selectedTrack?.duration && selectedTrack.duration > 0
      ? selectedTrack.duration
      : effectiveMvDur;

  const activePreviewLineIdx = useMemo(() => {
    if (editableLines.length === 0) return -1;
    let active = -1;
    for (let i = 0; i < editableLines.length; i++) {
      const lineMvT = Math.max(0, editableLines[i].mvTimeSec + globalOffsetSec);
      if (lineMvT <= mvCurrentTime + 0.08) {
        active = i;
      } else {
        break;
      }
    }
    return active;
  }, [editableLines, mvCurrentTime, globalOffsetSec]);

  const finalLrcOutput = useMemo(() => {
    if (editableLines.length === 0) return '';
    return buildAlignedLrcFromLines(
      editableLines,
      timelineMode,
      globalOffsetSec,
      timelineMode === 'mv' ? effectiveMvDur : effectiveSongDur
    );
  }, [editableLines, timelineMode, globalOffsetSec, effectiveMvDur, effectiveSongDur]);

  const handleSelectCustomProvider = (id: string) => {
    setCustomProviderId(id);
    const hit = customProviders.find((p) => p.id === id);
    if (hit) {
      setCustomModel(hit.model || hit.availableModels[0] || '');
    }
  };

  const handleUploadMv = async (files: FileList | null) => {
    if (!files || files.length === 0 || !selectedTrack) return;
    const file = files[0];
    setUploadingMv(true);
    try {
      const meta = await uploadTrackMvFile(selectedTrack.id, file);
      const list = await getTrackMvs(selectedTrack.id);
      setTrackMvRecords(list);
      setSelectedMvId(meta.id);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'MV 上传失败');
    } finally {
      setUploadingMv(false);
    }
  };

  const handleUploadLyricsFile = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    try {
      const text = await files[0].text();
      setLyricsText(text);
      showToast(`已导入歌词文件「${files[0].name}」`);
    } catch {
      showToast('读取歌词文件失败');
    }
  };

  const handleStartAlign = async () => {
    if (!selectedTrack) {
      showToast('请先选择一首歌曲');
      return;
    }
    if (!selectedMv || !mvPreviewUrl) {
      showToast('请先为该歌曲选择或上传一个 MV 视频');
      return;
    }
    if (parsedInputLines.length === 0) {
      showToast('请先输入、上传或搜索本首歌的歌词内容');
      return;
    }

    if (engineMode === 'custom') {
      if (!activeCustomProvider || !activeCustomProvider.hasKey) {
        showToast(
          '当前所选自定义服务商尚未配置 API Key，请先配置密钥，或直接使用免 API 的「内置听音 AI」'
        );
        return;
      }
    }

    const effectiveProviderId =
      engineMode === 'local-audio'
        ? LOCAL_AUDIO_AI_ID
        : engineMode === 'builtin-gemini'
        ? BUILTIN_GEMINI_PROVIDER_ID
        : activeCustomProvider!.id;

    const effectiveModel =
      engineMode === 'local-audio'
        ? localPreset
        : engineMode === 'builtin-gemini'
        ? selectedModel || 'gemini-4-hydrogen'
        : customModel || activeCustomProvider?.model || '';

    const taskProviderLabel =
      engineMode === 'local-audio'
        ? '内置听音 AI（免 API）'
        : engineMode === 'builtin-gemini'
        ? 'Google 内置 Gemini'
        : activeCustomProvider?.name || '自定义 AI';

    setErrorMessage(null);
    setAppliedSuccess(false);
    setIsAligning(true);
    setProgressPct(8);
    setStageLabel('正在读取 MV 音轨准备听辨演唱声音...');

    const taskInfo = beginTask({
      taskName: `AI 听 MV 声音对词 · ${selectedTrack.title}`,
      category: 'lyrics_assistant',
      providerName: taskProviderLabel,
      modelName: effectiveModel || 'auto',
      track: selectedTrack,
    });

    const localCtrl = new AbortController();
    abortControllerRef.current = localCtrl;
    const onTaskAbort = () => localCtrl.abort();
    taskInfo.signal.addEventListener('abort', onTaskAbort, { once: true });

    try {
      const result = await runAiMvLyricsAlignment({
        providerId: effectiveProviderId,
        model: effectiveModel,
        localPreset,
        track: selectedTrack,
        mv: selectedMv,
        mvVideoUrl: mvPreviewUrl,
        rawLyrics: lyricsText,
        mvDurationSec: effectiveMvDur || 180,
        songDurationSec: effectiveSongDur || effectiveMvDur || 180,
        includeVisualFrames: engineMode === 'local-audio' ? false : includeVisualFrames,
        signal: localCtrl.signal,
        onStageProgress: (label, pct) => {
          setStageLabel(label);
          setProgressPct(pct);
          updateTask(taskInfo.task.id, {
            stageLabel: label,
            progress: pct,
          });
        },
      });

      setAlignResult(result);
      setEditableLines(result.lines);
      setGlobalOffsetSec(0);
      setTimelineMode(result.introEndSec > 1.2 ? 'song' : 'mv');
      setProgressPct(100);
      setStageLabel('已完成 MV 声音听辨与逐句歌词对轨');

      finishTask(taskInfo.task.id, 'completed', {
        progress: 100,
        resultSummary: result.summary,
        stageLabel: '对齐完成',
      });
      showToast(`已完成 ${result.lines.length} 句歌词与 MV 声音的对齐，可点击波形或歌词试听校验`);
    } catch (err) {
      const isCancelled =
        err instanceof DOMException && err.name === 'AbortError';
      const msg = isCancelled
        ? '已取消 AI 听音对歌词任务'
        : err instanceof Error
        ? err.message
        : 'AI 对齐失败，请重试';
      if (!isCancelled) {
        setErrorMessage(msg);
      }
      finishTask(taskInfo.task.id, isCancelled ? 'cancelled' : 'error', {
        errorMessage: isCancelled ? undefined : msg,
        stageLabel: isCancelled ? '已取消' : '对齐失败',
      });
      showToast(msg);
    } finally {
      taskInfo.signal.removeEventListener('abort', onTaskAbort);
      abortControllerRef.current = null;
      setIsAligning(false);
    }
  };

  const handleCancelAlign = () => {
    abortControllerRef.current?.abort();
  };

  const handleSeekMvAndPlay = (targetMvSec: number) => {
    const el = mvVideoRef.current;
    if (!el) return;
    pauseMainPlayer();
    const clamped = Math.max(0, Math.min(effectiveMvDur || 9999, targetMvSec));
    el.currentTime = clamped;
    setMvCurrentTime(clamped);
    el.play()
      .then(() => setMvPlaying(true))
      .catch(() => {});
  };

  const handleToggleMvPreviewPlay = () => {
    const el = mvVideoRef.current;
    if (!el) return;
    if (el.paused) {
      pauseMainPlayer();
      el.play()
        .then(() => setMvPlaying(true))
        .catch(() => {});
    } else {
      el.pause();
      setMvPlaying(false);
    }
  };

  const handleNudgeLine = (index: number, deltaSec: number) => {
    setEditableLines((prev) =>
      prev.map((l) => {
        if (l.index !== index) return l;
        const nextMv = Number(
          Math.max(0, Math.min(effectiveMvDur || 9999, l.mvTimeSec + deltaSec)).toFixed(2)
        );
        const nextSong = Number(
          Math.max(0, Math.min(effectiveSongDur || 9999, l.songTimeSec + deltaSec)).toFixed(2)
        );
        return {
          ...l,
          mvTimeSec: nextMv,
          songTimeSec: nextSong,
        };
      })
    );
    setAppliedSuccess(false);
  };

  const handleApplyToTrack = async () => {
    if (!selectedTrack || !finalLrcOutput.trim()) return;
    await updateTrackLyrics(selectedTrack.id, finalLrcOutput);
    setLyricsText(finalLrcOutput);

    if (
      syncMvTimelineOnApply &&
      selectedMv &&
      alignResult &&
      timelineMode === 'song'
    ) {
      const hasIntro = alignResult.introEndSec >= 0.8;
      const hasOutro =
        effectiveMvDur > 0 &&
        alignResult.outroStartSec < effectiveMvDur - 1.2 &&
        alignResult.outroStartSec > alignResult.introEndSec + 10;
      await updateTrackMvConfig(selectedMv.id, {
        timeline: {
          ...selectedMv.timeline,
          introEnabled: hasIntro,
          introEndSec: hasIntro ? Number(alignResult.introEndSec.toFixed(2)) : 0,
          outroEnabled: hasOutro,
          outroEndSec: effectiveMvDur > 0 ? Number(effectiveMvDur.toFixed(2)) : undefined,
        },
      });
    }

    setAppliedSuccess(true);
    showToast(`已将 AI 对齐的 ${editableLines.length} 句歌词应用到「${selectedTrack.title}」`);
  };

  const handleCopyLrc = async () => {
    if (!finalLrcOutput) return;
    try {
      await navigator.clipboard.writeText(finalLrcOutput);
      showToast('已复制 AI 对齐后的 LRC 歌词');
    } catch {
      showToast('复制失败，请手动选中导出');
    }
  };

  const handleDownloadLrcFile = () => {
    if (!finalLrcOutput || !selectedTrack) return;
    const blob = new Blob([finalLrcOutput], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${selectedTrack.artist ? `${selectedTrack.artist} - ` : ''}${selectedTrack.title}.lrc`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('已导出 .lrc 歌词文件');
  };

  return (
    <div className="min-h-full px-4 sm:px-6 lg:px-10 py-6 pb-24 md:pb-12 space-y-6">
      {/* Page Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-white/55 mb-1">
            <AudioLines className="w-3.5 h-3.5" style={{ color: activePalette.primary }} />
            <span>MV 听音识曲 · 自动对词工作台</span>
          </div>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold text-white">
            AI 听 MV 声音自动对准歌词
          </h1>
          <p className="text-xs sm:text-sm text-white/60 mt-1 max-w-2xl">
            直接解析并听辨 MV 视频中的人声演唱、咬字起音与换气停顿，结合歌词字数节奏自动精准对轨。默认使用免 API 内置听音 AI，开箱即用，也支持接入自定义 AI。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => openAiCenter('providers')}
            className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 text-xs font-medium text-white/85 flex items-center gap-1.5 cursor-pointer"
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>自定义 AI / 密钥管理</span>
          </button>
          <button
            type="button"
            onClick={() => setActivePage('lyrics')}
            className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 text-xs font-medium text-white/85 flex items-center gap-1.5 cursor-pointer"
          >
            <MessageSquareText className="w-3.5 h-3.5" />
            <span>前往歌词中心</span>
          </button>
        </div>
      </div>

      {/* Empty Library Guard */}
      {tracks.length === 0 ? (
        <div className="rounded-3xl bg-white/[0.045] border border-white/10 p-8 text-center space-y-3">
          <Music2 className="w-10 h-10 text-white/40 mx-auto" />
          <p className="text-sm text-white/80 font-medium">当前曲库暂无歌曲</p>
          <p className="text-xs text-white/50">请先在「我的音乐」导入歌曲后再进行 AI 听音对词</p>
          <button
            type="button"
            onClick={() => setActivePage('library')}
            className="min-h-[40px] px-4 py-2 rounded-xl text-xs font-medium text-white cursor-pointer"
            style={{
              background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
            }}
          >
            前往我的音乐
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Left Column: Song, Lyrics & AI Provider Config */}
          <div className="xl:col-span-5 space-y-5">
            {/* 1. Song & Lyrics Selector */}
            <section className="rounded-3xl bg-white/[0.045] backdrop-blur-xl border border-white/10 p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                  <span
                    className="w-5 h-5 rounded-lg text-[11px] font-bold flex items-center justify-center text-white"
                    style={{ backgroundColor: activePalette.primary }}
                  >
                    1
                  </span>
                  选择歌曲与歌词
                </h2>
                {selectedTrack && (
                  <span className="text-[11px] font-mono-tabular text-white/50">
                    曲长 {formatTime(selectedTrack.duration || 0)}
                  </span>
                )}
              </div>

              {/* Song Selector */}
              <div className="space-y-1.5">
                <label className="text-xs text-white/60 block">目标歌曲</label>
                <div className="flex items-center gap-3">
                  {selectedTrack?.coverDataUrl && (
                    <img
                      src={selectedTrack.coverDataUrl}
                      alt={selectedTrack.title}
                      className="w-11 h-11 rounded-xl object-cover shrink-0 border border-white/10"
                    />
                  )}
                  <select
                    value={selectedTrackId}
                    onChange={(e) => setSelectedTrackId(e.target.value)}
                    className="flex-1 min-w-0 min-h-[42px] px-3 py-2 rounded-xl bg-black/40 border border-white/15 text-sm text-white focus:outline-none focus:border-white/35"
                  >
                    {tracks.map((t) => {
                      const mvCnt = allMvCountByTrack[t.id] || 0;
                      const lyrMark = t.lyricsRaw?.trim() ? '有歌词' : '无歌词';
                      return (
                        <option key={t.id} value={t.id} className="bg-[#1b0812] text-white">
                          {t.title} — {t.artist} ({mvCnt} MV · {lyrMark})
                        </option>
                      );
                    })}
                  </select>
                </div>
              </div>

              {/* Lyrics Action Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <span className="text-xs text-white/65">
                  歌词内容（已识别{' '}
                  <span className="font-mono-tabular font-semibold text-white">
                    {parsedInputLines.length}
                  </span>{' '}
                  句）
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSearchModalOpen(true)}
                    className="min-h-[32px] px-2.5 py-1 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] border border-white/12 text-[11px] text-white/85 flex items-center gap-1 cursor-pointer"
                  >
                    <Search className="w-3 h-3" />
                    <span>在线搜歌词</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => lyricsFileInputRef.current?.click()}
                    className="min-h-[32px] px-2.5 py-1 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] border border-white/12 text-[11px] text-white/85 flex items-center gap-1 cursor-pointer"
                  >
                    <Upload className="w-3 h-3" />
                    <span>导入歌词</span>
                  </button>
                  {selectedTrack?.lyricsRaw &&
                    lyricsText !== selectedTrack.lyricsRaw && (
                      <button
                        type="button"
                        onClick={() => setLyricsText(selectedTrack.lyricsRaw || '')}
                        className="min-h-[32px] px-2.5 py-1 rounded-lg bg-white/[0.07] hover:bg-white/[0.14] border border-white/12 text-[11px] text-white/85 flex items-center gap-1 cursor-pointer"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>还原</span>
                      </button>
                    )}
                </div>
                <input
                  ref={lyricsFileInputRef}
                  type="file"
                  accept=".lrc,.txt,text/plain"
                  className="hidden"
                  onChange={(e) => {
                    void handleUploadLyricsFile(e.target.files);
                    e.target.value = '';
                  }}
                />
              </div>

              <textarea
                value={lyricsText}
                onChange={(e) => setLyricsText(e.target.value)}
                rows={7}
                placeholder="在此粘贴整首歌词（支持纯文本无时间轴歌词，也支持已有 LRC 或中英双语歌词，AI 将根据 MV 的人声唱词自动重新精确对轨）..."
                className="w-full rounded-2xl bg-black/35 border border-white/12 p-3 text-xs leading-relaxed text-white/90 placeholder:text-white/35 focus:outline-none focus:border-white/35 lumina-scroll font-mono"
              />
            </section>

            {/* 2. AI Engine Selector: Zero-API Built-in Audio AI (Default) + Optional Cloud AI */}
            <section className="rounded-3xl bg-white/[0.045] backdrop-blur-xl border border-white/10 p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                  <span
                    className="w-5 h-5 rounded-lg text-[11px] font-bold flex items-center justify-center text-white"
                    style={{ backgroundColor: activePalette.primary }}
                  >
                    2
                  </span>
                  选择听音 AI 引擎
                </h2>
                <span className="text-[11px] text-emerald-300/90 flex items-center gap-1">
                  <Volume2 className="w-3 h-3" />
                  <span>听 MV 声音对词</span>
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {/* Built-in Zero-API Audio AI */}
                <button
                  type="button"
                  onClick={() => setEngineMode('local-audio')}
                  className={`p-3 rounded-2xl border text-left transition-all cursor-pointer ${
                    engineMode === 'local-audio'
                      ? 'bg-white/12 border-white/30 shadow-md'
                      : 'bg-black/25 border-white/10 hover:bg-white/[0.06]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-xs font-semibold text-white">
                      内置听音 AI
                    </span>
                    <Mic
                      className="w-3.5 h-3.5 shrink-0"
                      style={{
                        color:
                          engineMode === 'local-audio'
                            ? activePalette.primary
                            : 'rgba(255,255,255,0.45)',
                      }}
                    />
                  </div>
                  <p className="text-[11px] text-emerald-300/85 mt-1 leading-snug">
                    免 API · 直接听 MV 声音对词
                  </p>
                </button>

                {/* Built-in Google Gemini */}
                <button
                  type="button"
                  onClick={() => {
                    setEngineMode('builtin-gemini');
                    if (!selectedModel || !selectedModel.startsWith('gemini-')) {
                      setSelectedModel('gemini-4-hydrogen');
                    }
                  }}
                  className={`p-3 rounded-2xl border text-left transition-all cursor-pointer ${
                    engineMode === 'builtin-gemini'
                      ? 'bg-white/12 border-white/30 shadow-md'
                      : 'bg-black/25 border-white/10 hover:bg-white/[0.06]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-xs font-semibold text-white">
                      Google 内置 AI
                    </span>
                    <Sparkles
                      className="w-3.5 h-3.5 shrink-0"
                      style={{
                        color:
                          engineMode === 'builtin-gemini'
                            ? activePalette.primary
                            : 'rgba(255,255,255,0.45)',
                      }}
                    />
                  </div>
                  <p className="text-[11px] mt-1 leading-snug text-sky-300/85">
                    Gemini 4 / 3.1 Flash Lite · 免密钥直连
                  </p>
                </button>

                {/* Custom User AI Provider */}
                <button
                  type="button"
                  onClick={() => setEngineMode('custom')}
                  className={`p-3 rounded-2xl border text-left transition-all cursor-pointer ${
                    engineMode === 'custom'
                      ? 'bg-white/12 border-white/30 shadow-md'
                      : 'bg-black/25 border-white/10 hover:bg-white/[0.06]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-xs font-semibold text-white">
                      自定义 AI
                    </span>
                    <KeyRound
                      className="w-3.5 h-3.5 shrink-0"
                      style={{
                        color:
                          engineMode === 'custom'
                            ? activePalette.primary
                            : 'rgba(255,255,255,0.45)',
                      }}
                    />
                  </div>
                  <p className="text-[11px] text-white/55 mt-1 leading-snug">
                    {readyCustomCount > 0
                      ? `${readyCustomCount} 个密钥就绪`
                      : '需自行填写 API 密钥'}
                  </p>
                </button>
              </div>

              {/* Engine Details Box */}
              {engineMode === 'local-audio' ? (
                <div className="space-y-2.5 rounded-2xl bg-black/25 border border-white/10 p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-white/80 font-medium">
                      内置声学听音模式（无需任何 API Key）
                    </span>
                    <span className="text-[11px] text-emerald-300/90 flex items-center gap-1">
                      <AudioLines className="w-3 h-3" />
                      本地实时解析
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    {LOCAL_PRESET_OPTIONS.map((opt) => {
                      const active = localPreset === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setLocalPreset(opt.id)}
                          className={`w-full text-left px-3 py-2 rounded-xl border transition-all cursor-pointer ${
                            active
                              ? 'bg-white/10 border-white/25'
                              : 'bg-black/20 border-white/5 hover:bg-white/[0.05]'
                          }`}
                        >
                          <div className="text-xs font-medium text-white flex items-center justify-between">
                            <span>{opt.label}</span>
                            {active && (
                              <Check
                                className="w-3.5 h-3.5 shrink-0"
                                style={{ color: activePalette.primary }}
                              />
                            )}
                          </div>
                          <p className="text-[11px] text-white/50 mt-0.5 leading-snug">
                            {opt.desc}
                          </p>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : engineMode === 'builtin-gemini' ? (
                <div className="space-y-2.5 rounded-2xl bg-black/25 border border-white/10 p-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-white/70">内置 Gemini 听音模型</span>
                    <span className="text-[11px] text-emerald-300/90 flex items-center gap-1">
                      <Volume2 className="w-3 h-3" />
                      直传 MV 原声波形
                    </span>
                  </div>
                  <select
                    value={selectedModel || 'gemini-4-hydrogen'}
                    onChange={(e) => setSelectedModel(e.target.value)}
                    className="w-full min-h-[38px] px-3 py-1.5 rounded-xl bg-black/45 border border-white/15 text-xs text-white focus:outline-none"
                  >
                    <option value="gemini-4-hydrogen" className="bg-[#1b0812]">
                      gemini-4-hydrogen（默认推荐 · 精准听辨演唱人声）
                    </option>
                    <option value="gemini-4-hydrogen::medium" className="bg-[#1b0812]">
                      gemini-4-hydrogen::medium（深度节奏校验）
                    </option>
                    <option value="gemini-4-hydrogen::high" className="bg-[#1b0812]">
                      gemini-4-hydrogen::high（长 MV 复杂间奏首选）
                    </option>
                    <option value="gemini-3.1-flash-lite" className="bg-[#1b0812]">
                      gemini-3.1-flash-lite（极速响应）
                    </option>
                  </select>
                  <label className="flex items-center gap-2 text-[11px] text-white/65 pt-0.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={includeVisualFrames}
                      onChange={(e) => setIncludeVisualFrames(e.target.checked)}
                      className="accent-rose-400"
                    />
                    <span>额外截取少量 MV 画面帧辅助判断片头/字幕（默认仅听声音）</span>
                  </label>
                </div>
              ) : (
                <div className="space-y-2.5 rounded-2xl bg-black/25 border border-white/10 p-3">
                  {customProviders.length === 0 ? (
                    <div className="text-xs text-white/65 flex items-center justify-between gap-2">
                      <span>尚未添加自定义 AI 服务商</span>
                      <button
                        type="button"
                        onClick={() => openAiCenter('providers')}
                        className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-white font-medium cursor-pointer"
                      >
                        立即添加
                      </button>
                    </div>
                  ) : (
                    <>
                      <div className="space-y-1">
                        <div className="flex items-center justify-between">
                          <label className="text-[11px] text-white/60">
                            选择自定义服务商
                          </label>
                          <button
                            type="button"
                            onClick={() => openAiCenter('providers')}
                            className="text-[11px] text-white/70 hover:text-white underline cursor-pointer"
                          >
                            管理 API 密钥
                          </button>
                        </div>
                        <select
                          value={activeCustomProvider?.id || ''}
                          onChange={(e) => handleSelectCustomProvider(e.target.value)}
                          className="w-full min-h-[38px] px-3 py-1.5 rounded-xl bg-black/45 border border-white/15 text-xs text-white focus:outline-none"
                        >
                          {customProviders.map((p) => (
                            <option key={p.id} value={p.id} className="bg-[#1b0812]">
                              {p.name} ({p.hasKey ? '密钥就绪' : '未填密钥'})
                            </option>
                          ))}
                        </select>
                      </div>

                      {activeCustomProvider && !activeCustomProvider.hasKey && (
                        <div className="rounded-xl bg-amber-500/12 border border-amber-400/30 p-2.5 flex items-center justify-between gap-2 text-[11px] text-amber-100">
                          <span>该服务商尚未填写入站密钥；如不想填密钥可直接切回「内置听音 AI」。</span>
                          <button
                            type="button"
                            onClick={() => openAiCenter('providers')}
                            className="px-2.5 py-1 rounded-lg bg-amber-400/20 hover:bg-amber-400/30 text-white shrink-0 cursor-pointer"
                          >
                            填密钥
                          </button>
                        </div>
                      )}

                      {activeCustomProvider && (
                        <div className="space-y-1">
                          <label className="text-[11px] text-white/60 block">
                            指定模型（会将提取出的 MV 人声乐句列表发给模型精算对轨）
                          </label>
                          {activeCustomProvider.availableModels.length > 0 ? (
                            <select
                              value={customModel || activeCustomProvider.model}
                              onChange={(e) => setCustomModel(e.target.value)}
                              className="w-full min-h-[38px] px-3 py-1.5 rounded-xl bg-black/45 border border-white/15 text-xs text-white focus:outline-none"
                            >
                              {Array.from(
                                new Set([
                                  activeCustomProvider.model,
                                  ...activeCustomProvider.availableModels,
                                ])
                              )
                                .filter(Boolean)
                                .map((m) => (
                                  <option key={m} value={m} className="bg-[#1b0812]">
                                    {m}
                                  </option>
                                ))}
                            </select>
                          ) : (
                            <input
                              type="text"
                              value={customModel}
                              onChange={(e) => setCustomModel(e.target.value)}
                              placeholder="输入模型 ID，如 gpt-4o / deepseek-chat"
                              className="w-full min-h-[38px] px-3 py-1.5 rounded-xl bg-black/45 border border-white/15 text-xs text-white focus:outline-none"
                            />
                          )}
                        </div>
                      )}

                      <label className="flex items-center gap-2 text-[11px] text-white/65 pt-0.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={includeVisualFrames}
                          onChange={(e) => setIncludeVisualFrames(e.target.checked)}
                          className="accent-rose-400"
                        />
                        <span>额外截取少量 MV 画面帧辅助判断（默认仅听声音）</span>
                      </label>
                    </>
                  )}
                </div>
              )}

              {/* Primary Trigger Button */}
              <div className="pt-1 space-y-2.5">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={
                      isAligning ||
                      !selectedTrack ||
                      !selectedMv ||
                      parsedInputLines.length === 0
                    }
                    onClick={handleStartAlign}
                    className="flex-1 min-h-[46px] px-5 py-2.5 rounded-2xl text-sm font-semibold text-white flex items-center justify-center gap-2 shadow-lg transition-all disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                    style={{
                      background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
                    }}
                  >
                    {isAligning ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>AI 正在听 MV 声音对齐歌词...</span>
                      </>
                    ) : (
                      <>
                        <Wand2 className="w-4 h-4" />
                        <span>开始听 MV 声音自动对准歌词</span>
                      </>
                    )}
                  </button>

                  {isAligning && (
                    <button
                      type="button"
                      onClick={handleCancelAlign}
                      className="min-h-[46px] px-4 rounded-2xl bg-white/10 hover:bg-white/20 border border-white/15 text-xs font-medium text-white cursor-pointer"
                    >
                      取消
                    </button>
                  )}
                </div>

                {(isAligning || progressPct > 0) && (
                  <div className="rounded-2xl bg-black/30 border border-white/10 p-3 space-y-2">
                    <div className="flex items-center justify-between text-[11px] text-white/75">
                      <span className="truncate pr-2">{stageLabel}</span>
                      <span className="font-mono-tabular shrink-0">{progressPct}%</span>
                    </div>
                    <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                      <div
                        className="h-full transition-all duration-300"
                        style={{
                          width: `${progressPct}%`,
                          background: `linear-gradient(90deg, ${activePalette.primary}, ${activePalette.secondary})`,
                        }}
                      />
                    </div>
                  </div>
                )}

                {errorMessage && (
                  <div className="rounded-2xl bg-rose-500/15 border border-rose-400/35 p-3 flex items-start gap-2 text-xs text-rose-100">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-300" />
                    <span className="leading-relaxed">{errorMessage}</span>
                  </div>
                )}
              </div>
            </section>
          </div>

          {/* Right Column: MV Selection/Preview + Aligned Lyrics Interactive Verification */}
          <div className="xl:col-span-7 space-y-5">
            {/* 3. MV Selector & Interactive Subtitled Video Preview */}
            <section className="rounded-3xl bg-white/[0.045] backdrop-blur-xl border border-white/10 p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                  <span
                    className="w-5 h-5 rounded-lg text-[11px] font-bold flex items-center justify-center text-white"
                    style={{ backgroundColor: activePalette.primary }}
                  >
                    3
                  </span>
                  选择 MV 视频并试听校验字幕对位
                </h2>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={uploadingMv || !selectedTrack}
                    onClick={() => mvFileInputRef.current?.click()}
                    className="min-h-[34px] px-3 py-1.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] border border-white/12 text-xs text-white/90 flex items-center gap-1.5 cursor-pointer disabled:opacity-45"
                  >
                    {uploadingMv ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Upload className="w-3.5 h-3.5" />
                    )}
                    <span>上传本地 MV</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActivePage('mv')}
                    className="min-h-[34px] px-3 py-1.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.12] border border-white/10 text-xs text-white/75 flex items-center gap-1 cursor-pointer"
                  >
                    <Film className="w-3.5 h-3.5" />
                    <span>MV 剧场</span>
                  </button>
                </div>

                <input
                  ref={mvFileInputRef}
                  type="file"
                  accept="video/*"
                  className="hidden"
                  onChange={(e) => {
                    void handleUploadMv(e.target.files);
                    e.target.value = '';
                  }}
                />
              </div>

              {trackMvRecords.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-white/15 bg-black/25 p-8 text-center space-y-3">
                  <Film className="w-8 h-8 text-white/35 mx-auto" />
                  <p className="text-xs text-white/70">
                    当前歌曲「{selectedTrack?.title || '未选'}」尚未绑定 MV 视频
                  </p>
                  <button
                    type="button"
                    onClick={() => mvFileInputRef.current?.click()}
                    className="min-h-[38px] px-4 py-2 rounded-xl bg-white/12 hover:bg-white/20 text-xs font-medium text-white cursor-pointer"
                  >
                    选择本地 MP4 / WebM 视频绑定
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  {trackMvRecords.length > 1 && (
                    <select
                      value={selectedMvId}
                      onChange={(e) => setSelectedMvId(e.target.value)}
                      className="w-full min-h-[38px] px-3 py-1.5 rounded-xl bg-black/40 border border-white/15 text-xs text-white focus:outline-none"
                    >
                      {trackMvRecords.map((m) => (
                        <option key={m.id} value={m.id} className="bg-[#1b0812]">
                          {m.title} ({formatTime(m.durationSec || 0)})
                          {m.isActive ? ' · 当前激活' : ''}
                        </option>
                      ))}
                    </select>
                  )}

                  {/* Video Player + Real-time Aligned Subtitle Overlay */}
                  <div className="relative rounded-2xl overflow-hidden bg-black border border-white/10 aspect-video">
                    {mvPreviewUrl ? (
                      <video
                        ref={mvVideoRef}
                        src={mvPreviewUrl}
                        playsInline
                        preload="metadata"
                        onLoadedMetadata={(e) => {
                          const d = e.currentTarget.duration;
                          if (Number.isFinite(d) && d > 0) setMvDurationSec(d);
                        }}
                        onTimeUpdate={(e) => setMvCurrentTime(e.currentTarget.currentTime || 0)}
                        onPlay={() => setMvPlaying(true)}
                        onPause={() => setMvPlaying(false)}
                        onEnded={() => setMvPlaying(false)}
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-xs text-white/45">
                        正在加载 MV 视频流...
                      </div>
                    )}

                    {/* Live Subtitle Overlay when AI alignment results exist */}
                    {editableLines.length > 0 && activePreviewLineIdx >= 0 && (
                      <div className="absolute inset-x-4 bottom-3 pointer-events-none flex flex-col items-center text-center">
                        <div className="px-4 py-2 rounded-xl bg-black/72 backdrop-blur-md border border-white/12 max-w-[92%]">
                          <p className="text-sm sm:text-base font-semibold text-white leading-snug">
                            {editableLines[activePreviewLineIdx].text}
                          </p>
                          {editableLines[activePreviewLineIdx].translation && (
                            <p className="text-xs text-white/75 mt-0.5">
                              {editableLines[activePreviewLineIdx].translation}
                            </p>
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Compact Transport & Scrubber */}
                  <div className="flex items-center gap-3 px-1">
                    <button
                      type="button"
                      onClick={handleToggleMvPreviewPlay}
                      className="w-9 h-9 rounded-xl bg-white/12 hover:bg-white/20 flex items-center justify-center text-white shrink-0 cursor-pointer"
                      aria-label={mvPlaying ? '暂停 MV' : '播放 MV'}
                    >
                      {mvPlaying ? (
                        <Pause className="w-4 h-4" />
                      ) : (
                        <Play className="w-4 h-4 ml-0.5" />
                      )}
                    </button>
                    <span className="text-xs font-mono-tabular text-white/75 w-11 text-right shrink-0">
                      {formatTime(mvCurrentTime)}
                    </span>
                    <input
                      type="range"
                      min={0}
                      max={Math.max(1, effectiveMvDur)}
                      step={0.1}
                      value={mvCurrentTime}
                      onChange={(e) => {
                        const t = Number(e.target.value);
                        if (mvVideoRef.current) mvVideoRef.current.currentTime = t;
                        setMvCurrentTime(t);
                      }}
                      className="flex-1 accent-rose-400 cursor-pointer"
                    />
                    <span className="text-xs font-mono-tabular text-white/50 w-11 shrink-0">
                      {formatTime(effectiveMvDur)}
                    </span>
                  </div>

                  {/* MV Audio & Isolated Vocal Energy Waveform Visualization */}
                  {alignResult?.mvWaveform && alignResult.mvWaveform.length > 0 && (
                    <div className="rounded-2xl bg-black/30 border border-white/10 p-3 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-white/65">
                        <span className="flex items-center gap-1.5 font-medium text-white/85">
                          <AudioLines
                            className="w-3.5 h-3.5"
                            style={{ color: activePalette.primary }}
                          />
                          MV 人声演唱能量波形图（点击任意处跳转试听）
                        </span>
                        <span className="font-mono-tabular text-white/50">
                          检出 {alignResult.vocalPhrases?.length || 0} 段人声乐句
                        </span>
                      </div>

                      <div
                        className="relative h-14 rounded-xl bg-black/40 border border-white/10 overflow-hidden cursor-pointer select-none"
                        onClick={(e) => {
                          if (!effectiveMvDur) return;
                          const rect = e.currentTarget.getBoundingClientRect();
                          const ratio = Math.max(
                            0,
                            Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))
                          );
                          handleSeekMvAndPlay(ratio * effectiveMvDur);
                        }}
                      >
                        {/* Detected vocal phrase shading bands */}
                        {effectiveMvDur > 0 &&
                          alignResult.vocalPhrases?.map((ph, idx) => {
                            const leftPct = (ph.startSec / effectiveMvDur) * 100;
                            const widthPct = Math.max(
                              0.4,
                              ((ph.endSec - ph.startSec) / effectiveMvDur) * 100
                            );
                            return (
                              <div
                                key={idx}
                                className="absolute inset-y-0 pointer-events-none"
                                style={{
                                  left: `${leftPct}%`,
                                  width: `${widthPct}%`,
                                  backgroundColor: `${activePalette.primary}18`,
                                }}
                              />
                            );
                          })}

                        {/* Waveform bars: total sound + isolated vocal score */}
                        <div className="absolute inset-0 flex items-end gap-[1px] px-1 py-1.5 pointer-events-none">
                          {alignResult.mvWaveform.map((pt, idx) => {
                            const totalH = Math.max(8, pt.level);
                            const vocalH = Math.max(4, pt.vocalLevel);
                            const isPast =
                              effectiveMvDur > 0 && pt.tSec <= mvCurrentTime;
                            return (
                              <div
                                key={idx}
                                className="flex-1 h-full flex items-end justify-center relative"
                              >
                                <div
                                  className="w-full rounded-t-sm"
                                  style={{
                                    height: `${totalH}%`,
                                    backgroundColor: isPast
                                      ? 'rgba(255,255,255,0.28)'
                                      : 'rgba(255,255,255,0.12)',
                                  }}
                                />
                                <div
                                  className="absolute bottom-0 inset-x-0 rounded-t-sm"
                                  style={{
                                    height: `${vocalH}%`,
                                    backgroundColor: isPast
                                      ? activePalette.primary
                                      : `${activePalette.primary}99`,
                                  }}
                                />
                              </div>
                            );
                          })}
                        </div>

                        {/* Aligned lyric line tick markers */}
                        {effectiveMvDur > 0 &&
                          editableLines.map((line, idx) => {
                            const mvT = Math.max(0, line.mvTimeSec + globalOffsetSec);
                            const leftPct = Math.max(
                              0,
                              Math.min(100, (mvT / effectiveMvDur) * 100)
                            );
                            const active = activePreviewLineIdx === idx;
                            return (
                              <div
                                key={line.index}
                                className="absolute top-0 w-[1.5px] pointer-events-none"
                                style={{
                                  left: `${leftPct}%`,
                                  height: active ? '100%' : '26%',
                                  backgroundColor: active
                                    ? '#ffffff'
                                    : 'rgba(255,255,255,0.45)',
                                }}
                              />
                            );
                          })}

                        {/* Playback needle */}
                        {effectiveMvDur > 0 && (
                          <div
                            className="absolute inset-y-0 w-[2px] bg-white shadow-[0_0_8px_rgba(255,255,255,0.85)] pointer-events-none"
                            style={{
                              left: `${Math.max(
                                0,
                                Math.min(100, (mvCurrentTime / effectiveMvDur) * 100)
                              )}%`,
                            }}
                          />
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-white/45">
                        <span>彩色柱 = MV 人声演唱频段 · 浅白底 = MV 全音轨响度 · 顶部刻度 = 歌词切入点</span>
                        {alignResult.vocalPhrases && alignResult.vocalPhrases.length > 0 && (
                          <span>
                            首次人声开口：{alignResult.vocalPhrases[0].onsetSec.toFixed(1)}s
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* 4. Alignment Result & Line-by-line Editor */}
            {alignResult && editableLines.length > 0 && (
              <section className="rounded-3xl bg-white/[0.045] backdrop-blur-xl border border-white/10 p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                      <CheckCircle2
                        className="w-4 h-4"
                        style={{ color: activePalette.primary }}
                      />
                      MV 声音歌词对齐结果（{editableLines.length} 句）
                    </h2>
                    <p className="text-[11px] text-white/60 mt-0.5">
                      引擎：{alignResult.providerName} · {alignResult.modelUsed}
                      {alignResult.usedAudioInput ? ' · 已听辨 MV 人声' : ''}
                      {alignResult.usedVisualFrames
                        ? ` · 辅助参考 ${alignResult.framesAnalyzedCount} 帧画面`
                        : ''}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleCopyLrc}
                      className="min-h-[34px] px-3 py-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-xs text-white/85 flex items-center gap-1.5 cursor-pointer"
                    >
                      <ClipboardCopy className="w-3.5 h-3.5" />
                      <span>复制 LRC</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleDownloadLrcFile}
                      className="min-h-[34px] px-3 py-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-xs text-white/85 flex items-center gap-1.5 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>导出 .lrc</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleApplyToTrack}
                      className="min-h-[36px] px-4 py-1.5 rounded-xl text-xs font-semibold text-white flex items-center gap-1.5 shadow-md cursor-pointer"
                      style={{
                        background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
                      }}
                    >
                      {appliedSuccess ? (
                        <Check className="w-3.5 h-3.5" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5" />
                      )}
                      <span>{appliedSuccess ? '已应用到歌曲' : '一键应用到歌曲'}</span>
                    </button>
                  </div>
                </div>

                {/* AI Summary & Intro/Outro Hint */}
                <div className="rounded-2xl bg-black/30 border border-white/10 p-3.5 space-y-2 text-xs text-white/80">
                  <p className="leading-relaxed">{alignResult.summary}</p>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-white/60 font-mono-tabular">
                    <span>MV 片头/前瞻结束点：{alignResult.introEndSec.toFixed(1)}s</span>
                    <span>MV 演唱结束点：{alignResult.outroStartSec.toFixed(1)}s</span>
                  </div>
                </div>

                {/* Timeline Mode & Global Offset Trim */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="rounded-2xl bg-black/25 border border-white/10 p-3 space-y-2">
                    <span className="text-[11px] text-white/60 block">应用时间轴基准</span>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => setTimelineMode('song')}
                        className={`py-1.5 px-2.5 rounded-xl text-[11px] font-medium border cursor-pointer ${
                          timelineMode === 'song'
                            ? 'bg-white/14 border-white/30 text-white'
                            : 'bg-black/20 border-white/10 text-white/60'
                        }`}
                      >
                        歌曲音轨基准
                      </button>
                      <button
                        type="button"
                        onClick={() => setTimelineMode('mv')}
                        className={`py-1.5 px-2.5 rounded-xl text-[11px] font-medium border cursor-pointer ${
                          timelineMode === 'mv'
                            ? 'bg-white/14 border-white/30 text-white'
                            : 'bg-black/20 border-white/10 text-white/60'
                        }`}
                      >
                        MV 原片时间基准
                      </button>
                    </div>
                    {timelineMode === 'song' && (
                      <label className="flex items-center gap-2 text-[11px] text-white/70 pt-0.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={syncMvTimelineOnApply}
                          onChange={(e) => setSyncMvTimelineOnApply(e.target.checked)}
                          className="accent-rose-400"
                        />
                        <span>应用时同步更新 MV 剧场前瞻/片尾参数</span>
                      </label>
                    )}
                  </div>

                  <div className="rounded-2xl bg-black/25 border border-white/10 p-3 space-y-2">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-white/60">整体偏移微调</span>
                      <div className="flex items-center gap-2">
                        <span className="font-mono-tabular text-white font-semibold">
                          {globalOffsetSec >= 0 ? '+' : ''}
                          {globalOffsetSec.toFixed(2)}s
                        </span>
                        {globalOffsetSec !== 0 && (
                          <button
                            type="button"
                            onClick={() => setGlobalOffsetSec(0)}
                            className="text-white/55 hover:text-white underline cursor-pointer"
                          >
                            归零
                          </button>
                        )}
                      </div>
                    </div>
                    <input
                      type="range"
                      min={-5}
                      max={5}
                      step={0.05}
                      value={globalOffsetSec}
                      onChange={(e) => {
                        setGlobalOffsetSec(Number(e.target.value));
                        setAppliedSuccess(false);
                      }}
                      className="w-full accent-rose-400 cursor-pointer"
                    />
                  </div>
                </div>

                {/* Line-by-line Interactive Table */}
                <div className="max-h-[400px] overflow-y-auto lumina-scroll rounded-2xl border border-white/10 bg-black/25 divide-y divide-white/[0.06]">
                  {editableLines.map((line, i) => {
                    const isActive = activePreviewLineIdx === i;
                    const displaySec = Math.max(
                      0,
                      (timelineMode === 'mv' ? line.mvTimeSec : line.songTimeSec) +
                        globalOffsetSec
                    );
                    const mvJumpSec = Math.max(0, line.mvTimeSec + globalOffsetSec);
                    return (
                      <div
                        key={line.index}
                        className={`px-3.5 py-2.5 flex items-center gap-3 transition-colors ${
                          isActive ? 'bg-white/10' : 'hover:bg-white/[0.04]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => handleSeekMvAndPlay(mvJumpSec)}
                          title="点击跳转到 MV 此处试听校验"
                          className="px-2 py-1 rounded-lg bg-white/[0.07] hover:bg-white/[0.16] text-[11px] font-mono-tabular text-white shrink-0 cursor-pointer flex items-center gap-1"
                        >
                          <Play className="w-2.5 h-2.5" />
                          <span>{formatLrcTag(displaySec)}</span>
                        </button>

                        <div
                          onClick={() => handleSeekMvAndPlay(mvJumpSec)}
                          className="flex-1 min-w-0 cursor-pointer"
                        >
                          <p
                            className={`text-xs font-medium truncate ${
                              isActive ? 'text-white' : 'text-white/85'
                            }`}
                          >
                            {line.text}
                          </p>
                          <div className="flex items-center gap-2 text-[10px] text-white/45 mt-0.5">
                            <span className="truncate">{line.cue}</span>
                            {line.translation && (
                              <span className="truncate text-white/55">
                                · {line.translation}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleNudgeLine(line.index, -0.2)}
                            className="px-1.5 py-1 rounded-md bg-white/[0.06] hover:bg-white/[0.15] text-[10px] font-mono-tabular text-white/75 cursor-pointer"
                            title="提前 0.2 秒"
                          >
                            -0.2s
                          </button>
                          <button
                            type="button"
                            onClick={() => handleNudgeLine(line.index, 0.2)}
                            className="px-1.5 py-1 rounded-md bg-white/[0.06] hover:bg-white/[0.15] text-[10px] font-mono-tabular text-white/75 cursor-pointer"
                            title="延后 0.2 秒"
                          >
                            +0.2s
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            )}
          </div>
        </div>
      )}

      {/* Online Lyrics Search Modal */}
      <LyricsSearchModal
        open={searchModalOpen}
        track={selectedTrack}
        palette={activePalette}
        onClose={() => setSearchModalOpen(false)}
        onApplyLyrics={(rawLrc) => {
          setLyricsText(rawLrc);
          setSearchModalOpen(false);
          showToast('已填入所选歌词，现在可点击开始听 MV 声音自动对准歌词');
        }}
      />
    </div>
  );
};
