import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, Type } from '@google/genai';
import { createAiRouter } from './server/ai/taskRoutes.ts';
import { isValidBuiltInMdxModelId } from './src/audio/mdxDsp.ts';
import {
  downloadRemoteImageAsDataUrl,
  searchArtistAvatarPortraits,
} from './server/artistAvatarSearch.ts';
import { searchAlbumCovers } from './server/albumCoverSearch.ts';
import {
  isSafePublicUrl,
  resolveWebSongAudio,
  sanitizeDownloadFilename,
  searchSongsAcrossWeb,
  WebMusicSourceId,
} from './server/musicWebSearch.ts';
import {
  AiMatchQueryGroupInput,
  matchBestSongsWithAi,
} from './server/musicAiMatch.ts';
import { searchLyricsAcrossSources } from './server/lyricsSearch.ts';
import {
  callProviderTextCompletion,
  extractJsonFromLlmText,
  getBuiltinGeminiApiKey,
  getBuiltinGeminiMissingReason,
  parseGeminiModelSpec,
  resolveEffectiveProviderWithKey,
} from './server/ai/providerClient.ts';
import {
  abortStemUploadSession,
  appendStemUploadChunk,
  cancelServerStemJob,
  commitStemUploadSession,
  createStemUploadSession,
  deleteServerStemJob,
  enqueueServerStemJob,
  ensureServerModelCached,
  getServerModelStatus,
  getServerStemDownloadPath,
  getServerStemJob,
  initStemJobQueue,
  listServerStemJobs,
  pauseServerStemJob,
  resumeServerStemJob,
} from './server/ai/stemJobQueue.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

function getGeminiClient(): GoogleGenAI {
  const apiKey = getBuiltinGeminiApiKey();
  if (!apiKey) {
    throw new Error(getBuiltinGeminiMissingReason());
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

interface ParsedSourceLine {
  raw: string;
  timestamps: string[];
  cleanText: string;
  isMeta: boolean;
}

interface TimedLyricEntry {
  timeSec: number;
  tag: string;
  text: string;
}

const LINE_TIME_TAG_RE = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const WORD_TIME_TAG_RE = /<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g;

function toSeconds(minStr: string, secStr: string, msStr?: string): number {
  const min = parseInt(minStr, 10) || 0;
  const sec = parseInt(secStr, 10) || 0;
  let ms = 0;
  if (msStr) {
    if (msStr.length === 1) ms = parseInt(msStr, 10) * 100;
    else if (msStr.length === 2) ms = parseInt(msStr, 10) * 10;
    else ms = parseInt(msStr.slice(0, 3), 10);
  }
  return min * 60 + sec + ms / 1000;
}

function parseTimedEntries(lrc: string): TimedLyricEntry[] {
  const entries: TimedLyricEntry[] = [];
  for (const rawLine of lrc.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || /^\[(ti|ar|al|by|offset|re|ve):/i.test(trimmed)) continue;

    const tags: { tag: string; sec: number }[] = [];
    let m: RegExpExecArray | null;
    LINE_TIME_TAG_RE.lastIndex = 0;
    while ((m = LINE_TIME_TAG_RE.exec(trimmed)) !== null) {
      tags.push({ tag: m[0], sec: toSeconds(m[1], m[2], m[3]) });
    }
    if (tags.length === 0) continue;
    const text = trimmed.replace(LINE_TIME_TAG_RE, '').trim();
    if (!text) continue;

    for (const t of tags) {
      entries.push({ timeSec: t.sec, tag: t.tag, text });
    }
  }
  return entries.sort((a, b) => a.timeSec - b.timeSec);
}

/**
 * Merges original LRC with a separate translated LRC (`tlyric`) by matching nearest timestamps.
 */
function mergeOriginalAndTranslatedLrc(origLrc: string, transLrc: string): string {
  const origEntries = parseTimedEntries(origLrc);
  const transEntries = parseTimedEntries(transLrc);
  if (origEntries.length === 0 || transEntries.length === 0) return origLrc;

  const lines: string[] = [];
  let transCursor = 0;

  for (const orig of origEntries) {
    lines.push(`${orig.tag}${orig.text}`);

    while (
      transCursor < transEntries.length &&
      transEntries[transCursor].timeSec < orig.timeSec - 0.35
    ) {
      transCursor++;
    }

    let bestMatch: TimedLyricEntry | null = null;
    let bestDiff = 0.35;
    for (let k = transCursor; k < transEntries.length; k++) {
      const cand = transEntries[k];
      const diff = Math.abs(cand.timeSec - orig.timeSec);
      if (diff <= bestDiff) {
        bestDiff = diff;
        bestMatch = cand;
      }
      if (cand.timeSec > orig.timeSec + 0.35) break;
    }

    if (bestMatch && bestMatch.text && bestMatch.text !== orig.text) {
      lines.push(`${orig.tag}${bestMatch.text}`);
    }
  }

  return lines.join('\n');
}

function parseSourceLines(rawLyrics: string): ParsedSourceLine[] {
  return rawLyrics.split(/\r?\n/).map((line) => {
    const trimmed = line.trim();
    if (!trimmed) {
      return { raw: '', timestamps: [], cleanText: '', isMeta: true };
    }
    if (/^\[(ti|ar|al|by|offset|re|ve):/i.test(trimmed)) {
      return { raw: trimmed, timestamps: [], cleanText: '', isMeta: true };
    }
    const timestamps: string[] = [];
    let m: RegExpExecArray | null;
    LINE_TIME_TAG_RE.lastIndex = 0;
    while ((m = LINE_TIME_TAG_RE.exec(trimmed)) !== null) {
      timestamps.push(m[0]);
    }
    const withoutLineTime = trimmed.replace(LINE_TIME_TAG_RE, '').trim();
    const cleanText = withoutLineTime.replace(WORD_TIME_TAG_RE, '').trim();
    return {
      raw: trimmed,
      timestamps,
      cleanText,
      isMeta: cleanText.length === 0,
    };
  });
}

function isPrimarilyChinese(text: string): boolean {
  const stripped = text.replace(/[\s\p{P}\d]/gu, '');
  if (!stripped) return true;
  const hanMatches = stripped.match(/[\u4e00-\u9fff]/g) || [];
  const kanaMatches = stripped.match(/[\u3040-\u30ff]/g) || [];
  if (kanaMatches.length > 0) return false;
  return hanMatches.length / stripped.length > 0.55;
}

interface UnifiedLyricResult {
  id: number;
  trackName: string;
  artistName: string;
  albumName: string;
  duration: number;
  syncedLyrics: string | null;
  plainLyrics: string | null;
  hasNativeTranslation?: boolean;
  source?: string;
}

async function fetchLrclibResults(
  query: string,
  title?: string,
  artist?: string
): Promise<UnifiedLyricResult[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const urls: string[] = [];
    if (title && artist) {
      urls.push(
        `https://lrclib.net/api/search?track_name=${encodeURIComponent(
          title
        )}&artist_name=${encodeURIComponent(artist)}`
      );
    }
    urls.push(`https://lrclib.net/api/search?q=${encodeURIComponent(query)}`);

    const settled = await Promise.allSettled(
      urls.map(async (url) => {
        const res = await fetch(url, {
          signal: controller.signal,
          headers: {
            Accept: 'application/json',
            'User-Agent': 'LUMINA-MUSIC/1.0',
          },
        });
        if (!res.ok) return [] as UnifiedLyricResult[];
        return (await res.json()) as UnifiedLyricResult[];
      })
    );

    const seen = new Set<number>();
    const out: UnifiedLyricResult[] = [];
    for (const s of settled) {
      if (s.status !== 'fulfilled') continue;
      for (const item of s.value) {
        if (!item || seen.has(item.id)) continue;
        if (!item.syncedLyrics?.trim() && !item.plainLyrics?.trim()) continue;
        seen.add(item.id);
        out.push({
          ...item,
          hasNativeTranslation: false,
          source: 'LRCLIB',
        });
      }
    }
    return out;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchNeteaseResults(query: string): Promise<UnifiedLyricResult[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const searchUrl = `https://music.163.com/api/search/get?s=${encodeURIComponent(
      query
    )}&type=1&limit=4`;
    const searchRes = await fetch(searchUrl, {
      signal: controller.signal,
      headers: {
        Referer: 'https://music.163.com/',
        'User-Agent': 'Mozilla/5.0',
      },
    });
    if (!searchRes.ok) return [];
    const searchJson = (await searchRes.json()) as {
      result?: {
        songs?: {
          id: number;
          name: string;
          duration: number;
          artists?: { name: string }[];
          album?: { name: string };
        }[];
      };
    };
    const songs = searchJson.result?.songs?.slice(0, 3) || [];
    if (songs.length === 0) return [];

    const lyricPromises = songs.map(async (song): Promise<UnifiedLyricResult | null> => {
      try {
        const lrcUrl = `https://music.163.com/api/song/lyric?id=${song.id}&lv=1&tv=1`;
        const lrcRes = await fetch(lrcUrl, {
          signal: controller.signal,
          headers: {
            Referer: 'https://music.163.com/',
            'User-Agent': 'Mozilla/5.0',
          },
        });
        if (!lrcRes.ok) return null;
        const lrcJson = (await lrcRes.json()) as {
          lrc?: { lyric?: string };
          tlyric?: { lyric?: string };
        };
        const orig = lrcJson.lrc?.lyric?.trim();
        if (!orig) return null;
        const trans = lrcJson.tlyric?.lyric?.trim();
        const hasTrans = Boolean(trans && parseTimedEntries(trans).length > 0);
        const merged = hasTrans && trans ? mergeOriginalAndTranslatedLrc(orig, trans) : orig;
        const isTimed = /\[\d{1,3}:\d{1,2}/.test(merged);

        return {
          id: 900000000 + song.id,
          trackName: song.name,
          artistName: song.artists?.map((a) => a.name).join(' / ') || '',
          albumName: song.album?.name || '',
          duration: Math.round((song.duration || 0) / 1000),
          syncedLyrics: isTimed ? merged : null,
          plainLyrics: isTimed ? null : merged,
          hasNativeTranslation: hasTrans,
          source: hasTrans ? '网易云双语' : '网易云',
        };
      } catch {
        return null;
      }
    });

    const resolved = await Promise.all(lyricPromises);
    return resolved.filter((x): x is UnifiedLyricResult => x !== null);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

const TARGET_LANGUAGE_PROMPTS: Record<string, string> = {
  'zh-CN':
    'Simplified Chinese (简体中文). Write deeply poetic, graceful, lyrical Chinese prose—honoring imagery, metaphor, emotional nuance, and rhythmic cadence (信、达、雅). Avoid stiff literal machine translation.',
  'zh-TW':
    'Traditional Chinese (繁體中文). Write deeply poetic, graceful, lyrical Traditional Chinese—honoring imagery, metaphor, emotional nuance, and rhythmic cadence (信、達、雅).',
  en: 'English. Write lyrical, poetic, natural-sounding English lines that preserve the imagery, rhythm, and emotional resonance of the song.',
  ja: 'Japanese (日本語). Write poetic, natural Japanese lyrics preserving emotional subtlety and lyrical imagery.',
};

const STYLE_INSTRUCTIONS: Record<string, string> = {
  poetic:
    '诗意翻译风格：具有诗歌般的美感与韵律（信、达、雅），语言自然优美，保留原歌词的核心意境与情感，绝不要机械逐字硬翻，保持每句行文凝练，适合歌唱韵律。',
  literal:
    '忠实直译风格：尽可能精准保持原文原始含义与句法对应，字词对应准确，不随意添加或省略语义。',
  natural:
    '自然意译风格：完全符合现代中文日常表达与口语听感习惯，通俗自然、流畅亲切、易懂易哼唱。',
  literary:
    '文学翻译风格：注重细腻情感、深远意境与文字修辞表现力，富有文学质感与唯美氛围。',
  bilingual:
    '中英双语对译风格：语言精炼，突出原词精髓与情感对照，适合双语同屏对照。',
};

async function startServer() {
  await initStemJobQueue();
  const app = express();
  const httpServer = http.createServer(app);

  // Serve ONNX Runtime Web WASM & worker modules cleanly from node_modules
  const ortDistDir = path.resolve(__dirname, 'node_modules/onnxruntime-web/dist');
  app.use(
    '/ort-wasm',
    express.static(ortDistDir, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('.wasm')) {
          res.setHeader('Content-Type', 'application/wasm');
        } else if (filePath.endsWith('.mjs') || filePath.endsWith('.js')) {
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
        }
        res.setHeader('Cache-Control', 'public, max-age=604800');
      },
    })
  );

  // Model metadata & cached ONNX weights download endpoint (avoids HuggingFace browser CORS)
  app.get('/api/stems/model/status', async (req, res) => {
    const modelId = typeof req.query.modelId === 'string' ? req.query.modelId : undefined;
    const status = await getServerModelStatus(modelId);
    res.json(status);
  });

  app.get('/api/stems/model', async (req, res) => {
    try {
      const modelId = typeof req.query.modelId === 'string' ? req.query.modelId : undefined;
      const modelPath = await ensureServerModelCached(modelId);
      const stat = await fsp.stat(modelPath);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      fs.createReadStream(modelPath).pipe(res);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : '无法加载 AI 分离模型',
      });
    }
  });

  function sanitizeServerRefineOptions(
    rawInput: unknown
  ): import('./src/types/music.ts').StemSeparationRefineOptions | undefined {
    let rawObj: Record<string, unknown> | null = null;
    if (typeof rawInput === 'string' && rawInput.trim()) {
      try {
        const parsed = JSON.parse(rawInput);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          rawObj = parsed as Record<string, unknown>;
        }
      } catch {
        return undefined;
      }
    } else if (rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)) {
      rawObj = rawInput as Record<string, unknown>;
    }
    if (!rawObj) return undefined;

    const qp =
      rawObj.qualityPreset === 'ultra-clean' ||
      rawObj.qualityPreset === 'preserve-harmony' ||
      rawObj.qualityPreset === 'balanced'
        ? rawObj.qualityPreset
        : undefined;
    const mdxModelId =
      typeof rawObj.mdxModelId === 'string' && isValidBuiltInMdxModelId(rawObj.mdxModelId)
        ? rawObj.mdxModelId
        : undefined;
    const clampOpt = (val: unknown, min: number, max: number) => {
      const n = Number(val);
      return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : undefined;
    };
    return {
      mdxModelId,
      qualityPreset: qp,
      subBassCutoffHz: clampOpt(rawObj.subBassCutoffHz, 0, 160),
      bleedSuppression: clampOpt(rawObj.bleedSuppression, 0, 1),
      centerVocalFocus: clampOpt(rawObj.centerVocalFocus, 0, 1),
      deEsserStrength: clampOpt(rawObj.deEsserStrength, 0, 1),
      reverbTailKeep: clampOpt(rawObj.reverbTailKeep, 0, 1),
      overlapSamples: clampOpt(rawObj.overlapSamples, 16384, 131072),
      aiProviderName:
        typeof rawObj.aiProviderName === 'string'
          ? rawObj.aiProviderName.slice(0, 80)
          : undefined,
      aiModelUsed:
        typeof rawObj.aiModelUsed === 'string'
          ? rawObj.aiModelUsed.slice(0, 120)
          : undefined,
      aiAdvisorSummary:
        typeof rawObj.aiAdvisorSummary === 'string'
          ? rawObj.aiAdvisorSummary.slice(0, 300)
          : undefined,
    };
  }

  // Chunked upload protocol (keeps each HTTP payload <= 4-8 MB so Cloud Run 32 MiB limit is never hit)
  app.post(
    '/api/stems/upload/init',
    express.json({ limit: '1mb' }),
    async (req, res) => {
      try {
        const body = req.body || {};
        const ext = typeof body.ext === 'string' ? body.ext : 'bin';
        const totalSize = Number(body.totalSize);
        const totalChunks = Number(body.totalChunks);
        const refineOptions = sanitizeServerRefineOptions(body.refineOptions);

        const session = await createStemUploadSession({
          ext,
          totalSize,
          totalChunks,
          taskId: typeof body.taskId === 'string' ? body.taskId : undefined,
          sourceTrackId: typeof body.trackId === 'string' ? body.trackId : undefined,
          sourceTrackTitle: typeof body.title === 'string' ? body.title : undefined,
          sourceTrackArtist: typeof body.artist === 'string' ? body.artist : undefined,
          refineOptions,
        });
        res.json(session);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : '初始化分片上传会话失败',
        });
      }
    }
  );

  app.post(
    '/api/stems/upload/:uploadId/chunk',
    express.raw({ type: '*/*', limit: '12mb' }),
    async (req, res) => {
      try {
        const body = req.body as Buffer;
        const index = Number(req.query.index);
        if (!Buffer.isBuffer(body) || body.length === 0) {
          res.status(400).json({ error: '未收到分片数据' });
          return;
        }
        const info = await appendStemUploadChunk(req.params.uploadId, index, body);
        res.json({ ok: true, ...info });
      } catch (err) {
        const msg = err instanceof Error ? err.message : '接收音频分片失败';
        const status = /不存在|过期/.test(msg) ? 404 : 400;
        res.status(status).json({ error: msg });
      }
    }
  );

  app.post(
    '/api/stems/upload/:uploadId/commit',
    express.json({ limit: '256kb' }),
    async (req, res) => {
      try {
        const job = await commitStemUploadSession(req.params.uploadId);
        res.json({ jobId: job.id, job });
      } catch (err) {
        const msg = err instanceof Error ? err.message : '提交分片合并任务失败';
        const status = /不存在|过期/.test(msg) ? 404 : 400;
        res.status(status).json({ error: msg });
      }
    }
  );

  app.delete('/api/stems/upload/:uploadId', async (req, res) => {
    await abortStemUploadSession(req.params.uploadId);
    res.json({ ok: true });
  });

  // Persistent queued server-side AI stem separation endpoints (direct single-shot fallback for small files / tests)
  app.post(
    '/api/stems/separate',
    express.raw({ type: '*/*', limit: '150mb' }),
    async (req, res) => {
      try {
        const body = req.body as Buffer;
        if (!Buffer.isBuffer(body) || body.length === 0) {
          res.status(400).json({ error: '未收到音频文件数据' });
          return;
        }

        const ext = typeof req.query.ext === 'string' ? req.query.ext : 'bin';
        const taskId = typeof req.query.taskId === 'string' ? req.query.taskId : undefined;
        const sourceTrackId =
          typeof req.query.trackId === 'string' ? req.query.trackId : undefined;
        const sourceTrackTitle =
          typeof req.query.title === 'string' ? req.query.title : undefined;
        const sourceTrackArtist =
          typeof req.query.artist === 'string' ? req.query.artist : undefined;

        const refineOptions = sanitizeServerRefineOptions(req.query.refine);

        const job = await enqueueServerStemJob({
          audioBuffer: body,
          ext,
          taskId,
          sourceTrackId,
          sourceTrackTitle,
          sourceTrackArtist,
          refineOptions,
        });

        res.json({ jobId: job.id, job });
      } catch (err) {
        res.status(500).json({
          error: err instanceof Error ? err.message : '创建分离任务失败',
        });
      }
    }
  );

  app.get('/api/stems/jobs', async (_req, res) => {
    const jobs = await listServerStemJobs();
    res.json({ jobs });
  });

  app.get('/api/stems/job/:jobId', async (req, res) => {
    const job = await getServerStemJob(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: '分离任务不存在或已过期' });
      return;
    }
    res.json(job);
  });

  app.post('/api/stems/job/:jobId/pause', async (req, res) => {
    const job = await pauseServerStemJob(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: '分离任务不存在' });
      return;
    }
    res.json({ ok: true, job });
  });

  app.post('/api/stems/job/:jobId/resume', async (req, res) => {
    try {
      const job = await resumeServerStemJob(req.params.jobId);
      if (!job) {
        res.status(404).json({ error: '分离任务不存在' });
        return;
      }
      res.json({ ok: true, job });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '恢复任务失败',
      });
    }
  });

  app.post('/api/stems/job/:jobId/cancel', async (req, res) => {
    const job = await cancelServerStemJob(req.params.jobId);
    if (!job) {
      res.status(404).json({ error: '分离任务不存在' });
      return;
    }
    res.json({ ok: true, job });
  });

  app.delete('/api/stems/job/:jobId', async (req, res) => {
    const ok = await deleteServerStemJob(req.params.jobId);
    res.json({ ok });
  });

  app.get('/api/stems/job/:jobId/download/:stem', async (req, res) => {
    const targetPath = await getServerStemDownloadPath(
      req.params.jobId,
      req.params.stem
    );
    if (!targetPath) {
      res.status(404).json({ error: '分离音轨尚未就绪或不存在' });
      return;
    }
    const stat = await fsp.stat(targetPath);
    const totalSize = stat.size;
    const ext = path.extname(targetPath).toLowerCase();
    res.setHeader('Content-Type', ext === '.flac' ? 'audio/flac' : 'audio/wav');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'no-store, no-transform');
    res.setHeader('X-Accel-Buffering', 'no');

    const rangeHeader = req.headers.range;
    if (typeof rangeHeader === 'string' && rangeHeader.trim()) {
      const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
      if (!match) {
        res.setHeader('Content-Range', `bytes */${totalSize}`);
        res.status(416).end();
        return;
      }

      let start = match[1] ? Number(match[1]) : NaN;
      let end = match[2] ? Number(match[2]) : NaN;

      if (Number.isNaN(start) && !Number.isNaN(end)) {
        // Suffix byte range: bytes=-500
        start = Math.max(0, totalSize - end);
        end = totalSize - 1;
      } else {
        if (Number.isNaN(start)) start = 0;
        if (Number.isNaN(end) || end >= totalSize) end = totalSize - 1;
      }

      if (start < 0 || start >= totalSize || end < start) {
        res.setHeader('Content-Range', `bytes */${totalSize}`);
        res.status(416).end();
        return;
      }

      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
      res.setHeader('Content-Length', String(end - start + 1));
      res.flushHeaders();
      const stream = fs.createReadStream(targetPath, {
        start,
        end,
        highWaterMark: 64 * 1024,
      });
      stream.on('error', () => {
        if (!res.destroyed) res.destroy();
      });
      res.on('close', () => {
        stream.destroy();
      });
      stream.pipe(res);
      return;
    }

    res.setHeader('Content-Length', String(totalSize));
    res.flushHeaders();
    const stream = fs.createReadStream(targetPath, { highWaterMark: 64 * 1024 });
    stream.on('error', () => {
      if (!res.destroyed) res.destroy();
    });
    res.on('close', () => {
      stream.destroy();
    });
    stream.pipe(res);
  });

  app.use('/api/ai', createAiRouter());

  app.use(express.json({ limit: '1mb' }));

  // Multi-source lyric search (aggregates native bilingual sources + LRCLIB)
  app.get('/api/lyrics/search', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const title = typeof req.query.title === 'string' ? req.query.title.trim() : '';
    const artist = typeof req.query.artist === 'string' ? req.query.artist.trim() : '';
    if (!q) {
      res.status(400).json({ error: '缺少搜索关键词' });
      return;
    }

    try {
      const combined = await searchLyricsAcrossSources({
        q,
        title: title || undefined,
        artist: artist || undefined,
      });

      res.json(combined);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : '歌词检索服务暂时不可用',
      });
    }
  });

  // Web artist portrait search & safe server-side auto-download proxy
  app.get('/api/artist-avatar', async (req, res) => {
    const mode = typeof req.query.mode === 'string' ? req.query.mode.trim() : '';
    if (mode === 'download') {
      const targetUrl =
        typeof req.query.url === 'string' ? req.query.url.trim() : '';
      if (!targetUrl) {
        res.status(400).json({ ok: false, error: '缺少图像地址' });
        return;
      }
      const downloadedDataUrl = await downloadRemoteImageAsDataUrl(targetUrl);
      if (!downloadedDataUrl) {
        res.status(422).json({ ok: false, error: '下载图像失败或地址受限' });
        return;
      }
      res.json({ ok: true, downloadedDataUrl, sourceUrl: targetUrl });
      return;
    }

    const name = typeof req.query.name === 'string' ? req.query.name.trim() : '';
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const auto = req.query.auto !== '0';

    try {
      const result = await searchArtistAvatarPortraits({
        name: name || q,
        customQuery: q || undefined,
        autoDownload: auto,
      });
      res.json(result);
    } catch (err) {
      res.status(502).json({
        ok: false,
        candidates: [],
        error: err instanceof Error ? err.message : '歌手头像搜索引擎暂时不可用',
      });
    }
  });

  // High-resolution album cover search & safe server-side download proxy
  app.get('/api/album-cover', async (req, res) => {
    const mode = typeof req.query.mode === 'string' ? req.query.mode.trim() : '';
    if (mode === 'download') {
      const targetUrl =
        typeof req.query.url === 'string' ? req.query.url.trim() : '';
      if (!targetUrl) {
        res.status(400).json({ ok: false, error: '缺少专辑封面图片地址' });
        return;
      }
      const downloadedDataUrl = await downloadRemoteImageAsDataUrl(targetUrl);
      if (!downloadedDataUrl) {
        res.status(422).json({ ok: false, error: '下载封面图片失败或地址受限，请尝试其他封面' });
        return;
      }
      res.json({ ok: true, downloadedDataUrl, sourceUrl: targetUrl });
      return;
    }

    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const title = typeof req.query.title === 'string' ? req.query.title.trim() : '';
    const artist = typeof req.query.artist === 'string' ? req.query.artist.trim() : '';
    const album = typeof req.query.album === 'string' ? req.query.album.trim() : '';

    try {
      const result = await searchAlbumCovers({ query: q, title, artist, album });
      res.json(result);
    } catch (err) {
      res.status(502).json({
        ok: false,
        candidates: [],
        error: err instanceof Error ? err.message : '专辑封面搜索引擎暂时不可用',
      });
    }
  });

  // Multi-source full-web song search & MP3 stream/download proxy
  const VALID_WEB_SOURCES = new Set<WebMusicSourceId>(['netease', 'joox', 'kuwo', 'kugou', 'audius']);

  app.get('/api/music/search', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const srcRaw = typeof req.query.source === 'string' ? req.query.source.trim() : 'all';
    if (!q) {
      res.status(400).json({ error: '请输入要搜索的歌曲名称或歌手' });
      return;
    }
    const sourceFilter: WebMusicSourceId | 'all' = VALID_WEB_SOURCES.has(srcRaw as WebMusicSourceId)
      ? (srcRaw as WebMusicSourceId)
      : 'all';

    try {
      const results = await searchSongsAcrossWeb(q, sourceFilter);
      res.json({ ok: true, query: q, results });
    } catch (err) {
      res.status(502).json({
        ok: false,
        results: [],
        error: err instanceof Error ? err.message : '全网搜歌服务暂时不可用，请稍后重试',
      });
    }
  });

  app.post('/api/music/ai-match', async (req, res) => {
    try {
      const rawGroups = Array.isArray(req.body?.queries)
        ? (req.body.queries as AiMatchQueryGroupInput[])
        : [];
      const providerId =
        typeof req.body?.providerId === 'string' ? req.body.providerId.trim() : undefined;
      const modelName =
        typeof req.body?.modelName === 'string' ? req.body.modelName.trim() : undefined;

      if (rawGroups.length === 0) {
        res.status(400).json({ ok: false, error: '缺少待匹配的歌曲搜索列表' });
        return;
      }

      const result = await matchBestSongsWithAi({
        groups: rawGroups,
        providerId,
        modelName,
      });

      res.json({
        ok: true,
        ...result,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI 智能选曲服务暂时不可用';
      const statusCode = /GEMINI_API_KEY|API Key|400|403|禁用|未找到/.test(msg) ? 400 : 502;
      res.status(statusCode).json({
        ok: false,
        error: msg,
      });
    }
  });

  app.get('/api/music/resolve', async (req, res) => {
    const source = typeof req.query.source === 'string' ? req.query.source.trim() : '';
    const urlId = typeof req.query.urlId === 'string' ? req.query.urlId.trim() : '';
    const picId = typeof req.query.picId === 'string' ? req.query.picId.trim() : undefined;
    const lyricId = typeof req.query.lyricId === 'string' ? req.query.lyricId.trim() : undefined;
    const br = Number(req.query.br) || 320;

    if (!VALID_WEB_SOURCES.has(source as WebMusicSourceId) || !urlId) {
      res.status(400).json({ ok: false, error: '缺少有效的音乐来源或曲目 ID' });
      return;
    }

    try {
      const resolved = await resolveWebSongAudio({
        source: source as WebMusicSourceId,
        urlId,
        picId,
        lyricId,
        br,
      });
      res.json(resolved);
    } catch (err) {
      res.status(502).json({
        ok: false,
        error: err instanceof Error ? err.message : '解析原曲 MP3 地址失败',
      });
    }
  });

  app.get('/api/music/download', async (req, res) => {
    const source = typeof req.query.source === 'string' ? req.query.source.trim() : '';
    const urlId = typeof req.query.urlId === 'string' ? req.query.urlId.trim() : '';
    const title = typeof req.query.title === 'string' ? req.query.title.trim() : 'track';
    const artist = typeof req.query.artist === 'string' ? req.query.artist.trim() : '';
    const br = Number(req.query.br) || 320;
    const disposition = req.query.disposition === 'inline' ? 'inline' : 'attachment';

    if (!VALID_WEB_SOURCES.has(source as WebMusicSourceId) || !urlId) {
      res.status(400).json({ error: '缺少有效的音乐来源或曲目 ID' });
      return;
    }

    try {
      const resolved = await resolveWebSongAudio({
        source: source as WebMusicSourceId,
        urlId,
        br,
      });
      if (!resolved.ok || !resolved.audioUrl) {
        res.status(404).json({
          error: resolved.error || '未能获取到可下载的原曲 MP3 文件，请尝试其他搜索结果',
        });
        return;
      }

      const safeUrl = await isSafePublicUrl(resolved.audioUrl);
      if (!safeUrl) {
        res.status(403).json({ error: '远程音频地址校验未通过' });
        return;
      }

      const upstreamHeaders: Record<string, string> = {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      };
      if (disposition === 'inline' && typeof req.headers.range === 'string') {
        upstreamHeaders.Range = req.headers.range;
      }

      const controller = new AbortController();
      req.on('close', () => controller.abort());

      const upstream = await fetch(safeUrl.toString(), {
        signal: controller.signal,
        redirect: 'follow',
        headers: upstreamHeaders,
      });

      if (!upstream.ok && upstream.status !== 206) {
        res.status(502).json({ error: `音频源响应异常 (${upstream.status})` });
        return;
      }

      const finalSafe = await isSafePublicUrl(upstream.url || safeUrl.toString());
      if (!finalSafe) {
        res.status(403).json({ error: '重定向音频地址未通过安全校验' });
        return;
      }

      const rawBaseName = artist ? `${title} - ${artist}` : title;
      const safeFileName = `${sanitizeDownloadFilename(rawBaseName, 'lumina-song')}.mp3`;
      const asciiFallback = safeFileName.replace(/[^\x20-\x7E]/g, '_') || 'track.mp3';

      const contentType = upstream.headers.get('content-type') || 'audio/mpeg';
      const contentLength = upstream.headers.get('content-length');
      const contentRange = upstream.headers.get('content-range');
      const acceptRanges = upstream.headers.get('accept-ranges');

      res.status(upstream.status);
      res.setHeader(
        'Content-Type',
        contentType.includes('audio') ? contentType : 'audio/mpeg'
      );
      if (contentLength) res.setHeader('Content-Length', contentLength);
      if (contentRange) res.setHeader('Content-Range', contentRange);
      if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);
      res.setHeader(
        'Content-Disposition',
        `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(
          safeFileName
        )}`
      );

      if (!upstream.body) {
        const buf = Buffer.from(await upstream.arrayBuffer());
        res.send(buf);
        return;
      }

      const { Readable } = await import('node:stream');
      const nodeStream = Readable.fromWeb(
        upstream.body as unknown as import('node:stream/web').ReadableStream
      );
      nodeStream.on('error', () => {
        if (!res.headersSent) res.status(502).end();
        else res.destroy();
      });
      nodeStream.pipe(res);
    } catch (err) {
      if (!res.headersSent) {
        res.status(502).json({
          error: err instanceof Error ? err.message : '原曲 MP3 下载代理失败',
        });
      }
    }
  });

  // Poetic Gemini translation preserving exact LRC timestamps and word tags
  app.post('/api/lyrics/translate', async (req, res) => {
    try {
      const rawLyrics = typeof req.body?.rawLyrics === 'string' ? req.body.rawLyrics : '';
      const trackTitle = typeof req.body?.trackTitle === 'string' ? req.body.trackTitle : '';
      const artistName = typeof req.body?.artistName === 'string' ? req.body.artistName : '';
      const targetLanguage =
        typeof req.body?.targetLanguage === 'string' &&
        TARGET_LANGUAGE_PROMPTS[req.body.targetLanguage]
          ? req.body.targetLanguage
          : 'zh-CN';

      if (!rawLyrics.trim()) {
        res.status(400).json({ error: '歌词内容为空' });
        return;
      }

      const parsed = parseSourceLines(rawLyrics);
      const translatable: { idx: number; text: string }[] = [];

      for (let i = 0; i < parsed.length; i++) {
        const item = parsed[i];
        if (!item.isMeta && item.cleanText) {
          translatable.push({ idx: i, text: item.cleanText });
        }
      }

      if (translatable.length === 0) {
        res.json({ bilingualLyrics: rawLyrics, translatedCount: 0, skippedReason: 'no_lines' });
        return;
      }

      let bilingualPairs = 0;
      for (let i = 0; i < parsed.length; i++) {
        if (/\s+\/\/\s+|\s+\|\s+/.test(parsed[i].cleanText)) bilingualPairs++;
        if (
          i > 0 &&
          parsed[i].timestamps.length > 0 &&
          parsed[i - 1].timestamps.length > 0 &&
          parsed[i].timestamps[0] === parsed[i - 1].timestamps[0]
        ) {
          bilingualPairs++;
        }
      }
      if (bilingualPairs >= 3) {
        res.json({
          bilingualLyrics: rawLyrics,
          translatedCount: 0,
          skippedReason: 'already_bilingual',
        });
        return;
      }

      const combinedSample = translatable.map((t) => t.text).join(' ');
      if (
        (targetLanguage === 'zh-CN' || targetLanguage === 'zh-TW') &&
        isPrimarilyChinese(combinedSample)
      ) {
        res.json({
          bilingualLyrics: rawLyrics,
          translatedCount: 0,
          skippedReason: 'already_target_language',
        });
        return;
      }

      const style =
        typeof req.body?.style === 'string' && STYLE_INSTRUCTIONS[req.body.style]
          ? req.body.style
          : 'poetic';
      const providerId =
        typeof req.body?.providerId === 'string' ? req.body.providerId.trim() : '';
      const modelName =
        typeof req.body?.modelName === 'string' ? req.body.modelName.trim() : '';

      const langInstruction = TARGET_LANGUAGE_PROMPTS[targetLanguage];
      const styleInstruction = STYLE_INSTRUCTIONS[style];
      let translations: { idx: number; translation: string }[] = [];
      let actualProviderName = '内置 Gemini';
      let actualModelUsed = 'gemini-4-hydrogen';

      const resolvedRes = await resolveEffectiveProviderWithKey(providerId || undefined);
      if (!resolvedRes.ok) {
        res.status(400).json({ error: resolvedRes.error });
        return;
      }

      if (!resolvedRes.isBuiltin) {
        const effectiveModel = (modelName || resolvedRes.provider.model || '').trim();
        actualProviderName = resolvedRes.provider.name;
        actualModelUsed = effectiveModel;

        const userPrompt = JSON.stringify({
          song: trackTitle,
          artist: artistName,
          targetLanguage,
          style,
          lines: translatable,
        });
        const systemInstruction = `You are an acclaimed literary song lyricist and poetic translator.
Translate the given song lyrics line by line into ${langInstruction}.
Translation style requirement: ${styleInstruction}
Guidelines:
1. Capture the mood, poetic imagery, metaphors, and emotional flow of the entire song—avoid clunky word-for-word literalism.
2. Keep each translated line concise, musical, and singable in cadence so it pairs gracefully beneath the original lyric.
3. Keep recurring chorus lines consistent in phrasing and tone across the whole song.
4. If a line is already in the target language, purely vocalizations ("Ooh", "Ah", "La la la", "Yeah"), or instrumental/credit metadata ("Instrumental", "作曲", "作词"), return an empty string "" for translation.
5. Preserve the exact idx for every item in the input array; never merge or skip indices.
6. Return strictly a valid JSON object matching this exact schema (not a markdown block or bare array):
{"translations": [{"idx": 0, "translation": "..."}]}`;

        const responseText = await callProviderTextCompletion({
          provider: resolvedRes.provider,
          apiKey: resolvedRes.apiKey,
          modelOverride: effectiveModel,
          systemInstruction,
          userPrompt,
          expectJson: true,
        });

        const parsedJson = extractJsonFromLlmText<unknown>(responseText);
        if (Array.isArray(parsedJson)) {
          translations = parsedJson as { idx: number; translation: string }[];
        } else if (parsedJson && typeof parsedJson === 'object') {
          const obj = parsedJson as Record<string, unknown>;
          const candidateArr =
            obj.translations ??
            obj.items ??
            obj.lines ??
            obj.results ??
            obj.data ??
            Object.values(obj).find((v) => Array.isArray(v));
          if (Array.isArray(candidateArr)) {
            translations = candidateArr as { idx: number; translation: string }[];
          }
        }

        if (!Array.isArray(translations) || translations.length === 0) {
          throw new Error(
            `${resolvedRes.provider.name} (${effectiveModel}) 返回的翻译 JSON 格式缺少 translations 数组，请重试`
          );
        }
      } else {
        const ai = getGeminiClient();
        const { baseModel, thinkingLevel } = parseGeminiModelSpec(
          modelName && (modelName.startsWith('gemini-') || modelName === '__builtin_auto_ensemble__')
            ? modelName
            : 'gemini-4-hydrogen'
        );
        actualProviderName = '原生态 Google Gemini';
        actualModelUsed = baseModel;

        const response = await ai.models.generateContent({
          model: baseModel,
          contents: JSON.stringify({
            song: trackTitle,
            artist: artistName,
            targetLanguage,
            style,
            lines: translatable,
          }),
          config: {
            ...(thinkingLevel ? { thinkingConfig: { thinkingLevel } } : {}),
            systemInstruction: `You are an acclaimed literary song lyricist and poetic translator.
Translate the given song lyrics line by line into ${langInstruction}.
Translation style requirement: ${styleInstruction}
Guidelines for poetic beauty:
1. Capture the mood, poetic imagery, metaphors, and emotional flow of the entire song—avoid clunky word-for-word literalism.
2. Keep each translated line concise, musical, and singable in cadence so it pairs gracefully beneath the original lyric.
3. Keep recurring chorus lines consistent in phrasing and tone across the whole song.
4. If a line is already in the target language, purely vocalizations ("Ooh", "Ah", "La la la", "Yeah"), or instrumental/credit metadata ("Instrumental", "作曲", "作词"), return an empty string "" for translation.
5. Preserve the exact idx for every item in the input array; never merge or skip indices.`,
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  idx: { type: Type.INTEGER },
                  translation: { type: Type.STRING },
                },
                required: ['idx', 'translation'],
              },
            },
          },
        });

        const jsonText = (response.text ?? '[]').trim();
        translations = JSON.parse(jsonText) as { idx: number; translation: string }[];
      }
      const transMap = new Map<number, string>();
      for (const item of translations) {
        if (typeof item.idx === 'number' && typeof item.translation === 'string') {
          transMap.set(item.idx, item.translation.trim());
        }
      }

      const outputLines: string[] = [];
      let translatedCount = 0;

      for (let i = 0; i < parsed.length; i++) {
        const line = parsed[i];
        if (!line.raw) continue;
        if (line.isMeta) {
          outputLines.push(line.raw);
          continue;
        }

        const translated = transMap.get(i);
        if (translated && translated !== line.cleanText) {
          translatedCount++;
          if (line.timestamps.length > 0) {
            outputLines.push(line.raw);
            outputLines.push(`${line.timestamps.join('')}${translated}`);
          } else {
            outputLines.push(`${line.raw} // ${translated}`);
          }
        } else {
          outputLines.push(line.raw);
        }
      }

      res.json({
        bilingualLyrics: outputLines.join('\n'),
        translatedCount,
        providerName: actualProviderName,
        modelUsed: actualModelUsed,
      });
    } catch (err) {
      console.error('Lyrics translate error:', err);
      res.status(500).json({
        error: err instanceof Error ? err.message : '歌词翻译失败，请稍后重试',
      });
    }
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const disableHmr = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: !disableHmr,
        ws: { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`LUMINA MUSIC server listening on http://0.0.0.0:${PORT}`);
  });
  httpServer.keepAliveTimeout = 65_000;
  httpServer.headersTimeout = 66_000;
  httpServer.requestTimeout = 600_000;
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
