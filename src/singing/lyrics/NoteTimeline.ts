export interface StandardNote {
  note: number; // Standard MIDI note (e.g. 60 = C4)
  startTime: number; // seconds
  endTime: number; // seconds
  lyricIndex: number;
  lyricText: string;
}

export type MelodyReferenceSource =
  | 'imported-json'
  | 'live-harmonic-extraction'
  | 'missing';

export interface MelodyReference {
  trackId: string;
  source: MelodyReferenceSource;
  notes: StandardNote[];
}

const STORAGE_PREFIX = 'lumina_melody_ref_v1:';

/**
 * Loads user-provided standard melody JSON notes from localStorage if available.
 */
export function loadImportedMelodyNotes(trackId: string): StandardNote[] | null {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + trackId);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    const valid = parsed.filter(
      (n): n is StandardNote =>
        Boolean(n) &&
        typeof n === 'object' &&
        typeof (n as StandardNote).note === 'number' &&
        typeof (n as StandardNote).startTime === 'number' &&
        typeof (n as StandardNote).endTime === 'number' &&
        (n as StandardNote).endTime > (n as StandardNote).startTime
    );
    return valid.length > 0 ? valid.sort((a, b) => a.startTime - b.startTime) : null;
  } catch {
    return null;
  }
}

export function saveImportedMelodyNotes(trackId: string, notes: StandardNote[]): boolean {
  try {
    const valid = notes
      .filter((n) => Number.isFinite(n.note) && Number.isFinite(n.startTime) && n.endTime > n.startTime)
      .sort((a, b) => a.startTime - b.startTime);
    if (valid.length === 0) return false;
    localStorage.setItem(STORAGE_PREFIX + trackId, JSON.stringify(valid));
    return true;
  } catch {
    return false;
  }
}

export class NoteTimeline {
  private notes: StandardNote[] = [];
  public source: MelodyReferenceSource = 'missing';

  public loadForTrack(trackId: string): void {
    const imported = loadImportedMelodyNotes(trackId);
    if (imported && imported.length > 0) {
      this.notes = imported;
      this.source = 'imported-json';
    } else {
      this.notes = [];
      this.source = 'live-harmonic-extraction';
    }
  }

  public get hasImportedReference(): boolean {
    return this.source === 'imported-json' && this.notes.length > 0;
  }

  public getNotesInRange(startTime: number, endTime: number): StandardNote[] {
    if (this.notes.length === 0) return [];
    return this.notes.filter((n) => n.endTime > startTime && n.startTime < endTime);
  }

  /**
   * Returns the active reference MIDI note at timestamp `t` from imported standard melody JSON,
   * or 0 if no imported note covers `t`.
   */
  public getStandardMidiAtTime(t: number): number {
    for (let i = 0; i < this.notes.length; i++) {
      const n = this.notes[i];
      if (t >= n.startTime && t <= n.endTime) {
        return n.note;
      }
      if (n.startTime > t) break;
    }
    return 0;
  }

  public getAllNotes(): StandardNote[] {
    return this.notes;
  }
}
