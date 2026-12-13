import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Award,
  Mic,
  MicOff,
  Pause,
  Play,
  RotateCcw,
  Square,
  Volume2,
} from 'lucide-react';
import { audioEngine } from '../audio/AudioEngine';
import { useMusic, usePlaybackTime } from '../context/MusicContext';
import { formatTime } from '../utils/constants';
import {
  buildKaraokeSummary,
  detectPitchAndEnergy,
  extractReferenceVocalPitchMidi,
  foldedSemitoneDistance,
  getKaraokeBestForTrack,
  hzToMidi,
  KaraokeHitLabel,
  KaraokeLineResult,
  KaraokeSummary,
  lineScoreToLabel,
  pitchDistanceToAccuracy,
} from '../utils/karaokeEngine';
import { findActiveLyricIndex, parseLrc } from '../utils/lrcParser';

interface PitchSample {
  t: number;
  refMidi: number;
  userMidi: number;
  hitQuality: number;
  isPerfect: boolean;
}

interface SparkleParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  hue: string;
}

interface LineAccumulator {
  lineIndex: number;
  text: string;
  pitchSum: number;
  pitchFrames: number;
  contourSum: number;
  contourFrames: number;
  rhythmHits: number;
  rhythmFrames: number;
  offGapVoiceFrames: number;
  breathSum: number;
  breathFrames: number;
  claritySum: number;
  clarityFrames: number;
  stabilitySum: number;
  stabilityFrames: number;
  voiceFrames: number;
  totalFrames: number;
  lastRms: number;
  lastUserMidi: number;
  lastRefMidi: number;
}

function createEmptyLineAcc(lineIndex: number, text: string): LineAccumulator {
  return {
    lineIndex,
    text,
    pitchSum: 0,
    pitchFrames: 0,
    contourSum: 0,
    contourFrames: 0,
    rhythmHits: 0,
    rhythmFrames: 0,
    offGapVoiceFrames: 0,
    breathSum: 0,
    breathFrames: 0,
    claritySum: 0,
    clarityFrames: 0,
    stabilitySum: 0,
    stabilityFrames: 0,
    voiceFrames: 0,
    totalFrames: 0,
    lastRms: 0,
    lastUserMidi: 0,
    lastRefMidi: 0,
  };
}

export const KaraokePage: React.FC = () => {
  const {
    currentTrack,
    activeMv,
    activeMvVideoUrl,
    activePalette,
    isPlaying,
    togglePlayPause,
    seekTo,
    volume,
    setVolume,
    personalization,
    setActivePage,
  } = useMusic();
  const { currentTime, duration, mvTargetTime } = usePlaybackTime();

  const [stagePhase, setStagePhase] = useState<'ready' | 'singing' | 'summary'>('ready');
  const [micStatus, setMicStatus] = useState<'idle' | 'requesting' | 'ready' | 'denied'>('idle');
  const [micLevel, setMicLevel] = useState(0);
  // Default 0.016 works reliably across headset, laptop, and phone mics with WebRTC AEC
  const [gateThreshold, setGateThreshold] = useState(0.016);
  const [isVoiceActive, setIsVoiceActive] = useState(false);

  const [combo, setCombo] = useState(0);
  const [liveLabel, setLiveLabel] = useState<KaraokeHitLabel>('');
  const [lastLineResult, setLastLineResult] = useState<KaraokeLineResult | null>(null);
  const [lineResults, setLineResults] = useState<KaraokeLineResult[]>([]);
  const [summary, setSummary] = useState<KaraokeSummary | null>(null);
  const [bestRecordScore, setBestRecordScore] = useState(0);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const bgVideoRef = useRef<HTMLVideoElement | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micCtxRef = useRef<AudioContext | null>(null);
  const micAnalyserRef = useRef<AnalyserNode | null>(null);
  const micBufRef = useRef<Float32Array<ArrayBuffer> | null>(null);

  const gateRef = useRef(gateThreshold);
  gateRef.current = gateThreshold;

  const noiseFloorRef = useRef(0.008);
  const smoothedRefMidiRef = useRef(0);
  const userPitchHistoryRef = useRef<number[]>([]);
  const viewCenterMidiRef = useRef(60);
  const samplesRef = useRef<PitchSample[]>([]);
  const sparklesRef = useRef<SparkleParticle[]>([]);
  const orbYRef = useRef<number | null>(null);
  const lineResultsRef = useRef<KaraokeLineResult[]>([]);
  const currentLineAccRef = useRef<LineAccumulator | null>(null);
  const activeLineIdxRef = useRef<number>(-1);
  const sessionAccRef = useRef({
    combo: 0,
    maxCombo: 0,
    sangSeconds: 0,
    lastUiPush: 0,
    pitchFramesAll: 0,
    pitchSumAll: 0,
    rhythmFramesAll: 0,
    rhythmHitsAll: 0,
    breathFramesAll: 0,
    breathSumAll: 0,
    voiceFramesAll: 0,
    totalFramesAll: 0,
  });

  const parsedLyrics = useMemo(() => {
    if (!currentTrack?.lyricsRaw) return [];
    return parseLrc(currentTrack.lyricsRaw).lines.filter(
      (l) => l.text.trim().length > 0
    );
  }, [currentTrack?.lyricsRaw]);

  const effectiveDuration = duration > 0 ? duration : currentTrack?.duration || 0;
  const activeLyricIdx = useMemo(
    () =>
      findActiveLyricIndex(
        parsedLyrics,
        currentTime,
        currentTrack?.lyricsOffsetMs || 0
      ),
    [parsedLyrics, currentTime, currentTrack?.lyricsOffsetMs]
  );
  const activeLine = activeLyricIdx >= 0 ? parsedLyrics[activeLyricIdx] : null;
  const nextLine =
    activeLyricIdx + 1 < parsedLyrics.length ? parsedLyrics[activeLyricIdx + 1] : null;

  const stopMicrophone = useCallback(() => {
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((tr) => tr.stop());
      micStreamRef.current = null;
    }
    if (micCtxRef.current) {
      micCtxRef.current.close().catch(() => {});
      micCtxRef.current = null;
    }
    micAnalyserRef.current = null;
    micBufRef.current = null;
    setMicLevel(0);
    setIsVoiceActive(false);
  }, []);

  useEffect(() => {
    if (currentTrack) {
      const best = getKaraokeBestForTrack(currentTrack.id);
      setBestRecordScore(best?.bestScore || 0);
    }
    return () => {
      stopMicrophone();
    };
  }, [currentTrack, stopMicrophone]);

  const resetAllScoring = useCallback(() => {
    samplesRef.current = [];
    sparklesRef.current = [];
    orbYRef.current = null;
    smoothedRefMidiRef.current = 0;
    userPitchHistoryRef.current = [];
    viewCenterMidiRef.current = 60;
    lineResultsRef.current = [];
    currentLineAccRef.current = null;
    activeLineIdxRef.current = -1;
    noiseFloorRef.current = 0.008;
    sessionAccRef.current = {
      combo: 0,
      maxCombo: 0,
      sangSeconds: 0,
      lastUiPush: 0,
      pitchFramesAll: 0,
      pitchSumAll: 0,
      rhythmFramesAll: 0,
      rhythmHitsAll: 0,
      breathFramesAll: 0,
      breathSumAll: 0,
      voiceFramesAll: 0,
      totalFramesAll: 0,
    };
    setCombo(0);
    setLiveLabel('');
    setLastLineResult(null);
    setLineResults([]);
    setSummary(null);
  }, []);

  const settleCurrentLine = useCallback(() => {
    const acc = currentLineAccRef.current;
    if (!acc) return;

    const sungRatio = acc.totalFrames > 0 ? acc.voiceFrames / acc.totalFrames : 0;
    const actuallySang = acc.voiceFrames >= 3 || sungRatio >= 0.08;

    let pitchScore = 0;
    let rhythmScore = 0;
    let breathScore = 0;

    if (actuallySang) {
      // 1. Harmonic clarity distinguishes sustained singing vowels (0.65..0.92)
      //    from spoken Mandarin / chatter (0.35..0.52)
      const avgClarity =
        acc.clarityFrames > 0 ? acc.claritySum / acc.clarityFrames : 0;
      const singingClarityFactor = Math.max(
        0.22,
        Math.min(1.0, (avgClarity - 0.3) / 0.45)
      );

      // 2. Pitch stability penalizes rapid spoken tone drops/jitter
      const avgStability =
        acc.stabilityFrames > 0 ? acc.stabilitySum / acc.stabilityFrames : 0.4;

      // 3. Melodic contour match rewards moving up/down in sync with the song
      const avgContour =
        acc.contourFrames > 0 ? acc.contourSum / acc.contourFrames : 0.45;

      // Strict pitch score (0..100): requires real pitch lock + melodic direction + sustained tone
      if (acc.pitchFrames >= 4) {
        const rawPitch = acc.pitchSum / acc.pitchFrames;
        const blended = rawPitch * 0.78 + avgContour * 0.22;
        pitchScore = Math.round(
          Math.max(0, Math.min(100, blended * 100 * (0.48 + 0.52 * singingClarityFactor)))
        );
      } else {
        // Unpitched / spoken consonants with no melodic lock stay strictly modest
        pitchScore = Math.round(Math.min(28, 12 + singingClarityFactor * 16));
      }

      // Rhythm score (0..100): hitting active reference melody windows while avoiding random off-gap chatter
      if (acc.rhythmFrames >= 4) {
        const hitRatio = Math.min(1, acc.rhythmHits / acc.rhythmFrames);
        const gapPenalty = Math.min(0.45, (acc.offGapVoiceFrames / Math.max(1, acc.totalFrames)) * 0.75);
        rhythmScore = Math.round(
          Math.max(0, Math.min(100, (hitRatio - gapPenalty) * 100))
        );
      } else {
        rhythmScore = Math.round(Math.min(35, sungRatio * 45));
      }

      // Breath & tone quality score (0..100): combines volume smoothness, harmonic resonance & pitch steadiness
      const rawBreath =
        acc.breathFrames > 0 ? acc.breathSum / acc.breathFrames : 0.35;
      breathScore = Math.round(
        Math.max(
          0,
          Math.min(
            100,
            (rawBreath * 0.35 + avgStability * 0.3 + singingClarityFactor * 0.35) * 100
          )
        )
      );
    }

    // Every single line is scored strictly on a 0..1000 scale (55% pitch, 25% rhythm, 20% breath/tone)
    const lineScore = actuallySang
      ? Math.max(
          0,
          Math.min(
            1000,
            Math.round(pitchScore * 5.5 + rhythmScore * 2.5 + breathScore * 2.0)
          )
        )
      : 0;

    const result: KaraokeLineResult = {
      lineIndex: acc.lineIndex,
      text: acc.text,
      score: lineScore,
      pitchScore,
      rhythmScore,
      breathScore,
      label: actuallySang ? lineScoreToLabel(lineScore) : '加油',
      pointsAdded: lineScore,
      sung: actuallySang,
    };

    lineResultsRef.current = [...lineResultsRef.current, result];
    setLineResults(lineResultsRef.current);
    setLastLineResult(result);
    currentLineAccRef.current = null;
  }, []);

  // Settle previous line automatically when lyrics advance to the next line
  useEffect(() => {
    if (stagePhase !== 'singing') return;
    if (activeLyricIdx === activeLineIdxRef.current) return;

    if (activeLineIdxRef.current >= 0 && currentLineAccRef.current) {
      settleCurrentLine();
    }

    activeLineIdxRef.current = activeLyricIdx;
    if (activeLyricIdx >= 0 && parsedLyrics[activeLyricIdx]) {
      currentLineAccRef.current = createEmptyLineAcc(
        activeLyricIdx,
        parsedLyrics[activeLyricIdx].text
      );
    } else {
      currentLineAccRef.current = null;
    }
  }, [activeLyricIdx, parsedLyrics, settleCurrentLine, stagePhase]);

  const requestMicAndStart = useCallback(async () => {
    if (!currentTrack) return;
    stopMicrophone();
    setMicStatus('requesting');

    if (!navigator.mediaDevices?.getUserMedia) {
      setMicStatus('denied');
      return;
    }

    try {
      // Enable WebRTC AEC + Noise Suppression + AGC:
      // AEC subtracts the webpage's own audio output while AGC keeps normal singing audible!
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
        video: false,
      });

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const ctx = new AudioCtx();
      if (ctx.state === 'suspended') {
        await ctx.resume().catch(() => {});
      }
      const source = ctx.createMediaStreamSource(stream);
      // Band-pass pre-filter eliminates DC offset, 50/60Hz mains hum, low rumble & high-freq hiss
      // so YIN locks crisply onto the singer's true vocal fundamental across 85..1300 Hz.
      const highpass = ctx.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = 85;
      highpass.Q.value = 0.707;

      const lowpass = ctx.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.frequency.value = 1300;
      lowpass.Q.value = 0.707;

      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      // Do NOT connect mic source to ctx.destination (zero speaker feedback)
      source.connect(highpass);
      highpass.connect(lowpass);
      lowpass.connect(analyser);

      micStreamRef.current = stream;
      micCtxRef.current = ctx;
      micAnalyserRef.current = analyser;
      micBufRef.current = new Float32Array(new ArrayBuffer(analyser.fftSize * 4));
      setMicStatus('ready');

      resetAllScoring();
      setStagePhase('singing');
      seekTo(0);
      if (!isPlaying) {
        togglePlayPause();
      }
    } catch {
      setMicStatus('denied');
    }
  }, [currentTrack, isPlaying, resetAllScoring, seekTo, stopMicrophone, togglePlayPause]);

  const finishSession = useCallback(() => {
    if (!currentTrack || stagePhase === 'summary') return;
    if (currentLineAccRef.current) {
      settleCurrentLine();
    }
    stopMicrophone();
    if (isPlaying) {
      togglePlayPause();
    }

    const s = sessionAccRef.current;
    const allLines = lineResultsRef.current;
    const sungLines = allLines.filter((l) => l.sung);

    let pitchScore = 0;
    let rhythmScore = 0;
    let breathScore = 0;

    if (sungLines.length > 0) {
      pitchScore = Math.round(
        sungLines.reduce((acc, l) => acc + l.pitchScore, 0) / sungLines.length
      );
      rhythmScore = Math.round(
        sungLines.reduce((acc, l) => acc + l.rhythmScore, 0) / sungLines.length
      );
      breathScore = Math.round(
        sungLines.reduce((acc, l) => acc + l.breathScore, 0) / sungLines.length
      );
    } else if (s.voiceFramesAll >= 5) {
      const ratio = s.totalFramesAll > 0 ? s.voiceFramesAll / s.totalFramesAll : 0;
      pitchScore =
        s.pitchFramesAll > 0
          ? Math.round((s.pitchSumAll / s.pitchFramesAll) * 100)
          : Math.round(Math.min(82, 56 + ratio * 35));
      rhythmScore = Math.round(Math.min(96, 55 + ratio * 55));
      breathScore =
        s.breathFramesAll > 0
          ? Math.round((s.breathSumAll / s.breathFramesAll) * 100)
          : Math.round(Math.min(90, 60 + ratio * 35));
    }

    // Average of settled 0..1000 per-line scores
    const finalTotalScore =
      sungLines.length > 0 && allLines.length > 0
        ? Math.min(
            1000,
            Math.round(
              allLines.reduce((acc, l) => acc + l.score, 0) / allLines.length
            )
          )
        : Math.round(pitchScore * 5.5 + rhythmScore * 2.5 + breathScore * 2.0);

    const finalSummary = buildKaraokeSummary({
      trackId: currentTrack.id,
      pitchScore,
      rhythmScore,
      breathScore,
      maxCombo: s.maxCombo,
      sangSeconds: s.sangSeconds,
      demoMode: false,
      overrideTotalScore: finalTotalScore,
    });

    setBestRecordScore(finalSummary.bestScore);
    setSummary(finalSummary);
    setStagePhase('summary');
  }, [
    currentTrack,
    isPlaying,
    settleCurrentLine,
    stagePhase,
    stopMicrophone,
    togglePlayPause,
  ]);

  // Auto-finish when track ends naturally
  useEffect(() => {
    if (stagePhase !== 'singing' || !effectiveDuration) return;
    if (currentTime > 3 && currentTime >= effectiveDuration - 0.35) {
      finishSession();
    }
  }, [currentTime, effectiveDuration, finishSession, stagePhase]);

  // Keep muted visual MV backdrop synced smoothly
  useEffect(() => {
    const video = bgVideoRef.current;
    if (!video || !activeMvVideoUrl) return;
    if (Number.isFinite(mvTargetTime) && mvTargetTime >= 0) {
      if (Math.abs((video.currentTime || 0) - mvTargetTime) > 0.65) {
        try {
          video.currentTime = mvTargetTime;
        } catch {
          // ignore before metadata
        }
      }
    }
    if (stagePhase === 'singing' && isPlaying) {
      if (video.paused) video.play().catch(() => {});
    } else if (!video.paused) {
      video.pause();
    }
  }, [activeMvVideoUrl, isPlaying, mvTargetTime, stagePhase]);

  // 60fps real-time pitch analysis + scrolling pitch bar canvas
  useEffect(() => {
    if (stagePhase !== 'singing') return;
    let rafId = 0;
    let lastStamp = performance.now();

    const tick = (now: number) => {
      const dt = Math.min(0.1, Math.max(0.001, (now - lastStamp) / 1000));
      lastStamp = now;

      const s = sessionAccRef.current;
      const frame = audioEngine.getAnalysisFrame();
      const rawRefMidi = extractReferenceVocalPitchMidi(
        frame.frequencies,
        audioEngine.sampleRate || 44100
      );
      // Light median/EMA smoothing keeps the dark target melody bar steady against brief transients
      if (rawRefMidi > 0) {
        if (
          smoothedRefMidiRef.current <= 0 ||
          Math.abs(rawRefMidi - smoothedRefMidiRef.current) > 7
        ) {
          smoothedRefMidiRef.current = rawRefMidi;
        } else {
          smoothedRefMidiRef.current =
            smoothedRefMidiRef.current * 0.65 + rawRefMidi * 0.35;
        }
      } else {
        smoothedRefMidiRef.current = 0;
      }
      const refMidi = smoothedRefMidiRef.current;

      let userMidi = 0;
      let userRms = 0;
      let userClarity = 0;
      let voiceActive = false;

      if (micAnalyserRef.current && micBufRef.current && micCtxRef.current && isPlaying) {
        micAnalyserRef.current.getFloatTimeDomainData(micBufRef.current);

        // Adaptive room noise floor: follows quiet moments without blocking real singing
        const adaptiveThreshold = Math.max(gateRef.current, noiseFloorRef.current * 2.1);
        const det = detectPitchAndEnergy(micBufRef.current, micCtxRef.current.sampleRate, {
          rmsThreshold: adaptiveThreshold,
          minCorr: 0.72,
        });
        userRms = det.rms;
        userClarity = det.clarity;

        // Smoothly update quiet ambient baseline only when clearly below voice threshold
        if (userRms < adaptiveThreshold * 0.85) {
          noiseFloorRef.current = Math.min(
            0.025,
            noiseFloorRef.current * 0.985 + userRms * 0.015
          );
        }

        if (det.freqHz > 0) {
          const rawUserMidi = hzToMidi(det.freqHz);
          // 3-sample median spike filter suppresses single-frame octave glitches while staying responsive
          const hist = userPitchHistoryRef.current;
          hist.push(rawUserMidi);
          if (hist.length > 3) hist.shift();
          const sorted = [...hist].sort((a, b) => a - b);
          userMidi = sorted[Math.floor(sorted.length / 2)];
          voiceActive = true;
        } else {
          userPitchHistoryRef.current = [];
          if (det.hasEnergy) {
            // Real vocal consonant / breathy singing counts as active presence (not pitched)
            voiceActive = true;
          }
        }
      }

      let hitQuality = 0;
      const lineAcc = currentLineAccRef.current;

      if (isPlaying && micStatus === 'ready') {
        s.totalFramesAll += 1;
        if (lineAcc) lineAcc.totalFrames += 1;

        if (voiceActive) {
          s.sangSeconds += dt;
          s.voiceFramesAll += 1;
          if (lineAcc) {
            lineAcc.voiceFrames += 1;
            if (userClarity > 0) {
              lineAcc.claritySum += userClarity;
              lineAcc.clarityFrames += 1;
            }
          }
        }

        if (refMidi > 0) {
          s.rhythmFramesAll += 1;
          if (lineAcc) lineAcc.rhythmFrames += 1;

          if (voiceActive) {
            s.rhythmHitsAll += 1;
            if (lineAcc) lineAcc.rhythmHits += 1;
          }
        } else if (voiceActive && lineAcc) {
          // Talking during instrumental silence counts as off-gap noise
          lineAcc.offGapVoiceFrames += 1;
        }

        if (voiceActive) {
          const stabilityRms = lineAcc
            ? Math.max(0.15, 1 - Math.abs(userRms - lineAcc.lastRms) * 5.2)
            : 0.5;
          const breathVal = 0.2 + 0.8 * stabilityRms;

          s.breathSumAll += breathVal;
          s.breathFramesAll += 1;
          if (lineAcc) {
            lineAcc.breathSum += breathVal;
            lineAcc.breathFrames += 1;
            lineAcc.lastRms = userRms;
          }

          if (userMidi > 0 && lineAcc) {
            // Measure note pitch steadiness (singing holds notes; speech drops/jitters)
            if (lineAcc.lastUserMidi > 0) {
              const userDelta = userMidi - lineAcc.lastUserMidi;
              const absJump = Math.abs(userDelta);
              const frameStability =
                absJump <= 0.6
                  ? 1.0
                  : absJump <= 1.5
                  ? 0.78
                  : absJump <= 3.0
                  ? 0.45
                  : 0.15;
              lineAcc.stabilitySum += frameStability;
              lineAcc.stabilityFrames += 1;

              // Melodic contour agreement: do user's and song's pitches move in the same direction?
              if (refMidi > 0 && lineAcc.lastRefMidi > 0) {
                const refDelta = refMidi - lineAcc.lastRefMidi;
                let contourScore = 0.5;
                if (Math.abs(refDelta) < 0.35 && absJump < 0.6) {
                  contourScore = 1.0; // Both holding steady note
                } else if (refDelta * userDelta > 0) {
                  // Same melodic direction
                  contourScore = Math.max(
                    0.4,
                    1.0 - Math.min(1, Math.abs(refDelta - userDelta) / 4.5) * 0.55
                  );
                } else if (Math.abs(refDelta) > 0.7 && absJump > 0.7) {
                  contourScore = 0.08; // Moving opposite to melody (classic speech tone clash)
                } else {
                  contourScore = 0.32;
                }
                lineAcc.contourSum += contourScore;
                lineAcc.contourFrames += 1;
              }
            }
            lineAcc.lastUserMidi = userMidi;
          } else if (lineAcc) {
            lineAcc.lastUserMidi = 0;
          }

          if (refMidi > 0 && lineAcc) {
            lineAcc.lastRefMidi = refMidi;
          } else if (lineAcc) {
            lineAcc.lastRefMidi = 0;
          }

          if (userMidi > 0 && refMidi > 0) {
            const dist = foldedSemitoneDistance(userMidi, refMidi);
            hitQuality = pitchDistanceToAccuracy(dist);
            s.pitchSumAll += hitQuality;
            s.pitchFramesAll += 1;
            if (lineAcc) {
              lineAcc.pitchSum += hitQuality;
              lineAcc.pitchFrames += 1;
            }
            if (hitQuality >= 0.75) {
              s.combo += 1;
              if (s.combo > s.maxCombo) s.maxCombo = s.combo;
            } else if (hitQuality < 0.32) {
              s.combo = 0;
            }
          }
        }
      }

      const t = audioEngine.element.currentTime || currentTime;
      // Tight professional overlap threshold for the iridescent aurora effect
      const isPerfect = userMidi > 0 && refMidi > 0 && hitQuality >= 0.78;
      if (isPlaying) {
        samplesRef.current.push({ t, refMidi, userMidi, hitQuality, isPerfect });
        const cutoff = t - 7.5;
        while (samplesRef.current.length > 0 && samplesRef.current[0].t < cutoff) {
          samplesRef.current.shift();
        }
      }

      if (now - s.lastUiPush >= 90) {
        s.lastUiPush = now;
        // Visually responsive mic level bar so user instantly sees their voice
        setMicLevel(Math.min(1, userRms * 12));
        setIsVoiceActive(voiceActive);
        setCombo(s.combo);

        if (voiceActive && userMidi > 0) {
          if (hitQuality >= 0.88) setLiveLabel('完美');
          else if (hitQuality >= 0.72) setLiveLabel('优秀');
          else if (hitQuality >= 0.52) setLiveLabel('良好');
          else setLiveLabel('加油');
        } else {
          setLiveLabel('');
        }
      }

      // Render scrolling pitch bar canvas:
      // 1) Music reference vocal area = dark shaded recessed bars (暗部显示)
      // 2) Orb swept trail where user sang = bright highlighted ribbon (高亮显示)
      // 3) Perfect overlap of user trail over dark reference bar = gorgeous aurora gradient + glow + sparkles
      const canvas = canvasRef.current;
      if (canvas) {
        const ctx = canvas.getContext('2d');
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const w = canvas.clientWidth;
        const h = canvas.clientHeight;
        if (w > 0 && h > 0 && (canvas.width !== w * dpr || canvas.height !== h * dpr)) {
          canvas.width = w * dpr;
          canvas.height = h * dpr;
        }
        if (ctx && w > 0 && h > 0) {
          ctx.save();
          ctx.scale(dpr, dpr);
          ctx.clearRect(0, 0, w, h);

          // Subtle pitch guide lines
          ctx.strokeStyle = 'rgba(255,255,255,0.07)';
          ctx.lineWidth = 1;
          for (let row = 1; row <= 4; row++) {
            const y = (h / 5) * row;
            ctx.beginPath();
            ctx.moveTo(0, y);
            ctx.lineTo(w, y);
            ctx.stroke();
          }

          const cursorX = w * 0.36;
          const pxPerSec = w / 6.0;

          // Dynamic auto-centering 16-semitone pitch lane so every semitone step clearly moves up/down
          const laneAnchor = refMidi > 0 ? refMidi : userMidi;
          if (laneAnchor > 0) {
            const diff = laneAnchor - viewCenterMidiRef.current;
            // Fast snap on large song/register shifts, smooth follow otherwise
            viewCenterMidiRef.current +=
              Math.abs(diff) > 6 ? diff * 0.25 : diff * 0.05;
          }
          const viewCenter = viewCenterMidiRef.current;
          const halfSpan = 8; // 16 semitones total height (plenty of expressive vertical motion)

          // Fold user pitch visually into the nearest octave of the active reference bar
          const alignOctaveToRef = (uMidi: number, rMidi: number) => {
            if (rMidi <= 0) return uMidi;
            let best = uMidi;
            let bestDiff = Math.abs(uMidi - rMidi);
            for (const shift of [-24, -12, 12, 24]) {
              const cand = uMidi + shift;
              const d = Math.abs(cand - rMidi);
              if (d < bestDiff) {
                bestDiff = d;
                best = cand;
              }
            }
            return best;
          };

          const midiToY = (midi: number) => {
            const norm = (midi - (viewCenter - halfSpan)) / (halfSpan * 2);
            const clamped = Math.max(0.04, Math.min(0.96, norm));
            return h - 18 - clamped * (h - 36);
          };

          const samples = samplesRef.current;
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';

          // Build a gorgeous iridescent aurora gradient across the active overlap zone
          const auroraGrad = ctx.createLinearGradient(0, 0, w, 0);
          auroraGrad.addColorStop(0.0, '#67e8f9'); // pearl aqua
          auroraGrad.addColorStop(0.32, '#c084fc'); // luminous violet
          auroraGrad.addColorStop(0.64, '#fb7185'); // rose coral
          auroraGrad.addColorStop(1.0, '#fde68a'); // warm champagne gold

          // PASS 1: Music reference vocal zones — drawn as DARK shaded recessed bars (暗部)
          for (let i = 1; i < samples.length; i++) {
            const prev = samples[i - 1];
            const cur = samples[i];
            if (cur.refMidi <= 0 || prev.refMidi <= 0) continue;
            const x1 = cursorX + (prev.t - t) * pxPerSec;
            const x2 = cursorX + (cur.t - t) * pxPerSec;
            if (x2 < -18 || x1 > w + 18) continue;

            const y1 = midiToY(prev.refMidi);
            const y2 = midiToY(cur.refMidi);
            if (Math.abs(y2 - y1) > 48) continue;

            // Dark rim for clear contrast against any MV frame
            ctx.strokeStyle = 'rgba(255,255,255,0.16)';
            ctx.lineWidth = 18;
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.stroke();

            // Dark interior fill (music's corresponding voice region)
            ctx.strokeStyle = 'rgba(8, 10, 20, 0.72)';
            ctx.lineWidth = 14;
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.stroke();
          }

          // PASS 2: Singer's swept orb path — bright HIGHLIGHT ribbon where user sang
          for (let i = 1; i < samples.length; i++) {
            const prev = samples[i - 1];
            const cur = samples[i];
            if (cur.userMidi <= 0 || prev.userMidi <= 0) continue;
            const x1 = cursorX + (prev.t - t) * pxPerSec;
            const x2 = cursorX + (cur.t - t) * pxPerSec;
            if (x2 < -18 || x1 > w + 18) continue;

            const pUser = alignOctaveToRef(prev.userMidi, prev.refMidi || viewCenter);
            const cUser = alignOctaveToRef(cur.userMidi, cur.refMidi || viewCenter);
            const y1 = midiToY(pUser);
            const y2 = midiToY(cUser);
            if (Math.abs(y2 - y1) > 54) continue;

            if (!cur.isPerfect) {
              ctx.save();
              ctx.shadowColor = 'rgba(255, 255, 255, 0.85)';
              ctx.shadowBlur = 12;
              ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
              ctx.lineWidth = 7;
              ctx.beginPath();
              ctx.moveTo(x1, y1);
              ctx.lineTo(x2, y2);
              ctx.stroke();
              ctx.restore();
            }
          }

          // PASS 3: PERFECT OVERLAP — where singer's swept area covers the dark music region
          // Rendered with a radiant aurora-gold-rose-violet-aqua glow covering the dark zone
          for (let i = 1; i < samples.length; i++) {
            const prev = samples[i - 1];
            const cur = samples[i];
            if (!cur.isPerfect || cur.refMidi <= 0 || prev.refMidi <= 0) continue;
            const x1 = cursorX + (prev.t - t) * pxPerSec;
            const x2 = cursorX + (cur.t - t) * pxPerSec;
            if (x2 < -18 || x1 > w + 18) continue;

            const ry1 = midiToY(prev.refMidi);
            const ry2 = midiToY(cur.refMidi);
            if (Math.abs(ry2 - ry1) > 48) continue;

            ctx.save();
            // Outer bloom aura
            ctx.shadowColor = '#fb7185';
            ctx.shadowBlur = 22;
            ctx.strokeStyle = auroraGrad;
            ctx.lineWidth = 17;
            ctx.beginPath();
            ctx.moveTo(x1, ry1);
            ctx.lineTo(x2, ry2);
            ctx.stroke();

            // Crisp luminous champagne core highlight
            ctx.shadowBlur = 8;
            ctx.shadowColor = '#fde68a';
            ctx.strokeStyle = 'rgba(255, 251, 235, 0.92)';
            ctx.lineWidth = 4.5;
            ctx.beginPath();
            ctx.moveTo(x1, ry1);
            ctx.lineTo(x2, ry2);
            ctx.stroke();
            ctx.restore();
          }

          // Vertical cursor line
          const lineGrad = ctx.createLinearGradient(cursorX, 0, cursorX, h);
          lineGrad.addColorStop(0, 'rgba(255,255,255,0)');
          lineGrad.addColorStop(0.5, 'rgba(255,255,255,0.48)');
          lineGrad.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.strokeStyle = lineGrad;
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.moveTo(cursorX, 0);
          ctx.lineTo(cursorX, h);
          ctx.stroke();

          // Smooth center orb position
          const latest = samples[samples.length - 1];
          const targetMidi =
            latest?.userMidi > 0
              ? alignOctaveToRef(latest.userMidi, latest.refMidi || viewCenter)
              : latest?.refMidi || 0;
          const targetY = targetMidi > 0 ? midiToY(targetMidi) : h * 0.5;
          if (orbYRef.current === null) {
            orbYRef.current = targetY;
          } else {
            orbYRef.current += (targetY - orbYRef.current) * 0.28;
          }
          const cy = orbYRef.current;

          // Emit aurora sparkles when perfectly aligned
          if (latest?.isPerfect && isPlaying) {
            const palette = ['#fde68a', '#fb7185', '#c084fc', '#67e8f9', '#ffffff'];
            for (let k = 0; k < 2; k++) {
              if (sparklesRef.current.length < 48) {
                sparklesRef.current.push({
                  x: cursorX + (Math.random() - 0.5) * 8,
                  y: cy + (Math.random() - 0.5) * 10,
                  vx: -38 - Math.random() * 68,
                  vy: (Math.random() - 0.5) * 58,
                  life: 0,
                  maxLife: 0.45 + Math.random() * 0.35,
                  size: 1.8 + Math.random() * 2.6,
                  hue: palette[Math.floor(Math.random() * palette.length)],
                });
              }
            }
          }

          // Update & draw sparkle particles
          const nextSparkles: SparkleParticle[] = [];
          for (const p of sparklesRef.current) {
            p.life += dt;
            if (p.life >= p.maxLife) continue;
            p.x += p.vx * dt;
            p.y += p.vy * dt;
            const alpha = Math.max(0, 1 - p.life / p.maxLife);
            ctx.save();
            ctx.globalAlpha = alpha;
            ctx.fillStyle = p.hue;
            ctx.shadowColor = p.hue;
            ctx.shadowBlur = 10;
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.size * (0.4 + 0.6 * alpha), 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
            nextSparkles.push(p);
          }
          sparklesRef.current = nextSparkles;

          // Draw the center orb
          if (latest?.isPerfect) {
            // Radiant outer shimmer ring
            ctx.save();
            ctx.strokeStyle = 'rgba(253, 230, 138, 0.72)';
            ctx.lineWidth = 2;
            ctx.shadowColor = '#fb7185';
            ctx.shadowBlur = 22;
            ctx.beginPath();
            ctx.arc(cursorX, cy, 13, 0, Math.PI * 2);
            ctx.stroke();

            // Luminous aurora orb core
            const orbGrad = ctx.createRadialGradient(cursorX - 2, cy - 2, 1, cursorX, cy, 9);
            orbGrad.addColorStop(0, '#ffffff');
            orbGrad.addColorStop(0.55, '#fde68a');
            orbGrad.addColorStop(1, '#fb7185');
            ctx.fillStyle = orbGrad;
            ctx.shadowColor = '#c084fc';
            ctx.shadowBlur = 24;
            ctx.beginPath();
            ctx.arc(cursorX, cy, 8.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          } else if (latest?.userMidi > 0) {
            // Singing highlight orb
            ctx.save();
            ctx.fillStyle = '#ffffff';
            ctx.shadowColor = 'rgba(255,255,255,0.95)';
            ctx.shadowBlur = 18;
            ctx.beginPath();
            ctx.arc(cursorX, cy, 7.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          } else {
            // Idle subtle frosted orb
            ctx.save();
            ctx.fillStyle = 'rgba(255,255,255,0.45)';
            ctx.shadowColor = 'rgba(0,0,0,0.4)';
            ctx.shadowBlur = 8;
            ctx.beginPath();
            ctx.arc(cursorX, cy, 5, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          }

          ctx.restore();
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [activePalette.primary, activePalette.secondary, currentTime, isPlaying, micStatus, stagePhase]);

  const handleExit = () => {
    stopMicrophone();
    setActivePage('player');
  };

  if (!currentTrack) {
    return (
      <div className="h-full w-full flex flex-col items-center justify-center p-8 text-center space-y-4">
        <p className="text-lg font-semibold text-white">请先选择一首歌曲</p>
        <button
          type="button"
          onClick={handleExit}
          className="px-5 py-2.5 rounded-2xl bg-white/12 hover:bg-white/20 text-sm text-white cursor-pointer"
        >
          返回播放器
        </button>
      </div>
    );
  }

  const gradeColor =
    summary?.grade === 'SSS' || summary?.grade === 'S'
      ? activePalette.primary
      : summary?.grade === 'A'
      ? '#38bdf8'
      : summary?.grade === 'B'
      ? '#a78bfa'
      : '#cbd5e1';

  return (
    <div className="relative h-full w-full flex flex-col justify-between overflow-hidden">
      {/* Dedicated Full-Page MV Backdrop */}
      {activeMv && activeMvVideoUrl && personalization.mvBackgroundEnabled !== false ? (
        <video
          ref={bgVideoRef}
          src={activeMvVideoUrl}
          muted
          playsInline
          preload="auto"
          className="fixed inset-0 w-full h-full object-cover pointer-events-none select-none opacity-85"
        />
      ) : currentTrack.coverDataUrl ? (
        <img
          src={currentTrack.coverDataUrl}
          alt=""
          className="fixed inset-0 w-full h-full object-cover pointer-events-none select-none scale-110 blur-3xl opacity-45"
        />
      ) : null}

      <div
        aria-hidden="true"
        className="fixed inset-0 pointer-events-none select-none bg-gradient-to-b from-black/50 via-black/32 to-black/75"
      />

      {/* Top Bar */}
      <header className="relative z-10 flex items-center justify-between gap-4 px-5 sm:px-8 pt-5 pb-3">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={handleExit}
            className="min-h-[40px] px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/18 border border-white/14 text-xs font-medium text-white flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>返回</span>
          </button>
          <div className="min-w-0">
            <h1 className="font-display text-base sm:text-lg font-bold text-white truncate">
              {currentTrack.title}
            </h1>
            <p className="text-xs text-white/65 truncate">
              {currentTrack.artist} · K 歌模式
              {bestRecordScore > 0 ? ` · 历史最高 ${bestRecordScore} 分` : ''}
            </p>
          </div>
        </div>

        {/* Mic sensitivity & live input meter */}
        <div className="flex items-center gap-3 shrink-0">
          {stagePhase === 'singing' && (
            <div className="hidden md:flex items-center gap-2 text-[11px] text-white/70">
              <span>人声灵敏度</span>
              <input
                type="range"
                min={0.008}
                max={0.055}
                step={0.002}
                value={0.063 - gateThreshold}
                onChange={(e) => setGateThreshold(Math.max(0.008, 0.063 - parseFloat(e.target.value)))}
                className="lumina-range w-20"
                title="向右调高更易收音，向左调低可过滤环境杂音"
              />
            </div>
          )}

          <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-white/10 border border-white/12">
            {micStatus === 'ready' ? (
              <Mic
                className={`w-3.5 h-3.5 transition-colors ${
                  isVoiceActive ? 'text-emerald-300' : 'text-white/65'
                }`}
              />
            ) : (
              <MicOff className="w-3.5 h-3.5 text-amber-300" />
            )}
            <div className="w-16 h-1.5 rounded-full bg-white/15 overflow-hidden">
              <div
                className="h-full rounded-full transition-all duration-75"
                style={{
                  width: `${Math.round(micLevel * 100)}%`,
                  background: isVoiceActive
                    ? `linear-gradient(90deg, ${activePalette.primary}, #6ee7b7)`
                    : 'rgba(255,255,255,0.4)',
                }}
              />
            </div>
          </div>
        </div>
      </header>

      {/* Ready Phase */}
      {stagePhase === 'ready' && (
        <main className="relative z-10 flex-1 flex flex-col items-center justify-center px-6 text-center gap-6">
          <div className="w-20 h-20 rounded-3xl flex items-center justify-center bg-white/10 border border-white/15 backdrop-blur-xl shadow-2xl">
            <Mic className="w-9 h-9" style={{ color: activePalette.primary }} />
          </div>
          <div className="space-y-2 max-w-md">
            <h2 className="font-display text-2xl sm:text-3xl font-bold text-white">
              准备开唱《{currentTrack.title}》
            </h2>
            <p className="text-sm text-white/70 leading-relaxed">
              点击下方按钮后将请求麦克风权限并开始播放。唱完每句自动结算上一句得分，结尾汇总总分与专业点评。
            </p>
          </div>

          {micStatus === 'denied' && (
            <p className="text-xs text-amber-200 max-w-md bg-amber-500/18 border border-amber-300/35 rounded-xl px-4 py-2.5">
              未能获取麦克风权限。请在浏览器地址栏左侧允许此网站使用麦克风后，再点击下方重试。
            </p>
          )}

          <button
            type="button"
            disabled={micStatus === 'requesting'}
            onClick={() => void requestMicAndStart()}
            className="min-h-[48px] px-8 py-3 rounded-2xl text-sm font-semibold text-white shadow-2xl cursor-pointer transition-transform active:scale-95 disabled:opacity-60"
            style={{
              background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
            }}
          >
            {micStatus === 'requesting'
              ? '正在请求麦克风权限…'
              : micStatus === 'denied'
              ? '重新授权麦克风并开始 K 歌'
              : '授权麦克风并开始 K 歌'}
          </button>
        </main>
      )}

      {/* Singing Phase — Previous Line Score ONLY (no live total, no small subtitle underneath) */}
      {stagePhase === 'singing' && (
        <main className="relative z-10 flex-1 flex flex-col items-center justify-center px-5 sm:px-8 gap-6 min-h-0">
          <div className="flex items-baseline gap-5">
            <div className="text-center">
              <p className="text-xs text-white/60">上一句得分</p>
              <p className="font-mono-tabular text-6xl sm:text-7xl font-bold text-white leading-none mt-1 drop-shadow-[0_4px_22px_rgba(0,0,0,0.65)]">
                {lastLineResult ? lastLineResult.score : '—'}
              </p>
            </div>
            <div className="flex flex-col items-start gap-1 min-w-[78px]">
              <span
                className="text-xl sm:text-2xl font-bold"
                style={{ color: activePalette.primary }}
              >
                {liveLabel || (lastLineResult ? lastLineResult.label : '')}
              </span>
              {combo >= 3 && (
                <span className="font-mono-tabular text-xs font-semibold text-white/85">
                  {combo} 连击
                </span>
              )}
            </div>
          </div>

          {/* Scrolling Pitch Bar Canvas */}
          <div className="w-full max-w-4xl h-32 sm:h-40 rounded-3xl bg-black/32 backdrop-blur-md border border-white/12 overflow-hidden relative shadow-2xl">
            <canvas ref={canvasRef} className="w-full h-full block" />
          </div>

          {/* Synced Lyrics */}
          <div className="w-full max-w-3xl text-center space-y-2 px-2">
            <p className="font-display text-2xl sm:text-3xl lg:text-4xl font-bold text-white leading-snug drop-shadow-[0_3px_14px_rgba(0,0,0,0.75)]">
              {activeLine
                ? activeLine.text
                : parsedLyrics.length > 0
                ? '前奏进行中，准备开唱…'
                : '暂无同步歌词，可直接跟唱打分'}
            </p>
            {activeLine?.translation && (
              <p className="text-sm sm:text-base text-white/75 drop-shadow-[0_2px_10px_rgba(0,0,0,0.7)]">
                {activeLine.translation}
              </p>
            )}
            {nextLine && (
              <p className="text-sm sm:text-base text-white/48 pt-1 truncate">
                {nextLine.text}
              </p>
            )}
          </div>
        </main>
      )}

      {/* Summary Phase */}
      {stagePhase === 'summary' && summary && (
        <main className="relative z-10 flex-1 overflow-y-auto lumina-scroll px-5 sm:px-8 py-6 flex items-start justify-center">
          <div className="w-full max-w-2xl rounded-3xl bg-[#140d18]/90 backdrop-blur-2xl border border-white/15 p-6 sm:p-8 space-y-6 shadow-2xl my-auto">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs text-white/55">
                  {currentTrack.title} · {currentTrack.artist}
                </p>
                <div className="flex items-baseline gap-3 mt-2">
                  <span className="font-mono-tabular text-5xl font-bold text-white leading-none">
                    {summary.totalScore}
                  </span>
                  <span className="text-sm text-white/50 font-mono-tabular">/ 1000</span>
                  <span
                    className="font-display text-3xl font-extrabold ml-1"
                    style={{ color: gradeColor }}
                  >
                    {summary.grade}
                  </span>
                </div>
              </div>
              <Award className="w-10 h-10 shrink-0" style={{ color: gradeColor }} />
            </div>

            <p className="text-sm text-white/85 leading-relaxed">
              {summary.comment}
              {summary.isNewBest && summary.totalScore > 0 ? ' 已刷新本曲历史最高分！' : ''}
            </p>

            {/* 3-Axis Breakdown */}
            <div className="space-y-3.5 pt-2 border-t border-white/10">
              {[
                { label: '音准', score: summary.pitchScore, note: summary.pitchComment },
                { label: '节奏', score: summary.rhythmScore, note: summary.rhythmComment },
                { label: '气息', score: summary.breathScore, note: summary.breathComment },
              ].map((item) => (
                <div key={item.label} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-white">{item.label}</span>
                    <span className="font-mono-tabular text-white/90">{item.score} / 100</span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-white/10 overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-500"
                      style={{
                        width: `${item.score}%`,
                        background: `linear-gradient(90deg, ${activePalette.primary}, ${activePalette.secondary})`,
                      }}
                    />
                  </div>
                  <p className="text-[11px] text-white/58">{item.note}</p>
                </div>
              ))}
            </div>

            {lineResults.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-white/10">
                <p className="text-xs font-semibold text-white/80">逐句得分明细</p>
                <div className="max-h-44 overflow-y-auto lumina-scroll divide-y divide-white/[0.06]">
                  {lineResults.map((lr) => (
                    <div
                      key={`${lr.lineIndex}-${lr.text}`}
                      className="flex items-center justify-between gap-3 py-1.5 text-xs"
                    >
                      <span className="text-white/75 truncate flex-1">{lr.text}</span>
                      <span className="font-mono-tabular text-white/90 shrink-0">
                        {lr.score} / 1000
                      </span>
                      <span
                        className="text-[11px] shrink-0"
                        style={{ color: activePalette.primary }}
                      >
                        {lr.sung ? lr.label : '未开唱'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex items-center justify-between text-xs text-white/55 font-mono-tabular">
              <span>本曲最高分：{summary.bestScore}</span>
              <span>最高连击：{summary.maxCombo}</span>
            </div>

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => void requestMicAndStart()}
                className="flex-1 min-h-[44px] px-4 py-2.5 rounded-2xl text-sm font-semibold text-white cursor-pointer"
                style={{
                  background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
                }}
              >
                再唱一次
              </button>
              <button
                type="button"
                onClick={handleExit}
                className="flex-1 min-h-[44px] px-4 py-2.5 rounded-2xl bg-white/10 hover:bg-white/18 border border-white/15 text-sm font-medium text-white cursor-pointer"
              >
                返回播放器
              </button>
            </div>
          </div>
        </main>
      )}

      {/* Bottom Controls */}
      {stagePhase === 'singing' && (
        <footer className="relative z-10 px-5 sm:px-8 pb-6 pt-3 space-y-3">
          <div className="max-w-4xl mx-auto space-y-2">
            <div className="relative flex items-center h-5">
              <div className="absolute left-0 right-0 h-1.5 rounded-full bg-white/18" />
              <div
                className="absolute left-0 h-1.5 rounded-full"
                style={{
                  width: `${
                    effectiveDuration > 0
                      ? Math.min(100, (currentTime / effectiveDuration) * 100)
                      : 0
                  }%`,
                  background: `linear-gradient(90deg, ${activePalette.primary}, ${activePalette.secondary})`,
                }}
              />
              <input
                type="range"
                min={0}
                max={Math.max(1, effectiveDuration)}
                step={0.1}
                value={Math.min(currentTime, Math.max(1, effectiveDuration))}
                onChange={(e) => seekTo(parseFloat(e.target.value))}
                aria-label="K 歌播放进度"
                className="lumina-range w-full relative z-10"
              />
            </div>
            <div className="flex items-center justify-between text-xs text-white/65 font-mono-tabular">
              <span>{formatTime(currentTime)}</span>
              <span>{formatTime(effectiveDuration)}</span>
            </div>
          </div>

          <div className="max-w-4xl mx-auto flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-[140px]">
              <Volume2 className="w-4 h-4 text-white/75 shrink-0" />
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={volume}
                onChange={(e) => setVolume(parseFloat(e.target.value))}
                aria-label="原曲音量"
                className="lumina-range w-24 sm:w-28"
              />
            </div>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={() => void requestMicAndStart()}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-white/10 hover:bg-white/18 border border-white/15 text-xs font-medium text-white flex items-center gap-1.5 cursor-pointer"
              >
                <RotateCcw className="w-4 h-4" />
                <span>重唱</span>
              </button>

              <button
                type="button"
                onClick={togglePlayPause}
                aria-label={isPlaying ? '暂停' : '继续演唱'}
                className="w-12 h-12 rounded-full flex items-center justify-center text-white shadow-xl cursor-pointer transition-transform active:scale-95"
                style={{
                  background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
                }}
              >
                {isPlaying ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5 ml-0.5" />}
              </button>

              <button
                type="button"
                onClick={finishSession}
                className="min-h-[40px] px-4 py-2 rounded-xl bg-white/12 hover:bg-white/22 border border-white/18 text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                <span>结束结算</span>
              </button>
            </div>

            <div className="hidden sm:block text-xs text-white/50">
              未发声不计分
            </div>
          </div>
        </footer>
      )}
    </div>
  );
};
