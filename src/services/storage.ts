import {
  AiTaskRecord,
  MvExportCheckpointMeta,
  MvExportChunkBatch,
  MvExportResultRecord,
} from '../types/ai';
import {
  ArtistAvatarRecord,
  AudioDspSettings,
  MusicLabSettings,
  PendingMvTimelineRecord,
  PersonalizationSettings,
  PlaybackPrefs,
  Playlist,
  SavedAudioPreset,
  TrackMetadata,
  TrackMvMeta,
  TrackMvRecord,
  TrackStemsMeta,
  TrackStemsRecord,
} from '../types/music';
import { normalizeMusicLabSettings } from '../audio/musicLabMath';
import {
  DEFAULT_AUDIO_SETTINGS,
  DEFAULT_MUSIC_LAB_SETTINGS,
  DEFAULT_PERSONALIZATION,
  DEFAULT_PLAYBACK_PREFS,
} from '../utils/constants';

const DB_NAME = 'lumina-music-db';
const DB_VERSION = 9;

const STORE_TRACKS = 'tracks';
const STORE_BLOBS = 'audioBlobs';
const STORE_PLAYLISTS = 'playlists';
const STORE_SETTINGS = 'settings';
const STORE_STEMS = 'stems';
const STORE_STEM_METAS = 'stemMetas';
const STORE_STEM_VERSIONS = 'stemVersions';
const STORE_STEM_VERSION_METAS = 'stemVersionMetas';
const STORE_MODELS = 'models';
const STORE_AI_TASKS = 'ai_tasks';
const STORE_MVS = 'mvs';
const STORE_MV_BLOBS = 'mvBlobs';
const STORE_ARTIST_AVATARS = 'artistAvatars';
const STORE_MV_EXPORT_CHECKPOINTS = 'mvExportCheckpoints';
const STORE_MV_EXPORT_CHUNKS = 'mvExportChunks';
const STORE_MV_EXPORT_RESULTS = 'mvExportResults';

let dbPromise: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(STORE_TRACKS)) {
        db.createObjectStore(STORE_TRACKS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_BLOBS)) {
        db.createObjectStore(STORE_BLOBS);
      }
      if (!db.objectStoreNames.contains(STORE_PLAYLISTS)) {
        db.createObjectStore(STORE_PLAYLISTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_SETTINGS)) {
        db.createObjectStore(STORE_SETTINGS);
      }
      if (!db.objectStoreNames.contains(STORE_STEMS)) {
        db.createObjectStore(STORE_STEMS, { keyPath: 'trackId' });
      }
      if (!db.objectStoreNames.contains(STORE_STEM_METAS)) {
        db.createObjectStore(STORE_STEM_METAS, { keyPath: 'trackId' });
      }
      if (!db.objectStoreNames.contains(STORE_STEM_VERSIONS)) {
        const svStore = db.createObjectStore(STORE_STEM_VERSIONS, { keyPath: 'versionId' });
        svStore.createIndex('by_trackId', 'trackId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_STEM_VERSION_METAS)) {
        const svmStore = db.createObjectStore(STORE_STEM_VERSION_METAS, { keyPath: 'versionId' });
        svmStore.createIndex('by_trackId', 'trackId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_MODELS)) {
        db.createObjectStore(STORE_MODELS);
      }
      if (!db.objectStoreNames.contains(STORE_AI_TASKS)) {
        db.createObjectStore(STORE_AI_TASKS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_MVS)) {
        const mvStore = db.createObjectStore(STORE_MVS, { keyPath: 'id' });
        mvStore.createIndex('by_trackId', 'trackId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_MV_BLOBS)) {
        db.createObjectStore(STORE_MV_BLOBS);
      }
      if (!db.objectStoreNames.contains(STORE_ARTIST_AVATARS)) {
        db.createObjectStore(STORE_ARTIST_AVATARS, { keyPath: 'artistKey' });
      }
      if (!db.objectStoreNames.contains(STORE_MV_EXPORT_CHECKPOINTS)) {
        db.createObjectStore(STORE_MV_EXPORT_CHECKPOINTS, { keyPath: 'taskId' });
      }
      if (!db.objectStoreNames.contains(STORE_MV_EXPORT_CHUNKS)) {
        const chunkStore = db.createObjectStore(STORE_MV_EXPORT_CHUNKS, {
          keyPath: 'id',
        });
        chunkStore.createIndex('by_taskId', 'taskId', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_MV_EXPORT_RESULTS)) {
        db.createObjectStore(STORE_MV_EXPORT_RESULTS, { keyPath: 'taskId' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('无法打开 IndexedDB 数据库'));
  });

  return dbPromise;
}

function wrapRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function getAllTracks(): Promise<TrackMetadata[]> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_TRACKS, 'readonly');
  const items = await wrapRequest(tx.objectStore(STORE_TRACKS).getAll());
  return (items as TrackMetadata[]).sort((a, b) => a.addedAt - b.addedAt);
}

export async function getTrackById(
  trackId: string
): Promise<TrackMetadata | undefined> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_TRACKS, 'readonly');
    return (await wrapRequest(
      tx.objectStore(STORE_TRACKS).get(trackId)
    )) as TrackMetadata | undefined;
  } catch {
    return undefined;
  }
}

export async function saveTrackWithBlob(
  track: TrackMetadata,
  blob?: Blob
): Promise<void> {
  const db = await openDatabase();
  const hasValidBlob = Boolean(blob && blob.size > 0);
  return new Promise((resolve, reject) => {
    const stores = hasValidBlob ? [STORE_TRACKS, STORE_BLOBS] : [STORE_TRACKS];
    const tx = db.transaction(stores, 'readwrite');
    tx.objectStore(STORE_TRACKS).put(track);
    if (hasValidBlob && blob) {
      tx.objectStore(STORE_BLOBS).put(blob, track.id);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => {
      const err = tx.error;
      if (err && err.name === 'QuotaExceededError') {
        reject(new Error('浏览器本地存储空间已满，请清理部分曲目后重试。'));
      } else {
        reject(err || new Error('保存音频到本地数据库失败'));
      }
    };
  });
}

export async function updateTrackMetadata(track: TrackMetadata): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_TRACKS, 'readwrite');
  await wrapRequest(tx.objectStore(STORE_TRACKS).put(track));
}

export async function getAudioBlob(trackId: string): Promise<Blob | undefined> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_BLOBS, 'readonly');
  return wrapRequest(tx.objectStore(STORE_BLOBS).get(trackId)) as Promise<
    Blob | undefined
  >;
}

export async function deleteTrackById(trackId: string): Promise<void> {
  const db = await openDatabase();
  const trackMvs = await getTrackMvs(trackId);
  const versionMetas = await getStemVersionMetasForTrack(trackId);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      [
        STORE_TRACKS,
        STORE_BLOBS,
        STORE_STEMS,
        STORE_STEM_METAS,
        STORE_STEM_VERSIONS,
        STORE_STEM_VERSION_METAS,
        STORE_MVS,
        STORE_MV_BLOBS,
      ],
      'readwrite'
    );
    tx.objectStore(STORE_TRACKS).delete(trackId);
    tx.objectStore(STORE_BLOBS).delete(trackId);
    tx.objectStore(STORE_STEMS).delete(trackId);
    tx.objectStore(STORE_STEM_METAS).delete(trackId);
    const svStore = tx.objectStore(STORE_STEM_VERSIONS);
    const svmStore = tx.objectStore(STORE_STEM_VERSION_METAS);
    for (const vm of versionMetas) {
      if (vm.versionId) {
        svStore.delete(vm.versionId);
        svmStore.delete(vm.versionId);
      }
    }
    const mvStore = tx.objectStore(STORE_MVS);
    const mvBlobStore = tx.objectStore(STORE_MV_BLOBS);
    for (const mv of trackMvs) {
      mvStore.delete(mv.id);
      mvBlobStore.delete(mv.id);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

const STEM_METAS_MIGRATED_KEY = 'lumina_stem_metas_migrated_v1';

function ensureStemVersionId(r: {
  versionId?: string;
  trackId: string;
  createdAt?: number;
  modelId?: string;
}): string {
  if (r.versionId && r.versionId.trim()) return r.versionId;
  return `sv-${r.trackId}-${r.createdAt || 0}-${(r.modelId || 'mdx').replace(/[^a-zA-Z0-9_-]/g, '')}`;
}

function buildStemMeta(r: TrackStemsRecord): TrackStemsMeta {
  const versionId = ensureStemVersionId(r);
  return {
    versionId,
    trackId: r.trackId,
    modelId: r.modelId,
    modelName: r.modelName,
    engineUsed: r.engineUsed,
    duration: r.duration,
    createdAt: r.createdAt,
    vocalSizeBytes: r.vocalBlob?.size || 0,
    instrumentalSizeBytes: r.instrumentalBlob?.size || 0,
    qualityPreset: r.qualityPreset,
    aiAdvisorSummary: r.aiAdvisorSummary,
    refineOptions: r.refineOptions,
  };
}

export async function saveTrackStems(record: TrackStemsRecord): Promise<void> {
  const db = await openDatabase();
  const versionId =
    record.versionId && record.versionId.trim()
      ? record.versionId
      : `sv-${record.trackId}-${record.createdAt || Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const normalizedRecord: TrackStemsRecord = {
    ...record,
    versionId,
  };
  record.versionId = versionId;
  const meta = buildStemMeta(normalizedRecord);

  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      [STORE_STEMS, STORE_STEM_METAS, STORE_STEM_VERSIONS, STORE_STEM_VERSION_METAS],
      'readwrite'
    );
    const stemsStore = tx.objectStore(STORE_STEMS);
    const stemMetasStore = tx.objectStore(STORE_STEM_METAS);
    const versionsStore = tx.objectStore(STORE_STEM_VERSIONS);
    const versionMetasStore = tx.objectStore(STORE_STEM_VERSION_METAS);

    // Non-destructive archive: before switching active trackId slot to the new record,
    // ensure any pre-existing record for this track is preserved in version history.
    const existingReq = stemsStore.get(normalizedRecord.trackId);
    existingReq.onsuccess = () => {
      const existing = existingReq.result as TrackStemsRecord | undefined;
      if (existing && existing.trackId) {
        const existingVid = ensureStemVersionId(existing);
        if (existingVid !== versionId) {
          const archivedRecord: TrackStemsRecord = {
            ...existing,
            versionId: existingVid,
          };
          versionsStore.put(archivedRecord);
          versionMetasStore.put(buildStemMeta(archivedRecord));
        }
      }
      stemsStore.put(normalizedRecord);
      stemMetasStore.put(meta);
      versionsStore.put(normalizedRecord);
      versionMetasStore.put(meta);
    };
    existingReq.onerror = () => {
      stemsStore.put(normalizedRecord);
      stemMetasStore.put(meta);
      versionsStore.put(normalizedRecord);
      versionMetasStore.put(meta);
    };

    tx.oncomplete = () => {
      try {
        localStorage.setItem(STEM_METAS_MIGRATED_KEY, '1');
      } catch {
        // ignore storage quota
      }
      resolve();
    };
    tx.onerror = () => {
      const err = tx.error;
      if (err && err.name === 'QuotaExceededError') {
        reject(new Error('浏览器存储空间不足，无法缓存分离音轨，请清理部分缓存后重试。'));
      } else {
        reject(err || new Error('保存分离音轨失败'));
      }
    };
  });
}

export async function getTrackStems(
  trackId: string
): Promise<TrackStemsRecord | undefined> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_STEMS, 'readonly');
  return wrapRequest(tx.objectStore(STORE_STEMS).get(trackId)) as Promise<
    TrackStemsRecord | undefined
  >;
}

export async function getStemVersionRecord(
  versionId: string
): Promise<TrackStemsRecord | undefined> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_STEM_VERSIONS, 'readonly');
  const direct = (await wrapRequest(
    tx.objectStore(STORE_STEM_VERSIONS).get(versionId)
  )) as TrackStemsRecord | undefined;
  if (direct) return direct;

  // Fallback for legacy single-slot stems created before version history upgrade
  let found: TrackStemsRecord | undefined;
  await new Promise<void>((resolve) => {
    const fallbackTx = db.transaction(STORE_STEMS, 'readonly');
    const req = fallbackTx.objectStore(STORE_STEMS).openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        const rec = cursor.value as TrackStemsRecord;
        if (rec && ensureStemVersionId(rec) === versionId) {
          found = { ...rec, versionId };
          resolve();
          return;
        }
        cursor.continue();
      } else {
        resolve();
      }
    };
    req.onerror = () => resolve();
  });
  return found;
}

export async function getAllStemVersionMetas(): Promise<TrackStemsMeta[]> {
  const db = await openDatabase();
  const [versionList, activeList] = await Promise.all([
    wrapRequest(
      db.transaction(STORE_STEM_VERSION_METAS, 'readonly').objectStore(STORE_STEM_VERSION_METAS).getAll()
    )
      .then((v) => v as TrackStemsMeta[])
      .catch(() => [] as TrackStemsMeta[]),
    getAllStemMetas().catch(() => [] as TrackStemsMeta[]),
  ]);

  const byVid = new Map<string, TrackStemsMeta>();
  for (const item of versionList) {
    const vid = ensureStemVersionId(item);
    byVid.set(vid, { ...item, versionId: vid });
  }

  for (const active of activeList) {
    const vid = ensureStemVersionId(active);
    const hasMatch =
      byVid.has(vid) ||
      Array.from(byVid.values()).some(
        (v) =>
          v.trackId === active.trackId &&
          v.createdAt === active.createdAt &&
          v.modelId === active.modelId
      );
    if (!hasMatch) {
      byVid.set(vid, { ...active, versionId: vid });
    }
  }

  return Array.from(byVid.values()).sort(
    (a, b) => (b.createdAt || 0) - (a.createdAt || 0)
  );
}

export async function getStemVersionMetasForTrack(
  trackId: string
): Promise<TrackStemsMeta[]> {
  const all = await getAllStemVersionMetas();
  return all.filter((m) => m.trackId === trackId);
}

export async function activateStemVersion(
  trackId: string,
  versionId: string
): Promise<TrackStemsMeta | null> {
  const rec = await getStemVersionRecord(versionId);
  if (!rec || rec.trackId !== trackId) return null;
  const normalized: TrackStemsRecord = {
    ...rec,
    versionId: ensureStemVersionId(rec),
  };
  const meta = buildStemMeta(normalized);
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(
      [STORE_STEMS, STORE_STEM_METAS, STORE_STEM_VERSIONS, STORE_STEM_VERSION_METAS],
      'readwrite'
    );
    tx.objectStore(STORE_STEMS).put(normalized);
    tx.objectStore(STORE_STEM_METAS).put(meta);
    tx.objectStore(STORE_STEM_VERSIONS).put(normalized);
    tx.objectStore(STORE_STEM_VERSION_METAS).put(meta);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  return meta;
}

export async function deleteStemVersion(
  trackId: string,
  versionId: string
): Promise<{ nextActiveMeta: TrackStemsMeta | null }> {
  const db = await openDatabase();
  const [activeMeta, remainingForTrack] = await Promise.all([
    wrapRequest(
      db.transaction(STORE_STEM_METAS, 'readonly').objectStore(STORE_STEM_METAS).get(trackId)
    )
      .then((v) => v as TrackStemsMeta | undefined)
      .catch(() => undefined),
    getStemVersionMetasForTrack(trackId),
  ]);

  const remaining = remainingForTrack.filter(
    (m) => ensureStemVersionId(m) !== versionId
  );

  const activeVid = activeMeta ? ensureStemVersionId(activeMeta) : null;
  const deletingActive = activeVid === versionId;

  let nextActiveRecord: TrackStemsRecord | undefined;
  let nextActiveMeta: TrackStemsMeta | null = activeMeta
    ? { ...activeMeta, versionId: activeVid! }
    : null;

  if (deletingActive) {
    if (remaining.length > 0) {
      const candidate = remaining[0];
      const rec = await getStemVersionRecord(ensureStemVersionId(candidate));
      if (rec) {
        nextActiveRecord = { ...rec, versionId: ensureStemVersionId(rec) };
        nextActiveMeta = buildStemMeta(nextActiveRecord);
      } else {
        nextActiveMeta = null;
      }
    } else {
      nextActiveMeta = null;
    }
  }

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(
      [STORE_STEMS, STORE_STEM_METAS, STORE_STEM_VERSIONS, STORE_STEM_VERSION_METAS],
      'readwrite'
    );
    tx.objectStore(STORE_STEM_VERSIONS).delete(versionId);
    tx.objectStore(STORE_STEM_VERSION_METAS).delete(versionId);

    if (deletingActive) {
      if (nextActiveRecord && nextActiveMeta) {
        tx.objectStore(STORE_STEMS).put(nextActiveRecord);
        tx.objectStore(STORE_STEM_METAS).put(nextActiveMeta);
      } else {
        tx.objectStore(STORE_STEMS).delete(trackId);
        tx.objectStore(STORE_STEM_METAS).delete(trackId);
      }
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  return { nextActiveMeta };
}

export async function getAllStemMetas(): Promise<TrackStemsMeta[]> {
  const db = await openDatabase();
  const readTx = db.transaction(STORE_STEM_METAS, 'readonly');
  const existing = (await wrapRequest(
    readTx.objectStore(STORE_STEM_METAS).getAll()
  )) as TrackStemsMeta[];

  let migrated = false;
  try {
    migrated = localStorage.getItem(STEM_METAS_MIGRATED_KEY) === '1';
  } catch {
    migrated = false;
  }

  if (existing.length > 0) {
    if (!migrated) {
      try {
        localStorage.setItem(STEM_METAS_MIGRATED_KEY, '1');
      } catch {
        // ignore
      }
    }
    return existing.map((m) => ({ ...m, versionId: ensureStemVersionId(m) }));
  }

  if (migrated) {
    return existing;
  }

  // One-time cursor-based migration so legacy records never spike RAM with getAll()
  const metas: TrackStemsMeta[] = [];
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_STEMS, 'readonly');
    const req = tx.objectStore(STORE_STEMS).openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor) {
        const rec = cursor.value as TrackStemsRecord;
        if (rec && rec.trackId) {
          metas.push(buildStemMeta(rec));
        }
        cursor.continue();
      } else {
        resolve();
      }
    };
    req.onerror = () => reject(req.error);
  });

  if (metas.length > 0) {
    await new Promise<void>((resolve) => {
      const tx = db.transaction([STORE_STEM_METAS, STORE_STEM_VERSION_METAS], 'readwrite');
      const store = tx.objectStore(STORE_STEM_METAS);
      const vStore = tx.objectStore(STORE_STEM_VERSION_METAS);
      for (const m of metas) {
        store.put(m);
        vStore.put(m);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  }

  try {
    localStorage.setItem(STEM_METAS_MIGRATED_KEY, '1');
  } catch {
    // ignore
  }

  return metas;
}

export async function deleteTrackStems(trackId: string): Promise<void> {
  const db = await openDatabase();
  const versions = await getStemVersionMetasForTrack(trackId);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      [STORE_STEMS, STORE_STEM_METAS, STORE_STEM_VERSIONS, STORE_STEM_VERSION_METAS],
      'readwrite'
    );
    tx.objectStore(STORE_STEMS).delete(trackId);
    tx.objectStore(STORE_STEM_METAS).delete(trackId);
    const svStore = tx.objectStore(STORE_STEM_VERSIONS);
    const svmStore = tx.objectStore(STORE_STEM_VERSION_METAS);
    for (const v of versions) {
      if (v.versionId) {
        svStore.delete(v.versionId);
        svmStore.delete(v.versionId);
      }
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getCachedModelBytes(modelId: string): Promise<ArrayBuffer | undefined> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_MODELS, 'readonly');
    return (await wrapRequest(tx.objectStore(STORE_MODELS).get(modelId))) as
      | ArrayBuffer
      | undefined;
  } catch {
    return undefined;
  }
}

export async function saveCachedModelBytes(
  modelId: string,
  bytes: ArrayBuffer
): Promise<void> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_MODELS, 'readwrite');
    await wrapRequest(tx.objectStore(STORE_MODELS).put(bytes, modelId));
  } catch {
    // Non-fatal if browser quota skips persisting 66MB ONNX weights
  }
}

export async function getAllPlaylists(): Promise<Playlist[]> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_PLAYLISTS, 'readonly');
  const items = await wrapRequest(tx.objectStore(STORE_PLAYLISTS).getAll());
  return (items as Playlist[]).sort((a, b) => a.createdAt - b.createdAt);
}

export async function savePlaylist(playlist: Playlist): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_PLAYLISTS, 'readwrite');
  await wrapRequest(tx.objectStore(STORE_PLAYLISTS).put(playlist));
}

export async function deletePlaylistById(id: string): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_PLAYLISTS, 'readwrite');
  await wrapRequest(tx.objectStore(STORE_PLAYLISTS).delete(id));
}

async function getSetting<T>(key: string, fallback: T): Promise<T> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_SETTINGS, 'readonly');
    const val = await wrapRequest(tx.objectStore(STORE_SETTINGS).get(key));
    return val !== undefined ? { ...fallback, ...val } : fallback;
  } catch {
    return fallback;
  }
}

async function setSetting<T>(key: string, value: T): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_SETTINGS, 'readwrite');
  await wrapRequest(tx.objectStore(STORE_SETTINGS).put(value, key));
}

export function normalizeAudioSettings(
  raw?: Partial<AudioDspSettings> | null
): AudioDspSettings {
  const merged = {
    ...DEFAULT_AUDIO_SETTINGS,
    ...(raw || {}),
  };
  const gains =
    Array.isArray(raw?.eqGains) && raw.eqGains.length === 7
      ? ([...raw.eqGains] as AudioDspSettings['eqGains'])
      : ([...DEFAULT_AUDIO_SETTINGS.eqGains] as AudioDspSettings['eqGains']);
  return {
    ...merged,
    eqGains: gains,
  };
}

export const loadAudioSettings = async (): Promise<AudioDspSettings> => {
  const raw = await getSetting<AudioDspSettings>('audioSettings', DEFAULT_AUDIO_SETTINGS);
  return normalizeAudioSettings(raw);
};

export const saveAudioSettings = (s: AudioDspSettings) =>
  setSetting('audioSettings', normalizeAudioSettings(s));

export const loadMusicLabSettings = async (): Promise<MusicLabSettings> => {
  const raw = await getSetting<MusicLabSettings>('musicLabSettings', DEFAULT_MUSIC_LAB_SETTINGS);
  return normalizeMusicLabSettings(raw);
};

export const saveMusicLabSettings = (s: MusicLabSettings) =>
  setSetting('musicLabSettings', normalizeMusicLabSettings(s));

const SAVED_AUDIO_PRESETS_KEY = 'savedAudioPresets';
const ACTIVE_AUDIO_PRESET_ID_KEY = 'activeAudioPresetId';

export async function loadSavedAudioPresets(): Promise<SavedAudioPreset[]> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_SETTINGS, 'readonly');
    const raw = await wrapRequest(tx.objectStore(STORE_SETTINGS).get(SAVED_AUDIO_PRESETS_KEY));
    if (!Array.isArray(raw)) return [];
    return (raw as SavedAudioPreset[])
      .filter((item) => Boolean(item && item.id && item.name && item.settings))
      .map((item) => ({
        ...item,
        settings: normalizeAudioSettings(item.settings),
      }))
      .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
  } catch {
    return [];
  }
}

export async function saveSavedAudioPresets(
  presets: SavedAudioPreset[]
): Promise<void> {
  const normalized = presets.map((p) => ({
    ...p,
    settings: normalizeAudioSettings(p.settings),
  }));
  await setSetting(SAVED_AUDIO_PRESETS_KEY, normalized);
}

export async function loadActiveAudioPresetId(): Promise<string | null> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_SETTINGS, 'readonly');
    const raw = await wrapRequest(tx.objectStore(STORE_SETTINGS).get(ACTIVE_AUDIO_PRESET_ID_KEY));
    return typeof raw === 'string' && raw.length > 0 ? raw : null;
  } catch {
    return null;
  }
}

export async function saveActiveAudioPresetId(id: string | null): Promise<void> {
  await setSetting(ACTIVE_AUDIO_PRESET_ID_KEY, id);
}

export function normalizePersonalization(
  raw?: Partial<PersonalizationSettings> | null
): PersonalizationSettings {
  const merged = {
    ...DEFAULT_PERSONALIZATION,
    ...(raw || {}),
  };
  return {
    ...merged,
    liquidTypography: {
      ...(DEFAULT_PERSONALIZATION.liquidTypography!),
      ...(raw?.liquidTypography || {}),
      targets: {
        ...(DEFAULT_PERSONALIZATION.liquidTypography!.targets),
        ...(raw?.liquidTypography?.targets || {}),
      },
    },
  };
}

export const loadPersonalization = async (): Promise<PersonalizationSettings> => {
  const raw = await getSetting<PersonalizationSettings>(
    'personalization',
    DEFAULT_PERSONALIZATION
  );
  return normalizePersonalization(raw);
};

export const savePersonalization = (s: PersonalizationSettings) =>
  setSetting('personalization', normalizePersonalization(s));

export const loadPlaybackPrefs = () =>
  getSetting<PlaybackPrefs>('playbackPrefs', DEFAULT_PLAYBACK_PREFS);

export const savePlaybackPrefs = (p: PlaybackPrefs) =>
  setSetting('playbackPrefs', p);

export async function hasInitializedDemo(): Promise<boolean> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_SETTINGS, 'readonly');
    const val = await wrapRequest(tx.objectStore(STORE_SETTINGS).get('demoSeeded'));
    return Boolean(val);
  } catch {
    return false;
  }
}

export async function markDemoInitialized(): Promise<void> {
  await setSetting('demoSeeded', true);
}

export const TARGET_APP_QUOTA_BYTES = 100 * 1024 * 1024 * 1024; // 100 GB

export interface StorageEstimateInfo {
  usageBytes: number;
  quotaBytes: number;
  browserQuotaBytes: number;
  targetQuotaBytes: number;
  persisted: boolean;
}

export async function getStorageEstimate(): Promise<StorageEstimateInfo> {
  let usageBytes = 0;
  let browserQuotaBytes = 0;
  let persisted = false;

  try {
    if (navigator.storage && navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      usageBytes = est.usage || 0;
      browserQuotaBytes = est.quota || 0;
    }
    if (navigator.storage && typeof navigator.storage.persisted === 'function') {
      persisted = await navigator.storage.persisted();
    }
  } catch {
    // Non-fatal
  }

  return {
    usageBytes,
    quotaBytes: Math.max(browserQuotaBytes, TARGET_APP_QUOTA_BYTES),
    browserQuotaBytes,
    targetQuotaBytes: TARGET_APP_QUOTA_BYTES,
    persisted,
  };
}

export async function requestPersistentStorage(): Promise<boolean> {
  try {
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      const persisted = await navigator.storage.persisted?.();
      if (persisted) return true;
      return await navigator.storage.persist();
    }
  } catch {
    // Non-fatal
  }
  return false;
}

export async function clearAllMusicData(): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      [
        STORE_TRACKS,
        STORE_BLOBS,
        STORE_PLAYLISTS,
        STORE_STEMS,
        STORE_STEM_METAS,
        STORE_STEM_VERSIONS,
        STORE_STEM_VERSION_METAS,
        STORE_MVS,
        STORE_MV_BLOBS,
        STORE_SETTINGS,
      ],
      'readwrite'
    );
    tx.objectStore(STORE_TRACKS).clear();
    tx.objectStore(STORE_BLOBS).clear();
    tx.objectStore(STORE_PLAYLISTS).clear();
    tx.objectStore(STORE_STEMS).clear();
    tx.objectStore(STORE_STEM_METAS).clear();
    tx.objectStore(STORE_STEM_VERSIONS).clear();
    tx.objectStore(STORE_STEM_VERSION_METAS).clear();
    tx.objectStore(STORE_MVS).clear();
    tx.objectStore(STORE_MV_BLOBS).clear();
    tx.objectStore(STORE_SETTINGS).delete('pendingMvTimelines');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearTracksStore(): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_TRACKS, STORE_BLOBS], 'readwrite');
    tx.objectStore(STORE_TRACKS).clear();
    tx.objectStore(STORE_BLOBS).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearPlaylistsStore(): Promise<void> {
  const db = await openDatabase();
  const tx = db.transaction(STORE_PLAYLISTS, 'readwrite');
  await wrapRequest(tx.objectStore(STORE_PLAYLISTS).clear());
}

export async function clearStemsStore(): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(
      [STORE_STEMS, STORE_STEM_METAS, STORE_STEM_VERSIONS, STORE_STEM_VERSION_METAS],
      'readwrite'
    );
    tx.objectStore(STORE_STEMS).clear();
    tx.objectStore(STORE_STEM_METAS).clear();
    tx.objectStore(STORE_STEM_VERSIONS).clear();
    tx.objectStore(STORE_STEM_VERSION_METAS).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getAllAiTasks(): Promise<AiTaskRecord[]> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_AI_TASKS, 'readonly');
    const list = (await wrapRequest(
      tx.objectStore(STORE_AI_TASKS).getAll()
    )) as AiTaskRecord[];
    return list
      .sort((a, b) => (b.createdAt || b.startedAt) - (a.createdAt || a.startedAt))
      .slice(0, 200);
  } catch {
    return [];
  }
}

export async function saveAiTask(task: AiTaskRecord): Promise<void> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_AI_TASKS, 'readwrite');
    await wrapRequest(tx.objectStore(STORE_AI_TASKS).put(task));
  } catch {
    // Non-fatal
  }
}

export async function deleteAiTaskById(taskId: string): Promise<void> {
  try {
    await clearMvExportCheckpoint(taskId);
    await deleteMvExportResult(taskId);
    const db = await openDatabase();
    const tx = db.transaction(STORE_AI_TASKS, 'readwrite');
    await wrapRequest(tx.objectStore(STORE_AI_TASKS).delete(taskId));
  } catch {
    // Non-fatal
  }
}

export async function clearAiTasks(): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(
      [
        STORE_AI_TASKS,
        STORE_MV_EXPORT_CHECKPOINTS,
        STORE_MV_EXPORT_CHUNKS,
        STORE_MV_EXPORT_RESULTS,
      ],
      'readwrite'
    );
    tx.objectStore(STORE_AI_TASKS).clear();
    tx.objectStore(STORE_MV_EXPORT_CHECKPOINTS).clear();
    tx.objectStore(STORE_MV_EXPORT_CHUNKS).clear();
    tx.objectStore(STORE_MV_EXPORT_RESULTS).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getAllStemRecords(): Promise<TrackStemsRecord[]> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_STEMS, 'readonly');
    return (await wrapRequest(tx.objectStore(STORE_STEMS).getAll())) as TrackStemsRecord[];
  } catch {
    return [];
  }
}

export async function saveAiTasksBatch(tasks: AiTaskRecord[]): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_AI_TASKS, 'readwrite');
    const store = tx.objectStore(STORE_AI_TASKS);
    for (const t of tasks) {
      store.put(t);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function stripMvBlob(rec: TrackMvRecord): TrackMvMeta {
  const { videoBlob: _blob, ...meta } = rec;
  return meta;
}

export async function saveTrackMv(record: TrackMvRecord): Promise<void> {
  const db = await openDatabase();
  const { videoBlob, ...meta } = record;
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_MVS, STORE_MV_BLOBS], 'readwrite');
    tx.objectStore(STORE_MVS).put(meta);
    if (videoBlob) {
      tx.objectStore(STORE_MV_BLOBS).put(videoBlob, record.id);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => {
      const err = tx.error;
      if (err && err.name === 'QuotaExceededError') {
        reject(new Error('浏览器本地存储空间已满，请删除旧 MV 缓存后重试。'));
      } else {
        reject(err || new Error('保存 MV 视频到本地数据库失败'));
      }
    };
  });
}

async function hydrateMvRecord(
  db: IDBDatabase,
  rec: TrackMvRecord
): Promise<TrackMvRecord> {
  if (rec.videoBlob && rec.videoBlob.size > 0) return rec;
  if (rec.sourceType === 'url' && rec.externalUrl) return rec;
  try {
    const tx = db.transaction(STORE_MV_BLOBS, 'readonly');
    const blob = (await wrapRequest(
      tx.objectStore(STORE_MV_BLOBS).get(rec.id)
    )) as Blob | undefined;
    return blob && blob.size > 0 ? { ...rec, videoBlob: blob } : rec;
  } catch {
    return rec;
  }
}

export async function getTrackMvs(trackId: string): Promise<TrackMvRecord[]> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_MVS, 'readonly');
    const store = tx.objectStore(STORE_MVS);
    let items: TrackMvRecord[];
    if (store.indexNames.contains('by_trackId')) {
      items = (await wrapRequest(
        store.index('by_trackId').getAll(trackId)
      )) as TrackMvRecord[];
    } else {
      const all = (await wrapRequest(store.getAll())) as TrackMvRecord[];
      items = all.filter((m) => m.trackId === trackId);
    }
    const hydrated = await Promise.all(items.map((item) => hydrateMvRecord(db, item)));
    return hydrated.sort((a, b) => b.addedAt - a.addedAt);
  } catch {
    return [];
  }
}

export async function getMvRecordById(
  mvId: string
): Promise<TrackMvRecord | undefined> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_MVS, 'readonly');
    const rec = (await wrapRequest(tx.objectStore(STORE_MVS).get(mvId))) as
      | TrackMvRecord
      | undefined;
    if (!rec) return undefined;
    return hydrateMvRecord(db, rec);
  } catch {
    return undefined;
  }
}

export async function getMvBlobById(mvId: string): Promise<Blob | undefined> {
  try {
    const db = await openDatabase();
    const txBlob = db.transaction(STORE_MV_BLOBS, 'readonly');
    const blob = (await wrapRequest(
      txBlob.objectStore(STORE_MV_BLOBS).get(mvId)
    )) as Blob | undefined;
    if (blob && blob.size > 0) return blob;

    // Legacy fallback if an older MV stored videoBlob inline inside STORE_MVS
    const txMeta = db.transaction(STORE_MVS, 'readonly');
    const rec = (await wrapRequest(txMeta.objectStore(STORE_MVS).get(mvId))) as
      | TrackMvRecord
      | undefined;
    if (rec?.videoBlob && rec.videoBlob.size > 0) {
      return rec.videoBlob;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export async function getAllMvMetas(): Promise<TrackMvMeta[]> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_MVS, 'readonly');
    const all = (await wrapRequest(tx.objectStore(STORE_MVS).getAll())) as TrackMvRecord[];
    return all.map(stripMvBlob).sort((a, b) => b.addedAt - a.addedAt);
  } catch {
    return [];
  }
}

export async function getAllMvRecords(): Promise<TrackMvRecord[]> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_MVS, 'readonly');
    const all = (await wrapRequest(tx.objectStore(STORE_MVS).getAll())) as TrackMvRecord[];
    return Promise.all(all.map((item) => hydrateMvRecord(db, item)));
  } catch {
    return [];
  }
}

export async function setActiveTrackMv(
  trackId: string,
  mvId: string
): Promise<void> {
  const db = await openDatabase();
  const txRead = db.transaction(STORE_MVS, 'readonly');
  const storeRead = txRead.objectStore(STORE_MVS);
  const items = (
    storeRead.indexNames.contains('by_trackId')
      ? await wrapRequest(storeRead.index('by_trackId').getAll(trackId))
      : ((await wrapRequest(storeRead.getAll())) as TrackMvRecord[]).filter(
          (m) => m.trackId === trackId
        )
  ) as TrackMvRecord[];
  if (items.length === 0) return;

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_MVS, 'readwrite');
    const store = tx.objectStore(STORE_MVS);
    for (const item of items) {
      const { videoBlob: _ignored, ...meta } = item;
      store.put({ ...meta, isActive: item.id === mvId });
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function updateMvRecordMeta(
  mvId: string,
  patch: Partial<TrackMvMeta>
): Promise<TrackMvRecord | undefined> {
  const db = await openDatabase();
  const txRead = db.transaction(STORE_MVS, 'readonly');
  const existing = (await wrapRequest(txRead.objectStore(STORE_MVS).get(mvId))) as
    | TrackMvRecord
    | undefined;
  if (!existing) return undefined;

  // Migrate any legacy inline videoBlob out of STORE_MVS cleanly
  const legacyBlob = existing.videoBlob;
  const { videoBlob: _ignored, ...existingMeta } = existing;

  const updatedMeta: TrackMvMeta = {
    ...existingMeta,
    ...patch,
    id: existing.id,
    trackId: existing.trackId,
    timeline: patch.timeline
      ? { ...existing.timeline, ...patch.timeline }
      : existing.timeline,
  };

  await new Promise<void>((resolve, reject) => {
    const stores = legacyBlob ? [STORE_MVS, STORE_MV_BLOBS] : [STORE_MVS];
    const tx = db.transaction(stores, 'readwrite');
    tx.objectStore(STORE_MVS).put(updatedMeta);
    if (legacyBlob) {
      tx.objectStore(STORE_MV_BLOBS).put(legacyBlob, mvId);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  return updatedMeta;
}

export async function deleteMvById(mvId: string): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_MVS, STORE_MV_BLOBS], 'readwrite');
    tx.objectStore(STORE_MVS).delete(mvId);
    tx.objectStore(STORE_MV_BLOBS).delete(mvId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearAllMvs(): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_MVS, STORE_MV_BLOBS], 'readwrite');
    tx.objectStore(STORE_MVS).clear();
    tx.objectStore(STORE_MV_BLOBS).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// ---------- Deferred / Pending MV Timeline Presets (cross-device sync before MV video upload) ----------

const PENDING_MV_TIMELINES_KEY = 'pendingMvTimelines';

function normalizeMatchText(value?: string): string {
  return (value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function stripFileExtension(fileName?: string): string {
  return normalizeMatchText(fileName).replace(/\.[^/.]+$/, '');
}

export async function loadPendingMvTimelines(): Promise<PendingMvTimelineRecord[]> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_SETTINGS, 'readonly');
    const raw = await wrapRequest(
      tx.objectStore(STORE_SETTINGS).get(PENDING_MV_TIMELINES_KEY)
    );
    if (!Array.isArray(raw)) return [];
    return (raw as PendingMvTimelineRecord[])
      .filter((item) => Boolean(item && item.id && item.timeline))
      .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
  } catch {
    return [];
  }
}

export async function savePendingMvTimelines(
  items: PendingMvTimelineRecord[]
): Promise<void> {
  await setSetting(PENDING_MV_TIMELINES_KEY, items);
}

export async function upsertPendingMvTimelinesBatch(
  incoming: PendingMvTimelineRecord[]
): Promise<number> {
  if (incoming.length === 0) return 0;
  const existing = await loadPendingMvTimelines();
  const next = [...existing];
  let addedOrUpdated = 0;

  for (const item of incoming) {
    if (!item || !item.timeline) continue;
    const normFile = normalizeMatchText(item.fileName);
    const normTrackTitle = normalizeMatchText(item.trackTitle);
    const normTrackArtist = normalizeMatchText(item.trackArtist);
    const normMvTitle = normalizeMatchText(item.mvTitle);

    const idx = next.findIndex((cur) => {
      if (cur.id === item.id) return true;
      if (normFile && normalizeMatchText(cur.fileName) === normFile) {
        if (!normTrackTitle || !normalizeMatchText(cur.trackTitle)) return true;
        if (normalizeMatchText(cur.trackTitle) === normTrackTitle) return true;
      }
      if (
        item.trackId &&
        cur.trackId === item.trackId &&
        normMvTitle &&
        normalizeMatchText(cur.mvTitle) === normMvTitle
      ) {
        return true;
      }
      if (
        normTrackTitle &&
        normalizeMatchText(cur.trackTitle) === normTrackTitle &&
        normalizeMatchText(cur.trackArtist) === normTrackArtist &&
        normMvTitle &&
        normalizeMatchText(cur.mvTitle) === normMvTitle
      ) {
        return true;
      }
      return false;
    });

    if (idx >= 0) {
      next[idx] = { ...next[idx], ...item, savedAt: item.savedAt || Date.now() };
    } else {
      next.unshift({
        ...item,
        savedAt: item.savedAt || Date.now(),
      });
    }
    addedOrUpdated++;
  }

  await savePendingMvTimelines(next.slice(0, 300));
  return addedOrUpdated;
}

export async function removePendingMvTimelineById(id: string): Promise<void> {
  const existing = await loadPendingMvTimelines();
  const filtered = existing.filter((item) => item.id !== id);
  if (filtered.length !== existing.length) {
    await savePendingMvTimelines(filtered);
  }
}

export async function clearPendingMvTimelines(): Promise<void> {
  await savePendingMvTimelines([]);
}

export async function matchAndConsumePendingMvTimeline(candidate: {
  trackId?: string;
  trackTitle?: string;
  trackArtist?: string;
  fileName?: string;
  mvTitle?: string;
  fileSizeBytes?: number;
  durationSec?: number;
}): Promise<PendingMvTimelineRecord | null> {
  const pending = await loadPendingMvTimelines();
  if (pending.length === 0) return null;

  const candFile = normalizeMatchText(candidate.fileName);
  const candStem = stripFileExtension(candidate.fileName);
  const candMvTitle = normalizeMatchText(candidate.mvTitle) || candStem;
  const candTrackTitle = normalizeMatchText(candidate.trackTitle);
  const candTrackArtist = normalizeMatchText(candidate.trackArtist);

  let bestIdx = -1;
  let bestScore = 0;

  for (let i = 0; i < pending.length; i++) {
    const p = pending[i];
    const pFile = normalizeMatchText(p.fileName);
    const pStem = stripFileExtension(p.fileName);
    const pMvTitle = normalizeMatchText(p.mvTitle) || pStem;
    const pTrackTitle = normalizeMatchText(p.trackTitle);
    const pTrackArtist = normalizeMatchText(p.trackArtist);

    const exactFileMatch = Boolean(candFile && pFile && candFile === pFile);
    const exactSizeMatch = Boolean(
      candidate.fileSizeBytes &&
        p.fileSizeBytes &&
        candidate.fileSizeBytes > 0 &&
        candidate.fileSizeBytes === p.fileSizeBytes
    );
    const stemMatch = Boolean(candStem && pStem && candStem === pStem);

    // Avoid cross-song mismatches when uploading an unrelated file onto a different track
    if (
      !exactFileMatch &&
      !exactSizeMatch &&
      pTrackTitle &&
      candTrackTitle &&
      pTrackTitle !== candTrackTitle
    ) {
      continue;
    }

    let score = 0;
    if (exactFileMatch) score += 100;
    else if (stemMatch) score += 65;

    if (exactSizeMatch) score += 80;

    const exactTrackMatch = Boolean(
      candidate.trackId && p.trackId && candidate.trackId === p.trackId
    );
    const exactTrackTitleMatch = Boolean(
      candTrackTitle && pTrackTitle && candTrackTitle === pTrackTitle
    );

    if (exactTrackMatch) {
      score += 55;
    }

    if (exactTrackTitleMatch) {
      if (!pTrackArtist || !candTrackArtist || pTrackArtist === candTrackArtist) {
        score += 60;
      } else {
        score += 45;
      }
    }

    if (candMvTitle && pMvTitle && candMvTitle === pMvTitle) {
      score += 35;
    } else if (
      candTrackTitle &&
      pMvTitle &&
      (pMvTitle.includes(candTrackTitle) || candTrackTitle.includes(pMvTitle))
    ) {
      score += 25;
    }

    if (
      candidate.durationSec &&
      p.durationSec &&
      candidate.durationSec > 0 &&
      p.durationSec > 0 &&
      Math.abs(candidate.durationSec - p.durationSec) <= 2.5
    ) {
      score += 25;
    }

    const qualified =
      exactFileMatch ||
      exactSizeMatch ||
      exactTrackMatch ||
      exactTrackTitleMatch ||
      score >= 55;

    if (qualified && score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }

  if (bestIdx < 0) return null;

  const matched = pending[bestIdx];
  const remaining = pending.filter((_, idx) => idx !== bestIdx);
  await savePendingMvTimelines(remaining);
  return matched;
}

// ---------- Cached Artist / Composer Portrait Avatars ----------

export async function getAllArtistAvatars(): Promise<ArtistAvatarRecord[]> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_ARTIST_AVATARS, 'readonly');
    const items = await wrapRequest(tx.objectStore(STORE_ARTIST_AVATARS).getAll());
    return items as ArtistAvatarRecord[];
  } catch {
    return [];
  }
}

export async function getArtistAvatar(
  artistKey: string
): Promise<ArtistAvatarRecord | undefined> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_ARTIST_AVATARS, 'readonly');
    return (await wrapRequest(
      tx.objectStore(STORE_ARTIST_AVATARS).get(artistKey)
    )) as ArtistAvatarRecord | undefined;
  } catch {
    return undefined;
  }
}

export async function saveArtistAvatar(record: ArtistAvatarRecord): Promise<void> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_ARTIST_AVATARS, 'readwrite');
    await wrapRequest(tx.objectStore(STORE_ARTIST_AVATARS).put(record));
  } catch {
    // Non-fatal if browser storage quota declines small portrait cache
  }
}

export async function deleteArtistAvatar(artistKey: string): Promise<void> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_ARTIST_AVATARS, 'readwrite');
    await wrapRequest(tx.objectStore(STORE_ARTIST_AVATARS).delete(artistKey));
  } catch {
    // Non-fatal
  }
}

// ---------- MV Export Resumable Checkpoints & Download Results ----------

export async function saveMvExportCheckpoint(
  meta: MvExportCheckpointMeta,
  newBatch: MvExportChunkBatch | null
): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const stores = newBatch
      ? [STORE_MV_EXPORT_CHECKPOINTS, STORE_MV_EXPORT_CHUNKS]
      : [STORE_MV_EXPORT_CHECKPOINTS];
    const tx = db.transaction(stores, 'readwrite');
    tx.objectStore(STORE_MV_EXPORT_CHECKPOINTS).put(meta);
    if (newBatch) {
      tx.objectStore(STORE_MV_EXPORT_CHUNKS).put(newBatch);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => {
      const err = tx.error;
      if (err && err.name === 'QuotaExceededError') {
        reject(new Error('浏览器存储空间不足，无法继续保存断点缓存'));
      } else {
        reject(err || new Error('保存导出断点失败'));
      }
    };
  });
}

export async function getMvExportCheckpointMeta(
  taskId: string
): Promise<MvExportCheckpointMeta | undefined> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_MV_EXPORT_CHECKPOINTS, 'readonly');
    return (await wrapRequest(
      tx.objectStore(STORE_MV_EXPORT_CHECKPOINTS).get(taskId)
    )) as MvExportCheckpointMeta | undefined;
  } catch {
    return undefined;
  }
}

export async function loadMvExportCheckpoint(taskId: string): Promise<{
  meta: MvExportCheckpointMeta;
  batches: MvExportChunkBatch[];
} | null> {
  try {
    const db = await openDatabase();
    const metaTx = db.transaction(STORE_MV_EXPORT_CHECKPOINTS, 'readonly');
    const meta = (await wrapRequest(
      metaTx.objectStore(STORE_MV_EXPORT_CHECKPOINTS).get(taskId)
    )) as MvExportCheckpointMeta | undefined;
    if (!meta) return null;

    const chunksTx = db.transaction(STORE_MV_EXPORT_CHUNKS, 'readonly');
    const store = chunksTx.objectStore(STORE_MV_EXPORT_CHUNKS);
    let batches: MvExportChunkBatch[];
    if (store.indexNames.contains('by_taskId')) {
      batches = (await wrapRequest(
        store.index('by_taskId').getAll(taskId)
      )) as MvExportChunkBatch[];
    } else {
      const all = (await wrapRequest(store.getAll())) as MvExportChunkBatch[];
      batches = all.filter((b) => b.taskId === taskId);
    }
    batches.sort((a, b) => a.batchIndex - b.batchIndex);
    return { meta, batches };
  } catch {
    return null;
  }
}

export async function clearMvExportCheckpoint(taskId: string): Promise<void> {
  try {
    const db = await openDatabase();
    const readTx = db.transaction(STORE_MV_EXPORT_CHUNKS, 'readonly');
    const chunkStore = readTx.objectStore(STORE_MV_EXPORT_CHUNKS);
    const chunkKeys = chunkStore.indexNames.contains('by_taskId')
      ? ((await wrapRequest(
          chunkStore.index('by_taskId').getAllKeys(taskId)
        )) as IDBValidKey[])
      : ((await wrapRequest(chunkStore.getAll())) as MvExportChunkBatch[])
          .filter((b) => b.taskId === taskId)
          .map((b) => b.id);

    await new Promise<void>((resolve) => {
      const tx = db.transaction(
        [STORE_MV_EXPORT_CHECKPOINTS, STORE_MV_EXPORT_CHUNKS],
        'readwrite'
      );
      tx.objectStore(STORE_MV_EXPORT_CHECKPOINTS).delete(taskId);
      const delStore = tx.objectStore(STORE_MV_EXPORT_CHUNKS);
      for (const k of chunkKeys) {
        delStore.delete(k);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Non-fatal
  }
}

export async function saveMvExportResult(record: MvExportResultRecord): Promise<void> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_MV_EXPORT_RESULTS, 'readwrite');
    await wrapRequest(tx.objectStore(STORE_MV_EXPORT_RESULTS).put(record));
  } catch {
    // Non-fatal if very large finished file exceeds quota; browser already triggers download directly
  }
}

export async function getMvExportResult(
  taskId: string
): Promise<MvExportResultRecord | undefined> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_MV_EXPORT_RESULTS, 'readonly');
    return (await wrapRequest(
      tx.objectStore(STORE_MV_EXPORT_RESULTS).get(taskId)
    )) as MvExportResultRecord | undefined;
  } catch {
    return undefined;
  }
}

export async function deleteMvExportResult(taskId: string): Promise<void> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_MV_EXPORT_RESULTS, 'readwrite');
    await wrapRequest(tx.objectStore(STORE_MV_EXPORT_RESULTS).delete(taskId));
  } catch {
    // Non-fatal
  }
}

export async function deleteMvExportResultAndCheckpoints(taskId: string): Promise<number> {
  let freedBytes = 0;
  try {
    const existing = await getMvExportResult(taskId);
    if (existing) {
      freedBytes += existing.blob?.size || existing.sizeBytes || 0;
    }
    const cp = await loadMvExportCheckpoint(taskId);
    if (cp) {
      for (const batch of cp.batches) {
        for (const vc of batch.videoChunks || []) {
          freedBytes += vc.data?.byteLength || 0;
        }
        for (const ac of batch.audioChunks || []) {
          freedBytes += ac.data?.byteLength || 0;
        }
      }
    }
  } catch {
    // Ignore estimation error
  }
  await deleteMvExportResult(taskId);
  await clearMvExportCheckpoint(taskId);
  return freedBytes;
}

export async function getMvExportCacheStats(): Promise<{
  count: number;
  totalBytes: number;
}> {
  try {
    const db = await openDatabase();
    const resTx = db.transaction(STORE_MV_EXPORT_RESULTS, 'readonly');
    const results = (await wrapRequest(
      resTx.objectStore(STORE_MV_EXPORT_RESULTS).getAll()
    )) as MvExportResultRecord[];

    let totalBytes = 0;
    for (const r of results) {
      totalBytes += r.blob?.size || r.sizeBytes || 0;
    }

    const chunkTx = db.transaction(STORE_MV_EXPORT_CHUNKS, 'readonly');
    const chunks = (await wrapRequest(
      chunkTx.objectStore(STORE_MV_EXPORT_CHUNKS).getAll()
    )) as MvExportChunkBatch[];
    for (const batch of chunks) {
      for (const vc of batch.videoChunks || []) {
        totalBytes += vc.data?.byteLength || 0;
      }
      for (const ac of batch.audioChunks || []) {
        totalBytes += ac.data?.byteLength || 0;
      }
    }

    return {
      count: results.length,
      totalBytes,
    };
  } catch {
    return { count: 0, totalBytes: 0 };
  }
}

export type StorageCategoryId =
  | 'audio'
  | 'mvs'
  | 'mvExports'
  | 'stems'
  | 'playlists'
  | 'avatars'
  | 'aiTasks';

export interface StorageSubItem {
  id: string;
  label: string;
  meta: string;
  sizeBytes: number;
  kind?: string;
}

export interface StorageCategoryBreakdown {
  id: StorageCategoryId;
  title: string;
  description: string;
  totalBytes: number;
  itemCount: number;
  items: StorageSubItem[];
}

function estimateJsonBytes(value: unknown): number {
  try {
    return new TextEncoder().encode(JSON.stringify(value)).byteLength;
  } catch {
    return 0;
  }
}

export async function clearAllMvExportData(): Promise<void> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(
      [STORE_MV_EXPORT_RESULTS, STORE_MV_EXPORT_CHECKPOINTS, STORE_MV_EXPORT_CHUNKS],
      'readwrite'
    );
    tx.objectStore(STORE_MV_EXPORT_RESULTS).clear();
    tx.objectStore(STORE_MV_EXPORT_CHECKPOINTS).clear();
    tx.objectStore(STORE_MV_EXPORT_CHUNKS).clear();
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } catch {
    // Non-fatal
  }
}

export async function clearAllArtistAvatars(): Promise<void> {
  try {
    const db = await openDatabase();
    const tx = db.transaction(STORE_ARTIST_AVATARS, 'readwrite');
    await wrapRequest(tx.objectStore(STORE_ARTIST_AVATARS).clear());
  } catch {
    // Non-fatal
  }
}

export async function getDetailedStorageBreakdown(): Promise<StorageCategoryBreakdown[]> {
  const db = await openDatabase();

  // Read all records in parallel read-only transactions
  const [
    tracks,
    blobKeys,
    blobValues,
    mvMetas,
    mvBlobKeys,
    mvBlobValues,
    exportResults,
    exportCheckpoints,
    exportChunks,
    stems,
    stemVersions,
    playlists,
    avatars,
    aiTasks,
  ] = await Promise.all([
    wrapRequest(db.transaction(STORE_TRACKS, 'readonly').objectStore(STORE_TRACKS).getAll())
      .then((v) => v as TrackMetadata[])
      .catch(() => [] as TrackMetadata[]),
    wrapRequest(db.transaction(STORE_BLOBS, 'readonly').objectStore(STORE_BLOBS).getAllKeys())
      .then((v) => v as IDBValidKey[])
      .catch(() => [] as IDBValidKey[]),
    wrapRequest(db.transaction(STORE_BLOBS, 'readonly').objectStore(STORE_BLOBS).getAll())
      .then((v) => v as Blob[])
      .catch(() => [] as Blob[]),
    wrapRequest(db.transaction(STORE_MVS, 'readonly').objectStore(STORE_MVS).getAll())
      .then((v) => v as TrackMvRecord[])
      .catch(() => [] as TrackMvRecord[]),
    wrapRequest(db.transaction(STORE_MV_BLOBS, 'readonly').objectStore(STORE_MV_BLOBS).getAllKeys())
      .then((v) => v as IDBValidKey[])
      .catch(() => [] as IDBValidKey[]),
    wrapRequest(db.transaction(STORE_MV_BLOBS, 'readonly').objectStore(STORE_MV_BLOBS).getAll())
      .then((v) => v as Blob[])
      .catch(() => [] as Blob[]),
    wrapRequest(
      db.transaction(STORE_MV_EXPORT_RESULTS, 'readonly').objectStore(STORE_MV_EXPORT_RESULTS).getAll()
    )
      .then((v) => v as MvExportResultRecord[])
      .catch(() => [] as MvExportResultRecord[]),
    wrapRequest(
      db
        .transaction(STORE_MV_EXPORT_CHECKPOINTS, 'readonly')
        .objectStore(STORE_MV_EXPORT_CHECKPOINTS)
        .getAll()
    )
      .then((v) => v as MvExportCheckpointMeta[])
      .catch(() => [] as MvExportCheckpointMeta[]),
    wrapRequest(
      db.transaction(STORE_MV_EXPORT_CHUNKS, 'readonly').objectStore(STORE_MV_EXPORT_CHUNKS).getAll()
    )
      .then((v) => v as MvExportChunkBatch[])
      .catch(() => [] as MvExportChunkBatch[]),
    wrapRequest(db.transaction(STORE_STEMS, 'readonly').objectStore(STORE_STEMS).getAll())
      .then((v) => v as TrackStemsRecord[])
      .catch(() => [] as TrackStemsRecord[]),
    wrapRequest(
      db.transaction(STORE_STEM_VERSIONS, 'readonly').objectStore(STORE_STEM_VERSIONS).getAll()
    )
      .then((v) => v as TrackStemsRecord[])
      .catch(() => [] as TrackStemsRecord[]),
    wrapRequest(db.transaction(STORE_PLAYLISTS, 'readonly').objectStore(STORE_PLAYLISTS).getAll())
      .then((v) => v as Playlist[])
      .catch(() => [] as Playlist[]),
    wrapRequest(
      db.transaction(STORE_ARTIST_AVATARS, 'readonly').objectStore(STORE_ARTIST_AVATARS).getAll()
    )
      .then((v) => v as ArtistAvatarRecord[])
      .catch(() => [] as ArtistAvatarRecord[]),
    wrapRequest(db.transaction(STORE_AI_TASKS, 'readonly').objectStore(STORE_AI_TASKS).getAll())
      .then((v) => v as AiTaskRecord[])
      .catch(() => [] as AiTaskRecord[]),
  ]);

  const trackById = new Map<string, TrackMetadata>();
  for (const t of tracks) trackById.set(t.id, t);

  const audioSizeMap = new Map<string, number>();
  blobKeys.forEach((k, idx) => {
    const b = blobValues[idx];
    audioSizeMap.set(String(k), b?.size || 0);
  });

  const mvSizeMap = new Map<string, number>();
  mvBlobKeys.forEach((k, idx) => {
    const b = mvBlobValues[idx];
    mvSizeMap.set(String(k), b?.size || 0);
  });

  const taskById = new Map<string, AiTaskRecord>();
  for (const task of aiTasks) taskById.set(task.id, task);

  // 1. Audio tracks
  const audioItems: StorageSubItem[] = tracks
    .map((t) => {
      const blobBytes = audioSizeMap.get(t.id) || 0;
      const fallback = t.fileSize || 0;
      return {
        id: t.id,
        label: t.title || '未命名曲目',
        meta: `${t.artist || '未知艺人'}${t.album ? ` · ${t.album}` : ''}`,
        sizeBytes: blobBytes || fallback,
        kind: 'track',
      };
    })
    .sort((a, b) => b.sizeBytes - a.sizeBytes);

  // 2. Bound MV videos
  const mvItems: StorageSubItem[] = mvMetas
    .map((mv) => {
      const linkedTrack = trackById.get(mv.trackId);
      const blobBytes = mvSizeMap.get(mv.id) || mv.videoBlob?.size || 0;
      const isExternalUrl = mv.sourceType === 'url';
      return {
        id: mv.id,
        label: mv.title || mv.fileName || '未命名 MV',
        meta: `${linkedTrack ? `关联：${linkedTrack.title}` : '本地 MV'} · ${
          isExternalUrl ? '外链' : '本地视频'
        }`,
        sizeBytes: isExternalUrl ? estimateJsonBytes(mv) : blobBytes,
        kind: 'mv',
      };
    })
    .sort((a, b) => b.sizeBytes - a.sizeBytes);

  // 3. Exported MV videos (MV + lyrics + album bundled video exports + checkpoints)
  const chunkBytesByTask = new Map<string, number>();
  for (const batch of exportChunks) {
    let bytes = chunkBytesByTask.get(batch.taskId) || 0;
    for (const vc of batch.videoChunks || []) bytes += vc.data?.byteLength || 0;
    for (const ac of batch.audioChunks || []) bytes += ac.data?.byteLength || 0;
    chunkBytesByTask.set(batch.taskId, bytes);
  }

  const mvExportItems: StorageSubItem[] = [];
  const seenExportTasks = new Set<string>();
  for (const res of exportResults) {
    seenExportTasks.add(res.taskId);
    const task = taskById.get(res.taskId);
    mvExportItems.push({
      id: res.taskId,
      label: res.fileName || task?.sourceTrackTitle || task?.taskName || '导出 MV 视频',
      meta: `已完成导出 · ${res.mimeType || 'video/mp4'}${
        task?.sourceTrackTitle ? ` · ${task.sourceTrackTitle}` : ''
      }`,
      sizeBytes: (res.blob?.size || res.sizeBytes || 0) + (chunkBytesByTask.get(res.taskId) || 0),
      kind: 'result',
    });
  }
  for (const cp of exportCheckpoints) {
    if (seenExportTasks.has(cp.taskId)) continue;
    const task = taskById.get(cp.taskId);
    mvExportItems.push({
      id: cp.taskId,
      label:
        cp.mvFileName ||
        task?.sourceTrackTitle ||
        task?.taskName ||
        `MV 导出分片缓存 (${cp.taskId.slice(0, 6)})`,
      meta: `断点缓存 · ${cp.width}×${cp.height} ${cp.fps}fps`,
      sizeBytes: chunkBytesByTask.get(cp.taskId) || 0,
      kind: 'checkpoint',
    });
  }
  // Orphaned chunks without meta or result
  for (const [taskId, bytes] of chunkBytesByTask.entries()) {
    if (seenExportTasks.has(taskId)) continue;
    if (exportCheckpoints.some((c) => c.taskId === taskId)) continue;
    mvExportItems.push({
      id: taskId,
      label: `残留导出缓存 (${taskId.slice(0, 8)})`,
      meta: '未完成或残留分片数据',
      sizeBytes: bytes,
      kind: 'checkpoint',
    });
  }
  mvExportItems.sort((a, b) => b.sizeBytes - a.sizeBytes);

  // 4. AI Separated Stems (all preserved versions, deduplicated by versionId)
  const mergedStemRecordsMap = new Map<string, TrackStemsRecord>();
  for (const s of stemVersions) {
    mergedStemRecordsMap.set(ensureStemVersionId(s), s);
  }
  for (const s of stems) {
    const vid = ensureStemVersionId(s);
    if (!mergedStemRecordsMap.has(vid)) {
      mergedStemRecordsMap.set(vid, s);
    }
  }
  const stemItems: StorageSubItem[] = Array.from(mergedStemRecordsMap.values())
    .map((s) => {
      const t = trackById.get(s.trackId);
      const bytes = (s.vocalBlob?.size || 0) + (s.instrumentalBlob?.size || 0);
      return {
        id: ensureStemVersionId(s),
        label: t ? `${t.title}` : `音轨 ${s.trackId.slice(0, 8)}`,
        meta: `${t?.artist || '未知艺人'} · ${s.modelName || 'AI 分离'}`,
        sizeBytes: bytes,
        kind: 'stem',
      };
    })
    .sort((a, b) => b.sizeBytes - a.sizeBytes);

  // 5. Playlists
  const playlistItems: StorageSubItem[] = playlists
    .map((p) => ({
      id: p.id,
      label: p.name || '未命名歌单',
      meta: `包含 ${p.trackIds?.length || 0} 首曲目`,
      sizeBytes: estimateJsonBytes(p),
      kind: 'playlist',
    }))
    .sort((a, b) => b.sizeBytes - a.sizeBytes);

  // 6. Artist Avatars
  const avatarItems: StorageSubItem[] = avatars
    .map((a) => ({
      id: a.artistKey,
      label: a.artistName || a.artistKey,
      meta: a.isCustom ? '自定义头像' : a.sourceName || '在线缓存头像',
      sizeBytes: (a.dataUrl?.length || 0) + estimateJsonBytes(a.candidates || []),
      kind: 'avatar',
    }))
    .sort((a, b) => b.sizeBytes - a.sizeBytes);

  // 7. AI Task History
  const aiTaskItems: StorageSubItem[] = aiTasks
    .map((t) => ({
      id: t.id,
      label: t.taskName || t.sourceTrackTitle || 'AI 任务记录',
      meta: `${t.category} · ${t.status}`,
      sizeBytes: estimateJsonBytes(t),
      kind: 'aiTask',
    }))
    .sort((a, b) => b.sizeBytes - a.sizeBytes);

  const sumBytes = (arr: StorageSubItem[]) =>
    arr.reduce((acc, item) => acc + (Number.isFinite(item.sizeBytes) ? item.sizeBytes : 0), 0);

  return [
    {
      id: 'mvExports',
      title: '导出的 MV 融合视频（MV + 歌词 + 专辑）',
      description: '已生成的 MV 歌词专辑打包导出视频及断点分片缓存',
      totalBytes: sumBytes(mvExportItems),
      itemCount: mvExportItems.length,
      items: mvExportItems,
    },
    {
      id: 'mvs',
      title: '绑定 MV 视频素材',
      description: '导入并关联到歌曲的本地 MV 视频及时间轴元数据',
      totalBytes: sumBytes(mvItems),
      itemCount: mvItems.length,
      items: mvItems,
    },
    {
      id: 'audio',
      title: '歌曲与无损音频',
      description: '曲库中保存的音频文件、封面与歌词元数据',
      totalBytes: sumBytes(audioItems),
      itemCount: audioItems.length,
      items: audioItems,
    },
    {
      id: 'stems',
      title: 'AI 分离音轨（人声与伴奏）',
      description: '本地缓存的人声与伴奏双轨音频数据',
      totalBytes: sumBytes(stemItems),
      itemCount: stemItems.length,
      items: stemItems,
    },
    {
      id: 'playlists',
      title: '歌单与播放列表',
      description: '自建歌单与收藏列表元数据',
      totalBytes: sumBytes(playlistItems),
      itemCount: playlistItems.length,
      items: playlistItems,
    },
    {
      id: 'avatars',
      title: '歌手头像缓存',
      description: '自动匹配或自定义的歌手头像图片缓存',
      totalBytes: sumBytes(avatarItems),
      itemCount: avatarItems.length,
      items: avatarItems,
    },
    {
      id: 'aiTasks',
      title: 'AI 任务与历史记录',
      description: '任务中心保存的处理记录与执行日志',
      totalBytes: sumBytes(aiTaskItems),
      itemCount: aiTaskItems.length,
      items: aiTaskItems,
    },
  ];
}
