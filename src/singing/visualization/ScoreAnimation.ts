/**
 * Smooth easeOutCubic score count-up helper for sentence settlement feedback.
 */
export function animateScoreValue(
  target: number,
  durationMs: number,
  onUpdate: (value: number) => void
): () => void {
  const safeTarget = Math.max(0, Math.min(1000, Math.round(target)));
  if (safeTarget === 0 || durationMs <= 0) {
    onUpdate(safeTarget);
    return () => {};
  }

  let rafId = 0;
  let cancelled = false;
  const start = performance.now();

  const step = (now: number) => {
    if (cancelled) return;
    const progress = Math.min(1, (now - start) / durationMs);
    const eased = 1 - Math.pow(1 - progress, 3);
    onUpdate(Math.round(safeTarget * eased));
    if (progress < 1) {
      rafId = requestAnimationFrame(step);
    }
  };

  rafId = requestAnimationFrame(step);
  return () => {
    cancelled = true;
    cancelAnimationFrame(rafId);
  };
}
