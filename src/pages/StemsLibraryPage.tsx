import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Check,
  Disc3,
  Download,
  Headphones,
  History,
  Layers,
  ListChecks,
  Loader2,
  Mic2,
  Music2,
  Pause,
  Play,
  Search,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { formatStemRefineChips } from '../audio/musicLabMath';
import { useConfirmDialog } from '../context/ConfirmDialogContext';
import { useMusic } from '../context/MusicContext';
import { useTaskCenter } from '../context/TaskCenterContext';
import { getStemVersionRecord, getTrackStems } from '../services/storage';
import { TrackMetadata, TrackStemsMeta, TrackStemsRecord } from '../types/music';
import { formatFileSize, formatTime } from '../utils/constants';

type PreviewStemKind = 'vocal' | 'instrumental';

interface StemLibraryEntry {
  trackId: string;
  meta: TrackStemsMeta;
  versions: TrackStemsMeta[];
  track: TrackMetadata | null;
  title: string;
  artist: string;
  album: string;
  coverDataUrl?: string;
  totalSizeBytes: number;
}

function getBlobExt(blob: Blob): 'flac' | 'wav' {
  return blob.type.toLowerCase().includes('flac') ? 'flac' : 'wav';
}

function sanitizeFileBase(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_').trim() || 'track';
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function formatCreatedAt(ts: number): string {
  if (!ts) return '—';
  return new Date(ts).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function getEngineLabel(engine: TrackStemsMeta['engineUsed']): string {
  if (engine === 'server-onnx') return '服务端 ONNX';
  if (engine === 'local-webgpu') return '本地 WebGPU';
  return '本地 WASM';
}

function getVersionKey(meta: TrackStemsMeta): string {
  return (
    meta.versionId ||
    `sv-${meta.trackId}-${meta.createdAt || 0}-${(meta.modelId || 'mdx').replace(/[^a-zA-Z0-9_-]/g, '')}`
  );
}

export const StemsLibraryPage: React.FC = () => {
  const {
    tracks,
    stemMetas,
    stemVersionMetas,
    activePalette,
    importTrackAndStemsToPlayer,
    activateStemVersion,
    pauseMainPlayer,
    removeTrackStems,
    refreshStemMetas,
    setActivePage,
    showToast,
  } = useMusic();
  const { tasks } = useTaskCenter();
  const { confirmDanger } = useConfirmDialog();

  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'recent' | 'title' | 'size'>('recent');
  const [selectedVersionByTrack, setSelectedVersionByTrack] = useState<Record<string, string>>({});

  // Preview audio state (isolated HTMLAudioElement so main player state is untouched)
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urlsRef = useRef<{ cacheKey: string; vocalUrl: string; instUrl: string } | null>(null);
  const recordCacheRef = useRef<Map<string, TrackStemsRecord>>(new Map());

  const [loadingVersionKey, setLoadingVersionKey] = useState<string | null>(null);
  const [previewTrackId, setPreviewTrackId] = useState<string | null>(null);
  const [previewVersionKey, setPreviewVersionKey] = useState<string | null>(null);
  const [previewStem, setPreviewStem] = useState<PreviewStemKind>('vocal');
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewCurrentTime, setPreviewCurrentTime] = useState(0);
  const [previewDuration, setPreviewDuration] = useState(0);
  const [previewVolume, setPreviewVolume] = useState(0.9);
  const [previewMuted, setPreviewMuted] = useState(false);
  const [stemFormats, setStemFormats] = useState<Record<string, { vocal: string; inst: string }>>({});

  useEffect(() => {
    void refreshStemMetas();
  }, [refreshStemMetas]);

  const taskFallbackKey = useMemo(() => {
    const parts: string[] = [];
    for (const task of tasks) {
      if (task.category === 'stem_separation' && task.sourceTrackId) {
        parts.push(
          `${task.sourceTrackId}:${task.sourceTrackTitle || task.trackTitle || ''}:${task.sourceTrackArtist || ''}`
        );
      }
    }
    return parts.join('|');
  }, [tasks]);

  const taskMetaByTrack = useMemo(() => {
    const map = new Map<
      string,
      { title?: string; artist?: string; album?: string; cover?: string }
    >();
    for (const task of tasks) {
      if (task.category === 'stem_separation' && task.sourceTrackId) {
        if (!map.has(task.sourceTrackId)) {
          map.set(task.sourceTrackId, {
            title: task.sourceTrackTitle || task.trackTitle,
            artist: task.sourceTrackArtist,
            album: task.sourceTrackAlbum,
            cover: task.sourceTrackCoverUrl,
          });
        }
      }
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [taskFallbackKey]);

  const entries = useMemo<StemLibraryEntry[]>(() => {
    const trackMap = new Map(tracks.map((t) => [t.id, t]));
    const trackIds = new Set<string>([
      ...Object.keys(stemMetas),
      ...Object.keys(stemVersionMetas),
    ]);

    const result: StemLibraryEntry[] = [];
    for (const trackId of trackIds) {
      const activeMeta = stemMetas[trackId];
      const versions =
        stemVersionMetas[trackId] && stemVersionMetas[trackId].length > 0
          ? stemVersionMetas[trackId]
          : activeMeta
          ? [activeMeta]
          : [];
      if (versions.length === 0) continue;
      const primaryMeta = activeMeta || versions[0];
      const track = trackMap.get(trackId) || null;
      const fallback = taskMetaByTrack.get(trackId);
      const totalSizeBytes = versions.reduce(
        (sum, v) => sum + (v.vocalSizeBytes || 0) + (v.instrumentalSizeBytes || 0),
        0
      );

      result.push({
        trackId,
        meta: primaryMeta,
        versions,
        track,
        title: track?.title || fallback?.title || `已分离曲目 (${trackId.slice(0, 6)})`,
        artist: track?.artist || fallback?.artist || '未知艺术家',
        album: track?.album || fallback?.album || '',
        coverDataUrl: track?.coverDataUrl || fallback?.cover,
        totalSizeBytes,
      });
    }

    return result.sort((a, b) => {
      if (sortBy === 'title') return a.title.localeCompare(b.title, 'zh-CN');
      if (sortBy === 'size') return b.totalSizeBytes - a.totalSizeBytes;
      const maxA = Math.max(...a.versions.map((v) => v.createdAt || 0));
      const maxB = Math.max(...b.versions.map((v) => v.createdAt || 0));
      return maxB - maxA;
    });
  }, [stemMetas, stemVersionMetas, tracks, taskMetaByTrack, sortBy]);

  const totalStorageBytes = useMemo(
    () => entries.reduce((sum, e) => sum + e.totalSizeBytes, 0),
    [entries]
  );

  const totalVersionCount = useMemo(
    () => entries.reduce((sum, e) => sum + e.versions.length, 0),
    [entries]
  );

  const filteredEntries = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      (e) =>
        e.title.toLowerCase().includes(q) ||
        e.artist.toLowerCase().includes(q) ||
        e.album.toLowerCase().includes(q) ||
        e.versions.some((v) => (v.modelName || '').toLowerCase().includes(q))
    );
  }, [entries, searchQuery]);

  const activePreviewEntry = useMemo(
    () => entries.find((e) => e.trackId === previewTrackId) || null,
    [entries, previewTrackId]
  );

  const activePreviewVersion = useMemo(() => {
    if (!activePreviewEntry) return null;
    return (
      activePreviewEntry.versions.find((v) => getVersionKey(v) === previewVersionKey) ||
      activePreviewEntry.meta
    );
  }, [activePreviewEntry, previewVersionKey]);

  const revokePreviewUrls = useCallback(() => {
    if (urlsRef.current) {
      URL.revokeObjectURL(urlsRef.current.vocalUrl);
      URL.revokeObjectURL(urlsRef.current.instUrl);
      urlsRef.current = null;
    }
  }, []);

  const stopPreview = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.src = '';
    }
    revokePreviewUrls();
    setPreviewTrackId(null);
    setPreviewVersionKey(null);
    setPreviewPlaying(false);
    setPreviewCurrentTime(0);
    setPreviewDuration(0);
  }, [revokePreviewUrls]);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.src = '';
        audioRef.current = null;
      }
      revokePreviewUrls();
      recordCacheRef.current.clear();
    };
  }, [revokePreviewUrls]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = previewMuted ? 0 : previewVolume;
      audioRef.current.muted = previewMuted;
    }
  }, [previewVolume, previewMuted]);

  const getOrCreateAudio = useCallback(() => {
    if (audioRef.current) return audioRef.current;
    const audio = new Audio();
    audio.preload = 'auto';
    audio.volume = previewMuted ? 0 : previewVolume;
    audio.muted = previewMuted;
    let lastTimeEmitAt = 0;
    audio.ontimeupdate = () => {
      const now = performance.now();
      if (now - lastTimeEmitAt < 180) return;
      lastTimeEmitAt = now;
      setPreviewCurrentTime(audio.currentTime || 0);
    };
    audio.onloadedmetadata = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setPreviewDuration(audio.duration);
      }
    };
    audio.onended = () => {
      setPreviewPlaying(false);
    };
    audioRef.current = audio;
    return audio;
  }, [previewMuted, previewVolume]);

  const loadRecordForMeta = useCallback(
    async (meta: TrackStemsMeta): Promise<TrackStemsRecord | null> => {
      const key = getVersionKey(meta);
      const cached = recordCacheRef.current.get(key);
      if (cached) return cached;
      let rec: TrackStemsRecord | undefined;
      if (meta.versionId) {
        rec = await getStemVersionRecord(meta.versionId);
      }
      if (!rec) {
        rec = await getTrackStems(meta.trackId);
      }
      if (!rec) return null;
      recordCacheRef.current.clear();
      recordCacheRef.current.set(key, rec);
      setStemFormats((prev) => ({
        ...prev,
        [key]: {
          vocal: getBlobExt(rec!.vocalBlob).toUpperCase(),
          inst: getBlobExt(rec!.instrumentalBlob).toUpperCase(),
        },
      }));
      return rec;
    },
    []
  );

  const getSelectedVersionForEntry = useCallback(
    (entry: StemLibraryEntry): TrackStemsMeta => {
      const chosenKey = selectedVersionByTrack[entry.trackId];
      if (chosenKey) {
        const hit = entry.versions.find((v) => getVersionKey(v) === chosenKey);
        if (hit) return hit;
      }
      return entry.meta;
    },
    [selectedVersionByTrack]
  );

  const handleTogglePreview = useCallback(
    async (entry: StemLibraryEntry, stem: PreviewStemKind, targetVersion?: TrackStemsMeta) => {
      const ver = targetVersion || getSelectedVersionForEntry(entry);
      const verKey = getVersionKey(ver);
      setSelectedVersionByTrack((prev) => ({ ...prev, [entry.trackId]: verKey }));
      const audio = getOrCreateAudio();

      if (
        previewVersionKey === verKey &&
        previewStem === stem &&
        urlsRef.current?.cacheKey === verKey
      ) {
        if (!audio.paused) {
          audio.pause();
          setPreviewPlaying(false);
        } else {
          pauseMainPlayer();
          try {
            await audio.play();
            setPreviewPlaying(true);
          } catch {
            showToast('无法播放试听音轨，请检查浏览器音频权限');
          }
        }
        return;
      }

      if (previewVersionKey === verKey && urlsRef.current?.cacheKey === verKey) {
        const resumeTime = audio.currentTime || 0;
        const wasPlaying = !audio.paused;
        const targetUrl =
          stem === 'vocal' ? urlsRef.current.vocalUrl : urlsRef.current.instUrl;
        audio.src = targetUrl;
        audio.currentTime = resumeTime;
        setPreviewStem(stem);
        const onCanPlay = () => {
          audio.removeEventListener('loadedmetadata', onCanPlay);
          if (Math.abs(audio.currentTime - resumeTime) > 0.15) {
            try {
              audio.currentTime = resumeTime;
            } catch {
              // ignore seek race
            }
          }
        };
        audio.addEventListener('loadedmetadata', onCanPlay);
        if (wasPlaying || !previewPlaying) {
          pauseMainPlayer();
          try {
            await audio.play();
            setPreviewPlaying(true);
          } catch {
            setPreviewPlaying(false);
          }
        }
        return;
      }

      setLoadingVersionKey(verKey);
      try {
        const rec = await loadRecordForMeta(ver);
        if (!rec) {
          showToast('未在本地缓存中找到该版本的分离音轨');
          void refreshStemMetas();
          return;
        }
        pauseMainPlayer();
        revokePreviewUrls();
        const vocalUrl = URL.createObjectURL(rec.vocalBlob);
        const instUrl = URL.createObjectURL(rec.instrumentalBlob);
        urlsRef.current = { cacheKey: verKey, vocalUrl, instUrl };

        audio.src = stem === 'vocal' ? vocalUrl : instUrl;
        audio.currentTime = 0;
        setPreviewTrackId(entry.trackId);
        setPreviewVersionKey(verKey);
        setPreviewStem(stem);
        setPreviewCurrentTime(0);
        setPreviewDuration(rec.duration || ver.duration || 0);
        await audio.play();
        setPreviewPlaying(true);
      } catch {
        showToast('试听加载失败，请重试');
        setPreviewPlaying(false);
      } finally {
        setLoadingVersionKey(null);
      }
    },
    [
      getOrCreateAudio,
      getSelectedVersionForEntry,
      loadRecordForMeta,
      pauseMainPlayer,
      previewPlaying,
      previewStem,
      previewVersionKey,
      refreshStemMetas,
      revokePreviewUrls,
      showToast,
    ]
  );

  const handleTogglePlayPauseCurrent = useCallback(async () => {
    const audio = audioRef.current;
    if (!audio || !previewTrackId) return;
    if (!audio.paused) {
      audio.pause();
      setPreviewPlaying(false);
    } else {
      pauseMainPlayer();
      try {
        await audio.play();
        setPreviewPlaying(true);
      } catch {
        showToast('无法继续播放试听音轨');
      }
    }
  }, [pauseMainPlayer, previewTrackId, showToast]);

  const handleSeek = useCallback((nextTime: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = nextTime;
    setPreviewCurrentTime(nextTime);
  }, []);

  const handleDownloadStem = useCallback(
    async (entry: StemLibraryEntry, stem: PreviewStemKind, targetVersion?: TrackStemsMeta) => {
      const ver = targetVersion || getSelectedVersionForEntry(entry);
      const rec = await loadRecordForMeta(ver);
      if (!rec) {
        showToast('未找到分离音轨缓存文件');
        return;
      }
      const blob = stem === 'vocal' ? rec.vocalBlob : rec.instrumentalBlob;
      const ext = getBlobExt(blob);
      const label = stem === 'vocal' ? 'Vocal' : 'Instrumental';
      const modelTag = sanitizeFileBase(ver.modelId || 'mdx');
      triggerBlobDownload(
        blob,
        `${sanitizeFileBase(entry.title)}-${modelTag}-${label}.${ext}`
      );
      showToast(
        `已开始下载「${entry.title}」(${ver.modelName}) ${stem === 'vocal' ? '纯人声' : '纯伴奏'}`
      );
    },
    [getSelectedVersionForEntry, loadRecordForMeta, showToast]
  );

  const handleDeleteAllStemsForTrack = useCallback(
    async (entry: StemLibraryEntry) => {
      const ok = await confirmDanger({
        title: '删除该歌曲全部分离记录',
        message: `确定要删除「${entry.title}」保存的全部 ${entry.versions.length} 份分离音轨吗？`,
        detail: `删除后将释放 ${formatFileSize(entry.totalSizeBytes)} 本地存储空间；如只想删某个模型版本，可点击记录右侧的单个删除图标。`,
        confirmLabel: '确认全部删除',
      });
      if (!ok) return;
      if (previewTrackId === entry.trackId) {
        stopPreview();
      }
      for (const v of entry.versions) {
        recordCacheRef.current.delete(getVersionKey(v));
      }
      await removeTrackStems(entry.trackId);
      showToast(`已删除「${entry.title}」的全部 ${entry.versions.length} 份分离记录`);
    },
    [confirmDanger, previewTrackId, removeTrackStems, showToast, stopPreview]
  );

  const handleDeleteSingleVersion = useCallback(
    async (entry: StemLibraryEntry, ver: TrackStemsMeta) => {
      const verKey = getVersionKey(ver);
      const ok = await confirmDanger({
        title: '删除该条分离版本',
        message: `确定要删除「${entry.title}」的「${ver.modelName}」(${formatCreatedAt(ver.createdAt)}) 这条记录吗？`,
        detail: '其他模型分离记录和原始歌曲将完整保留。',
        confirmLabel: '确认删除该版本',
      });
      if (!ok) return;
      if (previewVersionKey === verKey) {
        stopPreview();
      }
      recordCacheRef.current.delete(verKey);
      await removeTrackStems(entry.trackId, ver.versionId || verKey);
    },
    [confirmDanger, previewVersionKey, removeTrackStems, stopPreview]
  );

  return (
    <div
      className={`min-h-full px-4 sm:px-6 lg:px-10 py-6 space-y-6 ${
        activePreviewEntry ? 'pb-44 md:pb-36' : 'pb-24 md:pb-12'
      }`}
    >
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold text-white flex items-center gap-2.5">
            <Layers className="w-7 h-7 shrink-0" style={{ color: activePalette.primary }} />
            <span>人声与伴奏库</span>
          </h1>
          <p className="text-sm text-white/60 mt-1">
            永久保留同一首歌的不同模型与参数分离记录，随时对比参数、切换主播放器版本、试听或下载
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="px-3.5 py-2 rounded-2xl bg-white/[0.06] border border-white/10 text-white/80 font-mono-tabular">
            已分离 <span className="text-white font-semibold">{entries.length}</span> 首 ·{' '}
            <span className="text-white font-semibold">{totalVersionCount}</span> 份记录 · 共{' '}
            <span className="text-white font-semibold">{formatFileSize(totalStorageBytes)}</span>
          </div>
          <button
            type="button"
            onClick={() => setActivePage('ai')}
            className="min-h-[38px] px-3.5 py-2 rounded-2xl text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            style={{
              background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
            }}
          >
            <Bot className="w-3.5 h-3.5" />
            <span>去分离新歌曲</span>
          </button>
        </div>
      </div>

      {/* Search & Sort Controls */}
      {entries.length > 0 && (
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-white/40 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索已分离的歌名、歌手、专辑或模型…"
              className="w-full h-11 pl-10 pr-4 rounded-2xl bg-white/[0.06] border border-white/12 text-sm text-white placeholder:text-white/38 outline-none focus:border-white/30"
            />
          </div>

          <div className="flex items-center gap-1.5 bg-white/[0.05] border border-white/10 rounded-2xl p-1 shrink-0">
            {(
              [
                { id: 'recent', label: '最新分离' },
                { id: 'title', label: '歌名' },
                { id: 'size', label: '体积' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setSortBy(opt.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-medium cursor-pointer transition-colors whitespace-nowrap ${
                  sortBy === opt.id
                    ? 'bg-white/15 text-white'
                    : 'text-white/55 hover:text-white/85'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Empty State */}
      {entries.length === 0 ? (
        <div className="rounded-3xl bg-white/[0.055] border border-white/10 p-10 sm:p-14 text-center space-y-4">
          <div className="w-16 h-16 rounded-2xl mx-auto bg-white/[0.06] border border-white/12 flex items-center justify-center">
            <Layers className="w-8 h-8 text-white/45" />
          </div>
          <div className="space-y-1.5 max-w-md mx-auto">
            <h2 className="text-lg font-semibold text-white">还没有已分离的人声与伴奏</h2>
            <p className="text-xs sm:text-sm text-white/55 leading-relaxed">
              在「AI 智能中心」发起人声与伴奏分离并完成后，成品音轨与模型参数会自动保留在这里，即使再次分离同一首歌也不会覆盖历史版本。
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={() => setActivePage('ai')}
              className="min-h-[42px] px-5 py-2.5 rounded-2xl text-xs font-semibold text-white flex items-center gap-2 cursor-pointer"
              style={{
                background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
              }}
            >
              <Bot className="w-4 h-4" />
              <span>前往 AI 智能中心分离歌曲</span>
            </button>
            <button
              type="button"
              onClick={() => setActivePage('tasks')}
              className="min-h-[42px] px-4 py-2.5 rounded-2xl bg-white/[0.08] hover:bg-white/[0.14] border border-white/12 text-xs text-white/85 flex items-center gap-1.5 cursor-pointer"
            >
              <ListChecks className="w-4 h-4" />
              <span>查看任务进度</span>
            </button>
          </div>
        </div>
      ) : filteredEntries.length === 0 ? (
        <div className="rounded-3xl bg-white/[0.045] border border-white/10 p-10 text-center text-sm text-white/55">
          未找到与「{searchQuery}」匹配的已分离歌曲
        </div>
      ) : (
        <div className="space-y-4">
          {filteredEntries.map((entry) => {
            const selectedVer = getSelectedVersionForEntry(entry);
            const selectedVerKey = getVersionKey(selectedVer);
            const isActiveTrack = previewTrackId === entry.trackId;
            const isSelectedVerPreviewing = previewVersionKey === selectedVerKey;
            const isVocalPlaying =
              isSelectedVerPreviewing && previewStem === 'vocal' && previewPlaying;
            const isInstPlaying =
              isSelectedVerPreviewing && previewStem === 'instrumental' && previewPlaying;
            const isLoadingSelected = loadingVersionKey === selectedVerKey;
            const fmtInfo = stemFormats[selectedVerKey];

            return (
              <article
                key={entry.trackId}
                className={`rounded-3xl border p-4 sm:p-5 transition-colors space-y-4 ${
                  isActiveTrack
                    ? 'bg-[#1a0d1c]/82 border-white/25 shadow-lg'
                    : 'bg-[#140a16]/62 hover:bg-[#1a0d1c]/74 border-white/10'
                }`}
              >
                <div className="flex flex-col lg:flex-row lg:items-center gap-4">
                  {/* Cover & Song Metadata */}
                  <div className="flex items-center gap-3.5 min-w-0 flex-1">
                    <div className="w-16 h-16 sm:w-18 sm:h-18 rounded-2xl overflow-hidden shrink-0 bg-gradient-to-br from-rose-900/50 via-purple-900/50 to-black/70 border border-white/12 flex items-center justify-center relative">
                      {entry.coverDataUrl ? (
                        <img
                          src={entry.coverDataUrl}
                          alt={entry.title}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Disc3 className="w-7 h-7 text-white/45" />
                      )}
                      {isActiveTrack && previewPlaying && (
                        <div className="absolute inset-0 bg-black/40 flex items-center justify-center">
                          <Volume2 className="w-5 h-5 text-white animate-pulse" />
                        </div>
                      )}
                    </div>

                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-semibold text-white truncate">
                          {entry.title}
                        </h3>
                        <span className="text-[11px] px-2 py-0.5 rounded-md bg-white/[0.08] border border-white/12 text-white/80 font-mono-tabular whitespace-nowrap">
                          {entry.versions.length} 份分离记录
                        </span>
                        {!entry.track && (
                          <span className="text-[11px] px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-400/25 text-amber-200 whitespace-nowrap">
                            仅保留分离音轨
                          </span>
                        )}
                      </div>

                      <p className="text-xs sm:text-sm text-white/65 truncate">
                        {entry.artist}
                        {entry.album ? ` · ${entry.album}` : ''}
                      </p>

                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-white/50 font-mono-tabular">
                        <span>{formatTime(selectedVer.duration || entry.track?.duration || 0)}</span>
                        <span aria-hidden="true">·</span>
                        <span>当前选中：{selectedVer.modelName}</span>
                        <span aria-hidden="true">·</span>
                        <span>{getEngineLabel(selectedVer.engineUsed)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{formatCreatedAt(selectedVer.createdAt)}</span>
                      </div>
                    </div>
                  </div>

                  {/* Quick Actions */}
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {entry.track && (
                      <button
                        type="button"
                        onClick={() =>
                          void importTrackAndStemsToPlayer(entry.trackId, selectedVer.versionId)
                        }
                        className="min-h-[38px] px-3.5 py-2 rounded-xl text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                        style={{
                          background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
                        }}
                      >
                        <Headphones className="w-3.5 h-3.5" />
                        <span>载入播放器</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => void handleDeleteAllStemsForTrack(entry)}
                      title="删除该歌曲的全部分离音轨缓存（原曲保留）"
                      className="min-h-[38px] px-3 py-2 rounded-xl bg-white/[0.06] hover:bg-rose-500/20 border border-white/10 text-xs text-white/65 hover:text-rose-200 flex items-center gap-1 cursor-pointer whitespace-nowrap"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>清空全部</span>
                    </button>
                  </div>
                </div>

                {/* Vocal & Instrumental Dual Cards for Selected Version */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                  <div className="rounded-2xl bg-gradient-to-br from-fuchsia-500/[0.12] to-transparent border border-fuchsia-400/25 p-3.5 flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Mic2 className="w-4 h-4 text-fuchsia-300 shrink-0" />
                      <div className="min-w-0">
                        <p className="text-xs sm:text-sm font-semibold text-white">纯人声 (Vocal)</p>
                        <p className="text-[11px] font-mono-tabular text-fuchsia-200/75">
                          {formatFileSize(selectedVer.vocalSizeBytes)}
                          {fmtInfo?.vocal ? ` · ${fmtInfo.vocal}` : ''}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={isLoadingSelected}
                        onClick={() => void handleTogglePreview(entry, 'vocal', selectedVer)}
                        className={`min-h-[36px] px-3 py-1.5 rounded-xl border text-xs font-medium text-white flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-50 ${
                          isVocalPlaying
                            ? 'bg-fuchsia-500/55 border-fuchsia-300/70 shadow-md'
                            : 'bg-fuchsia-500/25 hover:bg-fuchsia-500/38 border-fuchsia-400/35'
                        }`}
                      >
                        {isLoadingSelected && previewStem === 'vocal' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : isVocalPlaying ? (
                          <Pause className="w-3.5 h-3.5" fill="currentColor" />
                        ) : (
                          <Play className="w-3.5 h-3.5" fill="currentColor" />
                        )}
                        <span>{isVocalPlaying ? '暂停人声' : '试听人声'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleDownloadStem(entry, 'vocal', selectedVer)}
                        title="下载纯人声音轨"
                        aria-label="下载纯人声"
                        className="min-h-[36px] px-2.5 py-1.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] border border-white/12 text-xs text-white flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">下载</span>
                      </button>
                    </div>
                  </div>

                  <div className="rounded-2xl bg-gradient-to-br from-indigo-500/[0.14] to-transparent border border-indigo-400/25 p-3.5 flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Music2 className="w-4 h-4 text-indigo-300 shrink-0" />
                      <div className="min-w-0">
                        <p className="text-xs sm:text-sm font-semibold text-white">纯伴奏 (Instrumental)</p>
                        <p className="text-[11px] font-mono-tabular text-indigo-200/75">
                          {formatFileSize(selectedVer.instrumentalSizeBytes)}
                          {fmtInfo?.inst ? ` · ${fmtInfo.inst}` : ''}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={isLoadingSelected}
                        onClick={() => void handleTogglePreview(entry, 'instrumental', selectedVer)}
                        className={`min-h-[36px] px-3 py-1.5 rounded-xl border text-xs font-medium text-white flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-50 ${
                          isInstPlaying
                            ? 'bg-indigo-500/55 border-indigo-300/70 shadow-md'
                            : 'bg-indigo-500/25 hover:bg-indigo-500/38 border-indigo-400/35'
                        }`}
                      >
                        {isLoadingSelected && previewStem === 'instrumental' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : isInstPlaying ? (
                          <Pause className="w-3.5 h-3.5" fill="currentColor" />
                        ) : (
                          <Play className="w-3.5 h-3.5" fill="currentColor" />
                        )}
                        <span>{isInstPlaying ? '暂停伴奏' : '试听伴奏'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => void handleDownloadStem(entry, 'instrumental', selectedVer)}
                        title="下载纯伴奏音轨"
                        aria-label="下载纯伴奏"
                        className="min-h-[36px] px-2.5 py-1.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] border border-white/12 text-xs text-white flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">下载</span>
                      </button>
                    </div>
                  </div>
                </div>

                {/* All Preserved Versions & Model Parameters for This Song */}
                <div className="pt-2 border-t border-white/8 space-y-2">
                  <div className="flex items-center gap-1.5 text-[11px] text-white/65">
                    <History className="w-3.5 h-3.5 text-fuchsia-300 shrink-0" />
                    <span>分离历史记录与完整声学参数（点击版本可试听、下载或设为主播放器版本）：</span>
                  </div>
                  <div className="space-y-2">
                    {entry.versions.map((ver) => {
                      const vKey = getVersionKey(ver);
                      const isMainActive = getVersionKey(entry.meta) === vKey;
                      const isSelected = selectedVerKey === vKey;
                      const chips = formatStemRefineChips(ver);

                      return (
                        <div
                          key={vKey}
                          onClick={() =>
                            setSelectedVersionByTrack((prev) => ({
                              ...prev,
                              [entry.trackId]: vKey,
                            }))
                          }
                          className={`rounded-2xl p-3 border transition-colors space-y-2 cursor-pointer ${
                            isSelected
                              ? 'bg-white/[0.07] border-fuchsia-400/45'
                              : 'bg-black/25 hover:bg-white/[0.04] border-white/10'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="min-w-0 space-y-0.5">
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                <span className="font-semibold text-white">{ver.modelName}</span>
                                {isMainActive && (
                                  <span className="px-1.5 py-0.5 rounded bg-fuchsia-500/25 border border-fuchsia-300/40 text-[10px] text-fuchsia-100 font-medium">
                                    主播放器启用中
                                  </span>
                                )}
                                <span className="text-[11px] font-mono-tabular text-white/50">
                                  {formatCreatedAt(ver.createdAt)}
                                </span>
                              </div>
                              <p className="text-[11px] font-mono-tabular text-white/55">
                                {getEngineLabel(ver.engineUsed)} · 人声{' '}
                                {formatFileSize(ver.vocalSizeBytes)} · 伴奏{' '}
                                {formatFileSize(ver.instrumentalSizeBytes)}
                              </p>
                            </div>

                            <div
                              className="flex flex-wrap items-center gap-1.5 shrink-0"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                onClick={() => void handleTogglePreview(entry, 'vocal', ver)}
                                className="px-2.5 py-1.5 rounded-lg bg-white/8 hover:bg-white/14 border border-white/12 text-[11px] text-white cursor-pointer whitespace-nowrap"
                              >
                                试听此版本
                              </button>
                              {!isMainActive && ver.versionId && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    void activateStemVersion(entry.trackId, ver.versionId!)
                                  }
                                  className="px-2.5 py-1.5 rounded-lg bg-fuchsia-500/25 hover:bg-fuchsia-500/40 border border-fuchsia-400/35 text-[11px] text-white flex items-center gap-1 cursor-pointer whitespace-nowrap"
                                >
                                  <Check className="w-3 h-3" />
                                  <span>设为主播放器版本</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => void handleDeleteSingleVersion(entry, ver)}
                                title="仅删除该版本记录"
                                className="px-2 py-1.5 rounded-lg bg-white/[0.05] hover:bg-rose-500/25 border border-white/10 text-[11px] text-white/65 hover:text-rose-100 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          {chips.length > 0 && (
                            <div className="flex flex-wrap gap-1.5">
                              {chips.map((chip) => (
                                <span
                                  key={chip.label}
                                  className="px-2 py-0.5 rounded-md bg-black/35 border border-white/10 text-[10px] font-mono-tabular text-white/75"
                                >
                                  {chip.label}：{chip.value}
                                </span>
                              ))}
                            </div>
                          )}

                          {ver.aiAdvisorSummary && (
                            <p className="text-[11px] text-fuchsia-200/80 leading-relaxed">
                              AI 声学协同策略：{ver.aiAdvisorSummary}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Docked Inline Preview Bar */}
      {activePreviewEntry && (
        <div className="fixed bottom-14 md:bottom-4 left-2 right-2 md:left-24 lg:left-64 md:right-6 z-30 rounded-2xl bg-[#160812]/94 backdrop-blur-lg border border-white/18 shadow-2xl px-3.5 sm:px-4 py-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0 flex-1">
              <div className="w-10 h-10 rounded-xl overflow-hidden shrink-0 bg-white/10 flex items-center justify-center">
                {activePreviewEntry.coverDataUrl ? (
                  <img
                    src={activePreviewEntry.coverDataUrl}
                    alt={activePreviewEntry.title}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <Disc3 className="w-5 h-5 text-white/50" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs sm:text-sm font-semibold text-white truncate">
                  {activePreviewEntry.title}
                  {activePreviewVersion ? ` · ${activePreviewVersion.modelName}` : ''}
                </p>
                <p className="text-[11px] text-white/60 truncate">
                  正在试听：{previewStem === 'vocal' ? '纯人声 (Vocal)' : '纯伴奏 (Instrumental)'} ·{' '}
                  {activePreviewEntry.artist}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1 bg-white/[0.07] border border-white/12 rounded-xl p-1 shrink-0">
              <button
                type="button"
                onClick={() =>
                  void handleTogglePreview(
                    activePreviewEntry,
                    'vocal',
                    activePreviewVersion || undefined
                  )
                }
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors ${
                  previewStem === 'vocal'
                    ? 'bg-fuchsia-500/45 text-white'
                    : 'text-white/60 hover:text-white'
                }`}
              >
                <Mic2 className="w-3 h-3" />
                <span>纯人声</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  void handleTogglePreview(
                    activePreviewEntry,
                    'instrumental',
                    activePreviewVersion || undefined
                  )
                }
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium flex items-center gap-1 cursor-pointer whitespace-nowrap transition-colors ${
                  previewStem === 'instrumental'
                    ? 'bg-indigo-500/45 text-white'
                    : 'text-white/60 hover:text-white'
                }`}
              >
                <Music2 className="w-3 h-3" />
                <span>纯伴奏</span>
              </button>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void handleTogglePlayPauseCurrent()}
                aria-label={previewPlaying ? '暂停试听' : '继续试听'}
                className="w-9 h-9 rounded-full flex items-center justify-center text-white cursor-pointer"
                style={{ backgroundColor: activePalette.primary }}
              >
                {previewPlaying ? (
                  <Pause className="w-4 h-4" fill="currentColor" />
                ) : (
                  <Play className="w-4 h-4 ml-0.5" fill="currentColor" />
                )}
              </button>

              <div className="hidden sm:flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setPreviewMuted((m) => !m)}
                  aria-label={previewMuted ? '取消静音' : '静音'}
                  className="text-white/65 hover:text-white cursor-pointer"
                >
                  {previewMuted || previewVolume <= 0.01 ? (
                    <VolumeX className="w-4 h-4" />
                  ) : (
                    <Volume2 className="w-4 h-4" />
                  )}
                </button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={previewMuted ? 0 : previewVolume}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setPreviewVolume(v);
                    if (v > 0 && previewMuted) setPreviewMuted(false);
                  }}
                  aria-label="试听音量"
                  className="w-20 accent-pink-400 cursor-pointer"
                />
              </div>

              <button
                type="button"
                onClick={stopPreview}
                aria-label="关闭试听条"
                className="w-8 h-8 rounded-lg hover:bg-white/10 flex items-center justify-center text-white/55 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2.5 text-[11px] font-mono-tabular text-white/60">
            <span className="w-10 text-right shrink-0">{formatTime(previewCurrentTime)}</span>
            <input
              type="range"
              min={0}
              max={Math.max(1, previewDuration)}
              step={0.1}
              value={Math.min(previewCurrentTime, Math.max(1, previewDuration))}
              onChange={(e) => handleSeek(Number(e.target.value))}
              aria-label="试听进度条"
              className="flex-1 h-1.5 accent-pink-400 cursor-pointer"
            />
            <span className="w-10 shrink-0">{formatTime(previewDuration)}</span>
          </div>
        </div>
      )}
    </div>
  );
};
