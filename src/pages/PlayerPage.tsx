import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Download,
  FileMusic,
  Film,
  Heart,
  ListMusic,
  Loader2,
  Maximize2,
  Mic2,
  Minimize2,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  Repeat,
  Repeat1,
  Search,
  Shuffle,
  SkipBack,
  SkipForward,
  Sparkles,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  DEFAULT_MDX_MODEL_ID,
  MDX_MODEL_OPTIONS,
  normalizeBuiltInMdxModelId,
} from '../audio/mdxDsp';
import { TrackInfoEditModal } from '../components/TrackInfoEditModal';
import { TrackPackageExportModal } from '../components/export/TrackPackageExportModal';
import { VocalBackgroundControl } from '../components/audio/VocalBackgroundControl';
import { FullscreenThreeLineLyrics } from '../components/lyrics/FullscreenThreeLineLyrics';
import { LyricsEditorModal } from '../components/lyrics/LyricsEditorModal';
import { LyricsSearchModal } from '../components/lyrics/LyricsSearchModal';
import { LyricsView } from '../components/lyrics/LyricsView';
import { FullscreenCoverFluidStage } from '../components/visualizers/FullscreenCoverFluidStage';
import { LiquidWaveCanvas } from '../components/visualizers/LiquidWaveCanvas';
import { LiquidGlassButton } from '../components/ui/LiquidGlassButton';
import { useMusic, usePlaybackTime } from '../context/MusicContext';
import { useTaskCenter } from '../context/TaskCenterContext';
import type { BuiltInMdxModelId } from '../types/music';
import {
  formatBitrate,
  formatSampleRate,
  formatTime,
  resolveLiquidTypography,
} from '../utils/constants';

export const PlayerPage: React.FC = () => {
  const {
    currentTrack,
    isPlaying,
    volume,
    muted,
    shuffle,
    repeat,
    showLyricsInPlayer,
    isFullscreen,
    toggleFullscreen,
    exitFullscreen,
    setIsQueueOpen,
    setActivePage,
    activePalette,
    personalization,
    audioSettings,
    currentTrackStemMeta,
    updateAudioSettings,
    togglePlayPause,
    playNext,
    playPrev,
    seekTo,
    setVolume,
    toggleMute,
    toggleShuffle,
    cycleRepeat,
    toggleFavorite,
    updateTrackInfo,
    updateTrackCover,
    updateTrackLyrics,
    translateTrackLyrics,
    isTranslatingLyrics,
    updateLyricsOffset,
    showToast,
    activeMv,
    activeMvVideoUrl,
    mvPhase,
    standaloneMvConnected,
    skipMvPhase,
    seekMvTimeline,
    openWebSongSearch,
  } = useMusic();

  const liquidTypo = resolveLiquidTypography(personalization);
  const isLiquidLyricsActive =
    liquidTypo.enabled &&
    (liquidTypo.placementMode === 'all' || liquidTypo.targets.lyrics);

  const {
    currentTime,
    duration,
    mvPhaseTime,
    mvUiOpacity,
    mvVideoMuted,
    mvAudioGain,
    mvSkipLabel,
    mvSkipSubLabel,
    mvTargetTime,
    seekJumpSeq,
    seekJumpDirection,
  } = usePlaybackTime();

  const currentTrackId = currentTrack?.id;
  const handleChangeCover = useCallback(
    (file: File) => {
      if (currentTrackId) {
        void updateTrackCover(currentTrackId, file);
      }
    },
    [currentTrackId, updateTrackCover]
  );

  const [searchOpen, setSearchOpen] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [trackInfoEditOpen, setTrackInfoEditOpen] = useState(false);
  const [vocalMixerOpen, setVocalMixerOpen] = useState(false);
  const [showReSeparateInMixer, setShowReSeparateInMixer] = useState(false);
  const [mixerModelId, setMixerModelId] = useState<BuiltInMdxModelId>(() => {
    try {
      return normalizeBuiltInMdxModelId(localStorage.getItem('lumina_mdx_model_id'));
    } catch {
      return DEFAULT_MDX_MODEL_ID;
    }
  });
  const [exportModalOpen, setExportModalOpen] = useState(false);

  const {
    enqueueStemSeparationTask,
    getActiveStemTaskForTrack,
    getLatestStemTaskForTrack,
    pauseTask,
    resumeTask,
    cancelTask,
  } = useTaskCenter();

  const activeMixerStemTask = currentTrack
    ? getActiveStemTaskForTrack(currentTrack.id)
    : undefined;
  const latestMixerStemTask = currentTrack
    ? getLatestStemTaskForTrack(currentTrack.id)
    : undefined;
  const [showExitHint, setShowExitHint] = useState(false);
  const [showMvSkipOnTap, setShowMvSkipOnTap] = useState(false);
  const [scrubProgress, setScrubProgress] = useState<number | null>(null);
  const [scrubMvProgress, setScrubMvProgress] = useState<number | null>(null);
  const isPointerScrubbingRef = useRef(false);
  const lastCommittedSeekRef = useRef<{ t: number; at: number }>({ t: -1, at: 0 });
  const idleTimerRef = useRef<number | null>(null);
  const mvSkipTimerRef = useRef<number | null>(null);
  const fullscreenRootRef = useRef<HTMLDivElement | null>(null);
  const lastHandledSeekJumpSeqRef = useRef<number>(seekJumpSeq);
  const [seekJumpBurst, setSeekJumpBurst] = useState<number>(0);

  useEffect(() => {
    if (
      seekJumpSeq > 0 &&
      seekJumpSeq !== lastHandledSeekJumpSeqRef.current &&
      seekJumpDirection !== 'none' &&
      !personalization.reducedMotion
    ) {
      lastHandledSeekJumpSeqRef.current = seekJumpSeq;
      setSeekJumpBurst(seekJumpSeq);
      const timer = window.setTimeout(() => {
        setSeekJumpBurst((cur) => (cur === seekJumpSeq ? 0 : cur));
      }, 540);
      return () => window.clearTimeout(timer);
    }
    lastHandledSeekJumpSeqRef.current = seekJumpSeq;
  }, [seekJumpSeq, seekJumpDirection, personalization.reducedMotion]);

  const commitAudioSeek = useCallback(
    (val: number) => {
      const clamped = Math.max(0, Number.isFinite(val) ? val : 0);
      const now = performance.now();
      if (
        Math.abs(clamped - lastCommittedSeekRef.current.t) < 0.08 &&
        now - lastCommittedSeekRef.current.at < 250
      ) {
        return;
      }
      lastCommittedSeekRef.current = { t: clamped, at: now };
      seekTo(clamped);
    },
    [seekTo]
  );

  const handleScrubPointerDown = useCallback(() => {
    isPointerScrubbingRef.current = true;
  }, []);

  const handleScrubCommit = useCallback(
    (rawVal: string) => {
      const val = parseFloat(rawVal);
      isPointerScrubbingRef.current = false;
      setScrubProgress(null);
      if (Number.isFinite(val)) {
        commitAudioSeek(val);
      }
    },
    [commitAudioSeek]
  );

  const handleScrubChange = useCallback(
    (rawVal: string) => {
      const val = parseFloat(rawVal);
      if (!Number.isFinite(val)) return;
      setScrubProgress(val);
      // Commit immediately only when adjusted via keyboard (not during continuous pointer/touch drag)
      if (!isPointerScrubbingRef.current) {
        commitAudioSeek(val);
        setScrubProgress(null);
      }
    },
    [commitAudioSeek]
  );

  const handleMvScrubCommit = useCallback(
    (rawVal: string) => {
      const val = parseFloat(rawVal);
      isPointerScrubbingRef.current = false;
      setScrubMvProgress(null);
      if (Number.isFinite(val)) {
        seekMvTimeline(val);
      }
    },
    [seekMvTimeline]
  );

  const handleMvScrubChange = useCallback(
    (rawVal: string) => {
      const val = parseFloat(rawVal);
      if (!Number.isFinite(val)) return;
      setScrubMvProgress(val);
      if (!isPointerScrubbingRef.current) {
        seekMvTimeline(val);
        setScrubMvProgress(null);
      }
    },
    [seekMvTimeline]
  );
  const currentRgbRef = useRef<{
    primary: [number, number, number];
    secondary: [number, number, number];
  }>({
    primary: [...activePalette.rgbPrimary],
    secondary: [...activePalette.rgbSecondary],
  });

  // Hide tap-revealed skip button whenever leaving MV theater phase or fullscreen
  useEffect(() => {
    if (!isFullscreen || mvPhase === 'normal') {
      setShowMvSkipOnTap(false);
      if (mvSkipTimerRef.current) {
        window.clearTimeout(mvSkipTimerRef.current);
        mvSkipTimerRef.current = null;
      }
    }
  }, [isFullscreen, mvPhase]);

  // Reveal subtle exit affordance on interaction ONLY during normal music phase (never during MV-only playback)
  useEffect(() => {
    if (!isFullscreen || mvPhase !== 'normal') {
      setShowExitHint(false);
      if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
      return;
    }

    const revealTemporarily = () => {
      setShowExitHint(true);
      if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = window.setTimeout(() => {
        setShowExitHint(false);
      }, 2400);
    };

    window.addEventListener('pointermove', revealTemporarily, { passive: true });
    window.addEventListener('pointerdown', revealTemporarily, { passive: true });
    window.addEventListener('touchstart', revealTemporarily, { passive: true });

    return () => {
      if (idleTimerRef.current) window.clearTimeout(idleTimerRef.current);
      window.removeEventListener('pointermove', revealTemporarily);
      window.removeEventListener('pointerdown', revealTemporarily);
      window.removeEventListener('touchstart', revealTemporarily);
    };
  }, [isFullscreen, mvPhase]);

  // Smooth 1.4s RGB palette interpolation via CSS vars on fullscreen container
  useEffect(() => {
    const el = fullscreenRootRef.current;
    if (!isFullscreen || !el) return;

    const startPrimary: [number, number, number] = [...currentRgbRef.current.primary];
    const startSecondary: [number, number, number] = [
      ...currentRgbRef.current.secondary,
    ];
    const targetPrimary = activePalette.rgbPrimary;
    const targetSecondary = activePalette.rgbSecondary;

    const applyVars = (
      p: [number, number, number],
      s: [number, number, number]
    ) => {
      const pR = Math.round(p[0]);
      const pG = Math.round(p[1]);
      const pB = Math.round(p[2]);
      const sR = Math.round(s[0]);
      const sG = Math.round(s[1]);
      const sB = Math.round(s[2]);
      el.style.setProperty('--fs-primary', `rgb(${pR}, ${pG}, ${pB})`);
      el.style.setProperty('--fs-secondary', `rgb(${sR}, ${sG}, ${sB})`);
      el.style.setProperty('--fs-primary-rgb', `${pR}, ${pG}, ${pB}`);
      el.style.setProperty('--fs-secondary-rgb', `${sR}, ${sG}, ${sB}`);
    };

    const durationMs = 1400;
    const startTime = performance.now();
    let rafId = 0;

    const step = (now: number) => {
      const rawT = Math.min(1, (now - startTime) / durationMs);
      // Cubic ease-in-out
      const t =
        rawT < 0.5
          ? 4 * rawT * rawT * rawT
          : 1 - Math.pow(-2 * rawT + 2, 3) / 2;

      const curP: [number, number, number] = [
        startPrimary[0] + (targetPrimary[0] - startPrimary[0]) * t,
        startPrimary[1] + (targetPrimary[1] - startPrimary[1]) * t,
        startPrimary[2] + (targetPrimary[2] - startPrimary[2]) * t,
      ];
      const curS: [number, number, number] = [
        startSecondary[0] + (targetSecondary[0] - startSecondary[0]) * t,
        startSecondary[1] + (targetSecondary[1] - startSecondary[1]) * t,
        startSecondary[2] + (targetSecondary[2] - startSecondary[2]) * t,
      ];

      currentRgbRef.current = { primary: curP, secondary: curS };
      applyVars(curP, curS);

      if (rawT < 1) {
        rafId = requestAnimationFrame(step);
      }
    };

    applyVars(startPrimary, startSecondary);
    rafId = requestAnimationFrame(step);

    return () => cancelAnimationFrame(rafId);
  }, [isFullscreen, activePalette]);

  const handleImportLrc = async (file: File) => {
    if (!currentTrack) return;
    try {
      const text = await file.text();
      await updateTrackLyrics(currentTrack.id, text);
    } catch {
      showToast('读取 .lrc 歌词文件失败');
    }
  };

  const effectiveDuration = duration > 0 ? duration : currentTrack?.duration || 0;
  const displayTime = scrubProgress ?? currentTime;
  const progressPct =
    effectiveDuration > 0 ? Math.min(100, (displayTime / effectiveDuration) * 100) : 0;

  if (isFullscreen) {
    const triggerMvSkipOverlay = () => {
      if (mvPhase === 'normal' || !mvSkipLabel) return;
      setShowMvSkipOnTap(true);
      if (mvSkipTimerRef.current) window.clearTimeout(mvSkipTimerRef.current);
      mvSkipTimerRef.current = window.setTimeout(() => {
        setShowMvSkipOnTap(false);
      }, 3500);
    };

    return (
      <div
        ref={fullscreenRootRef}
        onClick={(e) => {
          if (mvPhase !== 'normal' && !(e.target as HTMLElement).closest('button, a, input')) {
            triggerMvSkipOverlay();
          }
        }}
        className="relative h-full w-full overflow-hidden"
      >

        {/* Top-Left Corner Skip Intro / Mid-Break / Outro Button (iOS 27 Liquid Glass) */}
        {mvPhase !== 'normal' && mvSkipLabel && showMvSkipOnTap && (
          <div className="fixed top-5 left-5 z-40 flex items-center">
            <LiquidGlassButton
              size="lg"
              texture={personalization.liquidButtonTexture || 'crystal'}
              tint={personalization.liquidButtonTint || 'cover'}
              motion={personalization.liquidButtonMotion || 'jelly'}
              onClick={() => {
                setShowMvSkipOnTap(false);
                skipMvPhase();
              }}
            >
              <SkipForward className="w-4 h-4 shrink-0" />
              <span>{mvSkipLabel}</span>
            </LiquidGlassButton>
          </div>
        )}

        {/* Transient top-right Exit Fullscreen button (iOS 27 Liquid Glass) — visible in normal & intro (前瞻) phases */}
        {(mvPhase === 'normal' || mvPhase === 'intro') && (
          <div
            className={`fixed top-5 right-5 z-40 flex items-center transition-opacity duration-300 ${
              showExitHint || (mvPhase === 'intro' && showMvSkipOnTap)
                ? 'opacity-100'
                : 'opacity-0 pointer-events-none'
            }`}
          >
            <LiquidGlassButton
              size="lg"
              texture={personalization.liquidButtonTexture || 'crystal'}
              tint={personalization.liquidButtonTint || 'cover'}
              motion={personalization.liquidButtonMotion || 'jelly'}
              onClick={exitFullscreen}
              aria-label="退出全屏"
              title="退出全屏 (ESC)"
            >
              <Minimize2 className="w-4 h-4 shrink-0" />
              <span>退出全屏</span>
            </LiquidGlassButton>
          </div>
        )}

        {/* Strict 50 / 50 Left-Right Split Layout (fades smoothly out during Intro/Mid-Break/Outro) */}
        <div
          className="relative z-20 h-full w-full grid grid-cols-1 grid-rows-[auto_minmax(0,1fr)] md:grid-rows-1 md:grid-cols-2"
          style={{
            opacity: mvUiOpacity,
            transition: 'opacity 180ms cubic-bezier(0.22, 1, 0.36, 1)',
            willChange: 'opacity',
            pointerEvents: mvUiOpacity < 0.15 ? 'none' : 'auto',
          }}
        >
          {/* LEFT HALF: Upper Stationary Square Cover + Title & Artist, Lower Progress Bar & Transport Buttons */}
          <section className="relative h-full min-h-0 flex flex-col items-center justify-between px-6 sm:px-10 lg:px-14 py-4 sm:py-7 lg:py-10">
            {/* Upper area: Plain stationary album cover */}
            <div className="flex-1 min-h-0 w-full flex flex-col items-center justify-center">
              <FullscreenCoverFluidStage
                coverUrl={currentTrack?.coverDataUrl}
                title={currentTrack?.title || 'LUMINA MUSIC'}
                trackId={currentTrack?.id}
                seekJumpSeq={seekJumpSeq}
                seekJumpDirection={seekJumpDirection}
                reducedMotion={Boolean(personalization.reducedMotion)}
              />

              {/* Song Name & Artist right below Square Album Cover */}
              <div className="w-full max-w-[390px] text-center pt-3 px-2 shrink-0 drop-shadow-[0_2px_10px_rgba(0,0,0,0.85)]">
                <h2
                  data-lg-target="title"
                  className="lumina-lg-title-main font-display text-lg sm:text-xl font-semibold text-white truncate"
                >
                  {currentTrack ? currentTrack.title : 'LUMINA MUSIC'}
                </h2>
                <p
                  data-lg-target="title-sub"
                  className="lumina-lg-title-sub text-xs sm:text-sm text-white/80 truncate mt-0.5"
                >
                  {currentTrack ? currentTrack.artist : '等待播放曲目'}
                </p>
              </div>
            </div>

            {/* Lower area of left half: Progress bar + [Prev | Play/Pause | Next] */}
            <div className="w-full max-w-[390px] shrink-0 pt-3 pb-1 sm:pb-2 space-y-5">
              <div className="w-full">
                <div className="relative flex items-center h-7">
                  <div className="absolute left-0 right-0 h-1.5 rounded-full bg-white/15 pointer-events-none" />
                  <div
                    className={`absolute left-0 h-1.5 rounded-full pointer-events-none ${
                      seekJumpBurst && scrubProgress === null
                        ? 'transition-[width] duration-[460ms] ease-[cubic-bezier(0.22,1.25,0.36,1)]'
                        : ''
                    }`}
                    style={{
                      width: `${progressPct}%`,
                      background:
                        'linear-gradient(90deg, var(--fs-primary, #e8437f), var(--fs-secondary, #8b3dff))',
                      boxShadow:
                        seekJumpBurst && scrubProgress === null
                          ? '0 0 18px rgba(var(--fs-primary-rgb, 232, 67, 127), 0.9)'
                          : '0 0 12px rgba(var(--fs-primary-rgb, 232, 67, 127), 0.58)',
                    }}
                  >
                    {seekJumpBurst > 0 && scrubProgress === null && (
                      <span
                        key={`fs-comet-${seekJumpBurst}`}
                        aria-hidden="true"
                        className="absolute right-0 top-1/2 w-8 h-3 rounded-full pointer-events-none lumina-seek-jump-comet"
                        style={{
                          background:
                            'radial-gradient(circle, rgba(255,255,255,0.95) 0%, rgba(var(--fs-primary-rgb, 232, 67, 127), 0.55) 55%, transparent 100%)',
                        }}
                      />
                    )}
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={effectiveDuration || 100}
                    step={0.1}
                    value={Math.min(displayTime, effectiveDuration || 100)}
                    disabled={!currentTrack}
                    onPointerDown={handleScrubPointerDown}
                    onTouchStart={handleScrubPointerDown}
                    onChange={(e) => handleScrubChange(e.target.value)}
                    onPointerUp={(e) => handleScrubCommit(e.currentTarget.value)}
                    onPointerCancel={(e) => handleScrubCommit(e.currentTarget.value)}
                    onTouchEnd={(e) => handleScrubCommit(e.currentTarget.value)}
                    aria-label="播放进度"
                    className="lumina-range w-full relative z-10"
                  />
                </div>
                <div className="flex justify-between text-[11px] text-white/55 font-mono-tabular mt-1">
                  <span>{formatTime(displayTime)}</span>
                  <span>{formatTime(effectiveDuration)}</span>
                </div>
              </div>

              <div className="flex items-center justify-center gap-8 sm:gap-10">
                <button
                  type="button"
                  onClick={playPrev}
                  title="上一首"
                  aria-label="上一首"
                  className="min-w-[48px] min-h-[48px] flex items-center justify-center rounded-full text-white/80 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                >
                  <SkipBack className="w-6 h-6" fill="currentColor" />
                </button>

                <button
                  type="button"
                  onClick={togglePlayPause}
                  title={isPlaying ? '暂停' : '播放'}
                  aria-label={isPlaying ? '暂停' : '播放'}
                  className="min-w-[48px] min-h-[48px] flex items-center justify-center rounded-full text-white hover:bg-white/10 transition-colors cursor-pointer"
                >
                  {isPlaying ? (
                    <Pause className="w-6 h-6" fill="currentColor" />
                  ) : (
                    <Play className="w-6 h-6 ml-0.5" fill="currentColor" />
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => playNext(true)}
                  title="下一首"
                  aria-label="下一首"
                  className="min-w-[48px] min-h-[48px] flex items-center justify-center rounded-full text-white/80 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                >
                  <SkipForward className="w-6 h-6" fill="currentColor" />
                </button>
              </div>
            </div>
          </section>

          {/* RIGHT HALF: Vertically Centered 3-Line Real-Time Synced Lyrics */}
          <section className="relative h-full min-h-0 min-w-0 flex items-center justify-center px-6 sm:px-10 lg:px-14 py-6 sm:py-10">
            <FullscreenThreeLineLyrics
              lyricsRaw={currentTrack?.lyricsRaw}
              currentTime={currentTime}
              offsetMs={currentTrack?.lyricsOffsetMs || 0}
              liquidGlassActive={isLiquidLyricsActive}
              jumpStyle={personalization.lyricJumpStyle || 'silk'}
              reducedMotion={Boolean(personalization.reducedMotion)}
            />
          </section>
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex flex-col h-full w-full overflow-hidden">
      {/* Top-Left Skip Phase Pill/Button when MV Theater Intro/Mid-Break/Outro is running while not fullscreen */}
      {mvSkipLabel && (
        <div className="fixed top-4 left-4 md:left-24 lg:left-64 z-40">
          <button
            type="button"
            onClick={skipMvPhase}
            className="min-h-[42px] px-4 py-2 rounded-2xl bg-black/75 hover:bg-black/90 backdrop-blur-xl border border-white/25 text-xs sm:text-sm font-semibold text-white shadow-2xl flex items-center gap-2 cursor-pointer"
          >
            <SkipForward className="w-4 h-4" />
            <span>{mvSkipLabel}</span>
            {mvSkipSubLabel && (
              <span className="text-xs font-normal text-white/65">
                · {mvSkipSubLabel}
              </span>
            )}
          </button>
        </div>
      )}

      {/* Main dual-column workspace */}
      <div
        className={`relative z-10 flex-1 min-h-0 w-full mx-auto grid items-center ${
          showLyricsInPlayer
            ? 'px-4 sm:px-6 lg:px-10 pt-2 sm:pt-3 pb-20 sm:pb-24 grid-cols-1 md:grid-cols-12 gap-6 lg:gap-10'
            : 'max-w-2xl px-4 sm:px-6 lg:px-10 pt-2 sm:pt-3 pb-20 sm:pb-24 grid-cols-1 gap-6 lg:gap-10'
        }`}
      >
        {/* Left Column: Vinyl Stage + Track Info + Transport Controls */}
        <section
          className={`relative flex flex-col items-center justify-center min-h-0 ${
            showLyricsInPlayer ? 'md:col-span-6 lg:col-span-5' : 'w-full'
          }`}
        >
          {/* Stationary rounded-rectangle album cover matching fullscreen playback */}
          <FullscreenCoverFluidStage
            coverUrl={currentTrack?.coverDataUrl}
            title={currentTrack?.title || 'LUMINA MUSIC'}
            trackId={currentTrack?.id}
            seekJumpSeq={seekJumpSeq}
            seekJumpDirection={seekJumpDirection}
            reducedMotion={Boolean(personalization.reducedMotion)}
            onChangeCover={currentTrack ? handleChangeCover : undefined}
          />

          {/* Track Identity & Genuine Technical Metadata */}
          <div className="w-full text-center px-2 max-w-md mt-2 space-y-1.5">
            <div className="flex items-center justify-center gap-2">
              <h1
                data-lg-target="title"
                className="lumina-lg-title-main font-display font-semibold text-white truncate max-w-full text-xl sm:text-2xl lg:text-[26px]"
              >
                {currentTrack ? currentTrack.title : '暂无播放曲目'}
              </h1>
              {currentTrack && (
                <button
                  type="button"
                  onClick={() => setTrackInfoEditOpen(true)}
                  title="修改文件名（歌曲名称与人物）"
                  aria-label="修改文件名（歌曲名称与人物）"
                  className="p-1.5 rounded-lg text-white/45 hover:text-white hover:bg-white/10 transition-colors cursor-pointer shrink-0"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <p
              data-lg-target="title-sub"
              className="lumina-lg-title-sub truncate text-sm text-white/70"
            >
              {currentTrack
                ? `${currentTrack.artist} · ${currentTrack.album}`
                : '前往「我的音乐」导入本地音频文件'}
            </p>

            {currentTrack && (
              <p className="text-xs text-white/45 font-mono-tabular truncate">
                {currentTrack.format}
                {currentTrack.sampleRate
                  ? ` · ${formatSampleRate(currentTrack.sampleRate)}`
                  : ''}
                {currentTrack.bitsPerSample ? ` · ${currentTrack.bitsPerSample}-bit` : ''}
                {currentTrack.bitrate ? ` · ${formatBitrate(currentTrack.bitrate)}` : ''}
              </p>
            )}
          </div>

            {/* Control Deck */}
          <div className="w-full max-w-md mt-4 px-2">
            {/* Progress Scrubber (or MV Theater Phase Scrubber when active) */}
            {mvPhase !== 'normal' && activeMv ? (
              <div className="w-full">
                <div className="relative flex items-center h-7">
                  <div className="absolute left-0 right-0 h-1.5 rounded-full bg-white/15 pointer-events-none" />
                  <div
                    className="absolute left-0 h-1.5 rounded-full pointer-events-none"
                    style={{
                      width: `${
                        (activeMv.durationSec || 1) > 0
                          ? Math.min(
                              100,
                              ((scrubMvProgress ?? mvPhaseTime) /
                                Math.max(1, activeMv.durationSec || 1)) *
                                100
                            )
                          : 0
                      }%`,
                      background: `linear-gradient(90deg, ${activePalette.primary}, ${activePalette.secondary})`,
                    }}
                  />
                  <input
                    type="range"
                    min={0}
                    max={Math.max(1, activeMv.durationSec || 100)}
                    step={0.1}
                    value={Math.min(
                      scrubMvProgress ?? mvPhaseTime,
                      Math.max(1, activeMv.durationSec || 100)
                    )}
                    onPointerDown={handleScrubPointerDown}
                    onTouchStart={handleScrubPointerDown}
                    onChange={(e) => handleMvScrubChange(e.target.value)}
                    onPointerUp={(e) => handleMvScrubCommit(e.currentTarget.value)}
                    onPointerCancel={(e) => handleMvScrubCommit(e.currentTarget.value)}
                    onTouchEnd={(e) => handleMvScrubCommit(e.currentTarget.value)}
                    aria-label="MV 剧情进度条"
                    className="lumina-range w-full relative z-10"
                  />
                </div>
                <div className="flex justify-between text-[11px] text-white/65 font-mono-tabular mt-1">
                  <span>MV {formatTime(scrubMvProgress ?? mvPhaseTime)}</span>
                  <span>{formatTime(activeMv.durationSec || 0)}</span>
                </div>
              </div>
            ) : (
              <div className="w-full">
                <div className="relative flex items-center h-7">
                  <div className="absolute left-0 right-0 h-1.5 rounded-full bg-white/15 pointer-events-none" />
                  <div
                    className={`absolute left-0 h-1.5 rounded-full pointer-events-none ${
                      seekJumpBurst && scrubProgress === null
                        ? 'transition-[width] duration-[460ms] ease-[cubic-bezier(0.22,1.25,0.36,1)]'
                        : ''
                    }`}
                    style={{
                      width: `${progressPct}%`,
                      background: `linear-gradient(90deg, ${activePalette.primary}, ${activePalette.secondary})`,
                      boxShadow:
                        seekJumpBurst && scrubProgress === null
                          ? `0 0 18px ${activePalette.primary}d9`
                          : undefined,
                    }}
                  >
                    {seekJumpBurst > 0 && scrubProgress === null && (
                      <span
                        key={`main-comet-${seekJumpBurst}`}
                        aria-hidden="true"
                        className="absolute right-0 top-1/2 w-8 h-3 rounded-full pointer-events-none lumina-seek-jump-comet"
                        style={{
                          background: `radial-gradient(circle, rgba(255,255,255,0.95) 0%, ${activePalette.primary}99 55%, transparent 100%)`,
                        }}
                      />
                    )}
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={effectiveDuration || 100}
                    step={0.1}
                    value={Math.min(displayTime, effectiveDuration || 100)}
                    disabled={!currentTrack}
                    onPointerDown={handleScrubPointerDown}
                    onTouchStart={handleScrubPointerDown}
                    onChange={(e) => handleScrubChange(e.target.value)}
                    onPointerUp={(e) => handleScrubCommit(e.currentTarget.value)}
                    onPointerCancel={(e) => handleScrubCommit(e.currentTarget.value)}
                    onTouchEnd={(e) => handleScrubCommit(e.currentTarget.value)}
                    aria-label="播放进度"
                    className="lumina-range w-full relative z-10"
                  />
                </div>
                <div className="flex justify-between text-[11px] text-white/55 font-mono-tabular mt-1">
                  <span>{formatTime(displayTime)}</span>
                  <span>{formatTime(effectiveDuration)}</span>
                </div>
              </div>
            )}

            {/* Primary Transport Controls */}
            <div className="w-full mt-2 flex items-center justify-between">
              <button
                type="button"
                onClick={toggleShuffle}
                title={
                  shuffle
                    ? '不重复随机已开启（整队列播完前不重复）'
                    : '开启不重复随机播放'
                }
                aria-label="随机播放"
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full transition-colors cursor-pointer hover:bg-white/8"
                style={{ color: shuffle ? activePalette.primary : 'rgba(255,255,255,0.6)' }}
              >
                <Shuffle className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
              </button>

              <button
                type="button"
                onClick={playPrev}
                title="上一首"
                aria-label="上一首"
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full text-white/85 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
              >
                <SkipBack className="w-5 h-5 sm:w-6 sm:h-6" fill="currentColor" />
              </button>

              <button
                type="button"
                onClick={togglePlayPause}
                title={isPlaying ? '暂停' : '播放'}
                aria-label={isPlaying ? '暂停' : '播放'}
                className="rounded-full flex items-center justify-center text-white shadow-xl transition-transform active:scale-95 hover:scale-105 cursor-pointer w-14 h-14 sm:w-16 sm:h-16"
                style={{
                  background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
                  boxShadow: `0 12px 34px ${activePalette.primary}75`,
                }}
              >
                {isPlaying ? (
                  <Pause className="w-6 h-6 sm:w-7 sm:h-7" fill="currentColor" />
                ) : (
                  <Play className="w-6 h-6 sm:w-7 sm:h-7 ml-0.5" fill="currentColor" />
                )}
              </button>

              <button
                type="button"
                onClick={() => playNext(true)}
                title="下一首"
                aria-label="下一首"
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full text-white/85 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
              >
                <SkipForward className="w-5 h-5 sm:w-6 sm:h-6" fill="currentColor" />
              </button>

              <button
                type="button"
                onClick={cycleRepeat}
                title={
                  repeat === 'one'
                    ? '单曲循环'
                    : repeat === 'all'
                    ? '列表循环'
                    : '顺序播放'
                }
                aria-label="循环模式"
                className="min-w-[44px] min-h-[44px] flex items-center justify-center rounded-full transition-colors cursor-pointer hover:bg-white/8"
                style={{
                  color: repeat !== 'off' ? activePalette.primary : 'rgba(255,255,255,0.6)',
                }}
              >
                {repeat === 'one' ? (
                  <Repeat1 className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
                ) : (
                  <Repeat className="w-4 h-4 sm:w-[18px] sm:h-[18px]" />
                )}
              </button>
            </div>

            {/* Secondary Action Strip: Volume + Favorite + Queue + Lyrics + Fullscreen */}
            <div className="w-full mt-2 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-1 max-w-[165px]">
                <button
                  type="button"
                  onClick={toggleMute}
                  aria-label={muted ? '取消静音' : '静音'}
                  className="min-w-[36px] min-h-[36px] flex items-center justify-center text-white/65 hover:text-white transition-colors cursor-pointer"
                >
                  {muted || volume === 0 ? (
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
                  value={muted ? 0 : volume}
                  onChange={(e) => setVolume(parseFloat(e.target.value))}
                  aria-label="音量"
                  className="lumina-range w-full"
                />
              </div>

              <div className="flex items-center gap-1">
                {!currentTrack && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => openWebSongSearch('')}
                      className="px-3 py-1.5 rounded-xl text-xs font-medium text-white flex items-center gap-1.5 cursor-pointer"
                      style={{
                        background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
                      }}
                    >
                      <Search className="w-3.5 h-3.5" />
                      全网搜歌
                    </button>
                    <button
                      type="button"
                      onClick={() => setActivePage('library')}
                      className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/15 text-xs text-white flex items-center gap-1.5 cursor-pointer"
                    >
                      <FileMusic className="w-3.5 h-3.5" />
                      导入歌曲
                    </button>
                  </div>
                )}

                {currentTrack && (
                  <button
                    type="button"
                    onClick={() => toggleFavorite(currentTrack.id)}
                    title={currentTrack.favorite ? '取消收藏' : '收藏歌曲'}
                    aria-label="收藏歌曲"
                    className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl hover:bg-white/10 transition-colors cursor-pointer"
                    style={{
                      color: currentTrack.favorite
                        ? activePalette.primary
                        : 'rgba(255,255,255,0.65)',
                    }}
                  >
                    <Heart
                      className="w-[18px] h-[18px]"
                      fill={currentTrack.favorite ? 'currentColor' : 'none'}
                    />
                  </button>
                )}

                  <>
                    <button
                      type="button"
                      disabled={!currentTrack}
                      onClick={() => {
                        if (currentTrack) setSearchOpen(true);
                      }}
                      title="搜索歌词"
                      aria-label="搜索歌词"
                      className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl text-white/65 hover:text-white hover:bg-white/10 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <Search className="w-[18px] h-[18px]" />
                    </button>

                    <button
                      type="button"
                      onClick={() => setVocalMixerOpen((v) => !v)}
                      title="人声与伴奏独立调节"
                      aria-label="人声与伴奏独立调节"
                      className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl hover:bg-white/10 transition-colors cursor-pointer"
                      style={{
                        color:
                          vocalMixerOpen ||
                          (audioSettings.stemModeActive && currentTrackStemMeta) ||
                          audioSettings.vocalAccompanimentBalance !== 0
                            ? activePalette.primary
                            : 'rgba(255,255,255,0.65)',
                      }}
                    >
                      <Mic2 className="w-[18px] h-[18px]" />
                    </button>

                    <button
                      type="button"
                      onClick={() => setIsQueueOpen(true)}
                      title="播放队列"
                      aria-label="打开播放队列"
                      className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl text-white/65 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                    >
                      <ListMusic className="w-[18px] h-[18px]" />
                    </button>

                    <button
                      type="button"
                      onClick={() => setActivePage('mv')}
                      title="MV 剧场与独立网页播放"
                      aria-label="MV 剧场"
                      className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl hover:bg-white/10 transition-colors cursor-pointer"
                      style={{
                        color: activeMv
                          ? activePalette.primary
                          : 'rgba(255,255,255,0.65)',
                      }}
                    >
                      <Film className="w-[18px] h-[18px]" />
                    </button>

                    {currentTrack && (
                      <button
                        type="button"
                        onClick={() => setActivePage('karaoke')}
                        title="开启 K 歌模式（实时音准条与逐句打分）"
                        aria-label="K 歌"
                        className="min-h-[40px] px-3 rounded-xl bg-white/10 hover:bg-white/18 border border-white/14 text-xs font-semibold text-white flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 whitespace-nowrap"
                      >
                        <Mic2 className="w-3.5 h-3.5" style={{ color: activePalette.primary }} />
                        <span>K 歌</span>
                      </button>
                    )}

                    {currentTrack && (
                      <button
                        type="button"
                        onClick={() => setExportModalOpen(true)}
                        title="下载同款效果视频"
                        aria-label="下载同款效果视频"
                        className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl text-white/75 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                      >
                        <Download className="w-[18px] h-[18px]" />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={toggleFullscreen}
                      title="全屏展示"
                      aria-label="全屏展示"
                      className="min-w-[40px] min-h-[40px] flex items-center justify-center rounded-xl text-white/65 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                    >
                      <Maximize2 className="w-[18px] h-[18px]" />
                    </button>
                  </>
              </div>
            </div>
          </div>

          {/* Floating Vocal / Instrumental Quick Mixer Panel */}
          {vocalMixerOpen && (
            <div className="absolute bottom-14 left-1/2 -translate-x-1/2 z-30 w-full max-w-md p-4 rounded-2xl bg-[#190610]/94 backdrop-blur-lg border border-white/18 shadow-2xl space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <span className="text-xs font-semibold text-white block">
                    {currentTrackStemMeta
                      ? 'AI 人声与伴奏 / 背景分离调节'
                      : 'AI 人声与伴奏分离'}
                  </span>
                  {currentTrackStemMeta?.modelName && (
                    <span className="text-[10px] text-fuchsia-200/75 truncate block">
                      当前模型：{currentTrackStemMeta.modelName}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {currentTrackStemMeta && (
                    <button
                      type="button"
                      onClick={() => setShowReSeparateInMixer((v) => !v)}
                      className="px-2 py-1 rounded-lg bg-white/8 hover:bg-white/15 border border-white/12 text-[11px] text-white/80 flex items-center gap-1 cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>{showReSeparateInMixer ? '返回调节' : '换模型重分'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setVocalMixerOpen(false);
                      setShowReSeparateInMixer(false);
                    }}
                    aria-label="关闭人声与伴奏调节"
                    className="p-1 rounded-lg text-white/60 hover:text-white hover:bg-white/10 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {currentTrackStemMeta && !showReSeparateInMixer ? (
                <div className="space-y-3">
                  {/* 4 Quick Audio Routing Modes */}
                  <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-black/40 border border-white/10">
                    <button
                      type="button"
                      onClick={() => updateAudioSettings({ stemModeActive: false })}
                      className={`py-1.5 px-1 rounded-lg text-[11px] font-medium cursor-pointer transition-colors ${
                        !audioSettings.stemModeActive
                          ? 'bg-white/16 text-white'
                          : 'text-white/60 hover:text-white'
                      }`}
                    >
                      原始音频
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateAudioSettings({
                          stemModeActive: true,
                          vocalGain: 100,
                          vocalMuted: false,
                          instrumentalGain: 100,
                          instrumentalMuted: false,
                        })
                      }
                      className={`py-1.5 px-1 rounded-lg text-[11px] font-medium cursor-pointer transition-colors ${
                        audioSettings.stemModeActive &&
                        !audioSettings.vocalMuted &&
                        !audioSettings.instrumentalMuted &&
                        audioSettings.vocalGain > 0 &&
                        audioSettings.instrumentalGain > 0
                          ? 'bg-gradient-to-r from-fuchsia-500/80 to-indigo-500/80 text-white'
                          : 'text-white/60 hover:text-white'
                      }`}
                    >
                      AI 混合
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateAudioSettings({
                          stemModeActive: true,
                          vocalGain: 100,
                          vocalMuted: false,
                          instrumentalGain: 0,
                          instrumentalMuted: false,
                        })
                      }
                      className={`py-1.5 px-1 rounded-lg text-[11px] font-medium cursor-pointer transition-colors ${
                        audioSettings.stemModeActive &&
                        !audioSettings.vocalMuted &&
                        audioSettings.vocalGain > 0 &&
                        (audioSettings.instrumentalMuted || audioSettings.instrumentalGain === 0)
                          ? 'bg-fuchsia-500/75 text-white'
                          : 'text-white/60 hover:text-white'
                      }`}
                    >
                      纯人声
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateAudioSettings({
                          stemModeActive: true,
                          vocalGain: 0,
                          vocalMuted: false,
                          instrumentalGain: 100,
                          instrumentalMuted: false,
                        })
                      }
                      className={`py-1.5 px-1 rounded-lg text-[11px] font-medium cursor-pointer transition-colors ${
                        audioSettings.stemModeActive &&
                        !audioSettings.instrumentalMuted &&
                        audioSettings.instrumentalGain > 0 &&
                        (audioSettings.vocalMuted || audioSettings.vocalGain === 0)
                          ? 'bg-indigo-500/75 text-white'
                          : 'text-white/60 hover:text-white'
                      }`}
                    >
                      纯伴奏
                    </button>
                  </div>

                  <div>
                    <div className="flex justify-between items-center text-xs mb-1">
                      <button
                        type="button"
                        onClick={() =>
                          updateAudioSettings({
                            stemModeActive: true,
                            vocalMuted: !audioSettings.vocalMuted,
                          })
                        }
                        className="flex items-center gap-1.5 text-fuchsia-200 hover:text-white cursor-pointer"
                      >
                        {audioSettings.vocalMuted || audioSettings.vocalGain === 0 ? (
                          <VolumeX className="w-3.5 h-3.5 text-white/50" />
                        ) : (
                          <Volume2 className="w-3.5 h-3.5" />
                        )}
                        <span>Vocal · 人声</span>
                      </button>
                      <span className="font-mono-tabular text-white">
                        {audioSettings.vocalMuted ? '0% (静音)' : `${audioSettings.vocalGain}%`}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={200}
                      value={audioSettings.vocalMuted ? 0 : audioSettings.vocalGain}
                      onChange={(e) =>
                        updateAudioSettings({
                          stemModeActive: true,
                          vocalGain: Number(e.target.value),
                          vocalMuted: false,
                        })
                      }
                      aria-label="快捷人声音量"
                      className="lumina-range w-full"
                    />
                  </div>

                  <div>
                    <div className="flex justify-between items-center text-xs mb-1">
                      <button
                        type="button"
                        onClick={() =>
                          updateAudioSettings({
                            stemModeActive: true,
                            instrumentalMuted: !audioSettings.instrumentalMuted,
                          })
                        }
                        className="flex items-center gap-1.5 text-indigo-200 hover:text-white cursor-pointer"
                      >
                        {audioSettings.instrumentalMuted || audioSettings.instrumentalGain === 0 ? (
                          <VolumeX className="w-3.5 h-3.5 text-white/50" />
                        ) : (
                          <Volume2 className="w-3.5 h-3.5" />
                        )}
                        <span>Instrumental · 伴奏 / 背景节拍</span>
                      </button>
                      <span className="font-mono-tabular text-white">
                        {audioSettings.instrumentalMuted
                          ? '0% (静音)'
                          : `${audioSettings.instrumentalGain}%`}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={200}
                      value={
                        audioSettings.instrumentalMuted
                          ? 0
                          : audioSettings.instrumentalGain
                      }
                      onChange={(e) =>
                        updateAudioSettings({
                          stemModeActive: true,
                          instrumentalGain: Number(e.target.value),
                          instrumentalMuted: false,
                        })
                      }
                      aria-label="快捷伴奏音量"
                      className="lumina-range w-full"
                    />
                  </div>

                  {activeMixerStemTask && (
                    <div className="rounded-xl bg-white/6 border border-white/12 p-2.5 space-y-1.5 text-[11px]">
                      <div className="flex justify-between text-fuchsia-200">
                        <span className="truncate">{activeMixerStemTask.stageLabel}</span>
                        <span className="font-mono-tabular shrink-0 ml-2">
                          {activeMixerStemTask.progress}%
                        </span>
                      </div>
                      <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{
                            width: `${Math.max(4, activeMixerStemTask.progress)}%`,
                            background: 'linear-gradient(90deg, #e8437f, #8b5cf6)',
                          }}
                        />
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {/* Direct AI Separation Launcher */}
                  <div className="rounded-xl bg-white/[0.045] border border-white/12 p-3 space-y-2.5">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="text-white/85 font-medium flex items-center gap-1.5">
                        <Sparkles className="w-3.5 h-3.5 text-fuchsia-300" />
                        <span>AI 神经网络分离人声与伴奏</span>
                      </span>
                    </div>

                    <select
                      value={mixerModelId}
                      onChange={(e) => {
                        const nextId = normalizeBuiltInMdxModelId(e.target.value);
                        setMixerModelId(nextId);
                        try {
                          localStorage.setItem('lumina_mdx_model_id', nextId);
                        } catch {
                          // ignore
                        }
                      }}
                      aria-label="选择 AI 分离模型"
                      className="w-full bg-black/40 border border-white/14 rounded-xl px-2.5 py-1.5 text-[11px] text-white outline-none cursor-pointer"
                    >
                      {MDX_MODEL_OPTIONS.map((m) => (
                        <option key={m.id} value={m.id} className="bg-[#1b0816] text-white">
                          {m.shortLabel} — {m.name}
                        </option>
                      ))}
                    </select>

                    {activeMixerStemTask ? (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between text-[11px] text-fuchsia-200 gap-2">
                          <span className="flex items-center gap-1.5 truncate">
                            {activeMixerStemTask.status === 'running' && (
                              <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                            )}
                            <span className="truncate">
                              {activeMixerStemTask.stageLabel}
                              {activeMixerStemTask.stepLabel
                                ? ` · ${activeMixerStemTask.stepLabel}`
                                : ''}
                            </span>
                          </span>
                          <span className="font-mono-tabular shrink-0">
                            {activeMixerStemTask.progress}%
                          </span>
                        </div>
                        <div className="w-full h-1.5 rounded-full bg-white/10 overflow-hidden">
                          <div
                            className="h-full rounded-full transition-all"
                            style={{
                              width: `${Math.max(4, activeMixerStemTask.progress)}%`,
                              background: 'linear-gradient(90deg, #e8437f, #6366f1)',
                            }}
                          />
                        </div>
                        <div className="flex items-center gap-2">
                          {activeMixerStemTask.status === 'paused' ? (
                            <button
                              type="button"
                              onClick={() => void resumeTask(activeMixerStemTask.id)}
                              className="flex-1 py-1.5 rounded-lg bg-white/12 hover:bg-white/18 text-[11px] text-white flex items-center justify-center gap-1 cursor-pointer"
                            >
                              <Play className="w-3 h-3" fill="currentColor" />
                              <span>继续</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => void pauseTask(activeMixerStemTask.id)}
                              className="flex-1 py-1.5 rounded-lg bg-white/10 hover:bg-white/16 text-[11px] text-white/85 flex items-center justify-center gap-1 cursor-pointer"
                            >
                              <Pause className="w-3 h-3" />
                              <span>暂停</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void cancelTask(activeMixerStemTask.id)}
                            className="flex-1 py-1.5 rounded-lg bg-rose-600/80 hover:bg-rose-500 text-[11px] text-white flex items-center justify-center gap-1 cursor-pointer"
                          >
                            <Square className="w-3 h-3" fill="currentColor" />
                            <span>停止</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={!currentTrack}
                        onClick={async () => {
                          if (!currentTrack) return;
                          try {
                            await enqueueStemSeparationTask(currentTrack, {
                              mdxModelId: mixerModelId,
                            });
                            setShowReSeparateInMixer(false);
                          } catch {
                            // Toast shown by enqueueStemSeparationTask
                          }
                        }}
                        className="w-full py-2 px-3 rounded-xl text-xs font-semibold text-white flex items-center justify-center gap-1.5 shadow-lg cursor-pointer disabled:opacity-40"
                        style={{
                          background: 'linear-gradient(135deg, #e8437f, #7c3aed)',
                        }}
                      >
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>
                          {currentTrackStemMeta
                            ? '使用所选模型重新分离'
                            : '立即 AI 分离人声与伴奏'}
                        </span>
                      </button>
                    )}

                    {!activeMixerStemTask &&
                      latestMixerStemTask &&
                      (latestMixerStemTask.status === 'error' ||
                        latestMixerStemTask.status === 'interrupted') &&
                      latestMixerStemTask.errorMessage && (
                        <p className="text-[11px] text-rose-200/90 leading-relaxed">
                          上次分离未完成：{latestMixerStemTask.errorMessage}
                        </p>
                      )}
                  </div>

                  {!currentTrackStemMeta && (
                    <>
                      <VocalBackgroundControl
                        balance={audioSettings.vocalAccompanimentBalance}
                        palette={activePalette}
                        compact
                        onChange={(val) =>
                          updateAudioSettings({
                            vocalAccompanimentBalance: val,
                            masterEnabled: true,
                            qualityMode:
                              audioSettings.qualityMode === 'original'
                                ? 'high'
                                : audioSettings.qualityMode,
                          })
                        }
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          setVocalMixerOpen(false);
                          if (isFullscreen) await exitFullscreen();
                          setActivePage('audio');
                        }}
                        className="w-full py-1.5 px-3 rounded-xl bg-white/8 hover:bg-white/14 border border-white/12 text-[11px] text-white/80 transition-colors cursor-pointer"
                      >
                        前往「音质与音效」查看高级分离设置与电平表 →
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </section>

        {/* Right Column: Glassmorphic Real-Time Synced Lyrics Panel */}
        {showLyricsInPlayer && (
          <section
            className="md:col-span-6 lg:col-span-7 min-h-0 flex flex-col backdrop-blur-lg rounded-3xl bg-white/[0.045] border border-white/10 p-5 sm:p-7 shadow-[0_24px_70px_rgba(0,0,0,0.45)] h-[320px] md:h-[calc(100dvh-140px)] max-h-[680px]"
            style={{ transform: 'translateZ(0)', contain: 'layout style paint' }}
          >
            <LyricsView
              lyricsRaw={currentTrack?.lyricsRaw}
              currentTime={currentTime}
              offsetMs={currentTrack?.lyricsOffsetMs || 0}
              palette={activePalette}
              showBilingual={personalization.showBilingualLyrics}
              showWordSync={personalization.showWordSync}
              jumpStyle={personalization.lyricJumpStyle || 'silk'}
              onSeek={seekTo}
              onAdjustOffset={
                currentTrack
                  ? (ms) => updateLyricsOffset(currentTrack.id, ms)
                  : undefined
              }
              onImportLrcFile={currentTrack ? handleImportLrc : undefined}
              onOpenSearchOnline={currentTrack ? () => setSearchOpen(true) : undefined}
              onOpenEditor={currentTrack ? () => setEditorOpen(true) : undefined}
              onTranslateLyrics={
                currentTrack ? () => translateTrackLyrics(currentTrack.id) : undefined
              }
              isTranslating={isTranslatingLyrics}
              compact
              immersive={false}
              liquidGlassActive={isLiquidLyricsActive}
              hideToolbar
              reducedMotion={Boolean(personalization.reducedMotion)}
            />
          </section>
        )}
      </div>



      <LyricsSearchModal
        open={searchOpen}
        track={currentTrack}
        palette={activePalette}
        onClose={() => setSearchOpen(false)}
        onApplyLyrics={(raw) => {
          if (currentTrack) updateTrackLyrics(currentTrack.id, raw);
        }}
      />

      <LyricsEditorModal
        open={editorOpen}
        track={currentTrack}
        currentTime={currentTime}
        palette={activePalette}
        onClose={() => setEditorOpen(false)}
        onSave={(raw) => {
          if (currentTrack) updateTrackLyrics(currentTrack.id, raw);
        }}
      />

      <TrackInfoEditModal
        open={trackInfoEditOpen}
        track={currentTrack}
        palette={activePalette}
        onClose={() => setTrackInfoEditOpen(false)}
        onSave={updateTrackInfo}
      />

      <TrackPackageExportModal
        open={exportModalOpen}
        track={currentTrack}
        onClose={() => setExportModalOpen(false)}
      />
    </div>
  );
};
