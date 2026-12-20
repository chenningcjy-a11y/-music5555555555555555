export { SingingEngine } from './core/SingingEngine';
export { SingingController } from './core/SingingController';
export { AudioResourceManager } from './core/AudioResourceManager';
export { AudioCapture } from './audio/AudioCapture';
export { AudioAnalyzer } from './audio/AudioAnalyzer';
export { NoiseFilter } from './audio/NoiseFilter';
export {
  detectPitchYin,
  extractReferenceVocalPitchMidi,
  hzToMidi,
  midiToNoteName,
  computeCentsDelta,
  foldedSemitoneDistance,
  alignOctaveToRef,
} from './audio/PitchDetector';
export { NoteTimeline, loadImportedMelodyNotes, saveImportedMelodyNotes } from './lyrics/NoteTimeline';
export { segmentSentences } from './lyrics/SentenceSegmenter';
export { LyricSynchronizer } from './lyrics/LyricSynchronizer';
export { centsToAccuracy, computePitchScore } from './scoring/PitchScorer';
export { computeRhythmScore } from './scoring/RhythmScorer';
export { computeStabilityScore } from './scoring/StabilityScorer';
export {
  createSentenceAccumulator,
  settleSentence,
  scoreToHitLabel,
} from './scoring/SentenceScorer';
export {
  buildFinalScoreSummary,
  getSingingBestForTrack,
  saveSingingBestForTrack,
  loadAllSingingBests,
  scoreToGrade,
} from './scoring/FinalScore';
export { PitchChart } from './visualization/PitchChart';
export { animateScoreValue } from './visualization/ScoreAnimation';
export { computeSingingProgressPct } from './visualization/SingingProgress';

export type { MicCaptureStatus, MicProcessingMode } from './audio/AudioCapture';
export type { SingingLiveSnapshot } from './core/SingingEngine';
export type { SentenceScoreResult, SingingHitLabel } from './scoring/SentenceScorer';
export type { FinalScoreSummary, SingingGrade } from './scoring/FinalScore';
export type { StandardNote, MelodyReferenceSource } from './lyrics/NoteTimeline';
