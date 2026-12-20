export interface UnifiedLyricResult {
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

interface TimedLyricEntry {
  timeSec: number;
  tag: string;
  text: string;
}

const LINE_TIME_TAG_RE = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const SEARCH_TIMEOUT_MS = 6500;

function decodeHtmlEntities(str: string): string {
  return (str || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_m, code) => {
      const n = Number(code);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
    })
    .replace(/\\u0026/gi, '&')
    .trim();
}

function toSeconds(minStr: string, secStr: string, fracStr?: string): number {
  const mins = Number(minStr) || 0;
  const secs = Number(secStr) || 0;
  if (!fracStr) return mins * 60 + secs;
  const denom = Math.pow(10, fracStr.length);
  return mins * 60 + secs + (Number(fracStr) || 0) / denom;
}

function formatLrcTag(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  const secs = Math.floor(rem);
  const cs = Math.min(99, Math.round((rem - secs) * 100));
  return `[${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(cs).padStart(
    2,
    '0'
  )}]`;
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

    if (
      bestMatch &&
      bestMatch.text &&
      bestMatch.text !== orig.text &&
      bestMatch.text !== '//'
    ) {
      lines.push(`${orig.tag}${bestMatch.text}`);
    }
  }

  return lines.join('\n');
}

function stableHashId(prefix: number, key: string): number {
  let hash = 2166136261;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return prefix + (Math.abs(hash) % 90000000);
}

function normalizeStr(s: string): string {
  return (s || '')
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]|（[^）]*）/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(s: string): string[] {
  return normalizeStr(s)
    .split(' ')
    .filter((t) => t.length >= 1);
}

function countLyricLines(raw: string | null): number {
  if (!raw) return 0;
  return raw
    .split(/\r?\n/)
    .map((l) => l.replace(LINE_TIME_TAG_RE, '').trim())
    .filter((l) => l.length > 0 && !/^\[(ti|ar|al|by|offset|re|ve):/i.test(l)).length;
}

function hasMeaningfulTranslation(transLrc?: string | null): boolean {
  if (!transLrc) return false;
  const entries = parseTimedEntries(transLrc);
  const meaningful = entries.filter((e) => e.text && e.text !== '//' && e.text.length > 0);
  return meaningful.length >= 3;
}

/**
 * Safely converts Kuwo's single-quoted pseudo-JSON response into standard JSON.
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

async function fetchNeteaseLyrics(
  query: string,
  signal: AbortSignal
): Promise<UnifiedLyricResult[]> {
  try {
    const searchUrl = `https://music.163.com/api/search/get?s=${encodeURIComponent(
      query
    )}&type=1&limit=10`;
    const searchRes = await fetch(searchUrl, {
      signal,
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
    const songs = searchJson.result?.songs?.slice(0, 8) || [];
    if (songs.length === 0) return [];

    const lyricPromises = songs.map(async (song): Promise<UnifiedLyricResult | null> => {
      try {
        const lrcUrl = `https://music.163.com/api/song/lyric?id=${song.id}&lv=1&tv=1`;
        const lrcRes = await fetch(lrcUrl, {
          signal,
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
        const hasTrans = hasMeaningfulTranslation(trans);
        const merged = hasTrans && trans ? mergeOriginalAndTranslatedLrc(orig, trans) : orig;
        const isTimed = /\[\d{1,3}:\d{1,2}/.test(merged);
        if (countLyricLines(merged) < 2) return null;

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
  }
}

async function fetchQqMusicLyrics(
  query: string,
  signal: AbortSignal
): Promise<UnifiedLyricResult[]> {
  try {
    const searchUrl = `https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=${encodeURIComponent(
      query
    )}&format=json&p=1&n=8&cr=1&g_tk=5381&loginUin=0&hostUin=0&inCharset=utf8&outCharset=utf-8&platform=yqq.json&needNewCode=0`;
    const searchRes = await fetch(searchUrl, {
      signal,
      headers: {
        Referer: 'https://y.qq.com/',
        'User-Agent': 'Mozilla/5.0',
      },
    });
    if (!searchRes.ok) return [];
    const json = (await searchRes.json()) as {
      data?: {
        song?: {
          list?: Array<{
            songmid?: string;
            songname?: string;
            albumname?: string;
            interval?: number;
            singer?: Array<{ name?: string }>;
          }>;
        };
      };
    };

    const songs = (json.data?.song?.list || []).filter((s) => s.songmid && s.songname).slice(0, 6);
    if (songs.length === 0) return [];

    const results = await Promise.all(
      songs.map(async (song): Promise<UnifiedLyricResult | null> => {
        try {
          const lrcUrl = `https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${encodeURIComponent(
            song.songmid!
          )}&format=json&nobase64=0`;
          const lrcRes = await fetch(lrcUrl, {
            signal,
            headers: {
              Referer: 'https://y.qq.com/',
              'User-Agent': 'Mozilla/5.0',
            },
          });
          if (!lrcRes.ok) return null;
          const lrcJson = (await lrcRes.json()) as {
            lyric?: string;
            trans?: string;
          };
          if (!lrcJson.lyric) return null;
          const orig = decodeHtmlEntities(
            Buffer.from(lrcJson.lyric, 'base64').toString('utf8')
          ).trim();
          if (!orig) return null;

          const trans = lrcJson.trans
            ? decodeHtmlEntities(Buffer.from(lrcJson.trans, 'base64').toString('utf8')).trim()
            : '';
          const hasTrans = hasMeaningfulTranslation(trans);
          const merged = hasTrans && trans ? mergeOriginalAndTranslatedLrc(orig, trans) : orig;
          const isTimed = /\[\d{1,3}:\d{1,2}/.test(merged);
          if (countLyricLines(merged) < 2) return null;

          return {
            id: stableHashId(800000000, song.songmid!),
            trackName: decodeHtmlEntities(song.songname || ''),
            artistName: (song.singer || [])
              .map((s) => decodeHtmlEntities(s.name || ''))
              .filter(Boolean)
              .join(' / '),
            albumName: decodeHtmlEntities(song.albumname || ''),
            duration: Number(song.interval) || 0,
            syncedLyrics: isTimed ? merged : null,
            plainLyrics: isTimed ? null : merged,
            hasNativeTranslation: hasTrans,
            source: hasTrans ? 'QQ音乐双语' : 'QQ音乐',
          };
        } catch {
          return null;
        }
      })
    );

    return results.filter((x): x is UnifiedLyricResult => x !== null);
  } catch {
    return [];
  }
}

async function fetchKuwoLyrics(
  query: string,
  signal: AbortSignal
): Promise<UnifiedLyricResult[]> {
  try {
    const searchUrl = `https://search.kuwo.cn/r.s?all=${encodeURIComponent(
      query
    )}&ft=music&client=kt&cluster=0&pn=0&rn=6&rformat=json&encoding=utf8`;
    const searchRes = await fetch(searchUrl, {
      signal,
      headers: {
        'User-Agent': 'Mozilla/5.0',
        Referer: 'https://www.kuwo.cn/',
      },
    });
    if (!searchRes.ok) return [];
    const parsed = parseKuwoPseudoJson(await searchRes.text());
    const list = Array.isArray(parsed?.abslist)
      ? (parsed.abslist as Record<string, unknown>[])
      : [];

    const candidates = list
      .map((item) => {
        const rid = String(item.MUSICRID || item.DC_TARGETID || '').replace(/^MUSIC_/, '');
        const title = decodeHtmlEntities(String(item.SONGNAME || item.NAME || ''));
        if (!rid || !title) return null;
        return {
          rid,
          title,
          artist: decodeHtmlEntities(String(item.ARTIST || '')),
          album: decodeHtmlEntities(String(item.ALBUM || '')),
          duration: Number(item.DURATION) || 0,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null)
      .slice(0, 5);

    if (candidates.length === 0) return [];

    const results = await Promise.all(
      candidates.map(async (c): Promise<UnifiedLyricResult | null> => {
        try {
          const lrcRes = await fetch(
            `https://m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=${encodeURIComponent(c.rid)}`,
            {
              signal,
              headers: {
                'User-Agent': 'Mozilla/5.0',
                Referer: 'https://m.kuwo.cn/',
              },
            }
          );
          if (!lrcRes.ok) return null;
          const json = (await lrcRes.json()) as {
            data?: {
              lrclist?: Array<{ time?: string; lineLyric?: string }>;
            };
          };
          const lrclist = json.data?.lrclist;
          if (!Array.isArray(lrclist) || lrclist.length < 3) return null;

          const lines: string[] = [];
          for (const row of lrclist) {
            const text = decodeHtmlEntities(String(row.lineLyric || '')).trim();
            if (!text) continue;
            const sec = Number(row.time);
            if (Number.isFinite(sec) && sec >= 0) {
              lines.push(`${formatLrcTag(sec)}${text}`);
            } else {
              lines.push(text);
            }
          }
          const joined = lines.join('\n').trim();
          if (lines.length < 3 || !joined) return null;
          const isTimed = /\[\d{1,3}:\d{1,2}/.test(joined);

          return {
            id: stableHashId(700000000, c.rid),
            trackName: c.title,
            artistName: c.artist,
            albumName: c.album,
            duration: c.duration,
            syncedLyrics: isTimed ? joined : null,
            plainLyrics: isTimed ? null : joined,
            hasNativeTranslation: false,
            source: '酷我音乐',
          };
        } catch {
          return null;
        }
      })
    );

    return results.filter((x): x is UnifiedLyricResult => x !== null);
  } catch {
    return [];
  }
}

async function fetchLrclibResults(
  query: string,
  title: string | undefined,
  artist: string | undefined,
  signal: AbortSignal
): Promise<UnifiedLyricResult[]> {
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
    if (title && artist && title.toLowerCase() !== query.toLowerCase()) {
      urls.push(`https://lrclib.net/api/search?q=${encodeURIComponent(title)}`);
    }

    const settled = await Promise.allSettled(
      urls.map(async (url) => {
        const res = await fetch(url, {
          signal,
          headers: {
            Accept: 'application/json',
            'User-Agent': 'LUMINA-MUSIC/1.0',
          },
        });
        if (!res.ok) return [] as UnifiedLyricResult[];
        const data = (await res.json()) as unknown;
        return Array.isArray(data) ? (data as UnifiedLyricResult[]) : [];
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
  } catch {
    return [];
  }
}

function scoreLyricResult(
  item: UnifiedLyricResult,
  query: string,
  title?: string,
  artist?: string
): number {
  const nQuery = normalizeStr(query);
  const nTitle = normalizeStr(title || '');
  const nArtist = normalizeStr(artist || '');
  const iTitle = normalizeStr(item.trackName);
  const iArtist = normalizeStr(item.artistName);
  const combined = `${iTitle} ${iArtist}`.trim();
  const tokens = tokenize(query);

  let score = 0;

  if (nTitle) {
    if (iTitle === nTitle) score += 95;
    else if (iTitle.startsWith(nTitle)) score += 55;
    else if (iTitle.includes(nTitle)) score += 32;
    else if (nTitle.includes(iTitle) && iTitle.length >= 2) score += 20;
  } else if (nQuery) {
    if (iTitle === nQuery) score += 80;
    else if (iTitle.includes(nQuery)) score += 45;
  }

  if (nArtist) {
    if (iArtist === nArtist) score += 60;
    else if (iArtist.includes(nArtist) || nArtist.includes(iArtist)) score += 38;
  }

  if (tokens.length > 1) {
    let matched = 0;
    for (const t of tokens) {
      if (combined.includes(t)) matched++;
    }
    score += Math.round((matched / tokens.length) * 40);
  }

  // Prefer original recordings over covers/remixes unless explicitly requested
  const wantsSpecial = /(翻唱|cover|remix|dj|伴奏|铃声|instrumental|live|现场|纯音乐)/i.test(
    query
  );
  if (
    !wantsSpecial &&
    /(翻唱|cover|remix|dj|伴奏|铃声|instrumental|纯音乐)/i.test(item.trackName)
  ) {
    score -= 38;
  }

  // Quality bonuses
  if (item.syncedLyrics) score += 35;
  if (item.hasNativeTranslation) score += 28;

  const lineCount = countLyricLines(item.syncedLyrics || item.plainLyrics);
  if (lineCount >= 18) score += 16;
  else if (lineCount >= 10) score += 8;
  else if (lineCount <= 4) score -= 20;

  return score;
}

function deduplicateLyrics(items: UnifiedLyricResult[]): UnifiedLyricResult[] {
  const seen = new Set<string>();
  const out: UnifiedLyricResult[] = [];
  for (const item of items) {
    const firstLines = (item.syncedLyrics || item.plainLyrics || '')
      .split(/\r?\n/)
      .map((l) => l.replace(LINE_TIME_TAG_RE, '').trim())
      .filter(Boolean)
      .slice(0, 2)
      .join('|')
      .toLowerCase();
    const key = `${item.source || ''}|${normalizeStr(item.trackName)}|${normalizeStr(
      item.artistName
    )}|${firstLines.slice(0, 40)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

export async function searchLyricsAcrossSources(params: {
  q: string;
  title?: string;
  artist?: string;
}): Promise<UnifiedLyricResult[]> {
  const q = params.q.trim();
  if (!q) return [];
  const title = params.title?.trim() || undefined;
  const artist = params.artist?.trim() || undefined;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEARCH_TIMEOUT_MS);

  try {
    const [neteaseSettled, qqSettled, kuwoSettled, lrclibSettled] = await Promise.allSettled([
      fetchNeteaseLyrics(q, controller.signal),
      fetchQqMusicLyrics(q, controller.signal),
      fetchKuwoLyrics(q, controller.signal),
      fetchLrclibResults(q, title, artist, controller.signal),
    ]);

    const merged: UnifiedLyricResult[] = [
      ...(neteaseSettled.status === 'fulfilled' ? neteaseSettled.value : []),
      ...(qqSettled.status === 'fulfilled' ? qqSettled.value : []),
      ...(kuwoSettled.status === 'fulfilled' ? kuwoSettled.value : []),
      ...(lrclibSettled.status === 'fulfilled' ? lrclibSettled.value : []),
    ];

    const unique = deduplicateLyrics(merged);
    unique.sort(
      (a, b) => scoreLyricResult(b, q, title, artist) - scoreLyricResult(a, q, title, artist)
    );
    return unique.slice(0, 36);
  } finally {
    clearTimeout(timer);
  }
}
