import React, { useEffect, useMemo, useRef } from 'react';
import {
  Activity,
  Disc3,
  FlaskConical,
  Pause,
  Play,
  Power,
  Radio,
  RotateCcw,
  Sliders,
  Sparkles,
  Volume2,
  Waves,
} from 'lucide-react';
import { audioEngine } from '../audio/AudioEngine';
import { MUSIC_LAB_PRESETS } from '../audio/musicLabMath';
import { useMusic, usePlaybackTime } from '../context/MusicContext';
import { MusicLabSettings } from '../types/music';
import { formatTime } from '../utils/constants';

const QUICK_SAMPLE_RATES = [
  { hz: 8000, label: '8 kHz' },
  { hz: 11025, label: '11 kHz' },
  { hz: 22050, label: '22 kHz' },
  { hz: 44100, label: '44.1 kHz' },
  { hz: 48000, label: '48 kHz' },
];

const QUICK_BIT_DEPTHS = [4, 8, 12, 16, 24];

const QUICK_SPEEDS = [0.75, 0.85, 1.0, 1.15, 1.25, 1.5];

interface LabSliderProps {
  id: string;
  label: string;
  valueDisplay: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  accentHex: string;
  hint?: string;
  onChange: (val: number) => void;
}

const LabSlider: React.FC<LabSliderProps> = ({
  id,
  label,
  valueDisplay,
  value,
  min,
  max,
  step = 1,
  accentHex,
  hint,
  onChange,
}) => (
  <div className="space-y-1.5">
    <div className="flex items-center justify-between gap-2 text-xs">
      <label htmlFor={id} className="text-white/80 font-medium truncate">
        {label}
      </label>
      <span
        className="font-mono-tabular text-[11px] font-semibold px-1.5 py-0.5 rounded-md bg-white/[0.06] border border-white/10 shrink-0"
        style={{ color: accentHex }}
      >
        {valueDisplay}
      </span>
    </div>
    <input
      id={id}
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
      className="lumina-range w-full cursor-pointer"
      style={{ accentColor: accentHex }}
    />
    {hint && <p className="text-[11px] text-white/45 leading-snug">{hint}</p>}
  </div>
);

export const MusicLabPage: React.FC = () => {
  const {
    tracks,
    currentTrack,
    isPlaying,
    togglePlayPause,
    playTrackById,
    seekTo,
    musicLabSettings,
    updateMusicLabSettings,
    resetMusicLabSettings,
    activePalette,
    showToast,
  } = useMusic();
  const { currentTime, duration } = usePlaybackTime();

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isPlayingRef = useRef(isPlaying);
  const labEnabledRef = useRef(musicLabSettings.enabled);
  const paletteRef = useRef(activePalette);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    labEnabledRef.current = musicLabSettings.enabled;
  }, [musicLabSettings.enabled]);

  useEffect(() => {
    paletteRef.current = activePalette;
  }, [activePalette]);

  // Live FFT spectrum + waveform monitor driven directly by AudioEngine post-Lab AnalyserNode
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    let rafId = 0;
    let lastDrawMs = 0;

    const drawSnapshot = () => {
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const rect = canvas.getBoundingClientRect();
      const width = Math.max(240, Math.floor(rect.width));
      const height = Math.max(88, Math.floor(rect.height));
      const dpr = Math.min(2, window.devicePixelRatio || 1);

      if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
        canvas.width = Math.floor(width * dpr);
        canvas.height = Math.floor(height * dpr);
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);

      // Subtle reference grid
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
      ctx.lineWidth = 1;
      for (let g = 1; g <= 3; g++) {
        const gy = (height / 4) * g;
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(width, gy);
        ctx.stroke();
      }

      const pal = paletteRef.current;
      const frame = audioEngine.getAnalysisFrame();
      const activeAudio = isPlayingRef.current;

      // Spectrum bars
      const barCount = 48;
      const usableBins = Math.min(frame.frequencies.length, 280);
      const step = Math.max(1, Math.floor(usableBins / barCount));
      const barGap = 3;
      const barW = Math.max(2, (width - barGap * (barCount - 1)) / barCount);

      for (let i = 0; i < barCount; i++) {
        const binIdx = Math.min(frame.frequencies.length - 1, i * step + 1);
        const raw = activeAudio ? frame.frequencies[binIdx] / 255 : 0.03;
        const barH = Math.max(2, raw * (height * 0.72));
        const x = i * (barW + barGap);
        const y = height - barH;

        const grad = ctx.createLinearGradient(0, y, 0, height);
        grad.addColorStop(0, labEnabledRef.current ? pal.primary : 'rgba(255,255,255,0.45)');
        grad.addColorStop(1, labEnabledRef.current ? `${pal.secondary}44` : 'rgba(255,255,255,0.12)');
        ctx.fillStyle = grad;
        ctx.fillRect(x, y, barW, barH);
      }

      // Oscilloscope waveform trace overlaid cleanly in upper band
      ctx.beginPath();
      ctx.strokeStyle = labEnabledRef.current ? '#ffffffcc' : 'rgba(255,255,255,0.35)';
      ctx.lineWidth = 1.5;
      const wfLen = frame.waveform.length;
      const sampleStep = Math.max(1, Math.floor(wfLen / width));
      for (let px = 0; px < width; px += 2) {
        const idx = Math.min(wfLen - 1, px * sampleStep);
        const normalized = activeAudio ? (frame.waveform[idx] - 128) / 128 : 0;
        const py = height * 0.34 + normalized * (height * 0.24);
        if (px === 0) {
          ctx.moveTo(px, py);
        } else {
          ctx.lineTo(px, py);
        }
      }
      ctx.stroke();

      ctx.restore();
    };

    drawSnapshot();

    if (!isPlaying) {
      return undefined;
    }

    const drawFrame = (ts: number) => {
      rafId = window.requestAnimationFrame(drawFrame);
      if (ts - lastDrawMs < 32) return;
      lastDrawMs = ts;
      drawSnapshot();
    };

    rafId = window.requestAnimationFrame(drawFrame);
    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [isPlaying, musicLabSettings.enabled, activePalette]);

  const updateParam = <K extends keyof MusicLabSettings>(
    key: K,
    value: MusicLabSettings[K]
  ) => {
    void audioEngine.resumeContext();
    const patch: Partial<MusicLabSettings> = { [key]: value };
    if (key !== 'enabled' && !musicLabSettings.enabled) {
      patch.enabled = true;
    }
    updateMusicLabSettings(patch);
  };

  const applyPreset = async (presetId: string) => {
    const preset = MUSIC_LAB_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    await audioEngine.resumeContext();
    updateMusicLabSettings({ ...preset.patch, enabled: true });
    if (!isPlaying && currentTrack) {
      await togglePlayPause();
    }
    showToast(`已载入实验室方案：${preset.name}`);
  };

  const handleToggleMaster = async () => {
    await audioEngine.resumeContext();
    const next = !musicLabSettings.enabled;
    updateMusicLabSettings({ enabled: next });
    showToast(next ? '音乐实验室实时处理链已启用' : '已切换为原声直通旁通');
  };

  const handleAuditionTogglePlay = async () => {
    await audioEngine.resumeContext();
    if (!currentTrack && tracks.length > 0) {
      await playTrackById(tracks[0].id);
      return;
    }
    await togglePlayPause();
  };

  const handleSelectAuditionTrack = async (trackId: string) => {
    if (!trackId) return;
    await audioEngine.resumeContext();
    await playTrackById(trackId);
  };

  const activePresetId = useMemo(() => {
    if (!musicLabSettings.enabled) return null;
    for (const p of MUSIC_LAB_PRESETS) {
      const entries = Object.entries(p.patch) as [
        keyof MusicLabSettings,
        MusicLabSettings[keyof MusicLabSettings]
      ][];
      if (entries.every(([k, v]) => musicLabSettings[k] === v)) {
        return p.id;
      }
    }
    return null;
  }, [musicLabSettings]);

  const effectiveRateLabel = useMemo(() => {
    if (!musicLabSettings.enabled) return '1.00x 原速';
    const rate = musicLabSettings.preservesPitch
      ? musicLabSettings.playbackRate
      : musicLabSettings.playbackRate * Math.pow(2, musicLabSettings.fineTuneCents / 1200);
    return `${rate.toFixed(2)}x`;
  }, [musicLabSettings]);

  const safeDuration = duration > 0 ? duration : currentTrack?.duration || 0;

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 pb-28 space-y-6">
      {/* Header */}
      <header className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <div
              className="w-10 h-10 rounded-2xl flex items-center justify-center border border-white/15 shadow-lg shrink-0"
              style={{
                background: `linear-gradient(135deg, ${activePalette.primary}44, ${activePalette.secondary}33)`,
              }}
            >
              <FlaskConical className="w-5 h-5 text-white" />
            </div>
            <div>
              <h1 className="font-display text-2xl sm:text-3xl font-bold text-white tracking-tight">
                音乐实验室
              </h1>
              <p className="text-xs sm:text-sm text-white/60">
                全链路音源参数实时塑形工坊 — 支持重采样、量化降比特、共振滤波、模拟饱和与空间矩阵实时试听
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleToggleMaster}
            aria-pressed={musicLabSettings.enabled}
            className={`min-h-[42px] px-4 py-2 rounded-xl border text-xs sm:text-sm font-semibold flex items-center gap-2 transition-all cursor-pointer ${
              musicLabSettings.enabled
                ? 'text-white border-white/25 shadow-lg'
                : 'bg-white/[0.06] text-white/75 border-white/12 hover:bg-white/[0.1]'
            }`}
            style={
              musicLabSettings.enabled
                ? {
                    background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
                  }
                : undefined
            }
          >
            <Power className="w-4 h-4" />
            <span>
              {musicLabSettings.enabled ? '实时开启实验效果' : '原声直通旁通'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              resetMusicLabSettings();
              showToast('音乐实验室参数已全部恢复出厂默认值');
            }}
            className="min-h-[42px] px-3.5 py-2 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 text-xs sm:text-sm font-medium text-white/85 flex items-center gap-1.5 transition-all cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
            <span>恢复默认参数</span>
          </button>
        </div>
      </header>

      {/* Real-Time Audition Deck + Live Spectrum Visualizer */}
      <section
        aria-label="实时试听与频谱监视台"
        className="rounded-3xl bg-white/[0.05] backdrop-blur-xl border border-white/12 p-4 sm:p-5 space-y-4 shadow-xl"
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          {/* Track Picker & Playback Trigger */}
          <div className="flex items-center gap-3 flex-1 min-w-0">
            <button
              type="button"
              onClick={handleAuditionTogglePlay}
              disabled={tracks.length === 0}
              aria-label={isPlaying ? '暂停实时试听' : '播放实时试听'}
              className="w-11 h-11 rounded-2xl flex items-center justify-center text-white shrink-0 shadow-lg transition-transform active:scale-95 disabled:opacity-40 cursor-pointer"
              style={{
                background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
              }}
            >
              {isPlaying ? (
                <Pause className="w-5 h-5" fill="currentColor" />
              ) : (
                <Play className="w-5 h-5 ml-0.5" fill="currentColor" />
              )}
            </button>

            <div className="flex-1 min-w-0 space-y-1">
              <label
                htmlFor="lab-audition-track"
                className="block text-[11px] font-medium text-white/55 truncate"
              >
                实时试听曲目（调节下方参数立即生效）
              </label>
              <select
                id="lab-audition-track"
                value={currentTrack?.id || ''}
                onChange={(e) => void handleSelectAuditionTrack(e.target.value)}
                disabled={tracks.length === 0}
                className="w-full px-3 py-2 rounded-xl bg-black/35 border border-white/15 text-xs sm:text-sm text-white focus:outline-none focus:border-white/35"
              >
                {tracks.length === 0 ? (
                  <option value="">暂无曲目，请先导入音乐或载入示例曲库</option>
                ) : (
                  tracks.map((t) => (
                    <option key={t.id} value={t.id} className="bg-[#180710] text-white">
                      {t.title} — {t.artist} ({t.format})
                    </option>
                  ))
                )}
              </select>
            </div>
          </div>

          {/* Live Numeric Signal Badges */}
          <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono-tabular">
            <span className="px-2.5 py-1.5 rounded-lg bg-black/30 border border-white/10 text-white/85">
              目标采样：{(musicLabSettings.targetSampleRateHz / 1000).toFixed(1)} kHz
            </span>
            <span className="px-2.5 py-1.5 rounded-lg bg-black/30 border border-white/10 text-white/85">
              量化精度：{musicLabSettings.bitDepth}-bit
            </span>
            <span className="px-2.5 py-1.5 rounded-lg bg-black/30 border border-white/10 text-white/85">
              实时倍速：{effectiveRateLabel}
            </span>
            <span
              className="px-2.5 py-1.5 rounded-lg border font-semibold"
              style={{
                backgroundColor: musicLabSettings.enabled
                  ? `${activePalette.primary}26`
                  : 'rgba(255,255,255,0.05)',
                borderColor: musicLabSettings.enabled
                  ? `${activePalette.primary}66`
                  : 'rgba(255,255,255,0.1)',
                color: musicLabSettings.enabled ? '#ffffff' : 'rgba(255,255,255,0.55)',
              }}
            >
              {musicLabSettings.enabled ? '实验室处理激活中' : '直通对比模式'}
            </span>
          </div>
        </div>

        {/* Live Spectrum Canvas */}
        <div className="relative rounded-2xl bg-black/35 border border-white/10 overflow-hidden p-2">
          <canvas
            ref={canvasRef}
            data-testid="music-lab-spectrum-canvas"
            className="w-full h-24 sm:h-28 block"
          />
          <div className="flex items-center justify-between gap-2 text-[10px] font-mono-tabular text-white/40 px-1 pt-1">
            <span className="whitespace-nowrap shrink-0">20 Hz</span>
            <span className="truncate text-center">
              实时频谱与示波波形
              <span className="hidden sm:inline">（包含采样率折叠与滤波衰减结果）</span>
            </span>
            <span className="whitespace-nowrap shrink-0">20 kHz</span>
          </div>
        </div>

        {/* Scrub Bar */}
        <div className="flex items-center gap-3">
          <span className="text-[11px] font-mono-tabular text-white/60 w-10 text-right">
            {formatTime(currentTime)}
          </span>
          <input
            type="range"
            aria-label="试听播放进度条"
            min={0}
            max={Math.max(1, safeDuration)}
            step={0.1}
            value={Math.min(currentTime, Math.max(1, safeDuration))}
            onChange={(e) => seekTo(Number(e.target.value))}
            disabled={!currentTrack}
            className="lumina-range flex-1 cursor-pointer"
            style={{ accentColor: activePalette.primary }}
          />
          <span className="text-[11px] font-mono-tabular text-white/60 w-10">
            {formatTime(safeDuration)}
          </span>
        </div>
      </section>

      {/* One-Click Sound Design Presets */}
      <section aria-label="实验室声学方案预设" className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-white flex items-center gap-2">
            <Sparkles className="w-4 h-4" style={{ color: activePalette.primary }} />
            <span>一键声学实验预设（点击即刻应用并实时试听）</span>
          </h2>
          <span className="text-xs text-white/50">共 {MUSIC_LAB_PRESETS.length} 种精选音源质感</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {MUSIC_LAB_PRESETS.map((preset) => {
            const isActive = activePresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => void applyPreset(preset.id)}
                className={`text-left rounded-2xl p-3.5 border transition-all cursor-pointer space-y-1.5 ${
                  isActive
                    ? 'bg-white/[0.12] border-white/30 shadow-lg'
                    : 'bg-white/[0.04] hover:bg-white/[0.08] border-white/10'
                }`}
                style={
                  isActive
                    ? {
                        borderColor: `${activePalette.primary}99`,
                        boxShadow: `0 8px 24px -8px ${activePalette.primary}44`,
                      }
                    : undefined
                }
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-white truncate">
                    {preset.name}
                  </span>
                  <span
                    className="text-[10px] font-mono-tabular px-1.5 py-0.5 rounded-md bg-black/30 border border-white/10 shrink-0"
                    style={{ color: isActive ? activePalette.primary : 'rgba(255,255,255,0.65)' }}
                  >
                    {preset.tag}
                  </span>
                </div>
                <p className="text-[11px] text-white/55 leading-relaxed line-clamp-2">
                  {preset.description}
                </p>
              </button>
            );
          })}
        </div>
      </section>

      {/* 4 Parameter Modules */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Card 1: Sampling Rate, Bit Depth, Dither & Speed/Pitch */}
        <section className="rounded-3xl bg-white/[0.04] border border-white/12 p-5 space-y-5">
          <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-3">
            <div className="flex items-center gap-2">
              <Radio className="w-4 h-4" style={{ color: activePalette.primary }} />
              <h2 className="text-sm font-semibold text-white">
                采样率、量化位深与变速变调
              </h2>
            </div>
            <span className="text-[11px] text-white/50">Resampling & Time</span>
          </div>

          {/* Target Sample Rate */}
          <div className="space-y-2.5">
            <LabSlider
              id="lab-sample-rate"
              label="目标采样率 (Sample Rate)"
              valueDisplay={`${musicLabSettings.targetSampleRateHz} Hz`}
              value={musicLabSettings.targetSampleRateHz}
              min={6000}
              max={48000}
              step={25}
              accentHex={activePalette.primary}
              hint="通过 AudioWorklet 零阶保持重采样，低于 22kHz 会带来复古硬件颗粒与高频折叠。"
              onChange={(val) => updateParam('targetSampleRateHz', val)}
            />
            <div className="flex flex-wrap gap-1.5">
              {QUICK_SAMPLE_RATES.map((sr) => (
                <button
                  key={sr.hz}
                  type="button"
                  onClick={() => updateParam('targetSampleRateHz', sr.hz)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-mono-tabular border transition-colors cursor-pointer ${
                    musicLabSettings.targetSampleRateHz === sr.hz
                      ? 'bg-white/15 border-white/35 text-white font-semibold'
                      : 'bg-white/[0.04] border-white/10 text-white/65 hover:text-white'
                  }`}
                >
                  {sr.label}
                </button>
              ))}
            </div>
          </div>

          {/* Bit Depth & Dither */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <LabSlider
                id="lab-bit-depth"
                label="量化位深 (Bit Depth)"
                valueDisplay={`${musicLabSettings.bitDepth} bit`}
                value={musicLabSettings.bitDepth}
                min={4}
                max={24}
                step={1}
                accentHex={activePalette.primary}
                onChange={(val) => updateParam('bitDepth', val)}
              />
              <div className="flex flex-wrap gap-1">
                {QUICK_BIT_DEPTHS.map((bits) => (
                  <button
                    key={bits}
                    type="button"
                    onClick={() => updateParam('bitDepth', bits)}
                    className={`px-2 py-0.5 rounded-md text-[10px] font-mono-tabular border cursor-pointer ${
                      musicLabSettings.bitDepth === bits
                        ? 'bg-white/15 border-white/35 text-white'
                        : 'bg-white/[0.04] border-white/10 text-white/60 hover:text-white'
                    }`}
                  >
                    {bits}b
                  </button>
                ))}
              </div>
            </div>

            <LabSlider
              id="lab-dither"
              label="TPDF 三角抖动噪声 (Dither)"
              valueDisplay={`${musicLabSettings.ditherAmount}%`}
              value={musicLabSettings.ditherAmount}
              min={0}
              max={100}
              step={1}
              accentHex={activePalette.secondary}
              hint="在低位深量化时减少谐波台阶畸变，模拟母带抖动。"
              onChange={(val) => updateParam('ditherAmount', val)}
            />
          </div>

          {/* Playback Rate, Preserve Pitch & Fine Tune */}
          <div className="space-y-3 pt-2 border-t border-white/10">
            <LabSlider
              id="lab-playback-rate"
              label="播放速度倍率 (Speed)"
              valueDisplay={`${musicLabSettings.playbackRate.toFixed(2)}x`}
              value={musicLabSettings.playbackRate}
              min={0.5}
              max={2.0}
              step={0.01}
              accentHex={activePalette.primary}
              onChange={(val) => updateParam('playbackRate', val)}
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                {QUICK_SPEEDS.map((spd) => (
                  <button
                    key={spd}
                    type="button"
                    onClick={() => updateParam('playbackRate', spd)}
                    className={`px-2 py-1 rounded-lg text-[11px] font-mono-tabular border cursor-pointer ${
                      Math.abs(musicLabSettings.playbackRate - spd) < 0.005
                        ? 'bg-white/15 border-white/35 text-white font-semibold'
                        : 'bg-white/[0.04] border-white/10 text-white/65 hover:text-white'
                    }`}
                  >
                    {spd.toFixed(2)}x
                  </button>
                ))}
              </div>

              <label className="inline-flex items-center gap-2 text-xs text-white/80 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={musicLabSettings.preservesPitch}
                  onChange={(e) => updateParam('preservesPitch', e.target.checked)}
                  className="w-4 h-4 rounded accent-pink-500 cursor-pointer"
                />
                <span>变速时锁定原调 (Preserve Pitch)</span>
              </label>
            </div>

            <LabSlider
              id="lab-fine-tune"
              label="音分微调 / 磁带变调 (Fine Tune)"
              valueDisplay={`${musicLabSettings.fineTuneCents > 0 ? '+' : ''}${musicLabSettings.fineTuneCents} cents`}
              value={musicLabSettings.fineTuneCents}
              min={-1200}
              max={1200}
              step={10}
              accentHex={activePalette.secondary}
              hint="±100 cents = 1 个半音；关闭「锁定原调」时同步作用于磁带式联动变调，双轨分离模式精准 detune。"
              onChange={(val) => updateParam('fineTuneCents', val)}
            />
          </div>
        </section>

        {/* Card 2: Filters & Harmonic Shaping */}
        <section className="rounded-3xl bg-white/[0.04] border border-white/12 p-5 space-y-5">
          <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-3">
            <div className="flex items-center gap-2">
              <Sliders className="w-4 h-4" style={{ color: activePalette.primary }} />
              <h2 className="text-sm font-semibold text-white">
                共振滤波器与频段谐波塑形
              </h2>
            </div>
            <span className="text-[11px] text-white/50">Filters & Harmonics</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <LabSlider
              id="lab-hp-hz"
              label="高通截止频率 (High-Pass)"
              valueDisplay={`${musicLabSettings.highpassHz} Hz`}
              value={musicLabSettings.highpassHz}
              min={20}
              max={2000}
              step={5}
              accentHex={activePalette.primary}
              onChange={(val) => updateParam('highpassHz', val)}
            />
            <LabSlider
              id="lab-hp-q"
              label="高通共振峰 (HP Q)"
              valueDisplay={musicLabSettings.highpassQ.toFixed(1)}
              value={musicLabSettings.highpassQ}
              min={0.5}
              max={10}
              step={0.1}
              accentHex={activePalette.secondary}
              onChange={(val) => updateParam('highpassQ', val)}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <LabSlider
              id="lab-lp-hz"
              label="低通截止频率 (Low-Pass)"
              valueDisplay={`${musicLabSettings.lowpassHz} Hz`}
              value={musicLabSettings.lowpassHz}
              min={800}
              max={20000}
              step={50}
              accentHex={activePalette.primary}
              onChange={(val) => updateParam('lowpassHz', val)}
            />
            <LabSlider
              id="lab-lp-q"
              label="低通共振峰 (LP Q)"
              valueDisplay={musicLabSettings.lowpassQ.toFixed(1)}
              value={musicLabSettings.lowpassQ}
              min={0.5}
              max={10}
              step={0.1}
              accentHex={activePalette.secondary}
              onChange={(val) => updateParam('lowpassQ', val)}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-white/10">
            <LabSlider
              id="lab-mid-freq"
              label="人声/中频聚焦中心"
              valueDisplay={`${musicLabSettings.midFocusFreqHz} Hz`}
              value={musicLabSettings.midFocusFreqHz}
              min={300}
              max={5000}
              step={20}
              accentHex={activePalette.primary}
              onChange={(val) => updateParam('midFocusFreqHz', val)}
            />
            <LabSlider
              id="lab-mid-gain"
              label="中频聚焦增益"
              valueDisplay={`${musicLabSettings.midFocusGainDb > 0 ? '+' : ''}${musicLabSettings.midFocusGainDb.toFixed(1)} dB`}
              value={musicLabSettings.midFocusGainDb}
              min={-12}
              max={12}
              step={0.5}
              accentHex={activePalette.secondary}
              onChange={(val) => updateParam('midFocusGainDb', val)}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <LabSlider
              id="lab-sub-bass"
              label="次低频暖厚谐波 (Sub Bass)"
              valueDisplay={`${musicLabSettings.subBassHarmonic}%`}
              value={musicLabSettings.subBassHarmonic}
              min={0}
              max={100}
              step={1}
              accentHex={activePalette.primary}
              onChange={(val) => updateParam('subBassHarmonic', val)}
            />
            <LabSlider
              id="lab-air-gain"
              label="极高频空气感 (10kHz+ Air)"
              valueDisplay={`${musicLabSettings.airPresenceGainDb > 0 ? '+' : ''}${musicLabSettings.airPresenceGainDb.toFixed(1)} dB`}
              value={musicLabSettings.airPresenceGainDb}
              min={-12}
              max={12}
              step={0.5}
              accentHex={activePalette.secondary}
              onChange={(val) => updateParam('airPresenceGainDb', val)}
            />
          </div>
        </section>

        {/* Card 3: Tube Saturation & Dynamics Compressor */}
        <section className="rounded-3xl bg-white/[0.04] border border-white/12 p-5 space-y-5">
          <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-3">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4" style={{ color: activePalette.primary }} />
              <h2 className="text-sm font-semibold text-white">
                电子管饱和激励与母带动态压缩
              </h2>
            </div>
            <span className="text-[11px] text-white/50">Saturation & Dynamics</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <LabSlider
              id="lab-tube-drive"
              label="电子管偶次谐波激励 (Tube Drive)"
              valueDisplay={`${musicLabSettings.tubeDrive}%`}
              value={musicLabSettings.tubeDrive}
              min={0}
              max={100}
              step={1}
              accentHex={activePalette.primary}
              hint="非对称双曲正切波形塑形，增加模拟暖色与磁带紧致感。"
              onChange={(val) => updateParam('tubeDrive', val)}
            />
            <LabSlider
              id="lab-output-trim"
              label="实验室输出电平微调 (Output Trim)"
              valueDisplay={`${musicLabSettings.outputTrimDb > 0 ? '+' : ''}${musicLabSettings.outputTrimDb.toFixed(1)} dB`}
              value={musicLabSettings.outputTrimDb}
              min={-12}
              max={6}
              step={0.5}
              accentHex={activePalette.secondary}
              hint="对比试听时用于对齐主观响度。"
              onChange={(val) => updateParam('outputTrimDb', val)}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-white/10">
            <LabSlider
              id="lab-comp-thresh"
              label="压缩阈值 (Threshold)"
              valueDisplay={`${musicLabSettings.compressorThresholdDb} dB`}
              value={musicLabSettings.compressorThresholdDb}
              min={-48}
              max={0}
              step={1}
              accentHex={activePalette.primary}
              onChange={(val) => updateParam('compressorThresholdDb', val)}
            />
            <LabSlider
              id="lab-comp-ratio"
              label="压缩比 (Ratio)"
              valueDisplay={`${musicLabSettings.compressorRatio.toFixed(1)} : 1`}
              value={musicLabSettings.compressorRatio}
              min={1}
              max={20}
              step={0.5}
              accentHex={activePalette.secondary}
              onChange={(val) => updateParam('compressorRatio', val)}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <LabSlider
              id="lab-comp-attack"
              label="启动时间 (Attack)"
              valueDisplay={`${musicLabSettings.compressorAttackMs} ms`}
              value={musicLabSettings.compressorAttackMs}
              min={1}
              max={100}
              step={1}
              accentHex={activePalette.primary}
              onChange={(val) => updateParam('compressorAttackMs', val)}
            />
            <LabSlider
              id="lab-comp-release"
              label="释放时间 (Release)"
              valueDisplay={`${musicLabSettings.compressorReleaseMs} ms`}
              value={musicLabSettings.compressorReleaseMs}
              min={40}
              max={800}
              step={10}
              accentHex={activePalette.secondary}
              onChange={(val) => updateParam('compressorReleaseMs', val)}
            />
          </div>
        </section>

        {/* Card 4: Spatial Stereo Matrix, Echo & Convolution Reverb */}
        <section className="rounded-3xl bg-white/[0.04] border border-white/12 p-5 space-y-5">
          <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-3">
            <div className="flex items-center gap-2">
              <Waves className="w-4 h-4" style={{ color: activePalette.primary }} />
              <h2 className="text-sm font-semibold text-white">
                声场宽幅、Haas 延迟、反馈回声与大厅混响
              </h2>
            </div>
            <span className="text-[11px] text-white/50">Space & Matrix</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <LabSlider
              id="lab-stereo-pan"
              label="声像左右偏置 (Pan)"
              valueDisplay={
                musicLabSettings.stereoPan === 0
                  ? 'C 中置'
                  : musicLabSettings.stereoPan < 0
                  ? `L ${Math.abs(musicLabSettings.stereoPan)}%`
                  : `R ${musicLabSettings.stereoPan}%`
              }
              value={musicLabSettings.stereoPan}
              min={-100}
              max={100}
              step={1}
              accentHex={activePalette.primary}
              onChange={(val) => updateParam('stereoPan', val)}
            />
            <LabSlider
              id="lab-stereo-width"
              label="M/S 立体声场宽度 (Width)"
              valueDisplay={`${musicLabSettings.labStereoWidth}%`}
              value={musicLabSettings.labStereoWidth}
              min={0}
              max={200}
              step={2}
              accentHex={activePalette.secondary}
              onChange={(val) => updateParam('labStereoWidth', val)}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <LabSlider
              id="lab-haas-delay"
              label="右声道 Haas 微延迟"
              valueDisplay={`${musicLabSettings.haasDelayMs.toFixed(1)} ms`}
              value={musicLabSettings.haasDelayMs}
              min={0}
              max={35}
              step={0.5}
              accentHex={activePalette.primary}
              onChange={(val) => updateParam('haasDelayMs', val)}
            />
            <div className="flex flex-col justify-center gap-2.5 bg-white/[0.03] border border-white/10 rounded-2xl p-3">
              <label className="inline-flex items-center gap-2 text-xs text-white/85 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={musicLabSettings.monoFold}
                  onChange={(e) => updateParam('monoFold', e.target.checked)}
                  className="w-4 h-4 rounded accent-pink-500 cursor-pointer"
                />
                <span>单声道相位检查 (Mono Fold)</span>
              </label>
              <label className="inline-flex items-center gap-2 text-xs text-white/85 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={musicLabSettings.phaseInvertRight}
                  onChange={(e) => updateParam('phaseInvertRight', e.target.checked)}
                  className="w-4 h-4 rounded accent-pink-500 cursor-pointer"
                />
                <span>右声道 180° 反相 (Side 异相实验)</span>
              </label>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-white/10">
            <LabSlider
              id="lab-echo-delay"
              label="回声延迟时间"
              valueDisplay={`${musicLabSettings.echoDelayMs} ms`}
              value={musicLabSettings.echoDelayMs}
              min={40}
              max={800}
              step={10}
              accentHex={activePalette.primary}
              onChange={(val) => updateParam('echoDelayMs', val)}
            />
            <LabSlider
              id="lab-echo-feedback"
              label="回声反馈次数"
              valueDisplay={`${musicLabSettings.echoFeedback}%`}
              value={musicLabSettings.echoFeedback}
              min={0}
              max={75}
              step={1}
              accentHex={activePalette.secondary}
              onChange={(val) => updateParam('echoFeedback', val)}
            />
            <LabSlider
              id="lab-echo-mix"
              label="回声干湿混合"
              valueDisplay={`${musicLabSettings.echoMix}%`}
              value={musicLabSettings.echoMix}
              min={0}
              max={65}
              step={1}
              accentHex={activePalette.primary}
              onChange={(val) => updateParam('echoMix', val)}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <LabSlider
              id="lab-reverb-decay"
              label="卷积大厅衰减时长 (Reverb Decay)"
              valueDisplay={`${musicLabSettings.reverbDecaySec.toFixed(1)} s`}
              value={musicLabSettings.reverbDecaySec}
              min={0.4}
              max={5.5}
              step={0.1}
              accentHex={activePalette.primary}
              onChange={(val) => updateParam('reverbDecaySec', val)}
            />
            <LabSlider
              id="lab-reverb-wet"
              label="卷积空间混响湿声比例 (Wet)"
              valueDisplay={`${musicLabSettings.reverbWet}%`}
              value={musicLabSettings.reverbWet}
              min={0}
              max={80}
              step={1}
              accentHex={activePalette.secondary}
              onChange={(val) => updateParam('reverbWet', val)}
            />
          </div>
        </section>
      </div>

      {/* Footer note */}
      <footer className="rounded-2xl bg-white/[0.03] border border-white/10 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-white/55">
        <span className="flex items-center gap-2">
          <Volume2 className="w-4 h-4 shrink-0" style={{ color: activePalette.primary }} />
          实验室参数独立挂载于音质调音台之后，可随时切换「原声直通旁通」做 AB 盲听对比；所有调节都会自动保存。
        </span>
        <span className="flex items-center gap-1.5 font-mono-tabular text-white/45">
          <Disc3 className="w-3.5 h-3.5" />
          <span>29 Real-Time Audio Params</span>
        </span>
      </footer>
    </div>
  );
};
