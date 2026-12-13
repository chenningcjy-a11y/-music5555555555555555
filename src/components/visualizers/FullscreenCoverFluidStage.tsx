import React, { useEffect, useState } from 'react';
import { Disc3 } from 'lucide-react';

interface FullscreenCoverFluidStageProps {
  coverUrl?: string;
  title: string;
  trackId?: string;
}

export const FullscreenCoverFluidStage: React.FC<FullscreenCoverFluidStageProps> = React.memo(({
  coverUrl,
  title,
}) => {
  // Double-buffered cover swap so switching songs never flashes a blank/dark frame
  const [shownCover, setShownCover] = useState<string | undefined>(coverUrl);
  const [incomingCover, setIncomingCover] = useState<string | undefined>(undefined);
  const [incomingReady, setIncomingReady] = useState(false);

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

  return (
    <div className="relative flex items-center justify-center select-none">
      {/* Plain stationary square album cover with flicker-free crossfade */}
      <div
        className="relative w-[clamp(150px,min(35vh,30vw),340px)] aspect-square shrink-0 rounded-[28px] overflow-hidden bg-[#160812]"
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
      </div>
    </div>
  );
});
