import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  CheckSquare,
  Disc3,
  Download,
  Globe,
  Headphones,
  Layers,
  ListPlus,
  Loader2,
  Music,
  Pause,
  Play,
  Plus,
  Search,
  Sparkles,
  Square,
  Trash2,
  Wand2,
  X,
} from 'lucide-react';
import { useAi } from '../context/AiContext';
import { useMusic } from '../context/MusicContext';
import {
  WebMusicSourceId,
  WebSongResolveResult,
  WebSongSearchResult,
} from '../types/music';
import { formatFileSize, formatTime } from '../utils/constants';

const HISTORY_STORAGE_KEY = 'lumina_web_song_search_history_v1';
const AI_MATCH_PREF_KEY = 'lumina_web_search_ai_match_v1';

const SOURCE_TABS: { id: WebMusicSourceId | 'all'; label: string }[] = [
  { id: 'all', label: '全网聚合' },
  { id: 'joox', label: 'JOOX 曲库' },
  { id: 'netease', label: '网易云音乐' },
  { id: 'kuwo', label: '酷我音乐' },
  { id: 'kugou', label: '酷狗音乐' },
  { id: 'audius', label: 'Audius' },
];

const CHANNEL_ORDER: { id: WebMusicSourceId; label: string }[] = [
  { id: 'joox', label: 'JOOX 曲库' },
  { id: 'netease', label: '网易云音乐' },
  { id: 'kuwo', label: '酷我音乐' },
  { id: 'kugou', label: '酷狗音乐' },
  { id: 'audius', label: 'Audius 全球曲库' },
];

const QUICK_EXAMPLES = ['晴天 周杰伦', 'Drivers License', '泡沫 邓紫棋', 'Shape of You', '起风了'];
const BATCH_EXAMPLE_LINES = 'Drivers License\nBlank Space\n晴天\n起风了';

type TaggedWebSongResult = WebSongSearchResult & {
  matchedQuery?: string;
};

interface AiSongMatchDecision {
  query: string;
  canonicalTitle: string;
  canonicalArtist: string;
  bestCandidateId: string;
  perSourceBest: Record<string, string>;
  reason: string;
}

function loadAutoAiMatchPref(): boolean {
  try {
    const raw = localStorage.getItem(AI_MATCH_PREF_KEY);
    if (raw === '0' || raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

function loadSearchHistory(): string[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, 10)
      : [];
  } catch {
    return [];
  }
}

function saveSearchHistory(items: string[]) {
  try {
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(items.slice(0, 10)));
  } catch {
    // ignore storage quota errors
  }
}

function sanitizeFileName(raw: string): string {
  return (raw || 'track')
    .replace(/[\\/:*?"<>|\r\n\0]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 110);
}

function parseMultiQueries(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= 20) break;
  }
  return out;
}

export const WebSongSearchPage: React.FC = () => {
  const {
    activePalette,
    webSearchSeedQuery,
    pauseMainPlayer,
    importRemoteMp3File,
    showToast,
  } = useMusic();
  const { selectedProviderId, selectedModel, activeProvider } = useAi();

  const [searchMode, setSearchMode] = useState<'single' | 'multi'>('single');
  const [query, setQuery] = useState(webSearchSeedQuery || '');
  const [multiRows, setMultiRows] = useState<string[]>(['', '', '']);
  const [multiBulkText, setMultiBulkText] = useState('');
  const [showBulkPaste, setShowBulkPaste] = useState(false);
  const [autoAiMatch, setAutoAiMatch] = useState<boolean>(() => loadAutoAiMatchPref());

  const [activeSource, setActiveSource] = useState<WebMusicSourceId | 'all'>('all');
  const [activeQueryFilter, setActiveQueryFilter] = useState<string>('all');
  const [searchedQueries, setSearchedQueries] = useState<string[]>([]);
  const [results, setResults] = useState<TaggedWebSongResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [searchProgressText, setSearchProgressText] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [hasSearched, setHasSearched] = useState(false);
  const [history, setHistory] = useState<string[]>(() => loadSearchHistory());

  // AI optimal song matching state for multi-song search
  const [isAiMatching, setIsAiMatching] = useState(false);
  const [aiMatchByQuery, setAiMatchByQuery] = useState<Record<string, AiSongMatchDecision>>({});
  const [aiMatchMeta, setAiMatchMeta] = useState<{
    providerName: string;
    modelUsed: string;
  } | null>(null);
  const [aiMatchError, setAiMatchError] = useState<string | null>(null);

  // Multi-select & batch download states
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchDownloadState, setBatchDownloadState] = useState<{
    active: boolean;
    label: string;
    total: number;
    completed: number;
    failed: number;
  } | null>(null);
  const [batchImporting, setBatchImporting] = useState(false);

  // Per-item cached resolve metadata & progress states
  const resolvedCacheRef = useRef<Record<string, WebSongResolveResult>>({});
  const [resolvedMap, setResolvedMap] = useState<Record<string, WebSongResolveResult>>({});
  const [downloadProgressMap, setDownloadProgressMap] = useState<Record<string, number>>({});
  const [importingIds, setImportingIds] = useState<Record<string, boolean>>({});
  const [importedIds, setImportedIds] = useState<Record<string, boolean>>({});

  // Serialized browser save queue so Chromium never drops concurrent multi-file downloads
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());

  // Inline preview audio state
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const [previewItem, setPreviewItem] = useState<TaggedWebSongResult | null>(null);
  const [previewLoadingId, setPreviewLoadingId] = useState<string | null>(null);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const [previewCurrentTime, setPreviewCurrentTime] = useState(0);
  const [previewDuration, setPreviewDuration] = useState(0);

  const lastSeedHandledRef = useRef<string>('');

  const enqueueBrowserSave = useCallback((blob: Blob, filename: string) => {
    saveQueueRef.current = saveQueueRef.current
      .then(
        () =>
          new Promise<void>((resolve) => {
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = filename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            window.setTimeout(() => URL.revokeObjectURL(url), 12_000);
            window.setTimeout(resolve, 220);
          })
      )
      .catch(() => {});
    return saveQueueRef.current;
  }, []);

  const toggleAutoAiMatch = useCallback(() => {
    setAutoAiMatch((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(AI_MATCH_PREF_KEY, next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  const runAiMatchForResults = useCallback(
    async (queries: string[], allResults: TaggedWebSongResult[]) => {
      if (queries.length === 0 || allResults.length === 0) return;

      const grouped = queries
        .map((q) => ({
          query: q,
          candidates: allResults
            .filter((r) => r.matchedQuery === q)
            .slice(0, 24)
            .map((r) => ({
              id: r.id,
              source: r.source,
              sourceLabel: r.sourceLabel,
              title: r.title,
              artist: r.artist,
              album: r.album,
              durationSec: r.durationSec,
            })),
        }))
        .filter((g) => g.candidates.length > 0);

      if (grouped.length === 0) return;

      setIsAiMatching(true);
      setAiMatchError(null);

      try {
        const res = await fetch('/api/music/ai-match', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            providerId: selectedProviderId || undefined,
            modelName: selectedModel || undefined,
            queries: grouped,
          }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          matches?: AiSongMatchDecision[];
          providerName?: string;
          modelUsed?: string;
          error?: string;
        };

        if (!res.ok || !data.ok || !Array.isArray(data.matches)) {
          throw new Error(data.error || 'AI 选曲匹配服务响应异常');
        }

        const nextMap: Record<string, AiSongMatchDecision> = {};
        const bestIds: string[] = [];
        for (const m of data.matches) {
          if (m && m.query) {
            nextMap[m.query] = m;
            if (m.bestCandidateId) {
              bestIds.push(m.bestCandidateId);
            }
          }
        }

        setAiMatchByQuery(nextMap);
        setAiMatchMeta({
          providerName: data.providerName || 'AI 选曲引擎',
          modelUsed: data.modelUsed || '',
        });

        // Reorder results so AI-selected best tracks & per-source picks sit at the top
        setResults((prev) => {
          const rankItem = (item: TaggedWebSongResult) => {
            const dec = item.matchedQuery ? nextMap[item.matchedQuery] : undefined;
            if (!dec) return 2;
            if (item.id === dec.bestCandidateId) return 0;
            if (dec.perSourceBest && Object.values(dec.perSourceBest).includes(item.id)) return 1;
            return 2;
          };
          return [...prev].sort((a, b) => rankItem(a) - rankItem(b));
        });

        if (bestIds.length > 0) {
          setSelectedIds(new Set(bestIds));
          showToast(
            `AI 已为 ${bestIds.length} 首歌曲精准匹配最适配原唱版本，并自动勾选`
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'AI 自动匹配失败';
        setAiMatchError(msg);
        showToast(msg);
      } finally {
        setIsAiMatching(false);
      }
    },
    [selectedProviderId, selectedModel, showToast]
  );

  const runSingleSearch = useCallback(
    async (rawQuery: string, sourceOverride?: WebMusicSourceId | 'all') => {
      const trimmed = rawQuery.trim();
      if (!trimmed) {
        setSearchError('请输入要搜索的歌曲名称或歌手');
        return;
      }

      setIsSearching(true);
      setSearchProgressText(`正在全网检索「${trimmed}」...`);
      setSearchError(null);
      setHasSearched(true);
      setActiveQueryFilter('all');
      setSelectedIds(new Set());
      setAiMatchByQuery({});
      setAiMatchMeta(null);
      setAiMatchError(null);

      const src = sourceOverride ?? activeSource;
      try {
        const res = await fetch(
          `/api/music/search?q=${encodeURIComponent(trimmed)}&source=${encodeURIComponent(src)}`
        );
        const data = (await res.json()) as {
          ok?: boolean;
          results?: WebSongSearchResult[];
          error?: string;
        };

        if (!res.ok) {
          throw new Error(data.error || '全网搜歌请求失败');
        }

        const list = (Array.isArray(data.results) ? data.results : []).map((item) => ({
          ...item,
          matchedQuery: trimmed,
        }));
        setSearchedQueries([trimmed]);
        setResults(list);

        setHistory((prev) => {
          const next = [trimmed, ...prev.filter((x) => x !== trimmed)].slice(0, 10);
          saveSearchHistory(next);
          return next;
        });
      } catch (err) {
        setResults([]);
        setSearchedQueries([trimmed]);
        setSearchError(err instanceof Error ? err.message : '全网搜索失败，请稍后重试');
      } finally {
        setIsSearching(false);
        setSearchProgressText(null);
      }
    },
    [activeSource]
  );

  const runBatchSearch = useCallback(
    async (queries: string[], sourceOverride?: WebMusicSourceId | 'all') => {
      if (queries.length === 0) {
        setSearchError('请至少输入一条歌曲名称进行多条搜索');
        return;
      }
      if (queries.length === 1) {
        await runSingleSearch(queries[0], sourceOverride);
        return;
      }

      setIsSearching(true);
      setSearchError(null);
      setHasSearched(true);
      setActiveQueryFilter('all');
      setSelectedIds(new Set());
      setSearchedQueries(queries);
      setAiMatchByQuery({});
      setAiMatchMeta(null);
      setAiMatchError(null);

      const src = sourceOverride ?? activeSource;
      const collected: TaggedWebSongResult[] = [];
      const seenComposite = new Set<string>();
      let completedCount = 0;

      setSearchProgressText(`正在并行全网检索 ${queries.length} 首歌曲 (0/${queries.length})...`);

      try {
        const concurrency = 3;
        let cursor = 0;
        const worker = async () => {
          while (cursor < queries.length) {
            const idx = cursor++;
            const q = queries[idx];
            try {
              const res = await fetch(
                `/api/music/search?q=${encodeURIComponent(q)}&source=${encodeURIComponent(src)}`
              );
              if (res.ok) {
                const data = (await res.json()) as { results?: WebSongSearchResult[] };
                const list = Array.isArray(data.results) ? data.results : [];
                // Keep top results per source for each searched song so canonical original artists are included
                const perSourceCount: Record<string, number> = {};
                for (const item of list) {
                  perSourceCount[item.source] = (perSourceCount[item.source] || 0) + 1;
                  if (perSourceCount[item.source] > 7) continue;
                  if (seenComposite.has(item.id)) continue;
                  seenComposite.add(item.id);
                  collected.push({ ...item, matchedQuery: q });
                }
              }
            } catch {
              // continue remaining queries
            } finally {
              completedCount++;
              setSearchProgressText(
                `正在并行全网检索 ${queries.length} 首歌曲 (${completedCount}/${queries.length})...`
              );
            }
          }
        };

        await Promise.all(
          Array.from({ length: Math.min(concurrency, queries.length) }, () => worker())
        );

        setResults(collected);
        setHistory((prev) => {
          const next = [...queries.slice(0, 5), ...prev.filter((x) => !queries.includes(x))].slice(
            0,
            10
          );
          saveSearchHistory(next);
          return next;
        });

        setIsSearching(false);
        setSearchProgressText(null);

        if (collected.length === 0) {
          setSearchError('多条搜索均未匹配到结果，请尝试精简歌曲名称');
        } else if (autoAiMatch) {
          void runAiMatchForResults(queries, collected);
        } else {
          showToast(`已完成 ${queries.length} 条多歌名全网检索，共聚合 ${collected.length} 条结果`);
        }
      } catch (err) {
        setSearchError(err instanceof Error ? err.message : '多条搜索失败，请稍后重试');
        setIsSearching(false);
        setSearchProgressText(null);
      }
    },
    [activeSource, autoAiMatch, runAiMatchForResults, runSingleSearch, showToast]
  );

  // Sync incoming seed query triggered from PlayerPage / main screen
  useEffect(() => {
    const trimmed = webSearchSeedQuery.trim();
    if (trimmed && trimmed !== lastSeedHandledRef.current) {
      lastSeedHandledRef.current = trimmed;
      setSearchMode('single');
      setQuery(trimmed);
      void runSingleSearch(trimmed, 'all');
    }
  }, [webSearchSeedQuery, runSingleSearch]);

  // Cleanup preview audio on unmount
  useEffect(() => {
    return () => {
      if (previewAudioRef.current) {
        previewAudioRef.current.pause();
        previewAudioRef.current.removeAttribute('src');
        previewAudioRef.current.load();
      }
    };
  }, []);

  const filteredResults = useMemo(() => {
    return results.filter((r) => {
      if (activeSource !== 'all' && r.source !== activeSource) return false;
      if (activeQueryFilter !== 'all' && r.matchedQuery !== activeQueryFilter) return false;
      return true;
    });
  }, [results, activeSource, activeQueryFilter]);

  const sourceCounts = useMemo(() => {
    const counts: Record<string, number> = { all: 0 };
    for (const r of results) {
      if (activeQueryFilter !== 'all' && r.matchedQuery !== activeQueryFilter) continue;
      counts.all++;
      counts[r.source] = (counts[r.source] || 0) + 1;
    }
    return counts;
  }, [results, activeQueryFilter]);

  // Group best picks per channel (uses AI per-source pick first when available, falling back to top match)
  const channelBatchSummary = useMemo(() => {
    const isMultiQuery = searchedQueries.length > 1;
    return CHANNEL_ORDER.map((ch) => {
      const channelItems = results.filter((r) => r.source === ch.id);
      let pickItems: TaggedWebSongResult[] = [];
      if (isMultiQuery) {
        const seenQueries = new Set<string>();
        for (const q of searchedQueries) {
          const aiChannelId = aiMatchByQuery[q]?.perSourceBest?.[ch.id];
          const match =
            (aiChannelId ? channelItems.find((r) => r.id === aiChannelId) : undefined) ||
            channelItems.find((r) => r.matchedQuery === q);
          if (match && !seenQueries.has(q)) {
            seenQueries.add(q);
            pickItems.push(match);
          }
        }
      } else {
        pickItems = channelItems;
      }
      return {
        source: ch.id,
        label: ch.label,
        totalCount: channelItems.length,
        pickItems,
      };
    }).filter((c) => c.totalCount > 0);
  }, [results, searchedQueries, aiMatchByQuery]);

  const aiMatchedBestItems = useMemo(() => {
    if (searchedQueries.length <= 1) return [];
    const byId = new Map(results.map((r) => [r.id, r]));
    const picked: {
      query: string;
      decision: AiSongMatchDecision;
      item: TaggedWebSongResult;
    }[] = [];
    for (const q of searchedQueries) {
      const dec = aiMatchByQuery[q];
      if (!dec || !dec.bestCandidateId) continue;
      const item = byId.get(dec.bestCandidateId);
      if (item) {
        picked.push({ query: q, decision: dec, item });
      }
    }
    return picked;
  }, [searchedQueries, aiMatchByQuery, results]);

  const selectedItems = useMemo(
    () => results.filter((r) => selectedIds.has(r.id)),
    [results, selectedIds]
  );

  const selectedChannelDescription = useMemo(() => {
    if (selectedItems.length === 0) return '';
    const sources = new Set(selectedItems.map((i) => i.sourceLabel));
    if (sources.size === 1) {
      return `同一渠道：${Array.from(sources)[0]}`;
    }
    return `跨 ${sources.size} 个渠道`;
  }, [selectedItems]);

  const ensureResolved = useCallback(
    async (item: WebSongSearchResult): Promise<WebSongResolveResult> => {
      const cached = resolvedCacheRef.current[item.id];
      if (cached && cached.ok) return cached;

      const qs = new URLSearchParams({
        source: item.source,
        urlId: item.urlId,
        br: '320',
      });
      if (item.picId) qs.set('picId', item.picId);
      if (item.lyricId) qs.set('lyricId', item.lyricId);

      const res = await fetch(`/api/music/resolve?${qs.toString()}`);
      const json = (await res.json()) as WebSongResolveResult;
      resolvedCacheRef.current[item.id] = json;
      setResolvedMap((prev) => ({ ...prev, [item.id]: json }));
      return json;
    },
    []
  );

  const buildDownloadProxyUrl = (
    item: WebSongSearchResult,
    disposition: 'attachment' | 'inline'
  ) => {
    const qs = new URLSearchParams({
      source: item.source,
      urlId: item.urlId,
      title: item.title,
      artist: item.artist,
      br: '320',
      disposition,
    });
    return `/api/music/download?${qs.toString()}`;
  };

  const fetchMp3WithProgress = async (
    item: WebSongSearchResult
  ): Promise<{ blob: Blob; resolved: WebSongResolveResult }> => {
    const resolved = await ensureResolved(item);
    if (!resolved.ok || !resolved.audioUrl) {
      throw new Error(resolved.error || '未能获取到该曲目的原曲 MP3 下载链接');
    }

    setDownloadProgressMap((prev) => ({ ...prev, [item.id]: 1 }));
    const res = await fetch(buildDownloadProxyUrl(item, 'attachment'));
    if (!res.ok) {
      let errMsg = `下载失败 (${res.status})`;
      try {
        const j = (await res.json()) as { error?: string };
        if (j.error) errMsg = j.error;
      } catch {
        // ignore
      }
      throw new Error(errMsg);
    }

    const totalBytes =
      Number(res.headers.get('content-length') || '0') || resolved.sizeBytes || 0;
    if (!res.body) {
      const blob = await res.blob();
      return { blob, resolved };
    }

    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        received += value.byteLength;
        if (totalBytes > 0) {
          const pct = Math.max(2, Math.min(99, Math.round((received / totalBytes) * 100)));
          setDownloadProgressMap((prev) => ({ ...prev, [item.id]: pct }));
        }
      }
    }

    const blobParts = chunks.map(
      (chunk) =>
        chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength) as ArrayBuffer
    );
    const blob = new Blob(blobParts, { type: 'audio/mpeg' });
    if (blob.size < 16_384) {
      throw new Error('返回的音频文件过小或无效，请尝试列表中其他结果');
    }
    return { blob, resolved };
  };

  const handleDownloadMp3 = async (item: WebSongSearchResult) => {
    if (downloadProgressMap[item.id] !== undefined) return;
    try {
      const { blob, resolved } = await fetchMp3WithProgress(item);
      const filename = `${sanitizeFileName(`${item.title} - ${item.artist}`)}.mp3`;
      await enqueueBrowserSave(blob, filename);

      showToast(
        `原曲 MP3 下载完成：${item.title} (${formatFileSize(blob.size)}${
          resolved.bitrateKbps ? ` · ${resolved.bitrateKbps} kbps` : ''
        })`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : '下载原曲 MP3 失败');
    } finally {
      setDownloadProgressMap((prev) => {
        const copy = { ...prev };
        delete copy[item.id];
        return copy;
      });
    }
  };

  /**
   * Concurrently starts downloading multiple songs (e.g. all songs from the same channel)
   * with a shared live progress counter and serialized browser save triggers.
   */
  const startConcurrentBatchDownload = async (
    items: TaggedWebSongResult[],
    label: string
  ) => {
    if (items.length === 0 || batchDownloadState?.active) return;

    // Also select them visually so user clearly sees which songs are downloading together
    setSelectedIds(new Set(items.map((i) => i.id)));
    setBatchDownloadState({
      active: true,
      label,
      total: items.length,
      completed: 0,
      failed: 0,
    });

    let completed = 0;
    let failed = 0;
    const concurrency = Math.min(4, items.length);
    let cursor = 0;

    const worker = async () => {
      while (cursor < items.length) {
        const idx = cursor++;
        const item = items[idx];
        try {
          const { blob } = await fetchMp3WithProgress(item);
          const filename = `${sanitizeFileName(`${item.title} - ${item.artist}`)}.mp3`;
          await enqueueBrowserSave(blob, filename);
          completed++;
        } catch {
          failed++;
        } finally {
          setDownloadProgressMap((prev) => {
            const copy = { ...prev };
            delete copy[item.id];
            return copy;
          });
          setBatchDownloadState({
            active: true,
            label,
            total: items.length,
            completed,
            failed,
          });
        }
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));

    setBatchDownloadState(null);
    if (failed === 0) {
      showToast(`${label}：已共同下载完成全部 ${completed} 首原曲 MP3`);
    } else {
      showToast(
        `${label}：成功下载 ${completed} 首原曲 MP3${failed > 0 ? `，${failed} 首因版权或网络原因跳过` : ''}`
      );
    }
  };

  const handleBatchImportSelected = async (items: TaggedWebSongResult[]) => {
    if (items.length === 0 || batchImporting) return;
    setBatchImporting(true);
    let importedCount = 0;
    const concurrency = Math.min(3, items.length);
    let cursor = 0;

    const worker = async () => {
      while (cursor < items.length) {
        const idx = cursor++;
        const item = items[idx];
        setImportingIds((prev) => ({ ...prev, [item.id]: true }));
        try {
          const { blob, resolved } = await fetchMp3WithProgress(item);
          const fileName = `${sanitizeFileName(`${item.title} - ${item.artist}`)}.mp3`;
          const file = new File([blob], fileName, { type: 'audio/mpeg' });
          const saved = await importRemoteMp3File({
            file,
            title: item.title,
            artist: item.artist,
            album: item.album,
            coverUrl: resolved.coverUrl || item.picUrl,
            lyricsRaw: resolved.lyricsRaw,
            autoPlay: false,
          });
          if (saved) {
            importedCount++;
            setImportedIds((prev) => ({ ...prev, [item.id]: true }));
          }
        } catch {
          // continue others
        } finally {
          setImportingIds((prev) => {
            const copy = { ...prev };
            delete copy[item.id];
            return copy;
          });
          setDownloadProgressMap((prev) => {
            const copy = { ...prev };
            delete copy[item.id];
            return copy;
          });
        }
      }
    };

    await Promise.all(Array.from({ length: concurrency }, () => worker()));
    setBatchImporting(false);
    if (importedCount > 0) {
      showToast(`已共同导入 ${importedCount} 首歌曲至「我的音乐」`);
    } else {
      showToast('批量导入未成功，请尝试其他渠道结果');
    }
  };

  const handleImportAndPlay = async (item: WebSongSearchResult) => {
    if (importingIds[item.id] || downloadProgressMap[item.id] !== undefined) return;
    setImportingIds((prev) => ({ ...prev, [item.id]: true }));
    try {
      const { blob, resolved } = await fetchMp3WithProgress(item);
      const fileName = `${sanitizeFileName(`${item.title} - ${item.artist}`)}.mp3`;
      const file = new File([blob], fileName, { type: 'audio/mpeg' });

      const imported = await importRemoteMp3File({
        file,
        title: item.title,
        artist: item.artist,
        album: item.album,
        coverUrl: resolved.coverUrl || item.picUrl,
        lyricsRaw: resolved.lyricsRaw,
        autoPlay: true,
      });

      if (imported) {
        if (previewAudioRef.current) {
          previewAudioRef.current.pause();
          setPreviewPlaying(false);
        }
        setImportedIds((prev) => ({ ...prev, [item.id]: true }));
        showToast(`已将「${item.title}」保存至音乐库并开始播放`);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : '导入 MP3 曲目失败');
    } finally {
      setImportingIds((prev) => {
        const copy = { ...prev };
        delete copy[item.id];
        return copy;
      });
      setDownloadProgressMap((prev) => {
        const copy = { ...prev };
        delete copy[item.id];
        return copy;
      });
    }
  };

  const handlePreviewToggle = async (item: TaggedWebSongResult) => {
    const audio = previewAudioRef.current;
    if (!audio) return;

    if (previewItem?.id === item.id) {
      if (previewPlaying) {
        audio.pause();
      } else {
        pauseMainPlayer();
        await audio.play().catch(() => {});
      }
      return;
    }

    setPreviewLoadingId(item.id);
    try {
      const resolved = await ensureResolved(item);
      if (!resolved.ok || !resolved.audioUrl) {
        showToast(resolved.error || '该音源暂不支持试听，请切换其他结果');
        return;
      }
      pauseMainPlayer();
      setPreviewItem(item);
      setPreviewCurrentTime(0);
      setPreviewDuration(item.durationSec || 0);
      audio.src = buildDownloadProxyUrl(item, 'inline');
      audio.load();
      await audio.play();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '试听加载失败，请尝试其他版本');
      setPreviewPlaying(false);
    } finally {
      setPreviewLoadingId(null);
    }
  };

  const toggleSelectItem = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSelectSameChannelVisible = (source: WebMusicSourceId | 'all') => {
    if (source === 'all') {
      const allIds = filteredResults.map((r) => r.id);
      const allSelected = allIds.length > 0 && allIds.every((id) => selectedIds.has(id));
      if (allSelected) {
        setSelectedIds(new Set());
      } else {
        setSelectedIds(new Set(allIds));
      }
      return;
    }
    const chItems = results.filter((r) => r.source === source);
    setActiveSource(source);
    setSelectedIds(new Set(chItems.map((r) => r.id)));
  };

  const activeMultiRowQueries = useMemo(
    () => parseMultiQueries(showBulkPaste ? multiBulkText : multiRows.join('\n')),
    [showBulkPaste, multiBulkText, multiRows]
  );

  return (
    <div className="min-h-full px-4 sm:px-6 lg:px-10 py-6 pb-28 md:pb-12 space-y-6 max-w-6xl mx-auto">
      {/* Hidden Preview Audio Element */}
      <audio
        ref={previewAudioRef}
        preload="auto"
        onPlay={() => setPreviewPlaying(true)}
        onPause={() => setPreviewPlaying(false)}
        onEnded={() => setPreviewPlaying(false)}
        onTimeUpdate={(e) => setPreviewCurrentTime(e.currentTarget.currentTime || 0)}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setPreviewDuration(d);
        }}
        onError={() => {
          setPreviewPlaying(false);
          if (previewItem) {
            showToast('试听流加载失败，请尝试列表中的其他音源');
          }
        }}
      />

      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-xs font-medium text-white/60 mb-1">
            <Globe className="w-3.5 h-3.5" style={{ color: activePalette.primary }} />
            <span>全网聚合音乐检索引擎 · 支持单首与多条批量搜歌 · 同渠道一键共同下载</span>
          </div>
          <h1 className="font-display text-2xl sm:text-3xl font-semibold text-white">
            全网搜歌 &amp; 原曲 MP3 下载
          </h1>
          <p className="text-sm text-white/60 mt-1">
            支持单曲快速搜索或一次输入多条歌名批量检索，并可直接共同开始下载同一渠道获取的原曲 MP3
          </p>
        </div>
      </div>

      {/* Main Search Card: Single Search & Multi-Query Batch Search */}
      <div className="rounded-3xl bg-white/[0.06] backdrop-blur-2xl border border-white/15 p-3.5 sm:p-5 shadow-[0_20px_50px_rgba(0,0,0,0.35)] space-y-4">
        {/* Search Mode Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1 p-1 rounded-2xl bg-black/35 border border-white/10">
            <button
              type="button"
              onClick={() => setSearchMode('single')}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
                searchMode === 'single'
                  ? 'bg-white/16 text-white shadow-sm'
                  : 'text-white/60 hover:text-white'
              }`}
            >
              <Search className="w-3.5 h-3.5" />
              <span>单曲搜索</span>
            </button>
            <button
              type="button"
              onClick={() => setSearchMode('multi')}
              className={`px-3.5 py-1.5 rounded-xl text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
                searchMode === 'multi'
                  ? 'bg-white/16 text-white shadow-sm'
                  : 'text-white/60 hover:text-white'
              }`}
            >
              <ListPlus className="w-3.5 h-3.5" />
              <span>多条批量搜索</span>
            </button>
          </div>

          {searchMode === 'multi' && (
            <div className="flex items-center gap-2 text-xs">
              <button
                type="button"
                onClick={() => {
                  if (!showBulkPaste) {
                    setMultiBulkText(multiRows.filter((r) => r.trim()).join('\n'));
                  } else {
                    const lines = parseMultiQueries(multiBulkText);
                    setMultiRows(lines.length >= 2 ? lines : [...lines, '', ''].slice(0, 3));
                  }
                  setShowBulkPaste((v) => !v);
                }}
                className="px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-white/75 hover:text-white cursor-pointer"
              >
                {showBulkPaste ? '切换逐行输入框' : '文本批量粘贴'}
              </button>
              <button
                type="button"
                onClick={() => {
                  const lines = parseMultiQueries(BATCH_EXAMPLE_LINES);
                  setMultiRows(lines);
                  setMultiBulkText(BATCH_EXAMPLE_LINES);
                  setActiveSource('all');
                  void runBatchSearch(lines, 'all');
                }}
                className="px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-white/75 hover:text-white cursor-pointer"
              >
                试搜示例歌单 (4首)
              </button>
            </div>
          )}
        </div>

        {searchMode === 'single' ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setActiveSource('all');
              void runSingleSearch(query, 'all');
            }}
            className="space-y-3"
          >
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
              <div className="relative flex-1 flex items-center">
                <Search className="w-4 h-4 text-white/45 absolute left-4 pointer-events-none" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onPaste={(e) => {
                    const pasted = e.clipboardData.getData('text');
                    if (pasted && pasted.includes('\n')) {
                      const lines = parseMultiQueries(pasted);
                      if (lines.length > 1) {
                        e.preventDefault();
                        setSearchMode('multi');
                        setMultiRows(lines);
                        setMultiBulkText(lines.join('\n'));
                        showToast(`检测到多行歌单（${lines.length} 首），已自动切换为多条批量搜索`);
                      }
                    }
                  }}
                  placeholder="输入歌曲名称、歌手或专辑（支持粘贴多行歌名自动转多条搜索）..."
                  aria-label="全网搜索歌曲名称"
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
                    <span>全网搜索中...</span>
                  </>
                ) : (
                  <>
                    <Search className="w-4 h-4" />
                    <span>全网搜索</span>
                  </>
                )}
              </button>
            </div>

            {/* Quick examples & search history */}
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-white/45 flex items-center gap-1 shrink-0">
                <Sparkles className="w-3 h-3" />
                {history.length > 0 ? '最近搜索:' : '热门试搜:'}
              </span>
              {(history.length > 0 ? history : QUICK_EXAMPLES).map((term) => (
                <button
                  key={term}
                  type="button"
                  onClick={() => {
                    setQuery(term);
                    setActiveSource('all');
                    void runSingleSearch(term, 'all');
                  }}
                  className="px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.14] border border-white/10 text-white/80 hover:text-white transition-colors cursor-pointer"
                >
                  {term}
                </button>
              ))}
              {history.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setHistory([]);
                    saveSearchHistory([]);
                  }}
                  className="ml-auto text-white/40 hover:text-white/80 flex items-center gap-1 cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" />
                  清空记录
                </button>
              )}
            </div>
          </form>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setActiveSource('all');
              void runBatchSearch(activeMultiRowQueries, 'all');
            }}
            className="space-y-3"
          >
            {showBulkPaste ? (
              <textarea
                rows={5}
                value={multiBulkText}
                onChange={(e) => setMultiBulkText(e.target.value)}
                placeholder={'每行输入一首歌曲名称或“歌名 歌手”（最多支持 20 条同时检索），例如：\n晴天 周杰伦\n稻香\n泡沫 邓紫棋'}
                className="w-full rounded-2xl bg-black/35 border border-white/12 p-3.5 text-sm text-white placeholder:text-white/38 focus:outline-none focus:border-white/35 resize-y lumina-scroll"
              />
            ) : (
              <div className="space-y-2">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {multiRows.map((rowVal, idx) => (
                    <div key={idx} className="relative flex items-center gap-1.5">
                      <span className="w-6 text-center text-xs font-mono-tabular text-white/40 shrink-0">
                        {idx + 1}.
                      </span>
                      <input
                        type="text"
                        value={rowVal}
                        onChange={(e) => {
                          const val = e.target.value;
                          setMultiRows((prev) => prev.map((r, i) => (i === idx ? val : r)));
                        }}
                        placeholder={`第 ${idx + 1} 首歌曲名 / 歌手...`}
                        className="flex-1 min-w-0 h-10 px-3 rounded-xl bg-black/35 border border-white/12 text-xs sm:text-sm text-white placeholder:text-white/35 focus:outline-none focus:border-white/35"
                      />
                      {multiRows.length > 2 && (
                        <button
                          type="button"
                          onClick={() =>
                            setMultiRows((prev) => prev.filter((_, i) => i !== idx))
                          }
                          aria-label={`删除第 ${idx + 1} 条`}
                          className="p-1.5 rounded-lg text-white/40 hover:text-rose-300 hover:bg-white/10 cursor-pointer shrink-0"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {multiRows.length < 20 && (
                    <button
                      type="button"
                      onClick={() => setMultiRows((prev) => [...prev, ''])}
                      className="px-3 py-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/10 text-xs font-medium text-white/85 flex items-center gap-1.5 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      新增一条搜索 ({multiRows.length}/20)
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setMultiRows(['', '', ''])}
                    className="px-3 py-1.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.09] border border-white/10 text-xs text-white/60 hover:text-white cursor-pointer"
                  >
                    清空全部条目
                  </button>
                </div>
              </div>
            )}

            {/* AI Smart Optimal Song Matching Option */}
            <div className="rounded-2xl bg-black/28 border border-white/12 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-start gap-2.5 min-w-0">
                <div
                  className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0 mt-0.5"
                  style={{ backgroundColor: `${activePalette.primary}25` }}
                >
                  <Wand2 className="w-4 h-4" style={{ color: activePalette.primary }} />
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs sm:text-sm font-semibold text-white">
                      多曲同时搜索时自动用 AI 匹配最适配歌曲
                    </span>
                    {activeProvider && (
                      <span className="text-[11px] text-white/50 truncate">
                        ({activeProvider.isBuiltin ? 'Gemini' : activeProvider.name}
                        {selectedModel ? ` · ${selectedModel.split('::')[0]}` : ''})
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-white/55 mt-0.5">
                    同名多歌手时自动识别最火原唱与正版版本（如仅搜「Drivers License」自动对应 Olivia Rodrigo，排除翻唱/Remix）
                  </p>
                </div>
              </div>

              <button
                type="button"
                role="switch"
                aria-checked={autoAiMatch}
                onClick={toggleAutoAiMatch}
                className={`shrink-0 self-end sm:self-center inline-flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs font-medium transition-colors cursor-pointer ${
                  autoAiMatch
                    ? 'bg-white/14 border-white/30 text-white shadow-sm'
                    : 'bg-white/[0.04] border-white/10 text-white/55 hover:text-white'
                }`}
              >
                <span
                  className="w-7 h-4 rounded-full relative transition-colors inline-block"
                  style={{
                    backgroundColor: autoAiMatch ? activePalette.primary : 'rgba(255,255,255,0.2)',
                  }}
                >
                  <span
                    className={`absolute top-0.5 w-3 h-3 rounded-full bg-white transition-transform ${
                      autoAiMatch ? 'left-3.5' : 'left-0.5'
                    }`}
                  />
                </span>
                <span>{autoAiMatch ? '已开启 AI 自动匹配' : '未开启'}</span>
              </button>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-1">
              <p className="text-xs text-white/55">
                已识别 <span className="font-mono-tabular text-white font-semibold">{activeMultiRowQueries.length}</span> 条待搜索歌曲，将并行检索所有来源
                {autoAiMatch ? '并自动 AI 匹配最优原唱' : ''}
              </p>
              <button
                type="submit"
                disabled={isSearching || activeMultiRowQueries.length === 0}
                className="h-11 px-6 rounded-2xl text-sm font-semibold text-white flex items-center justify-center gap-2 shadow-lg transition-transform active:scale-95 disabled:opacity-50 cursor-pointer shrink-0 whitespace-nowrap"
                style={{
                  background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
                }}
              >
                {isSearching ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>多条搜索中...</span>
                  </>
                ) : (
                  <>
                    <Search className="w-4 h-4" />
                    <span>开始多条全网搜索 ({activeMultiRowQueries.length})</span>
                  </>
                )}
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Inline Preview Player Bar when auditioning a web track */}
      {previewItem && (
        <div className="rounded-2xl bg-white/[0.08] backdrop-blur-2xl border border-white/15 p-3.5 sm:px-5 flex flex-col sm:flex-row sm:items-center gap-3 shadow-xl">
          <div className="flex items-center gap-3 min-w-0 flex-1">
            <div className="w-11 h-11 rounded-xl overflow-hidden bg-black/40 border border-white/10 shrink-0 flex items-center justify-center">
              {(resolvedMap[previewItem.id]?.coverUrl || previewItem.picUrl) ? (
                <img
                  src={resolvedMap[previewItem.id]?.coverUrl || previewItem.picUrl}
                  alt={previewItem.title}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              ) : (
                <Disc3 className="w-5 h-5 text-white/45" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="text-xs px-1.5 py-0.5 rounded bg-white/12 text-white/80 shrink-0">
                  正在试听
                </span>
                <p className="text-sm font-semibold text-white truncate">{previewItem.title}</p>
              </div>
              <p className="text-xs text-white/60 truncate mt-0.5">
                {previewItem.artist}
                {previewItem.album ? ` · ${previewItem.album}` : ''} · {previewItem.sourceLabel}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3 sm:w-80">
            <button
              type="button"
              onClick={() => void handlePreviewToggle(previewItem)}
              className="w-9 h-9 rounded-full flex items-center justify-center text-white shrink-0 cursor-pointer"
              style={{ backgroundColor: activePalette.primary }}
              aria-label={previewPlaying ? '暂停试听' : '播放试听'}
            >
              {previewPlaying ? (
                <Pause className="w-4 h-4" fill="currentColor" />
              ) : (
                <Play className="w-4 h-4 ml-0.5" fill="currentColor" />
              )}
            </button>
            <div className="flex-1 flex items-center gap-2">
              <span className="text-[11px] font-mono-tabular text-white/60 w-10 text-right">
                {formatTime(previewCurrentTime)}
              </span>
              <input
                type="range"
                min={0}
                max={previewDuration || 100}
                step={0.5}
                value={Math.min(previewCurrentTime, previewDuration || 100)}
                onChange={(e) => {
                  const val = parseFloat(e.target.value);
                  if (previewAudioRef.current) {
                    previewAudioRef.current.currentTime = val;
                  }
                  setPreviewCurrentTime(val);
                }}
                aria-label="试听进度"
                className="lumina-range flex-1"
              />
              <span className="text-[11px] font-mono-tabular text-white/60 w-10">
                {formatTime(previewDuration)}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                if (previewAudioRef.current) {
                  previewAudioRef.current.pause();
                  previewAudioRef.current.removeAttribute('src');
                }
                setPreviewItem(null);
                setPreviewPlaying(false);
              }}
              aria-label="关闭试听"
              className="p-1.5 rounded-lg text-white/50 hover:text-white hover:bg-white/10 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* AI Optimal Match Summary Card (Multi-Song Search) */}
      {hasSearched && !isSearching && searchedQueries.length > 1 && results.length > 0 && (
        <div className="rounded-2xl bg-white/[0.055] backdrop-blur-2xl border border-white/15 p-3.5 sm:p-4 space-y-3">
          {isAiMatching ? (
            <div className="flex items-center gap-3 py-1">
              <Loader2 className="w-4 h-4 animate-spin shrink-0" style={{ color: activePalette.primary }} />
              <div className="min-w-0">
                <p className="text-xs sm:text-sm font-semibold text-white">
                  AI 正在为 {searchedQueries.length} 首歌曲匹配最适配原唱与正版版本...
                </p>
                <p className="text-[11px] text-white/55">
                  正在排除翻唱/Remix，识别每首歌最热门的代表歌手（如 Drivers License → Olivia Rodrigo）
                </p>
              </div>
            </div>
          ) : aiMatchError ? (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <p className="text-xs text-amber-200">
                AI 智能匹配提示：{aiMatchError}
              </p>
              <button
                type="button"
                onClick={() => void runAiMatchForResults(searchedQueries, results)}
                className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/18 border border-white/15 text-xs font-medium text-white shrink-0 cursor-pointer"
              >
                重试 AI 匹配
              </button>
            </div>
          ) : aiMatchedBestItems.length > 0 ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Sparkles className="w-4 h-4 shrink-0" style={{ color: activePalette.primary }} />
                  <span className="text-xs sm:text-sm font-semibold text-white">
                    AI 最适配原曲精选 ({aiMatchedBestItems.length}/{searchedQueries.length})
                  </span>
                  {aiMatchMeta && (
                    <span className="text-[11px] text-white/50">
                      {aiMatchMeta.providerName}
                      {aiMatchMeta.modelUsed ? ` · ${aiMatchMeta.modelUsed}` : ''}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void runAiMatchForResults(searchedQueries, results)}
                    className="px-2.5 py-1 rounded-lg bg-white/[0.06] hover:bg-white/[0.14] border border-white/10 text-[11px] text-white/80 cursor-pointer"
                  >
                    重新匹配
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedIds(new Set(aiMatchedBestItems.map((entry) => entry.item.id)))
                    }
                    className="px-2.5 py-1 rounded-lg bg-white/[0.08] hover:bg-white/[0.16] border border-white/12 text-[11px] font-medium text-white cursor-pointer"
                  >
                    仅勾选 AI 推荐
                  </button>
                  <button
                    type="button"
                    disabled={batchImporting || batchDownloadState?.active}
                    onClick={() =>
                      void handleBatchImportSelected(aiMatchedBestItems.map((entry) => entry.item))
                    }
                    className="px-2.5 py-1 rounded-lg bg-white/[0.09] hover:bg-white/[0.18] border border-white/15 text-[11px] font-medium text-white disabled:opacity-50 cursor-pointer"
                  >
                    共同入库 ({aiMatchedBestItems.length})
                  </button>
                  <button
                    type="button"
                    disabled={batchDownloadState?.active || batchImporting}
                    onClick={() =>
                      void startConcurrentBatchDownload(
                        aiMatchedBestItems.map((entry) => entry.item),
                        `AI 精选原曲共同下载 (${aiMatchedBestItems.length}首)`
                      )
                    }
                    className="px-3 py-1 rounded-lg text-[11px] font-semibold text-white flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    style={{
                      background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
                    }}
                  >
                    <Download className="w-3 h-3" />
                    <span>共同下载 AI 匹配 ({aiMatchedBestItems.length})</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                {aiMatchedBestItems.map(({ query: q, decision, item }) => (
                  <div
                    key={`ai-pick-${q}`}
                    className="rounded-xl bg-black/32 border border-white/10 px-3 py-2 flex items-center justify-between gap-2 min-w-0"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 text-xs">
                        <span className="text-white/55 truncate max-w-[95px]" title={q}>
                          {q}
                        </span>
                        <span className="text-white/35">→</span>
                        <span className="font-semibold text-white truncate">
                          {item.artist}
                        </span>
                      </div>
                      <p className="text-[11px] text-white/60 truncate mt-0.5" title={decision.reason}>
                        《{item.title}》 · {item.sourceLabel} · {decision.reason}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handlePreviewToggle(item)}
                      className="p-1.5 rounded-lg bg-white/[0.08] hover:bg-white/[0.16] text-white/85 shrink-0 cursor-pointer"
                      title="试听 AI 匹配歌曲"
                    >
                      {previewItem?.id === item.id && previewPlaying ? (
                        <Pause className="w-3.5 h-3.5" />
                      ) : (
                        <Play className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs text-white/75">
                <Wand2 className="w-4 h-4 shrink-0" style={{ color: activePalette.primary }} />
                <span>
                  想让 AI 自动从同名多歌手中挑出最适配原唱（如 Drivers License → Olivia Rodrigo）？
                </span>
              </div>
              <button
                type="button"
                onClick={() => void runAiMatchForResults(searchedQueries, results)}
                className="px-3.5 py-1.5 rounded-xl text-xs font-semibold text-white flex items-center gap-1.5 shrink-0 cursor-pointer"
                style={{
                  background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
                }}
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>用 AI 匹配最适配歌曲</span>
              </button>
            </div>
          )}
        </div>
      )}

      {/* Same-Channel Concurrent Download Bar + Multi-Query Filter */}
      {hasSearched && !isSearching && results.length > 0 && (
        <div className="rounded-2xl bg-white/[0.045] backdrop-blur-xl border border-white/12 p-3.5 sm:p-4 space-y-3">
          {/* Same-Channel One-Click Simultaneous Download Strip */}
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-white">
                <Layers className="w-4 h-4" style={{ color: activePalette.primary }} />
                <span>
                  同一渠道歌曲共同下载
                  {searchedQueries.length > 1
                    ? '（自动为每条搜歌关键词选取该渠道最佳原曲并同时开下）'
                    : '（一键同时下载同一渠道获取的全部曲目）'}
                </span>
              </div>
              {batchDownloadState?.active && (
                <span className="text-xs font-mono-tabular text-emerald-300 flex items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  {batchDownloadState.label}：{batchDownloadState.completed}/{batchDownloadState.total}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              {channelBatchSummary.map((ch) => (
                <div
                  key={ch.source}
                  className="rounded-xl bg-black/30 border border-white/10 px-3 py-2.5 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-white truncate">{ch.label}</p>
                    <p className="text-[11px] text-white/55 font-mono-tabular">
                      {searchedQueries.length > 1
                        ? `匹配 ${ch.pickItems.length}/${searchedQueries.length} 首（共 ${ch.totalCount} 条）`
                        : `共获取 ${ch.totalCount} 首`}
                    </p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleSelectSameChannelVisible(ch.source)}
                      className="px-2 py-1 rounded-lg bg-white/[0.07] hover:bg-white/[0.15] text-[11px] text-white/85 cursor-pointer"
                      title={`切换到 ${ch.label} 并全选`}
                    >
                      全选
                    </button>
                    <button
                      type="button"
                      disabled={batchDownloadState?.active || ch.pickItems.length === 0}
                      onClick={() =>
                        void startConcurrentBatchDownload(
                          ch.pickItems,
                          `${ch.label} 共同下载 (${ch.pickItems.length}首)`
                        )
                      }
                      className="px-2.5 py-1 rounded-lg text-[11px] font-semibold text-white flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      style={{
                        background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
                      }}
                    >
                      <Download className="w-3 h-3" />
                      <span>共同下载({ch.pickItems.length})</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Multi-Query Keyword Pills (when searching multiple songs) */}
          {searchedQueries.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-white/10">
              <span className="text-[11px] text-white/50 mr-1">按搜索词筛选:</span>
              <button
                type="button"
                onClick={() => setActiveQueryFilter('all')}
                className={`px-2.5 py-1 rounded-lg text-xs transition-colors cursor-pointer ${
                  activeQueryFilter === 'all'
                    ? 'bg-white/16 text-white font-medium'
                    : 'bg-white/[0.04] text-white/60 hover:text-white'
                }`}
              >
                全部 ({searchedQueries.length})
              </button>
              {searchedQueries.map((q) => {
                const cnt = results.filter((r) => r.matchedQuery === q).length;
                return (
                  <button
                    key={q}
                    type="button"
                    onClick={() => setActiveQueryFilter(q)}
                    className={`px-2.5 py-1 rounded-lg text-xs transition-colors cursor-pointer ${
                      activeQueryFilter === q
                        ? 'bg-white/16 text-white font-medium'
                        : 'bg-white/[0.04] text-white/60 hover:text-white'
                    }`}
                  >
                    {q} <span className="opacity-65 font-mono-tabular">({cnt})</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Source Filter Tabs + Multi-Select Toolbar */}
      {hasSearched && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5 bg-white/[0.04] border border-white/10 p-1 rounded-2xl">
            {SOURCE_TABS.map((tab) => {
              const count = sourceCounts[tab.id] || 0;
              const active = activeSource === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveSource(tab.id)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-medium transition-colors cursor-pointer whitespace-nowrap flex items-center gap-1.5 ${
                    active
                      ? 'bg-white/16 text-white shadow-sm'
                      : 'text-white/60 hover:text-white hover:bg-white/[0.05]'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className="font-mono-tabular text-[11px] opacity-70">{count}</span>
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {filteredResults.length > 0 && (
              <button
                type="button"
                onClick={() => handleSelectSameChannelVisible('all')}
                className="px-3 py-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 text-xs text-white/85 flex items-center gap-1.5 cursor-pointer"
              >
                {filteredResults.every((r) => selectedIds.has(r.id)) ? (
                  <CheckSquare className="w-3.5 h-3.5" style={{ color: activePalette.primary }} />
                ) : (
                  <Square className="w-3.5 h-3.5" />
                )}
                <span>全选当前列表 ({filteredResults.length})</span>
              </button>
            )}
            <span className="text-xs text-white/50 font-mono-tabular">
              共 {filteredResults.length} 条结果
            </span>
          </div>
        </div>
      )}

      {/* Selected Items Sticky Batch Action Toolbar */}
      {selectedItems.length > 0 && (
        <div className="sticky top-3 z-30 rounded-2xl bg-[#180710]/92 backdrop-blur-2xl border border-white/20 px-4 py-3 flex flex-wrap items-center justify-between gap-3 shadow-2xl">
          <div className="flex items-center gap-2.5">
            <span className="text-sm font-semibold text-white">
              已勾选 {selectedItems.length} 首歌曲
            </span>
            <span className="px-2 py-0.5 rounded-md bg-white/10 text-xs text-white/80">
              {selectedChannelDescription}
            </span>
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="text-xs text-white/55 hover:text-white underline cursor-pointer"
            >
              清空勾选
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={batchImporting || batchDownloadState?.active}
              onClick={() => void handleBatchImportSelected(selectedItems)}
              className="h-9 px-3.5 rounded-xl bg-white/10 hover:bg-white/18 border border-white/15 text-xs font-medium text-white flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {batchImporting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>正在批量入库...</span>
                </>
              ) : (
                <>
                  <Plus className="w-3.5 h-3.5" />
                  <span>共同入库 ({selectedItems.length}首)</span>
                </>
              )}
            </button>

            <button
              type="button"
              disabled={batchDownloadState?.active || batchImporting}
              onClick={() =>
                void startConcurrentBatchDownload(
                  selectedItems,
                  `共同下载已选 (${selectedItems.length}首)`
                )
              }
              className="h-9 px-4 rounded-xl text-xs font-semibold text-white flex items-center gap-1.5 shadow-lg disabled:opacity-55 cursor-pointer"
              style={{
                background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
              }}
            >
              {batchDownloadState?.active ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>
                    共同下载中 {batchDownloadState.completed}/{batchDownloadState.total}
                  </span>
                </>
              ) : (
                <>
                  <Download className="w-3.5 h-3.5" />
                  <span>共同开始下载 MP3 ({selectedItems.length}首)</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {/* Error Message */}
      {searchError && (
        <div className="rounded-2xl bg-rose-500/15 border border-rose-400/30 px-4 py-3 text-sm text-rose-100">
          {searchError}
        </div>
      )}

      {/* Results List */}
      {!hasSearched ? (
        <div className="rounded-3xl bg-white/[0.035] border border-white/10 p-10 text-center space-y-3">
          <div
            className="w-14 h-14 rounded-2xl mx-auto flex items-center justify-center"
            style={{ backgroundColor: `${activePalette.primary}25` }}
          >
            <Headphones className="w-7 h-7" style={{ color: activePalette.primary }} />
          </div>
          <h2 className="text-lg font-semibold text-white">
            支持单首搜歌与多条批量搜歌，同渠道原曲 MP3 共同开下
          </h2>
          <p className="text-sm text-white/55 max-w-lg mx-auto">
            可切换到「多条批量搜索」一次输入多首歌曲名称并行检索；检索完成后，可直接在上方按同一渠道一键共同开始下载，或勾选任意多首歌曲同时下载。
          </p>
        </div>
      ) : isSearching ? (
        <div className="rounded-3xl bg-white/[0.035] border border-white/10 p-12 flex flex-col items-center justify-center gap-3">
          <Loader2 className="w-8 h-8 animate-spin" style={{ color: activePalette.primary }} />
          <p className="text-sm text-white/75">
            {searchProgressText || `正在聚合全网曲库检索「${query.trim()}」...`}
          </p>
        </div>
      ) : filteredResults.length === 0 ? (
        <div className="rounded-3xl bg-white/[0.035] border border-white/10 p-10 text-center space-y-2">
          <Music className="w-8 h-8 text-white/35 mx-auto" />
          <p className="text-sm font-medium text-white/80">未检索到匹配的曲目</p>
          <p className="text-xs text-white/50">
            建议尝试精简关键词（仅输入歌名），或切换「全网聚合」查看其他音源结果
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-2.5">
          {filteredResults.map((item) => {
            const resolved = resolvedMap[item.id];
            const dlPct = downloadProgressMap[item.id];
            const isDownloading = dlPct !== undefined;
            const isImporting = Boolean(importingIds[item.id]);
            const isImported = Boolean(importedIds[item.id]);
            const isSelected = selectedIds.has(item.id);
            const isPreviewing = previewItem?.id === item.id && previewPlaying;
            const isPreviewLoading = previewLoadingId === item.id;
            const coverSrc = resolved?.coverUrl || item.picUrl;

            return (
              <div
                key={item.id}
                className={`rounded-2xl border p-3 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors ${
                  isSelected
                    ? 'bg-white/[0.095] border-white/30'
                    : 'bg-white/[0.045] hover:bg-white/[0.075] border-white/10'
                }`}
              >
                {/* Checkbox + Track Info */}
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => toggleSelectItem(item.id)}
                    aria-label={isSelected ? `取消选择 ${item.title}` : `选择 ${item.title}`}
                    className="p-1 rounded-lg text-white/65 hover:text-white cursor-pointer shrink-0"
                  >
                    {isSelected ? (
                      <CheckSquare
                        className="w-5 h-5"
                        style={{ color: activePalette.primary }}
                      />
                    ) : (
                      <Square className="w-5 h-5 text-white/35 hover:text-white/70" />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => void handlePreviewToggle(item)}
                    className="relative w-12 h-12 sm:w-14 sm:h-14 rounded-xl overflow-hidden bg-black/40 border border-white/10 shrink-0 group cursor-pointer flex items-center justify-center"
                    title="点击试听"
                  >
                    {coverSrc ? (
                      <img
                        src={coverSrc}
                        alt={item.title}
                        referrerPolicy="no-referrer"
                        loading="lazy"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <Disc3 className="w-6 h-6 text-white/40" />
                    )}
                    <div
                      className={`absolute inset-0 bg-black/50 flex items-center justify-center transition-opacity ${
                        isPreviewing || isPreviewLoading
                          ? 'opacity-100'
                          : 'opacity-0 group-hover:opacity-100'
                      }`}
                    >
                      {isPreviewLoading ? (
                        <Loader2 className="w-5 h-5 text-white animate-spin" />
                      ) : isPreviewing ? (
                        <Pause className="w-5 h-5 text-white" fill="currentColor" />
                      ) : (
                        <Play className="w-5 h-5 text-white ml-0.5" fill="currentColor" />
                      )}
                    </div>
                  </button>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm sm:text-base font-semibold text-white truncate max-w-full">
                        {item.title}
                      </h3>
                      <span className="px-2 py-0.5 rounded-md bg-white/10 text-[11px] font-medium text-white/75 shrink-0">
                        {item.sourceLabel}
                      </span>
                      {searchedQueries.length > 1 && item.matchedQuery && (
                        <span
                          className="px-2 py-0.5 rounded-md text-[11px] font-medium text-white/90 shrink-0"
                          style={{ backgroundColor: `${activePalette.primary}35` }}
                        >
                          词: {item.matchedQuery}
                        </span>
                      )}
                      {item.matchedQuery &&
                        aiMatchByQuery[item.matchedQuery]?.bestCandidateId === item.id && (
                          <span
                            title={aiMatchByQuery[item.matchedQuery]?.reason}
                            className="px-2 py-0.5 rounded-md bg-amber-400/20 border border-amber-300/40 text-[11px] font-semibold text-amber-100 flex items-center gap-1 shrink-0"
                          >
                            <Sparkles className="w-3 h-3 text-amber-300" />
                            <span>AI 首选最适配</span>
                          </span>
                        )}
                      {item.matchedQuery &&
                        aiMatchByQuery[item.matchedQuery]?.bestCandidateId !== item.id &&
                        Object.values(
                          aiMatchByQuery[item.matchedQuery]?.perSourceBest || {}
                        ).includes(item.id) && (
                          <span
                            title={aiMatchByQuery[item.matchedQuery]?.reason}
                            className="px-2 py-0.5 rounded-md bg-white/12 border border-white/20 text-[11px] font-medium text-white/90 shrink-0"
                          >
                            AI 同渠道优选
                          </span>
                        )}
                      {resolved?.ok && resolved.bitrateKbps && (
                        <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-400/25 text-[11px] font-mono-tabular text-emerald-200 shrink-0">
                          {resolved.bitrateKbps} kbps MP3
                          {resolved.sizeBytes ? ` · ${formatFileSize(resolved.sizeBytes)}` : ''}
                        </span>
                      )}
                      {resolved?.isLikelyTrial && (
                        <span className="px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-400/30 text-[11px] text-amber-200 shrink-0">
                          可能为试听片段
                        </span>
                      )}
                    </div>
                    <p className="text-xs sm:text-sm text-white/65 truncate mt-0.5">
                      {item.artist}
                      {item.album ? ` · 《${item.album}》` : ''}
                      {item.durationSec ? ` · ${formatTime(item.durationSec)}` : ''}
                    </p>
                    {resolved && !resolved.ok && (
                      <p className="text-xs text-rose-300 mt-1">{resolved.error}</p>
                    )}
                  </div>
                </div>

                {/* Action Buttons */}
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handlePreviewToggle(item)}
                    disabled={isPreviewLoading}
                    className="h-9 px-3.5 rounded-xl bg-white/[0.07] hover:bg-white/[0.14] border border-white/12 text-xs font-medium text-white/90 flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    {isPreviewLoading ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : isPreviewing ? (
                      <Pause className="w-3.5 h-3.5" />
                    ) : (
                      <Play className="w-3.5 h-3.5" />
                    )}
                    <span>{isPreviewing ? '暂停试听' : '在线试听'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleImportAndPlay(item)}
                    disabled={isImporting || isDownloading}
                    className="h-9 px-3.5 rounded-xl bg-white/[0.08] hover:bg-white/[0.16] border border-white/15 text-xs font-medium text-white flex items-center gap-1.5 transition-colors disabled:opacity-60 cursor-pointer whitespace-nowrap"
                    title="下载原曲 MP3 并自动保存到「我的音乐」同时打开播放"
                  >
                    {isImporting ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>导入中...</span>
                      </>
                    ) : isImported ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-300" />
                        <span>已入库</span>
                      </>
                    ) : (
                      <>
                        <Plus className="w-3.5 h-3.5" />
                        <span>入库播放</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleDownloadMp3(item)}
                    disabled={isDownloading || isImporting}
                    className="h-9 px-4 rounded-xl text-xs font-semibold text-white flex items-center gap-1.5 shadow-md transition-transform active:scale-95 disabled:opacity-65 cursor-pointer whitespace-nowrap"
                    style={{
                      background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
                    }}
                  >
                    {isDownloading ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>{dlPct > 1 ? `下载 ${dlPct}%` : '获取原曲...'}</span>
                      </>
                    ) : (
                      <>
                        <Download className="w-3.5 h-3.5" />
                        <span>下载原曲 MP3</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
