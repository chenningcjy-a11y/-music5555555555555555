import React, { useEffect, useRef, useState } from 'react';
import { Camera, Disc3 } from 'lucide-react';
import type { JumpDirection } from '../../utils/motionTransitions';

interface FullscreenCoverFluidStageProps {
  coverUrl?: string;
  title: string;
  trackId?: string;
  seekJumpSeq?: number;
  seekJumpDirection?: JumpDirection;
  reducedMotion?: boolean;
  onChangeCover?: (file: File) => void;
}

export const FullscreenCoverFluidStage: React.FC<FullscreenCoverFluidStageProps> = React.memo(({
  coverUrl,
  title,
  seekJumpSeq = 0,
  seekJumpDirection = 'none',
  reducedMotion = false,
  onChangeCover,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  // Double-buffered cover swap so switching songs never flashes a blank/dark frame
  const [shownCover, setShownCover] = useState<string | undefined>(coverUrl);
  const [incomingCover, setIncomingCover] = useState<string | undefined>(undefined);
  const [incomingReady, setIncomingReady] = useState(false);
  const lastHandledJumpSeqRef = useRef(seekJumpSeq);
  const [jumpBurst, setJumpBurst] = useState<{
    seq: number;
    dir: JumpDirection;
  } | null>(null);

  useEffect(() => {
    if (
      seekJumpSeq > 0 &&
      seekJumpSeq !== lastHandledJumpSeqRef.current &&
      seekJumpDirection !== 'none' &&
      !reducedMotion
    ) {
      lastHandledJumpSeqRef.current = seekJumpSeq;
      setJumpBurst({ seq: seekJumpSeq, dir: seekJumpDirection });
      const timer = window.setTimeout(() => {
        setJumpBurst((cur) => (cur?.seq === seekJumpSeq ? null : cur));
      }, 560);
      return () => window.clearTimeout(timer);
    }
    lastHandledJumpSeqRef.current = seekJumpSeq;
  }, [seekJumpSeq, seekJumpDirection, reducedMotion]);

  useEffect(() => {
    if (!coverUrl) {
      setShownCover(undefined);
      setIncomingCover(undefined);
      setIncomingReady(false);
      return;
    }
    if (coverUrl === shownCover) {
      setIncomingCover(undefined);
      setIncomingReady(false);
      return;
    }
    if (!shownCover) {
      setShownCover(coverUrl);
      return;
    }
    setIncomingReady(false);
    setIncomingCover(coverUrl);
  }, [coverUrl, shownCover]);

  const handleIncomingLoad = () => {
    setIncomingReady(true);
    if (incomingCover) {
      const committed = incomingCover;
      window.setTimeout(() => {
        setShownCover(committed);
        setIncomingCover((cur) => (cur === committed ? undefined : cur));
        setIncomingReady(false);
      }, 280);
    }
  };

  const jumpClass =
    jumpBurst?.dir === 'forward'
      ? 'lumina-cover-jump-forward'
      : jumpBurst?.dir === 'backward'
      ? 'lumina-cover-jump-backward'
      : '';

  return (
    <div className="relative flex items-center justify-center select-none group">
      {/* Stationary album cover frame with subtle GPU spring response on long playback time-jumps */}
      <div
        key={jumpBurst ? `cover-jump-${jumpBurst.seq}` : 'cover-idle'}
        className={`relative w-[clamp(150px,min(35vh,30vw),340px)] aspect-square shrink-0 rounded-[28px] overflow-hidden bg-[#160812] ${jumpClass}`}
        style={{
          boxShadow:
            '0 24px 64px rgba(0, 0, 0, 0.65), 0 8px 24px rgba(0, 0, 0, 0.42)',
          transform: 'translateZ(0)',
        }}
      >
        {!shownCover && !incomingCover && (
          <div
            className="absolute inset-0 flex items-center justify-center"
            style={{
              background:
                'linear-gradient(145deg, rgba(255,255,255,0.08), rgba(0,0,0,0.55))',
            }}
          >
            <Disc3 className="w-16 h-16 text-white/35" />
          </div>
        )}

        {shownCover && (
          <img
            src={shownCover}
            alt={title}
            referrerPolicy="no-referrer"
            draggable={false}
            onError={() => setShownCover(undefined)}
            className="absolute inset-0 w-full h-full object-cover block"
          />
        )}

        {incomingCover && (
          <img
            src={incomingCover}
            alt={title}
            referrerPolicy="no-referrer"
            draggable={false}
            onLoad={handleIncomingLoad}
            onError={() => {
              setIncomingCover(undefined);
              setIncomingReady(false);
            }}
            className="absolute inset-0 w-full h-full object-cover block"
            style={{
              opacity: incomingReady ? 1 : 0,
              transition: 'opacity 260ms ease-out',
              willChange: 'opacity',
            }}
          />
        )}

        {jumpBurst && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-0 w-1/2 lumina-cover-jump-sheen"
            style={{
              background:
                'linear-gradient(90deg, transparent 0%, rgba(255,255,255,0.22) 50%, transparent 100%)',
            }}
          />
        )}

        {onChangeCover && (
          <>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) onChangeCover(file);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              title="更换专辑封面"
              aria-label="更换专辑封面"
              className="absolute right-3 bottom-3 w-9 h-9 rounded-full bg-black/55 hover:bg-black/75 border border-white/20 text-white/90 flex items-center justify-center backdrop-blur-md opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity cursor-pointer"
            >
              <Camera className="w-4 h-4" />
            </button>
          </>
        )}
      </div>
    </div>
  );
});
