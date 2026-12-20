import { LyricLine } from '../../types/music';
import { NoteTimeline, StandardNote } from './NoteTimeline';

export interface SingingSentence {
  lineIndex: number;
  text: string;
  translation?: string;
  startTime: number;
  endTime: number;
  standardNotes: StandardNote[];
}

/**
 * Splits parsed LRC lyrics into discrete sentence scoring units with start/end bounds
 * and attached standard melody notes (if imported for the current track).
 */
export function segmentSentences(
  lines: LyricLine[],
  trackDuration: number,
  lyricsOffsetMs: number,
  noteTimeline: NoteTimeline
): SingingSentence[] {
  const offsetSec = (lyricsOffsetMs || 0) / 1000;
  const cleaned = lines.filter((l) => l.text.trim().length > 0);
  if (cleaned.length === 0) return [];

  return cleaned.map((line, idx) => {
    const startTime = Math.max(0, line.time + offsetSec);
    const nextLine = cleaned[idx + 1];
    const endTime = nextLine
      ? Math.max(startTime + 0.5, nextLine.time + offsetSec)
      : Math.max(startTime + 2.0, trackDuration > 0 ? trackDuration : startTime + 6.0);

    return {
      lineIndex: idx,
      text: line.text.trim(),
      translation: line.translation,
      startTime,
      endTime,
      standardNotes: noteTimeline.getNotesInRange(startTime, endTime),
    };
  });
}
