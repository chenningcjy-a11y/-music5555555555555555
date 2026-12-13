import React, { useCallback, useRef } from 'react';
import {
  LiquidButtonMotion,
  LiquidButtonTexture,
  LiquidButtonTint,
} from '../../types/music';

export interface LiquidGlassButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  texture?: LiquidButtonTexture;
  tint?: LiquidButtonTint;
  motion?: LiquidButtonMotion;
  active?: boolean;
  size?: 'sm' | 'md' | 'lg';
  children: React.ReactNode;
}

export const LiquidGlassButton: React.FC<LiquidGlassButtonProps> = ({
  texture = 'crystal',
  tint = 'cover',
  motion = 'jelly',
  active = false,
  size = 'md',
  className = '',
  onPointerMove,
  onPointerLeave,
  children,
  ...rest
}) => {
  const btnRef = useRef<HTMLButtonElement | null>(null);

  // Update pointer-tracked caustic light position directly on DOM (zero React re-renders)
  const handlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      if (motion !== 'static' && btnRef.current) {
        const rect = btnRef.current.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          const x = ((e.clientX - rect.left) / rect.width) * 100;
          const y = ((e.clientY - rect.top) / rect.height) * 100;
          btnRef.current.style.setProperty('--lg-mx', `${x.toFixed(1)}%`);
          btnRef.current.style.setProperty('--lg-my', `${y.toFixed(1)}%`);
        }
      }
      onPointerMove?.(e);
    },
    [motion, onPointerMove]
  );

  const handlePointerLeave = useCallback(
    (e: React.PointerEvent<HTMLButtonElement>) => {
      if (btnRef.current) {
        btnRef.current.style.setProperty('--lg-mx', '50%');
        btnRef.current.style.setProperty('--lg-my', '18%');
      }
      onPointerLeave?.(e);
    },
    [onPointerLeave]
  );

  const sizeClass =
    size === 'lg'
      ? 'min-h-[46px] px-5 py-2.5 text-sm font-semibold gap-2 rounded-full'
      : size === 'sm'
      ? 'min-h-[36px] px-3.5 py-1.5 text-xs font-medium gap-1.5 rounded-full'
      : 'min-h-[42px] px-4 py-2 text-xs sm:text-[13px] font-medium gap-1.5 rounded-full';

  return (
    <button
      ref={btnRef}
      type={rest.type || 'button'}
      data-lg-texture={texture}
      data-lg-tint={tint}
      data-lg-motion={motion}
      data-lg-active={active ? 'true' : 'false'}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      className={`lumina-ios27-glass ${sizeClass} ${className}`}
      {...rest}
    >
      <span className="lumina-ios27-caustic" aria-hidden="true" />
      <span className="lumina-ios27-sheen" aria-hidden="true" />
      <span className="lumina-ios27-content">{children}</span>
    </button>
  );
};
