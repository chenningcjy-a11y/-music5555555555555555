import React, { useMemo, useState } from 'react';
import { LyricJumpStyle, LyricLine } from '../../types/music';
import { findActiveLyricIndex, parseLrc } from '../../utils/lrcParser';
import { classifyLyricLeap } from '../../utils/motionTransitions';

interface FullscreenThreeLineLyricsProps {
  lyricsRaw?: string;
  currentTime: number;
  offsetMs?: number;
  liquidGlassActive?: boolean;
  jumpStyle?: LyricJumpStyle;
  reducedMotion?: boolean;
}

type FlowDirection = 'forward' | 'backward' | 'none';

interface LyricSlotProps {
  line: LyricLine | null;
  role: 'prev' | 'current' | 'next';
  flowDirection: FlowDirection;
  isBigLeap: boolean;
  staggerMs: number;
  introWaiting?: boolean;
  liquidGlassActive?: boolean;
  jumpStyle: LyricJumpStyle;
  reducedMotion?: boolean;
}

const LyricSlot: React.FC<LyricSlotProps> = ({
  line,
  role,
  flowDirection,
  isBigLeap,
  staggerMs,
  introWaiting,
  liquidGlassActive = false,
  jumpStyle,
  reducedMotion = false,
}) => {
  if (!line) {
    return (
      <div
        aria-hidden={!introWaiting}
        className="min-h-[68px] sm:min-h-[76px] flex flex-col items-start justify-center"
      >
        {introWaiting && role === 'current' && (
          <span className="font-display text-xl tracking-[0.38em] text-white/35">
            ···
          </span>
        )}
      </div>
    );
  }

  const isCurrent = role === 'current';
  const flowAnimClass = reducedMotion
    ? ''
    : flowDirection === 'forward'
    ? isBigLeap
      ? 'lumina-three-line-leap-forward'
      : `lumina-lyric-jump-${jumpStyle}-forward`
    : flowDirection === 'backward'
    ? isBigLeap
      ? 'lumina-three-line-leap-backward'
      : `lumina-lyric-jump-${jumpStyle}-backward`
    : '';

  return (
    <div
      className={`w-full min-w-0 min-h-[68px] sm:min-h-[76px] pr-6 sm:pr-8 box-border flex flex-col justify-center transition-[opacity,transform] duration-[560ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
        isCurrent
          ? 'opacity-100 scale-[1.02] translate-x-1.5 origin-left'
          : role === 'prev'
          ? 'opacity-35 scale-[0.96] translate-x-0 origin-left'
          : 'opacity-48 scale-[0.97] translate-x-0 origin-left'
      }`}
    >
      <div
        key={`${role}-${line.id}`}
        className={`flex flex-col justify-center ${flowAnimClass}`}
        style={
          flowDirection !== 'none' && staggerMs > 0
            ? { animationDelay: `${staggerMs}ms` }
            : undefined
        }
      >
        <p
          data-lg-target="lyrics"
          className={`font-display leading-[1.35] tracking-[-0.01em] break-words transition-colors duration-[480ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
            isCurrent
              ? 'lumina-lg-lyric-active text-2xl sm:text-[28px] lg:text-[34px] font-semibold text-white'
              : 'lumina-lg-lyric-idle text-base sm:text-lg lg:text-xl font-normal text-white/80'
          }`}
          style={
            liquidGlassActive
              ? undefined
              : {
                  textShadow: isCurrent
                    ? '0 0 32px rgba(var(--fs-primary-rgb, 232, 67, 127), 0.65), 0 4px 18px rgba(0, 0, 0, 0.85)'
                    : '0 2px 12px rgba(0, 0, 0, 0.8)',
                }
          }
        >
          {line.text}
        </p>

        {line.translation && (
          <p
            data-lg-target="lyrics-sub"
            className={`lumina-lg-lyric-sub mt-1.5 leading-relaxed break-words transition-colors duration-[480ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
              isCurrent
                ? 'text-sm sm:text-base lg:text-lg font-normal text-rose-50/88'
                : 'text-xs sm:text-sm lg:text-[15px] font-light text-white/60'
            }`}
            style={
              liquidGlassActive
                ? undefined
                : { textShadow: '0 2px 10px rgba(0, 0, 0, 0.8)' }
            }
          >
            {line.translation}
          </p>
        )}
      </div>
    </div>
  );
};

export const FullscreenThreeLineLyrics: React.FC<FullscreenThreeLineLyricsProps> = React.memo(({
  lyricsRaw,
  currentTime,
  offsetMs = 0,
  liquidGlassActive = false,
  jumpStyle = 'silk',
  reducedMotion = false,
}) => {
  const parsed = useMemo(() => parseLrc(lyricsRaw), [lyricsRaw]);

  const activeIdx = useMemo(() => {
    if (!parsed.lines.length) return -1;
    if (!parsed.hasSyncedTimestamps) return 0;
    return findActiveLyricIndex(parsed.lines, currentTime, offsetMs);
  }, [parsed.lines, parsed.hasSyncedTimestamps, currentTime, offsetMs]);

  const [flowState, setFlowState] = useState<{
    idx: number;
    raw: string | undefined;
    dir: FlowDirection;
    isBigLeap: boolean;
  }>({
    idx: activeIdx,
    raw: lyricsRaw,
    dir: 'none',
    isBigLeap: false,
  });

  if (flowState.raw !== lyricsRaw) {
    setFlowState({
      idx: activeIdx,
      raw: lyricsRaw,
      dir: 'none',
      isBigLeap: false,
    });
  } else if (flowState.idx !== activeIdx) {
    const leap = classifyLyricLeap(flowState.idx, activeIdx);
    setFlowState({
      idx: activeIdx,
      raw: lyricsRaw,
      dir:
        flowState.idx >= 0 && activeIdx < flowState.idx
          ? 'backward'
          : 'forward',
      isBigLeap: leap.isBigLeap,
    });
  }

  if (parsed.lines.length === 0) {
    return (
      <div className="w-full h-full flex items-center justify-start md:justify-center">
        <p className="font-display text-lg sm:text-xl text-white/40 tracking-wide">
          暂无歌词
        </p>
      </div>
    );
  }

  const isIntroWaiting = parsed.hasSyncedTimestamps && activeIdx < 0;

  const prevLine: LyricLine | null =
    !isIntroWaiting && activeIdx > 0 ? parsed.lines[activeIdx - 1] : null;
  const currentLine: LyricLine | null =
    !isIntroWaiting && activeIdx >= 0 ? parsed.lines[activeIdx] : null;
  const nextLine: LyricLine | null = isIntroWaiting
    ? parsed.lines[0] || null
    : activeIdx + 1 < parsed.lines.length
    ? parsed.lines[activeIdx + 1]
    : null;

  const isBackward = flowState.dir === 'backward';

  return (
    <div
      className="w-full min-w-0 h-full flex flex-col justify-center select-none overflow-visible"
      aria-live="polite"
    >
      <div className="w-full max-w-xl min-w-0 mx-auto flex flex-col justify-center gap-6 sm:gap-8">
        <LyricSlot
          line={prevLine}
          role="prev"
          flowDirection={flowState.dir}
          isBigLeap={flowState.isBigLeap}
          staggerMs={isBackward ? 90 : 0}
          liquidGlassActive={liquidGlassActive}
          jumpStyle={jumpStyle}
          reducedMotion={reducedMotion}
        />
        <LyricSlot
          line={currentLine}
          role="current"
          flowDirection={flowState.dir}
          isBigLeap={flowState.isBigLeap}
          staggerMs={45}
          introWaiting={isIntroWaiting}
          liquidGlassActive={liquidGlassActive}
          jumpStyle={jumpStyle}
          reducedMotion={reducedMotion}
        />
        <LyricSlot
          line={nextLine}
          role="next"
          flowDirection={flowState.dir}
          isBigLeap={flowState.isBigLeap}
          staggerMs={isBackward ? 0 : 90}
          liquidGlassActive={liquidGlassActive}
          jumpStyle={jumpStyle}
          reducedMotion={reducedMotion}
        />
      </div>
    </div>
  );
});
