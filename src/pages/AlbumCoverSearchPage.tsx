import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Disc3,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  Music,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { useMusic } from '../context/MusicContext';
import { AlbumCoverCandidate } from '../types/music';

const SOURCE_FILTERS = [
  '全部来源',
  'iTunes 高清库',
  '网易云专辑库',
  'QQ 音乐专辑库',
  'Deezer 专辑库',
  'MusicBrainz 典藏库',
  '酷我专辑库',
  '网页高清图搜',
] as const;

export const AlbumCoverSearchPage: React.FC = () => {
  const {
    tracks,
    currentTrack,
    activePalette,
    updateTrackCoverFromDataUrl,
    setActivePage,
    showToast,
  } = useMusic();

  const [selectedTrackId, setSelectedTrackId] = useState<string>(
    currentTrack?.id || tracks[0]?.id || ''
  );
  const [query, setQuery] = useState('');
  const [activeSource, setActiveSource] = useState<(typeof SOURCE_FILTERS)[number]>('全部来源');
  const [onlyHighRes, setOnlyHighRes] = useState(false);
  const [candidates, setCandidates] = useState<AlbumCoverCandidate[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [hasSearched, setHasSearched] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [previewCover, setPreviewCover] = useState<AlbumCoverCandidate | null>(null);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [appliedCoverMap, setAppliedCoverMap] = useState<Record<string, string>>({});
  const [failedImageIds, setFailedImageIds] = useState<Set<string>>(new Set());

  const lastAutoSearchedKeyRef = useRef<string>('');

  // Keep selected track synced with currentTrack when user hasn't picked a deleted track
  useEffect(() => {
    if (currentTrack?.id && !selectedTrackId) {
      setSelectedTrackId(currentTrack.id);
    } else if (selectedTrackId && !tracks.some((t) => t.id === selectedTrackId)) {
      setSelectedTrackId(currentTrack?.id || tracks[0]?.id || '');
    }
  }, [currentTrack?.id, selectedTrackId, tracks]);

  const targetTrack = useMemo(
    () => tracks.find((t) => t.id === selectedTrackId) || currentTrack || null,
    [tracks, selectedTrackId, currentTrack]
  );

  const runSearch = useCallback(
    async (rawQuery: string, trackCtx = targetTrack) => {
      const trimmed = rawQuery.trim();
      if (!trimmed) {
        setErrorMsg('请输入专辑名、歌曲名称或歌手进行搜索');
        return;
      }

      setIsSearching(true);
      setHasSearched(true);
      setErrorMsg(null);
      setFailedImageIds(new Set());

      try {
        const params = new URLSearchParams({ q: trimmed });
        if (trackCtx?.title) params.set('title', trackCtx.title);
        if (trackCtx?.artist && trackCtx.artist !== '未知歌手') {
          params.set('artist', trackCtx.artist);
        }
        if (trackCtx?.album && trackCtx.album !== '未知专辑') {
          params.set('album', trackCtx.album);
        }

        const res = await fetch(`/api/album-cover?${params.toString()}`);
        const data = (await res.json()) as {
          ok?: boolean;
          candidates?: AlbumCoverCandidate[];
          error?: string;
        };

        if (!res.ok) {
          throw new Error(data.error || '专辑封面搜索失败');
        }

        const list = Array.isArray(data.candidates) ? data.candidates : [];
        setCandidates(list);
        if (list.length === 0) {
          setErrorMsg('未检索到匹配的专辑封面，建议尝试仅搜索歌名或专辑名');
        }
      } catch (err) {
        setCandidates([]);
        setErrorMsg(err instanceof Error ? err.message : '专辑封面搜索服务暂时不可用');
      } finally {
        setIsSearching(false);
      }
    },
    [targetTrack]
  );

  // Auto-populate and search whenever the user selects a new song / opens with a playing song
  useEffect(() => {
    if (!targetTrack) return;
    const key = `${targetTrack.id}:${targetTrack.title}:${targetTrack.artist}:${targetTrack.album}`;
    if (lastAutoSearchedKeyRef.current === key) return;
    lastAutoSearchedKeyRef.current = key;

    const cleanArtist =
      targetTrack.artist && targetTrack.artist !== '未知歌手' ? targetTrack.artist : '';
    const defaultQuery = `${targetTrack.title}${cleanArtist ? ` ${cleanArtist}` : ''}`.trim();
    setQuery(defaultQuery);
    setActiveSource('全部来源');
    if (defaultQuery) {
      void runSearch(defaultQuery, targetTrack);
    }
  }, [targetTrack, runSearch]);

  const isHighResCover = (c: AlbumCoverCandidate) =>
    Boolean(c.resolution && /(1400|1200|1000|3000|2000)/.test(c.resolution));

  const filteredCandidates = useMemo(() => {
    return candidates.filter((c) => {
      if (failedImageIds.has(c.id)) return false;
      if (onlyHighRes && !isHighResCover(c)) return false;
      if (activeSource === '全部来源') return true;
      return c.source === activeSource;
    });
  }, [candidates, activeSource, failedImageIds, onlyHighRes]);

  const sourceCounts = useMemo(() => {
    const counts: Record<string, number> = { 全部来源: 0 };
    for (const c of candidates) {
      if (failedImageIds.has(c.id)) continue;
      if (onlyHighRes && !isHighResCover(c)) continue;
      counts['全部来源']++;
      counts[c.source] = (counts[c.source] || 0) + 1;
    }
    return counts;
  }, [candidates, failedImageIds, onlyHighRes]);

  const handleApplyCover = async (cover: AlbumCoverCandidate) => {
    if (!targetTrack) {
      showToast('请先在音乐库导入或选择一首歌曲，再更换专辑封面');
      return;
    }
    if (applyingId) return;
    setApplyingId(cover.id);

    try {
      const res = await fetch(
        `/api/album-cover?mode=download&url=${encodeURIComponent(cover.url)}`
      );
      const data = (await res.json()) as {
        ok?: boolean;
        downloadedDataUrl?: string;
        error?: string;
      };

      if (!res.ok || !data.ok || !data.downloadedDataUrl) {
        // Retry once with thumbUrl in case full-res URL was blocked or too large
        if (cover.thumbUrl && cover.thumbUrl !== cover.url) {
          const fallbackRes = await fetch(
            `/api/album-cover?mode=download&url=${encodeURIComponent(cover.thumbUrl)}`
          );
          const fallbackData = (await fallbackRes.json()) as {
            ok?: boolean;
            downloadedDataUrl?: string;
            error?: string;
          };
          if (fallbackRes.ok && fallbackData.ok && fallbackData.downloadedDataUrl) {
            await updateTrackCoverFromDataUrl(targetTrack.id, fallbackData.downloadedDataUrl);
            setAppliedCoverMap((prev) => ({ ...prev, [targetTrack.id]: cover.id }));
            setPreviewCover(null);
            return;
          }
        }
        throw new Error(data.error || '下载该专辑封面失败，请尝试其他封面');
      }

      await updateTrackCoverFromDataUrl(targetTrack.id, data.downloadedDataUrl);
      setAppliedCoverMap((prev) => ({ ...prev, [targetTrack.id]: cover.id }));
      setPreviewCover(null);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '更换专辑封面失败');
    } finally {
      setApplyingId(null);
    }
  };

  const quickChips = useMemo(() => {
    if (!targetTrack) return [];
    const list: { label: string; value: string }[] = [];
    const cleanArtist =
      targetTrack.artist && targetTrack.artist !== '未知歌手' ? targetTrack.artist : '';
    const cleanAlbum =
      targetTrack.album && targetTrack.album !== '未知专辑' ? targetTrack.album : '';

    if (targetTrack.title && cleanArtist) {
      list.push({ label: '歌名 + 歌手', value: `${targetTrack.title} ${cleanArtist}` });
    }
    if (cleanAlbum && cleanArtist) {
      list.push({ label: '专辑 + 歌手', value: `${cleanAlbum} ${cleanArtist}` });
    }
    if (cleanAlbum) {
      list.push({ label: '仅专辑名', value: cleanAlbum });
    }
    if (targetTrack.title) {
      list.push({ label: '仅歌名', value: targetTrack.title });
    }
    return list;
  }, [targetTrack]);

  return (
    <div className="min-h-full px-4 sm:px-6 lg:px-10 py-6 pb-28 md:pb-12 space-y-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium text-white/60 mb-1">
            <ImageIcon className="w-3.5 h-3.5" style={{ color: activePalette.primary }} />
            <span>高清官方专辑封面聚合检索 · 支持大图预览对比 · 一键更换并同步配色</span>
          </div>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold text-white">
            专辑封面搜索
          </h1>
          <p className="text-sm text-white/60 mt-1">
            自动关联当前播放歌曲，大图浏览高清专辑封面，选中即可替换原专辑封面
          </p>
        </div>
      </div>

      {/* Selected / Currently Playing Song Card */}
      <div className="rounded-3xl bg-white/[0.06] backdrop-blur-2xl border border-white/15 p-4 sm:p-5 shadow-[0_20px_50px_rgba(0,0,0,0.3)] space-y-4">
        {targetTrack ? (
          <div className="flex flex-col md:flex-row md:items-center gap-4">
            <div className="w-24 h-24 sm:w-28 sm:h-28 rounded-2xl overflow-hidden bg-black/40 border border-white/15 shadow-xl shrink-0 flex items-center justify-center">
              {targetTrack.coverDataUrl ? (
                <img
                  src={targetTrack.coverDataUrl}
                  alt={targetTrack.title}
                  className="w-full h-full object-cover"
                />
              ) : (
                <Disc3 className="w-10 h-10 text-white/40" />
              )}
            </div>

            <div className="min-w-0 flex-1 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="px-2 py-0.5 rounded-md text-[11px] font-semibold text-white"
                  style={{ backgroundColor: `${activePalette.primary}45` }}
                >
                  {currentTrack?.id === targetTrack.id ? '当前播放歌曲' : '已选定歌曲'}
                </span>
                <span className="text-xs text-white/50">原专辑封面预览</span>
              </div>
              <h2 className="text-lg sm:text-xl font-semibold text-white truncate">
                {targetTrack.title}
              </h2>
              <p className="text-sm text-white/70 truncate">
                {targetTrack.artist}
                {targetTrack.album ? ` · 《${targetTrack.album}》` : ''}
              </p>

              {/* Quick Switch Song Dropdown */}
              {tracks.length > 1 && (
                <div className="pt-1 flex flex-wrap items-center gap-2">
                  <label
                    htmlFor="album-cover-track-select"
                    className="text-xs text-white/55 shrink-0"
                  >
                    切换目标歌曲:
                  </label>
                  <select
                    id="album-cover-track-select"
                    value={targetTrack.id}
                    onChange={(e) => setSelectedTrackId(e.target.value)}
                    className="max-w-xs h-9 px-3 rounded-xl bg-black/40 border border-white/15 text-xs text-white focus:outline-none focus:border-white/35 cursor-pointer"
                  >
                    {tracks.map((t) => (
                      <option key={t.id} value={t.id} className="bg-[#1b0b13] text-white">
                        {currentTrack?.id === t.id ? '▶ ' : ''}
                        {t.title} - {t.artist}
                      </option>
                    ))}
                  </select>
                  {currentTrack && targetTrack.id !== currentTrack.id && (
                    <button
                      type="button"
                      onClick={() => setSelectedTrackId(currentTrack.id)}
                      className="h-9 px-3 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] border border-white/12 text-xs text-white cursor-pointer"
                    >
                      回到当前播放
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-2">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-2xl bg-white/10 flex items-center justify-center shrink-0">
                <Music className="w-6 h-6 text-white/50" />
              </div>
              <div>
                <p className="text-sm font-semibold text-white">当前尚未选定播放歌曲</p>
                <p className="text-xs text-white/55 mt-0.5">
                  您可以直接输入关键词搜索高清专辑封面，或前往音乐库选择歌曲后再进行替换
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setActivePage('library')}
              className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/18 border border-white/15 text-xs font-medium text-white shrink-0 cursor-pointer"
            >
              前往我的音乐
            </button>
          </div>
        )}

        {/* Search Input Row */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runSearch(query);
          }}
          className="space-y-3 pt-1"
        >
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
            <div className="relative flex-1 flex items-center">
              <Search className="w-4 h-4 text-white/45 absolute left-4 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="输入歌曲名称、专辑名或歌手搜索高清专辑封面..."
                aria-label="搜索专辑封面"
                className="w-full h-12 pl-11 pr-10 rounded-2xl bg-black/35 border border-white/12 text-sm text-white placeholder:text-white/40 focus:outline-none focus:border-white/35 transition-colors"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="清空搜索词"
                  className="absolute right-3 p-1.5 rounded-full text-white/45 hover:text-white hover:bg-white/10 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            <button
              type="submit"
              disabled={isSearching || !query.trim()}
              className="h-12 px-6 rounded-2xl text-sm font-semibold text-white flex items-center justify-center gap-2 shadow-lg transition-transform active:scale-95 disabled:opacity-50 cursor-pointer shrink-0 whitespace-nowrap"
              style={{
                background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
              }}
            >
              {isSearching ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>搜索封面中...</span>
                </>
              ) : (
                <>
                  <Search className="w-4 h-4" />
                  <span>搜索专辑封面</span>
                </>
              )}
            </button>
          </div>

          {quickChips.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-white/45 flex items-center gap-1 shrink-0">
                <Sparkles className="w-3 h-3" />
                快捷搜索:
              </span>
              {quickChips.map((chip) => (
                <button
                  key={chip.label}
                  type="button"
                  onClick={() => {
                    setQuery(chip.value);
                    void runSearch(chip.value);
                  }}
                  className="px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.14] border border-white/10 text-white/80 hover:text-white transition-colors cursor-pointer"
                >
                  {chip.label}：{chip.value}
                </button>
              ))}
            </div>
          )}
        </form>
      </div>

      {/* Source Filter Tabs */}
      {hasSearched && candidates.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5 bg-white/[0.04] border border-white/10 p-1 rounded-2xl">
            {SOURCE_FILTERS.map((src) => {
              const count = sourceCounts[src] || 0;
              const active = activeSource === src;
              return (
                <button
                  key={src}
                  type="button"
                  onClick={() => setActiveSource(src)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-medium transition-colors cursor-pointer whitespace-nowrap flex items-center gap-1.5 ${
                    active
                      ? 'bg-white/16 text-white shadow-sm'
                      : 'text-white/60 hover:text-white hover:bg-white/[0.05]'
                  }`}
                >
                  <span>{src}</span>
                  <span className="font-mono-tabular text-[11px] opacity-70">{count}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setOnlyHighRes((v) => !v)}
              className={`px-3 py-1.5 rounded-xl border text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                onlyHighRes
                  ? 'bg-emerald-500/20 border-emerald-400/40 text-emerald-200'
                  : 'bg-white/[0.06] hover:bg-white/[0.12] border-white/12 text-white/80'
              }`}
            >
              仅看超清 ≥1000px
            </button>
            <button
              type="button"
              onClick={() => void runSearch(query)}
              disabled={isSearching}
              className="px-3 py-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 text-xs text-white/85 flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSearching ? 'animate-spin' : ''}`} />
              <span>刷新封面结果</span>
            </button>
          </div>
        </div>
      )}

      {/* Error State */}
      {errorMsg && (
        <div className="rounded-2xl bg-rose-500/15 border border-rose-400/30 px-4 py-3 text-sm text-rose-100">
          {errorMsg}
        </div>
      )}

      {/* Large Album Cover Grid */}
      {isSearching ? (
        <div className="rounded-3xl bg-white/[0.035] border border-white/10 p-14 flex flex-col items-center justify-center gap-3">
          <Loader2 className="w-8 h-8 animate-spin" style={{ color: activePalette.primary }} />
          <p className="text-sm text-white/75">正在检索「{query.trim()}」的高清专辑封面...</p>
        </div>
      ) : !hasSearched ? (
        <div className="rounded-3xl bg-white/[0.035] border border-white/10 p-12 text-center space-y-3">
          <div
            className="w-14 h-14 rounded-2xl mx-auto flex items-center justify-center"
            style={{ backgroundColor: `${activePalette.primary}25` }}
          >
            <ImageIcon className="w-7 h-7" style={{ color: activePalette.primary }} />
          </div>
          <h2 className="text-lg font-semibold text-white">高清专辑封面大图搜索</h2>
          <p className="text-sm text-white/55 max-w-md mx-auto">
            输入歌曲名、专辑名或歌手名称，从 iTunes、Deezer、网易云等高清曲库获取大图封面，点击即可放大对比并一键更换
          </p>
        </div>
      ) : filteredCandidates.length === 0 ? (
        <div className="rounded-3xl bg-white/[0.035] border border-white/10 p-12 text-center space-y-2">
          <Disc3 className="w-9 h-9 text-white/35 mx-auto" />
          <p className="text-sm font-medium text-white/80">当前筛选下暂无可用封面图片</p>
          <p className="text-xs text-white/50">
            请切换至「全部来源」或调整搜索关键词重试
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
          {filteredCandidates.map((cover) => {
            const isApplied = Boolean(
              targetTrack && appliedCoverMap[targetTrack.id] === cover.id
            );
            const isApplying = applyingId === cover.id;

            return (
              <div
                key={cover.id}
                className={`group rounded-3xl overflow-hidden border transition-all flex flex-col ${
                  isApplied
                    ? 'bg-white/[0.11] border-emerald-400/50 shadow-2xl'
                    : 'bg-white/[0.05] hover:bg-white/[0.09] border-white/12 hover:border-white/25 shadow-xl'
                }`}
              >
                {/* Large Square Cover Artwork */}
                <button
                  type="button"
                  onClick={() => setPreviewCover(cover)}
                  className="relative w-full aspect-square overflow-hidden bg-black/45 cursor-pointer"
                  title="点击查看大图并对比原封面"
                >
                  <img
                    src={cover.thumbUrl || cover.url}
                    alt={cover.album || cover.title}
                    referrerPolicy="no-referrer"
                    loading="lazy"
                    onError={() =>
                      setFailedImageIds((prev) => {
                        const next = new Set(prev);
                        next.add(cover.id);
                        return next;
                      })
                    }
                    className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-105"
                  />

                  {/* Source & Resolution Overlay */}
                  <div className="absolute top-3 left-3 right-3 flex items-center justify-between gap-2 pointer-events-none">
                    <span className="px-2 py-0.5 rounded-lg bg-black/62 backdrop-blur-md text-[11px] font-medium text-white/90 border border-white/10">
                      {cover.source}
                    </span>
                    {cover.resolution && (
                      <span className="px-2 py-0.5 rounded-lg bg-black/62 backdrop-blur-md text-[10px] font-mono-tabular text-white/80 border border-white/10">
                        {cover.resolution}
                      </span>
                    )}
                  </div>

                  {/* Hover Zoom Indicator */}
                  <div className="absolute inset-0 bg-black/35 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                    <div className="px-3.5 py-2 rounded-2xl bg-black/68 backdrop-blur-md border border-white/20 text-xs font-medium text-white flex items-center gap-1.5 shadow-lg">
                      <Maximize2 className="w-3.5 h-3.5" />
                      <span>查看大图对比</span>
                    </div>
                  </div>
                </button>

                {/* Metadata & Quick Apply */}
                <div className="p-3.5 flex-1 flex flex-col justify-between gap-3">
                  <div className="min-w-0">
                    <h3
                      className="text-sm font-semibold text-white truncate"
                      title={cover.album || cover.title}
                    >
                      {cover.album || cover.title}
                    </h3>
                    <p
                      className="text-xs text-white/60 truncate mt-0.5"
                      title={`${cover.artist}${cover.releaseYear ? ` · ${cover.releaseYear}` : ''}`}
                    >
                      {cover.artist}
                      {cover.releaseYear ? ` · ${cover.releaseYear}` : ''}
                    </p>
                  </div>

                  <button
                    type="button"
                    disabled={isApplying || !targetTrack}
                    onClick={() => void handleApplyCover(cover)}
                    className={`w-full h-9 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 transition-all cursor-pointer disabled:opacity-55 ${
                      isApplied
                        ? 'bg-emerald-500/25 border border-emerald-400/40 text-emerald-100'
                        : 'text-white shadow-md hover:brightness-110 active:scale-[0.98]'
                    }`}
                    style={
                      isApplied
                        ? undefined
                        : {
                            background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
                          }
                    }
                  >
                    {isApplying ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>正在更换封面...</span>
                      </>
                    ) : isApplied ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-300" />
                        <span>已更换为当前封面</span>
                      </>
                    ) : (
                      <span>更换原专辑封面</span>
                    )}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Large Lightbox Comparison & Apply Modal */}
      {previewCover && (
        <div
          className="fixed inset-0 z-50 bg-black/82 backdrop-blur-xl flex items-center justify-center p-4 sm:p-6"
          onClick={() => {
            if (!applyingId) setPreviewCover(null);
          }}
        >
          <div
            className="w-full max-w-4xl max-h-[92vh] overflow-y-auto lumina-scroll rounded-3xl bg-[#180711]/95 border border-white/18 p-5 sm:p-7 shadow-2xl space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-lg sm:text-xl font-semibold text-white truncate">
                  {previewCover.album || previewCover.title}
                </h3>
                <p className="text-sm text-white/65 truncate mt-0.5">
                  {previewCover.artist}
                  {previewCover.releaseYear ? ` · ${previewCover.releaseYear}` : ''} ·{' '}
                  {previewCover.source}
                  {previewCover.resolution ? ` (${previewCover.resolution})` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreviewCover(null)}
                aria-label="关闭大图预览"
                className="p-2 rounded-xl bg-white/[0.08] hover:bg-white/[0.16] text-white/80 hover:text-white cursor-pointer shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Side-by-side Large Comparison: New Cover vs Original Cover */}
            <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-center">
              <div className="md:col-span-8 space-y-2">
                <span className="text-xs font-medium text-white/75">高清新专辑封面大图</span>
                <div className="w-full aspect-square max-h-[56vh] mx-auto rounded-2xl overflow-hidden bg-black/50 border border-white/18 shadow-2xl">
                  <img
                    src={previewCover.url || previewCover.thumbUrl}
                    alt={previewCover.album || previewCover.title}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-contain bg-black/40"
                  />
                </div>
              </div>

              {targetTrack && (
                <div className="md:col-span-4 space-y-3">
                  <span className="text-xs font-medium text-white/55">当前原专辑封面对比</span>
                  <div className="w-full max-w-[240px] aspect-square rounded-2xl overflow-hidden bg-black/40 border border-white/12 shadow-lg">
                    {targetTrack.coverDataUrl ? (
                      <img
                        src={targetTrack.coverDataUrl}
                        alt={targetTrack.title}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center">
                        <Disc3 className="w-10 h-10 text-white/35" />
                      </div>
                    )}
                  </div>
                  <div className="text-xs text-white/60 space-y-0.5">
                    <p className="font-semibold text-white truncate">{targetTrack.title}</p>
                    <p className="truncate">{targetTrack.artist}</p>
                    {targetTrack.album && <p className="truncate">《{targetTrack.album}》</p>}
                  </div>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-3 pt-2 border-t border-white/10">
              <button
                type="button"
                onClick={() => setPreviewCover(null)}
                disabled={applyingId === previewCover.id}
                className="h-10 px-5 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] border border-white/12 text-sm text-white/85 cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                disabled={applyingId === previewCover.id || !targetTrack}
                onClick={() => void handleApplyCover(previewCover)}
                className="h-10 px-6 rounded-xl text-sm font-semibold text-white flex items-center gap-2 shadow-lg cursor-pointer disabled:opacity-60"
                style={{
                  background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
                }}
              >
                {applyingId === previewCover.id ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>正在下载并更换封面...</span>
                  </>
                ) : (
                  <>
                    <Check className="w-4 h-4" />
                    <span>确认更换为原专辑封面</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
