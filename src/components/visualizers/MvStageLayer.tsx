import React, { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { audioEngine, LuminaAudioEngine } from '../../audio/AudioEngine';
import {
  computeSnapshotDimensions,
  getMvTransitionTiming,
  MvTransitionKind,
} from '../../utils/motionTransitions';

export type { MvTransitionKind };

interface MvStageLayerProps {
  src: string | null;
  mvId?: string;
  isPlaying: boolean;
  targetTime: number;
  transitionSeq?: number;
  transitionKind?: MvTransitionKind;
  getExpectedTargetTime?: () => number;
  playbackRate?: number;
  muted: boolean;
  audioGain?: number;
  volume?: number;
  dspEngine?: LuminaAudioEngine;
  blurPx?: number;
  opacityPct?: number;
  isTheaterClarity?: boolean;
  fullViewport?: boolean;
  audioOnly?: boolean;
  reducedMotion?: boolean;
  className?: string;
  onVideoEnded?: () => void;
  onAudioUnlockNeeded?: (needed: boolean) => void;
}

const POST_SKIP_WINDOW_MS = 3200;

export const MvStageLayer: React.FC<MvStageLayerProps> = React.memo(({
  src,
  mvId,
  isPlaying,
  targetTime,
  transitionSeq = 0,
  transitionKind = 'none',
  getExpectedTargetTime,
  playbackRate = 1,
  muted,
  audioGain = 1,
  volume = 0.85,
  dspEngine = audioEngine,
  fullViewport = false,
  audioOnly = false,
  reducedMotion = false,
  className = '',
  onVideoEnded,
  onAudioUnlockNeeded,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const snapshotCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const veilRef = useRef<HTMLDivElement | null>(null);
  const activeSrcRef = useRef<string | null>(null);
  const webAudioRoutedRef = useRef(false);
  const unlockBlockedRef = useRef(false);
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const targetTimeRef = useRef(targetTime);
  targetTimeRef.current = targetTime;
  const audioOnlyRef = useRef(audioOnly);
  audioOnlyRef.current = audioOnly;
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;
  const getExpectedRef = useRef(getExpectedTargetTime);
  getExpectedRef.current = getExpectedTargetTime;

  const pendingPlayRef = useRef<Promise<void> | null>(null);
  const lastHardSeekAtRef = useRef<number>(0);
  const lastSeekTargetRef = useRef<number>(-1);
  const isNudgingRef = useRef<boolean>(false);
  const postSkipAlignUntilRef = useRef<number>(0);
  const handledTransitionSeqRef = useRef<number>(transitionSeq);
  const activeTransitionRef = useRef<{
    active: boolean;
    usingSnapshot: boolean;
    kind: MvTransitionKind;
    holdTimer: number | null;
    clearTimer: number | null;
    startedAt: number;
  }>({
    active: false,
    usingSnapshot: false,
    kind: 'none',
    holdTimer: null,
    clearTimer: null,
    startedAt: 0,
  });

  const [isFrameReady, setIsFrameReady] = React.useState(false);

  const isReducedMotionActive = useCallback(() => {
    if (reducedMotionRef.current) return true;
    return Boolean(
      typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    );
  }, []);

  const getLiveDesiredTime = useCallback((): number => {
    const fn = getExpectedRef.current;
    if (fn) {
      const val = fn();
      if (Number.isFinite(val) && val >= 0) return val;
    }
    return targetTimeRef.current;
  }, []);

  const clearTransitionTimers = useCallback(() => {
    const tr = activeTransitionRef.current;
    if (tr.holdTimer !== null) {
      window.clearTimeout(tr.holdTimer);
      tr.holdTimer = null;
    }
    if (tr.clearTimer !== null) {
      window.clearTimeout(tr.clearTimer);
      tr.clearTimer = null;
    }
  }, []);

  const hideTransitionOverlaysImmediately = useCallback(() => {
    clearTransitionTimers();
    activeTransitionRef.current.active = false;
    activeTransitionRef.current.usingSnapshot = false;
    activeTransitionRef.current.kind = 'none';
    const snap = snapshotCanvasRef.current;
    if (snap) {
      snap.style.transition = 'none';
      snap.style.opacity = '0';
      snap.style.display = 'none';
      snap.style.willChange = 'auto';
      snap.style.transform = 'translate3d(0, 0, 0) scale(1)';
      if (snap.width !== 0) snap.width = 0;
      if (snap.height !== 0) snap.height = 0;
    }
    const veil = veilRef.current;
    if (veil) {
      veil.style.transition = 'none';
      veil.style.opacity = '0';
      veil.style.display = 'none';
      veil.style.willChange = 'auto';
    }
    const video = videoRef.current;
    if (video && !audioOnlyRef.current) {
      video.style.transition = 'opacity 220ms ease-out';
      video.style.transform = '';
      video.style.willChange = 'auto';
    }
  }, [clearTransitionTimers]);

  const finishSmoothTransition = useCallback(() => {
    const tr = activeTransitionRef.current;
    if (!tr.active) return;
    if (tr.holdTimer !== null) {
      window.clearTimeout(tr.holdTimer);
      tr.holdTimer = null;
    }
    const timing = getMvTransitionTiming(tr.kind);
    tr.active = false;
    setIsFrameReady(true);

    const video = videoRef.current;
    if (video && !audioOnlyRef.current) {
      video.style.transition = `transform ${timing.dissolveMs}ms cubic-bezier(0.22, 1, 0.36, 1), opacity ${Math.min(280, timing.dissolveMs)}ms ease-out`;
      video.style.transform = 'translate3d(0, 0, 0) scale(1)';
    }

    const snap = snapshotCanvasRef.current;
    const veil = veilRef.current;
    // Double rAF guarantees the newly decoded frame is composited before dissolving the frozen outgoing frame
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (tr.usingSnapshot && snap) {
          snap.style.transition = `opacity ${timing.dissolveMs}ms cubic-bezier(0.22, 1, 0.36, 1), transform ${timing.dissolveMs + 60}ms cubic-bezier(0.22, 1, 0.36, 1)`;
          snap.style.opacity = '0';
          snap.style.transform = timing.outgoingEndTransform;
        }
        if (veil) {
          veil.style.transition = `opacity ${timing.dissolveMs}ms cubic-bezier(0.22, 1, 0.36, 1)`;
          veil.style.opacity = '0';
        }
      });
    });

    if (tr.clearTimer !== null) {
      window.clearTimeout(tr.clearTimer);
    }
    tr.clearTimer = window.setTimeout(() => {
      tr.clearTimer = null;
      tr.usingSnapshot = false;
      tr.kind = 'none';
      // Collapse overlay layers & clear canvas buffer so Chromium restores direct hardware video overlay plane
      if (snap) {
        snap.style.transition = 'none';
        snap.style.opacity = '0';
        snap.style.display = 'none';
        snap.style.willChange = 'auto';
        snap.style.transform = 'translate3d(0, 0, 0) scale(1)';
        if (snap.width !== 0) snap.width = 0;
        if (snap.height !== 0) snap.height = 0;
      }
      if (veil) {
        veil.style.transition = 'none';
        veil.style.opacity = '0';
        veil.style.display = 'none';
        veil.style.willChange = 'auto';
      }
      if (video && !audioOnlyRef.current) {
        video.style.transition = 'opacity 220ms ease-out';
        video.style.transform = '';
        video.style.willChange = 'auto';
      }
    }, timing.dissolveMs + 90);
  }, []);

  const beginSmoothSkipTransition = useCallback(
    (video: HTMLVideoElement, kind: MvTransitionKind) => {
      if (audioOnlyRef.current || kind === 'none' || isReducedMotionActive()) {
        return;
      }
      const tr = activeTransitionRef.current;
      // If a synchronous pre-jump event just captured the outgoing frame right before video.currentTime mutated,
      // keep that pristine pre-seek snapshot instead of re-capturing a mid-seek blank frame.
      if (tr.active && performance.now() - tr.startedAt < 80 && tr.kind === kind) {
        return;
      }
      clearTransitionTimers();

      const timing = getMvTransitionTiming(kind);
      let capturedSnapshot = false;
      const snap = snapshotCanvasRef.current;

      if (
        snap &&
        video.readyState >= 2 &&
        video.videoWidth > 0 &&
        video.videoHeight > 0
      ) {
        try {
          const { width, height } = computeSnapshotDimensions(
            video.videoWidth,
            video.videoHeight,
            1080
          );
          if (snap.width !== width) snap.width = width;
          if (snap.height !== height) snap.height = height;
          const ctx = snap.getContext('2d');
          if (ctx) {
            ctx.drawImage(video, 0, 0, width, height);
            snap.style.transition = 'none';
            snap.style.display = 'block';
            snap.style.opacity = '1';
            snap.style.transform = 'translate3d(0, 0, 0) scale(1)';
            snap.style.willChange = 'transform, opacity';
            capturedSnapshot = true;
          }
        } catch {
          capturedSnapshot = false;
        }
      }

      if (!capturedSnapshot && snap) {
        snap.style.transition = 'none';
        snap.style.opacity = '0';
        snap.style.display = 'none';
        snap.style.willChange = 'auto';
      }

      const veil = veilRef.current;
      if (veil) {
        veil.style.transition = 'none';
        veil.style.display = 'block';
        veil.style.background = timing.veilBackground;
        veil.style.opacity = capturedSnapshot ? '0.52' : '0.88';
        veil.style.willChange = 'opacity';
      }

      video.style.transition = 'none';
      video.style.transform = timing.incomingInitialTransform;
      video.style.willChange = 'transform, opacity';

      tr.active = true;
      tr.usingSnapshot = capturedSnapshot;
      tr.kind = kind;
      tr.startedAt = performance.now();
      tr.holdTimer = window.setTimeout(() => {
        finishSmoothTransition();
      }, timing.maxHoldMs);
    },
    [clearTransitionTimers, finishSmoothTransition, isReducedMotionActive]
  );

  const revealIfAligned = useCallback(
    (video: HTMLVideoElement, fromSeeked = false) => {
      if (video.seeking) return;

      const desired = getLiveDesiredTime();
      const diff = Number.isFinite(desired) ? desired - (video.currentTime || 0) : 0;
      const absDiff = Math.abs(diff);
      const tr = activeTransitionRef.current;

      if (fromSeeked) {
        // Only issue another hard seek if target moved significantly while decoding (e.g. another jump).
        // Small post-decode drift (< 1.1s) is caught up silently via playbackRate so video never double-freezes!
        if (absDiff >= 1.1 && Math.abs(desired - lastSeekTargetRef.current) > 0.65) {
          lastSeekTargetRef.current = desired;
          lastHardSeekAtRef.current = performance.now();
          try {
            video.currentTime = desired;
            return;
          } catch {
            // proceed to reveal
          }
        }

        if (tr.active) {
          finishSmoothTransition();
        } else {
          setIsFrameReady(true);
        }
        return;
      }

      if (!Number.isFinite(desired) || absDiff <= (tr.active ? 1.1 : 0.75)) {
        if (tr.active) {
          finishSmoothTransition();
        } else {
          setIsFrameReady(true);
        }
      }
    },
    [finishSmoothTransition, getLiveDesiredTime]
  );

  // Imperatively update video.src so we can snapshot the outgoing MV frame right BEFORE Chromium clears it on switch
  useLayoutEffect(() => {
    const video = videoRef.current;
    if (!video || !src) return;

    const prevSrc = activeSrcRef.current;
    if (prevSrc === src) return;

    const canDissolveSwitch =
      Boolean(prevSrc) &&
      !audioOnlyRef.current &&
      !isReducedMotionActive() &&
      video.readyState >= 2 &&
      video.videoWidth > 0;

    if (canDissolveSwitch) {
      beginSmoothSkipTransition(video, 'switch');
    } else {
      hideTransitionOverlaysImmediately();
    }

    activeSrcRef.current = src;
    setIsFrameReady(false);
    lastHardSeekAtRef.current = 0;
    lastSeekTargetRef.current = -1;
    postSkipAlignUntilRef.current = 0;
    isNudgingRef.current = false;
    video.src = src;
  }, [
    src,
    beginSmoothSkipTransition,
    hideTransitionOverlaysImmediately,
    isReducedMotionActive,
  ]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const handlePreJump = (ev: Event) => {
      const custom = ev as CustomEvent<{ kind?: MvTransitionKind }>;
      const kind = custom.detail?.kind || 'seek';
      beginSmoothSkipTransition(video, kind);
    };
    video.addEventListener('lumina-mv-pre-jump', handlePreJump);
    return () => {
      video.removeEventListener('lumina-mv-pre-jump', handlePreJump);
      clearTransitionTimers();
    };
  }, [beginSmoothSkipTransition, clearTransitionTimers]);

  const safePlayVideo = (video: HTMLVideoElement) => {
    if (pendingPlayRef.current || !video.paused) return;
    const p = video
      .play()
      .then(() => {
        unlockBlockedRef.current = false;
        onAudioUnlockNeeded?.(false);
        if (!isPlayingRef.current && !video.paused) {
          video.pause();
        }
      })
      .catch((err) => {
        if (
          (err instanceof DOMException && err.name === 'AbortError') ||
          !isPlayingRef.current
        ) {
          return;
        }
        if (!video.muted) {
          unlockBlockedRef.current = true;
          onAudioUnlockNeeded?.(true);
          video.muted = true;
          video.play().catch(() => {});
        }
      })
      .finally(() => {
        if (pendingPlayRef.current === p) {
          pendingPlayRef.current = null;
        }
      });
    pendingPlayRef.current = p;
  };

  const safePauseVideo = (video: HTMLVideoElement) => {
    const pending = pendingPlayRef.current;
    if (pending) {
      pending
        .catch(() => {})
        .finally(() => {
          if (!isPlayingRef.current && !video.paused) {
            video.pause();
          }
        });
      return;
    }
    if (!video.paused) {
      video.pause();
    }
  };

  // Route video audio through the active AudioEngine DSP chain whenever src is local/same-origin
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !src) {
      webAudioRoutedRef.current = false;
      return;
    }
    webAudioRoutedRef.current = dspEngine.attachMvVideoElement(video, src);
  }, [src, dspEngine]);

  // Apply mute, volume, and smooth crossfade gain
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const effectiveGain = muted
      ? 0
      : Math.max(0, Math.min(1, Number.isFinite(audioGain) ? audioGain : 1));

    if (webAudioRoutedRef.current) {
      // Mute the video element whenever MV audio is completely silent (normal song playback)
      // so Chromium disables the video's WSOLA pitch-stretcher & audio resampler during rate nudges.
      const shouldMuteSilent = effectiveGain <= 0.002;
      if (!unlockBlockedRef.current) {
        if (video.muted !== shouldMuteSilent) {
          video.muted = shouldMuteSilent;
        }
      }
      video.volume = 1;
      if (dspEngine !== audioEngine) {
        dspEngine.setTheaterMixGains(0, effectiveGain, 0.018);
      }
    } else {
      video.muted = muted || effectiveGain <= 0.002;
      video.volume = Math.max(0, Math.min(1, volume * effectiveGain));
    }
  }, [src, muted, audioGain, volume, dspEngine]);

  // Auto-unlock Web Audio + unmuted video seamlessly on first user gesture
  useEffect(() => {
    const tryUnlock = () => {
      const video = videoRef.current;
      if (!video) return;
      dspEngine.resumeContext().catch(() => {});
      if (unlockBlockedRef.current) {
        unlockBlockedRef.current = false;
        video.muted = webAudioRoutedRef.current ? false : muted;
        onAudioUnlockNeeded?.(false);
        if (isPlayingRef.current && video.paused) {
          safePlayVideo(video);
        }
      }
    };
    window.addEventListener('pointerdown', tryUnlock, { passive: true });
    window.addEventListener('keydown', tryUnlock, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', tryUnlock);
      window.removeEventListener('keydown', tryUnlock);
    };
  }, [dspEngine, muted, onAudioUnlockNeeded]);

  // Sync play/pause, smooth cross-dissolve skip/seek transitions, tight post-skip alignment, and hysteresis rate nudges
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !src) return;

    const baseRate =
      Number.isFinite(playbackRate) && playbackRate >= 0.85 && playbackRate <= 1.15
        ? playbackRate
        : 1;

    const now = performance.now();
    const isExplicitTransition = transitionSeq !== handledTransitionSeqRef.current;
    if (isExplicitTransition) {
      handledTransitionSeqRef.current = transitionSeq;
      postSkipAlignUntilRef.current = now + POST_SKIP_WINDOW_MS;
    }

    const rawDesired = getLiveDesiredTime();
    // Clamp target within real video duration so an out-of-range offset never triggers an endless seek loop
    const hasVideoDur = Number.isFinite(video.duration) && video.duration > 0.5;
    const desiredTime =
      Number.isFinite(rawDesired) && rawDesired >= 0
        ? hasVideoDur
          ? Math.min(rawDesired, Math.max(0, video.duration - 0.12))
          : rawDesired
        : rawDesired;

    if (Number.isFinite(desiredTime) && desiredTime >= 0) {
      // Never abort an in-flight keyframe seek just because music timeupdate ticked forward!
      if (video.seeking) {
        const seekingToSameTarget =
          lastSeekTargetRef.current >= 0 &&
          Math.abs(desiredTime - lastSeekTargetRef.current) < 0.75;
        if (!isExplicitTransition || seekingToSameTarget) {
          if (isPlaying && video.paused) {
            dspEngine.resumeContext().catch(() => {});
            safePlayVideo(video);
          } else if (!isPlaying) {
            safePauseVideo(video);
          }
          return;
        }
      }

      const diff = desiredTime - (video.currentTime || 0);
      const absDiff = Math.abs(diff);
      const inPostSkipWindow = now < postSkipAlignUntilRef.current;
      const shouldDissolveKind =
        !audioOnly &&
        (transitionKind === 'skip-intro' ||
          transitionKind === 'skip-mid' ||
          (transitionKind === 'seek' && absDiff >= 3.5));

      if (!isPlaying) {
        isNudgingRef.current = false;
        if (absDiff > 0.08) {
          if (isExplicitTransition && shouldDissolveKind) {
            beginSmoothSkipTransition(video, transitionKind);
          }
          try {
            lastSeekTargetRef.current = desiredTime;
            lastHardSeekAtRef.current = now;
            video.currentTime = desiredTime;
          } catch {
            // Ignore seek before metadata is loaded
          }
        }
        if (Math.abs(video.playbackRate - baseRate) > 0.005) {
          video.playbackRate = baseRate;
        }
      } else if (isExplicitTransition && absDiff > 0.18) {
        if (shouldDissolveKind) {
          beginSmoothSkipTransition(video, transitionKind);
        }
        lastSeekTargetRef.current = desiredTime;
        lastHardSeekAtRef.current = now;
        isNudgingRef.current = false;
        try {
          video.currentTime = desiredTime;
        } catch {
          // Ignore seek before metadata is loaded
        }
        if (Math.abs(video.playbackRate - baseRate) > 0.005) {
          video.playbackRate = baseRate;
        }
      } else {
        // Allow silent catch-up up to 1.25s post-seek so GOP decode lag never causes double-freezes
        const hardSeekThreshold = inPostSkipWindow ? 1.25 : 1.05;
        const hardSeekCooldown = 950;
        const isUrgentStartReset = desiredTime <= 0.25 && (video.currentTime || 0) > 0.35;

        if (
          absDiff > hardSeekThreshold ||
          (desiredTime <= 0.25 && absDiff > 0.35)
        ) {
          if (isUrgentStartReset || now - lastHardSeekAtRef.current >= hardSeekCooldown) {
            lastSeekTargetRef.current = desiredTime;
            lastHardSeekAtRef.current = now;
            isNudgingRef.current = false;
            try {
              video.currentTime = desiredTime;
            } catch {
              // Ignore seek before metadata is loaded
            }
          }
          if (Math.abs(video.playbackRate - baseRate) > 0.005) {
            video.playbackRate = baseRate;
          }
        } else if (
          absDiff > (inPostSkipWindow ? 0.14 : 0.18) ||
          (isNudgingRef.current && absDiff > 0.05)
        ) {
          // Quantized fixed catch-up step prevents Chromium from constantly re-clocking playbackRate every frame
          isNudgingRef.current = true;
          const step = absDiff > 0.45 ? 0.08 : 0.04;
          const targetRate = baseRate + (diff > 0 ? step : -step);
          if (Math.abs(video.playbackRate - targetRate) > 0.008) {
            video.playbackRate = targetRate;
          }
        } else {
          isNudgingRef.current = false;
          if (Math.abs(video.playbackRate - baseRate) > 0.005) {
            video.playbackRate = baseRate;
          }
        }
      }
    }

    if (isPlaying) {
      dspEngine.resumeContext().catch(() => {});
      if (video.paused) {
        safePlayVideo(video);
      }
    } else {
      safePauseVideo(video);
    }
  }, [
    src,
    isPlaying,
    targetTime,
    transitionSeq,
    transitionKind,
    playbackRate,
    muted,
    audioOnly,
    dspEngine,
    onAudioUnlockNeeded,
    getLiveDesiredTime,
    beginSmoothSkipTransition,
  ]);

  if (!src) return null;

  return (
    <div
      aria-hidden={audioOnly || undefined}
      className={`${
        audioOnly
          ? 'fixed bottom-0 right-0 -z-10 w-px h-px opacity-0 pointer-events-none select-none overflow-hidden'
          : `${
              fullViewport ? 'fixed inset-0' : 'absolute inset-0'
            } z-0 overflow-hidden pointer-events-none select-none bg-transparent`
      } ${className}`}
      style={
        audioOnly
          ? { contain: 'strict' }
          : {
              transform: 'translateZ(0)',
            }
      }
    >
      <video
        ref={videoRef}
        data-lumina-mv-stage={dspEngine === audioEngine ? 'true' : undefined}
        data-lumina-mv-id={mvId || undefined}
        playsInline
        preload="auto"
        onLoadedMetadata={() => {
          const video = videoRef.current;
          if (!video) return;
          const desired = getLiveDesiredTime();
          if (Number.isFinite(desired) && desired >= 0) {
            if (Math.abs((video.currentTime || 0) - desired) > 0.05) {
              try {
                video.currentTime = desired;
              } catch {
                // ignore
              }
            }
          }
          if (isPlayingRef.current) {
            dspEngine.resumeContext().catch(() => {});
            safePlayVideo(video);
          }
        }}
        onLoadedData={() => {
          const video = videoRef.current;
          if (video) revealIfAligned(video, false);
        }}
        onCanPlay={() => {
          const video = videoRef.current;
          if (video) revealIfAligned(video, false);
        }}
        onSeeked={() => {
          const video = videoRef.current;
          if (video) revealIfAligned(video, true);
        }}
        onEnded={() => onVideoEnded?.()}
        className="w-full h-full object-cover"
        style={{
          opacity: audioOnly ? 0 : isFrameReady ? 1 : 0,
          transition: audioOnly ? 'none' : 'opacity 220ms ease-out',
        }}
      />

      {/* Outgoing-frame cinema cross-dissolve snapshot layer (collapsed via display:none + 0x0 buffer when idle) */}
      {!audioOnly && (
        <>
          <canvas
            ref={snapshotCanvasRef}
            aria-hidden="true"
            className="absolute inset-0 w-full h-full object-cover pointer-events-none select-none"
            style={{
              display: 'none',
              opacity: 0,
              objectFit: 'cover',
              transform: 'translate3d(0, 0, 0) scale(1)',
            }}
          />
          <div
            ref={veilRef}
            aria-hidden="true"
            className="absolute inset-0 pointer-events-none select-none"
            style={{
              display: 'none',
              opacity: 0,
              background:
                'radial-gradient(ellipse 100% 100% at 50% 50%, rgba(18, 10, 20, 0.55) 0%, rgba(8, 5, 10, 0.88) 100%)',
            }}
          />
        </>
      )}
    </div>
  );
});
