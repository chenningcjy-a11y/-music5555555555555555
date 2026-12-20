export type MvTransitionKind = 'none' | 'skip-intro' | 'skip-mid' | 'seek' | 'switch';

export type JumpDirection = 'forward' | 'backward' | 'none';

export const TIME_JUMP_THRESHOLD_SEC = 4;
export const LYRIC_LEAP_LINE_THRESHOLD = 2;

export interface TimeJumpClassification {
  isSignificantJump: boolean;
  direction: JumpDirection;
  deltaSec: number;
  absDeltaSec: number;
  /** Normalized 0..1 intensity scaled smoothly from 4s up to 90s+ jumps */
  intensity: number;
}

/**
 * Classifies whether a playback seek/jump spans enough time (e.g. 2s -> 2:00)
 * to warrant the dynamic jump effect, while keeping normal ticks and micro-nudges calm.
 */
export function classifyTimeJump(
  fromSec: number,
  toSec: number,
  isExplicitSeek = true
): TimeJumpClassification {
  if (!isExplicitSeek || !Number.isFinite(fromSec) || !Number.isFinite(toSec)) {
    return {
      isSignificantJump: false,
      direction: 'none',
      deltaSec: 0,
      absDeltaSec: 0,
      intensity: 0,
    };
  }
  const deltaSec = toSec - fromSec;
  const absDeltaSec = Math.abs(deltaSec);
  if (absDeltaSec < TIME_JUMP_THRESHOLD_SEC) {
    return {
      isSignificantJump: false,
      direction: 'none',
      deltaSec,
      absDeltaSec,
      intensity: 0,
    };
  }
  const direction: JumpDirection = deltaSec >= 0 ? 'forward' : 'backward';
  const normalized = Math.min(1, Math.max(0.25, (absDeltaSec - TIME_JUMP_THRESHOLD_SEC) / 86 + 0.25));
  return {
    isSignificantJump: true,
    direction,
    deltaSec,
    absDeltaSec,
    intensity: Number(normalized.toFixed(3)),
  };
}

/**
 * Determines whether a lyric index jump crossed multiple lines (e.g. time jump or lyric click)
 * vs. standard sequential line progression.
 */
export function classifyLyricLeap(
  prevIdx: number,
  nextIdx: number
): { isBigLeap: boolean; direction: JumpDirection; lineDelta: number } {
  if (nextIdx < 0 || prevIdx === nextIdx) {
    return { isBigLeap: false, direction: 'none', lineDelta: 0 };
  }
  if (prevIdx < 0) {
    return {
      isBigLeap: nextIdx >= LYRIC_LEAP_LINE_THRESHOLD,
      direction: 'forward',
      lineDelta: nextIdx,
    };
  }
  const diff = nextIdx - prevIdx;
  const absDiff = Math.abs(diff);
  return {
    isBigLeap: absDiff >= LYRIC_LEAP_LINE_THRESHOLD,
    direction: diff > 0 ? 'forward' : 'backward',
    lineDelta: absDiff,
  };
}

/**
 * Caps offscreen snapshot dimensions to keep drawImage latency < 2ms and memory low even for 4K MVs.
 */
export function computeSnapshotDimensions(
  videoWidth: number,
  videoHeight: number,
  maxWidth = 1080
): { width: number; height: number } {
  const safeW = Number.isFinite(videoWidth) && videoWidth > 0 ? videoWidth : 960;
  const safeH = Number.isFinite(videoHeight) && videoHeight > 0 ? videoHeight : 540;
  const scale = safeW > maxWidth ? maxWidth / safeW : 1;
  return {
    width: Math.max(2, Math.round(safeW * scale)),
    height: Math.max(2, Math.round(safeH * scale)),
  };
}

export interface MvTransitionTiming {
  dissolveMs: number;
  maxHoldMs: number;
  incomingInitialTransform: string;
  outgoingEndTransform: string;
  veilBackground: string;
}

export function getMvTransitionTiming(kind: MvTransitionKind): MvTransitionTiming {
  switch (kind) {
    case 'switch':
      return {
        dissolveMs: 500,
        maxHoldMs: 850,
        incomingInitialTransform: 'translate3d(0, 0, 0) scale(0.982)',
        outgoingEndTransform: 'translate3d(0, 0, 0) scale(1.055)',
        veilBackground:
          'radial-gradient(ellipse 95% 90% at 50% 45%, rgba(232, 67, 127, 0.14) 0%, rgba(20, 10, 26, 0.56) 52%, rgba(6, 3, 10, 0.88) 100%)',
      };
    case 'seek':
      return {
        dissolveMs: 360,
        maxHoldMs: 520,
        incomingInitialTransform: 'translate3d(0, 0, 0) scale(1.018)',
        outgoingEndTransform: 'translate3d(0, 0, 0) scale(1.036)',
        veilBackground:
          'radial-gradient(ellipse 100% 100% at 50% 50%, rgba(255, 255, 255, 0.08) 0%, rgba(16, 8, 22, 0.52) 55%, rgba(6, 4, 10, 0.82) 100%)',
      };
    case 'skip-intro':
    case 'skip-mid':
    default:
      return {
        dissolveMs: 440,
        maxHoldMs: 620,
        incomingInitialTransform: 'translate3d(0, 0, 0) scale(1.024)',
        outgoingEndTransform: 'translate3d(0, 0, 0) scale(1.044)',
        veilBackground:
          'radial-gradient(ellipse 96% 92% at 50% 48%, rgba(139, 61, 255, 0.12) 0%, rgba(18, 10, 24, 0.54) 50%, rgba(7, 4, 11, 0.86) 100%)',
      };
  }
}

/**
 * Spring-settled easing curve used when jumping across a long lyric distance (e.g. 2s -> 2:00).
 * Gives a soft 1.5% buoyant cushion at arrival without oscillation jitter.
 */
export function easeLyricJump(progress: number, isBigLeap: boolean): number {
  const t = Math.min(1, Math.max(0, progress));
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  if (!isBigLeap) {
    return 1 - Math.pow(1 - t, 3.8);
  }
  const c1 = 0.65;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}
