import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  DEFAULT_MDX_MODEL_ID,
  getMdxModelDescriptor,
  MDX_MODEL_OPTIONS,
  MDX_SINGLE_MODELS,
  MdxSingleModelSpec,
  normalizeBuiltInMdxModelId,
} from '../../src/audio/mdxDsp.ts';

export const CACHE_ROOT = path.resolve(process.cwd(), '.cache');
export const MODEL_CACHE_DIR = path.join(CACHE_ROOT, 'models');
export const JOBS_ROOT = path.join(CACHE_ROOT, 'stem-jobs');
export const UPLOADS_ROOT = path.join(CACHE_ROOT, 'stem-uploads');

function getModelMirrorUrls(filename: string): string[] {
  return [
    `https://huggingface.co/LeeAeron/uvr_mdx-net/resolve/main/${filename}`,
    `https://hf-mirror.com/LeeAeron/uvr_mdx-net/resolve/main/${filename}`,
    `https://huggingface.co/aaatmy/uvr-mdx-net-onnx/resolve/main/${filename}`,
    `https://hf-mirror.com/aaatmy/uvr-mdx-net-onnx/resolve/main/${filename}`,
    `https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/${filename}`,
  ];
}

const modelDownloadPromises = new Map<string, Promise<string>>();

export async function fileMatchesSha256(
  filePath: string,
  expectedSha: string
): Promise<boolean> {
  try {
    const stat = await fsp.stat(filePath);
    if (!stat.isFile() || stat.size < 10_000_000) return false;
    return await new Promise<boolean>((resolve) => {
      const hash = crypto.createHash('sha256');
      const stream = fs.createReadStream(filePath);
      stream.on('data', (chunk) => hash.update(chunk));
      stream.on('end', () => resolve(hash.digest('hex') === expectedSha));
      stream.on('error', () => resolve(false));
    });
  } catch {
    return false;
  }
}

export async function getServerModelStatus(requestedModelId?: string) {
  const descriptor = getMdxModelDescriptor(requestedModelId || DEFAULT_MDX_MODEL_ID);
  const specChecks = await Promise.all(
    descriptor.models.map(async (spec) => {
      const filePath = path.join(MODEL_CACHE_DIR, spec.filename);
      const cached = await fileMatchesSha256(filePath, spec.sha256);
      const stat = cached ? await fsp.stat(filePath).catch(() => null) : null;
      return {
        id: spec.id,
        filename: spec.filename,
        cachedOnServer: cached,
        sizeBytes: stat?.size || spec.sizeBytes,
        sha256: spec.sha256,
      };
    })
  );

  const cachedAll = specChecks.every((s) => s.cachedOnServer);
  const totalBytes = specChecks.reduce((acc, s) => acc + s.sizeBytes, 0);

  return {
    modelId: descriptor.id,
    modelName: descriptor.name,
    cachedOnServer: cachedAll,
    sizeBytes: totalBytes,
    sha256: specChecks.map((s) => s.sha256).join('+'),
    components: specChecks,
    availableModels: MDX_MODEL_OPTIONS.map((m) => ({
      id: m.id,
      name: m.name,
      shortLabel: m.shortLabel,
      description: m.description,
      isEnsemble: m.isEnsemble,
    })),
  };
}

export async function ensureSingleServerModelCached(
  spec: MdxSingleModelSpec,
  onProgress?: (info: { downloadedBytes: number; totalBytes: number }) => void
): Promise<string> {
  const targetPath = path.join(MODEL_CACHE_DIR, spec.filename);
  if (await fileMatchesSha256(targetPath, spec.sha256)) {
    return targetPath;
  }
  const pending = modelDownloadPromises.get(spec.id);
  if (pending) return pending;

  const downloadTask = (async () => {
    await fsp.mkdir(MODEL_CACHE_DIR, { recursive: true });
    const urls = getModelMirrorUrls(spec.filename);
    const errors: string[] = [];

    for (const url of urls) {
      const tmpPath = `${targetPath}.downloading.${process.pid}.${Date.now()}`;
      try {
        const res = await fetch(url, {
          headers: { 'User-Agent': 'LUMINA-MUSIC/1.0' },
          redirect: 'follow',
          signal: AbortSignal.timeout(120_000),
        });
        if (!res.ok || !res.body) {
          errors.push(`${url} -> HTTP ${res.status}`);
          continue;
        }

        const totalBytes = Number(res.headers.get('content-length') || '0') || spec.sizeBytes;
        let downloadedBytes = 0;
        let lastEmitAt = 0;

        const hash = crypto.createHash('sha256');
        const out = fs.createWriteStream(tmpPath);
        const readable = Readable.fromWeb(
          res.body as unknown as import('node:stream/web').ReadableStream
        );

        await new Promise<void>((resolve, reject) => {
          readable.on('data', (chunk: Buffer) => {
            hash.update(chunk);
            downloadedBytes += chunk.byteLength;
            const now = Date.now();
            if (onProgress && (now - lastEmitAt >= 300 || downloadedBytes >= totalBytes)) {
              lastEmitAt = now;
              onProgress({ downloadedBytes, totalBytes });
            }
          });
          readable.pipe(out);
          out.on('finish', () => resolve());
          out.on('error', reject);
          readable.on('error', reject);
        });

        const digest = hash.digest('hex');
        if (digest !== spec.sha256) {
          await fsp.rm(tmpPath, { force: true }).catch(() => {});
          errors.push(`${url} -> SHA-256 mismatch`);
          continue;
        }

        await fsp.rename(tmpPath, targetPath);
        return targetPath;
      } catch (err) {
        await fsp.rm(tmpPath, { force: true }).catch(() => {});
        errors.push(`${url} -> ${err instanceof Error ? err.message : 'network error'}`);
      }
    }

    throw new Error(
      `无法从镜像源下载 AI 模型「${spec.filename}」：${errors.slice(0, 2).join('；')}`
    );
  })().finally(() => {
    modelDownloadPromises.delete(spec.id);
  });

  modelDownloadPromises.set(spec.id, downloadTask);
  return downloadTask;
}

export async function ensureServerModelCached(requestedModelId?: string): Promise<string> {
  const descriptor = getMdxModelDescriptor(requestedModelId);
  return ensureSingleServerModelCached(descriptor.models[0] || MDX_SINGLE_MODELS['UVR-MDX-NET-Voc_FT']);
}
