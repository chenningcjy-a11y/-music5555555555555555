import { alignOctaveToRef } from '../audio/PitchDetector';

export interface PitchSamplePoint {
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

interface SkillWave {
  age: number;
  maxAge: number;
  color: string;
}

/**
 * High-DPI scrolling real-time pitch chart renderer:
 * - Dark recessed rounded bars = standard/reference song vocal region (暗部)
 * - Bright luminous ribbon = orb swept path where user sang (高亮)
 * - Iridescent aurora gradient + champagne core + sparkles = perfect overlap (完美对应)
 * - Dynamic auto-centering 16-semitone lane so every semitone step glides clearly
 */
export class PitchChart {
  private viewCenterMidi = 60;
  private orbY: number | null = null;
  private sparkles: SparkleParticle[] = [];
  private skillWaves: SkillWave[] = [];

  public reset(): void {
    this.viewCenterMidi = 60;
    this.orbY = null;
    this.sparkles = [];
    this.skillWaves = [];
  }

  public triggerSkillWave(color: string): void {
    this.skillWaves.push({ age: 0, maxAge: 0.78, color });
    if (this.skillWaves.length > 6) {
      this.skillWaves.shift();
    }
  }

  public render(
    canvas: HTMLCanvasElement,
    samples: PitchSamplePoint[],
    currentTime: number,
    refMidi: number,
    userMidi: number,
    isPlaying: boolean,
    dt: number
  ): void {
    const ctx = canvas.getContext('2d');
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (!ctx || w <= 0 || h <= 0) return;

    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    // Subtle pitch grid lines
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

    // Auto-center 16-semitone pitch lane around active vocal register
    const laneAnchor = refMidi > 0 ? refMidi : userMidi;
    if (laneAnchor > 0) {
      const diff = laneAnchor - this.viewCenterMidi;
      this.viewCenterMidi += Math.abs(diff) > 6 ? diff * 0.25 : diff * 0.05;
    }
    const viewCenter = this.viewCenterMidi;
    const halfSpan = 8;

    const midiToY = (midi: number) => {
      const norm = (midi - (viewCenter - halfSpan)) / (halfSpan * 2);
      const clamped = Math.max(0.04, Math.min(0.96, norm));
      return h - 18 - clamped * (h - 36);
    };

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const auroraGrad = ctx.createLinearGradient(0, 0, w, 0);
    auroraGrad.addColorStop(0.0, '#67e8f9');
    auroraGrad.addColorStop(0.32, '#c084fc');
    auroraGrad.addColorStop(0.64, '#fb7185');
    auroraGrad.addColorStop(1.0, '#fde68a');

    // PASS 1: Dark shaded recessed bars (music's corresponding vocal area)
    for (let i = 1; i < samples.length; i++) {
      const prev = samples[i - 1];
      const cur = samples[i];
      if (cur.refMidi <= 0 || prev.refMidi <= 0) continue;
      const x1 = cursorX + (prev.t - currentTime) * pxPerSec;
      const x2 = cursorX + (cur.t - currentTime) * pxPerSec;
      if (x2 < -18 || x1 > w + 18) continue;
      const y1 = midiToY(prev.refMidi);
      const y2 = midiToY(cur.refMidi);
      if (Math.abs(y2 - y1) > 48) continue;

      ctx.strokeStyle = 'rgba(255,255,255,0.16)';
      ctx.lineWidth = 18;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(8, 10, 20, 0.72)';
      ctx.lineWidth = 14;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }

    // PASS 2: Singer's swept orb path (bright highlight ribbon)
    for (let i = 1; i < samples.length; i++) {
      const prev = samples[i - 1];
      const cur = samples[i];
      if (cur.userMidi <= 0 || prev.userMidi <= 0) continue;
      const x1 = cursorX + (prev.t - currentTime) * pxPerSec;
      const x2 = cursorX + (cur.t - currentTime) * pxPerSec;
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

    // PASS 3: Iridescent aurora highlight where singer's path perfectly covers dark bar
    for (let i = 1; i < samples.length; i++) {
      const prev = samples[i - 1];
      const cur = samples[i];
      if (!cur.isPerfect || cur.refMidi <= 0 || prev.refMidi <= 0) continue;
      const x1 = cursorX + (prev.t - currentTime) * pxPerSec;
      const x2 = cursorX + (cur.t - currentTime) * pxPerSec;
      if (x2 < -18 || x1 > w + 18) continue;

      const ry1 = midiToY(prev.refMidi);
      const ry2 = midiToY(cur.refMidi);
      if (Math.abs(ry2 - ry1) > 48) continue;

      ctx.save();
      ctx.shadowColor = '#fb7185';
      ctx.shadowBlur = 22;
      ctx.strokeStyle = auroraGrad;
      ctx.lineWidth = 17;
      ctx.beginPath();
      ctx.moveTo(x1, ry1);
      ctx.lineTo(x2, ry2);
      ctx.stroke();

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

    // Vertical cursor guide line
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

    // Smooth center orb
    const latest = samples[samples.length - 1];
    const targetMidi =
      latest?.userMidi > 0
        ? alignOctaveToRef(latest.userMidi, latest.refMidi || viewCenter)
        : latest?.refMidi || 0;
    const targetY = targetMidi > 0 ? midiToY(targetMidi) : h * 0.5;
    if (this.orbY === null) {
      this.orbY = targetY;
    } else {
      this.orbY += (targetY - this.orbY) * 0.28;
    }
    const cy = this.orbY;

    if (latest?.isPerfect && isPlaying) {
      const palette = ['#fde68a', '#fb7185', '#c084fc', '#67e8f9', '#ffffff'];
      for (let k = 0; k < 2; k++) {
        if (this.sparkles.length < 48) {
          this.sparkles.push({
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

    const nextSparkles: SparkleParticle[] = [];
    for (const p of this.sparkles) {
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
    this.sparkles = nextSparkles;

    // Subtle, agile skill-card activation wave centered on the cursor orb
    if (this.skillWaves.length > 0) {
      const nextWaves: SkillWave[] = [];
      for (const wave of this.skillWaves) {
        wave.age += dt;
        if (wave.age >= wave.maxAge) continue;
        const p = wave.age / wave.maxAge;
        const eased = 1 - Math.pow(1 - p, 3);
        const alpha = (1 - p) * 0.72;

        ctx.save();
        // Compact expanding luminous ring around orb
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = wave.color;
        ctx.lineWidth = Math.max(1, 3.2 * (1 - p));
        ctx.shadowColor = wave.color;
        ctx.shadowBlur = 16;
        ctx.beginPath();
        ctx.arc(cursorX, cy, 10 + eased * 44, 0, Math.PI * 2);
        ctx.stroke();

        // Delicate horizontal gleam sweep across pitch lane
        const gleamW = w * 0.48 * eased;
        const gleamGrad = ctx.createLinearGradient(cursorX - gleamW, cy, cursorX + gleamW, cy);
        gleamGrad.addColorStop(0, 'rgba(255,255,255,0)');
        gleamGrad.addColorStop(0.5, wave.color);
        gleamGrad.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.globalAlpha = alpha * 0.55;
        ctx.fillStyle = gleamGrad;
        ctx.fillRect(cursorX - gleamW, cy - 2.5 * (1 - p * 0.5), gleamW * 2, 5 * (1 - p * 0.5));
        ctx.restore();

        nextWaves.push(wave);
      }
      this.skillWaves = nextWaves;
    }

    if (latest?.isPerfect) {
      ctx.save();
      ctx.strokeStyle = 'rgba(253, 230, 138, 0.72)';
      ctx.lineWidth = 2;
      ctx.shadowColor = '#fb7185';
      ctx.shadowBlur = 22;
      ctx.beginPath();
      ctx.arc(cursorX, cy, 13, 0, Math.PI * 2);
      ctx.stroke();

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
      ctx.save();
      ctx.fillStyle = '#ffffff';
      ctx.shadowColor = 'rgba(255,255,255,0.95)';
      ctx.shadowBlur = 18;
      ctx.beginPath();
      ctx.arc(cursorX, cy, 7.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    } else {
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
