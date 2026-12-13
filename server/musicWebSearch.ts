import dns from 'node:dns/promises';
import net from 'node:net';

export type WebMusicSourceId = 'netease' | 'joox' | 'kuwo' | 'audius';

export interface WebSongSearchResult {
  id: string;
  source: WebMusicSourceId;
  sourceLabel: string;
  title: string;
  artist: string;
  album: string;
  durationSec?: number;
  picId?: string;
  picUrl?: string;
  urlId: string;
  lyricId?: string;
}

export interface WebSongResolveResult {
  ok: boolean;
  source: WebMusicSourceId;
  urlId: string;
  audioUrl: string;
  bitrateKbps?: number;
  sizeBytes?: number;
  mimeType: string;
  isLikelyTrial?: boolean;
  coverUrl?: string;
  lyricsRaw?: string;
  error?: string;
}

const SEARCH_TIMEOUT_MS = 6500;
const RESOLVE_TIMEOUT_MS = 6500;
const GDSTUDIO_API = 'https://music-api.gdstudio.xyz/api.php';

function isPrivateOrBlockedIp(ip: string): boolean {
  if (!ip) return true;
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
    return false;
  }
  const lower = ip.toLowerCase();
  return (
    lower === '::1' ||
    lower === '::' ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    lower.startsWith('fe80') ||
    lower.startsWith('::ffff:127.') ||
    lower.startsWith('::ffff:10.') ||
    lower.startsWith('::ffff:192.168.') ||
    lower.startsWith('::ffff:169.254.')
  );
}

export async function isSafePublicUrl(rawUrl: string): Promise<URL | null> {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (
      !host ||
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal')
    ) {
      return null;
    }
    if (net.isIP(host)) {
      return isPrivateOrBlockedIp(host) ? null : parsed;
    }
    const records = await dns.lookup(host, { all: true }).catch(() => []);
    if (records.length > 0 && records.some((r) => isPrivateOrBlockedIp(r.address))) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function decodeHtmlEntities(str: string): string {
  return (str || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\\u0026/gi, '&')
    .trim();
}

/**
 * Safely converts Kuwo's single-quoted pseudo-JSON response into standard JSON without eval.
 */
function parseKuwoPseudoJson(raw: string): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'string') return null;
  let out = '';
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inSingle) {
      if (ch === '\\' && i + 1 < raw.length) {
        const next = raw[i + 1];
        if (next === "'") {
          out += "'";
          i++;
          continue;
        }
        if (next === '"') {
          out += '\\"';
          i++;
          continue;
        }
        out += ch + next;
        i++;
        continue;
      }
      if (ch === "'") {
        inSingle = false;
        out += '"';
      } else if (ch === '"') {
        out += '\\"';
      } else if (ch === '\n') {
        out += '\\n';
      } else if (ch === '\r') {
        out += '\\r';
      } else {
        out += ch;
      }
    } else if (inDouble) {
      out += ch;
      if (ch === '\\' && i + 1 < raw.length) {
        out += raw[++i];
      } else if (ch === '"') {
        inDouble = false;
      }
    } else {
      if (ch === "'") {
        inSingle = true;
        out += '"';
      } else {
        if (ch === '"') inDouble = true;
        out += ch;
      }
    }
  }
  try {
    return JSON.parse(out) as Record<string, unknown>;
  } catch {
    return null;
  }
}

interface GdStudioSearchItem {
  id?: string | number;
  name?: string;
  artist?: string[] | string;
  album?: string;
  pic_id?: string | number;
  url_id?: string | number;
  lyric_id?: string | number;
}

async function searchGdStudioSource(
  source: 'netease' | 'joox',
  query: string,
  count: number,
  signal: AbortSignal
): Promise<WebSongSearchResult[]> {
  const url = `${GDSTUDIO_API}?types=search&source=${source}&name=${encodeURIComponent(
    query
  )}&count=${count}`;
  const res = await fetch(url, {
    signal,
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      Accept: 'application/json',
    },
  });
  if (!res.ok) return [];
  const data = (await res.json()) as unknown;
  if (!Array.isArray(data)) return [];

  const sourceLabel = source === 'netease' ? '网易云音乐' : 'JOOX 曲库';
  return (data as GdStudioSearchItem[])
    .filter((item) => item && item.name && (item.url_id || item.id))
    .slice(0, count)
    .map((item) => {
      const urlId = String(item.url_id ?? item.id ?? '');
      const artistStr = Array.isArray(item.artist)
        ? item.artist.join(' / ')
        : typeof item.artist === 'string'
        ? item.artist
        : '未知歌手';
      const picId = item.pic_id ? String(item.pic_id) : undefined;
      const picUrl =
        source === 'joox' && picId
          ? `https://image.joox.com/JOOXcover/0/${encodeURIComponent(picId)}/500`
          : undefined;

      return {
        id: `${source}:${urlId}`,
        source,
        sourceLabel,
        title: decodeHtmlEntities(String(item.name || '')),
        artist: decodeHtmlEntities(artistStr),
        album: decodeHtmlEntities(String(item.album || '')),
        picId,
        picUrl,
        urlId,
        lyricId: item.lyric_id ? String(item.lyric_id) : urlId,
      };
    });
}

async function searchKuwo(
  query: string,
  count: number,
  signal: AbortSignal
): Promise<WebSongSearchResult[]> {
  const url = `https://search.kuwo.cn/r.s?all=${encodeURIComponent(
    query
  )}&ft=music&client=kt&cluster=0&pn=0&rn=${count}&rformat=json&encoding=utf8`;
  const res = await fetch(url, {
    signal,
    headers: {
      'User-Agent': 'Mozilla/5.0',
      Referer: 'https://www.kuwo.cn/',
    },
  });
  if (!res.ok) return [];
  const text = await res.text();
  const parsed = parseKuwoPseudoJson(text);
  const list = Array.isArray(parsed?.abslist)
    ? (parsed.abslist as Record<string, unknown>[])
    : [];

  return list
    .map((item): WebSongSearchResult | null => {
      const rawId = String(item.MUSICRID || item.DC_TARGETID || '').replace(/^MUSIC_/, '');
      const title = decodeHtmlEntities(String(item.SONGNAME || item.NAME || ''));
      if (!rawId || !title) return null;
      const artist = decodeHtmlEntities(String(item.ARTIST || '未知歌手'));
      const album = decodeHtmlEntities(String(item.ALBUM || ''));
      const durationNum = Number(item.DURATION);
      const shortPic = String(item.web_albumpic_short || item.hts_MVPIC || '').trim();
      let picUrl: string | undefined;
      if (shortPic.startsWith('http')) {
        picUrl = shortPic;
      } else if (shortPic) {
        picUrl = `https://img2.kuwo.cn/star/albumcover/${shortPic.replace(/^\/+/, '')}`;
      }

      return {
        id: `kuwo:${rawId}`,
        source: 'kuwo',
        sourceLabel: '酷我音乐',
        title,
        artist,
        album,
        durationSec: Number.isFinite(durationNum) && durationNum > 0 ? durationNum : undefined,
        picUrl,
        urlId: rawId,
        lyricId: rawId,
      };
    })
    .filter((x): x is WebSongSearchResult => x !== null);
}

async function searchAudius(
  query: string,
  count: number,
  signal: AbortSignal
): Promise<WebSongSearchResult[]> {
  const url = `https://api.audius.co/v1/tracks/search?query=${encodeURIComponent(
    query
  )}&app_name=LUMINA&limit=${count}`;
  const res = await fetch(url, {
    signal,
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) return [];
  const json = (await res.json()) as {
    data?: Array<{
      id?: string;
      title?: string;
      duration?: number;
      user?: { name?: string };
      artwork?: { '480x480'?: string; '150x150'?: string };
      genre?: string;
    }>;
  };
  const items = Array.isArray(json.data) ? json.data : [];
  return items
    .filter((t) => t && t.id && t.title)
    .slice(0, count)
    .map((t) => ({
      id: `audius:${t.id}`,
      source: 'audius',
      sourceLabel: 'Audius 全球曲库',
      title: String(t.title || ''),
      artist: String(t.user?.name || 'Independent Artist'),
      album: String(t.genre || 'Single'),
      durationSec:
        typeof t.duration === 'number' && Number.isFinite(t.duration) ? t.duration : undefined,
      picUrl: t.artwork?.['480x480'] || t.artwork?.['150x150'],
      urlId: String(t.id),
    }));
}

function scoreMatch(item: WebSongSearchResult, query: string): number {
  const q = query.trim().toLowerCase();
  const title = item.title.toLowerCase();
  const artist = item.artist.toLowerCase();
  let score = 0;

  if (title === q) score += 100;
  else if (title.startsWith(q)) score += 60;
  else if (title.includes(q)) score += 35;

  if (`${title} ${artist}`.includes(q) || q.includes(title)) score += 25;

  // Prefer original recordings over covers/remixes unless explicitly searched
  const isCoverOrRemix = /(翻唱|cover|remix|dj|伴奏|铃声|live|现场|女声版|男声版)/i.test(
    item.title
  );
  if (!isCoverOrRemix && !/(cover|remix|dj|伴奏|铃声)/i.test(q)) {
    score += 20;
  }

  // Slight source priority for full 320kbps MP3 reliability
  if (item.source === 'joox') score += 12;
  else if (item.source === 'netease') score += 10;
  else if (item.source === 'kuwo') score += 8;

  return score;
}

export async function searchSongsAcrossWeb(
  query: string,
  sourceFilter?: WebMusicSourceId | 'all'
): Promise<WebSongSearchResult[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEARCH_TIMEOUT_MS);

  try {
    const want = (s: WebMusicSourceId) => !sourceFilter || sourceFilter === 'all' || sourceFilter === s;

    const tasks: Promise<WebSongSearchResult[]>[] = [];
    if (want('joox')) tasks.push(searchGdStudioSource('joox', trimmed, 10, controller.signal));
    if (want('netease')) tasks.push(searchGdStudioSource('netease', trimmed, 10, controller.signal));
    if (want('kuwo')) tasks.push(searchKuwo(trimmed, 8, controller.signal));
    if (want('audius')) tasks.push(searchAudius(trimmed, 5, controller.signal));

    const settled = await Promise.allSettled(tasks);
    const merged: WebSongSearchResult[] = [];
    const seenIds = new Set<string>();

    for (const s of settled) {
      if (s.status !== 'fulfilled') continue;
      for (const item of s.value) {
        if (seenIds.has(item.id)) continue;
        seenIds.add(item.id);
        merged.push(item);
      }
    }

    merged.sort((a, b) => scoreMatch(b, trimmed) - scoreMatch(a, trimmed));
    return merged.slice(0, 32);
  } finally {
    clearTimeout(timer);
  }
}

async function resolveGdStudioAudio(
  source: 'netease' | 'joox',
  urlId: string,
  picId: string | undefined,
  lyricId: string | undefined,
  preferredBr: number,
  signal: AbortSignal
): Promise<WebSongResolveResult> {
  const brCandidates = Array.from(new Set([preferredBr, 320, 192, 128]));
  let audioUrl = '';
  let bitrateKbps = 0;
  let sizeBytes = 0;

  for (const br of brCandidates) {
    try {
      const r = await fetch(
        `${GDSTUDIO_API}?types=url&source=${source}&id=${encodeURIComponent(urlId)}&br=${br}`,
        { signal, headers: { Accept: 'application/json' } }
      );
      if (!r.ok) continue;
      const json = (await r.json()) as { url?: string; br?: number; size?: number };
      if (json.url && /^https?:\/\//i.test(json.url)) {
        audioUrl = json.url;
        bitrateKbps = Number(json.br) || br;
        sizeBytes = Number(json.size) || 0;
        break;
      }
    } catch {
      // try next bitrate
    }
  }

  if (!audioUrl) {
    return {
      ok: false,
      source,
      urlId,
      audioUrl: '',
      mimeType: 'audio/mpeg',
      error: '该音源暂未返回可用 MP3 下载链接（可能受版权或 VIP 限制），请尝试列表中的其他版本或来源',
    };
  }

  // Fetch cover & lyrics in parallel (non-fatal)
  const [coverUrl, lyricsRaw] = await Promise.all([
    (async () => {
      if (!picId) return undefined;
      if (source === 'joox') {
        return `https://image.joox.com/JOOXcover/0/${encodeURIComponent(picId)}/500`;
      }
      try {
        const pr = await fetch(
          `${GDSTUDIO_API}?types=pic&source=${source}&id=${encodeURIComponent(picId)}&size=500`,
          { signal }
        );
        if (!pr.ok) return undefined;
        const pj = (await pr.json()) as { url?: string };
        return pj.url || undefined;
      } catch {
        return undefined;
      }
    })(),
    (async () => {
      const lId = lyricId || urlId;
      try {
        const lr = await fetch(
          `${GDSTUDIO_API}?types=lyric&source=${source}&id=${encodeURIComponent(lId)}`,
          { signal }
        );
        if (!lr.ok) return undefined;
        const lj = (await lr.json()) as { lyric?: string; tlyric?: string };
        const orig = lj.lyric?.trim();
        if (!orig) return undefined;
        return orig;
      } catch {
        return undefined;
      }
    })(),
  ]);

  if (!sizeBytes) {
    try {
      const h = await fetch(audioUrl, { method: 'HEAD', signal });
      const cl = Number(h.headers.get('content-length') || '0');
      if (cl > 0) sizeBytes = cl;
    } catch {
      // ignore head probe failure
    }
  }

  return {
    ok: true,
    source,
    urlId,
    audioUrl,
    bitrateKbps: bitrateKbps || undefined,
    sizeBytes: sizeBytes || undefined,
    mimeType: 'audio/mpeg',
    isLikelyTrial: sizeBytes > 0 && sizeBytes < 700_000,
    coverUrl,
    lyricsRaw,
  };
}

async function resolveKuwoAudio(
  urlId: string,
  signal: AbortSignal
): Promise<WebSongResolveResult> {
  const cleanId = urlId.replace(/^MUSIC_/, '');
  const urlsToTry = [
    `https://antiserver.kuwo.cn/anti.s?type=convert_url3&rid=MUSIC_${encodeURIComponent(cleanId)}&format=mp3&br=320kmp3`,
    `https://antiserver.kuwo.cn/anti.s?type=convert_url3&rid=MUSIC_${encodeURIComponent(cleanId)}&format=mp3`,
  ];

  let audioUrl = '';
  for (const endpoint of urlsToTry) {
    try {
      const r = await fetch(endpoint, {
        signal,
        headers: {
          'User-Agent': 'Mozilla/5.0',
          Referer: 'https://www.kuwo.cn/',
        },
      });
      if (!r.ok) continue;
      const json = (await r.json()) as { code?: number; url?: string };
      if (json.url && /^https?:\/\//i.test(json.url)) {
        audioUrl = json.url;
        break;
      }
    } catch {
      // fallback
    }
  }

  if (!audioUrl) {
    return {
      ok: false,
      source: 'kuwo',
      urlId,
      audioUrl: '',
      mimeType: 'audio/mpeg',
      error: '酷我音乐暂未返回该歌曲的 MP3 链接，请尝试其他来源',
    };
  }

  let sizeBytes = 0;
  try {
    const h = await fetch(audioUrl, { method: 'HEAD', signal });
    const cl = Number(h.headers.get('content-length') || '0');
    if (cl > 0) sizeBytes = cl;
  } catch {
    // ignore
  }

  return {
    ok: true,
    source: 'kuwo',
    urlId,
    audioUrl,
    sizeBytes: sizeBytes || undefined,
    mimeType: 'audio/mpeg',
    isLikelyTrial: sizeBytes > 0 && sizeBytes < 700_000,
  };
}

async function resolveAudiusAudio(
  urlId: string,
  signal: AbortSignal
): Promise<WebSongResolveResult> {
  const streamUrl = `https://api.audius.co/v1/tracks/${encodeURIComponent(
    urlId
  )}/stream?app_name=LUMINA`;
  let finalUrl = streamUrl;
  let sizeBytes = 0;
  try {
    const h = await fetch(streamUrl, { method: 'HEAD', redirect: 'follow', signal });
    if (h.ok) {
      if (h.url) finalUrl = h.url;
      const cl = Number(h.headers.get('content-length') || '0');
      if (cl > 0) sizeBytes = cl;
    }
  } catch {
    // keep redirectable stream URL
  }
  return {
    ok: true,
    source: 'audius',
    urlId,
    audioUrl: finalUrl,
    sizeBytes: sizeBytes || undefined,
    mimeType: 'audio/mpeg',
  };
}

export async function resolveWebSongAudio(params: {
  source: WebMusicSourceId;
  urlId: string;
  picId?: string;
  lyricId?: string;
  br?: number;
}): Promise<WebSongResolveResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RESOLVE_TIMEOUT_MS);

  try {
    const { source, urlId, picId, lyricId, br = 320 } = params;
    if (!urlId || urlId.length > 200) {
      return {
        ok: false,
        source,
        urlId,
        audioUrl: '',
        mimeType: 'audio/mpeg',
        error: '无效的曲目 ID',
      };
    }

    if (source === 'netease' || source === 'joox') {
      return await resolveGdStudioAudio(source, urlId, picId, lyricId, br, controller.signal);
    }
    if (source === 'kuwo') {
      return await resolveKuwoAudio(urlId, controller.signal);
    }
    if (source === 'audius') {
      return await resolveAudiusAudio(urlId, controller.signal);
    }

    return {
      ok: false,
      source,
      urlId,
      audioUrl: '',
      mimeType: 'audio/mpeg',
      error: '不支持的音乐来源',
    };
  } finally {
    clearTimeout(timer);
  }
}

export function sanitizeDownloadFilename(raw: string, fallback = 'lumina-track'): string {
  const cleaned = (raw || '')
    .replace(/[\r\n\0]/g, ' ')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return cleaned || fallback;
}
