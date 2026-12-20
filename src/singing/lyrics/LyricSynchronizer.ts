import { LyricLine } from '../../types/music';
import { findActiveLyricIndex } from '../../utils/lrcParser';

/**
 * Synchronizes playback timestamp to the active lyric sentence and notifies
 * cleanly whenever a sentence ends and the next begins.
 */
export class LyricSynchronizer {
  private lastIndex = -1;

  public reset(): void {
    this.lastIndex = -1;
  }

  public update(
    lines: LyricLine[],
    currentTime: number,
    lyricsOffsetMs: number
  ): {
    activeIndex: number;
    previousIndex: number;
    sentenceChanged: boolean;
  } {
    const activeIndex = findActiveLyricIndex(lines, currentTime, lyricsOffsetMs);
    const previousIndex = this.lastIndex;
    const sentenceChanged = activeIndex !== previousIndex;
    if (sentenceChanged) {
      this.lastIndex = activeIndex;
    }
    return { activeIndex, previousIndex, sentenceChanged };
  }

  public get currentIndex(): number {
    return this.lastIndex;
  }
}
