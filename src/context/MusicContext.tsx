import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { audioEngine } from '../audio/AudioEngine';
import { parseAudioFileToTrack } from '../services/audioMetadata';
import {
  activateStemVersion as activateStemVersionInDb,
  clearAllMusicData,
  deleteMvById,
  deletePlaylistById,
  deleteStemVersion as deleteStemVersionInDb,
  deleteTrackById,
  deleteTrackStems,
  getAllMvMetas,
  getAllPlaylists,
  getAllStemMetas,
  getAllStemVersionMetas,
  getAllTracks,
  getAudioBlob,
  getMvRecordById,
  getTrackMvs,
  getTrackStems,
  hasInitializedDemo,
  loadActiveAudioPresetId,
  loadAudioSettings,
  loadMusicLabSettings,
  loadPendingMvTimelines,
  loadPersonalization,
  loadPlaybackPrefs,
  loadSavedAudioPresets,
  markDemoInitialized,
  matchAndConsumePendingMvTimeline,
  normalizeAudioSettings,
  removePendingMvTimelineById,
  requestPersistentStorage,
  saveActiveAudioPresetId,
  saveAudioSettings,
  saveMusicLabSettings,
  savePersonalization,
  savePlaybackPrefs,
  savePlaylist,
  saveSavedAudioPresets,
  saveTrackMv,
  saveTrackWithBlob,
  setActiveTrackMv,
  updateMvRecordMeta,
  updateTrackMetadata,
} from '../services/storage';
import {
  AudioDspSettings,
  MusicLabSettings,
  MvMidBreakRange,
  MvTheaterPhase,
  NavPage,
  PendingMvTimelineRecord,
  PersonalizationSettings,
  Playlist,
  RepeatMode,
  SavedAudioPreset,
  SeparationEngineMode,
  TrackColorPalette,
  TrackMetadata,
  TrackMvMeta,
  TrackMvRecord,
  TrackMvTimelineConfig,
  TrackStemsMeta,
} from '../types/music';
import { normalizeMusicLabSettings } from '../audio/musicLabMath';
import {
  extractPaletteFromImage,
  resizeCoverToDataUrl,
} from '../utils/colorExtractor';
import {
  DEFAULT_AUDIO_SETTINGS,
  DEFAULT_MUSIC_LAB_SETTINGS,
  DEFAULT_PALETTE,
  DEFAULT_PERSONALIZATION,
} from '../utils/constants';
import { generateDemoTracks } from '../utils/demoAudioGenerator';
import {
  LyricTargetLanguage,
  translateLyricsToBilingual,
} from '../utils/lrcParser';
import {
  computeSyncedMvTime,
  computeTheaterVisualState,
  createDefaultMvTimeline,
  findTriggeredMidBreak,
  getCompletedBreakIdsForAudioSeek,
  MV_CMD_STORAGE_KEY,
  MV_SYNC_CHANNEL_NAME,
  MV_SYNC_STORAGE_KEY,
  MvBlobResponseMessage,
  MvRemoteCommand,
  MvSyncSnapshot,
  normalizeMidBreaks,
  probeVideoDuration,
} from '../utils/mvTimeline';
import {
  classifyTimeJump,
  JumpDirection,
  MvTransitionKind,
} from '../utils/motionTransitions';

const MV_SKIP_PREFS_STORAGE_KEY = 'lumina_mv_skip_prefs_v1';

type MvSkipPrefs = {
  mvSkipIntro?: boolean;
  mvSkipMidBreak?: boolean;
  mvSkipOutro?: boolean;
};

function readPersistedMvSkipPrefs(): MvSkipPrefs {
  try {
    const raw = window.localStorage.getItem(MV_SKIP_PREFS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as MvSkipPrefs;
    const out: MvSkipPrefs = {};
    if (typeof parsed.mvSkipIntro === 'boolean') out.mvSkipIntro = parsed.mvSkipIntro;
    if (typeof parsed.mvSkipMidBreak === 'boolean') out.mvSkipMidBreak = parsed.mvSkipMidBreak;
    if (typeof parsed.mvSkipOutro === 'boolean') out.mvSkipOutro = parsed.mvSkipOutro;
    return out;
  } catch {
    return {};
  }
}

function writePersistedMvSkipPrefs(prefs: MvSkipPrefs): void {
  try {
    window.localStorage.setItem(
      MV_SKIP_PREFS_STORAGE_KEY,
      JSON.stringify({
        mvSkipIntro: Boolean(prefs.mvSkipIntro),
        mvSkipMidBreak: Boolean(prefs.mvSkipMidBreak),
        mvSkipOutro: Boolean(prefs.mvSkipOutro),
      })
    );
  } catch {
    // ignore storage errors
  }
}

const THEME_PALETTES: Record<string, TrackColorPalette> = {
  burgundy: {
    primary: '#e8437f',
    secondary: '#9d2c6b',
    deep: '#1a050d',
    rgbPrimary: [232, 67, 127],
    rgbSecondary: [157, 44, 107],
  },
  violet: {
    primary: '#a855f7',
    secondary: '#ec4899',
    deep: '#150723',
    rgbPrimary: [168, 85, 247],
    rgbSecondary: [236, 72, 153],
  },
  emerald: {
    primary: '#10b981',
    secondary: '#06b6d4',
    deep: '#051916',
    rgbPrimary: [16, 185, 129],
    rgbSecondary: [6, 182, 212],
  },
};

export type { MvTransitionKind };

const NEUTRAL_THEATER_VISUAL = {
  uiOpacity: 1,
  isTheaterClarity: true,
  skipLabel: null as string | null,
  skipSubLabel: null as string | null,
  songAudioGain: 1,
  mvAudioGain: 0,
};

export interface PlaybackTimeContextValue {
  currentTime: number;
  duration: number;
  mvPhaseTime: number;
  mvUiOpacity: number;
  mvTheaterClarity: boolean;
  mvVideoMuted: boolean;
  mvAudioGain: number;
  mvSkipLabel: string | null;
  mvSkipSubLabel: string | null;
  mvTargetTime: number;
  mvTransitionSeq: number;
  mvTransitionKind: MvTransitionKind;
  seekJumpSeq: number;
  seekJumpDirection: JumpDirection;
  seekJumpDeltaSec: number;
  getExpectedMvTargetTime: () => number;
}

const PlaybackTimeContext = createContext<PlaybackTimeContextValue | null>(null);

interface MusicContextValue {
  activePage: NavPage;
  setActivePage: (p: NavPage) => void;
  tracks: TrackMetadata[];
  playlists: Playlist[];
  queueIds: string[];
  currentTrack: TrackMetadata | null;
  isPlaying: boolean;
  volume: number;
  muted: boolean;
  shuffle: boolean;
  shufflePlayedIds: string[];
  repeat: RepeatMode;
  isQueueOpen: boolean;
  setIsQueueOpen: (open: boolean) => void;
  showLyricsInPlayer: boolean;
  setShowLyricsInPlayer: (show: boolean) => void;
  isFullscreen: boolean;
  isBrowserFullscreen: boolean;
  toggleFullscreen: () => Promise<void>;
  exitFullscreen: () => Promise<void>;
  enterBrowserFullscreen: (suppressToast?: boolean) => Promise<boolean>;
  exitBrowserFullscreen: () => Promise<void>;
  toggleBrowserFullscreen: () => Promise<void>;
  audioSettings: AudioDspSettings;
  personalization: PersonalizationSettings;
  activePalette: TrackColorPalette;
  isImporting: boolean;
  importProgress: string | null;
  toastMessage: string | null;
  showToast: (msg: string) => void;

  // Playback controls
  playTrackById: (id: string, customQueue?: string[]) => Promise<void>;
  togglePlayPause: () => Promise<void>;
  playNext: (manual?: boolean) => Promise<void>;
  playPrev: () => Promise<void>;
  seekTo: (timeSec: number) => void;
  setVolume: (vol: number) => void;
  toggleMute: () => void;
  toggleShuffle: () => void;
  cycleRepeat: () => void;

  // Queue operations
  enqueueTrack: (id: string) => void;
  removeFromQueue: (id: string) => void;
  clearQueue: () => void;

  // Library & Metadata
  importLocalFiles: (files: FileList | File[]) => Promise<void>;
  importRemoteMp3File: (opts: {
    file: File;
    title: string;
    artist: string;
    album?: string;
    coverUrl?: string;
    lyricsRaw?: string;
    autoPlay?: boolean;
  }) => Promise<TrackMetadata | null>;
  webSearchSeedQuery: string;
  openWebSongSearch: (query?: string) => void;
  toggleFavorite: (id: string) => Promise<void>;
  deleteTrack: (id: string) => Promise<void>;
  updateTrackInfo: (
    id: string,
    patch: { title: string; artist: string; composer?: string; album?: string }
  ) => Promise<void>;
  updateTrackCover: (id: string, imageFile: File) => Promise<void>;
  updateTrackCoverFromDataUrl: (id: string, imageDataUrl: string) => Promise<void>;
  updateTrackLyrics: (id: string, lyricsRaw: string) => Promise<void>;
  translateTrackLyrics: (
    id: string,
    targetLanguage?: LyricTargetLanguage,
    style?: string,
    providerId?: string,
    modelName?: string
  ) => Promise<void>;
  isTranslatingLyrics: boolean;
  updateLyricsOffset: (id: string, offsetMs: number) => Promise<void>;
  loadDemoLibrary: () => Promise<void>;
  resetLibrary: () => Promise<void>;

  // Playlists
  createPlaylist: (name: string, description?: string) => Promise<Playlist>;
  renamePlaylist: (id: string, name: string) => Promise<void>;
  deletePlaylist: (id: string) => Promise<void>;
  addTrackToPlaylist: (playlistId: string, trackId: string) => Promise<void>;
  removeTrackFromPlaylist: (playlistId: string, trackId: string) => Promise<void>;
  playPlaylist: (playlistId: string, startTrackId?: string) => Promise<void>;

  // Settings & Saved Audio Presets
  musicLabSettings: MusicLabSettings;
  updateMusicLabSettings: (patch: Partial<MusicLabSettings>) => void;
  resetMusicLabSettings: () => void;
  savedAudioPresets: SavedAudioPreset[];
  activeAudioPresetId: string | null;
  updateAudioSettings: (patch: Partial<AudioDspSettings>) => void;
  resetAudioSettings: () => void;
  saveNewAudioPreset: (name: string) => Promise<SavedAudioPreset>;
  overwriteAudioPreset: (id: string, name?: string) => Promise<SavedAudioPreset | null>;
  applyAudioPreset: (id: string) => void;
  deleteAudioPreset: (id: string) => Promise<void>;
  updatePersonalization: (patch: Partial<PersonalizationSettings>) => void;

  // Stem Cache & Decoupled Playback Sync (task execution lives in TaskCenterContext)
  stemMetas: Record<string, TrackStemsMeta>;
  stemVersionMetas: Record<string, TrackStemsMeta[]>;
  currentTrackStemMeta: TrackStemsMeta | null;
  separationEngineMode: SeparationEngineMode;
  setSeparationEngineMode: (mode: SeparationEngineMode) => void;
  refreshStemMetas: (
    updatedTrackId?: string,
    autoEnableIfLoaded?: boolean
  ) => Promise<void>;
  importTrackAndStemsToPlayer: (trackId: string, versionId?: string) => Promise<void>;
  activateStemVersion: (trackId: string, versionId: string) => Promise<void>;
  pauseMainPlayer: () => void;
  removeTrackStems: (trackId: string, versionId?: string) => Promise<void>;
  reloadAllLibraryData: () => Promise<void>;

  // MV Library & Theater Timeline Sync
  trackMvs: TrackMvMeta[];
  allMvCountByTrack: Record<string, number>;
  pendingMvTimelines: PendingMvTimelineRecord[];
  activeMv: TrackMvRecord | null;
  activeMvVideoUrl: string | null;
  mvPhase: MvTheaterPhase;
  activeMidBreak: MvMidBreakRange | null;
  standaloneMvConnected: boolean;
  uploadTrackMvFile: (trackId: string, file: File) => Promise<TrackMvMeta>;
  bindTrackMvUrl: (trackId: string, url: string, title?: string) => Promise<TrackMvMeta>;
  selectActiveTrackMv: (trackId: string, mvId: string) => Promise<void>;
  updateTrackMvConfig: (mvId: string, patch: Partial<TrackMvMeta>) => Promise<void>;
  deleteTrackMv: (mvId: string) => Promise<void>;
  refreshPendingMvTimelines: () => Promise<void>;
  removePendingMvTimeline: (id: string) => Promise<void>;
  skipMvPhase: () => Promise<void>;
  restartTrackWithMvIntro: () => Promise<void>;
  seekMvTimeline: (mvTimeSec: number) => void;
}

const MusicContext = createContext<MusicContextValue | null>(null);

export const MusicProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const [activePage, setActivePage] = useState<NavPage>('player');
  const [webSearchSeedQuery, setWebSearchSeedQuery] = useState<string>('');
  const [tracks, setTracks] = useState<TrackMetadata[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [queueIds, setQueueIds] = useState<string[]>([]);
  const [currentTrackId, setCurrentTrackId] = useState<string | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolumeState] = useState(0.85);
  const [muted, setMuted] = useState(false);
  const [shuffle, setShuffle] = useState(false);
  const [shufflePlayedIds, setShufflePlayedIds] = useState<string[]>([]);
  const [repeat, setRepeat] = useState<RepeatMode>('all');

  const [isQueueOpen, setIsQueueOpen] = useState(false);
  const [showLyricsInPlayer, setShowLyricsInPlayer] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isBrowserFullscreen, setIsBrowserFullscreen] = useState(false);
  const explicitBrowserFsRef = useRef(false);

  const [audioSettings, setAudioSettings] = useState<AudioDspSettings>(
    DEFAULT_AUDIO_SETTINGS
  );
  const [musicLabSettings, setMusicLabSettings] = useState<MusicLabSettings>(
    DEFAULT_MUSIC_LAB_SETTINGS
  );
  const [savedAudioPresets, setSavedAudioPresets] = useState<SavedAudioPreset[]>([]);
  const [activeAudioPresetId, setActiveAudioPresetId] = useState<string | null>(null);
  const [personalization, setPersonalization] = useState<PersonalizationSettings>(() => ({
    ...DEFAULT_PERSONALIZATION,
    ...readPersistedMvSkipPrefs(),
  }));

  const [isImporting, setIsImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<string | null>(null);
  const [isTranslatingLyrics, setIsTranslatingLyrics] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const [stemMetas, setStemMetas] = useState<Record<string, TrackStemsMeta>>({});
  const [stemVersionMetas, setStemVersionMetas] = useState<Record<string, TrackStemsMeta[]>>({});
  const [separationEngineMode, setSeparationEngineMode] =
    useState<SeparationEngineMode>('auto');

  // MV state
  const [trackMvs, setTrackMvs] = useState<TrackMvMeta[]>([]);
  const [allMvCountByTrack, setAllMvCountByTrack] = useState<Record<string, number>>({});
  const [pendingMvTimelines, setPendingMvTimelines] = useState<PendingMvTimelineRecord[]>([]);
  const [activeMv, setActiveMv] = useState<TrackMvRecord | null>(null);
  const [activeMvVideoUrl, setActiveMvVideoUrl] = useState<string | null>(null);
  const [mvPhase, setMvPhase] = useState<MvTheaterPhase>('normal');
  const [mvPhaseTime, setMvPhaseTime] = useState(0);
  const [activeMidBreak, setActiveMidBreak] = useState<MvMidBreakRange | null>(null);
  const [standaloneMvConnected, setStandaloneMvConnected] = useState(false);
  const [mvTransitionState, setMvTransitionState] = useState<{
    seq: number;
    kind: MvTransitionKind;
  }>({ seq: 0, kind: 'none' });
  const [seekJumpState, setSeekJumpState] = useState<{
    seq: number;
    direction: JumpDirection;
    deltaSec: number;
  }>({ seq: 0, direction: 'none', deltaSec: 0 });

  const toastTimerRef = useRef<number | null>(null);
  const loadedTrackIdRef = useRef<string | null>(null);
  const loadSeqRef = useRef<number>(0);
  const mvObjectUrlRef = useRef<string | null>(null);
  const mvPhaseRef = useRef<MvTheaterPhase>('normal');
  const mvPhaseTimeRef = useRef<number>(0);
  const activeMidBreakRef = useRef<MvMidBreakRange | null>(null);
  const activeMvRef = useRef<TrackMvRecord | null>(null);
  const completedBreakIdsRef = useRef<Set<string>>(new Set());
  const introDoneForPlayRef = useRef<boolean>(false);
  const isPlayingRef = useRef<boolean>(false);
  const standaloneHeartbeatAtRef = useRef<number>(0);
  const mvChannelRef = useRef<BroadcastChannel | null>(null);
  const standaloneWindowsRef = useRef<Set<Window>>(new Set());
  const outroStartMvSecRef = useRef<number>(0);
  const allowIntroTailCrossfadeRef = useRef<boolean>(true);
  const lastLiveSnapAtRef = useRef<number>(0);
  const mvSyncSeqRef = useRef<number>(0);
  const normalEnteredAtPerfRef = useRef<number>(0);
  const theaterTransitionInFlightRef = useRef<boolean>(false);
  const pendingAutoplayUnlockRef = useRef<boolean>(false);
  const lastWatchdogPlayAtRef = useRef<number>(0);
  const mvVideoElCacheRef = useRef<HTMLVideoElement | null>(null);
  const cachedSortedBreaksRef = useRef<{
    mvId: string | null;
    rawRef: MvMidBreakRange[] | null;
    sorted: MvMidBreakRange[];
  }>({ mvId: null, rawRef: null, sorted: [] });
  const shufflePlayedIdsRef = useRef<Set<string>>(new Set());
  const shuffleHistoryRef = useRef<string[]>([]);

  const triggerMvTransition = useCallback((kind: MvTransitionKind) => {
    setMvTransitionState((prev) => ({ seq: prev.seq + 1, kind }));
  }, []);

  const dispatchMvPreJump = useCallback(
    (videoEl: HTMLVideoElement | null, kind: MvTransitionKind) => {
      if (!videoEl || kind === 'none') return;
      try {
        videoEl.dispatchEvent(
          new CustomEvent('lumina-mv-pre-jump', { detail: { kind } })
        );
      } catch {
        // ignore
      }
    },
    []
  );

  const triggerSeekJump = useCallback((fromSec: number, toSec: number) => {
    const cls = classifyTimeJump(fromSec, toSec, true);
    if (cls.isSignificantJump) {
      setSeekJumpState((prev) => ({
        seq: prev.seq + 1,
        direction: cls.direction,
        deltaSec: cls.deltaSec,
      }));
    }
    return cls;
  }, []);

  const getCachedMvVideoEl = useCallback((mvId?: string): HTMLVideoElement | null => {
    const cached = mvVideoElCacheRef.current;
    if (
      cached &&
      cached.isConnected &&
      (!mvId || cached.dataset.luminaMvId === mvId)
    ) {
      return cached;
    }
    const found = document.querySelector(
      'video[data-lumina-mv-stage="true"]'
    ) as HTMLVideoElement | null;
    mvVideoElCacheRef.current = found;
    if (found && (!mvId || found.dataset.luminaMvId === mvId)) {
      return found;
    }
    return null;
  }, []);

  const getCachedSortedMidBreaks = useCallback((mv: TrackMvRecord): MvMidBreakRange[] => {
    const raw = mv.timeline.midBreaks || [];
    const cache = cachedSortedBreaksRef.current;
    if (cache.mvId === mv.id && cache.rawRef === raw) {
      return cache.sorted;
    }
    const sorted = normalizeMidBreaks(raw);
    cachedSortedBreaksRef.current = { mvId: mv.id, rawRef: raw, sorted };
    return sorted;
  }, []);

  const SHUFFLE_STORAGE_KEY = 'lumina_shuffle_history_v1';

  const persistShuffleState = useCallback(
    (playedIds: Iterable<string>, historyIds: string[]) => {
      try {
        window.localStorage.setItem(
          SHUFFLE_STORAGE_KEY,
          JSON.stringify({
            playedIds: Array.from(playedIds),
            historyIds: historyIds.slice(-300),
            updatedAt: Date.now(),
          })
        );
      } catch {
        // Ignore storage quota or privacy mode errors
      }
    },
    []
  );

  const loadPersistedShuffleState = useCallback((): {
    playedIds: string[];
    historyIds: string[];
  } => {
    try {
      const raw = window.localStorage.getItem(SHUFFLE_STORAGE_KEY);
      if (!raw) return { playedIds: [], historyIds: [] };
      const parsed = JSON.parse(raw) as {
        playedIds?: unknown;
        historyIds?: unknown;
      };
      const playedIds = Array.isArray(parsed.playedIds)
        ? parsed.playedIds.filter((id): id is string => typeof id === 'string')
        : [];
      const historyIds = Array.isArray(parsed.historyIds)
        ? parsed.historyIds.filter((id): id is string => typeof id === 'string')
        : [];
      return { playedIds, historyIds };
    } catch {
      return { playedIds: [], historyIds: [] };
    }
  }, []);

  const syncShufflePlayedState = useCallback(() => {
    const arr = Array.from(shufflePlayedIdsRef.current);
    setShufflePlayedIds(arr);
    persistShuffleState(arr, shuffleHistoryRef.current);
  }, [persistShuffleState]);

  mvPhaseRef.current = mvPhase;
  activeMidBreakRef.current = activeMidBreak;
  activeMvRef.current = activeMv;
  isPlayingRef.current = isPlaying;

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
    }, 3400);
  }, []);

  const currentTrack = useMemo(
    () => tracks.find((t) => t.id === currentTrackId) || null,
    [tracks, currentTrackId]
  );

  const currentTrackStemMeta = useMemo(
    () => (currentTrackId ? stemMetas[currentTrackId] || null : null),
    [currentTrackId, stemMetas]
  );

  const activePalette = useMemo<TrackColorPalette>(() => {
    if (personalization.themePreset !== 'adaptive') {
      return THEME_PALETTES[personalization.themePreset] || DEFAULT_PALETTE;
    }
    if (personalization.followCoverColor && currentTrack?.palette) {
      return currentTrack.palette;
    }
    return DEFAULT_PALETTE;
  }, [personalization, currentTrack]);

  // Keep CSS variables updated with active palette
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--lumina-accent', activePalette.primary);
    root.style.setProperty('--lumina-secondary', activePalette.secondary);
    root.style.setProperty('--lumina-bg-deep', activePalette.deep);
  }, [activePalette]);

  // Refs for latest state inside audio event listeners
  const stateRef = useRef({
    tracks,
    queueIds,
    currentTrackId,
    shuffle,
    repeat,
  });
  stateRef.current = { tracks, queueIds, currentTrackId, shuffle, repeat };

  const audioSettingsRef = useRef<AudioDspSettings>(audioSettings);
  audioSettingsRef.current = audioSettings;
  const stemMetasRef = useRef<Record<string, TrackStemsMeta>>(stemMetas);
  stemMetasRef.current = stemMetas;
  const stemLoadInFlightRef = useRef<{ trackId: string; promise: Promise<boolean> } | null>(null);

  const ensureStemsLoaded = useCallback(async (trackId: string): Promise<boolean> => {
    if (!trackId) return false;
    if (loadedTrackIdRef.current !== trackId) return false;
    if (
      audioEngine.hasLoadedStems &&
      audioEngine.loadedStemsTrackId === trackId
    ) {
      return true;
    }
    const existing = stemLoadInFlightRef.current;
    if (existing && existing.trackId === trackId) {
      return existing.promise;
    }
    let promise: Promise<boolean>;
    promise = (async () => {
      try {
        const stems = await getTrackStems(trackId);
        if (!stems || loadedTrackIdRef.current !== trackId) return false;
        await audioEngine.loadStems(
          trackId,
          stems.vocalBlob,
          stems.instrumentalBlob
        );
        return loadedTrackIdRef.current === trackId;
      } catch (err) {
        console.warn('Failed to lazy-load cached stems:', err);
        return false;
      } finally {
        if (stemLoadInFlightRef.current?.trackId === trackId) {
          stemLoadInFlightRef.current = null;
        }
      }
    })();
    stemLoadInFlightRef.current = { trackId, promise };
    return promise;
  }, []);

  const mvPrefsRef = useRef({
    mvBackgroundEnabled: personalization.mvBackgroundEnabled !== false,
    mvStandaloneOnly: Boolean(personalization.mvStandaloneOnly),
    mvSkipIntro: Boolean(personalization.mvSkipIntro),
    mvSkipMidBreak: Boolean(personalization.mvSkipMidBreak),
    mvSkipOutro: Boolean(personalization.mvSkipOutro),
    volume,
    muted,
  });
  mvPrefsRef.current = {
    mvBackgroundEnabled: personalization.mvBackgroundEnabled !== false,
    mvStandaloneOnly: Boolean(personalization.mvStandaloneOnly),
    mvSkipIntro: Boolean(personalization.mvSkipIntro),
    mvSkipMidBreak: Boolean(personalization.mvSkipMidBreak),
    mvSkipOutro: Boolean(personalization.mvSkipOutro),
    volume,
    muted,
  };

  const getEffectiveMvTimeline = (
    timeline: TrackMvTimelineConfig,
    prefs: { mvSkipIntro: boolean; mvSkipMidBreak: boolean; mvSkipOutro: boolean }
  ): TrackMvTimelineConfig => {
    if (!prefs.mvSkipIntro && !prefs.mvSkipOutro) {
      return timeline;
    }
    return {
      ...timeline,
      introEnabled: prefs.mvSkipIntro ? false : timeline.introEnabled,
      outroEnabled: prefs.mvSkipOutro ? false : timeline.outroEnabled,
    };
  };

  const refreshAllMvCounts = useCallback(async () => {
    const allMetas = await getAllMvMetas();
    const counts: Record<string, number> = {};
    for (const m of allMetas) {
      counts[m.trackId] = (counts[m.trackId] || 0) + 1;
    }
    setAllMvCountByTrack(counts);
  }, []);

  const syncTrackMvsForTrack = useCallback(
    async (trackId: string | null): Promise<TrackMvRecord | null> => {
      const seq = ++mvSyncSeqRef.current;
      const prevObjUrl = mvObjectUrlRef.current;
      const scheduleRevoke = (url: string | null) => {
        if (!url) return;
        window.setTimeout(() => {
          try {
            URL.revokeObjectURL(url);
          } catch {
            // ignore
          }
        }, 450);
      };

      if (!trackId) {
        mvObjectUrlRef.current = null;
        setTrackMvs([]);
        setActiveMv(null);
        setActiveMvVideoUrl(null);
        scheduleRevoke(prevObjUrl);
        return null;
      }

      const records = await getTrackMvs(trackId);
      const chosen = records.find((r) => r.isActive) || records[0] || null;
      if (mvSyncSeqRef.current !== seq) {
        return chosen;
      }

      const metas: TrackMvMeta[] = records.map(({ videoBlob: _b, ...meta }) => meta);
      setTrackMvs(metas);
      setAllMvCountByTrack((prev) => ({
        ...prev,
        [trackId]: metas.length,
      }));

      // If the exact same MV is already active with a live blob/URL, keep it to avoid video reload flash
      if (chosen && activeMvRef.current?.id === chosen.id && mvObjectUrlRef.current) {
        setActiveMv(chosen);
        return chosen;
      }

      setActiveMv(chosen);

      if (chosen?.videoBlob) {
        const objUrl = URL.createObjectURL(chosen.videoBlob);
        mvObjectUrlRef.current = objUrl;
        setActiveMvVideoUrl(objUrl);
        if (prevObjUrl && prevObjUrl !== objUrl) {
          scheduleRevoke(prevObjUrl);
        }
      } else if (chosen?.externalUrl) {
        mvObjectUrlRef.current = null;
        setActiveMvVideoUrl(chosen.externalUrl);
        scheduleRevoke(prevObjUrl);
      } else {
        mvObjectUrlRef.current = null;
        setActiveMvVideoUrl(null);
        scheduleRevoke(prevObjUrl);
      }

      return chosen;
    },
    []
  );

  // Sync MV list & blob URL whenever currentTrackId changes (skip duplicate if playTrackById just initiated it)
  const mvSyncedForTrackRef = useRef<string | null>(null);
  useEffect(() => {
    if (mvSyncedForTrackRef.current === currentTrackId) return;
    mvSyncedForTrackRef.current = currentTrackId;
    syncTrackMvsForTrack(currentTrackId).catch(() => {});
  }, [currentTrackId, syncTrackMvsForTrack]);

  // Revoke MV blob URL on unmount
  useEffect(() => {
    return () => {
      if (mvObjectUrlRef.current) {
        URL.revokeObjectURL(mvObjectUrlRef.current);
        mvObjectUrlRef.current = null;
      }
    };
  }, []);

  const loadBlobIntoEngine = useCallback(
    async (
      track: TrackMetadata,
      autoplay: boolean,
      options?: { suppressAutoplay?: boolean }
    ) => {
      const seq = ++loadSeqRef.current;
      setCurrentTrackId(track.id);
      audioEngine.pause();
      const blob = await getAudioBlob(track.id);
      if (loadSeqRef.current !== seq) return;
      if (!blob || blob.size === 0) {
        showToast('未找到音频文件数据，请重新导入该歌曲');
        return;
      }
      audioEngine.loadBlob(blob);
      loadedTrackIdRef.current = track.id;
      setCurrentTime(0);
      setDuration(track.duration || 0);

      // Lazy-load AI-separated stems ONLY when dual-stem playback mode is active
      // (avoids reading & decoding 100-300 MB of FLAC/WAV PCM on every normal track switch)
      if (audioSettingsRef.current.stemModeActive && stemMetasRef.current[track.id]) {
        void ensureStemsLoaded(track.id);
      }

      if (autoplay && !options?.suppressAutoplay) {
        try {
          await audioEngine.play();
          setIsPlaying(true);
        } catch (err) {
          console.warn('Autoplay blocked until gesture:', err);
          setIsPlaying(false);
        }
      }
    },
    [showToast, ensureStemsLoaded]
  );

  const playTrackById = useCallback(
    async (
      id: string,
      customQueue?: string[],
      internalOpts?: { fromShuffleCycle?: boolean }
    ) => {
      const target = stateRef.current.tracks.find((t) => t.id === id);
      if (!target) return;

      // Unlock AudioContext + HTMLAudioElement synchronously inside user gesture BEFORE async IndexedDB reads
      audioEngine.unlockInUserGesture();
      pendingAutoplayUnlockRef.current = false;
      theaterTransitionInFlightRef.current = false;

      setCurrentTrackId(id); // Immediate UI & album cover popup update

      if (customQueue) {
        setQueueIds(customQueue);
        // New explicit queue starts a fresh shuffle cycle starting from this track
        shufflePlayedIdsRef.current = new Set([id]);
        shuffleHistoryRef.current = [id];
        syncShufflePlayedState();
      } else {
        if (!stateRef.current.queueIds.includes(id)) {
          setQueueIds((prev) => (prev.length > 0 ? [...prev, id] : [id]));
        }
        if (!internalOpts?.fromShuffleCycle && stateRef.current.shuffle) {
          shufflePlayedIdsRef.current.add(id);
          if (
            shuffleHistoryRef.current[shuffleHistoryRef.current.length - 1] !== id
          ) {
            shuffleHistoryRef.current = [...shuffleHistoryRef.current, id].slice(
              -200
            );
          }
          syncShufflePlayedState();
        }
      }

      savePlaybackPrefs({
        volume,
        muted,
        shuffle: stateRef.current.shuffle,
        repeat: stateRef.current.repeat,
        lastTrackId: id,
      }).catch(() => {});

      completedBreakIdsRef.current.clear();
      introDoneForPlayRef.current = false;
      setActiveMidBreak(null);
      setCurrentTime(0);

      mvSyncedForTrackRef.current = id;
      const chosenMv = await syncTrackMvsForTrack(id);
      const shouldStartIntro = Boolean(
        mvPrefsRef.current.mvBackgroundEnabled &&
          !mvPrefsRef.current.mvSkipIntro &&
          chosenMv?.timeline.introEnabled &&
          (chosenMv.timeline.introEndSec || 0) > 0.5
      );

      if (shouldStartIntro) {
        // Enter intro phase BEFORE async audio blob read so mvTargetTime stays locked at 0
        // and never briefly maps to introEndSec (the post-intro music start frame).
        audioEngine.resumeContext().catch(() => {});
        audioEngine.pause();
        audioEngine.setTheaterMixGains(0, 1, 0.005);
        allowIntroTailCrossfadeRef.current = true;
        mvPhaseRef.current = 'intro';
        mvPhaseTimeRef.current = 0;
        setMvPhase('intro');
        setMvPhaseTime(0);

        if (loadedTrackIdRef.current !== id || !audioEngine.element.src) {
          await loadBlobIntoEngine(target, false, { suppressAutoplay: true });
        } else {
          audioEngine.seek(0);
          setCurrentTime(0);
        }
        audioEngine.primeForDelayedPlayback().catch(() => {});
        mvPhaseRef.current = 'intro';
        mvPhaseTimeRef.current = 0;
        setMvPhase('intro');
        setMvPhaseTime(0);
        setIsPlaying(true);
        return;
      }

      allowIntroTailCrossfadeRef.current = false;
      normalEnteredAtPerfRef.current = performance.now();
      audioEngine.setTheaterMixGains(1, 0, 0.008);
      mvPhaseRef.current = 'normal';
      setMvPhase('normal');
      mvPhaseTimeRef.current = 0;
      setMvPhaseTime(0);

      if (loadedTrackIdRef.current === id && audioEngine.element.src) {
        audioEngine.seek(0);
        setCurrentTime(0);
        try {
          await audioEngine.play();
          setIsPlaying(true);
        } catch (err) {
          console.warn('Track playback failed:', err);
          setIsPlaying(false);
        }
      } else {
        await loadBlobIntoEngine(target, true);
      }
    },
    [loadBlobIntoEngine, muted, syncShufflePlayedState, syncTrackMvsForTrack, volume]
  );

  const playNext = useCallback(
    async (manual = true) => {
      const { queueIds: q, tracks: all, currentTrackId: curId, shuffle: shuf, repeat: rep } =
        stateRef.current;
      const list = q.length > 0 ? q : all.map((t) => t.id);
      if (list.length === 0) return;

      if (!manual && rep === 'one' && curId) {
        await playTrackById(curId, undefined, { fromShuffleCycle: true });
        return;
      }

      const curIdx = curId ? list.indexOf(curId) : -1;
      let nextIdx = 0;

      if (shuf && list.length > 1) {
        // Ensure the currently playing track is marked as played in this cycle
        if (curId && list.includes(curId)) {
          shufflePlayedIdsRef.current.add(curId);
        }

        // Remove stale IDs no longer present in the active queue
        const listSet = new Set(list);
        for (const pid of Array.from(shufflePlayedIdsRef.current)) {
          if (!listSet.has(pid)) {
            shufflePlayedIdsRef.current.delete(pid);
          }
        }

        let remaining = list.filter(
          (id) => !shufflePlayedIdsRef.current.has(id)
        );

        if (remaining.length === 0) {
          // Every song in the current queue has been randomly played once
          if (!manual && rep === 'off') {
            shufflePlayedIdsRef.current.clear();
            syncShufflePlayedState();
            audioEngine.pause();
            audioEngine.seek(0);
            setMvPhase('normal');
            setActiveMidBreak(null);
            setIsPlaying(false);
            showToast('本队列全部歌曲已随机播放完毕');
            return;
          }

          // Reset for a brand new shuffle round across the full queue
          // Avoid immediate back-to-back repeat of the last song when starting round N+1
          shufflePlayedIdsRef.current.clear();
          remaining = list.filter((id) => id !== curId);
          if (remaining.length === 0) remaining = list;
          showToast('本队列全部歌曲已随机完成，已开启新一轮全队列随机');
        }

        const pick = remaining[Math.floor(Math.random() * remaining.length)];
        shufflePlayedIdsRef.current.add(pick);
        if (
          shuffleHistoryRef.current[shuffleHistoryRef.current.length - 1] !==
          pick
        ) {
          shuffleHistoryRef.current = [...shuffleHistoryRef.current, pick].slice(
            -200
          );
        }
        syncShufflePlayedState();
        await playTrackById(pick, undefined, { fromShuffleCycle: true });
        return;
      } else {
        nextIdx = curIdx + 1;
        if (nextIdx >= list.length) {
          if (!manual && rep === 'off') {
            audioEngine.pause();
            audioEngine.seek(0);
            setMvPhase('normal');
            setActiveMidBreak(null);
            setIsPlaying(false);
            return;
          }
          nextIdx = 0;
        }
      }

      await playTrackById(list[nextIdx]);
    },
    [playTrackById, showToast, syncShufflePlayedState]
  );

  const playPrev = useCallback(async () => {
    if (mvPhaseRef.current === 'normal' && audioEngine.element.currentTime > 3) {
      completedBreakIdsRef.current.clear();
      setActiveMidBreak(null);
      audioEngine.seek(0);
      setCurrentTime(0);
      return;
    }
    if (mvPhaseRef.current === 'mid-break' || mvPhaseRef.current === 'outro') {
      if (stateRef.current.currentTrackId) {
        await playTrackById(stateRef.current.currentTrackId, undefined, {
          fromShuffleCycle: true,
        });
        return;
      }
    }
    const { queueIds: q, tracks: all, currentTrackId: curId, shuffle: shuf } =
      stateRef.current;
    const list = q.length > 0 ? q : all.map((t) => t.id);
    if (list.length === 0) return;

    if (shuf && shuffleHistoryRef.current.length > 1) {
      const listSet = new Set(list);
      const nextHist = [...shuffleHistoryRef.current];
      // Pop current track from history top
      if (nextHist[nextHist.length - 1] === curId) {
        nextHist.pop();
      }
      while (nextHist.length > 0) {
        const candidate = nextHist[nextHist.length - 1];
        if (candidate && candidate !== curId && listSet.has(candidate)) {
          shuffleHistoryRef.current = nextHist;
          persistShuffleState(shufflePlayedIdsRef.current, nextHist);
          await playTrackById(candidate, undefined, { fromShuffleCycle: true });
          return;
        }
        nextHist.pop();
      }
      shuffleHistoryRef.current = nextHist;
      persistShuffleState(shufflePlayedIdsRef.current, nextHist);
    }

    const curIdx = curId ? list.indexOf(curId) : 0;
    const prevIdx = (curIdx - 1 + list.length) % list.length;
    await playTrackById(list[prevIdx]);
  }, [playTrackById, persistShuffleState]);

  const togglePlayPause = useCallback(async () => {
    pendingAutoplayUnlockRef.current = false;

    const el = audioEngine.element;
    if (!currentTrack && tracks.length > 0) {
      audioEngine.unlockInUserGesture();
      await playTrackById(tracks[0].id, tracks.map((t) => t.id));
      return;
    }
    if (!currentTrack) {
      showToast('请先在「我的音乐」中导入本地歌曲');
      return;
    }

    // During intro / mid-break / outro, transport toggles MV theater clock cleanly
    if (mvPhaseRef.current !== 'normal') {
      const nextPlaying = !isPlayingRef.current;
      if (nextPlaying) {
        audioEngine.resumeContext().catch(() => {});
        if (!el.src) {
          audioEngine.unlockInUserGesture();
        }
      }
      setIsPlaying(nextPlaying);
      return;
    }

    const wantsPlay = !isPlayingRef.current;

    // Starting fresh at 0:00 when intro is enabled & not yet completed
    if (
      wantsPlay &&
      (el.currentTime || 0) < 0.25 &&
      !introDoneForPlayRef.current &&
      mvPrefsRef.current.mvBackgroundEnabled &&
      !mvPrefsRef.current.mvSkipIntro &&
      activeMvRef.current?.timeline.introEnabled &&
      (activeMvRef.current.timeline.introEndSec || 0) > 0.5
    ) {
      audioEngine.resumeContext().catch(() => {});
      audioEngine.setTheaterMixGains(0, 1, 0.005);
      allowIntroTailCrossfadeRef.current = true;
      mvPhaseRef.current = 'intro';
      mvPhaseTimeRef.current = 0;
      setMvPhase('intro');
      setMvPhaseTime(0);
      if (loadedTrackIdRef.current !== currentTrack.id || !el.src) {
        audioEngine.unlockInUserGesture();
        await loadBlobIntoEngine(currentTrack, false, { suppressAutoplay: true });
      }
      audioEngine.primeForDelayedPlayback().catch(() => {});
      mvPhaseRef.current = 'intro';
      mvPhaseTimeRef.current = 0;
      setMvPhase('intro');
      setMvPhaseTime(0);
      setIsPlaying(true);
      return;
    }

    if (wantsPlay) {
      normalEnteredAtPerfRef.current = performance.now();
      audioEngine.resumeContext().catch(() => {});
      if (loadedTrackIdRef.current !== currentTrack.id || !el.src) {
        audioEngine.unlockInUserGesture();
        await loadBlobIntoEngine(currentTrack, true);
      } else {
        try {
          setIsPlaying(true);
          await audioEngine.play();
        } catch (err) {
          console.warn('Playback toggle failed:', err);
          setIsPlaying(false);
        }
      }
    } else {
      audioEngine.pause();
      setIsPlaying(false);
    }
  }, [currentTrack, tracks, playTrackById, loadBlobIntoEngine, showToast]);

  // Initial hydrate from IndexedDB
  useEffect(() => {
    let cancelled = false;
    async function init() {
      const [
        loadedAudio,
        loadedLab,
        loadedPers,
        loadedPrefs,
        loadedPresets,
        loadedPresetId,
      ] = await Promise.all([
        loadAudioSettings(),
        loadMusicLabSettings(),
        loadPersonalization(),
        loadPlaybackPrefs(),
        loadSavedAudioPresets(),
        loadActiveAudioPresetId(),
      ]);
      if (cancelled) return;

      audioSettingsRef.current = loadedAudio;
      setAudioSettings(loadedAudio);
      audioEngine.applySettings(loadedAudio);
      setMusicLabSettings(loadedLab);
      audioEngine.applyMusicLabSettings(loadedLab);
      setSavedAudioPresets(loadedPresets);
      setActiveAudioPresetId(
        loadedPresetId && loadedPresets.some((p) => p.id === loadedPresetId)
          ? loadedPresetId
          : null
      );
      const localSkipPrefs = readPersistedMvSkipPrefs();
      const mergedPers: PersonalizationSettings = {
        ...loadedPers,
        ...localSkipPrefs,
      };
      setPersonalization(mergedPers);
      // Ensure IndexedDB stays aligned with any localStorage-saved skip choice
      if (
        (localSkipPrefs.mvSkipIntro !== undefined && localSkipPrefs.mvSkipIntro !== loadedPers.mvSkipIntro) ||
        (localSkipPrefs.mvSkipMidBreak !== undefined && localSkipPrefs.mvSkipMidBreak !== loadedPers.mvSkipMidBreak) ||
        (localSkipPrefs.mvSkipOutro !== undefined && localSkipPrefs.mvSkipOutro !== loadedPers.mvSkipOutro)
      ) {
        savePersonalization(mergedPers).catch(() => {});
      }
      setVolumeState(loadedPrefs.volume);
      setMuted(loadedPrefs.muted);
      setShuffle(loadedPrefs.shuffle);
      setRepeat(loadedPrefs.repeat);
      audioEngine.setVolume(loadedPrefs.volume, loadedPrefs.muted);

      let existingTracks = await getAllTracks();
      const seeded = await hasInitializedDemo();

      if (existingTracks.length === 0 && !seeded) {
        try {
          const demos = await generateDemoTracks();
          for (const d of demos) {
            await saveTrackWithBlob(d.track, d.blob);
          }
          await markDemoInitialized();
          existingTracks = await getAllTracks();
        } catch (err) {
          console.warn('Demo seed skipped:', err);
        }
      }

      if (cancelled) return;
      const [
        existingPlaylists,
        existingStemMetas,
        existingStemVersions,
        existingMvMetas,
        existingPendingMvs,
      ] = await Promise.all([
        getAllPlaylists(),
        getAllStemMetas(),
        getAllStemVersionMetas(),
        getAllMvMetas(),
        loadPendingMvTimelines(),
      ]);
      if (cancelled) return;

      const metaMap: Record<string, TrackStemsMeta> = {};
      for (const m of existingStemMetas) {
        metaMap[m.trackId] = m;
      }
      const versionMap: Record<string, TrackStemsMeta[]> = {};
      for (const vm of existingStemVersions) {
        if (!versionMap[vm.trackId]) versionMap[vm.trackId] = [];
        versionMap[vm.trackId].push(vm);
      }

      const mvCountMap: Record<string, number> = {};
      for (const mv of existingMvMetas) {
        mvCountMap[mv.trackId] = (mvCountMap[mv.trackId] || 0) + 1;
      }

      setTracks(existingTracks);
      setPlaylists(existingPlaylists);
      stemMetasRef.current = metaMap;
      setStemMetas(metaMap);
      setStemVersionMetas(versionMap);
      setAllMvCountByTrack(mvCountMap);
      setPendingMvTimelines(existingPendingMvs);
      setQueueIds(existingTracks.map((t) => t.id));

      const preferred =
        existingTracks.find((t) => t.id === loadedPrefs.lastTrackId) ||
        existingTracks[0];

      if (preferred) {
        if (loadedPrefs.shuffle) {
          const validIds = new Set(existingTracks.map((t) => t.id));
          const persisted = loadPersistedShuffleState();
          const restoredPlayed = new Set(
            persisted.playedIds.filter((id) => validIds.has(id))
          );
          const restoredHistory = persisted.historyIds.filter((id) =>
            validIds.has(id)
          );
          restoredPlayed.add(preferred.id);
          if (restoredHistory[restoredHistory.length - 1] !== preferred.id) {
            restoredHistory.push(preferred.id);
          }
          shufflePlayedIdsRef.current = restoredPlayed;
          shuffleHistoryRef.current = restoredHistory.slice(-300);
          const arr = Array.from(restoredPlayed);
          setShufflePlayedIds(arr);
          persistShuffleState(arr, shuffleHistoryRef.current);
          if (restoredPlayed.size > 1 && existingTracks.length > 1) {
            showToast(
              `已恢复随机播放进度（已听 ${restoredPlayed.size}/${existingTracks.length} 首）`
            );
          }
        }
        await loadBlobIntoEngine(preferred, false);
      }
    }
    init();
    return () => {
      cancelled = true;
    };
  }, [loadBlobIntoEngine, loadPersistedShuffleState, persistShuffleState, showToast]);

  // Bind HTMLAudioElement listeners (respecting MV theater phase)
  useEffect(() => {
    const el = audioEngine.element;

    const onPlay = () => {
      if (audioEngine.isPriming) return;
      setIsPlaying(true);
    };
    const onPause = () => {
      if (audioEngine.isPriming) return;
      if (mvPhaseRef.current === 'normal') {
        setIsPlaying(false);
      }
    };
    const onTimeUpdate = () => {
      if (audioEngine.isPriming) return;
      audioEngine.syncStemsIfNeeded();
      const nextT = el.currentTime || 0;
      setCurrentTime((prev) => (Math.abs(nextT - prev) >= 0.04 ? nextT : prev));
    };
    const onLoadedMeta = () => {
      if (Number.isFinite(el.duration) && el.duration > 0) {
        setDuration(el.duration);
      }
    };
    const onEnded = () => {
      const mv = activeMvRef.current;
      if (
        mvPrefsRef.current.mvBackgroundEnabled &&
        !mvPrefsRef.current.mvSkipOutro &&
        mv &&
        mv.timeline.outroEnabled
      ) {
        const audioDur =
          Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 0;
        const curMv = computeSyncedMvTime(
          audioDur,
          mv.timeline,
          completedBreakIdsRef.current,
          Boolean(mvPrefsRef.current.mvSkipMidBreak)
        );
        const outroEnd = mv.timeline.outroEndSec || mv.durationSec || 0;
        if (outroEnd > curMv + 0.5) {
          outroStartMvSecRef.current = curMv;
          mvPhaseTimeRef.current = curMv;
          setMvPhase('outro');
          setMvPhaseTime(curMv);
          setIsPlaying(true);
          return;
        }
      }
      playNext(false);
    };
    const onError = () => {
      if (mvPhaseRef.current === 'normal') {
        setIsPlaying(false);
        showToast('当前音频解码失败，可能不受此浏览器支持');
      }
    };

    el.addEventListener('play', onPlay);
    el.addEventListener('pause', onPause);
    el.addEventListener('timeupdate', onTimeUpdate);
    el.addEventListener('loadedmetadata', onLoadedMeta);
    el.addEventListener('ended', onEnded);
    el.addEventListener('error', onError);

    return () => {
      el.removeEventListener('play', onPlay);
      el.removeEventListener('pause', onPause);
      el.removeEventListener('timeupdate', onTimeUpdate);
      el.removeEventListener('loadedmetadata', onLoadedMeta);
      el.removeEventListener('ended', onEnded);
      el.removeEventListener('error', onError);
    };
  }, [playNext, showToast]);

  // Media Session API for Android Chrome hardware/lockscreen controls
  useEffect(() => {
    if (!('mediaSession' in navigator) || !currentTrack) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: currentTrack.title,
      artist: currentTrack.artist,
      album: currentTrack.album,
      artwork: currentTrack.coverDataUrl
        ? [{ src: currentTrack.coverDataUrl, sizes: '512x512', type: 'image/jpeg' }]
        : [],
    });
    navigator.mediaSession.setActionHandler('play', () => togglePlayPause());
    navigator.mediaSession.setActionHandler('pause', () => togglePlayPause());
    navigator.mediaSession.setActionHandler('previoustrack', () => playPrev());
    navigator.mediaSession.setActionHandler('nexttrack', () => playNext(true));
  }, [currentTrack, togglePlayPause, playPrev, playNext]);

  // Helper to hand off audio seamlessly from MV Intro / Mid-Break back to song track
  const resumeSongAudioAfterTheaterPhase = useCallback(
    async (resumeSec: number) => {
      if (theaterTransitionInFlightRef.current) return;
      theaterTransitionInFlightRef.current = true;
      normalEnteredAtPerfRef.current = performance.now();

      try {
        const curTrack =
          stateRef.current.tracks.find((t) => t.id === stateRef.current.currentTrackId) ||
          null;
        if (!curTrack) return;

        if (loadedTrackIdRef.current !== curTrack.id || !audioEngine.element.src) {
          await loadBlobIntoEngine(curTrack, false, { suppressAutoplay: true });
        }

        if (mvPhaseRef.current !== 'normal' || !isPlayingRef.current) {
          return;
        }

        const currentElTime = audioEngine.element.currentTime || 0;
        if (Math.abs(currentElTime - resumeSec) > 0.12) {
          audioEngine.seek(resumeSec);
        }
        setCurrentTime(resumeSec);
        await audioEngine.play();

        // Double-check element actually entered playing state
        if (audioEngine.element.paused && mvPhaseRef.current === 'normal' && isPlayingRef.current) {
          await new Promise<void>((r) => window.setTimeout(r, 40));
          if (audioEngine.element.paused && mvPhaseRef.current === 'normal' && isPlayingRef.current) {
            await audioEngine.play();
          }
        }
        pendingAutoplayUnlockRef.current = false;
      } catch (err) {
        console.warn('Transition from MV theater to song audio failed:', err);
        if (mvPhaseRef.current === 'normal') {
          pendingAutoplayUnlockRef.current = true;
          setIsPlaying(false);
          showToast('前瞻已结束，轻触屏幕任意位置即可恢复播放歌曲');
        }
      } finally {
        theaterTransitionInFlightRef.current = false;
      }
    },
    [loadBlobIntoEngine, showToast]
  );

  // One-tap recovery if mobile browser blocked delayed transition audio
  useEffect(() => {
    const onRecoverGesture = () => {
      if (!pendingAutoplayUnlockRef.current) return;
      pendingAutoplayUnlockRef.current = false;
      audioEngine.unlockInUserGesture();
      if (mvPhaseRef.current === 'normal' && audioEngine.element.paused) {
        normalEnteredAtPerfRef.current = performance.now();
        audioEngine
          .play()
          .then(() => {
            setIsPlaying(true);
          })
          .catch(() => {});
      }
    };
    window.addEventListener('pointerdown', onRecoverGesture, { passive: true });
    window.addEventListener('keydown', onRecoverGesture, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', onRecoverGesture);
      window.removeEventListener('keydown', onRecoverGesture);
    };
  }, []);

  // MV Theater Timeline Clock & Mid-Break Trigger Loop (RAF + Background Tab Interval Fallback)
  useEffect(() => {
    if (!isPlaying) return;
    let rafId = 0;
    let bgTimerId = 0;
    let lastStamp = performance.now();
    let lastUiSync = 0;
    let lastCrossfadeUiSync = 0;

    const stepClock = (now: number) => {
      if (!isPlayingRef.current) return;
      const maxDt = document.hidden ? 2.5 : 0.25;
      const dt = Math.min(maxDt, Math.max(0, (now - lastStamp) / 1000));
      if (dt < 0.002) return;
      lastStamp = now;

      const phase = mvPhaseRef.current;
      const mv = activeMvRef.current;
      let phaseTransitioned = false;

      if (phase === 'intro' && mv) {
        const videoEl = getCachedMvVideoEl(mv.id);
        const rawVideoT =
          videoEl &&
          !videoEl.paused &&
          !videoEl.seeking &&
          videoEl.readyState >= 2 &&
          Number.isFinite(videoEl.currentTime)
            ? videoEl.currentTime
            : NaN;
        const fallbackMvT = mvPhaseTimeRef.current + dt;
        const nextMvT =
          Number.isFinite(rawVideoT) && Math.abs(rawVideoT - mvPhaseTimeRef.current) < 1.5
            ? rawVideoT
            : fallbackMvT;
        mvPhaseTimeRef.current = nextMvT;
        const endSec = mv.timeline.introEndSec || 0;

        if (nextMvT >= endSec - 0.04) {
          introDoneForPlayRef.current = true;
          allowIntroTailCrossfadeRef.current = true;
          mvPhaseRef.current = 'normal';
          normalEnteredAtPerfRef.current = now;
          setMvPhase('normal');
          setMvPhaseTime(endSec);
          void resumeSongAudioAfterTheaterPhase(0);
          phaseTransitioned = true;
        } else if (now - lastUiSync >= 120) {
          lastUiSync = now;
          setMvPhaseTime(nextMvT);
        }
      } else if (phase === 'mid-break' && mv && activeMidBreakRef.current) {
        const brk = activeMidBreakRef.current;
        const videoEl = getCachedMvVideoEl(mv.id);
        const rawVideoT =
          videoEl &&
          !videoEl.paused &&
          videoEl.readyState >= 2 &&
          Number.isFinite(videoEl.currentTime)
            ? videoEl.currentTime
            : NaN;
        const fallbackMvT = mvPhaseTimeRef.current + dt;
        const nextMvT =
          Number.isFinite(rawVideoT) &&
          rawVideoT >= brk.mvStartSec - 0.4 &&
          rawVideoT <= brk.mvEndSec + 0.5
            ? rawVideoT
            : fallbackMvT;
        mvPhaseTimeRef.current = nextMvT;
        if (nextMvT >= brk.mvEndSec - 0.02) {
          completedBreakIdsRef.current.add(brk.id);
          mvPhaseRef.current = 'normal';
          activeMidBreakRef.current = null;
          normalEnteredAtPerfRef.current = now;
          setMvPhase('normal');
          setActiveMidBreak(null);
          setMvPhaseTime(brk.mvEndSec);
          void resumeSongAudioAfterTheaterPhase(brk.audioTriggerSec + 0.01);
          phaseTransitioned = true;
        } else if (now - lastUiSync >= 120) {
          lastUiSync = now;
          setMvPhaseTime(nextMvT);
        }
      } else if (phase === 'outro' && mv) {
        const videoEl = getCachedMvVideoEl(mv.id);
        const rawVideoT =
          videoEl &&
          !videoEl.paused &&
          videoEl.readyState >= 2 &&
          Number.isFinite(videoEl.currentTime)
            ? videoEl.currentTime
            : NaN;
        const fallbackMvT = mvPhaseTimeRef.current + dt;
        const nextMvT =
          Number.isFinite(rawVideoT) && Math.abs(rawVideoT - mvPhaseTimeRef.current) < 1.5
            ? rawVideoT
            : fallbackMvT;
        mvPhaseTimeRef.current = nextMvT;
        const endSec = mv.timeline.outroEndSec || mv.durationSec || 0;
        if (endSec > 0 && nextMvT >= endSec) {
          mvPhaseRef.current = 'normal';
          setMvPhase('normal');
          playNext(false);
          return;
        }
        if (now - lastUiSync >= 120) {
          lastUiSync = now;
          setMvPhaseTime(nextMvT);
        }
      } else if (phase === 'normal') {
        // Watchdog: if in normal phase & isPlaying yet audioEl failed/stalled paused, retry once smoothly
        if (
          audioEngine.element.paused &&
          !audioEngine.isPriming &&
          !audioEngine.element.ended &&
          !theaterTransitionInFlightRef.current &&
          now - normalEnteredAtPerfRef.current > 800 &&
          now - lastWatchdogPlayAtRef.current > 1500
        ) {
          lastWatchdogPlayAtRef.current = now;
          void resumeSongAudioAfterTheaterPhase(audioEngine.element.currentTime || 0);
        }

        if (mv && mvPrefsRef.current.mvBackgroundEnabled) {
          const audioT = audioEngine.element.currentTime || 0;
          if (mvPrefsRef.current.mvSkipMidBreak) {
            const sortedBreaks = getCachedSortedMidBreaks(mv);
            let skippedAny = false;
            let jumpEndMvSec = -1;
            for (const brk of sortedBreaks) {
              if (!completedBreakIdsRef.current.has(brk.id) && audioT >= brk.audioTriggerSec - 0.04) {
                completedBreakIdsRef.current.add(brk.id);
                skippedAny = true;
                jumpEndMvSec = Math.max(jumpEndMvSec, brk.mvEndSec);
              }
            }
            if (skippedAny) {
              const alignedMvT = computeSyncedMvTime(
                audioT,
                mv.timeline,
                completedBreakIdsRef.current,
                true
              );
              const directMvTarget = Math.max(jumpEndMvSec, alignedMvT);
              const videoEl = getCachedMvVideoEl(mv.id);
              dispatchMvPreJump(videoEl, 'skip-mid');
              if (videoEl && Number.isFinite(directMvTarget)) {
                const maxDur =
                  Number.isFinite(videoEl.duration) && videoEl.duration > 0.5
                    ? Math.max(0, videoEl.duration - 0.12)
                    : directMvTarget;
                try {
                  videoEl.currentTime = Math.min(directMvTarget, maxDur);
                } catch {
                  // ignore if metadata not ready
                }
              }
              mvPhaseTimeRef.current = directMvTarget;
              audioEngine.setTheaterMixGains(1, 0, 0.015);
              setCurrentTime(audioT);
              triggerMvTransition('skip-mid');
              phaseTransitioned = true;
            }
          } else {
            const brk = findTriggeredMidBreak(
              audioT,
              mv.timeline,
              completedBreakIdsRef.current
            );
            if (brk) {
              audioEngine.setTheaterMixGains(0, 1, 0.012);
              audioEngine.pause();
              if (Math.abs((audioEngine.element.currentTime || 0) - brk.audioTriggerSec) > 0.12) {
                audioEngine.seek(brk.audioTriggerSec);
              }
              const videoEl = getCachedMvVideoEl(mv.id);
              const actualVideoT =
                videoEl && Number.isFinite(videoEl.currentTime) ? videoEl.currentTime : NaN;
              const entryMvT =
                Number.isFinite(actualVideoT) &&
                Math.abs(actualVideoT - brk.mvStartSec) < 0.35
                  ? actualVideoT
                  : brk.mvStartSec;
              setCurrentTime(brk.audioTriggerSec);
              mvPhaseRef.current = 'mid-break';
              activeMidBreakRef.current = brk;
              mvPhaseTimeRef.current = entryMvT;
              setMvPhase('mid-break');
              setActiveMidBreak(brk);
              setMvPhaseTime(entryMvT);
              setIsPlaying(true);
              phaseTransitioned = true;
            }
          }
        }
      }

      // Apply smooth equal-power crossfade gains directly on AudioEngine GainNodes
      if (mv && mvPrefsRef.current.mvBackgroundEnabled) {
        const elDur =
          Number.isFinite(audioEngine.element.duration) && audioEngine.element.duration > 0
            ? audioEngine.element.duration
            : 0;
        const liveAudioT = audioEngine.element.currentTime || 0;
        const normalElapsedSec = Math.max(0, (now - normalEnteredAtPerfRef.current) / 1000);
        // Prevent songMixGain=0 deadlock during initial startup decode frames at audioTime=0
        const effectiveAudioTForMix =
          mvPhaseRef.current === 'normal' &&
          allowIntroTailCrossfadeRef.current &&
          !audioEngine.element.paused &&
          liveAudioT < 0.6
            ? Math.max(liveAudioT, normalElapsedSec)
            : liveAudioT;

        const vis = computeTheaterVisualState({
          phase: mvPhaseRef.current,
          mvPhaseTime: mvPhaseTimeRef.current,
          timeline: getEffectiveMvTimeline(mv.timeline, mvPrefsRef.current),
          activeMidBreak: activeMidBreakRef.current,
          audioTime: effectiveAudioTForMix,
          audioDuration: elDur,
          mvDurationSec: mv.durationSec,
          completedBreakIds: completedBreakIdsRef.current,
          outroStartMvSec: outroStartMvSecRef.current,
          allowIntroTailCrossfade: allowIntroTailCrossfadeRef.current,
          skipAllMidBreaks: Boolean(mvPrefsRef.current.mvSkipMidBreak),
          skipOutro: Boolean(mvPrefsRef.current.mvSkipOutro),
        });
        audioEngine.setTheaterMixGains(vis.songAudioGain, vis.mvAudioGain, 0.015);

        // During crossfade overlaps in normal phase, throttle React currentTime updates (~8fps)
        // to avoid re-render storms while Web Audio GainNodes ramp smoothly at audio rate
        const inCrossfade =
          mvPhaseRef.current === 'normal' &&
          vis.mvAudioGain > 0.002 &&
          vis.songAudioGain < 0.998;
        if (inCrossfade && now - lastCrossfadeUiSync >= 120) {
          lastCrossfadeUiSync = now;
          setCurrentTime(liveAudioT);
        }
        if (phaseTransitioned || (inCrossfade && now - lastLiveSnapAtRef.current >= 120)) {
          lastLiveSnapAtRef.current = now;
          publishMvSyncSnapshotRef.current?.();
        }
      } else {
        audioEngine.setTheaterMixGains(1, 0, 0.018);
      }
    };

    const tick = (now: number) => {
      stepClock(now);
      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    // Keep intro/mid-break/outro transitions firing on time even if main tab is backgrounded (e.g. standalone MV window)
    bgTimerId = window.setInterval(() => {
      const now = performance.now();
      if (now - lastStamp >= 140) {
        stepClock(now);
      }
    }, 180);

    return () => {
      cancelAnimationFrame(rafId);
      window.clearInterval(bgTimerId);
    };
  }, [
    isPlaying,
    playNext,
    resumeSongAudioAfterTheaterPhase,
    getCachedMvVideoEl,
    getCachedSortedMidBreaks,
    triggerMvTransition,
  ]);

  const seekTo = useCallback(
    (timeSec: number) => {
      audioEngine.resumeContext().catch(() => {});
      const mv = activeMvRef.current;
      const prevT = audioEngine.element.currentTime || 0;
      if (mvPhaseRef.current === 'normal' && Math.abs(timeSec - prevT) < 0.08) {
        return;
      }
      const jumpCls = triggerSeekJump(prevT, timeSec);
      allowIntroTailCrossfadeRef.current = false;
      normalEnteredAtPerfRef.current = performance.now();
      if (mvPhaseRef.current !== 'normal') {
        mvPhaseRef.current = 'normal';
        setMvPhase('normal');
        setActiveMidBreak(null);
      }
      if (mv) {
        completedBreakIdsRef.current = getCompletedBreakIdsForAudioSeek(
          timeSec,
          mv.timeline
        );
        introDoneForPlayRef.current = true;
        if (jumpCls.isSignificantJump && mvPrefsRef.current.mvBackgroundEnabled) {
          dispatchMvPreJump(getCachedMvVideoEl(mv.id), 'seek');
          triggerMvTransition('seek');
        }
      }
      audioEngine.seek(timeSec);
      setCurrentTime(timeSec);
      audioEngine.setTheaterMixGains(1, 0, 0.04);
    },
    [dispatchMvPreJump, getCachedMvVideoEl, triggerMvTransition, triggerSeekJump]
  );

  const seekMvTimeline = useCallback(
    (mvTimeSec: number) => {
      audioEngine.resumeContext().catch(() => {});
      const mv = activeMvRef.current;
      const prevMvT = mvPhaseTimeRef.current || 0;
      const prevAudioT = audioEngine.element.currentTime || 0;
      const targetMvT = Math.max(0, Number.isFinite(mvTimeSec) ? mvTimeSec : 0);
      if (!mv) {
        triggerSeekJump(prevAudioT, targetMvT);
        audioEngine.seek(targetMvT);
        setCurrentTime(targetMvT);
        return;
      }
      if (mvPrefsRef.current.mvBackgroundEnabled && Math.abs(targetMvT - prevMvT) >= 4) {
        dispatchMvPreJump(getCachedMvVideoEl(mv.id), 'seek');
        triggerMvTransition('seek');
      }

    const tl = mv.timeline;
    const audioDur =
      Number.isFinite(audioEngine.element.duration) && audioEngine.element.duration > 0
        ? audioEngine.element.duration
        : stateRef.current.tracks.find((t) => t.id === stateRef.current.currentTrackId)
            ?.duration || 0;

    // 1. Inside Intro range
    if (tl.introEnabled && (tl.introEndSec || 0) > 0.5 && targetMvT < tl.introEndSec) {
      audioEngine.pause();
      audioEngine.seek(0);
      setCurrentTime(0);
      completedBreakIdsRef.current.clear();
      introDoneForPlayRef.current = false;
      mvPhaseRef.current = 'intro';
      activeMidBreakRef.current = null;
      mvPhaseTimeRef.current = targetMvT;
      setMvPhase('intro');
      setActiveMidBreak(null);
      setMvPhaseTime(targetMvT);
      return;
    }

    // 2. Inside a Mid-Break range
    const sortedBreaks = [...(tl.midBreaks || [])]
      .filter((b) => b.mvEndSec > b.mvStartSec + 0.3)
      .sort((a, b) => a.audioTriggerSec - b.audioTriggerSec);

    for (const brk of sortedBreaks) {
      if (targetMvT >= brk.mvStartSec && targetMvT < brk.mvEndSec) {
        const passed = new Set<string>();
        for (const prev of sortedBreaks) {
          if (prev.id === brk.id) break;
          passed.add(prev.id);
        }
        completedBreakIdsRef.current = passed;
        introDoneForPlayRef.current = true;
        audioEngine.pause();
        audioEngine.seek(brk.audioTriggerSec);
        setCurrentTime(brk.audioTriggerSec);
        mvPhaseRef.current = 'mid-break';
        activeMidBreakRef.current = brk;
        mvPhaseTimeRef.current = targetMvT;
        setMvPhase('mid-break');
        setActiveMidBreak(brk);
        setMvPhaseTime(targetMvT);
        return;
      }
    }

    // 3. Check Outro range (past end of song audio)
    const introOffset = tl.introEnabled && (tl.introEndSec || 0) > 0.3 ? tl.introEndSec : 0;
    const allBreakDur = sortedBreaks.reduce(
      (sum, b) => sum + (b.mvEndSec - b.mvStartSec),
      0
    );
    const songEndMvTime = introOffset + audioDur + allBreakDur;

    if (tl.outroEnabled && audioDur > 0 && targetMvT >= songEndMvTime) {
      audioEngine.pause();
      completedBreakIdsRef.current = new Set(sortedBreaks.map((b) => b.id));
      introDoneForPlayRef.current = true;
      mvPhaseRef.current = 'outro';
      activeMidBreakRef.current = null;
      mvPhaseTimeRef.current = targetMvT;
      setMvPhase('outro');
      setActiveMidBreak(null);
      setMvPhaseTime(targetMvT);
      return;
    }

    // 4. Normal aligned song segment
    let passedBreakOffset = 0;
    const completedSet = new Set<string>();
    for (const brk of sortedBreaks) {
      if (targetMvT >= brk.mvEndSec) {
        completedSet.add(brk.id);
        passedBreakOffset += brk.mvEndSec - brk.mvStartSec;
      }
    }
    const rawAudioT = targetMvT - introOffset - passedBreakOffset;
    const clampedAudioT = Math.max(
      0,
      audioDur > 0 ? Math.min(audioDur, rawAudioT) : rawAudioT
    );

    completedBreakIdsRef.current = completedSet;
    introDoneForPlayRef.current = true;
    allowIntroTailCrossfadeRef.current = false;
    mvPhaseRef.current = 'normal';
    activeMidBreakRef.current = null;
    normalEnteredAtPerfRef.current = performance.now();
    mvPhaseTimeRef.current = targetMvT;
    setMvPhase('normal');
    setActiveMidBreak(null);
    setMvPhaseTime(targetMvT);
    triggerSeekJump(prevAudioT, clampedAudioT);
    audioEngine.seek(clampedAudioT);
    setCurrentTime(clampedAudioT);
    audioEngine.setTheaterMixGains(1, 0, 0.04);
    if (isPlayingRef.current && audioEngine.element.paused) {
      void resumeSongAudioAfterTheaterPhase(clampedAudioT);
    }
  }, [dispatchMvPreJump, getCachedMvVideoEl, resumeSongAudioAfterTheaterPhase, triggerMvTransition, triggerSeekJump]);

  const setVolume = useCallback(
    (vol: number) => {
      const clamped = Math.max(0, Math.min(1, vol));
      setVolumeState(clamped);
      const nextMuted = clamped === 0;
      setMuted(nextMuted);
      audioEngine.setVolume(clamped, nextMuted);
      savePlaybackPrefs({
        volume: clamped,
        muted: nextMuted,
        shuffle,
        repeat,
        lastTrackId: currentTrackId || undefined,
      }).catch(() => {});
    },
    [shuffle, repeat, currentTrackId]
  );

  const toggleMute = useCallback(() => {
    const next = !muted;
    setMuted(next);
    audioEngine.setVolume(volume, next);
  }, [muted, volume]);

  const toggleShuffle = useCallback(() => {
    setShuffle((prev) => {
      const next = !prev;
      if (next) {
        shufflePlayedIdsRef.current = new Set(
          currentTrackId ? [currentTrackId] : []
        );
        shuffleHistoryRef.current = currentTrackId ? [currentTrackId] : [];
        syncShufflePlayedState();
        showToast('已开启不重复随机：本队列全部歌曲听完前不会重复');
      } else {
        shufflePlayedIdsRef.current.clear();
        shuffleHistoryRef.current = [];
        syncShufflePlayedState();
        showToast('已关闭随机播放');
      }
      savePlaybackPrefs({
        volume,
        muted,
        shuffle: next,
        repeat,
        lastTrackId: currentTrackId || undefined,
      }).catch(() => {});
      return next;
    });
  }, [volume, muted, repeat, currentTrackId, showToast, syncShufflePlayedState]);

  const cycleRepeat = useCallback(() => {
    setRepeat((prev) => {
      const next: RepeatMode = prev === 'all' ? 'one' : prev === 'one' ? 'off' : 'all';
      savePlaybackPrefs({
        volume,
        muted,
        shuffle,
        repeat: next,
        lastTrackId: currentTrackId || undefined,
      }).catch(() => {});
      return next;
    });
  }, [volume, muted, shuffle, currentTrackId]);

  const enqueueTrack = useCallback(
    (id: string) => {
      setQueueIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
      showToast('已添加到播放队列');
    },
    [showToast]
  );

  const removeFromQueue = useCallback(
    (id: string) => {
      setQueueIds((prev) => prev.filter((item) => item !== id));
      shuffleHistoryRef.current = shuffleHistoryRef.current.filter(
        (item) => item !== id
      );
      const removed = shufflePlayedIdsRef.current.delete(id);
      if (removed) {
        syncShufflePlayedState();
      } else {
        persistShuffleState(shufflePlayedIdsRef.current, shuffleHistoryRef.current);
      }
    },
    [syncShufflePlayedState, persistShuffleState]
  );

  const clearQueue = useCallback(() => {
    setQueueIds(currentTrackId ? [currentTrackId] : []);
    shufflePlayedIdsRef.current = new Set(
      currentTrackId ? [currentTrackId] : []
    );
    shuffleHistoryRef.current = currentTrackId ? [currentTrackId] : [];
    syncShufflePlayedState();
  }, [currentTrackId, syncShufflePlayedState]);

  const importLocalFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const files = Array.from(fileList).filter((f) => {
        const ext = f.name.split('.').pop()?.toLowerCase() || '';
        return (
          f.type.startsWith('audio/') ||
          ['mp3', 'flac', 'wav', 'aac', 'm4a', 'ogg', 'opus', 'webm'].includes(ext)
        );
      });

      if (files.length === 0) {
        showToast('未检测到支持的音频文件 (MP3 / FLAC / WAV / AAC / M4A / OGG / OPUS)');
        return;
      }

      setIsImporting(true);
      let importedCount = 0;
      let overwrittenCount = 0;
      const newlyAdded: TrackMetadata[] = [];

      try {
        await requestPersistentStorage();
        const existingTracks = await getAllTracks();

        for (let i = 0; i < files.length; i++) {
          const file = files[i];
          setImportProgress(`正在解析 ${i + 1}/${files.length}: ${file.name}`);
          const track = await parseAudioFileToTrack(
            file,
            personalization.importMode || 'lean'
          );

          // Check if song already exists (duplicate detection by title + artist or duration + filesize)
          const normTitle = track.title.trim().toLowerCase();
          const normArtist = track.artist.trim().toLowerCase();
          const existing = existingTracks.find((t) => {
            const tTitle = t.title.trim().toLowerCase();
            const tArtist = t.artist.trim().toLowerCase();
            return (
              (tTitle === normTitle && tArtist === normArtist) ||
              (Math.abs(t.duration - track.duration) < 1.0 && t.fileSize === track.fileSize)
            );
          });

          if (existing) {
            // Overwrite existing track: preserve ID, favorite status, lyrics, addedAt
            track.id = existing.id;
            track.favorite = existing.favorite;
            track.lyricsRaw = track.lyricsRaw || existing.lyricsRaw;
            track.lyricsOffsetMs = existing.lyricsOffsetMs || existing.lyricsOffsetMs;
            track.addedAt = existing.addedAt;
            overwrittenCount++;
          }

          await saveTrackWithBlob(track, file);
          newlyAdded.push(track);
          importedCount++;
        }

        const refreshed = await getAllTracks();
        setTracks(refreshed);
        setQueueIds((prev) => {
          const addedIds = newlyAdded.map((t) => t.id);
          return Array.from(new Set([...prev, ...addedIds]));
        });

        if (!currentTrackId && newlyAdded.length > 0) {
          await loadBlobIntoEngine(newlyAdded[0], false);
        }

        showToast(
          `成功导入 ${importedCount} 首本地歌曲${
            overwrittenCount > 0 ? ` (已自动覆盖 ${overwrittenCount} 首重复歌曲)` : ''
          }`
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : '导入歌曲时发生错误';
        showToast(msg);
      } finally {
        setIsImporting(false);
        setImportProgress(null);
      }
    },
    [currentTrackId, loadBlobIntoEngine, showToast, personalization.importMode]
  );

  const openWebSongSearch = useCallback((query?: string) => {
    if (typeof query === 'string') {
      setWebSearchSeedQuery(query);
    }
    setActivePage('search');
  }, []);

  const importRemoteMp3File = useCallback(
    async (opts: {
      file: File;
      title: string;
      artist: string;
      album?: string;
      coverUrl?: string;
      lyricsRaw?: string;
      autoPlay?: boolean;
    }): Promise<TrackMetadata | null> => {
      try {
        await requestPersistentStorage();
        const parsed = await parseAudioFileToTrack(opts.file, 'full');
        if (opts.title?.trim()) parsed.title = opts.title.trim();
        if (opts.artist?.trim()) parsed.artist = opts.artist.trim();
        if (opts.album?.trim()) parsed.album = opts.album.trim();

        if (opts.lyricsRaw && opts.lyricsRaw.trim() && !parsed.lyricsRaw?.trim()) {
          parsed.lyricsRaw = opts.lyricsRaw.trim();
        }

        if (opts.coverUrl && opts.coverUrl.startsWith('http')) {
          try {
            const covRes = await fetch(
              `/api/artist-avatar?mode=download&url=${encodeURIComponent(opts.coverUrl)}`
            );
            if (covRes.ok) {
              const covJson = (await covRes.json()) as {
                ok?: boolean;
                downloadedDataUrl?: string;
              };
              if (covJson.ok && covJson.downloadedDataUrl) {
                parsed.coverDataUrl = covJson.downloadedDataUrl;
                parsed.palette = await extractPaletteFromImage(covJson.downloadedDataUrl);
              }
            }
          } catch {
            // Keep existing or procedural cover
          }
        }

        const existingTracks = await getAllTracks();
        const normTitle = parsed.title.trim().toLowerCase();
        const normArtist = parsed.artist.trim().toLowerCase();
        const existing = existingTracks.find(
          (t) =>
            t.title.trim().toLowerCase() === normTitle &&
            t.artist.trim().toLowerCase() === normArtist
        );

        if (existing) {
          parsed.id = existing.id;
          parsed.favorite = existing.favorite;
          parsed.lyricsRaw = parsed.lyricsRaw || existing.lyricsRaw;
          parsed.lyricsOffsetMs = existing.lyricsOffsetMs || parsed.lyricsOffsetMs;
          parsed.addedAt = existing.addedAt;
        }

        await saveTrackWithBlob(parsed, opts.file);
        const refreshed = await getAllTracks();
        setTracks(refreshed);
        setQueueIds((prev) => Array.from(new Set([...prev, parsed.id])));

        if (opts.autoPlay) {
          await loadBlobIntoEngine(parsed, true);
          setActivePage('player');
        }
        return parsed;
      } catch (err) {
        showToast(err instanceof Error ? err.message : '导入歌曲至音乐库失败');
        return null;
      }
    },
    [loadBlobIntoEngine, showToast]
  );

  const toggleFavorite = useCallback(async (id: string) => {
    setTracks((prev) => {
      const target = prev.find((t) => t.id === id);
      if (!target) return prev;
      const updated = { ...target, favorite: !target.favorite };
      updateTrackMetadata(updated).catch(() => {});
      return prev.map((t) => (t.id === id ? updated : t));
    });
  }, []);

  const deleteTrack = useCallback(
    async (id: string) => {
      await deleteTrackById(id);
      await refreshAllMvCounts();
      setTracks((prev) => prev.filter((t) => t.id !== id));
      setStemMetas((prev) => {
        if (!prev[id]) return prev;
        const copy = { ...prev };
        delete copy[id];
        return copy;
      });
      setStemVersionMetas((prev) => {
        if (!prev[id]) return prev;
        const copy = { ...prev };
        delete copy[id];
        return copy;
      });
      setQueueIds((prev) => prev.filter((qId) => qId !== id));
      shuffleHistoryRef.current = shuffleHistoryRef.current.filter(
        (hId) => hId !== id
      );
      if (shufflePlayedIdsRef.current.delete(id)) {
        syncShufflePlayedState();
      } else {
        persistShuffleState(shufflePlayedIdsRef.current, shuffleHistoryRef.current);
      }
      setPlaylists((prev) =>
        prev.map((pl) => {
          if (!pl.trackIds.includes(id)) return pl;
          const updatedPl = {
            ...pl,
            trackIds: pl.trackIds.filter((tid) => tid !== id),
            updatedAt: Date.now(),
          };
          savePlaylist(updatedPl).catch(() => {});
          return updatedPl;
        })
      );

      if (currentTrackId === id) {
        audioEngine.pause();
        audioEngine.clearStems();
        setIsPlaying(false);
        setCurrentTrackId(null);
        if (mvObjectUrlRef.current) {
          URL.revokeObjectURL(mvObjectUrlRef.current);
          mvObjectUrlRef.current = null;
        }
        setActiveMv(null);
        setActiveMvVideoUrl(null);
        setMvPhase('normal');
        setActiveMidBreak(null);
        loadedTrackIdRef.current = null;
      }
      showToast('已从曲库删除歌曲');
    },
    [currentTrackId, refreshAllMvCounts, showToast]
  );

  const updateTrackInfo = useCallback(
    async (
      id: string,
      patch: { title: string; artist: string; composer?: string; album?: string }
    ) => {
      const target = stateRef.current.tracks.find((t) => t.id === id);
      if (!target) return;
      const nextTitle = patch.title.trim() || target.title;
      const nextArtist = patch.artist.trim() || '未知艺术家';
      const nextComposer =
        patch.composer !== undefined ? patch.composer.trim() || undefined : target.composer;
      const nextAlbum =
        patch.album !== undefined ? patch.album.trim() || '本地音乐' : target.album;
      const updated: TrackMetadata = {
        ...target,
        title: nextTitle,
        artist: nextArtist,
        composer: nextComposer,
        album: nextAlbum,
      };
      await updateTrackMetadata(updated);
      setTracks((prev) => prev.map((t) => (t.id === id ? updated : t)));
      showToast('已更新歌曲信息与分类元数据');
    },
    [showToast]
  );

  const updateTrackCover = useCallback(
    async (id: string, imageFile: File) => {
      const target = tracks.find((t) => t.id === id);
      if (!target) return;
      const coverDataUrl = await resizeCoverToDataUrl(imageFile);
      const palette = await extractPaletteFromImage(coverDataUrl);
      const updated = { ...target, coverDataUrl, palette };
      await updateTrackMetadata(updated);
      setTracks((prev) => prev.map((t) => (t.id === id ? updated : t)));
      showToast('专辑封面已更新并同步配色');
    },
    [tracks, showToast]
  );

  const updateTrackCoverFromDataUrl = useCallback(
    async (id: string, imageDataUrl: string) => {
      const target = stateRef.current.tracks.find((t) => t.id === id);
      if (!target || !imageDataUrl) return;
      let finalDataUrl = imageDataUrl;
      try {
        const res = await fetch(imageDataUrl);
        const blob = await res.blob();
        finalDataUrl = await resizeCoverToDataUrl(blob);
      } catch {
        // Fallback directly to verified data URL if canvas resize fails
      }
      const palette = await extractPaletteFromImage(finalDataUrl);
      const updated = { ...target, coverDataUrl: finalDataUrl, palette };
      await updateTrackMetadata(updated);
      setTracks((prev) => prev.map((t) => (t.id === id ? updated : t)));
      showToast(`已更换「${target.title}」的专辑封面并同步主题配色`);
    },
    [showToast]
  );

  const updateTrackLyrics = useCallback(
    async (id: string, lyricsRaw: string) => {
      const target = tracks.find((t) => t.id === id);
      if (!target) return;
      const updated = { ...target, lyricsRaw };
      await updateTrackMetadata(updated);
      setTracks((prev) => prev.map((t) => (t.id === id ? updated : t)));
      showToast('歌词已保存');
    },
    [tracks, showToast]
  );

  const translateTrackLyrics = useCallback(
    async (
      id: string,
      targetLanguage: LyricTargetLanguage = 'zh-CN',
      style: string = 'poetic',
      providerId?: string,
      modelName?: string
    ) => {
      const target = tracks.find((t) => t.id === id);
      if (!target || !target.lyricsRaw) return;
      setIsTranslatingLyrics(true);
      try {
        const res = await translateLyricsToBilingual(
          target.lyricsRaw,
          target.title,
          target.artist,
          targetLanguage,
          style,
          providerId,
          modelName
        );
        if (res.translatedCount > 0) {
          const updated = { ...target, lyricsRaw: res.bilingualLyrics };
          await updateTrackMetadata(updated);
          setTracks((prev) => prev.map((t) => (t.id === id ? updated : t)));
          setPersonalization((prev) => {
            if (prev.showBilingualLyrics) return prev;
            const next = { ...prev, showBilingualLyrics: true };
            savePersonalization(next).catch(() => {});
            return next;
          });
          const via = res.providerName ? ` (${res.providerName})` : '';
          showToast(`已完成 ${res.translatedCount} 行诗意双语翻译${via}`);
        } else if (res.skippedReason === 'already_bilingual') {
          showToast('当前歌词已包含双语译文');
        } else {
          showToast('当前歌词无需翻译或已为目标语言');
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : '歌词翻译失败，请稍后重试');
      } finally {
        setIsTranslatingLyrics(false);
      }
    },
    [tracks, showToast]
  );

  const updateLyricsOffset = useCallback(
    async (id: string, offsetMs: number) => {
      const target = tracks.find((t) => t.id === id);
      if (!target) return;
      const updated = { ...target, lyricsOffsetMs: offsetMs };
      await updateTrackMetadata(updated);
      setTracks((prev) => prev.map((t) => (t.id === id ? updated : t)));
    },
    [tracks]
  );

  const loadDemoLibrary = useCallback(async () => {
    const demos = await generateDemoTracks();
    for (const d of demos) {
      await saveTrackWithBlob(d.track, d.blob);
    }
    const refreshed = await getAllTracks();
    setTracks(refreshed);
    setQueueIds(refreshed.map((t) => t.id));
    if (refreshed.length > 0 && !currentTrackId) {
      await loadBlobIntoEngine(refreshed[0], false);
    }
    showToast('已重新加载内置无损 WAV 示例曲目');
  }, [currentTrackId, loadBlobIntoEngine, showToast]);

  const resetLibrary = useCallback(async () => {
    audioEngine.pause();
    audioEngine.clearStems();
    setIsPlaying(false);
    setCurrentTrackId(null);
    loadedTrackIdRef.current = null;
    await clearAllMusicData();
    if (mvObjectUrlRef.current) {
      URL.revokeObjectURL(mvObjectUrlRef.current);
      mvObjectUrlRef.current = null;
    }
    setTracks([]);
    setPlaylists([]);
    setStemMetas({});
    setStemVersionMetas({});
    setTrackMvs([]);
    setAllMvCountByTrack({});
    setActiveMv(null);
    setActiveMvVideoUrl(null);
    setMvPhase('normal');
    setActiveMidBreak(null);
    setQueueIds([]);
    shufflePlayedIdsRef.current.clear();
    shuffleHistoryRef.current = [];
    syncShufflePlayedState();
    showToast('本地曲库、MV 缓存与播放列表已清空');
  }, [showToast, syncShufflePlayedState]);

  // Playlist operations
  const createPlaylist = useCallback(
    async (name: string, description?: string) => {
      const pl: Playlist = {
        id: crypto.randomUUID ? crypto.randomUUID() : `pl-${Date.now()}`,
        name: name.trim() || '新建播放列表',
        description: description?.trim(),
        trackIds: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      await savePlaylist(pl);
      setPlaylists((prev) => [...prev, pl]);
      showToast(`已创建播放列表「${pl.name}」`);
      return pl;
    },
    [showToast]
  );

  const renamePlaylist = useCallback(async (id: string, name: string) => {
    setPlaylists((prev) =>
      prev.map((pl) => {
        if (pl.id !== id) return pl;
        const updated = { ...pl, name: name.trim() || pl.name, updatedAt: Date.now() };
        savePlaylist(updated).catch(() => {});
        return updated;
      })
    );
  }, []);

  const deletePlaylist = useCallback(
    async (id: string) => {
      await deletePlaylistById(id);
      setPlaylists((prev) => prev.filter((p) => p.id !== id));
      showToast('已删除播放列表');
    },
    [showToast]
  );

  const addTrackToPlaylist = useCallback(
    async (playlistId: string, trackId: string) => {
      const target = playlists.find((p) => p.id === playlistId);
      if (!target) return;
      if (target.trackIds.includes(trackId)) {
        showToast('歌曲已在该播放列表中');
        return;
      }
      const updated: Playlist = {
        ...target,
        trackIds: [...target.trackIds, trackId],
        updatedAt: Date.now(),
      };
      await savePlaylist(updated);
      setPlaylists((prev) => prev.map((p) => (p.id === playlistId ? updated : p)));
      showToast(`已添加到「${target.name}」`);
    },
    [playlists, showToast]
  );

  const removeTrackFromPlaylist = useCallback(
    async (playlistId: string, trackId: string) => {
      const target = playlists.find((p) => p.id === playlistId);
      if (!target) return;
      const updated: Playlist = {
        ...target,
        trackIds: target.trackIds.filter((id) => id !== trackId),
        updatedAt: Date.now(),
      };
      await savePlaylist(updated);
      setPlaylists((prev) => prev.map((p) => (p.id === playlistId ? updated : p)));
    },
    [playlists]
  );

  const playPlaylist = useCallback(
    async (playlistId: string, startTrackId?: string) => {
      audioEngine.unlockInUserGesture();
      const pl = playlists.find((p) => p.id === playlistId);
      if (!pl || pl.trackIds.length === 0) {
        showToast('该播放列表暂无歌曲');
        return;
      }
      const validIds = pl.trackIds.filter((id) => tracks.some((t) => t.id === id));
      if (validIds.length === 0) return;
      const targetId = startTrackId && validIds.includes(startTrackId) ? startTrackId : validIds[0];
      await playTrackById(targetId, validIds);
      setActivePage('player');
    },
    [playlists, tracks, playTrackById, showToast]
  );

  // Settings updates & Saved Audio Presets
  const updateMusicLabSettings = useCallback((patch: Partial<MusicLabSettings>) => {
    setMusicLabSettings((prev) => {
      const next = normalizeMusicLabSettings({ ...prev, ...patch });
      audioEngine.applyMusicLabSettings(next);
      saveMusicLabSettings(next).catch(() => {});
      return next;
    });
  }, []);

  const resetMusicLabSettings = useCallback(() => {
    setMusicLabSettings(DEFAULT_MUSIC_LAB_SETTINGS);
    audioEngine.applyMusicLabSettings(DEFAULT_MUSIC_LAB_SETTINGS);
    saveMusicLabSettings(DEFAULT_MUSIC_LAB_SETTINGS).catch(() => {});
    showToast('音乐实验室全部声学参数已重置归零');
  }, [showToast]);

  const updateAudioSettings = useCallback(
    (patch: Partial<AudioDspSettings>) => {
      if (patch.stemModeActive) {
        audioEngine.resumeContext().catch(() => {});
        const activeId = loadedTrackIdRef.current;
        if (activeId && stemMetasRef.current[activeId]) {
          void ensureStemsLoaded(activeId);
        }
      }
      setAudioSettings((prev) => {
        const next = normalizeAudioSettings({ ...prev, ...patch });
        audioEngine.applySettings(next);
        saveAudioSettings(next).catch(() => {});
        return next;
      });
    },
    [ensureStemsLoaded]
  );

  const resetAudioSettings = useCallback(() => {
    setAudioSettings(DEFAULT_AUDIO_SETTINGS);
    audioEngine.applySettings(DEFAULT_AUDIO_SETTINGS);
    saveAudioSettings(DEFAULT_AUDIO_SETTINGS).catch(() => {});
    setActiveAudioPresetId(null);
    saveActiveAudioPresetId(null).catch(() => {});
    showToast('音效与均衡器已恢复默认设置');
  }, [showToast]);

  const saveNewAudioPreset = useCallback(
    async (rawName: string): Promise<SavedAudioPreset> => {
      const cleanName =
        rawName.trim() || `自定义音效 ${savedAudioPresets.length + 1}`;
      const now = Date.now();
      const id =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `dsp-${now}-${Math.random().toString(36).slice(2, 7)}`;
      const preset: SavedAudioPreset = {
        id,
        name: cleanName,
        createdAt: now,
        updatedAt: now,
        settings: normalizeAudioSettings(audioSettings),
      };
      const nextList = [preset, ...savedAudioPresets];
      await saveSavedAudioPresets(nextList);
      await saveActiveAudioPresetId(preset.id);
      setSavedAudioPresets(nextList);
      setActiveAudioPresetId(preset.id);
      showToast(`已保存音效预设「${preset.name}」，可随时一键切换`);
      return preset;
    },
    [audioSettings, savedAudioPresets, showToast]
  );

  const overwriteAudioPreset = useCallback(
    async (id: string, name?: string): Promise<SavedAudioPreset | null> => {
      const target = savedAudioPresets.find((p) => p.id === id);
      if (!target) return null;
      const now = Date.now();
      const updated: SavedAudioPreset = {
        ...target,
        name: name !== undefined && name.trim() ? name.trim() : target.name,
        updatedAt: now,
        settings: normalizeAudioSettings(audioSettings),
      };
      const nextList = savedAudioPresets
        .map((p) => (p.id === id ? updated : p))
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      await saveSavedAudioPresets(nextList);
      await saveActiveAudioPresetId(updated.id);
      setSavedAudioPresets(nextList);
      setActiveAudioPresetId(updated.id);
      showToast(`已更新音效预设「${updated.name}」`);
      return updated;
    },
    [audioSettings, savedAudioPresets, showToast]
  );

  const applyAudioPreset = useCallback(
    (id: string) => {
      const target = savedAudioPresets.find((p) => p.id === id);
      if (!target) return;
      const next = normalizeAudioSettings(target.settings);
      setAudioSettings(next);
      audioEngine.applySettings(next);
      saveAudioSettings(next).catch(() => {});
      setActiveAudioPresetId(target.id);
      saveActiveAudioPresetId(target.id).catch(() => {});
      showToast(`已切换音效预设「${target.name}」`);
    },
    [savedAudioPresets, showToast]
  );

  const deleteAudioPreset = useCallback(
    async (id: string) => {
      const target = savedAudioPresets.find((p) => p.id === id);
      const nextList = savedAudioPresets.filter((p) => p.id !== id);
      await saveSavedAudioPresets(nextList);
      setSavedAudioPresets(nextList);
      if (activeAudioPresetId === id) {
        setActiveAudioPresetId(null);
        await saveActiveAudioPresetId(null);
      }
      if (target) {
        showToast(`已删除音效预设「${target.name}」`);
      }
    },
    [activeAudioPresetId, savedAudioPresets, showToast]
  );

  const updatePersonalization = useCallback(
    (patch: Partial<PersonalizationSettings>) => {
      setPersonalization((prev) => {
        const next: PersonalizationSettings = {
          ...prev,
          ...patch,
          liquidTypography: patch.liquidTypography
            ? {
                ...(prev.liquidTypography || DEFAULT_PERSONALIZATION.liquidTypography!),
                ...patch.liquidTypography,
                targets: {
                  ...(prev.liquidTypography?.targets ||
                    DEFAULT_PERSONALIZATION.liquidTypography!.targets),
                  ...(patch.liquidTypography.targets || {}),
                },
              }
            : prev.liquidTypography || DEFAULT_PERSONALIZATION.liquidTypography,
        };
        if (
          patch.mvSkipIntro !== undefined ||
          patch.mvSkipMidBreak !== undefined ||
          patch.mvSkipOutro !== undefined
        ) {
          writePersistedMvSkipPrefs({
            mvSkipIntro: next.mvSkipIntro,
            mvSkipMidBreak: next.mvSkipMidBreak,
            mvSkipOutro: next.mvSkipOutro,
          });
        }
        savePersonalization(next).catch(() => {});
        return next;
      });
    },
    []
  );

  const refreshStemMetas = useCallback(
    async (updatedTrackId?: string, autoEnableIfLoaded = false) => {
      const [metas, versions] = await Promise.all([
        getAllStemMetas(),
        getAllStemVersionMetas(),
      ]);
      const metaMap: Record<string, TrackStemsMeta> = {};
      for (const m of metas) {
        metaMap[m.trackId] = m;
      }
      const versionMap: Record<string, TrackStemsMeta[]> = {};
      for (const vm of versions) {
        if (!versionMap[vm.trackId]) versionMap[vm.trackId] = [];
        versionMap[vm.trackId].push(vm);
      }
      stemMetasRef.current = metaMap;
      setStemMetas(metaMap);
      setStemVersionMetas(versionMap);

      const shouldHydrate =
        Boolean(updatedTrackId) &&
        loadedTrackIdRef.current === updatedTrackId &&
        (autoEnableIfLoaded || audioSettingsRef.current.stemModeActive);

      if (shouldHydrate && updatedTrackId) {
        if (autoEnableIfLoaded) {
          audioEngine.clearStems();
        }
        const ok = await ensureStemsLoaded(updatedTrackId);
        if (ok && autoEnableIfLoaded && loadedTrackIdRef.current === updatedTrackId) {
          audioEngine.resumeContext().catch(() => {});
          setAudioSettings((prev) => {
            const next = { ...prev, stemModeActive: true };
            audioEngine.applySettings(next);
            saveAudioSettings(next).catch(() => {});
            return next;
          });
        }
      }
    },
    [ensureStemsLoaded]
  );

  const activateStemVersion = useCallback(
    async (trackId: string, versionId: string) => {
      const activated = await activateStemVersionInDb(trackId, versionId);
      if (!activated) {
        showToast('未找到该分离版本的音轨数据');
        return;
      }
      if (loadedTrackIdRef.current === trackId) {
        audioEngine.clearStems();
      }
      await refreshStemMetas(trackId, loadedTrackIdRef.current === trackId);
      showToast(`已切换启用分离版本：${activated.modelName}`);
    },
    [refreshStemMetas, showToast]
  );

  const importTrackAndStemsToPlayer = useCallback(
    async (trackId: string, versionId?: string) => {
      const target = stateRef.current.tracks.find((t) => t.id === trackId);
      if (!target) {
        showToast('未在曲库中找到该任务对应的歌曲');
        return;
      }
      if (versionId) {
        await activateStemVersionInDb(trackId, versionId);
        audioEngine.clearStems();
        await refreshStemMetas();
      }
      await playTrackById(trackId);
      const ok = await ensureStemsLoaded(trackId);
      if (ok && loadedTrackIdRef.current === trackId) {
        setAudioSettings((prev) => {
          const next = { ...prev, stemModeActive: true };
          audioEngine.applySettings(next);
          saveAudioSettings(next).catch(() => {});
          return next;
        });
      }
      setActivePage('player');
      showToast(`已将「${target.title}」及所选分离音轨导入播放器`);
    },
    [ensureStemsLoaded, playTrackById, refreshStemMetas, showToast]
  );

  const pauseMainPlayer = useCallback(() => {
    if (!audioEngine.element.paused) {
      audioEngine.pause();
    }
  }, []);

  const reloadAllLibraryData = useCallback(async () => {
    const [
      loadedAudio,
      loadedLab,
      loadedPresets,
      loadedPresetId,
      loadedPers,
      loadedPrefs,
      allTracks,
      allPlaylists,
      allMetas,
      allVersions,
      allMvMetas,
      pendingMvs,
    ] = await Promise.all([
      loadAudioSettings(),
      loadMusicLabSettings(),
      loadSavedAudioPresets(),
      loadActiveAudioPresetId(),
      loadPersonalization(),
      loadPlaybackPrefs(),
      getAllTracks(),
      getAllPlaylists(),
      getAllStemMetas(),
      getAllStemVersionMetas(),
      getAllMvMetas(),
      loadPendingMvTimelines(),
    ]);

    setAudioSettings(loadedAudio);
    audioEngine.applySettings(loadedAudio);
    setMusicLabSettings(loadedLab);
    audioEngine.applyMusicLabSettings(loadedLab);
    setSavedAudioPresets(loadedPresets);
    setActiveAudioPresetId(
      loadedPresetId && loadedPresets.some((p) => p.id === loadedPresetId)
        ? loadedPresetId
        : null
    );
    writePersistedMvSkipPrefs({
      mvSkipIntro: loadedPers.mvSkipIntro,
      mvSkipMidBreak: loadedPers.mvSkipMidBreak,
      mvSkipOutro: loadedPers.mvSkipOutro,
    });
    setPersonalization(loadedPers);
    setVolumeState(loadedPrefs.volume);
    setMuted(loadedPrefs.muted);
    setShuffle(loadedPrefs.shuffle);
    setRepeat(loadedPrefs.repeat);
    audioEngine.setVolume(loadedPrefs.volume, loadedPrefs.muted);

    const metaMap: Record<string, TrackStemsMeta> = {};
    for (const m of allMetas) {
      metaMap[m.trackId] = m;
    }
    const versionMap: Record<string, TrackStemsMeta[]> = {};
    for (const vm of allVersions) {
      if (!versionMap[vm.trackId]) versionMap[vm.trackId] = [];
      versionMap[vm.trackId].push(vm);
    }

    const mvCountMap: Record<string, number> = {};
    for (const mv of allMvMetas) {
      mvCountMap[mv.trackId] = (mvCountMap[mv.trackId] || 0) + 1;
    }

    setTracks(allTracks);
    setPlaylists(allPlaylists);
    stemMetasRef.current = metaMap;
    setStemMetas(metaMap);
    setStemVersionMetas(versionMap);
    setAllMvCountByTrack(mvCountMap);
    setPendingMvTimelines(pendingMvs);
    setQueueIds(allTracks.map((t) => t.id));

    const preferred =
      allTracks.find((t) => t.id === loadedPrefs.lastTrackId) || allTracks[0];
    if (preferred) {
      if (loadedPrefs.shuffle) {
        shufflePlayedIdsRef.current = new Set([preferred.id]);
        shuffleHistoryRef.current = [preferred.id];
        setShufflePlayedIds([preferred.id]);
      } else {
        shufflePlayedIdsRef.current.clear();
        shuffleHistoryRef.current = [];
        setShufflePlayedIds([]);
      }
      await loadBlobIntoEngine(preferred, false);
      await syncTrackMvsForTrack(preferred.id);
    }
  }, [loadBlobIntoEngine, syncTrackMvsForTrack]);

  const removeTrackStems = useCallback(
    async (trackId: string, versionId?: string) => {
      if (versionId) {
        const { nextActiveMeta } = await deleteStemVersionInDb(trackId, versionId);
        if (loadedTrackIdRef.current === trackId) {
          audioEngine.clearStems();
        }
        await refreshStemMetas(trackId, false);
        if (!nextActiveMeta && loadedTrackIdRef.current === trackId) {
          updateAudioSettings({ stemModeActive: false });
        }
        showToast(
          nextActiveMeta
            ? `已删除该分离版本，已自动切换至「${nextActiveMeta.modelName}」`
            : '已删除该分离版本音轨缓存'
        );
        return;
      }

      await deleteTrackStems(trackId);
      setStemMetas((prev) => {
        const copy = { ...prev };
        delete copy[trackId];
        return copy;
      });
      setStemVersionMetas((prev) => {
        const copy = { ...prev };
        delete copy[trackId];
        return copy;
      });
      if (loadedTrackIdRef.current === trackId) {
        audioEngine.clearStems();
        updateAudioSettings({ stemModeActive: false });
      }
      showToast('已清除该曲目的全部分离音轨缓存');
    },
    [refreshStemMetas, showToast, updateAudioSettings]
  );

  // Sync native Fullscreen API & Escape key cleanly while keeping Browser Fullscreen decoupled from Feature Fullscreen
  useEffect(() => {
    const syncNativeState = () => {
      const doc = document as Document & { webkitFullscreenElement?: Element | null };
      const nativeActive = Boolean(
        document.fullscreenElement || doc.webkitFullscreenElement
      );
      setIsBrowserFullscreen(nativeActive);
      if (!nativeActive) {
        explicitBrowserFsRef.current = false;
        setIsFullscreen(false);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsFullscreen((prev) => (prev ? false : prev));
      }
    };

    // Initial check only syncs browser fullscreen indicator without wiping fallback state
    const doc = document as Document & { webkitFullscreenElement?: Element | null };
    setIsBrowserFullscreen(
      Boolean(document.fullscreenElement || doc.webkitFullscreenElement)
    );

    document.addEventListener('fullscreenchange', syncNativeState);
    document.addEventListener('webkitfullscreenchange', syncNativeState);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('fullscreenchange', syncNativeState);
      document.removeEventListener('webkitfullscreenchange', syncNativeState);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const enterBrowserFullscreen = useCallback(
    async (suppressToast = false): Promise<boolean> => {
      explicitBrowserFsRef.current = true;
      const doc = document as Document & { webkitFullscreenElement?: Element | null };
      if (document.fullscreenElement || doc.webkitFullscreenElement) {
        setIsBrowserFullscreen(true);
        if (!suppressToast) {
          showToast('已处于浏览器全屏（顶部标签已隐藏，仍可进入全屏展示）');
        }
        return true;
      }
      try {
        const el = document.documentElement as HTMLElement & {
          webkitRequestFullscreen?: () => Promise<void> | void;
        };
        if (el.requestFullscreen) {
          await el.requestFullscreen();
        } else if (el.webkitRequestFullscreen) {
          await el.webkitRequestFullscreen();
        } else {
          explicitBrowserFsRef.current = false;
          if (!suppressToast) {
            showToast('当前浏览器不支持网页主动全屏，请使用浏览器菜单或 F11 全屏');
          }
          return false;
        }
        setIsBrowserFullscreen(true);
        if (!suppressToast) {
          showToast('已隐藏顶部标签进入浏览器全屏（左下角可随时退出）');
        }
        return true;
      } catch {
        explicitBrowserFsRef.current = false;
        if (!suppressToast) {
          showToast('当前环境受限无法自动全屏，请在新标签页打开后重试（桌面端可按 F11）');
        }
        return false;
      }
    },
    [showToast]
  );

  const exitBrowserFullscreen = useCallback(async () => {
    explicitBrowserFsRef.current = false;
    setIsBrowserFullscreen(false);
    try {
      const doc = document as Document & {
        webkitFullscreenElement?: Element | null;
        webkitExitFullscreen?: () => Promise<void> | void;
      };
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (doc.webkitFullscreenElement && doc.webkitExitFullscreen) {
        await doc.webkitExitFullscreen();
      }
      showToast('已退出浏览器全屏，顶部标签已恢复');
    } catch {
      // Ignore native exit errors if browser already exited
    }
  }, [showToast]);

  const toggleBrowserFullscreen = useCallback(async () => {
    if (isBrowserFullscreen) {
      await exitBrowserFullscreen();
    } else {
      await enterBrowserFullscreen();
    }
  }, [isBrowserFullscreen, enterBrowserFullscreen, exitBrowserFullscreen]);

  const exitFullscreen = useCallback(async () => {
    // Only exit stage/music fullscreen; never exit browser fullscreen so the user stays in browser fullscreen
    setIsFullscreen(false);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    if (isFullscreen) {
      await exitFullscreen();
      return;
    }

    const doc = document as Document & { webkitFullscreenElement?: Element | null };
    const nativeActive = Boolean(
      document.fullscreenElement || doc.webkitFullscreenElement
    );

    if (!nativeActive && !isBrowserFullscreen) {
      // Step 1: Prioritize opening Browser Fullscreen first when not already in browser fullscreen
      const enteredBrowserFs = await enterBrowserFullscreen(true);
      if (enteredBrowserFs) {
        showToast('已优先开启浏览器全屏，请再次点击「全屏展示」进入全屏');
        return;
      }
      // Fallback if browser/iframe blocks native Fullscreen API
      setIsFullscreen(true);
      showToast('当前环境不支持浏览器全屏，已直接进入沉浸式全屏展示（按 ESC 或点击右上角退出）');
      return;
    }

    // Step 2: Already in Browser Fullscreen -> enter Fullscreen Presentation
    explicitBrowserFsRef.current = true;
    setIsBrowserFullscreen(true);
    setIsFullscreen(true);
  }, [isFullscreen, isBrowserFullscreen, exitFullscreen, enterBrowserFullscreen, showToast]);

  const refreshPendingMvTimelines = useCallback(async () => {
    const list = await loadPendingMvTimelines();
    setPendingMvTimelines(list);
  }, []);

  const removePendingMvTimeline = useCallback(
    async (id: string) => {
      await removePendingMvTimelineById(id);
      await refreshPendingMvTimelines();
      showToast('已移除待匹配的 MV 时间轴预设');
    },
    [refreshPendingMvTimelines, showToast]
  );

  // MV CRUD & Skip Controls
  const uploadTrackMvFile = useCallback(
    async (trackId: string, file: File): Promise<TrackMvMeta> => {
      await requestPersistentStorage();
      const tempUrl = URL.createObjectURL(file);
      let durationSec = 0;
      try {
        durationSec = await probeVideoDuration(tempUrl);
      } finally {
        URL.revokeObjectURL(tempUrl);
      }

      const mvId = crypto.randomUUID
        ? crypto.randomUUID()
        : `mv-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      const targetTrack = stateRef.current.tracks.find((t) => t.id === trackId);
      const baseTitle = file.name.replace(/\.[^/.]+$/, '') || '本地 MV 视频';
      const matchedPending = await matchAndConsumePendingMvTimeline({
        trackId,
        trackTitle: targetTrack?.title,
        trackArtist: targetTrack?.artist,
        fileName: file.name,
        mvTitle: baseTitle,
        fileSizeBytes: file.size,
        durationSec,
      });

      const record: TrackMvRecord = {
        id: mvId,
        trackId,
        title: matchedPending?.mvTitle || baseTitle,
        fileName: file.name,
        mimeType: file.type || 'video/mp4',
        fileSizeBytes: file.size,
        durationSec,
        sourceType: 'local',
        addedAt: Date.now(),
        isActive: true,
        blurPx: matchedPending?.blurPx ?? 14,
        opacityPct: matchedPending?.opacityPct ?? 48,
        timeline: matchedPending?.timeline || createDefaultMvTimeline(),
        videoBlob: file,
      };

      const existing = await getTrackMvs(trackId);
      for (const item of existing) {
        if (item.isActive) {
          await saveTrackMv({ ...item, isActive: false });
        }
      }
      await saveTrackMv(record);
      await refreshAllMvCounts();
      if (matchedPending) {
        await refreshPendingMvTimelines();
      }
      if (currentTrackId === trackId) {
        await syncTrackMvsForTrack(trackId);
      }
      if (matchedPending) {
        const introDesc = matchedPending.timeline.introEnabled
          ? `前瞻 ${matchedPending.timeline.introEndSec}s`
          : '前瞻关闭';
        const outroDesc = matchedPending.timeline.outroEnabled
          ? `后段 ${
              matchedPending.timeline.outroEndSec
                ? `${matchedPending.timeline.outroEndSec}s`
                : '至末尾'
            }`
          : '后段关闭';
        showToast(
          `已导入 MV「${record.title}」并自动匹配恢复（${introDesc} · ${outroDesc}）`
        );
      } else {
        showToast(`已导入 MV「${record.title}」并设为当前曲目默认版本`);
      }
      const { videoBlob: _b, ...meta } = record;
      return meta;
    },
    [
      currentTrackId,
      refreshAllMvCounts,
      refreshPendingMvTimelines,
      showToast,
      syncTrackMvsForTrack,
    ]
  );

  const bindTrackMvUrl = useCallback(
    async (trackId: string, url: string, title?: string): Promise<TrackMvMeta> => {
      const trimmed = url.trim();
      if (!trimmed) {
        throw new Error('请输入有效的视频流地址');
      }
      const durationSec = await probeVideoDuration(trimmed);
      const mvId = crypto.randomUUID
        ? crypto.randomUUID()
        : `mv-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

      const targetTrack = stateRef.current.tracks.find((t) => t.id === trackId);
      const baseTitle = title?.trim() || '在线 MV 链接';
      const matchedPending = await matchAndConsumePendingMvTimeline({
        trackId,
        trackTitle: targetTrack?.title,
        trackArtist: targetTrack?.artist,
        fileName: trimmed,
        mvTitle: baseTitle,
        durationSec,
      });

      const record: TrackMvRecord = {
        id: mvId,
        trackId,
        title: matchedPending?.mvTitle || baseTitle,
        fileName: trimmed,
        mimeType: 'video/mp4',
        fileSizeBytes: 0,
        durationSec,
        sourceType: 'url',
        externalUrl: trimmed,
        addedAt: Date.now(),
        isActive: true,
        blurPx: matchedPending?.blurPx ?? 14,
        opacityPct: matchedPending?.opacityPct ?? 48,
        timeline: matchedPending?.timeline || createDefaultMvTimeline(),
      };

      const existing = await getTrackMvs(trackId);
      for (const item of existing) {
        if (item.isActive) {
          await saveTrackMv({ ...item, isActive: false });
        }
      }
      await saveTrackMv(record);
      await refreshAllMvCounts();
      if (matchedPending) {
        await refreshPendingMvTimelines();
        const introDesc = matchedPending.timeline.introEnabled
          ? `前瞻 ${matchedPending.timeline.introEndSec}s`
          : '前瞻关闭';
        const outroDesc = matchedPending.timeline.outroEnabled
          ? `后段 ${
              matchedPending.timeline.outroEndSec
                ? `${matchedPending.timeline.outroEndSec}s`
                : '至末尾'
            }`
          : '后段关闭';
        showToast(`已绑定 MV 链接并自动匹配恢复（${introDesc} · ${outroDesc}）`);
      } else {
        showToast(`已绑定 MV 链接「${record.title}」`);
      }
      if (currentTrackId === trackId) {
        await syncTrackMvsForTrack(trackId);
      }
      const { videoBlob: _b, ...meta } = record;
      return meta;
    },
    [
      currentTrackId,
      refreshAllMvCounts,
      refreshPendingMvTimelines,
      showToast,
      syncTrackMvsForTrack,
    ]
  );

  const selectActiveTrackMv = useCallback(
    async (trackId: string, mvId: string) => {
      await setActiveTrackMv(trackId, mvId);
      if (currentTrackId === trackId) {
        triggerMvTransition('switch');
        await syncTrackMvsForTrack(trackId);
      }
      showToast('已切换当前歌曲的激活 MV 版本');
    },
    [currentTrackId, showToast, syncTrackMvsForTrack, triggerMvTransition]
  );

  const mvSaveTimersRef = useRef<Record<string, number>>({});
  const mvPendingPatchesRef = useRef<Record<string, Partial<TrackMvMeta>>>({});

  const updateTrackMvConfig = useCallback(
    async (mvId: string, patch: Partial<TrackMvMeta>) => {
      // Merge into React state synchronously for instant 60fps slider responsiveness
      setTrackMvs((prev) =>
        prev.map((m) =>
          m.id === mvId
            ? {
                ...m,
                ...patch,
                timeline: patch.timeline
                  ? { ...m.timeline, ...patch.timeline }
                  : m.timeline,
              }
            : m
        )
      );
      setActiveMv((prev) => {
        if (!prev || prev.id !== mvId) return prev;
        return {
          ...prev,
          ...patch,
          timeline: patch.timeline
            ? { ...prev.timeline, ...patch.timeline }
            : prev.timeline,
        };
      });

      const prevPending = mvPendingPatchesRef.current[mvId] || {};
      mvPendingPatchesRef.current[mvId] = {
        ...prevPending,
        ...patch,
        timeline: patch.timeline
          ? { ...(prevPending.timeline || {}), ...patch.timeline }
          : prevPending.timeline,
      };

      if (mvSaveTimersRef.current[mvId]) {
        window.clearTimeout(mvSaveTimersRef.current[mvId]);
      }

      mvSaveTimersRef.current[mvId] = window.setTimeout(() => {
        const merged = mvPendingPatchesRef.current[mvId];
        delete mvPendingPatchesRef.current[mvId];
        delete mvSaveTimersRef.current[mvId];
        if (merged) {
          updateMvRecordMeta(mvId, merged).catch(() => {});
        }
      }, 180);
    },
    []
  );

  const deleteTrackMv = useCallback(
    async (mvId: string) => {
      await deleteMvById(mvId);
      await refreshAllMvCounts();
      if (currentTrackId) {
        const remaining = await getTrackMvs(currentTrackId);
        if (remaining.length > 0 && !remaining.some((m) => m.isActive)) {
          await setActiveTrackMv(currentTrackId, remaining[0].id);
        }
        await syncTrackMvsForTrack(currentTrackId);
      }
      showToast('已删除该 MV 版本');
    },
    [currentTrackId, refreshAllMvCounts, showToast, syncTrackMvsForTrack]
  );

  const skipMvPhase = useCallback(async () => {
    audioEngine.unlockInUserGesture();
    pendingAutoplayUnlockRef.current = false;
    const phase = mvPhaseRef.current;
    const mv = activeMvRef.current;

    if (phase === 'intro') {
      introDoneForPlayRef.current = true;
      allowIntroTailCrossfadeRef.current = false;
      mvPhaseRef.current = 'normal';
      normalEnteredAtPerfRef.current = performance.now();
      const targetMvT = mv
        ? computeSyncedMvTime(
            0,
            mv.timeline,
            completedBreakIdsRef.current,
            Boolean(mvPrefsRef.current.mvSkipMidBreak)
          )
        : 0;
      mvPhaseTimeRef.current = targetMvT;
      if (mv) {
        const videoEl = getCachedMvVideoEl(mv.id);
        dispatchMvPreJump(videoEl, 'skip-intro');
        if (videoEl && Number.isFinite(targetMvT)) {
          const maxDur =
            Number.isFinite(videoEl.duration) && videoEl.duration > 0.5
              ? Math.max(0, videoEl.duration - 0.12)
              : targetMvT;
          try {
            videoEl.currentTime = Math.min(targetMvT, maxDur);
          } catch {
            // ignore
          }
        }
      }
      setMvPhase('normal');
      setMvPhaseTime(targetMvT);
      triggerMvTransition('skip-intro');
      audioEngine.seek(0);
      setCurrentTime(0);
      audioEngine.setTheaterMixGains(1, 0, 0.015);
      if (currentTrack) {
        if (loadedTrackIdRef.current !== currentTrack.id || !audioEngine.element.src) {
          await loadBlobIntoEngine(currentTrack, true);
        } else {
          await audioEngine.play().catch(() => {});
          setIsPlaying(true);
        }
      }
      showToast('已跳过前瞻，进入主歌对齐播放');
      return;
    }

    if (phase === 'mid-break' && activeMidBreakRef.current) {
      const brk = activeMidBreakRef.current;
      completedBreakIdsRef.current.add(brk.id);
      const resumeAudioSec = brk.audioTriggerSec + 0.02;
      const targetMvT = mv
        ? Math.max(
            brk.mvEndSec,
            computeSyncedMvTime(
              resumeAudioSec,
              mv.timeline,
              completedBreakIdsRef.current,
              Boolean(mvPrefsRef.current.mvSkipMidBreak)
            )
          )
        : brk.mvEndSec;
      mvPhaseRef.current = 'normal';
      activeMidBreakRef.current = null;
      normalEnteredAtPerfRef.current = performance.now();
      mvPhaseTimeRef.current = targetMvT;
      if (mv) {
        const videoEl = getCachedMvVideoEl(mv.id);
        dispatchMvPreJump(videoEl, 'skip-mid');
        if (videoEl && Number.isFinite(targetMvT)) {
          const maxDur =
            Number.isFinite(videoEl.duration) && videoEl.duration > 0.5
              ? Math.max(0, videoEl.duration - 0.12)
              : targetMvT;
          try {
            videoEl.currentTime = Math.min(targetMvT, maxDur);
          } catch {
            // ignore
          }
        }
      }
      setMvPhase('normal');
      setActiveMidBreak(null);
      setMvPhaseTime(targetMvT);
      triggerMvTransition('skip-mid');
      audioEngine.seek(resumeAudioSec);
      setCurrentTime(resumeAudioSec);
      audioEngine.setTheaterMixGains(1, 0, 0.015);
      await audioEngine.play().catch(() => {});
      setIsPlaying(true);
      showToast('已跳过中段，恢复音乐对齐播放');
      return;
    }

    if (phase === 'outro') {
      mvPhaseRef.current = 'normal';
      setMvPhase('normal');
      await playNext(true);
    }
  }, [currentTrack, dispatchMvPreJump, getCachedMvVideoEl, loadBlobIntoEngine, playNext, showToast, triggerMvTransition]);

  // If user turns on skip-intro / skip-mid-break / skip-outro while inside that exact phase,
  // jump directly to the aligned end timestamp with zero intermediate frames.
  useEffect(() => {
    const phase = mvPhaseRef.current;
    const mv = activeMvRef.current;
    const shouldSkipIntro = phase === 'intro' && personalization.mvSkipIntro;
    const shouldSkipMid = phase === 'mid-break' && personalization.mvSkipMidBreak;
    const shouldSkipOutro = phase === 'outro' && personalization.mvSkipOutro;
    if (!shouldSkipIntro && !shouldSkipMid && !shouldSkipOutro) return;

    if (isPlayingRef.current) {
      void skipMvPhase();
      return;
    }

    if (shouldSkipIntro) {
      introDoneForPlayRef.current = true;
      allowIntroTailCrossfadeRef.current = false;
      mvPhaseRef.current = 'normal';
      const targetMvT = mv
        ? computeSyncedMvTime(
            0,
            mv.timeline,
            completedBreakIdsRef.current,
            Boolean(mvPrefsRef.current.mvSkipMidBreak)
          )
        : 0;
      mvPhaseTimeRef.current = targetMvT;
      if (mv) {
        const videoEl = getCachedMvVideoEl(mv.id);
        dispatchMvPreJump(videoEl, 'skip-intro');
        if (videoEl && Number.isFinite(targetMvT)) {
          const maxDur =
            Number.isFinite(videoEl.duration) && videoEl.duration > 0.5
              ? Math.max(0, videoEl.duration - 0.12)
              : targetMvT;
          try {
            videoEl.currentTime = Math.min(targetMvT, maxDur);
          } catch {
            // ignore
          }
        }
      }
      setMvPhase('normal');
      setMvPhaseTime(targetMvT);
      triggerMvTransition('skip-intro');
      audioEngine.seek(0);
      setCurrentTime(0);
      audioEngine.setTheaterMixGains(1, 0, 0.015);
    } else if (shouldSkipMid && activeMidBreakRef.current) {
      const brk = activeMidBreakRef.current;
      completedBreakIdsRef.current.add(brk.id);
      const resumeAudioSec = brk.audioTriggerSec + 0.02;
      const targetMvT = mv
        ? Math.max(
            brk.mvEndSec,
            computeSyncedMvTime(
              resumeAudioSec,
              mv.timeline,
              completedBreakIdsRef.current,
              Boolean(mvPrefsRef.current.mvSkipMidBreak)
            )
          )
        : brk.mvEndSec;
      mvPhaseRef.current = 'normal';
      activeMidBreakRef.current = null;
      mvPhaseTimeRef.current = targetMvT;
      if (mv) {
        const videoEl = getCachedMvVideoEl(mv.id);
        dispatchMvPreJump(videoEl, 'skip-mid');
        if (videoEl && Number.isFinite(targetMvT)) {
          const maxDur =
            Number.isFinite(videoEl.duration) && videoEl.duration > 0.5
              ? Math.max(0, videoEl.duration - 0.12)
              : targetMvT;
          try {
            videoEl.currentTime = Math.min(targetMvT, maxDur);
          } catch {
            // ignore
          }
        }
      }
      setMvPhase('normal');
      setActiveMidBreak(null);
      setMvPhaseTime(targetMvT);
      triggerMvTransition('skip-mid');
      audioEngine.seek(resumeAudioSec);
      setCurrentTime(resumeAudioSec);
      audioEngine.setTheaterMixGains(1, 0, 0.015);
    } else if (shouldSkipOutro) {
      mvPhaseRef.current = 'normal';
      setMvPhase('normal');
      void playNext(false);
    }
  }, [
    personalization.mvSkipIntro,
    personalization.mvSkipMidBreak,
    personalization.mvSkipOutro,
    dispatchMvPreJump,
    getCachedMvVideoEl,
    playNext,
    skipMvPhase,
    triggerMvTransition,
  ]);

  const restartTrackWithMvIntro = useCallback(async () => {
    audioEngine.unlockInUserGesture();
    if (!currentTrack) return;
    await playTrackById(currentTrack.id);
  }, [currentTrack, playTrackById]);

  // Derived MV theater visual state & target timestamp
  const mvTheaterVisual = useMemo(() => {
    if (!activeMv || personalization.mvBackgroundEnabled === false) {
      return NEUTRAL_THEATER_VISUAL;
    }
    const audioDur = duration > 0 ? duration : currentTrack?.duration || 0;
    const computed = computeTheaterVisualState({
      phase: mvPhase,
      mvPhaseTime,
      timeline: getEffectiveMvTimeline(activeMv.timeline, {
        mvSkipIntro: Boolean(personalization.mvSkipIntro),
        mvSkipMidBreak: Boolean(personalization.mvSkipMidBreak),
        mvSkipOutro: Boolean(personalization.mvSkipOutro),
      }),
      activeMidBreak,
      audioTime: currentTime,
      audioDuration: audioDur,
      mvDurationSec: activeMv.durationSec,
      completedBreakIds: completedBreakIdsRef.current,
      fadeInSec: personalization.mvUiFadeInSec ?? 1.0,
      fadeOutSec: personalization.mvUiFadeOutSec ?? 1.0,
      outroStartMvSec: outroStartMvSecRef.current,
      allowIntroTailCrossfade: allowIntroTailCrossfadeRef.current,
      skipAllMidBreaks: Boolean(personalization.mvSkipMidBreak),
      skipOutro: Boolean(personalization.mvSkipOutro),
    });
    if (
      computed.uiOpacity === 1 &&
      computed.isTheaterClarity &&
      computed.skipLabel === null &&
      computed.skipSubLabel === null &&
      computed.songAudioGain === 1 &&
      computed.mvAudioGain === 0
    ) {
      return NEUTRAL_THEATER_VISUAL;
    }
    return computed;
  }, [
    activeMv,
    personalization.mvBackgroundEnabled,
    personalization.mvSkipIntro,
    personalization.mvSkipMidBreak,
    personalization.mvSkipOutro,
    mvPhase,
    mvPhaseTime,
    activeMidBreak,
    currentTime,
    duration,
    currentTrack?.duration,
    personalization.mvUiFadeInSec,
    personalization.mvUiFadeOutSec,
  ]);

  // Keep AudioEngine mix gains in sync when paused or outside normal playback;
  // during active normal playback, stepClock drives crossfade gains.
  useEffect(() => {
    if (isPlayingRef.current && mvPhaseRef.current === 'normal') {
      return;
    }
    audioEngine.setTheaterMixGains(
      mvTheaterVisual.songAudioGain,
      mvTheaterVisual.mvAudioGain,
      0.015
    );
  }, [mvTheaterVisual.songAudioGain, mvTheaterVisual.mvAudioGain]);

  const getExpectedMvTargetTime = useCallback((): number => {
    const mv = activeMvRef.current;
    if (!mv) return 0;
    if (mvPhaseRef.current !== 'normal') {
      return mvPhaseTimeRef.current;
    }
    const prefs = mvPrefsRef.current;
    const liveAudioT =
      audioEngine.element.src && Number.isFinite(audioEngine.element.currentTime)
        ? audioEngine.element.currentTime
        : 0;
    const willPlayIntro =
      prefs.mvBackgroundEnabled &&
      !prefs.mvSkipIntro &&
      !introDoneForPlayRef.current &&
      mv.timeline.introEnabled &&
      (mv.timeline.introEndSec || 0) > 0.5;
    if (willPlayIntro && liveAudioT < 0.25) {
      return 0;
    }
    return computeSyncedMvTime(
      liveAudioT,
      mv.timeline,
      completedBreakIdsRef.current,
      Boolean(prefs.mvSkipMidBreak)
    );
  }, []);

  const mvTargetTime = useMemo(() => {
    if (!activeMv) return 0;
    if (mvPhase !== 'normal') {
      return mvPhaseTime;
    }
    const willPlayIntro =
      personalization.mvBackgroundEnabled !== false &&
      !personalization.mvSkipIntro &&
      !introDoneForPlayRef.current &&
      activeMv.timeline.introEnabled &&
      (activeMv.timeline.introEndSec || 0) > 0.5;
    // Keep MV locked at 0:00 while waiting to play the intro so the post-intro frame never flashes
    if (willPlayIntro && currentTime < 0.25) {
      return 0;
    }
    return computeSyncedMvTime(
      currentTime,
      activeMv.timeline,
      completedBreakIdsRef.current,
      Boolean(personalization.mvSkipMidBreak)
    );
  }, [
    activeMv,
    mvPhase,
    mvPhaseTime,
    currentTime,
    personalization.mvBackgroundEnabled,
    personalization.mvSkipIntro,
    personalization.mvSkipMidBreak,
  ]);

  const mvVideoMuted = mvTheaterVisual.mvAudioGain <= 0.002;

  // Keep a mutable ref for BroadcastChannel snapshot publishing & command handling
  const snapshotSourceRef = useRef({
    currentTrack,
    activeMv,
    personalization,
    audioSettings,
    mvPhase,
    isPlaying,
    currentTime,
    effectiveDuration: duration > 0 ? duration : currentTrack?.duration || 0,
    mvTargetTime,
    mvVideoMuted,
    volume,
    muted,
    mvTheaterVisual,
  });
  snapshotSourceRef.current = {
    currentTrack,
    activeMv,
    personalization,
    audioSettings,
    mvPhase,
    isPlaying,
    currentTime,
    effectiveDuration: duration > 0 ? duration : currentTrack?.duration || 0,
    mvTargetTime,
    mvVideoMuted,
    volume,
    muted,
    mvTheaterVisual,
  };

  const remoteActionRef = useRef({
    skipMvPhase,
    togglePlayPause,
    playNext,
    playPrev,
    seekMvTimeline,
  });
  remoteActionRef.current = {
    skipMvPhase,
    togglePlayPause,
    playNext,
    playPrev,
    seekMvTimeline,
  };

  const publishMvSyncSnapshotRef = useRef<(() => void) | null>(null);

  const publishMvSyncSnapshot = useCallback(() => {
    const s = snapshotSourceRef.current;
    const livePhase = mvPhaseRef.current;
    const liveAudioTime =
      audioEngine.element.src && Number.isFinite(audioEngine.element.currentTime)
        ? audioEngine.element.currentTime
        : s.currentTime;
    const liveAudioDur =
      Number.isFinite(audioEngine.element.duration) && audioEngine.element.duration > 0
        ? audioEngine.element.duration
        : s.effectiveDuration;
    const liveMv = activeMvRef.current;
    const liveWillPlayIntro =
      !!liveMv &&
      s.personalization.mvBackgroundEnabled !== false &&
      !s.personalization.mvSkipIntro &&
      !introDoneForPlayRef.current &&
      liveMv.timeline.introEnabled &&
      (liveMv.timeline.introEndSec || 0) > 0.5;
    const liveMvTargetTime = !liveMv
      ? 0
      : livePhase !== 'normal'
      ? mvPhaseTimeRef.current
      : liveWillPlayIntro && liveAudioTime < 0.25
      ? 0
      : computeSyncedMvTime(
          liveAudioTime,
          liveMv.timeline,
          completedBreakIdsRef.current,
          Boolean(s.personalization.mvSkipMidBreak)
        );
    const liveVisual =
      liveMv && s.personalization.mvBackgroundEnabled !== false
        ? computeTheaterVisualState({
            phase: livePhase,
            mvPhaseTime: mvPhaseTimeRef.current,
            timeline: getEffectiveMvTimeline(liveMv.timeline, {
              mvSkipIntro: Boolean(s.personalization.mvSkipIntro),
              mvSkipMidBreak: Boolean(s.personalization.mvSkipMidBreak),
              mvSkipOutro: Boolean(s.personalization.mvSkipOutro),
            }),
            activeMidBreak: activeMidBreakRef.current,
            audioTime: liveAudioTime,
            audioDuration: liveAudioDur,
            mvDurationSec: liveMv.durationSec,
            completedBreakIds: completedBreakIdsRef.current,
            fadeInSec: s.personalization.mvUiFadeInSec ?? 1.0,
            fadeOutSec: s.personalization.mvUiFadeOutSec ?? 1.0,
            outroStartMvSec: outroStartMvSecRef.current,
            allowIntroTailCrossfade: allowIntroTailCrossfadeRef.current,
            skipAllMidBreaks: Boolean(s.personalization.mvSkipMidBreak),
          })
        : s.mvTheaterVisual;
    const liveMvMuted = liveVisual.mvAudioGain <= 0.002;

    const snap: MvSyncSnapshot = {
      trackId: s.currentTrack?.id || null,
      trackTitle: s.currentTrack?.title || '未选择曲目',
      trackArtist: s.currentTrack?.artist || '',
      mvId: liveMv?.id || null,
      mvTitle: liveMv?.title || '',
      mvSourceType: liveMv?.sourceType || 'local',
      mvExternalUrl: liveMv?.externalUrl,
      mvDurationSec: liveMv?.durationSec || 0,
      mvEnabled: s.personalization.mvBackgroundEnabled !== false,
      phase: livePhase,
      isPlaying: isPlayingRef.current,
      audioTime: liveAudioTime,
      audioDuration: liveAudioDur,
      mvTargetTime: liveMvTargetTime,
      mvPlaybackRate: 1,
      mvMuted: liveMvMuted,
      mvAudioGain: liveVisual.mvAudioGain,
      audioSettings: s.audioSettings,
      volume: s.volume,
      muted: s.muted,
      blurPx: 0,
      opacityPct: 100,
      uiOpacity: liveVisual.uiOpacity,
      isTheaterClarity: true,
      skipLabel: liveVisual.skipLabel,
      skipSubLabel: liveVisual.skipSubLabel,
      sentAt: Date.now(),
    };
    try {
      mvChannelRef.current?.postMessage({ type: 'SYNC_SNAPSHOT', payload: snap });
    } catch {
      // ignore closed channel
    }
    if (typeof window !== 'undefined' && standaloneWindowsRef.current.size > 0) {
      for (const win of Array.from(standaloneWindowsRef.current)) {
        try {
          if (win.closed) {
            standaloneWindowsRef.current.delete(win);
          } else {
            win.postMessage(
              { type: 'SYNC_SNAPSHOT', payload: snap },
              window.location.origin
            );
          }
        } catch {
          standaloneWindowsRef.current.delete(win);
        }
      }
    }
    if (
      standaloneWindowsRef.current.size > 0 ||
      standaloneHeartbeatAtRef.current > 0 ||
      !isPlayingRef.current
    ) {
      try {
        localStorage.setItem(MV_SYNC_STORAGE_KEY, JSON.stringify(snap));
      } catch {
        // ignore storage errors
      }
    }
  }, []);
  publishMvSyncSnapshotRef.current = publishMvSyncSnapshot;

  // BroadcastChannel + window.postMessage + localStorage bridge to Standalone MV Window (/?mvTheater=1)
  useEffect(() => {
    let channel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(MV_SYNC_CHANNEL_NAME);
      mvChannelRef.current = channel;
    }

    const sendBlobToTarget = async (
      mvId: string,
      replyWindow?: Window | null
    ) => {
      try {
        const rec =
          activeMvRef.current?.id === mvId && activeMvRef.current.videoBlob
            ? activeMvRef.current
            : await getMvRecordById(mvId);
        if (!rec) return;
        const msg: MvBlobResponseMessage = {
          type: 'MV_BLOB_RESPONSE',
          mvId,
          videoBlob: rec.videoBlob,
          externalUrl: rec.externalUrl,
          durationSec: rec.durationSec,
        };
        if (replyWindow && !replyWindow.closed) {
          replyWindow.postMessage(msg, window.location.origin);
        } else {
          for (const win of Array.from(standaloneWindowsRef.current)) {
            if (!win.closed) {
              win.postMessage(msg, window.location.origin);
            }
          }
        }
      } catch {
        // ignore blob relay error
      }
    };

    const handleCommand = (
      cmd: MvRemoteCommand,
      sourceWindow?: Window | null
    ) => {
      if (!cmd || !cmd.type) return;
      if (sourceWindow && !sourceWindow.closed) {
        standaloneWindowsRef.current.add(sourceWindow);
      }

      if (cmd.type === 'STANDALONE_HELLO' || cmd.type === 'STANDALONE_HEARTBEAT') {
        standaloneHeartbeatAtRef.current = Date.now();
        setStandaloneMvConnected(true);
        if (cmd.type === 'STANDALONE_HELLO') {
          publishMvSyncSnapshot();
        }
      } else if (cmd.type === 'STANDALONE_BYE') {
        if (sourceWindow) {
          standaloneWindowsRef.current.delete(sourceWindow);
        }
        standaloneHeartbeatAtRef.current = 0;
        setStandaloneMvConnected(false);
      } else if (cmd.type === 'REQUEST_SYNC') {
        publishMvSyncSnapshot();
      } else if (cmd.type === 'REQUEST_MV_BLOB') {
        void sendBlobToTarget(cmd.mvId, sourceWindow);
      } else if (cmd.type === 'SKIP_PHASE') {
        remoteActionRef.current.skipMvPhase();
      } else if (cmd.type === 'TOGGLE_PLAY') {
        remoteActionRef.current.togglePlayPause();
      } else if (cmd.type === 'NEXT_TRACK') {
        remoteActionRef.current.playNext(true);
      } else if (cmd.type === 'PREV_TRACK') {
        remoteActionRef.current.playPrev();
      } else if (cmd.type === 'SEEK_MV') {
        remoteActionRef.current.seekMvTimeline(cmd.mvTimeSec);
      } else if (cmd.type === 'MV_ENDED_IN_OUTRO') {
        if (mvPhaseRef.current === 'outro') {
          remoteActionRef.current.playNext(false);
        }
      }
    };

    if (channel) {
      channel.onmessage = (event) => {
        handleCommand(event.data as MvRemoteCommand);
      };
    }

    const onWindowMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as MvRemoteCommand | undefined;
      if (!data || typeof data !== 'object' || !('type' in data)) return;
      const srcWin =
        event.source && 'postMessage' in event.source
          ? (event.source as Window)
          : null;
      handleCommand(data, srcWin);
    };
    window.addEventListener('message', onWindowMessage);

    const onStorage = (e: StorageEvent) => {
      if (e.key === MV_CMD_STORAGE_KEY && e.newValue) {
        try {
          handleCommand(JSON.parse(e.newValue) as MvRemoteCommand);
        } catch {
          // ignore
        }
      }
    };
    window.addEventListener('storage', onStorage);

    const heartbeatWatch = window.setInterval(() => {
      if (
        standaloneHeartbeatAtRef.current > 0 &&
        Date.now() - standaloneHeartbeatAtRef.current > 6500
      ) {
        standaloneHeartbeatAtRef.current = 0;
        setStandaloneMvConnected(false);
      }
    }, 2500);

    publishMvSyncSnapshot();

    return () => {
      window.clearInterval(heartbeatWatch);
      window.removeEventListener('message', onWindowMessage);
      window.removeEventListener('storage', onStorage);
      if (channel) {
        channel.close();
      }
      mvChannelRef.current = null;
      standaloneWindowsRef.current.clear();
    };
  }, [publishMvSyncSnapshot]);

  // Publish immediately on important state changes and at 85ms cadence only when standalone MV window is connected
  useEffect(() => {
    publishMvSyncSnapshot();
    if (!standaloneMvConnected) return;
    const timer = window.setInterval(() => {
      publishMvSyncSnapshot();
    }, 85);
    return () => window.clearInterval(timer);
  }, [
    isPlaying,
    standaloneMvConnected,
    currentTrackId,
    activeMv,
    mvPhase,
    audioSettings,
    personalization.mvBackgroundEnabled,
    publishMvSyncSnapshot,
  ]);

  const playbackTimeValue = useMemo<PlaybackTimeContextValue>(
    () => ({
      currentTime,
      duration,
      mvPhaseTime,
      mvUiOpacity: mvTheaterVisual.uiOpacity,
      mvTheaterClarity: mvTheaterVisual.isTheaterClarity,
      mvVideoMuted,
      mvAudioGain: mvTheaterVisual.mvAudioGain,
      mvSkipLabel: mvTheaterVisual.skipLabel,
      mvSkipSubLabel: mvTheaterVisual.skipSubLabel,
      mvTargetTime,
      mvTransitionSeq: mvTransitionState.seq,
      mvTransitionKind: mvTransitionState.kind,
      seekJumpSeq: seekJumpState.seq,
      seekJumpDirection: seekJumpState.direction,
      seekJumpDeltaSec: seekJumpState.deltaSec,
      getExpectedMvTargetTime,
    }),
    [
      currentTime,
      duration,
      mvPhaseTime,
      mvTheaterVisual.uiOpacity,
      mvTheaterVisual.isTheaterClarity,
      mvVideoMuted,
      mvTheaterVisual.mvAudioGain,
      mvTheaterVisual.skipLabel,
      mvTheaterVisual.skipSubLabel,
      mvTargetTime,
      mvTransitionState.seq,
      mvTransitionState.kind,
      seekJumpState.seq,
      seekJumpState.direction,
      seekJumpState.deltaSec,
      getExpectedMvTargetTime,
    ]
  );

  const value = useMemo<MusicContextValue>(
    () => ({
      activePage,
      setActivePage,
      tracks,
      playlists,
      queueIds,
      currentTrack,
      isPlaying,
      volume,
      muted,
      shuffle,
      shufflePlayedIds,
      repeat,
      isQueueOpen,
      setIsQueueOpen,
      showLyricsInPlayer,
      setShowLyricsInPlayer,
      isFullscreen,
      isBrowserFullscreen,
      toggleFullscreen,
      exitFullscreen,
      enterBrowserFullscreen,
      exitBrowserFullscreen,
      toggleBrowserFullscreen,
      audioSettings,
      personalization,
      activePalette,
      isImporting,
      importProgress,
      toastMessage,
      showToast,
      playTrackById,
      togglePlayPause,
      playNext,
      playPrev,
      seekTo,
      setVolume,
      toggleMute,
      toggleShuffle,
      cycleRepeat,
      enqueueTrack,
      removeFromQueue,
      clearQueue,
      importLocalFiles,
      importRemoteMp3File,
      webSearchSeedQuery,
      openWebSongSearch,
      toggleFavorite,
      deleteTrack,
      updateTrackInfo,
      updateTrackCover,
      updateTrackCoverFromDataUrl,
      updateTrackLyrics,
      translateTrackLyrics,
      isTranslatingLyrics,
      updateLyricsOffset,
      loadDemoLibrary,
      resetLibrary,
      createPlaylist,
      renamePlaylist,
      deletePlaylist,
      addTrackToPlaylist,
      removeTrackFromPlaylist,
      playPlaylist,
      updateAudioSettings,
      resetAudioSettings,
      musicLabSettings,
      updateMusicLabSettings,
      resetMusicLabSettings,
      savedAudioPresets,
      activeAudioPresetId,
      saveNewAudioPreset,
      overwriteAudioPreset,
      applyAudioPreset,
      deleteAudioPreset,
      updatePersonalization,
      stemMetas,
      stemVersionMetas,
      currentTrackStemMeta,
      separationEngineMode,
      setSeparationEngineMode,
      refreshStemMetas,
      importTrackAndStemsToPlayer,
      activateStemVersion,
      pauseMainPlayer,
      removeTrackStems,
      reloadAllLibraryData,
      trackMvs,
      allMvCountByTrack,
      pendingMvTimelines,
      activeMv,
      activeMvVideoUrl,
      mvPhase,
      activeMidBreak,
      standaloneMvConnected,
      uploadTrackMvFile,
      bindTrackMvUrl,
      selectActiveTrackMv,
      updateTrackMvConfig,
      deleteTrackMv,
      refreshPendingMvTimelines,
      removePendingMvTimeline,
      skipMvPhase,
      restartTrackWithMvIntro,
      seekMvTimeline,
    }),
    [
      activePage,
      tracks,
      playlists,
      queueIds,
      currentTrack,
      isPlaying,
      volume,
      muted,
      shuffle,
      shufflePlayedIds,
      repeat,
      isQueueOpen,
      showLyricsInPlayer,
      isFullscreen,
      isBrowserFullscreen,
      toggleFullscreen,
      exitFullscreen,
      enterBrowserFullscreen,
      exitBrowserFullscreen,
      toggleBrowserFullscreen,
      audioSettings,
      personalization,
      activePalette,
      isImporting,
      importProgress,
      toastMessage,
      showToast,
      playTrackById,
      togglePlayPause,
      playNext,
      playPrev,
      seekTo,
      setVolume,
      toggleMute,
      toggleShuffle,
      cycleRepeat,
      enqueueTrack,
      removeFromQueue,
      clearQueue,
      importLocalFiles,
      importRemoteMp3File,
      webSearchSeedQuery,
      openWebSongSearch,
      toggleFavorite,
      deleteTrack,
      updateTrackInfo,
      updateTrackCover,
      updateTrackCoverFromDataUrl,
      updateTrackLyrics,
      translateTrackLyrics,
      isTranslatingLyrics,
      updateLyricsOffset,
      loadDemoLibrary,
      resetLibrary,
      createPlaylist,
      renamePlaylist,
      deletePlaylist,
      addTrackToPlaylist,
      removeTrackFromPlaylist,
      playPlaylist,
      updateAudioSettings,
      resetAudioSettings,
      musicLabSettings,
      updateMusicLabSettings,
      resetMusicLabSettings,
      savedAudioPresets,
      activeAudioPresetId,
      saveNewAudioPreset,
      overwriteAudioPreset,
      applyAudioPreset,
      deleteAudioPreset,
      updatePersonalization,
      stemMetas,
      stemVersionMetas,
      currentTrackStemMeta,
      separationEngineMode,
      refreshStemMetas,
      importTrackAndStemsToPlayer,
      activateStemVersion,
      pauseMainPlayer,
      removeTrackStems,
      reloadAllLibraryData,
      trackMvs,
      allMvCountByTrack,
      pendingMvTimelines,
      activeMv,
      activeMvVideoUrl,
      mvPhase,
      activeMidBreak,
      standaloneMvConnected,
      uploadTrackMvFile,
      bindTrackMvUrl,
      selectActiveTrackMv,
      updateTrackMvConfig,
      deleteTrackMv,
      refreshPendingMvTimelines,
      removePendingMvTimeline,
      skipMvPhase,
      restartTrackWithMvIntro,
      seekMvTimeline,
    ]
  );

  return (
    <MusicContext.Provider value={value}>
      <PlaybackTimeContext.Provider value={playbackTimeValue}>
        {children}
      </PlaybackTimeContext.Provider>
    </MusicContext.Provider>
  );
};

export function useMusic(): MusicContextValue {
  const ctx = useContext(MusicContext);
  if (!ctx) throw new Error('useMusic must be used within MusicProvider');
  return ctx;
}

export function usePlaybackTime(): PlaybackTimeContextValue {
  const ctx = useContext(PlaybackTimeContext);
  if (!ctx) throw new Error('usePlaybackTime must be used within MusicProvider');
  return ctx;
}
