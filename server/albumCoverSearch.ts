import { downloadRemoteImageAsDataUrl } from './artistAvatarSearch.ts';

export type AlbumCoverSourceLabel =
  | 'iTunes 高清库'
  | 'Deezer 专辑库'
  | 'QQ 音乐专辑库'
  | '网易云专辑库'
  | 'MusicBrainz 典藏库'
  | '酷我专辑库'
  | '网页高清图搜';

export interface AlbumCoverCandidate {
  id: string;
  url: string;
  thumbUrl: string;
  title: string;
  artist: string;
  album: string;
  source: AlbumCoverSourceLabel;
  resolution?: string;
  releaseYear?: string;
}

export interface AlbumCoverSearchResult {
  ok: boolean;
  query: string;
  candidates: AlbumCoverCandidate[];
  error?: string;
}

const SEARCH_TIMEOUT_MS = 7500;

function normalizeText(value: string): string {
  return (value || '')
    .trim()
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]|（[^）]*）/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenize(value: string): string[] {
  return normalizeText(value)
    .split(' ')
    .filter((t) => t.length >= 1);
}

function makeCandidateId(source: string, url: string): string {
  let hash = 2166136261;
  const input = `${source}:${url}`;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `cov-${(hash >>> 0).toString(36)}`;
}

function decodeHtmlEntities(str: string): string {
  return (str || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .trim();
}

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

async function fetchItunesAlbumCovers(
  queries: string[],
  signal: AbortSignal
): Promise<AlbumCoverCandidate[]> {
  try {
    const urls: string[] = [];
    for (const q of queries.slice(0, 2)) {
      urls.push(
        `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=album&limit=16`
      );
      urls.push(
        `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&entity=song&limit=12`
      );
    }

    const settled = await Promise.allSettled(
      urls.map((url) => fetch(url, { signal, headers: { Accept: 'application/json' } }))
    );

    const items: Array<{
      collectionId?: number;
      collectionName?: string;
      trackName?: string;
      artistName?: string;
      artworkUrl100?: string;
      releaseDate?: string;
    }> = [];

    for (const s of settled) {
      if (s.status === 'fulfilled' && s.value.ok) {
        const json = (await s.value.json()) as { results?: typeof items };
        if (Array.isArray(json.results)) items.push(...json.results);
      }
    }

    const out: AlbumCoverCandidate[] = [];
    const seenArt = new Set<string>();
    for (const item of items) {
      const rawArt = item.artworkUrl100;
      if (!rawArt) continue;
      const highRes = rawArt.replace(/\/100x100bb\.(jpg|png|webp)$/i, '/1400x1400bb.jpg');
      const thumbRes = rawArt.replace(/\/100x100bb\.(jpg|png|webp)$/i, '/600x600bb.jpg');
      if (seenArt.has(highRes)) continue;
      seenArt.add(highRes);

      const albumName = (item.collectionName || item.trackName || queries[0]).trim();
      const titleName = (item.trackName || item.collectionName || queries[0]).trim();
      const year =
        typeof item.releaseDate === 'string' && item.releaseDate.length >= 4
          ? item.releaseDate.slice(0, 4)
          : undefined;

      out.push({
        id: makeCandidateId('itunes', highRes),
        url: highRes,
        thumbUrl: thumbRes,
        title: titleName,
        artist: (item.artistName || '未知歌手').trim(),
        album: albumName,
        source: 'iTunes 高清库',
        resolution: '1400×1400',
        releaseYear: year,
      });
      if (out.length >= 20) break;
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchDeezerAlbumCovers(
  query: string,
  signal: AbortSignal
): Promise<AlbumCoverCandidate[]> {
  try {
    const [albumRes, trackRes] = await Promise.allSettled([
      fetch(`https://api.deezer.com/search/album?q=${encodeURIComponent(query)}&limit=14`, {
        signal,
        headers: { Accept: 'application/json' },
      }),
      fetch(`https://api.deezer.com/search/track?q=${encodeURIComponent(query)}&limit=10`, {
        signal,
        headers: { Accept: 'application/json' },
      }),
    ]);

    const out: AlbumCoverCandidate[] = [];
    const seen = new Set<string>();

    const pushItem = (
      high: string | undefined,
      thumb: string | undefined,
      title: string,
      artist: string,
      album: string
    ) => {
      if (!high || !thumb || high.includes('/cover//') || seen.has(high)) return;
      seen.add(high);
      out.push({
        id: makeCandidateId('deezer', high),
        url: high,
        thumbUrl: thumb,
        title: title.trim() || query,
        artist: artist.trim() || '未知歌手',
        album: album.trim() || title.trim() || query,
        source: 'Deezer 专辑库',
        resolution: high.includes('1000x1000') ? '1000×1000' : '500×500',
      });
    };

    if (albumRes.status === 'fulfilled' && albumRes.value.ok) {
      const json = (await albumRes.value.json()) as {
        data?: Array<{
          title?: string;
          cover_xl?: string;
          cover_big?: string;
          cover_medium?: string;
          artist?: { name?: string };
        }>;
      };
      for (const item of json.data || []) {
        pushItem(
          item.cover_xl || item.cover_big,
          item.cover_big || item.cover_medium || item.cover_xl,
          item.title || query,
          item.artist?.name || '未知歌手',
          item.title || query
        );
      }
    }

    if (trackRes.status === 'fulfilled' && trackRes.value.ok) {
      const json = (await trackRes.value.json()) as {
        data?: Array<{
          title?: string;
          artist?: { name?: string };
          album?: {
            title?: string;
            cover_xl?: string;
            cover_big?: string;
            cover_medium?: string;
          };
        }>;
      };
      for (const item of json.data || []) {
        const al = item.album;
        if (!al) continue;
        pushItem(
          al.cover_xl || al.cover_big,
          al.cover_big || al.cover_medium || al.cover_xl,
          item.title || al.title || query,
          item.artist?.name || '未知歌手',
          al.title || item.title || query
        );
      }
    }

    return out.slice(0, 16);
  } catch {
    return [];
  }
}

async function fetchQqMusicAlbumCovers(
  query: string,
  signal: AbortSignal
): Promise<AlbumCoverCandidate[]> {
  try {
    const url = `https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=${encodeURIComponent(
      query
    )}&format=json&p=1&n=14&cr=1&g_tk=5381&loginUin=0&hostUin=0&inCharset=utf8&outCharset=utf-8&platform=yqq.json&needNewCode=0`;
    const res = await fetch(url, {
      signal,
      headers: {
        Referer: 'https://y.qq.com/',
        'User-Agent': 'Mozilla/5.0',
      },
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      data?: {
        song?: {
          list?: Array<{
            songname?: string;
            albumname?: string;
            albummid?: string;
            pubtime?: number;
            singer?: Array<{ name?: string }>;
          }>;
        };
      };
    };

    const list = json.data?.song?.list || [];
    const out: AlbumCoverCandidate[] = [];
    const seenMid = new Set<string>();

    for (const item of list) {
      const mid = (item.albummid || '').trim();
      if (!mid || mid.length < 4 || seenMid.has(mid)) continue;
      seenMid.add(mid);
      const highUrl = `https://y.gtimg.cn/music/photo_new/T002R800x800M000${encodeURIComponent(
        mid
      )}.jpg`;
      const thumbUrl = `https://y.gtimg.cn/music/photo_new/T002R500x500M000${encodeURIComponent(
        mid
      )}.jpg`;
      const year =
        typeof item.pubtime === 'number' && item.pubtime > 0
          ? String(new Date(item.pubtime * 1000).getFullYear())
          : undefined;
      const artistStr = (item.singer || [])
        .map((s) => decodeHtmlEntities(s.name || ''))
        .filter(Boolean)
        .join(' / ');

      out.push({
        id: makeCandidateId('qq', highUrl),
        url: highUrl,
        thumbUrl,
        title: decodeHtmlEntities(item.songname || item.albumname || query),
        artist: artistStr || '未知歌手',
        album: decodeHtmlEntities(item.albumname || item.songname || query),
        source: 'QQ 音乐专辑库',
        resolution: '800×800',
        releaseYear: year && year !== 'NaN' && Number(year) > 1900 ? year : undefined,
      });
      if (out.length >= 12) break;
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchNeteaseAlbumCovers(
  queries: string[],
  signal: AbortSignal
): Promise<AlbumCoverCandidate[]> {
  try {
    const primaryQuery = queries[0];
    const headers = {
      Referer: 'https://music.163.com/',
      'User-Agent': 'Mozilla/5.0',
    };

    const requests: Promise<Response>[] = [
      fetch(
        `https://music.163.com/api/search/get?s=${encodeURIComponent(
          primaryQuery
        )}&type=10&limit=14`,
        { signal, headers }
      ),
      fetch(
        `https://music.163.com/api/search/get?s=${encodeURIComponent(
          primaryQuery
        )}&type=1&limit=12`,
        { signal, headers }
      ),
    ];
    if (queries[1]) {
      requests.push(
        fetch(
          `https://music.163.com/api/search/get?s=${encodeURIComponent(
            queries[1]
          )}&type=10&limit=8`,
          { signal, headers }
        )
      );
    }

    const settled = await Promise.allSettled(requests);
    const out: AlbumCoverCandidate[] = [];
    const seenBase = new Set<string>();

    const pushCover = (
      rawPic: string | undefined,
      title: string,
      artist: string,
      album: string,
      publishTime?: number
    ) => {
      if (!rawPic || rawPic.includes('5639395138885805')) return;
      const secureBase = rawPic.replace(/^http:\/\//i, 'https://').split('?')[0];
      if (seenBase.has(secureBase)) return;
      seenBase.add(secureBase);
      const year =
        typeof publishTime === 'number' && publishTime > 0
          ? String(new Date(publishTime).getFullYear())
          : undefined;
      out.push({
        id: makeCandidateId('netease', secureBase),
        url: `${secureBase}?param=1400y1400`,
        thumbUrl: `${secureBase}?param=600y600`,
        title: title.trim() || primaryQuery,
        artist: artist.trim() || '未知歌手',
        album: album.trim() || title.trim() || primaryQuery,
        source: '网易云专辑库',
        resolution: '1400×1400',
        releaseYear: year && year !== 'NaN' && Number(year) > 1900 ? year : undefined,
      });
    };

    for (const s of settled) {
      if (s.status !== 'fulfilled' || !s.value.ok) continue;
      const json = (await s.value.json()) as {
        result?: {
          albums?: Array<{
            name?: string;
            picUrl?: string;
            publishTime?: number;
            artist?: { name?: string };
          }>;
          songs?: Array<{
            name?: string;
            artists?: Array<{ name?: string }>;
            album?: { name?: string; picUrl?: string; publishTime?: number };
          }>;
        };
      };
      for (const al of json.result?.albums || []) {
        pushCover(al.picUrl, al.name || '', al.artist?.name || '', al.name || '', al.publishTime);
      }
      for (const song of json.result?.songs || []) {
        const artistStr = (song.artists || [])
          .map((a) => a.name || '')
          .filter(Boolean)
          .join(' / ');
        pushCover(
          song.album?.picUrl,
          song.name || '',
          artistStr,
          song.album?.name || song.name || '',
          song.album?.publishTime
        );
      }
    }

    return out.slice(0, 18);
  } catch {
    return [];
  }
}

async function fetchMusicBrainzCovers(
  query: string,
  title: string,
  artist: string,
  album: string,
  signal: AbortSignal
): Promise<AlbumCoverCandidate[]> {
  try {
    const cleanAlbum = album && album !== '未知专辑' ? album : title;
    const cleanArtist = artist && artist !== '未知歌手' ? artist : '';
    const lucene = cleanAlbum
      ? cleanArtist
        ? `releasegroup:"${cleanAlbum.replace(/"/g, '')}" AND artist:"${cleanArtist.replace(/"/g, '')}"`
        : cleanAlbum
      : query;

    const url = `https://musicbrainz.org/ws/2/release-group/?query=${encodeURIComponent(
      lucene
    )}&fmt=json&limit=8`;
    const res = await fetch(url, {
      signal,
      headers: {
        Accept: 'application/json',
        'User-Agent': 'LuminaMusicPlayer/1.0 (https://example.com)',
      },
    });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      'release-groups'?: Array<{
        id?: string;
        title?: string;
        'first-release-date'?: string;
        'artist-credit'?: Array<{ name?: string }>;
      }>;
    };

    const groups = (json['release-groups'] || []).filter((g) => g.id).slice(0, 6);
    if (groups.length === 0) return [];

    // Verify which release-groups actually have Cover Art Archive artwork
    const checked = await Promise.allSettled(
      groups.map(async (g): Promise<AlbumCoverCandidate | null> => {
        const mbid = g.id!;
        const frontUrl = `https://coverartarchive.org/release-group/${encodeURIComponent(
          mbid
        )}/front-1200`;
        const thumbUrl = `https://coverartarchive.org/release-group/${encodeURIComponent(
          mbid
        )}/front-500`;
        try {
          const headRes = await fetch(thumbUrl, {
            method: 'HEAD',
            redirect: 'follow',
            signal,
          });
          if (!headRes.ok) return null;
        } catch {
          return null;
        }
        const artistName = (g['artist-credit'] || [])
          .map((a) => a.name || '')
          .filter(Boolean)
          .join(' / ');
        const year =
          typeof g['first-release-date'] === 'string' && g['first-release-date'].length >= 4
            ? g['first-release-date'].slice(0, 4)
            : undefined;
        return {
          id: makeCandidateId('musicbrainz', frontUrl),
          url: frontUrl,
          thumbUrl,
          title: g.title || query,
          artist: artistName || cleanArtist || '未知歌手',
          album: g.title || query,
          source: 'MusicBrainz 典藏库',
          resolution: '1200×1200',
          releaseYear: year,
        };
      })
    );

    return checked
      .filter(
        (c): c is PromiseFulfilledResult<AlbumCoverCandidate | null> => c.status === 'fulfilled'
      )
      .map((c) => c.value)
      .filter((x): x is AlbumCoverCandidate => x !== null);
  } catch {
    return [];
  }
}

async function fetchKuwoAlbumCovers(
  query: string,
  signal: AbortSignal
): Promise<AlbumCoverCandidate[]> {
  try {
    const url = `https://search.kuwo.cn/r.s?all=${encodeURIComponent(
      query
    )}&ft=music&client=kt&cluster=0&pn=0&rn=12&rformat=json&encoding=utf8`;
    const res = await fetch(url, {
      signal,
      headers: {
        'User-Agent': 'Mozilla/5.0',
        Referer: 'https://www.kuwo.cn/',
      },
    });
    if (!res.ok) return [];
    const parsed = parseKuwoPseudoJson(await res.text());
    const list = Array.isArray(parsed?.abslist)
      ? (parsed.abslist as Record<string, unknown>[])
      : [];

    const out: AlbumCoverCandidate[] = [];
    const seen = new Set<string>();
    for (const item of list) {
      const shortPic = String(item.web_albumpic_short || '').trim();
      if (!shortPic) continue;
      let picUrl = shortPic.startsWith('http')
        ? shortPic
        : `https://img2.kuwo.cn/star/albumcover/${shortPic.replace(/^\/+/, '')}`;
      // Upgrade 120/300 thumbnails to 500 square where possible
      picUrl = picUrl.replace(/\/(120|240|300)\//, '/500/');
      if (seen.has(picUrl)) continue;
      seen.add(picUrl);

      const title = decodeHtmlEntities(String(item.SONGNAME || item.NAME || query));
      const artist = decodeHtmlEntities(String(item.ARTIST || '未知歌手'));
      const album = decodeHtmlEntities(String(item.ALBUM || title));
      out.push({
        id: makeCandidateId('kuwo', picUrl),
        url: picUrl,
        thumbUrl: picUrl,
        title,
        artist,
        album,
        source: '酷我专辑库',
        resolution: '500×500',
      });
      if (out.length >= 10) break;
    }
    return out;
  } catch {
    return [];
  }
}

const LOW_QUALITY_HOST_RE = /(shutterstock|istockphoto|gettyimages|alamy|123rf|dreamstime|watermark|depositphotos)/i;

async function fetchBingAlbumCovers(
  query: string,
  signal: AbortSignal
): Promise<AlbumCoverCandidate[]> {
  try {
    const searchTerm = /专辑|cover|album/i.test(query) ? query : `${query} album cover hd`;
    const url = `https://www.bing.com/images/async?q=${encodeURIComponent(
      searchTerm
    )}&first=0&count=22&qft=+filterui:aspect-square+filterui:imagesize-large`;
    const res = await fetch(url, {
      signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      },
    });
    if (!res.ok) return [];
    const html = await res.text();
    const out: AlbumCoverCandidate[] = [];
    const seen = new Set<string>();
    const murlRe = /murl&quot;:&quot;(https?:\/\/[^&"]+)&quot;/g;
    let match: RegExpExecArray | null;
    while ((match = murlRe.exec(html)) !== null && out.length < 16) {
      const candidateUrl = match[1].replace(/\\u002f/gi, '/').replace(/\\\//g, '/');
      if (seen.has(candidateUrl)) continue;
      if (/\.(svg|gif)(\?|$)/i.test(candidateUrl)) continue;
      if (LOW_QUALITY_HOST_RE.test(candidateUrl)) continue;
      seen.add(candidateUrl);
      out.push({
        id: makeCandidateId('bing', candidateUrl),
        url: candidateUrl,
        thumbUrl: candidateUrl,
        title: query,
        artist: '网页搜索',
        album: query,
        source: '网页高清图搜',
        resolution: '高清方图',
      });
    }
    return out;
  } catch {
    return [];
  }
}

function rankCoverCandidate(
  c: AlbumCoverCandidate,
  query: string,
  targetTitle: string,
  targetArtist: string,
  targetAlbum: string
): number {
  let score = 0;
  const cTitle = normalizeText(c.title);
  const cArtist = normalizeText(c.artist);
  const cAlbum = normalizeText(c.album);
  const combined = `${cTitle} ${cArtist} ${cAlbum}`;
  const tokens = tokenize(query);

  if (targetAlbum && targetAlbum !== '未知专辑') {
    const nAlbum = normalizeText(targetAlbum);
    if (cAlbum === nAlbum) score += 65;
    else if (cAlbum.includes(nAlbum) || nAlbum.includes(cAlbum)) score += 35;
  }
  if (targetTitle) {
    const nTitle = normalizeText(targetTitle);
    if (cTitle === nTitle || cAlbum === nTitle) score += 48;
    else if (cTitle.includes(nTitle) || cAlbum.includes(nTitle)) score += 24;
  }
  if (targetArtist && targetArtist !== '未知歌手') {
    const nArtist = normalizeText(targetArtist);
    if (cArtist === nArtist) score += 52;
    else if (cArtist.includes(nArtist) || nArtist.includes(cArtist)) score += 28;
  }

  if (tokens.length > 1) {
    let matched = 0;
    for (const t of tokens) {
      if (combined.includes(t)) matched++;
    }
    score += Math.round((matched / tokens.length) * 32);
  }

  // Official high-resolution album store & resolution quality bonus
  if (c.source === 'iTunes 高清库') score += 20;
  else if (c.source === '网易云专辑库') score += 16;
  else if (c.source === 'MusicBrainz 典藏库') score += 15;
  else if (c.source === 'Deezer 专辑库') score += 14;
  else if (c.source === 'QQ 音乐专辑库') score += 12;
  else if (c.source === '酷我专辑库') score += 8;

  if (c.resolution && /(1400|1200|1000)/.test(c.resolution)) score += 8;
  if (c.releaseYear) score += 2;

  return score;
}

export async function searchAlbumCovers(options: {
  query: string;
  title?: string;
  artist?: string;
  album?: string;
}): Promise<AlbumCoverSearchResult> {
  const query = (options.query || `${options.title || ''} ${options.artist || ''}`)
    .trim()
    .slice(0, 140);
  if (!query) {
    return { ok: false, query: '', candidates: [], error: '请输入要搜索的专辑名、歌名或歌手' };
  }

  const targetTitle = (options.title || '').trim();
  const targetArtist = (options.artist || '').trim();
  const targetAlbum = (options.album || '').trim();

  // Dual query expansion: include album + artist when it differs from the primary query
  const expandedQueries = [query];
  if (targetAlbum && targetAlbum !== '未知专辑') {
    const albumQuery = [targetAlbum, targetArtist !== '未知歌手' ? targetArtist : '']
      .filter(Boolean)
      .join(' ')
      .trim();
    if (albumQuery && normalizeText(albumQuery) !== normalizeText(query)) {
      expandedQueries.push(albumQuery);
    }
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEARCH_TIMEOUT_MS);

  try {
    const [
      itunesRes,
      deezerRes,
      qqRes,
      neteaseRes,
      mbRes,
      kuwoRes,
      bingRes,
    ] = await Promise.allSettled([
      fetchItunesAlbumCovers(expandedQueries, controller.signal),
      fetchDeezerAlbumCovers(query, controller.signal),
      fetchQqMusicAlbumCovers(query, controller.signal),
      fetchNeteaseAlbumCovers(expandedQueries, controller.signal),
      fetchMusicBrainzCovers(query, targetTitle, targetArtist, targetAlbum, controller.signal),
      fetchKuwoAlbumCovers(query, controller.signal),
      fetchBingAlbumCovers(query, controller.signal),
    ]);

    const merged: AlbumCoverCandidate[] = [
      ...(itunesRes.status === 'fulfilled' ? itunesRes.value : []),
      ...(neteaseRes.status === 'fulfilled' ? neteaseRes.value : []),
      ...(qqRes.status === 'fulfilled' ? qqRes.value : []),
      ...(deezerRes.status === 'fulfilled' ? deezerRes.value : []),
      ...(mbRes.status === 'fulfilled' ? mbRes.value : []),
      ...(kuwoRes.status === 'fulfilled' ? kuwoRes.value : []),
      ...(bingRes.status === 'fulfilled' ? bingRes.value : []),
    ];

    const seen = new Set<string>();
    const unique: AlbumCoverCandidate[] = [];
    for (const c of merged) {
      if (!c.url || seen.has(c.url)) continue;
      seen.add(c.url);
      unique.push(c);
    }

    unique.sort(
      (a, b) =>
        rankCoverCandidate(b, query, targetTitle, targetArtist, targetAlbum) -
        rankCoverCandidate(a, query, targetTitle, targetArtist, targetAlbum)
    );

    return {
      ok: true,
      query,
      candidates: unique.slice(0, 64),
    };
  } catch (err) {
    return {
      ok: false,
      query,
      candidates: [],
      error: err instanceof Error ? err.message : '专辑封面搜索服务暂时不可用',
    };
  } finally {
    clearTimeout(timer);
  }
}

export { downloadRemoteImageAsDataUrl };
