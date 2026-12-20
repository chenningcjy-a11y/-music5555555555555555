import { AudioCapture } from '../audio/AudioCapture';

/**
 * Deterministic lifecycle manager for microphone streams, AudioWorklet nodes,
 * and mobile visibility resume hooks. Ensures zero leaked mic handles on exit or route change.
 */
export class AudioResourceManager {
  public readonly capture: AudioCapture;
  private visibilityHandler: (() => void) | null = null;

  constructor(capture: AudioCapture) {
    this.capture = capture;
  }

  public attachVisibilityGuard(): void {
    this.detachVisibilityGuard();
    this.visibilityHandler = () => {
      if (document.visibilityState === 'visible') {
        void this.capture.ensureResumed();
      }
    };
    document.addEventListener('visibilitychange', this.visibilityHandler);
  }

  public detachVisibilityGuard(): void {
    if (this.visibilityHandler) {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
      this.visibilityHandler = null;
    }
  }

  public releaseAll(): void {
    this.detachVisibilityGuard();
    this.capture.stop();
  }
}
