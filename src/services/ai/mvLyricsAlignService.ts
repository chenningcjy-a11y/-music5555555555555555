import { TrackMetadata, TrackMvMeta } from '../../types/music';
import { parseLrc, splitInlineBilingual } from '../../utils/lrcParser';
import { getMvRecordById } from '../storage';
import {
  LocalFullTrackAnalysisResult,
  runLocalFullTrackAnalysis,
} from './localAcousticAnalyzer';

export const LOCAL_AUDIO_AI_ID = '__local_audio_ai__';

export type LocalAudioAlignPreset = 'standard' | 'vocal-focus' | 'phrase-snap';

export interface MvLyricsAlignInputLine {
  index: number;
  text: string;
  translation?: string;
  originalTimeSec: number | null;
  hasStanzaGapBefore?: boolean;
  singUnits?: number;
}

export interface MvLyricsAlignedLine {
  index: number;
  text: string;
  translation?: string;
  mvTimeSec: number;
  songTimeSec: number;
  confidence: 'high' | 'medium' | 'low';
  cue: string;
}

export interface MvWaveformPoint {
  tSec: number;
  level: number; // 0..100 overall MV sound energy
  vocalLevel: number; // 0..100 isolated center vocal energy
}

export interface MvVocalPhraseSegment {
  startSec: number;
  endSec: number;
  onsetSec: number;
  vocalStrength: number; // 0..100
}

export interface MvLyricsAlignResult {
  providerName: string;
  modelUsed: string;
  providerKind: string;
  usedAudioInput: boolean;
  usedVisualFrames: boolean;
  framesAnalyzedCount: number;
  mvHasSingingAudio: boolean;
  introEndSec: number;
  outroStartSec: number;
  summary: string;
  lines: MvLyricsAlignedLine[];
  alignedLrcForSong: string;
  alignedLrcForMv: string;
  mvWaveform?: MvWaveformPoint[];
  vocalPhrases?: MvVocalPhraseSegment[];
}

export function formatLrcTag(sec: number): string {
  const clamped = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(clamped / 60);
  const rem = clamped - mins * 60;
  const secs = Math.floor(rem);
  const cs = Math.min(99, Math.round((rem - secs) * 100));
  return `[${String(mins).padStart(2, '0')}:${String(secs).padStart(
    2,
    '0'
  )}.${String(cs).padStart(2, '0')}]`;
}

export function buildAlignedLrcFromLines(
  lines: MvLyricsAlignedLine[],
  mode: 'song' | 'mv',
  extraOffsetSec = 0,
  maxDurSec?: number
): string {
  return lines
    .map((line) => {
      const baseSec = mode === 'mv' ? line.mvTimeSec : line.songTimeSec;
      let t = Math.max(0, baseSec + extraOffsetSec);
      if (maxDurSec && maxDurSec > 0) {
        t = Math.min(maxDurSec, t);
      }
      const tag = formatLrcTag(t);
      return line.translation
        ? `${tag}${line.text}\n${tag}${line.translation}`
        : `${tag}${line.text}`;
    })
    .join('\n');
}

function countSingableUnits(text: string): number {
  const clean = text.replace(/[\s\p{P}\p{S}]/gu, '');
  if (!clean) return 2;
  const cjk = clean.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || [];
  const latinWords = text.match(/[a-zA-Z0-9']+/g) || [];
  let units = cjk.length;
  for (const w of latinWords) {
    units += Math.max(1, Math.round(w.length / 3.1));
  }
  return Math.max(2, units);
}

export function extractAlignableLyricsLines(
  rawLyrics: string
): MvLyricsAlignInputLine[] {
  const trimmed = (rawLyrics || '').trim();
  if (!trimmed) return [];

  const parsed = parseLrc(trimmed);
  if (parsed.lines.length > 0 && parsed.hasSyncedTimestamps) {
    return parsed.lines.map((l, idx) => {
      const gapBefore =
        idx > 0 && l.time - parsed.lines[idx - 1].time >= 7.5;
      return {
        index: idx,
        text: l.text.trim(),
        translation: l.translation?.trim() || undefined,
        originalTimeSec: l.time >= 0 ? Number(l.time.toFixed(2)) : null,
        hasStanzaGapBefore: gapBefore,
        singUnits: countSingableUnits(l.text),
      };
    });
  }

  const rawLines = trimmed.split(/\r?\n/);
  const out: MvLyricsAlignInputLine[] = [];
  let sawBlankLine = false;

  for (const rawLine of rawLines) {
    const t = rawLine.trim();
    if (!t) {
      if (out.length > 0) sawBlankLine = true;
      continue;
    }
    if (/^\[(?:ti|ar|al|by|offset|re|ve):/i.test(t)) continue;
    const cleaned = t
      .replace(/^\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]\s*/g, '')
      .trim();
    if (!cleaned) continue;
    const { primary, translation } = splitInlineBilingual(cleaned);
    if (!primary) continue;

    out.push({
      index: out.length,
      text: primary,
      translation,
      originalTimeSec: null,
      hasStanzaGapBefore: sawBlankLine,
      singUnits: countSingableUnits(primary),
    });
    sawBlankLine = false;
  }

  return out;
}

function encodeMonoPcmWavBase64(samples: Float32Array, sampleRate: number): string {
  const numSamples = samples.length;
  const dataBytes = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(chunks.join(''));
}

async function decodeMvAudioBuffer(
  mv: TrackMvMeta,
  externalVideoUrl?: string
): Promise<AudioBuffer | null> {
  let arrayBuffer: ArrayBuffer | null = null;
  try {
    if (mv.sourceType === 'local') {
      const rec = await getMvRecordById(mv.id);
      if (rec?.videoBlob && rec.videoBlob.size > 0) {
        arrayBuffer = await rec.videoBlob.arrayBuffer();
      }
    } else if (externalVideoUrl || mv.externalUrl) {
      const resp = await fetch(externalVideoUrl || mv.externalUrl!);
      if (resp.ok) {
        arrayBuffer = await resp.arrayBuffer();
      }
    }
  } catch {
    return null;
  }

  if (!arrayBuffer || arrayBuffer.byteLength === 0) return null;

  const AudioCtx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtx) return null;

  const audioCtx = new AudioCtx();
  try {
    const decoded = await audioCtx.decodeAudioData(arrayBuffer);
    arrayBuffer = null;
    return decoded;
  } catch {
    return null;
  } finally {
    arrayBuffer = null;
    await audioCtx.close().catch(() => {});
  }
}

async function renderCompactWavBase64FromBuffer(
  decoded: AudioBuffer
): Promise<{ audioBase64?: string; audioMimeType?: string }> {
  const dur = decoded.duration || 0;
  if (dur <= 0 || decoded.length === 0) return {};

  const maxRawBytes = 10.5 * 1024 * 1024;
  const maxSamples = Math.floor(maxRawBytes / 2);
  const preferredRate = dur <= 360 ? 12000 : dur <= 540 ? 8000 : 6000;
  const targetRate = Math.max(
    4000,
    Math.min(preferredRate, Math.floor(maxSamples / Math.max(1, dur)))
  );
  const frameCount = Math.max(1, Math.min(maxSamples, Math.floor(dur * targetRate)));

  const offline = new OfflineAudioContext(1, frameCount, targetRate);
  const src = offline.createBufferSource();
  src.buffer = decoded;
  src.connect(offline.destination);
  src.start(0);
  const rendered = await offline.startRendering();
  const mono = rendered.getChannelData(0);

  let peak = 0;
  for (let i = 0; i < mono.length; i += 8) {
    const v = Math.abs(mono[i]);
    if (v > peak) peak = v;
  }
  if (peak < 0.0008) return {};

  return {
    audioBase64: encodeMonoPcmWavBase64(mono, targetRate),
    audioMimeType: 'audio/wav',
  };
}

interface HighResMvVocalAnalysis {
  frameDurSec: number; // 0.05s (20 Hz)
  durationSec: number;
  hasAudio: boolean;
  totalRmsNorm: Float32Array;
  vocalCenterNorm: Float32Array;
  vocalScore: Float32Array;
  vocalOnset: Float32Array;
  waveform: MvWaveformPoint[];
  vocalPhrases: MvVocalPhraseSegment[];
}

function quantile(values: Float32Array, q: number): number {
  if (values.length === 0) return 0;
  const copy = Array.from(values).sort((a, b) => a - b);
  const idx = Math.max(0, Math.min(copy.length - 1, Math.floor(copy.length * q)));
  return copy[idx];
}

function analyzeMvAudioForVocals(
  audioBuffer: AudioBuffer,
  preset: LocalAudioAlignPreset = 'standard'
): HighResMvVocalAnalysis {
  const frameDurSec = 0.05; // 50ms precision
  const sampleRate = audioBuffer.sampleRate || 44100;
  const totalSamples = audioBuffer.length;
  const durationSec = audioBuffer.duration || totalSamples / sampleRate;
  const channelCount = audioBuffer.numberOfChannels;

  if (channelCount === 0 || totalSamples === 0 || durationSec <= 0) {
    return {
      frameDurSec,
      durationSec: 0,
      hasAudio: false,
      totalRmsNorm: new Float32Array(0),
      vocalCenterNorm: new Float32Array(0),
      vocalScore: new Float32Array(0),
      vocalOnset: new Float32Array(0),
      waveform: [],
      vocalPhrases: [],
    };
  }

  const samplesPerFrame = Math.max(64, Math.round(sampleRate * frameDurSec));
  const numFrames = Math.max(1, Math.floor(totalSamples / samplesPerFrame));

  const ch0 = audioBuffer.getChannelData(0);
  const ch1 = channelCount > 1 ? audioBuffer.getChannelData(1) : null;

  // Center-panned human vocal band-pass (260Hz .. 3400Hz) + sub-bass 180Hz
  const alpha180 = 1 - Math.exp((-2 * Math.PI * 180) / sampleRate);
  const alpha260 = 1 - Math.exp((-2 * Math.PI * 260) / sampleRate);
  const alpha3400 = 1 - Math.exp((-2 * Math.PI * 3400) / sampleRate);

  let lpBass = 0;
  let lpCenterHi = 0;
  let lpCenterLo = 0;
  let lpSideHi = 0;
  let lpSideLo = 0;

  const rawTotal = new Float32Array(numFrames);
  const rawCenterVocal = new Float32Array(numFrames);
  const rawSideVocal = new Float32Array(numFrames);
  const rawBass = new Float32Array(numFrames);

  let maxTotal = 0;
  let maxCenter = 0;

  for (let f = 0; f < numFrames; f++) {
    const start = f * samplesPerFrame;
    const end = f === numFrames - 1 ? totalSamples : start + samplesPerFrame;
    const count = Math.max(1, end - start);

    let sumSqTotal = 0;
    let sumSqCenter = 0;
    let sumSqSide = 0;
    let sumSqBass = 0;

    for (let i = start; i < end; i++) {
      const l = ch0[i] || 0;
      const r = ch1 ? ch1[i] || 0 : l;
      const mono = 0.5 * (l + r);
      const side = ch1 ? 0.5 * (l - r) : 0;

      lpBass += alpha180 * (mono - lpBass);
      lpCenterHi += alpha3400 * (mono - lpCenterHi);
      lpCenterLo += alpha260 * (lpCenterHi - lpCenterLo);
      const centerMid = lpCenterHi - lpCenterLo;

      lpSideHi += alpha3400 * (side - lpSideHi);
      lpSideLo += alpha260 * (lpSideHi - lpSideLo);
      const sideMid = lpSideHi - lpSideLo;

      sumSqTotal += mono * mono;
      sumSqCenter += centerMid * centerMid;
      sumSqSide += sideMid * sideMid;
      sumSqBass += lpBass * lpBass;
    }

    const rT = Math.sqrt(sumSqTotal / count);
    const rC = Math.sqrt(sumSqCenter / count);
    const rS = Math.sqrt(sumSqSide / count);
    const rB = Math.sqrt(sumSqBass / count);

    rawTotal[f] = rT;
    rawCenterVocal[f] = rC;
    rawSideVocal[f] = rS;
    rawBass[f] = rB;

    if (rT > maxTotal) maxTotal = rT;
    if (rC > maxCenter) maxCenter = rC;
  }

  const hasAudio = maxTotal > 0.0008;
  const totalDiv = maxTotal > 1e-5 ? maxTotal : 1;
  const centerDiv = maxCenter > 1e-5 ? maxCenter : 1;

  const totalRmsNorm = new Float32Array(numFrames);
  const vocalCenterNorm = new Float32Array(numFrames);
  const rawScore = new Float32Array(numFrames);

  const sidePenalty = preset === 'vocal-focus' ? 1.15 : 0.65;
  const bassPenalty = preset === 'vocal-focus' ? 0.45 : 0.25;

  for (let f = 0; f < numFrames; f++) {
    totalRmsNorm[f] = Math.min(1, Math.pow(rawTotal[f] / totalDiv, 0.75));
    vocalCenterNorm[f] = Math.min(1, Math.pow(rawCenterVocal[f] / centerDiv, 0.72));

    const centerRatio =
      (rawCenterVocal[f] + 1e-5) /
      (rawCenterVocal[f] +
        rawSideVocal[f] * sidePenalty +
        rawBass[f] * bassPenalty +
        1e-5);
    const ratioBoost = preset === 'vocal-focus' ? Math.pow(centerRatio, 1.35) : centerRatio;
    rawScore[f] = vocalCenterNorm[f] * (0.42 + 0.78 * ratioBoost);
  }

  // Normalize vocalScore 0..1 using 96th percentile so single spikes don't crush normal verses
  const p96 = Math.max(0.08, quantile(rawScore, 0.96));
  const vocalScore = new Float32Array(numFrames);
  for (let f = 0; f < numFrames; f++) {
    vocalScore[f] = Math.min(1, rawScore[f] / p96);
  }

  // Smooth slightly (3-frame moving average = 150ms) for stable phrase boundary detection
  const smoothed = new Float32Array(numFrames);
  for (let f = 0; f < numFrames; f++) {
    const a = vocalScore[Math.max(0, f - 1)];
    const b = vocalScore[f];
    const c = vocalScore[Math.min(numFrames - 1, f + 1)];
    smoothed[f] = (a + 2 * b + c) / 4;
  }

  // Compute vocal onset derivative (captures consonant/vowel attack)
  const vocalOnset = new Float32Array(numFrames);
  for (let f = 1; f < numFrames; f++) {
    const prevAvg =
      f >= 3
        ? (smoothed[f - 1] + smoothed[f - 2] + smoothed[f - 3]) / 3
        : smoothed[f - 1];
    vocalOnset[f] = Math.max(0, smoothed[f] - prevAvg);
  }

  // Adaptive vocal phrase detection
  const noiseFloor = quantile(smoothed, 0.18);
  const activeMid = quantile(smoothed, 0.62);
  const threshold = Math.max(
    0.1,
    Math.min(0.42, noiseFloor + (activeMid - noiseFloor) * (preset === 'phrase-snap' ? 0.36 : 0.28))
  );

  const rawBinary = new Uint8Array(numFrames);
  for (let f = 0; f < numFrames; f++) {
    rawBinary[f] = smoothed[f] >= threshold ? 1 : 0;
  }

  // Fill tiny intra-line breath dips shorter than mergeGapFrames
  const mergeGapFrames = preset === 'phrase-snap' ? 4 : 6; // 0.20s vs 0.30s
  let gapStart = -1;
  for (let f = 0; f <= numFrames; f++) {
    const isOff = f < numFrames && rawBinary[f] === 0;
    if (isOff) {
      if (gapStart === -1) gapStart = f;
    } else if (gapStart !== -1) {
      if (gapStart > 0 && f < numFrames && f - gapStart <= mergeGapFrames) {
        for (let k = gapStart; k < f; k++) rawBinary[k] = 1;
      }
      gapStart = -1;
    }
  }

  // Extract vocal phrases >= 0.40s
  const minPhraseFrames = 8; // 0.40s
  const vocalPhrases: MvVocalPhraseSegment[] = [];
  let pStart = -1;
  for (let f = 0; f <= numFrames; f++) {
    const isOn = f < numFrames && rawBinary[f] === 1;
    if (isOn) {
      if (pStart === -1) pStart = f;
    } else if (pStart !== -1) {
      if (f - pStart >= minPhraseFrames) {
        let sumScore = 0;
        let bestOnsetF = pStart;
        let bestOnsetV = -1;
        for (let k = pStart; k < f; k++) {
          sumScore += smoothed[k];
        }
        const searchEnd = Math.min(f - 1, pStart + 7);
        for (let k = Math.max(0, pStart - 2); k <= searchEnd; k++) {
          if (vocalOnset[k] > bestOnsetV) {
            bestOnsetV = vocalOnset[k];
            bestOnsetF = k;
          }
        }
        vocalPhrases.push({
          startSec: Number((pStart * frameDurSec).toFixed(2)),
          endSec: Number((f * frameDurSec).toFixed(2)),
          onsetSec: Number((bestOnsetF * frameDurSec).toFixed(2)),
          vocalStrength: Math.round((sumScore / (f - pStart)) * 100),
        });
      }
      pStart = -1;
    }
  }

  // Build 140-point waveform for visual display
  const maxPoints = 140;
  const step = Math.max(1, Math.ceil(numFrames / maxPoints));
  const waveform: MvWaveformPoint[] = [];
  for (let i = 0; i < numFrames; i += step) {
    let sTotal = 0;
    let sVocal = 0;
    let cnt = 0;
    for (let k = i; k < Math.min(numFrames, i + step); k++) {
      sTotal += totalRmsNorm[k];
      sVocal += smoothed[k];
      cnt++;
    }
    const tSec = Number((((i + cnt / 2) / numFrames) * durationSec).toFixed(1));
    waveform.push({
      tSec,
      level: Math.round((sTotal / Math.max(1, cnt)) * 100),
      vocalLevel: Math.round((sVocal / Math.max(1, cnt)) * 100),
    });
  }

  return {
    frameDurSec,
    durationSec,
    hasAudio,
    totalRmsNorm,
    vocalCenterNorm,
    vocalScore: smoothed,
    vocalOnset,
    waveform,
    vocalPhrases,
  };
}

function alignLyricsFromMvAudioSignals(params: {
  mvAnalysis: HighResMvVocalAnalysis;
  lines: MvLyricsAlignInputLine[];
  localCorrelation: LocalFullTrackAnalysisResult | null;
  songDurationSec: number;
  preset: LocalAudioAlignPreset;
}): {
  introEndSec: number;
  outroStartSec: number;
  alignedLines: MvLyricsAlignedLine[];
  summary: string;
} {
  const { mvAnalysis, lines, localCorrelation, songDurationSec, preset } = params;
  const mvDur = mvAnalysis.durationSec;
  const nFrames = mvAnalysis.vocalScore.length;
  const dt = mvAnalysis.frameDurSec;

  // 1. Determine singing window [introEndSec .. outroStartSec]
  let introEndSec = 0;
  let outroStartSec = mvDur;

  const hasReliableCrossMatch = Boolean(
    localCorrelation &&
      localCorrelation.songHasAudio &&
      localCorrelation.mvHasAudio &&
      localCorrelation.peakCorrelation >= 0.34
  );

  if (hasReliableCrossMatch && localCorrelation) {
    introEndSec = localCorrelation.intro.recommended
      ? localCorrelation.intro.introEndSec
      : 0;
    outroStartSec = localCorrelation.outro.recommended
      ? localCorrelation.outro.outroStartSec
      : Math.min(mvDur, introEndSec + songDurationSec);
  } else if (mvAnalysis.vocalPhrases.length > 0) {
    const firstPhrase = mvAnalysis.vocalPhrases[0];
    const lastPhrase = mvAnalysis.vocalPhrases[mvAnalysis.vocalPhrases.length - 1];
    introEndSec =
      firstPhrase.onsetSec >= 2.2 ? Math.max(0, firstPhrase.onsetSec - 0.35) : 0;
    outroStartSec =
      mvDur - lastPhrase.endSec >= 2.2
        ? Math.min(mvDur, lastPhrase.endSec + 0.5)
        : mvDur;
  }

  introEndSec = Number(Math.max(0, Math.min(mvDur * 0.65, introEndSec)).toFixed(2));
  outroStartSec = Number(
    Math.max(introEndSec + 4, Math.min(mvDur, outroStartSec)).toFixed(2)
  );

  // First sung vocal entrance inside [introEndSec, outroStartSec]
  const firstPhraseInBody = mvAnalysis.vocalPhrases.find(
    (p) => p.endSec > introEndSec + 0.5 && p.startSec < outroStartSec - 1
  );
  const lastPhraseInBody = [...mvAnalysis.vocalPhrases]
    .reverse()
    .find((p) => p.startSec >= introEndSec && p.startSec < outroStartSec - 0.5);

  const singStartSec = firstPhraseInBody
    ? Math.max(introEndSec, firstPhraseInBody.onsetSec)
    : introEndSec;
  const singEndSec = lastPhraseInBody
    ? Math.min(outroStartSec, Math.max(singStartSec + 2, lastPhraseInBody.endSec - 0.8))
    : Math.max(singStartSec + 2, outroStartSec - 1.5);

  const startF = Math.max(0, Math.min(nFrames - 1, Math.floor(singStartSec / dt)));
  const endF = Math.max(startF + 1, Math.min(nFrames, Math.ceil(singEndSec / dt)));

  // 2. Build cumulative vocal activity integral across [startF .. endF]
  // Instrumental interludes or quiet pauses accumulate very little vocal weight, so lyrics naturally pause there!
  const cumVocal = new Float64Array(endF - startF + 1);
  const baselineFloor = quantile(mvAnalysis.vocalScore, 0.2);
  for (let i = 0; i < endF - startF; i++) {
    const f = startF + i;
    const activeVocal = Math.max(0.015, mvAnalysis.vocalScore[f] - baselineFloor * 0.75);
    // Boost weight when vocal score is clearly singing
    const weight = Math.pow(activeVocal, 1.35);
    cumVocal[i + 1] = cumVocal[i] + weight;
  }
  const totalVocalWeight = Math.max(1e-6, cumVocal[cumVocal.length - 1]);

  // 3. Gather candidate sharp vocal-onset timestamps inside the MV audio
  const onsetCandidates: Array<{ timeSec: number; strength: number; isPhraseBoundary: boolean }> =
    [];
  for (const ph of mvAnalysis.vocalPhrases) {
    if (ph.onsetSec >= singStartSec - 0.3 && ph.onsetSec <= singEndSec) {
      onsetCandidates.push({
        timeSec: ph.onsetSec,
        strength: Math.max(0.5, ph.vocalStrength / 100),
        isPhraseBoundary: true,
      });
    }
  }
  // Also collect local vocal-onset peaks spaced >= 0.7s apart inside long continuous chorus phrases
  for (let f = startF + 2; f < endF - 2; f++) {
    const val = mvAnalysis.vocalOnset[f];
    if (
      val > 0.08 &&
      val >= mvAnalysis.vocalOnset[f - 1] &&
      val >= mvAnalysis.vocalOnset[f + 1]
    ) {
      const tSec = Number((f * dt).toFixed(2));
      const tooClose = onsetCandidates.some((c) => Math.abs(c.timeSec - tSec) < 0.55);
      if (!tooClose) {
        onsetCandidates.push({
          timeSec: tSec,
          strength: Math.min(1, val * 2.5),
          isPhraseBoundary: false,
        });
      }
    }
  }
  onsetCandidates.sort((a, b) => a.timeSec - b.timeSec);

  // 4. Syllable-weighted distribution along cumulative MV vocal weight + snap to vocal onsets
  const totalUnits = lines.reduce((acc, l) => acc + (l.singUnits || 4), 0);
  let cumUnits = 0;

  const midBreaks =
    hasReliableCrossMatch && localCorrelation ? localCorrelation.midBreaks : [];

  const toSongTime = (mvT: number): number => {
    let elapsedBreak = 0;
    for (const brk of midBreaks) {
      if (mvT >= brk.mvEndSec) {
        elapsedBreak += brk.mvEndSec - brk.mvStartSec;
      } else if (mvT > brk.mvStartSec) {
        return brk.audioTriggerSec;
      }
    }
    return Math.max(0, Math.min(songDurationSec || mvDur, mvT - introEndSec - elapsedBreak));
  };

  const alignedLines: MvLyricsAlignedLine[] = [];
  let prevMvTime = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const units = line.singUnits || 4;
    const targetFrac = cumUnits / Math.max(1, totalUnits);
    cumUnits += units;

    // Extra stanza pause preference if blank line preceded this section
    const targetVocalMass = targetFrac * totalVocalWeight;
    let lo = 0;
    let hi = cumVocal.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cumVocal[mid] < targetVocalMass) lo = mid + 1;
      else hi = mid;
    }
    const anchorMvTime = singStartSec + lo * dt;

    // Search nearest genuine MV vocal onset within +/- window
    const minNextMv =
      i === 0
        ? Math.max(0, singStartSec - 0.1)
        : prevMvTime + Math.max(0.65, Math.min(1.6, (lines[i - 1].singUnits || 4) * 0.11));

    const searchRadius = preset === 'phrase-snap' ? 2.4 : 1.9;
    let bestMvTime = Math.max(minNextMv, anchorMvTime);
    let bestScore = -1e9;
    let bestIsBoundary = false;
    let snapped = false;

    for (const cand of onsetCandidates) {
      if (cand.timeSec < minNextMv) continue;
      const dist = Math.abs(cand.timeSec - anchorMvTime);
      if (dist > searchRadius) continue;

      const stanzaBonus =
        line.hasStanzaGapBefore && cand.isPhraseBoundary ? 0.45 : 0;
      const boundaryBonus = cand.isPhraseBoundary ? 0.25 : 0;
      const score =
        cand.strength * 0.65 +
        boundaryBonus +
        stanzaBonus -
        (dist / searchRadius) * 0.72;

      if (score > bestScore) {
        bestScore = score;
        bestMvTime = cand.timeSec;
        bestIsBoundary = cand.isPhraseBoundary;
        snapped = true;
      }
    }

    bestMvTime = Number(Math.max(0, Math.min(mvDur - 0.2, bestMvTime)).toFixed(2));
    if (i > 0 && bestMvTime <= prevMvTime + 0.15) {
      bestMvTime = Number(Math.min(mvDur - 0.1, prevMvTime + 0.35).toFixed(2));
      snapped = false;
    }
    prevMvTime = bestMvTime;

    const songTimeSec = Number(toSongTime(bestMvTime).toFixed(2));

    const confidence: 'high' | 'medium' | 'low' =
      snapped && bestIsBoundary ? 'high' : snapped ? 'medium' : 'low';

    const cue =
      i === 0 && snapped
        ? `听辨首个唱段起音 (${bestMvTime.toFixed(1)}s)`
        : snapped && bestIsBoundary
        ? 'MV 换气停顿后新乐句起唱'
        : snapped
        ? '匹配 MV 人声波形起音峰值'
        : '按人声能量密度与字数节奏衔接';

    alignedLines.push({
      index: i,
      text: line.text,
      translation: line.translation,
      mvTimeSec: bestMvTime,
      songTimeSec,
      confidence,
      cue,
    });
  }

  const highCount = alignedLines.filter((l) => l.confidence === 'high').length;
  const presetName =
    preset === 'vocal-focus'
      ? '人声强化提取模式'
      : preset === 'phrase-snap'
      ? '紧密换气切分模式'
      : '标准均衡听音模式';

  const summary = `已通过内置声学引擎（${presetName}，免 API）直接解析并听辨整部 MV 音轨：识别出 ${mvAnalysis.vocalPhrases.length} 处连续人声演唱乐句，首句人声切入约在 MV ${singStartSec.toFixed(1)}s${
    introEndSec > 0.5 ? `（含约 ${introEndSec.toFixed(1)}s 前奏/前瞻）` : ''
  }，共完成 ${alignedLines.length} 句歌词对轨（其中 ${highCount} 句精准卡准换气/起唱点）。`;

  return {
    introEndSec,
    outroStartSec,
    alignedLines,
    summary,
  };
}

async function captureLabeledMvKeyframes(
  videoUrl: string,
  durationSec: number,
  frameCount = 14
): Promise<{ timestampSec: number; mimeType: string; base64Data: string }[]> {
  if (!videoUrl || durationSec <= 0) return [];

  const timestamps: number[] = [];
  for (let i = 0; i < frameCount; i++) {
    const t = ((i + 0.5) / frameCount) * Math.max(1, durationSec - 0.5);
    timestamps.push(Number(Math.max(0.3, Math.min(durationSec - 0.3, t)).toFixed(1)));
  }

  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    if (!videoUrl.startsWith('blob:') && !videoUrl.startsWith('data:')) {
      video.crossOrigin = 'anonymous';
    }

    const canvas = document.createElement('canvas');
    canvas.width = 384;
    canvas.height = 216;
    const ctx = canvas.getContext('2d');

    const captured: { timestampSec: number; mimeType: string; base64Data: string }[] = [];
    let settled = false;

    const cleanup = () => {
      video.pause();
      video.removeAttribute('src');
      video.load();
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(overallTimer);
      cleanup();
      resolve(captured);
    };

    const overallTimer = window.setTimeout(finish, 10000);

    const captureNext = async (idx: number) => {
      if (settled || idx >= timestamps.length || !ctx) {
        finish();
        return;
      }
      const target = timestamps[idx];
      await new Promise<void>((resSeek) => {
        let seekDone = false;
        const tId = window.setTimeout(() => {
          if (!seekDone) {
            seekDone = true;
            resSeek();
          }
        }, 850);

        const onSeeked = () => {
          if (seekDone) return;
          seekDone = true;
          window.clearTimeout(tId);
          video.removeEventListener('seeked', onSeeked);
          try {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const mm = Math.floor(target / 60);
            const ss = (target % 60).toFixed(1).padStart(4, '0');
            ctx.fillStyle = 'rgba(0, 0, 0, 0.72)';
            ctx.fillRect(6, 6, 134, 22);
            ctx.fillStyle = '#ffffff';
            ctx.font = 'bold 12px monospace';
            ctx.fillText(`${String(mm).padStart(2, '0')}:${ss} (${target.toFixed(1)}s)`, 12, 21);

            const dataUrl = canvas.toDataURL('image/jpeg', 0.56);
            const base64 = dataUrl.split(',')[1];
            if (base64 && base64.length > 50) {
              captured.push({
                timestampSec: target,
                mimeType: 'image/jpeg',
                base64Data: base64,
              });
            }
          } catch {
            // ignore CORS tainted frame
          }
          resSeek();
        };

        video.addEventListener('seeked', onSeeked, { once: true });
        try {
          video.currentTime = target;
        } catch {
          window.clearTimeout(tId);
          seekDone = true;
          resSeek();
        }
      });

      await captureNext(idx + 1);
    };

    video.onloadeddata = () => {
      void captureNext(0);
    };
    video.onerror = () => {
      finish();
    };
    video.src = videoUrl;
  });
}

export async function runAiMvLyricsAlignment(params: {
  providerId?: string;
  model?: string;
  localPreset?: LocalAudioAlignPreset;
  track: TrackMetadata;
  mv: TrackMvMeta;
  mvVideoUrl: string;
  rawLyrics: string;
  mvDurationSec: number;
  songDurationSec: number;
  includeVisualFrames?: boolean;
  signal?: AbortSignal;
  onStageProgress?: (stageLabel: string, progressPct: number) => void;
}): Promise<MvLyricsAlignResult> {
  const {
    providerId,
    model,
    localPreset = 'standard',
    track,
    mv,
    mvVideoUrl,
    rawLyrics,
    mvDurationSec,
    songDurationSec,
    includeVisualFrames = false,
    signal,
    onStageProgress,
  } = params;

  const lyricsLines = extractAlignableLyricsLines(rawLyrics);
  if (lyricsLines.length === 0) {
    throw new Error('请先输入或选择有效的歌词文本后再开始对齐');
  }

  onStageProgress?.('1/4 正在读取并解码 MV 音频轨道...', 15);
  const mvBuffer = await decodeMvAudioBuffer(mv, mvVideoUrl);
  if (signal?.aborted) {
    throw new DOMException('已取消任务', 'AbortError');
  }

  if (!mvBuffer) {
    throw new Error(
      '未能解码该 MV 的声音轨道（视频可能不含音轨或外链受浏览器跨域限制），建议导入本地 MP4/WebM 视频后重试。'
    );
  }

  onStageProgress?.('2/4 正在听辨 MV 人声演唱频段与乐句换气停顿...', 42);
  const mvAnalysis = analyzeMvAudioForVocals(mvBuffer, localPreset);
  if (!mvAnalysis.hasAudio) {
    throw new Error('检测到该 MV 音频轨道全程静音，无法根据 MV 声音对照歌词。');
  }

  let localCorrelation: LocalFullTrackAnalysisResult | null = null;
  try {
    localCorrelation = await runLocalFullTrackAnalysis({
      track,
      mv,
      mvDurationSec: mvAnalysis.durationSec || mvDurationSec,
      songDurationSec,
      preset: 'standard',
    });
  } catch {
    localCorrelation = null;
  }

  if (signal?.aborted) {
    throw new DOMException('已取消任务', 'AbortError');
  }

  // Zero-API Built-in Audio Alignment Engine (no API key required!)
  if (!providerId || providerId === LOCAL_AUDIO_AI_ID) {
    onStageProgress?.('3/4 正在按 MV 人声起音与歌词字数节奏进行动态对轨...', 75);
    const localAligned = alignLyricsFromMvAudioSignals({
      mvAnalysis,
      lines: lyricsLines,
      localCorrelation,
      songDurationSec: songDurationSec || track.duration || mvAnalysis.durationSec,
      preset: localPreset,
    });

    const effectiveSongDur =
      songDurationSec || track.duration || mvAnalysis.durationSec;

    onStageProgress?.('4/4 已完成 MV 声音识别与歌词对齐', 100);
    return {
      providerName: '内置音频 AI 引擎（免 API）',
      modelUsed:
        localPreset === 'vocal-focus'
          ? 'Lumina-VocalIso-DP'
          : localPreset === 'phrase-snap'
          ? 'Lumina-PhraseSnap-DP'
          : 'Lumina-VocalListen-DP',
      providerKind: 'builtin-local-audio',
      usedAudioInput: true,
      usedVisualFrames: false,
      framesAnalyzedCount: 0,
      mvHasSingingAudio: true,
      introEndSec: localAligned.introEndSec,
      outroStartSec: localAligned.outroStartSec,
      summary: localAligned.summary,
      lines: localAligned.alignedLines,
      alignedLrcForSong: buildAlignedLrcFromLines(
        localAligned.alignedLines,
        'song',
        0,
        effectiveSongDur
      ),
      alignedLrcForMv: buildAlignedLrcFromLines(
        localAligned.alignedLines,
        'mv',
        0,
        mvAnalysis.durationSec
      ),
      mvWaveform: mvAnalysis.waveform,
      vocalPhrases: mvAnalysis.vocalPhrases,
    };
  }

  // Cloud AI mode (Google Built-in Gemini or User Custom Provider)
  onStageProgress?.('3/4 正在准备 MV 演唱音轨与人声乐句时间表供云端 AI 精听...', 65);
  const wavPayload = await renderCompactWavBase64FromBuffer(mvBuffer);

  const frames = includeVisualFrames
    ? await captureLabeledMvKeyframes(mvVideoUrl, mvAnalysis.durationSec || mvDurationSec, 14)
    : [];

  if (signal?.aborted) {
    throw new DOMException('已取消任务', 'AbortError');
  }

  onStageProgress?.('4/4 云端 AI 正在结合 MV 声音与人声乐句对照歌词...', 84);

  const res = await fetch('/api/ai/tasks/mv-lyrics-align', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    signal,
    body: JSON.stringify({
      providerId,
      model,
      trackTitle: track.title,
      artistName: track.artist,
      mvTitle: mv.title,
      mvDurationSec: mvAnalysis.durationSec || mvDurationSec,
      songDurationSec: songDurationSec || track.duration || mvAnalysis.durationSec,
      lyricsLines,
      audioBase64: wavPayload.audioBase64,
      audioMimeType: wavPayload.audioMimeType,
      frames,
      mvVocalPhrases: mvAnalysis.vocalPhrases.slice(0, 90),
      mvEnergyTimeline: mvAnalysis.waveform.slice(0, 100),
      songEnergyTimeline: localCorrelation?.songEnergyTimeline || [],
      mvSilenceSegments: localCorrelation?.mvSilenceSegments || [],
      alignmentHint: localCorrelation
        ? {
            estimatedIntroEndSec: localCorrelation.intro.recommended
              ? localCorrelation.intro.introEndSec
              : 0,
            estimatedOutroStartSec: localCorrelation.outro.outroStartSec,
            estimatedGlobalLagSec:
              localCorrelation.plateaus.length > 0
                ? Number(localCorrelation.plateaus[0].lagSec.toFixed(2))
                : undefined,
          }
        : null,
    }),
  });

  const text = await res.text();
  const trimmed = text.trim();
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  if (
    contentType.includes('text/html') ||
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<html')
  ) {
    throw new Error('当前为纯静态环境，后端 AI 代理接口不可用');
  }

  let json: Record<string, unknown> = {};
  try {
    json = trimmed ? (JSON.parse(trimmed) as Record<string, unknown>) : {};
  } catch {
    throw new Error(`AI 服务返回无效响应 (${res.status})`);
  }

  if (!res.ok) {
    throw new Error(
      typeof json.error === 'string' && json.error
        ? json.error
        : `AI 对齐失败 (${res.status})`
    );
  }

  const result = json as unknown as MvLyricsAlignResult;
  return {
    ...result,
    mvWaveform: mvAnalysis.waveform,
    vocalPhrases: mvAnalysis.vocalPhrases,
  };
}
