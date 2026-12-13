import { downloadRemoteImageAsDataUrl } from './artistAvatarSearch.ts';

export interface AlbumCoverCandidate {
  id: string;
  url: string;
  thumbUrl: string;
  title: string;
  artist: string;
  album: string;
  source: 'iTunes 高清库' | 'Deezer 专辑库' | '网易云专辑库' | '网页高清图搜';
  resolution?: string;
  releaseYear?: string;
}

export interface AlbumCoverSearchResult {
  ok: boolean;
  query: string;
  candidates: AlbumCoverCandidate[];
  error?: string;
}

const SEARCH_TIMEOUT_MS = 6500;

function normalizeText(value: string): string {
  return (value || '').trim().toLowerCase().replace(/\s+/g, ' ');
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

async function fetchItunesAlbumCovers(
  query: string,
  signal: AbortSignal
): Promise<AlbumCoverCandidate[]> {
  try {
    const albumUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(
      query
    )}&entity=album&limit=12`;
    const songUrl = `https://itunes.apple.com/search?term=${encodeURIComponent(
      query
    )}&entity=song&limit=8`;

    const [albumRes, songRes] = await Promise.allSettled([
      fetch(albumUrl, { signal, headers: { Accept: 'application/json' } }),
      fetch(songUrl, { signal, headers: { Accept: 'application/json' } }),
    ]);

    const items: Array<{
      collectionId?: number;
      collectionName?: string;
      trackName?: string;
      artistName?: string;
      artworkUrl100?: string;
      releaseDate?: string;
    }> = [];

    if (albumRes.status === 'fulfilled' && albumRes.value.ok) {
      const json = (await albumRes.value.json()) as { results?: typeof items };
      if (Array.isArray(json.results)) items.push(...json.results);
    }
    if (songRes.status === 'fulfilled' && songRes.value.ok) {
      const json = (await songRes.value.json()) as { results?: typeof items };
      if (Array.isArray(json.results)) items.push(...json.results);
    }

    const out: AlbumCoverCandidate[] = [];
    const seenArt = new Set<string>();
    for (const item of items) {
      const rawArt = item.artworkUrl100;
      if (!rawArt) continue;
      const highRes = rawArt.replace(/\/100x100bb\.(jpg|png|webp)$/i, '/1200x1200bb.jpg');
      const thumbRes = rawArt.replace(/\/100x100bb\.(jpg|png|webp)$/i, '/600x600bb.jpg');
      if (seenArt.has(highRes)) continue;
      seenArt.add(highRes);

      const albumName = (item.collectionName || item.trackName || query).trim();
      const titleName = (item.trackName || item.collectionName || query).trim();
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
        resolution: '1200×1200',
        releaseYear: year,
      });
      if (out.length >= 14) break;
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
    const url = `https://api.deezer.com/search/album?q=${encodeURIComponent(query)}&limit=10`;
    const res = await fetch(url, { signal, headers: { Accept: 'application/json' } });
    if (!res.ok) return [];
    const json = (await res.json()) as {
      data?: Array<{
        id?: number;
        title?: string;
        cover_xl?: string;
        cover_big?: string;
        cover_medium?: string;
        artist?: { name?: string };
      }>;
    };
    const items = Array.isArray(json.data) ? json.data : [];
    const out: AlbumCoverCandidate[] = [];
    for (const item of items) {
      const high = item.cover_xl || item.cover_big;
      const thumb = item.cover_big || item.cover_medium || high;
      if (!high || !thumb || high.includes('/cover//')) continue;
      const albumTitle = (item.title || query).trim();
      out.push({
        id: makeCandidateId('deezer', high),
        url: high,
        thumbUrl: thumb,
        title: albumTitle,
        artist: (item.artist?.name || '未知歌手').trim(),
        album: albumTitle,
        source: 'Deezer 专辑库',
        resolution: item.cover_xl ? '1000×1000' : '500×500',
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchNeteaseAlbumCovers(
  query: string,
  signal: AbortSignal
): Promise<AlbumCoverCandidate[]> {
  try {
    const albumUrl = `https://music.163.com/api/search/get?s=${encodeURIComponent(
      query
    )}&type=10&limit=10`;
    const songUrl = `https://music.163.com/api/search/get?s=${encodeURIComponent(
      query
    )}&type=1&limit=8`;

    const headers = {
      Referer: 'https://music.163.com/',
      'User-Agent': 'Mozilla/5.0',
    };

    const [albumRes, songRes] = await Promise.allSettled([
      fetch(albumUrl, { signal, headers }),
      fetch(songUrl, { signal, headers }),
    ]);

    const out: AlbumCoverCandidate[] = [];
    const seenBase = new Set<string>();

    const pushCover = (rawPic: string | undefined, title: string, artist: string, album: string, publishTime?: number) => {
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
        url: `${secureBase}?param=1000y1000`,
        thumbUrl: `${secureBase}?param=600y600`,
        title: title.trim() || query,
        artist: artist.trim() || '未知歌手',
        album: album.trim() || title.trim() || query,
        source: '网易云专辑库',
        resolution: '1000×1000',
        releaseYear: year && year !== 'NaN' ? year : undefined,
      });
    };

    if (albumRes.status === 'fulfilled' && albumRes.value.ok) {
      const json = (await albumRes.value.json()) as {
        result?: {
          albums?: Array<{
            name?: string;
            picUrl?: string;
            publishTime?: number;
            artist?: { name?: string };
          }>;
        };
      };
      for (const al of json.result?.albums || []) {
        pushCover(al.picUrl, al.name || '', al.artist?.name || '', al.name || '', al.publishTime);
      }
    }

    if (songRes.status === 'fulfilled' && songRes.value.ok) {
      const json = (await songRes.value.json()) as {
        result?: {
          songs?: Array<{
            name?: string;
            artists?: Array<{ name?: string }>;
            album?: { name?: string; picUrl?: string; publishTime?: number };
          }>;
        };
      };
      for (const s of json.result?.songs || []) {
        const artistStr = (s.artists || [])
          .map((a) => a.name || '')
          .filter(Boolean)
          .join(' / ');
        pushCover(
          s.album?.picUrl,
          s.name || '',
          artistStr,
          s.album?.name || s.name || '',
          s.album?.publishTime
        );
      }
    }

    return out.slice(0, 12);
  } catch {
    return [];
  }
}

async function fetchBingAlbumCovers(
  query: string,
  signal: AbortSignal
): Promise<AlbumCoverCandidate[]> {
  try {
    const searchTerm = /专辑|cover|album/i.test(query) ? query : `${query} album cover`;
    const url = `https://www.bing.com/images/async?q=${encodeURIComponent(
      searchTerm
    )}&first=0&count=12&qft=+filterui:aspect-square+filterui:imagesize-large`;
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
    while ((match = murlRe.exec(html)) !== null && out.length < 10) {
      const candidateUrl = match[1].replace(/\\u002f/gi, '/').replace(/\\\//g, '/');
      if (seen.has(candidateUrl)) continue;
      if (/\.(svg|gif)(\?|$)/i.test(candidateUrl)) continue;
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
  targetTitle: string,
  targetArtist: string,
  targetAlbum: string
): number {
  let score = 0;
  const cTitle = normalizeText(c.title);
  const cArtist = normalizeText(c.artist);
  const cAlbum = normalizeText(c.album);

  if (targetAlbum && targetAlbum !== '未知专辑') {
    if (cAlbum === targetAlbum) score += 60;
    else if (cAlbum.includes(targetAlbum) || targetAlbum.includes(cAlbum)) score += 32;
  }
  if (targetTitle) {
    if (cTitle === targetTitle || cAlbum === targetTitle) score += 45;
    else if (cTitle.includes(targetTitle) || cAlbum.includes(targetTitle)) score += 22;
  }
  if (targetArtist && targetArtist !== '未知歌手') {
    if (cArtist === targetArtist) score += 50;
    else if (cArtist.includes(targetArtist) || targetArtist.includes(cArtist)) score += 28;
  }

  // Slight quality preference for official high-resolution album stores
  if (c.source === 'iTunes 高清库') score += 16;
  else if (c.source === 'Deezer 专辑库') score += 12;
  else if (c.source === '网易云专辑库') score += 10;

  return score;
}

export async function searchAlbumCovers(options: {
  query: string;
  title?: string;
  artist?: string;
  album?: string;
}): Promise<AlbumCoverSearchResult> {
  const query = (options.query || `${options.title || ''} ${options.artist || ''}`).trim().slice(0, 140);
  if (!query) {
    return { ok: false, query: '', candidates: [], error: '请输入要搜索的专辑名、歌名或歌手' };
  }

  const targetTitle = normalizeText(options.title || '');
  const targetArtist = normalizeText(options.artist || '');
  const targetAlbum = normalizeText(options.album || '');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEARCH_TIMEOUT_MS);

  try {
    const [itunesRes, deezerRes, neteaseRes, bingRes] = await Promise.allSettled([
      fetchItunesAlbumCovers(query, controller.signal),
      fetchDeezerAlbumCovers(query, controller.signal),
      fetchNeteaseAlbumCovers(query, controller.signal),
      fetchBingAlbumCovers(query, controller.signal),
    ]);

    const merged: AlbumCoverCandidate[] = [
      ...(itunesRes.status === 'fulfilled' ? itunesRes.value : []),
      ...(deezerRes.status === 'fulfilled' ? deezerRes.value : []),
      ...(neteaseRes.status === 'fulfilled' ? neteaseRes.value : []),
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
        rankCoverCandidate(b, targetTitle, targetArtist, targetAlbum) -
        rankCoverCandidate(a, targetTitle, targetArtist, targetAlbum)
    );

    return {
      ok: true,
      query,
      candidates: unique.slice(0, 32),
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
