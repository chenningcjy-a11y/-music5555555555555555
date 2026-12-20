import type {
  BuiltInMdxModelId,
  StemSeparationQuality,
  StemSeparationRefineOptions,
} from '../types/music';

/**
 * Multi-model UVR MDX-Net STFT / iSTFT, ensemble blending & WAV encoding utilities.
 * Supports:
 * - UVR-MDX-NET-Voc_FT (default high-accuracy vocal + accompaniment separation)
 * - UVR-MDX-NET-Inst_HQ_4 (dedicated instrumental / beat / background extraction)
 * - UVR-MDX-Ensemble (dual-model Voc_FT + Inst_HQ_4 complementary fusion)
 * - Kim_Vocal_2 (classic compatibility model)
 *
 * Shared cleanly by both the browser (onnxruntime-web) and Node.js server (onnxruntime-node).
 */

export type EnsembleMdxModelId =
  | 'UVR-MDX-Ensemble'
  | 'UVR-MDX-HQ5-Ensemble'
  | 'UVR-MDX-Kim-Ensemble';

export type SingleMdxModelId = Exclude<BuiltInMdxModelId, EnsembleMdxModelId>;

export interface MdxSingleModelSpec {
  id: SingleMdxModelId;
  name: string;
  shortLabel: string;
  description: string;
  filename: string;
  sha256: string;
  sizeBytes: number;
  primaryStem: 'vocals' | 'instrumental';
  sampleRate: 44100;
  nFft: 7680 | 6144 | 5120;
  n1: 15 | 5 | 3;
  n2: 512 | 1024 | 2048;
  log2N2: 9 | 10 | 11;
  hopLength: 1024;
  dimF: 3072 | 2560 | 2048;
  framesPerChunk: 256;
  compensate: number;
  chunkSamples: number;
  trimSamples: number;
}

export interface MdxModelDescriptor {
  id: BuiltInMdxModelId;
  name: string;
  shortLabel: string;
  description: string;
  isEnsemble: boolean;
  models: MdxSingleModelSpec[];
  sampleRate: 44100;
  chunkSamples: number;
}

export const MDX_SINGLE_MODELS: Record<SingleMdxModelId, MdxSingleModelSpec> = {
  'UVR-MDX-NET-Voc_FT': {
    id: 'UVR-MDX-NET-Voc_FT',
    name: 'UVR MDX-Net Voc_FT (高精人声与伴奏)',
    shortLabel: 'Voc_FT · 推荐默认',
    description: '高精人声与伴奏分离模型，人声通透、节拍与背景音乐还原干净',
    filename: 'UVR-MDX-NET-Voc_FT.onnx',
    sha256: '534b2070fcc7df514b13ef660dc8cbb328679c2374d04354a5c42bb14ecce111',
    sizeBytes: 66762490,
    primaryStem: 'vocals',
    sampleRate: 44100,
    nFft: 7680,
    n1: 15,
    n2: 512,
    log2N2: 9,
    hopLength: 1024,
    dimF: 3072,
    framesPerChunk: 256,
    compensate: 1.021,
    chunkSamples: 1024 * (256 - 1), // 261,120
    trimSamples: 7680 / 2, // 3,840
  },
  'UVR-MDX-NET-Inst_HQ_5': {
    id: 'UVR-MDX-NET-Inst_HQ_5',
    name: 'UVR MDX-Net Inst_HQ_5 (新代旗舰伴奏)',
    shortLabel: 'Inst_HQ_5 · 新代伴奏',
    description: '新一代高保真伴奏提取网络，鼓点瞬态与全频乐器质感进一步升级',
    filename: 'UVR-MDX-NET-Inst_HQ_5.onnx',
    sha256: '811cb24095d865763752310848b7ec86aeede0626cb05749ab35350e46897000',
    sizeBytes: 59074342,
    primaryStem: 'instrumental',
    sampleRate: 44100,
    nFft: 5120,
    n1: 5,
    n2: 1024,
    log2N2: 10,
    hopLength: 1024,
    dimF: 2560,
    framesPerChunk: 256,
    compensate: 1.01,
    chunkSamples: 1024 * (256 - 1),
    trimSamples: 5120 / 2,
  },
  'UVR-MDX-NET-Inst_HQ_4': {
    id: 'UVR-MDX-NET-Inst_HQ_4',
    name: 'UVR MDX-Net Inst_HQ_4 (专精伴奏/节拍/背景)',
    shortLabel: 'Inst_HQ_4 · 极速伴奏',
    description: '专精背景音乐、鼓点节拍与环境乐器提取，推理更快且伴奏饱满',
    filename: 'UVR-MDX-NET-Inst_HQ_4.onnx',
    sha256: '3c4b5b9b05090fdf238f38ba5046813982d50e2a652e9cb3324ea79720c3c9c8',
    sizeBytes: 59074342,
    primaryStem: 'instrumental',
    sampleRate: 44100,
    nFft: 5120,
    n1: 5,
    n2: 1024,
    log2N2: 10,
    hopLength: 1024,
    dimF: 2560,
    framesPerChunk: 256,
    compensate: 1.019,
    chunkSamples: 1024 * (256 - 1), // 261,120
    trimSamples: 5120 / 2, // 2,560
  },
  'UVR-MDX-NET-Inst_HQ_3': {
    id: 'UVR-MDX-NET-Inst_HQ_3',
    name: 'UVR MDX-Net Inst_HQ_3 (宽频细腻伴奏)',
    shortLabel: 'Inst_HQ_3 · 宽频伴奏',
    description: '6144-FFT 宽频段解析伴奏提取，保留高频弦乐与合成器细腻纹理',
    filename: 'UVR-MDX-NET-Inst_HQ_3.onnx',
    sha256: '317554b07fe1ea5279a77f2b1520a41ea4b93432560c4ffd08792c30fddf9adc',
    sizeBytes: 66759214,
    primaryStem: 'instrumental',
    sampleRate: 44100,
    nFft: 6144,
    n1: 3,
    n2: 2048,
    log2N2: 11,
    hopLength: 1024,
    dimF: 3072,
    framesPerChunk: 256,
    compensate: 1.022,
    chunkSamples: 1024 * (256 - 1),
    trimSamples: 6144 / 2,
  },
  UVR_MDXNET_Main: {
    id: 'UVR_MDXNET_Main',
    name: 'UVR MDX-Net Main (全曲均衡主力)',
    shortLabel: 'MDXNET_Main · 均衡主力',
    description: '经典通用人声与乐器分离主力模型，适用流行/摇滚/电音全曲风',
    filename: 'UVR_MDXNET_Main.onnx',
    sha256: '8289784cda38543ff431add4070662813311a8cccfc0112ca82f76d9dba2b4ca',
    sizeBytes: 66759214,
    primaryStem: 'vocals',
    sampleRate: 44100,
    nFft: 7680,
    n1: 15,
    n2: 512,
    log2N2: 9,
    hopLength: 1024,
    dimF: 3072,
    framesPerChunk: 256,
    compensate: 1.043,
    chunkSamples: 1024 * (256 - 1),
    trimSamples: 7680 / 2,
  },
  Kim_Vocal_2: {
    id: 'Kim_Vocal_2',
    name: 'UVR MDX-Net Kim_Vocal_2 (经典人声 v2)',
    shortLabel: 'Kim_Vocal_2 · 人声 v2',
    description: '经典高清人声提取模型 v2，人声线条清晰，齿音自然不干瘪',
    filename: 'Kim_Vocal_2.onnx',
    sha256: 'ce74ef3b6a6024ce44211a07be9cf8bc6d87728cc852a68ab34eb8e58cde9c8b',
    sizeBytes: 66759214,
    primaryStem: 'vocals',
    sampleRate: 44100,
    nFft: 7680,
    n1: 15,
    n2: 512,
    log2N2: 9,
    hopLength: 1024,
    dimF: 3072,
    framesPerChunk: 256,
    compensate: 1.009,
    chunkSamples: 1024 * (256 - 1),
    trimSamples: 7680 / 2,
  },
  Kim_Vocal_1: {
    id: 'Kim_Vocal_1',
    name: 'UVR MDX-Net Kim_Vocal_1 (柔和尾音人声 v1)',
    shortLabel: 'Kim_Vocal_1 · 柔和人声',
    description: '偏好保留抒情人声气声与自然混响尾音，适合民谣与现场演唱曲目',
    filename: 'Kim_Vocal_1.onnx',
    sha256: 'f313140ef8fecc3041881b60ecb993d985a0281a138b2fb634aa8901aebc38cb',
    sizeBytes: 66759214,
    primaryStem: 'vocals',
    sampleRate: 44100,
    nFft: 7680,
    n1: 15,
    n2: 512,
    log2N2: 9,
    hopLength: 1024,
    dimF: 3072,
    framesPerChunk: 256,
    compensate: 1.043,
    chunkSamples: 1024 * (256 - 1),
    trimSamples: 7680 / 2,
  },
  UVR_MDXNET_KARA_2: {
    id: 'UVR_MDXNET_KARA_2',
    name: 'UVR MDX-Net KARA_2 (主唱提取·伴奏留和声)',
    shortLabel: 'KARA_2 · 卡拉 OK 留和声',
    description: '专精主唱与伴唱和声分离：仅提取主唱，伴奏轨道自动保留背景和声',
    filename: 'UVR_MDXNET_KARA_2.onnx',
    sha256: 'bf32e15105a09c0f7dddd2b67346146334d6f3ecb399ed7638eba2ab07cbf5f4',
    sizeBytes: 52786726,
    primaryStem: 'instrumental',
    sampleRate: 44100,
    nFft: 5120,
    n1: 5,
    n2: 1024,
    log2N2: 10,
    hopLength: 1024,
    dimF: 2048,
    framesPerChunk: 256,
    compensate: 1.065,
    chunkSamples: 1024 * (256 - 1),
    trimSamples: 5120 / 2,
  },
};

export const DEFAULT_MDX_MODEL_ID: BuiltInMdxModelId = 'UVR-MDX-NET-Voc_FT';

export const MDX_MODEL_OPTIONS: MdxModelDescriptor[] = [
  {
    id: 'UVR-MDX-NET-Voc_FT',
    name: MDX_SINGLE_MODELS['UVR-MDX-NET-Voc_FT'].name,
    shortLabel: MDX_SINGLE_MODELS['UVR-MDX-NET-Voc_FT'].shortLabel,
    description: MDX_SINGLE_MODELS['UVR-MDX-NET-Voc_FT'].description,
    isEnsemble: false,
    models: [MDX_SINGLE_MODELS['UVR-MDX-NET-Voc_FT']],
    sampleRate: 44100,
    chunkSamples: 261120,
  },
  {
    id: 'UVR-MDX-HQ5-Ensemble',
    name: 'UVR 旗舰双网络协同 (Voc_FT + Inst_HQ_5)',
    shortLabel: 'HQ5 双模旗舰 · 极致纯度',
    description: '联立 Voc_FT 人声网络与新一代 Inst_HQ_5 伴奏网络，互补去串音表现最佳',
    isEnsemble: true,
    models: [
      MDX_SINGLE_MODELS['UVR-MDX-NET-Voc_FT'],
      MDX_SINGLE_MODELS['UVR-MDX-NET-Inst_HQ_5'],
    ],
    sampleRate: 44100,
    chunkSamples: 261120,
  },
  {
    id: 'UVR-MDX-Ensemble',
    name: 'UVR 双模型协同精分 (Voc_FT + Inst_HQ_4)',
    shortLabel: 'HQ4 双模协同 · 经典精分',
    description: '同时运行 Voc_FT 与 Inst_HQ_4 双网络并互补融合，适合复杂混音曲目',
    isEnsemble: true,
    models: [
      MDX_SINGLE_MODELS['UVR-MDX-NET-Voc_FT'],
      MDX_SINGLE_MODELS['UVR-MDX-NET-Inst_HQ_4'],
    ],
    sampleRate: 44100,
    chunkSamples: 261120,
  },
  {
    id: 'UVR-MDX-Kim-Ensemble',
    name: 'UVR 抒情双网络协同 (Kim_Vocal_2 + Inst_HQ_5)',
    shortLabel: 'Kim+HQ5 双模 · 抒情通透',
    description: '融合 Kim_Vocal_2 自然人声与 Inst_HQ_5 饱满伴奏，适合流行抒情与细腻人声',
    isEnsemble: true,
    models: [
      MDX_SINGLE_MODELS.Kim_Vocal_2,
      MDX_SINGLE_MODELS['UVR-MDX-NET-Inst_HQ_5'],
    ],
    sampleRate: 44100,
    chunkSamples: 261120,
  },
  {
    id: 'UVR-MDX-NET-Inst_HQ_5',
    name: MDX_SINGLE_MODELS['UVR-MDX-NET-Inst_HQ_5'].name,
    shortLabel: MDX_SINGLE_MODELS['UVR-MDX-NET-Inst_HQ_5'].shortLabel,
    description: MDX_SINGLE_MODELS['UVR-MDX-NET-Inst_HQ_5'].description,
    isEnsemble: false,
    models: [MDX_SINGLE_MODELS['UVR-MDX-NET-Inst_HQ_5']],
    sampleRate: 44100,
    chunkSamples: 261120,
  },
  {
    id: 'UVR-MDX-NET-Inst_HQ_4',
    name: MDX_SINGLE_MODELS['UVR-MDX-NET-Inst_HQ_4'].name,
    shortLabel: MDX_SINGLE_MODELS['UVR-MDX-NET-Inst_HQ_4'].shortLabel,
    description: MDX_SINGLE_MODELS['UVR-MDX-NET-Inst_HQ_4'].description,
    isEnsemble: false,
    models: [MDX_SINGLE_MODELS['UVR-MDX-NET-Inst_HQ_4']],
    sampleRate: 44100,
    chunkSamples: 261120,
  },
  {
    id: 'UVR-MDX-NET-Inst_HQ_3',
    name: MDX_SINGLE_MODELS['UVR-MDX-NET-Inst_HQ_3'].name,
    shortLabel: MDX_SINGLE_MODELS['UVR-MDX-NET-Inst_HQ_3'].shortLabel,
    description: MDX_SINGLE_MODELS['UVR-MDX-NET-Inst_HQ_3'].description,
    isEnsemble: false,
    models: [MDX_SINGLE_MODELS['UVR-MDX-NET-Inst_HQ_3']],
    sampleRate: 44100,
    chunkSamples: 261120,
  },
  {
    id: 'UVR_MDXNET_Main',
    name: MDX_SINGLE_MODELS.UVR_MDXNET_Main.name,
    shortLabel: MDX_SINGLE_MODELS.UVR_MDXNET_Main.shortLabel,
    description: MDX_SINGLE_MODELS.UVR_MDXNET_Main.description,
    isEnsemble: false,
    models: [MDX_SINGLE_MODELS.UVR_MDXNET_Main],
    sampleRate: 44100,
    chunkSamples: 261120,
  },
  {
    id: 'Kim_Vocal_2',
    name: MDX_SINGLE_MODELS.Kim_Vocal_2.name,
    shortLabel: MDX_SINGLE_MODELS.Kim_Vocal_2.shortLabel,
    description: MDX_SINGLE_MODELS.Kim_Vocal_2.description,
    isEnsemble: false,
    models: [MDX_SINGLE_MODELS.Kim_Vocal_2],
    sampleRate: 44100,
    chunkSamples: 261120,
  },
  {
    id: 'Kim_Vocal_1',
    name: MDX_SINGLE_MODELS.Kim_Vocal_1.name,
    shortLabel: MDX_SINGLE_MODELS.Kim_Vocal_1.shortLabel,
    description: MDX_SINGLE_MODELS.Kim_Vocal_1.description,
    isEnsemble: false,
    models: [MDX_SINGLE_MODELS.Kim_Vocal_1],
    sampleRate: 44100,
    chunkSamples: 261120,
  },
  {
    id: 'UVR_MDXNET_KARA_2',
    name: MDX_SINGLE_MODELS.UVR_MDXNET_KARA_2.name,
    shortLabel: MDX_SINGLE_MODELS.UVR_MDXNET_KARA_2.shortLabel,
    description: MDX_SINGLE_MODELS.UVR_MDXNET_KARA_2.description,
    isEnsemble: false,
    models: [MDX_SINGLE_MODELS.UVR_MDXNET_KARA_2],
    sampleRate: 44100,
    chunkSamples: 261120,
  },
];

export function isValidBuiltInMdxModelId(raw?: string | null): raw is BuiltInMdxModelId {
  return Boolean(raw && MDX_MODEL_OPTIONS.some((m) => m.id === raw));
}

export function normalizeBuiltInMdxModelId(raw?: string | null): BuiltInMdxModelId {
  if (isValidBuiltInMdxModelId(raw)) {
    return raw;
  }
  return DEFAULT_MDX_MODEL_ID;
}

export function getMdxModelDescriptor(id?: string | null): MdxModelDescriptor {
  const norm = normalizeBuiltInMdxModelId(id);
  return MDX_MODEL_OPTIONS.find((m) => m.id === norm) || MDX_MODEL_OPTIONS[0];
}

// Primary default spec kept for backward compatibility
export const MDX_MODEL_CONFIG = MDX_SINGLE_MODELS['UVR-MDX-NET-Voc_FT'];

interface FftTables {
  nFft: number;
  n1: number;
  n2: number;
  log2N2: number;
  hannWindow: Float64Array;
  cachedWinSqAcc: Float64Array;
  bitRevN2: Uint16Array;
  twN2Cos: Float64Array;
  twN2Sin: Float64Array;
  twCrossCos: Float64Array;
  twCrossSin: Float64Array;
  dftN1Cos: Float64Array;
  dftN1Sin: Float64Array;
}

const fftTableCache = new Map<number, FftTables>();

function ensureFftTables(spec: Pick<MdxSingleModelSpec, 'nFft' | 'n1' | 'n2' | 'log2N2' | 'hopLength' | 'framesPerChunk' | 'chunkSamples' | 'trimSamples'>): FftTables {
  const existing = fftTableCache.get(spec.nFft);
  if (existing) return existing;

  const { nFft, n1, n2, log2N2, hopLength, framesPerChunk, chunkSamples, trimSamples } = spec;

  const hannWindow = new Float64Array(nFft);
  for (let i = 0; i < nFft; i++) {
    hannWindow[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / nFft));
  }

  const paddedLen = chunkSamples + 2 * trimSamples;
  const cachedWinSqAcc = new Float64Array(paddedLen);
  for (let t = 0; t < framesPerChunk; t++) {
    const start = t * hopLength;
    for (let n = 0; n < nFft; n++) {
      const w = hannWindow[n];
      cachedWinSqAcc[start + n] += w * w;
    }
  }
  for (let i = 0; i < paddedLen; i++) {
    if (cachedWinSqAcc[i] < 1e-8) cachedWinSqAcc[i] = 1e-8;
  }

  const bitRevN2 = new Uint16Array(n2);
  for (let i = 0; i < n2; i++) {
    let x = i;
    let r = 0;
    for (let b = 0; b < log2N2; b++) {
      r = (r << 1) | (x & 1);
      x >>= 1;
    }
    bitRevN2[i] = r;
  }

  const twN2Cos = new Float64Array(n2 / 2);
  const twN2Sin = new Float64Array(n2 / 2);
  for (let i = 0; i < n2 / 2; i++) {
    const angle = (-2 * Math.PI * i) / n2;
    twN2Cos[i] = Math.cos(angle);
    twN2Sin[i] = Math.sin(angle);
  }

  const twCrossCos = new Float64Array(n1 * n2);
  const twCrossSin = new Float64Array(n1 * n2);
  for (let k1 = 0; k1 < n1; k1++) {
    for (let n2i = 0; n2i < n2; n2i++) {
      const angle = (-2 * Math.PI * k1 * n2i) / nFft;
      const idx = k1 * n2 + n2i;
      twCrossCos[idx] = Math.cos(angle);
      twCrossSin[idx] = Math.sin(angle);
    }
  }

  const dftN1Cos = new Float64Array(n1 * n1);
  const dftN1Sin = new Float64Array(n1 * n1);
  for (let k = 0; k < n1; k++) {
    for (let n = 0; n < n1; n++) {
      const angle = (-2 * Math.PI * k * n) / n1;
      const idx = k * n1 + n;
      dftN1Cos[idx] = Math.cos(angle);
      dftN1Sin[idx] = Math.sin(angle);
    }
  }

  const tables: FftTables = {
    nFft,
    n1,
    n2,
    log2N2,
    hannWindow,
    cachedWinSqAcc,
    bitRevN2,
    twN2Cos,
    twN2Sin,
    twCrossCos,
    twCrossSin,
    dftN1Cos,
    dftN1Sin,
  };
  fftTableCache.set(nFft, tables);
  return tables;
}

export interface MdxDspScratch {
  nFft: number;
  inRe: Float64Array;
  inIm: Float64Array;
  outRe: Float64Array;
  outIm: Float64Array;
  scratchRe: Float64Array;
  scratchIm: Float64Array;
  padded: Float32Array;
  overlapAcc: Float64Array;
}

export function createMdxScratchBuffers(
  spec: Pick<MdxSingleModelSpec, 'nFft' | 'chunkSamples' | 'trimSamples'> = MDX_MODEL_CONFIG
): MdxDspScratch {
  const paddedLen = spec.chunkSamples + 2 * spec.trimSamples;
  return {
    nFft: spec.nFft,
    inRe: new Float64Array(spec.nFft),
    inIm: new Float64Array(spec.nFft),
    outRe: new Float64Array(spec.nFft),
    outIm: new Float64Array(spec.nFft),
    scratchRe: new Float64Array(spec.nFft),
    scratchIm: new Float64Array(spec.nFft),
    padded: new Float32Array(paddedLen),
    overlapAcc: new Float64Array(paddedLen),
  };
}

function fftCooleyTukey(
  tables: FftTables,
  inRe: Float64Array,
  inIm: Float64Array,
  outRe: Float64Array,
  outIm: Float64Array,
  scratchRe: Float64Array,
  scratchIm: Float64Array
): void {
  const { n1, n2, bitRevN2, twN2Cos, twN2Sin, twCrossCos, twCrossSin, dftN1Cos, dftN1Sin } =
    tables;

  for (let i2 = 0; i2 < n2; i2++) {
    for (let k1 = 0; k1 < n1; k1++) {
      let sumRe = 0;
      let sumIm = 0;
      const rowOffset = k1 * n1;
      for (let i1 = 0; i1 < n1; i1++) {
        const srcIdx = i1 * n2 + i2;
        const xr = inRe[srcIdx];
        const xi = inIm[srcIdx];
        const c = dftN1Cos[rowOffset + i1];
        const s = dftN1Sin[rowOffset + i1];
        sumRe += xr * c - xi * s;
        sumIm += xr * s + xi * c;
      }
      const twIdx = k1 * n2 + i2;
      const tc = twCrossCos[twIdx];
      const ts = twCrossSin[twIdx];
      scratchRe[twIdx] = sumRe * tc - sumIm * ts;
      scratchIm[twIdx] = sumRe * ts + sumIm * tc;
    }
  }

  for (let k1 = 0; k1 < n1; k1++) {
    const base = k1 * n2;
    for (let i = 0; i < n2; i++) {
      const src = base + bitRevN2[i];
      outRe[base + i] = scratchRe[src];
      outIm[base + i] = scratchIm[src];
    }

    for (let size = 2; size <= n2; size <<= 1) {
      const half = size >> 1;
      const step = n2 / size;
      for (let i = 0; i < n2; i += size) {
        for (let j = 0; j < half; j++) {
          const twIdx = j * step;
          const c = twN2Cos[twIdx];
          const s = twN2Sin[twIdx];
          const evenIdx = base + i + j;
          const oddIdx = evenIdx + half;
          const or = outRe[oddIdx];
          const oi = outIm[oddIdx];
          const tr = or * c - oi * s;
          const ti = or * s + oi * c;
          const er = outRe[evenIdx];
          const ei = outIm[evenIdx];
          outRe[evenIdx] = er + tr;
          outIm[evenIdx] = ei + ti;
          outRe[oddIdx] = er - tr;
          outIm[oddIdx] = ei - ti;
        }
      }
    }
  }

  scratchRe.set(outRe);
  scratchIm.set(outIm);
  for (let k1 = 0; k1 < n1; k1++) {
    const srcBase = k1 * n2;
    for (let k2 = 0; k2 < n2; k2++) {
      const dst = k1 + n1 * k2;
      outRe[dst] = scratchRe[srcBase + k2];
      outIm[dst] = scratchIm[srcBase + k2];
    }
  }
}

function ifftCooleyTukey(
  tables: FftTables,
  inRe: Float64Array,
  inIm: Float64Array,
  outRe: Float64Array,
  outIm: Float64Array,
  scratchRe: Float64Array,
  scratchIm: Float64Array
): void {
  const nFft = tables.nFft;
  for (let i = 0; i < nFft; i++) {
    inIm[i] = -inIm[i];
  }
  fftCooleyTukey(tables, inRe, inIm, outRe, outIm, scratchRe, scratchIm);
  const invN = 1 / nFft;
  for (let i = 0; i < nFft; i++) {
    inIm[i] = -inIm[i];
    outRe[i] *= invN;
    outIm[i] = -outIm[i] * invN;
  }
}

function reflectIndex(idx: number, len: number): number {
  if (len <= 1) return 0;
  let i = idx;
  while (i < 0 || i >= len) {
    if (i < 0) i = -i;
    if (i >= len) i = 2 * len - 2 - i;
  }
  return i;
}

/**
 * Converts a 2-channel stereo waveform chunk of length `spec.chunkSamples` (261,120)
 * into a flat Float32Array tensor of shape [1, 4, spec.dimF, 256].
 */
export function stftChunkToTensor(
  left: Float32Array,
  right: Float32Array,
  tensorOut: Float32Array,
  scratch?: MdxDspScratch,
  spec: MdxSingleModelSpec = MDX_MODEL_CONFIG
): void {
  const tables = ensureFftTables(spec);
  const { nFft, hopLength, dimF, framesPerChunk, chunkSamples, trimSamples } = spec;
  const paddedLen = chunkSamples + 2 * trimSamples;

  const buf =
    scratch && scratch.nFft === nFft ? scratch : createMdxScratchBuffers(spec);
  const { inRe, inIm, outRe, outIm, scratchRe, scratchIm, padded } = buf;
  const planeSize = dimF * framesPerChunk;

  const processChannel = (
    signal: Float32Array,
    realPlaneOffset: number,
    imagPlaneOffset: number
  ) => {
    for (let i = 0; i < trimSamples; i++) {
      padded[i] = signal[reflectIndex(i - trimSamples, chunkSamples)];
    }
    padded.set(signal.subarray(0, chunkSamples), trimSamples);
    for (let i = chunkSamples + trimSamples; i < paddedLen; i++) {
      padded[i] = signal[reflectIndex(i - trimSamples, chunkSamples)];
    }

    for (let t = 0; t < framesPerChunk; t++) {
      const start = t * hopLength;
      for (let n = 0; n < nFft; n++) {
        inRe[n] = padded[start + n] * tables.hannWindow[n];
        inIm[n] = 0;
      }
      fftCooleyTukey(tables, inRe, inIm, outRe, outIm, scratchRe, scratchIm);

      for (let f = 0; f < dimF; f++) {
        const idx = f * framesPerChunk + t;
        tensorOut[realPlaneOffset + idx] = outRe[f];
        tensorOut[imagPlaneOffset + idx] = outIm[f];
      }
    }
  };

  processChannel(left, 0, planeSize);
  processChannel(right, planeSize * 2, planeSize * 3);
}

/**
 * Converts a model output Float32Array tensor of shape [1, 4, spec.dimF, 256]
 * back into 2-channel stereo waveform arrays of length `spec.chunkSamples` (261,120).
 */
export function tensorToIstftChunk(
  tensor: Float32Array,
  outLeft: Float32Array,
  outRight: Float32Array,
  compensateOverride?: number,
  scratch?: MdxDspScratch,
  spec: MdxSingleModelSpec = MDX_MODEL_CONFIG
): void {
  const tables = ensureFftTables(spec);
  const { nFft, hopLength, dimF, framesPerChunk, chunkSamples, trimSamples } = spec;
  const compensate = compensateOverride ?? spec.compensate;
  const planeSize = dimF * framesPerChunk;

  const buf =
    scratch && scratch.nFft === nFft ? scratch : createMdxScratchBuffers(spec);
  const {
    inRe: specRe,
    inIm: specIm,
    outRe: timeRe,
    outIm: timeIm,
    scratchRe,
    scratchIm,
    overlapAcc,
  } = buf;

  const reconstructChannel = (
    realPlaneOffset: number,
    imagPlaneOffset: number,
    dest: Float32Array
  ) => {
    overlapAcc.fill(0);

    for (let t = 0; t < framesPerChunk; t++) {
      specRe.fill(0);
      specIm.fill(0);

      for (let f = 0; f < dimF; f++) {
        const idx = f * framesPerChunk + t;
        const re = tensor[realPlaneOffset + idx];
        const im = tensor[imagPlaneOffset + idx];
        specRe[f] = re;
        specIm[f] = im;
        if (f > 0 && f < nFft / 2) {
          specRe[nFft - f] = re;
          specIm[nFft - f] = -im;
        }
      }

      ifftCooleyTukey(tables, specRe, specIm, timeRe, timeIm, scratchRe, scratchIm);

      const start = t * hopLength;
      for (let n = 0; n < nFft; n++) {
        overlapAcc[start + n] += timeRe[n] * tables.hannWindow[n];
      }
    }

    for (let i = 0; i < chunkSamples; i++) {
      const pIdx = i + trimSamples;
      dest[i] = (overlapAcc[pIdx] / tables.cachedWinSqAcc[pIdx]) * compensate;
    }
  };

  reconstructChannel(0, planeSize, outLeft);
  reconstructChannel(planeSize * 2, planeSize * 3, outRight);
}

/**
 * Overlap-add chunk presets:
 * - Standard (32,768 samples, ~0.74s) for balanced speed
 * - High-precision (65,536 samples, ~1.48s) for ultra-clean seam blending
 */
export const CHUNK_OVERLAP_SAMPLES = 32768;
export const CHUNK_OVERLAP_HIGH = 65536;

export interface ChunkPlanItem {
  index: number;
  start: number;
  end: number;
  validLen: number;
}

export function buildChunkPlan(
  totalSamples: number,
  overlapSamples: number = CHUNK_OVERLAP_SAMPLES,
  spec: Pick<MdxSingleModelSpec, 'chunkSamples' | 'trimSamples'> = MDX_MODEL_CONFIG
): ChunkPlanItem[] {
  const chunkLen = spec.chunkSamples;
  const safeOverlap = Math.max(
    spec.trimSamples * 2 + 1024,
    Math.min(chunkLen - 16384, Math.round(overlapSamples))
  );
  const stride = chunkLen - safeOverlap;
  const plan: ChunkPlanItem[] = [];
  if (totalSamples <= 0) return plan;

  let start = 0;
  let index = 0;
  while (start < totalSamples) {
    const end = Math.min(totalSamples, start + chunkLen);
    plan.push({
      index,
      start,
      end,
      validLen: end - start,
    });
    if (end >= totalSamples) break;
    start += stride;
    index++;
  }
  return plan;
}

export function accumulateChunk(
  item: ChunkPlanItem,
  totalChunks: number,
  chunkL: Float32Array,
  chunkR: Float32Array,
  accL: Float32Array,
  accR: Float32Array,
  weightAcc: Float32Array,
  overlapSamples: number = CHUNK_OVERLAP_SAMPLES,
  spec: Pick<MdxSingleModelSpec, 'chunkSamples' | 'trimSamples'> = MDX_MODEL_CONFIG
): void {
  const margin = spec.trimSamples;
  const overlap = Math.max(
    margin * 2 + 1024,
    Math.min(spec.chunkSamples - 16384, Math.round(overlapSamples))
  );
  const len = item.validLen;

  for (let i = 0; i < len; i++) {
    let w = 1.0;

    if (item.index > 0) {
      if (i < margin) {
        w = 0.0;
      } else if (i < overlap) {
        const u = (i - margin) / Math.max(1, overlap - margin);
        w *= 0.5 * (1 - Math.cos(Math.PI * u));
      }
    }

    if (item.index < totalChunks - 1) {
      const distFromEnd = len - 1 - i;
      if (distFromEnd < margin) {
        w = 0.0;
      } else if (distFromEnd < overlap) {
        const u = (distFromEnd - margin) / Math.max(1, overlap - margin);
        w *= 0.5 * (1 - Math.cos(Math.PI * u));
      }
    }

    const pos = item.start + i;
    accL[pos] += chunkL[i] * w;
    accR[pos] += chunkR[i] * w;
    weightAcc[pos] += w;
  }
}

export function getPresetRefineDefaults(
  preset: StemSeparationQuality = 'balanced'
): Required<
  Pick<
    StemSeparationRefineOptions,
    | 'qualityPreset'
    | 'subBassCutoffHz'
    | 'bleedSuppression'
    | 'centerVocalFocus'
    | 'deEsserStrength'
    | 'reverbTailKeep'
    | 'overlapSamples'
  >
> {
  if (preset === 'ultra-clean') {
    return {
      qualityPreset: 'ultra-clean',
      subBassCutoffHz: 88,
      bleedSuppression: 0.52,
      centerVocalFocus: 0.28,
      deEsserStrength: 0.22,
      reverbTailKeep: 0.65,
      overlapSamples: CHUNK_OVERLAP_HIGH,
    };
  }
  if (preset === 'preserve-harmony') {
    return {
      qualityPreset: 'preserve-harmony',
      subBassCutoffHz: 62,
      bleedSuppression: 0.14,
      centerVocalFocus: 0.02,
      deEsserStrength: 0.06,
      reverbTailKeep: 0.94,
      overlapSamples: CHUNK_OVERLAP_HIGH,
    };
  }
  return {
    qualityPreset: 'balanced',
    subBassCutoffHz: 78,
    bleedSuppression: 0.28,
    centerVocalFocus: 0.12,
    deEsserStrength: 0.1,
    reverbTailKeep: 0.82,
    overlapSamples: CHUNK_OVERLAP_SAMPLES,
  };
}

function clampNum(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function softLimitSample(x: number): number {
  const absX = x < 0 ? -x : x;
  if (absX <= 0.985) return x;
  const excess = (absX - 0.985) / 0.05;
  const compressed = 0.985 + 0.0145 * Math.tanh(excess);
  return x < 0 ? -compressed : compressed;
}

function applyZeroPhaseHighPassInPlace(
  channel: Float32Array,
  cutoffHz: number,
  sampleRate: number
): void {
  const len = channel.length;
  if (len < 16 || cutoffHz <= 0) return;

  const w0 = (2 * Math.PI * clampNum(cutoffHz, 35, 180)) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / Math.SQRT2;
  const a0 = 1 + alpha;
  const b0 = (1 + cosW0) / 2 / a0;
  const b1 = -(1 + cosW0) / a0;
  const b2 = b0;
  const a1 = (-2 * cosW0) / a0;
  const a2 = (1 - alpha) / a0;

  let x1 = 0;
  let x2 = 0;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < len; i++) {
    const x0 = channel[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
    channel[i] = y0;
  }

  x1 = 0;
  x2 = 0;
  y1 = 0;
  y2 = 0;
  for (let i = len - 1; i >= 0; i--) {
    const x0 = channel[i];
    const y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x0;
    y2 = y1;
    y1 = y0;
    channel[i] = y0;
  }
}

function normalizeAndRemoveDc(
  accL: Float32Array,
  accR: Float32Array,
  weightAcc: Float32Array
): { outL: Float32Array; outR: Float32Array } {
  const len = accL.length;
  const outL = new Float32Array(len);
  const outR = new Float32Array(len);

  let dcSumL = 0;
  let dcSumR = 0;
  for (let i = 0; i < len; i++) {
    const w = weightAcc[i];
    if (w > 1e-6) {
      const vl = accL[i] / w;
      const vr = accR[i] / w;
      outL[i] = vl;
      outR[i] = vr;
      dcSumL += vl;
      dcSumR += vr;
    }
  }
  if (len > 0) {
    const meanL = dcSumL / len;
    const meanR = dcSumR / len;
    if (Math.abs(meanL) > 1e-5 || Math.abs(meanR) > 1e-5) {
      for (let i = 0; i < len; i++) {
        outL[i] -= meanL;
        outR[i] -= meanR;
      }
    }
  }
  return { outL, outR };
}

function refineVocalArraysInPlace(
  mixL: Float32Array,
  mixR: Float32Array,
  vocalL: Float32Array,
  vocalR: Float32Array,
  refineOptions?: StemSeparationRefineOptions
): void {
  const len = mixL.length;
  const defaults = getPresetRefineDefaults(refineOptions?.qualityPreset || 'balanced');
  const subBassCutoffHz = clampNum(
    refineOptions?.subBassCutoffHz ?? defaults.subBassCutoffHz,
    0,
    160
  );
  const bleedSuppression = clampNum(
    refineOptions?.bleedSuppression ?? defaults.bleedSuppression,
    0,
    0.85
  );
  const centerVocalFocus = clampNum(
    refineOptions?.centerVocalFocus ?? defaults.centerVocalFocus,
    0,
    0.65
  );
  const deEsserStrength = clampNum(
    refineOptions?.deEsserStrength ?? defaults.deEsserStrength,
    0,
    0.7
  );
  const reverbTailKeep = clampNum(
    refineOptions?.reverbTailKeep ?? defaults.reverbTailKeep,
    0.1,
    1.0
  );

  if (subBassCutoffHz >= 35) {
    applyZeroPhaseHighPassInPlace(vocalL, subBassCutoffHz, 44100);
    applyZeroPhaseHighPassInPlace(vocalR, subBassCutoffHz, 44100);
  }

  if (len > 882 && (bleedSuppression > 0.01 || centerVocalFocus > 0.01 || deEsserStrength > 0.01)) {
    const hop = 441;
    const win = 882;
    const numHops = Math.ceil(len / hop) + 1;
    const bleedGains = new Float32Array(numHops);
    const sideGains = new Float32Array(numHops);
    const airGains = new Float32Array(numHops);

    let smoothBleed = 1.0;
    let smoothSide = 1.0;
    let smoothAir = 1.0;
    const releaseAlpha = 0.1 + 0.28 * (1 - reverbTailKeep);

    for (let h = 0; h < numHops; h++) {
      const start = Math.min(len - 1, h * hop);
      const end = Math.min(len, start + win);
      const count = Math.max(1, end - start);

      let vSum = 0;
      let mSum = 0;
      let midSum = 0;
      let sideSum = 0;

      for (let i = start; i < end; i++) {
        const vl = vocalL[i];
        const vr = vocalR[i];
        const ml = mixL[i];
        const mr = mixR[i];
        vSum += 0.5 * (vl * vl + vr * vr);
        mSum += 0.5 * (ml * ml + mr * mr);
        const mid = 0.5 * (vl + vr);
        const side = 0.5 * (vl - vr);
        midSum += mid * mid;
        sideSum += side * side;
      }

      const vRms = Math.sqrt(vSum / count);
      const mRms = Math.sqrt(mSum / count);
      const midRms = Math.sqrt(midSum / count);
      const sideRms = Math.sqrt(sideSum / count);

      const vocalToMix = vRms / (mRms + 1e-6);
      const voicePresence = clampNum(
        clampNum((vRms - 0.0035) / 0.022, 0, 1) * 0.55 +
          clampNum((vocalToMix - 0.06) / 0.16, 0, 1) * 0.45,
        0,
        1
      );

      const targetBleed = 1 - bleedSuppression * (1 - voicePresence);
      const bleedAlpha = targetBleed > smoothBleed ? 0.65 : releaseAlpha;
      smoothBleed += (targetBleed - smoothBleed) * bleedAlpha;
      bleedGains[h] = smoothBleed;

      const sideRatio = sideRms / (midRms + 1e-6);
      const wideBleedIndicator = clampNum((sideRatio - 0.58) / 0.8, 0, 1);
      const targetSide =
        1 - centerVocalFocus * wideBleedIndicator * (0.35 + 0.65 * (1 - voicePresence));
      smoothSide += (targetSide - smoothSide) * 0.35;
      sideGains[h] = smoothSide;

      const targetAir = 1 - deEsserStrength * (1 - voicePresence);
      smoothAir += (targetAir - smoothAir) * 0.4;
      airGains[h] = smoothAir;
    }

    const lpAlpha = 0.58;
    let lpL = 0;
    let lpR = 0;

    for (let i = 0; i < len; i++) {
      const hopF = i / hop;
      const h0 = Math.min(numHops - 1, hopF | 0);
      const h1 = Math.min(numHops - 1, h0 + 1);
      const frac = hopF - h0;

      const gBleed = bleedGains[h0] + (bleedGains[h1] - bleedGains[h0]) * frac;
      const gSide = sideGains[h0] + (sideGains[h1] - sideGains[h0]) * frac;
      const gAir = airGains[h0] + (airGains[h1] - airGains[h0]) * frac;

      let vl = vocalL[i];
      let vr = vocalR[i];

      if (gAir < 0.995) {
        lpL += lpAlpha * (vl - lpL);
        lpR += lpAlpha * (vr - lpR);
        vl = lpL + (vl - lpL) * gAir;
        vr = lpR + (vr - lpR) * gAir;
      }

      const mid = 0.5 * (vl + vr) * gBleed;
      const side = 0.5 * (vl - vr) * gBleed * gSide;
      vocalL[i] = mid + side;
      vocalR[i] = mid - side;
    }
  }
}

/**
 * Finalizes separated Vocal (from vocal-primary models like Voc_FT / Kim_Vocal_2)
 * and derives Instrumental = Mix - Vocal with peak-preserving soft limiting.
 */
export function finalizeStems(
  mixL: Float32Array,
  mixR: Float32Array,
  vocalAccL: Float32Array,
  vocalAccR: Float32Array,
  weightAcc: Float32Array,
  refineOptions?: StemSeparationRefineOptions
): {
  vocalL: Float32Array;
  vocalR: Float32Array;
  instL: Float32Array;
  instR: Float32Array;
} {
  const len = mixL.length;
  const { outL: vocalL, outR: vocalR } = normalizeAndRemoveDc(
    vocalAccL,
    vocalAccR,
    weightAcc
  );
  const instL = new Float32Array(len);
  const instR = new Float32Array(len);

  refineVocalArraysInPlace(mixL, mixR, vocalL, vocalR, refineOptions);

  for (let i = 0; i < len; i++) {
    const vl = softLimitSample(vocalL[i]);
    const vr = softLimitSample(vocalR[i]);
    vocalL[i] = vl;
    vocalR[i] = vr;
    instL[i] = softLimitSample(mixL[i] - vl);
    instR[i] = softLimitSample(mixR[i] - vr);
  }

  return { vocalL, vocalR, instL, instR };
}

/**
 * Finalizes separated stems when primary network outputs Instrumental directly
 * (such as UVR-MDX-NET-Inst_HQ_4.onnx).
 */
export function finalizeStemsFromInstrumental(
  mixL: Float32Array,
  mixR: Float32Array,
  instAccL: Float32Array,
  instAccR: Float32Array,
  weightAcc: Float32Array,
  refineOptions?: StemSeparationRefineOptions
): {
  vocalL: Float32Array;
  vocalR: Float32Array;
  instL: Float32Array;
  instR: Float32Array;
} {
  const len = mixL.length;
  const { outL: rawInstL, outR: rawInstR } = normalizeAndRemoveDc(
    instAccL,
    instAccR,
    weightAcc
  );
  const vocalL = new Float32Array(len);
  const vocalR = new Float32Array(len);
  const instL = new Float32Array(len);
  const instR = new Float32Array(len);

  for (let i = 0; i < len; i++) {
    vocalL[i] = mixL[i] - rawInstL[i];
    vocalR[i] = mixR[i] - rawInstR[i];
  }

  refineVocalArraysInPlace(mixL, mixR, vocalL, vocalR, refineOptions);

  for (let i = 0; i < len; i++) {
    const vl = softLimitSample(vocalL[i]);
    const vr = softLimitSample(vocalR[i]);
    vocalL[i] = vl;
    vocalR[i] = vr;
    // Blend direct neural Inst_HQ_4 estimate with energy-conserving Mix - Vocal residual
    instL[i] = softLimitSample(0.65 * rawInstL[i] + 0.35 * (mixL[i] - vl));
    instR[i] = softLimitSample(0.65 * rawInstR[i] + 0.35 * (mixR[i] - vr));
  }

  return { vocalL, vocalR, instL, instR };
}

/**
 * Dual-model ensemble finalizer: combines dedicated Vocal network (Voc_FT)
 * with dedicated Instrumental/Background/Beat network (Inst_HQ_4).
 */
export function finalizeStemsEnsemble(
  mixL: Float32Array,
  mixR: Float32Array,
  vocalAccL: Float32Array,
  vocalAccR: Float32Array,
  vocalWeightAcc: Float32Array,
  instAccL: Float32Array,
  instAccR: Float32Array,
  instWeightAcc: Float32Array,
  refineOptions?: StemSeparationRefineOptions
): {
  vocalL: Float32Array;
  vocalR: Float32Array;
  instL: Float32Array;
  instR: Float32Array;
} {
  const len = mixL.length;
  const { outL: vocEstL, outR: vocEstR } = normalizeAndRemoveDc(
    vocalAccL,
    vocalAccR,
    vocalWeightAcc
  );
  const { outL: instEstL, outR: instEstR } = normalizeAndRemoveDc(
    instAccL,
    instAccR,
    instWeightAcc
  );

  const vocalL = new Float32Array(len);
  const vocalR = new Float32Array(len);
  const instL = new Float32Array(len);
  const instR = new Float32Array(len);

  for (let i = 0; i < len; i++) {
    vocalL[i] = 0.62 * vocEstL[i] + 0.38 * (mixL[i] - instEstL[i]);
    vocalR[i] = 0.62 * vocEstR[i] + 0.38 * (mixR[i] - instEstR[i]);
  }

  refineVocalArraysInPlace(mixL, mixR, vocalL, vocalR, refineOptions);

  for (let i = 0; i < len; i++) {
    const vl = softLimitSample(vocalL[i]);
    const vr = softLimitSample(vocalR[i]);
    vocalL[i] = vl;
    vocalR[i] = vr;
    instL[i] = softLimitSample(0.65 * instEstL[i] + 0.35 * (mixL[i] - vl));
    instR[i] = softLimitSample(0.65 * instEstR[i] + 0.35 * (mixR[i] - vr));
  }

  return { vocalL, vocalR, instL, instR };
}

/**
 * Encodes stereo Float32Array PCM channels into a standard 16-bit PCM WAV Uint8Array.
 */
export function encodeStereoWav(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number = 44100
): Uint8Array {
  const numFrames = left.length;
  const dataBytes = numFrames * 4;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 2, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    view.setInt16(offset, l < 0 ? l * 0x8000 : l * 0x7fff, true);
    view.setInt16(offset + 2, r < 0 ? r * 0x8000 : r * 0x7fff, true);
    offset += 4;
  }

  return new Uint8Array(buf);
}
