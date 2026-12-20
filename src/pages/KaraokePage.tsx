import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Award,
  Mic,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Square,
  Trash2,
  Volume2,
} from 'lucide-react';
import { useMusic, usePlaybackTime } from '../context/MusicContext';
import {
  animateScoreValue,
  computeSingingProgressPct,
  FinalScoreSummary,
  getSingingBestForTrack,
  MicCaptureStatus,
  SentenceScoreResult,
  SingingController,
  SingingHitLabel,
} from '../singing';
import { formatTime } from '../utils/constants';
import { findActiveLyricIndex, parseLrc } from '../utils/lrcParser';

export const KaraokePage: React.FC = () => {
  const {
    currentTrack,
    activeMv,
    activeMvVideoUrl,
    activePalette,
    isPlaying,
    togglePlayPause,
    seekTo,
    volume,
    setVolume,
    personalization,
    setActivePage,
  } = useMusic();
  const { currentTime, duration, mvTargetTime } = usePlaybackTime();

  const [stagePhase, setStagePhase] = useState<'ready' | 'singing' | 'summary'>('ready');
  const [micStatus, setMicStatus] = useState<MicCaptureStatus>('idle');
  const [micError, setMicError] = useState<string | null>(null);

  const [combo, setCombo] = useState(0);
  const [liveLabel, setLiveLabel] = useState<SingingHitLabel>('');
  const [lastSentence, setLastSentence] = useState<SentenceScoreResult | null>(null);
  const [displayedLastScore, setDisplayedLastScore] = useState<number | null>(null);
  const [sentenceResults, setSentenceResults] = useState<SentenceScoreResult[]>([]);
  const [summary, setSummary] = useState<FinalScoreSummary | null>(null);
  const [bestRecordScore, setBestRecordScore] = useState(0);
  const [skillBonusPct, setSkillBonusPct] = useState(0);
  const [skillPulse, setSkillPulse] = useState<{
    id: number;
    label: string;
    color: string;
    glow: string;
  } | null>(null);
  const skillPulseTimerRef = useRef<number | null>(null);

  const controllerRef = useRef<SingingController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = new SingingController();
  }

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const bgVideoRef = useRef<HTMLVideoElement | null>(null);
  const lastAnimatedLineRef = useRef<number>(-1);
  const cancelAnimRef = useRef<(() => void) | null>(null);

  const currentTimeRef = useRef(currentTime);
  currentTimeRef.current = currentTime;
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const offsetRef = useRef(currentTrack?.lyricsOffsetMs || 0);
  offsetRef.current = currentTrack?.lyricsOffsetMs || 0;

  const parsedLyrics = useMemo(() => {
    if (!currentTrack?.lyricsRaw) return [];
    return parseLrc(currentTrack.lyricsRaw).lines.filter((l) => l.text.trim().length > 0);
  }, [currentTrack?.lyricsRaw]);

  const effectiveDuration = duration > 0 ? duration : currentTrack?.duration || 0;
  const activeLyricIdx = useMemo(
    () => findActiveLyricIndex(parsedLyrics, currentTime, currentTrack?.lyricsOffsetMs || 0),
    [parsedLyrics, currentTime, currentTrack?.lyricsOffsetMs]
  );
  const activeLine = activeLyricIdx >= 0 ? parsedLyrics[activeLyricIdx] : null;
  const nextLine =
    activeLyricIdx + 1 < parsedLyrics.length ? parsedLyrics[activeLyricIdx + 1] : null;

  // Prepare track sentences & load best record whenever track changes
  useEffect(() => {
    const ctrl = controllerRef.current!;
    if (currentTrack) {
      const best = getSingingBestForTrack(currentTrack.id);
      setBestRecordScore(best?.bestScore || 0);
      ctrl.prepare(
        currentTrack.id,
        parsedLyrics,
        effectiveDuration,
        currentTrack.lyricsOffsetMs || 0
      );
    }
    return () => {
      cancelAnimRef.current?.();
      if (skillPulseTimerRef.current !== null) {
        window.clearTimeout(skillPulseTimerRef.current);
      }
      ctrl.stopMic();
    };
  }, [currentTrack, effectiveDuration, parsedLyrics]);

  const handleUseSkillCard = useCallback(
    (bonusPct: number, label: string, color: string, glow: string) => {
      const nextTotal = controllerRef.current?.addPitchRangeBonus(bonusPct, color) ?? 0;
      setSkillBonusPct(nextTotal);
      setSkillPulse({ id: Date.now() + Math.random(), label, color, glow });
      if (skillPulseTimerRef.current !== null) {
        window.clearTimeout(skillPulseTimerRef.current);
      }
      skillPulseTimerRef.current = window.setTimeout(() => {
        setSkillPulse(null);
      }, 860);
    },
    []
  );

  const handleResetSkillBonus = useCallback(() => {
    controllerRef.current?.resetPitchRangeBonus();
    setSkillBonusPct(0);
    setSkillPulse({
      id: Date.now() + Math.random(),
      label: '已清除音准加成',
      color: '#fca5a5',
      glow: 'rgba(248, 113, 113, 0.42)',
    });
    if (skillPulseTimerRef.current !== null) {
      window.clearTimeout(skillPulseTimerRef.current);
    }
    skillPulseTimerRef.current = window.setTimeout(() => {
      setSkillPulse(null);
    }, 800);
  }, []);

  // Smooth ease-out count-up animation whenever a sentence finishes settling
  useEffect(() => {
    if (!lastSentence) {
      setDisplayedLastScore(null);
      lastAnimatedLineRef.current = -1;
      return;
    }
    if (lastSentence.lineIndex === lastAnimatedLineRef.current) return;
    lastAnimatedLineRef.current = lastSentence.lineIndex;
    cancelAnimRef.current?.();
    cancelAnimRef.current = animateScoreValue(lastSentence.score, 420, (v) => {
      setDisplayedLastScore(v);
    });
  }, [lastSentence]);

  const resetUiState = useCallback(() => {
    cancelAnimRef.current?.();
    if (skillPulseTimerRef.current !== null) {
      window.clearTimeout(skillPulseTimerRef.current);
      skillPulseTimerRef.current = null;
    }
    lastAnimatedLineRef.current = -1;
    setCombo(0);
    setLiveLabel('');
    setLastSentence(null);
    setDisplayedLastScore(null);
    setSentenceResults([]);
    setSummary(null);
    setMicError(null);
    setSkillBonusPct(0);
    setSkillPulse(null);
  }, []);

  const requestMicAndStart = useCallback(async () => {
    if (!currentTrack) return;
    const ctrl = controllerRef.current!;
    setMicStatus('requesting');
    setMicError(null);

    ctrl.prepare(
      currentTrack.id,
      parsedLyrics,
      effectiveDuration,
      currentTrack.lyricsOffsetMs || 0
    );

    const res = await ctrl.startMic({
      rawHeadphoneMode: false,
      onInterrupt: (reason) => {
        setMicError(reason);
        setMicStatus('error');
      },
    });

    if (!res.ok) {
      setMicStatus(res.status);
      setMicError(res.message || '未能获取麦克风权限');
      return;
    }

    setMicStatus('ready');
    ctrl.reset();
    resetUiState();
    setStagePhase('singing');
    seekTo(0);
    if (!isPlaying) {
      togglePlayPause();
    }
  }, [
    currentTrack,
    effectiveDuration,
    isPlaying,
    parsedLyrics,
    resetUiState,
    seekTo,
    togglePlayPause,
  ]);

  // Run SingingEngine rAF loop only while in singing phase
  useEffect(() => {
    if (stagePhase !== 'singing') return;
    const ctrl = controllerRef.current!;
    ctrl.startLoop({
      getCanvas: () => canvasRef.current,
      getPlaybackState: () => ({
        currentTime: currentTimeRef.current,
        lyricsOffsetMs: offsetRef.current,
        isPlaying: isPlayingRef.current,
      }),
      onSnapshot: (snap) => {
        setCombo(snap.combo);
        setLiveLabel(snap.liveLabel);
        if (snap.micError) setMicError(snap.micError);
        if (snap.lastSentence) {
          setLastSentence((prev) =>
            prev?.lineIndex === snap.lastSentence?.lineIndex ? prev : snap.lastSentence
          );
        }
        if (snap.sentenceResults.length > 0) {
          setSentenceResults((prev) =>
            prev.length === snap.sentenceResults.length ? prev : snap.sentenceResults
          );
        }
      },
    });
    return () => ctrl.stopLoop();
  }, [stagePhase]);

  const finishSession = useCallback(() => {
    if (!currentTrack || stagePhase === 'summary') return;
    const ctrl = controllerRef.current!;
    if (isPlaying) {
      togglePlayPause();
    }
    const { summary: finalSummary, sentences } = ctrl.finish();
    setSentenceResults(sentences);
    setSummary(finalSummary);
    setBestRecordScore(finalSummary.bestScore);
    setStagePhase('summary');
  }, [currentTrack, isPlaying, stagePhase, togglePlayPause]);

  // Auto-finish at end of track
  useEffect(() => {
    if (stagePhase !== 'singing' || !effectiveDuration) return;
    if (currentTime > 3 && currentTime >= effectiveDuration - 0.35) {
      finishSession();
    }
  }, [currentTime, effectiveDuration, finishSession, stagePhase]);

  // Keep muted visual MV backdrop synced smoothly
  useEffect(() => {
    const video = bgVideoRef.current;
    if (!video || !activeMvVideoUrl) return;
    if (Number.isFinite(mvTargetTime) && mvTargetTime >= 0) {
      if (Math.abs((video.currentTime || 0) - mvTargetTime) > 0.65) {
        try {
          video.currentTime = mvTargetTime;
        } catch {
          // ignore before metadata
        }
      }
    }
    if (stagePhase === 'singing' && isPlaying) {
      if (video.paused) video.play().catch(() => {});
    } else if (!video.paused) {
      video.pause();
    }
  }, [activeMvVideoUrl, isPlaying, mvTargetTime, stagePhase]);

  const handleExit = () => {
    cancelAnimRef.current?.();
    controllerRef.current?.stopMic();
    setActivePage('player');
  };

  if (!currentTrack) {
    return (
      <div className="h-full w-full flex flex-col items-center justify-center p-8 text-center space-y-4">
        <p className="text-lg font-semibold text-white">请先选择一首歌曲</p>
        <button
          type="button"
          onClick={handleExit}
          className="px-5 py-2.5 rounded-2xl bg-white/12 hover:bg-white/20 text-sm text-white cursor-pointer"
        >
          返回播放器
        </button>
      </div>
    );
  }

  const gradeColor =
    summary?.grade === 'SSS' || summary?.grade === 'S'
      ? activePalette.primary
      : summary?.grade === 'A'
      ? '#38bdf8'
      : summary?.grade === 'B'
      ? '#a78bfa'
      : '#cbd5e1';

  return (
    <div className="relative h-full w-full flex flex-col justify-between overflow-hidden">
      {/* Dedicated Full-Page MV Backdrop */}
      {activeMv && activeMvVideoUrl && personalization.mvBackgroundEnabled !== false ? (
        <video
          ref={bgVideoRef}
          src={activeMvVideoUrl}
          muted
          playsInline
          preload="auto"
          className="fixed inset-0 w-full h-full object-cover pointer-events-none select-none opacity-85"
        />
      ) : currentTrack.coverDataUrl ? (
        <img
          src={currentTrack.coverDataUrl}
          alt=""
          className="fixed inset-0 w-full h-full object-cover pointer-events-none select-none scale-110 blur-3xl opacity-45"
        />
      ) : null}

      <div
        aria-hidden="true"
        className="fixed inset-0 pointer-events-none select-none bg-gradient-to-b from-black/50 via-black/32 to-black/75"
      />

      {/* Top Bar */}
      <header className="relative z-10 flex items-center justify-between gap-4 px-5 sm:px-8 pt-5 pb-3">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={handleExit}
            className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/18 border border-white/14 text-xs font-medium text-white flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>返回</span>
          </button>
          <div className="min-w-0">
            <h1 className="font-display text-base sm:text-lg font-bold text-white truncate">
              {currentTrack.title}
            </h1>
            <p className="text-xs text-white/65 truncate">
              {currentTrack.artist} · K 歌模式
              {bestRecordScore > 0 ? ` · 历史最高 ${bestRecordScore} 分` : ''}
            </p>
          </div>
        </div>
      </header>

      {/* Ready Phase */}
      {stagePhase === 'ready' && (
        <main className="relative z-10 flex-1 flex flex-col items-center justify-center px-6 text-center gap-6">
          <div className="w-20 h-20 rounded-3xl flex items-center justify-center bg-white/10 border border-white/15 backdrop-blur-xl shadow-2xl">
            <Mic className="w-9 h-9" style={{ color: activePalette.primary }} />
          </div>
          <div className="space-y-2 max-w-md">
            <h2 className="font-display text-2xl sm:text-3xl font-bold text-white">
              准备开唱《{currentTrack.title}》
            </h2>
            <p className="text-sm text-white/70 leading-relaxed">
              点击下方按钮后将请求麦克风权限并开始播放。唱完每句自动结算上一句得分（0~1000 分），结尾汇总完整成绩报告。
            </p>
          </div>

          {micError && (
            <p className="text-xs text-amber-200 max-w-md bg-amber-500/18 border border-amber-300/35 rounded-xl px-4 py-2.5">
              {micError}
            </p>
          )}

          <button
            type="button"
            disabled={micStatus === 'requesting'}
            onClick={() => void requestMicAndStart()}
            className="min-h-[48px] px-8 py-3 rounded-2xl text-sm font-semibold text-white shadow-2xl cursor-pointer transition-transform active:scale-95 disabled:opacity-60"
            style={{
              background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
            }}
          >
            {micStatus === 'requesting'
              ? '正在请求麦克风权限…'
              : micStatus !== 'idle'
              ? '重新授权麦克风并开始 K 歌'
              : '授权麦克风并开始 K 歌'}
          </button>
        </main>
      )}

      {/* Singing Phase — Previous Line Score ONLY (0~1000, no live total, no small subtitle underneath) */}
      {stagePhase === 'singing' && (
        <main className="relative z-10 flex-1 flex flex-col items-center justify-center px-5 sm:px-8 gap-6 min-h-0">
          <div className="flex items-baseline gap-5">
            <div className="text-center">
              <p className="text-xs text-white/60">上一句得分</p>
              <p className="font-mono-tabular text-6xl sm:text-7xl font-bold text-white leading-none mt-1 drop-shadow-[0_4px_22px_rgba(0,0,0,0.65)]">
                {displayedLastScore !== null ? displayedLastScore : '—'}
              </p>
            </div>
            <div className="flex flex-col items-start gap-1 min-w-[78px]">
              <span
                className="text-xl sm:text-2xl font-bold"
                style={{ color: activePalette.primary }}
              >
                {liveLabel || (lastSentence ? lastSentence.label : '')}
              </span>
              {combo >= 3 && (
                <span className="font-mono-tabular text-xs font-semibold text-white/85">
                  {combo} 连击
                </span>
              )}
            </div>
          </div>

          {micError && (
            <p className="text-xs text-amber-200 bg-amber-500/20 border border-amber-300/35 rounded-xl px-4 py-1.5">
              {micError}
            </p>
          )}

          {/* Scrolling Pitch Bar Canvas */}
          <div className="w-full max-w-4xl h-32 sm:h-40 rounded-3xl bg-black/32 backdrop-blur-md border border-white/12 overflow-hidden relative shadow-2xl">
            <canvas ref={canvasRef} className="w-full h-full block" />
            {skillPulse && (
              <div
                key={skillPulse.id}
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 flex items-center justify-center"
              >
                <div
                  className="absolute w-24 h-24 rounded-full animate-ping"
                  style={{
                    border: `2px solid ${skillPulse.color}`,
                    boxShadow: `0 0 28px ${skillPulse.glow}`,
                    animationDuration: '800ms',
                  }}
                />
                <div
                  className="px-4 py-1.5 rounded-full text-xs sm:text-sm font-bold tracking-wide text-white backdrop-blur-md border shadow-xl animate-bounce"
                  style={{
                    background: `linear-gradient(135deg, ${skillPulse.glow}, rgba(15,10,24,0.62))`,
                    borderColor: skillPulse.color,
                    boxShadow: `0 0 24px ${skillPulse.glow}`,
                    animationDuration: '760ms',
                  }}
                >
                  {skillPulse.label}
                </div>
              </div>
            )}
          </div>

          {/* Synced Lyrics */}
          <div className="w-full max-w-3xl text-center space-y-2 px-2">
            <p className="font-display text-2xl sm:text-3xl lg:text-4xl font-bold text-white leading-snug drop-shadow-[0_3px_14px_rgba(0,0,0,0.75)]">
              {activeLine
                ? activeLine.text
                : parsedLyrics.length > 0
                ? '前奏进行中，准备开唱…'
                : '暂无同步歌词，可直接跟唱打分'}
            </p>
            {activeLine?.translation && (
              <p className="text-sm sm:text-base text-white/75 drop-shadow-[0_2px_10px_rgba(0,0,0,0.7)]">
                {activeLine.translation}
              </p>
            )}
            {nextLine && (
              <p className="text-sm sm:text-base text-white/48 pt-1 truncate">
                {nextLine.text}
              </p>
            )}
          </div>
        </main>
      )}

      {/* Summary Phase */}
      {stagePhase === 'summary' && summary && (
        <main className="relative z-10 flex-1 overflow-y-auto lumina-scroll px-5 sm:px-8 py-6 flex items-start justify-center">
          <div className="w-full max-w-2xl rounded-3xl bg-[#140d18]/90 backdrop-blur-2xl border border-white/15 p-6 sm:p-8 space-y-6 shadow-2xl my-auto">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs text-white/55">
                  {currentTrack.title} · {currentTrack.artist}
                </p>
                <div className="flex items-baseline gap-3 mt-2">
                  <span className="font-mono-tabular text-5xl font-bold text-white leading-none">
                    {summary.totalScore}
                  </span>
                  <span className="text-sm text-white/50 font-mono-tabular">/ 1000</span>
                  <span
                    className="font-display text-3xl font-extrabold ml-1"
                    style={{ color: gradeColor }}
                  >
                    {summary.grade}
                  </span>
                </div>
              </div>
              <Award className="w-10 h-10 shrink-0" style={{ color: gradeColor }} />
            </div>

            <p className="text-sm text-white/85 leading-relaxed">
              {summary.comment}
              {summary.isNewBest && summary.totalScore > 0 ? ' 已刷新本曲历史最高分！' : ''}
            </p>

            {/* 3-Axis Breakdown (600 / 250 / 150) */}
            <div className="space-y-3.5 pt-2 border-t border-white/10">
              {[
                {
                  label: '音准',
                  raw: `${summary.pitchRawAvg} / 600`,
                  pct: summary.pitchScore,
                  note: summary.pitchComment,
                },
                {
                  label: '节奏',
                  raw: `${summary.rhythmRawAvg} / 250`,
                  pct: summary.rhythmScore,
                  note: summary.rhythmComment,
                },
                {
                  label: '稳定性',
                  raw: `${summary.stabilityRawAvg} / 150`,
                  pct: summary.breathScore,
                  note: summary.breathComment,
                },
              ].map((item) => (
                <div key={item.label} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-white">{item.label}</span>
                    <span className="font-mono-tabular text-white/90">{item.raw}</span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-white/10 overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-500"
                      style={{
                        width: `${item.pct}%`,
                        background: `linear-gradient(90deg, ${activePalette.primary}, ${activePalette.secondary})`,
                      }}
                    />
                  </div>
                  <p className="text-[11px] text-white/58">{item.note}</p>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-white/65 font-mono-tabular pt-2 border-t border-white/10">
              <span>总句数：{summary.totalSentences}</span>
              <span>有效演唱：{summary.validSentences}</span>
              <span>漏唱：{summary.missedSentences}</span>
              <span>最高连击：{summary.maxCombo}</span>
            </div>

            {(summary.bestSentence || summary.worstSentence) && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                {summary.bestSentence && (
                  <div className="rounded-2xl bg-white/[0.06] border border-white/10 px-3.5 py-2.5 space-y-1">
                    <p className="text-white/50">最佳表现句</p>
                    <p className="text-white/90 truncate">{summary.bestSentence.text}</p>
                    <p className="font-mono-tabular font-semibold" style={{ color: activePalette.primary }}>
                      {summary.bestSentence.score} / 1000
                    </p>
                  </div>
                )}
                {summary.worstSentence && (
                  <div className="rounded-2xl bg-white/[0.06] border border-white/10 px-3.5 py-2.5 space-y-1">
                    <p className="text-white/50">可改进句</p>
                    <p className="text-white/90 truncate">{summary.worstSentence.text}</p>
                    <p className="font-mono-tabular font-semibold text-white/80">
                      {summary.worstSentence.score} / 1000
                    </p>
                  </div>
                )}
              </div>
            )}

            {sentenceResults.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-white/10">
                <p className="text-xs font-semibold text-white/80">逐句得分明细</p>
                <div className="max-h-44 overflow-y-auto lumina-scroll divide-y divide-white/[0.06]">
                  {sentenceResults.map((lr) => (
                    <div
                      key={`${lr.lineIndex}-${lr.text}`}
                      className="flex items-center justify-between gap-3 py-1.5 text-xs"
                    >
                      <span className="text-white/75 truncate flex-1">{lr.text}</span>
                      <span className="font-mono-tabular text-white/90 shrink-0">
                        {lr.score} / 1000
                      </span>
                      <span
                        className="text-[11px] shrink-0"
                        style={{ color: activePalette.primary }}
                      >
                        {lr.label}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex items-center justify-between text-xs text-white/55 font-mono-tabular">
              <span>本曲最高分：{summary.bestScore}</span>
              <span>有效发声：{summary.sangSeconds}s</span>
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => void requestMicAndStart()}
                className="flex-1 min-h-[44px] px-4 py-2.5 rounded-2xl text-sm font-semibold text-white cursor-pointer"
                style={{
                  background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
                }}
              >
                再唱一次
              </button>
              <button
                type="button"
                onClick={handleExit}
                className="flex-1 min-h-[44px] px-4 py-2.5 rounded-2xl bg-white/10 hover:bg-white/18 border border-white/15 text-sm font-medium text-white cursor-pointer"
              >
                返回播放器
              </button>
            </div>
          </div>
        </main>
      )}

      {/* Bottom Controls */}
      {stagePhase === 'singing' && (
        <footer className="relative z-10 px-5 sm:px-8 pb-6 pt-2 space-y-3.5">
          {/* Skill Card Dock — appears ONLY when music is paused during K-song singing */}
          {!isPlaying && (
            <div className="max-w-4xl mx-auto flex flex-col items-center gap-2 transition-all duration-200">
              <div className="flex flex-wrap items-center justify-center gap-1.5 sm:gap-2">
                {[10, 20, 30, 40, 50, 60, 70, 80, 90, 100].map((bonus) => {
                  const isLow = bonus <= 30;
                  const isMid = bonus > 30 && bonus <= 70;
                  const color = isLow ? '#6ee7b7' : isMid ? '#c4b5fd' : '#fde68a';
                  const glow = isLow
                    ? 'rgba(52, 211, 153, 0.42)'
                    : isMid
                    ? 'rgba(139, 92, 246, 0.46)'
                    : 'rgba(251, 191, 36, 0.5)';
                  const gradient = isLow
                    ? 'linear-gradient(135deg, rgba(16,185,129,0.28), rgba(6,182,212,0.16))'
                    : isMid
                    ? 'linear-gradient(135deg, rgba(139,92,246,0.32), rgba(56,189,248,0.18))'
                    : 'linear-gradient(135deg, rgba(251,191,36,0.34), rgba(244,63,94,0.22))';

                  return (
                    <button
                      key={bonus}
                      type="button"
                      onClick={() =>
                        handleUseSkillCard(bonus, `音准范围 +${bonus}%`, color, glow)
                      }
                      className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-white/18 backdrop-blur-xl shadow-md transition-all duration-150 hover:-translate-y-0.5 hover:border-white/40 active:scale-95 cursor-pointer"
                      style={{
                        background: gradient,
                        boxShadow: `0 4px 14px -5px ${glow}`,
                      }}
                    >
                      <Sparkles className="w-3 h-3 shrink-0" style={{ color }} />
                      <span
                        className="font-mono-tabular text-xs font-bold whitespace-nowrap"
                        style={{ color }}
                      >
                        +{bonus}%
                      </span>
                    </button>
                  );
                })}

                {/* Remove / Clear Bonus Card */}
                <button
                  type="button"
                  onClick={handleResetSkillBonus}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-rose-300/30 bg-rose-500/20 hover:bg-rose-500/32 backdrop-blur-xl shadow-md transition-all duration-150 hover:-translate-y-0.5 active:scale-95 cursor-pointer"
                  title="删除已叠加的音准范围加成"
                >
                  <Trash2 className="w-3 h-3 shrink-0 text-rose-200" />
                  <span className="text-xs font-semibold text-rose-100 whitespace-nowrap">
                    删除范围
                  </span>
                </button>
              </div>
              {skillBonusPct > 0 && (
                <p className="font-mono-tabular text-[11px] text-amber-200/90 drop-shadow-[0_1px_6px_rgba(0,0,0,0.65)]">
                  当前音准范围 +{skillBonusPct}%
                </p>
              )}
            </div>
          )}

          <div className="max-w-4xl mx-auto space-y-2">
            <div className="relative flex items-center h-5">
              <div className="absolute left-0 right-0 h-1.5 rounded-full bg-white/18" />
              <div
                className="absolute left-0 h-1.5 rounded-full"
                style={{
                  width: `${computeSingingProgressPct(currentTime, effectiveDuration)}%`,
                  background: `linear-gradient(90deg, ${activePalette.primary}, ${activePalette.secondary})`,
                }}
              />
              <input
                type="range"
                min={0}
                max={Math.max(1, effectiveDuration)}
                step={0.1}
                value={Math.min(currentTime, Math.max(1, effectiveDuration))}
                onChange={(e) => seekTo(parseFloat(e.target.value))}
                aria-label="K 歌播放进度"
                className="lumina-range w-full relative z-10"
              />
            </div>
            <div className="flex items-center justify-between text-xs text-white/65 font-mono-tabular">
              <span>{formatTime(currentTime)}</span>
              <span>{formatTime(effectiveDuration)}</span>
            </div>
          </div>

          <div className="max-w-4xl mx-auto flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-[140px]">
              <Volume2 className="w-4 h-4 text-white/75 shrink-0" />
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={volume}
                onChange={(e) => setVolume(parseFloat(e.target.value))}
                aria-label="原曲音量"
                className="lumina-range w-24 sm:w-28"
              />
            </div>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => void requestMicAndStart()}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-white/10 hover:bg-white/18 border border-white/15 text-xs font-medium text-white flex items-center gap-1.5 cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
                <span>重唱</span>
              </button>

              <button
                type="button"
                onClick={togglePlayPause}
                aria-label={isPlaying ? '暂停' : '继续演唱'}
                className="w-12 h-12 rounded-full flex items-center justify-center text-white shadow-xl cursor-pointer transition-transform active:scale-95"
                style={{
                  background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
                }}
              >
                {isPlaying ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5 ml-0.5" />}
              </button>

              <button
                type="button"
                onClick={finishSession}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-white/12 hover:bg-white/22 border border-white/18 text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                <span>结束结算</span>
              </button>
            </div>

            <div className="hidden sm:block text-xs text-white/50">
              未发声不计分
            </div>
          </div>
        </footer>
      )}
    </div>
  );
};
