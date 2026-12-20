import express, { Router } from 'express';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  BUILTIN_GEMINI_PROVIDER_ID,
  clearProviderKey,
  deleteProvider,
  deleteStemService,
  exportAiVaultPackage,
  getActiveStemServiceWithKey,
  getStemServiceWithKeyById,
  getStoredProviderWithKey,
  importAiVaultPackage,
  listPublicProviders,
  listPublicStemServices,
  recordStemServiceProbeResult,
  setActiveStemService,
  setBuiltinPreferredModel,
  setDefaultProvider,
  upsertProvider,
  upsertStemService,
} from './keyVault.ts';
import {
  BUILTIN_GEMINI_MODEL_IDS,
  buildVirtualBuiltinGeminiProvider,
  callProviderTextCompletion,
  extractJsonFromLlmText,
  fetchModelsFromProvider,
  getBuiltinGeminiApiKey,
  getBuiltinGeminiMissingReason,
  inferModelCapabilities,
  parseGeminiModelSpec,
  resolveEffectiveProviderWithKey,
  sanitizeErrorMessage,
  sanitizeStemCustomHeaders,
  testProviderConnection,
  validateExternalHttpUrlAsync,
} from './providerClient.ts';
import { createCompletedRemoteStemJob } from './stemJobQueue.ts';

function joinBaseAndPath(baseUrl: string, endpointPath: string): string {
  const b = (baseUrl || '').trim().replace(/\/+$/, '');
  const p = (endpointPath || '/separate').trim();
  if (!b) return '';
  if (!p || p === '/') return b;
  return p.startsWith('/') ? `${b}${p}` : `${b}/${p}`;
}

function buildStemRemoteHeaders(
  service: {
    authHeaderName?: string;
    authPrefix?: string;
    customHeadersJson?: string;
  },
  apiKey: string
): Record<string, string> {
  const headers: Record<string, string> = sanitizeStemCustomHeaders(
    service.customHeadersJson
  );
  if (apiKey) {
    const rawHeaderName = (service.authHeaderName || 'Authorization').trim();
    const safeHeaderName = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(rawHeaderName)
      ? rawHeaderName
      : 'Authorization';
    const prefix = typeof service.authPrefix === 'string' ? service.authPrefix.trim() : 'Bearer';
    headers[safeHeaderName] = prefix ? `${prefix} ${apiKey}` : apiKey;
  }
  return headers;
}

function pickFirstString(
  sources: Array<Record<string, unknown>>,
  keys: string[]
): string | null {
  for (const src of sources) {
    for (const k of keys) {
      const val = src[k];
      if (typeof val === 'string' && val.trim().length > 0) {
        return val.trim();
      }
    }
  }
  return null;
}

function extractRemoteStemPayload(rawJson: unknown): {
  vocalBase64: string | null;
  instrumentalBase64: string | null;
  vocalUrl: string | null;
  instrumentalUrl: string | null;
  error: string | null;
} {
  if (!rawJson || typeof rawJson !== 'object' || Array.isArray(rawJson)) {
    return {
      vocalBase64: null,
      instrumentalBase64: null,
      vocalUrl: null,
      instrumentalUrl: null,
      error: null,
    };
  }
  const root = rawJson as Record<string, unknown>;
  const candidates: Array<Record<string, unknown>> = [root];
  for (const nestedKey of ['data', 'output', 'result', 'stems']) {
    const sub = root[nestedKey];
    if (sub && typeof sub === 'object' && !Array.isArray(sub)) {
      candidates.push(sub as Record<string, unknown>);
    }
  }

  const errorStr = pickFirstString(candidates, ['error', 'err', 'message', 'detail']);

  const vocalRaw = pickFirstString(candidates, [
    'vocalBase64',
    'vocalsBase64',
    'vocal_base64',
    'vocals_base64',
    'vocal',
    'vocals',
  ]);
  const instRaw = pickFirstString(candidates, [
    'instrumentalBase64',
    'instBase64',
    'accompanimentBase64',
    'noVocalsBase64',
    'instrumental_base64',
    'accompaniment_base64',
    'no_vocals_base64',
    'instrumental',
    'accompaniment',
    'no_vocals',
  ]);

  let vocalUrl = pickFirstString(candidates, [
    'vocalUrl',
    'vocalsUrl',
    'vocal_url',
    'vocals_url',
  ]);
  let instrumentalUrl = pickFirstString(candidates, [
    'instrumentalUrl',
    'accompanimentUrl',
    'noVocalsUrl',
    'instrumental_url',
    'accompaniment_url',
    'no_vocals_url',
  ]);

  let vocalBase64: string | null = null;
  let instrumentalBase64: string | null = null;

  if (vocalRaw) {
    if (/^https?:\/\//i.test(vocalRaw) || vocalRaw.startsWith('/')) {
      vocalUrl = vocalUrl || vocalRaw;
    } else {
      vocalBase64 = vocalRaw;
    }
  }

  if (instRaw) {
    if (/^https?:\/\//i.test(instRaw) || instRaw.startsWith('/')) {
      instrumentalUrl = instrumentalUrl || instRaw;
    } else {
      instrumentalBase64 = instRaw;
    }
  }

  return {
    vocalBase64,
    instrumentalBase64,
    vocalUrl,
    instrumentalUrl,
    error: errorStr && !vocalBase64 && !vocalUrl ? errorStr : null,
  };
}

function decodeBase64AudioBuffer(raw: string): Buffer {
  const clean = raw.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
  return Buffer.from(clean, 'base64');
}

export function createAiRouter(): Router {
  const router = Router();

  // Remote stem separation proxy (accepts raw audio binary, forwards multipart or json-base64 to configured custom/Demucs server & saves WAVs cleanly as downloadable job)
  router.post(
    '/stem-remote/separate',
    express.raw({ type: '*/*', limit: '150mb' }),
    async (req, res) => {
      try {
        const requestedServiceId =
          typeof req.query.serviceId === 'string' && req.query.serviceId.trim()
            ? req.query.serviceId.trim()
            : '';
        const active = requestedServiceId
          ? await getStemServiceWithKeyById(requestedServiceId)
          : await getActiveStemServiceWithKey();

        if (!active || !active.service.enabled || active.service.kind === 'none') {
          res.status(400).json({
            error:
              '尚未配置或启用独立音源分离服务。请前往「设置 → AI 智能中心 → API 服务管理」配置分离引擎。',
          });
          return;
        }
        if (
          active.service.kind === 'builtin-mdx' ||
          active.service.kind === 'custom-ai-hybrid'
        ) {
          res.status(400).json({
            error: '当前选中的是内置 / 协同 MDX-Net 引擎，请调用 /api/stems/separate 或本地推理。',
          });
          return;
        }

        const rawTargetUrl = joinBaseAndPath(
          active.service.baseUrl,
          active.service.endpointPath
        );
        const urlCheck = await validateExternalHttpUrlAsync(rawTargetUrl);
        if (!urlCheck.ok) {
          res.status(400).json({ error: urlCheck.error });
          return;
        }
        const targetUrl = urlCheck.url.toString();

        const audioBuf = req.body as Buffer;
        if (!Buffer.isBuffer(audioBuf) || audioBuf.length === 0) {
          res.status(400).json({ error: '未收到音频文件数据' });
          return;
        }

        const filename =
          typeof req.query.filename === 'string'
            ? req.query.filename.slice(0, 120)
            : 'audio.wav';
        const fileFieldName =
          (active.service.fileFieldName || 'file').trim() || 'file';
        const requestFormat =
          active.service.requestFormat === 'json-base64' ? 'json-base64' : 'multipart';

        let extraParams: Record<string, unknown> = {};
        if (active.service.extraParamsJson && active.service.extraParamsJson.trim()) {
          try {
            const parsedExtra = JSON.parse(active.service.extraParamsJson);
            if (parsedExtra && typeof parsedExtra === 'object' && !Array.isArray(parsedExtra)) {
              extraParams = parsedExtra as Record<string, unknown>;
            }
          } catch {
            res.status(400).json({ error: '外部分离服务的附加请求参数 JSON 格式无效' });
            return;
          }
        }

        const headers = buildStemRemoteHeaders(active.service, active.apiKey);
        let requestBody: BodyInit;

        if (requestFormat === 'json-base64') {
          headers['Content-Type'] = 'application/json';
          requestBody = JSON.stringify({
            ...extraParams,
            [fileFieldName]: audioBuf.toString('base64'),
            filename,
          });
        } else {
          const form = new FormData();
          form.append(
            fileFieldName,
            new Blob([new Uint8Array(audioBuf)], { type: 'application/octet-stream' }),
            filename
          );
          for (const [k, v] of Object.entries(extraParams)) {
            if (v === undefined || v === null) continue;
            form.append(k, typeof v === 'string' ? v : JSON.stringify(v));
          }
          requestBody = form;
        }

        const controller = new AbortController();
        const timer = setTimeout(
          () => controller.abort(new Error('外部分离服务请求超时')),
          active.service.timeoutMs || 180000
        );

        try {
          const upstream = await fetch(targetUrl, {
            method: 'POST',
            headers,
            body: requestBody,
            signal: controller.signal,
          });
          if (!upstream.ok) {
            const errTxt = await upstream.text().catch(() => '');
            res.status(upstream.status).json({
              error: `外部分离服务返回错误 (${upstream.status}): ${sanitizeErrorMessage(
                new Error(errTxt.slice(0, 200))
              )}`,
            });
            return;
          }

          const rawJson = await upstream.json().catch(() => null);
          const extracted = extractRemoteStemPayload(rawJson);

          if (extracted.error) {
            res.status(502).json({
              error: sanitizeErrorMessage(new Error(extracted.error)),
            });
            return;
          }

          const MAX_STEM_BYTES = 200 * 1024 * 1024;
          let vocalBuffer: Buffer | null = extracted.vocalBase64
            ? decodeBase64AudioBuffer(extracted.vocalBase64)
            : null;
          let instrumentalBuffer: Buffer | null = extracted.instrumentalBase64
            ? decodeBase64AudioBuffer(extracted.instrumentalBase64)
            : null;

          if (
            (!vocalBuffer || vocalBuffer.byteLength === 0 || !instrumentalBuffer || instrumentalBuffer.byteLength === 0) &&
            extracted.vocalUrl &&
            extracted.instrumentalUrl
          ) {
            const resolvedVocalUrl = new URL(extracted.vocalUrl, targetUrl).toString();
            const resolvedInstUrl = new URL(extracted.instrumentalUrl, targetUrl).toString();

            const [vCheck, iCheck] = await Promise.all([
              validateExternalHttpUrlAsync(resolvedVocalUrl),
              validateExternalHttpUrlAsync(resolvedInstUrl),
            ]);
            if (!vCheck.ok || !iCheck.ok) {
              res.status(502).json({
                error: !vCheck.ok ? vCheck.error : !iCheck.ok ? iCheck.error : '外部音频地址非法',
              });
              return;
            }

            const fetchHeaders = buildStemRemoteHeaders(active.service, active.apiKey);
            const [vRes, iRes] = await Promise.all([
              fetch(vCheck.url.toString(), { headers: fetchHeaders, signal: controller.signal }),
              fetch(iCheck.url.toString(), { headers: fetchHeaders, signal: controller.signal }),
            ]);
            if (!vRes.ok || !iRes.ok) {
              res.status(502).json({ error: '从外部分离服务下载分轨音频失败' });
              return;
            }
            const vLenHeader = Number(vRes.headers.get('content-length') || 0);
            const iLenHeader = Number(iRes.headers.get('content-length') || 0);
            if (vLenHeader > MAX_STEM_BYTES || iLenHeader > MAX_STEM_BYTES) {
              res.status(502).json({ error: '外部返回的音轨文件体积超过 200MB 安全上限' });
              return;
            }
            const [vArr, iArr] = await Promise.all([
              vRes.arrayBuffer(),
              iRes.arrayBuffer(),
            ]);
            vocalBuffer = Buffer.from(vArr);
            instrumentalBuffer = Buffer.from(iArr);
          }

          if (
            !vocalBuffer ||
            vocalBuffer.byteLength === 0 ||
            !instrumentalBuffer ||
            instrumentalBuffer.byteLength === 0
          ) {
            res.status(502).json({
              error:
                '外部分离服务响应缺少有效分轨音频字段 (支持 vocalBase64/instrumentalBase64、vocals/accompaniment/no_vocals 或 vocalUrl/instrumentalUrl)',
            });
            return;
          }

          if (
            vocalBuffer.byteLength > MAX_STEM_BYTES ||
            instrumentalBuffer.byteLength > MAX_STEM_BYTES
          ) {
            res.status(502).json({ error: '外部返回的音轨文件体积超过 200MB 安全上限' });
            return;
          }

          const savedJob = await createCompletedRemoteStemJob({
            taskId: typeof req.query.taskId === 'string' ? req.query.taskId : undefined,
            sourceTrackId:
              typeof req.query.trackId === 'string' ? req.query.trackId : undefined,
            sourceTrackTitle:
              typeof req.query.title === 'string' ? req.query.title : undefined,
            sourceTrackArtist:
              typeof req.query.artist === 'string' ? req.query.artist : undefined,
            serviceName: active.service.name,
            vocalBuffer,
            instrumentalBuffer,
          });

          res.json({
            jobId: savedJob.id,
            serviceName: active.service.name,
            vocalSizeBytes: savedJob.vocalSizeBytes,
            instrumentalSizeBytes: savedJob.instrumentalSizeBytes,
          });
        } finally {
          clearTimeout(timer);
        }
      } catch (err) {
        res.status(500).json({
          error: sanitizeErrorMessage(err) || '调用外部音源分离服务失败',
        });
      }
    }
  );

  // JSON body parser for all other /api/ai/* routes (supports up to 36mb for downsampled MV audio + keyframe analysis)
  router.use(express.json({ limit: '36mb' }));

  // 1. Provider & Key Management
  router.get('/providers', async (_req, res) => {
    try {
      const data = await listPublicProviders();
      const builtinKey = getBuiltinGeminiApiKey();
      res.json({
        ...data,
        builtinGeminiAvailable: Boolean(builtinKey),
        builtinGeminiModels: BUILTIN_GEMINI_MODEL_IDS,
        builtinGeminiReason: builtinKey ? null : getBuiltinGeminiMissingReason(),
        securityMode: 'backend-encrypted-proxy',
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : '读取 AI 服务配置失败',
      });
    }
  });

  router.post('/providers', async (req, res) => {
    try {
      const body = req.body || {};
      if (!body.kind || !body.baseUrl) {
        res.status(400).json({ error: '请填写服务商类型与 API Base URL' });
        return;
      }
      const result = await upsertProvider({
        id: typeof body.id === 'string' ? body.id : undefined,
        name: typeof body.name === 'string' ? body.name : 'AI 服务',
        kind: body.kind,
        baseUrl: body.baseUrl,
        model: typeof body.model === 'string' ? body.model : '',
        availableModels: Array.isArray(body.availableModels)
          ? body.availableModels
          : undefined,
        apiKey: typeof body.apiKey === 'string' ? body.apiKey : undefined,
        enabled: typeof body.enabled === 'boolean' ? body.enabled : true,
        timeoutMs: Number(body.timeoutMs) || 30000,
        maxRequestsPerDay: Number(body.maxRequestsPerDay) || 0,
        customHeadersJson:
          typeof body.customHeadersJson === 'string'
            ? body.customHeadersJson
            : undefined,
        setAsDefault: Boolean(body.setAsDefault),
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : '保存 AI 服务商配置失败',
      });
    }
  });

  router.delete('/providers/:id', async (req, res) => {
    const ok = await deleteProvider(req.params.id);
    if (!ok) {
      res.status(404).json({ error: '未找到指定服务商' });
      return;
    }
    res.json({ ok: true });
  });

  router.delete('/providers/:id/key', async (req, res) => {
    const updated = await clearProviderKey(req.params.id);
    if (!updated) {
      res.status(404).json({ error: '未找到指定服务商' });
      return;
    }
    res.json({ provider: updated });
  });

  router.post('/providers/:id/default', async (req, res) => {
    const ok = await setDefaultProvider(req.params.id);
    if (!ok) {
      res.status(404).json({ error: '未找到指定服务商' });
      return;
    }
    res.json({ ok: true, defaultProviderId: req.params.id });
  });

  router.post('/providers/:id/test', async (req, res) => {
    try {
      const modelOverride =
        typeof req.body?.model === 'string' ? req.body.model : undefined;
      const result = await testProviderConnection(req.params.id, modelOverride);
      if (req.params.id === BUILTIN_GEMINI_PROVIDER_ID) {
        const v = buildVirtualBuiltinGeminiProvider();
        const list = await listPublicProviders();
        res.json({
          ...result,
          provider: {
            ...v,
            connectionStatus: result.ok ? 'connected' : 'error',
            lastLatencyMs: result.latencyMs,
            lastError: result.error,
            lastCheckedAt: Date.now(),
            isDefault: list.defaultProviderId === BUILTIN_GEMINI_PROVIDER_ID,
          },
        });
        return;
      }
      const list = await listPublicProviders();
      const updated = list.providers.find((p) => p.id === req.params.id);
      res.json({ ...result, provider: updated });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : '连接测试失败',
      });
    }
  });

  router.get('/providers/:id/models', async (req, res) => {
    try {
      const result = await fetchModelsFromProvider(req.params.id);
      res.json(result);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '获取模型列表失败',
      });
    }
  });

  router.post('/builtin-model', async (req, res) => {
    try {
      const model = typeof req.body?.model === 'string' ? req.body.model.trim() : '';
      if (!model || model.length > 120) {
        res.status(400).json({ error: '无效的内置模型标识' });
        return;
      }
      const saved = await setBuiltinPreferredModel(model);
      res.json({ ok: true, builtinPreferredModel: saved });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '保存内置首选模型失败',
      });
    }
  });

  router.post('/vault-export', async (req, res) => {
    try {
      const passphrase =
        typeof req.body?.passphrase === 'string' ? req.body.passphrase : undefined;
      const pkg = await exportAiVaultPackage(passphrase);
      res.json(pkg);
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '打包导出 AI 智能中心数据失败',
      });
    }
  });

  router.post('/vault-import', async (req, res) => {
    try {
      const body = req.body || {};
      const pkg = body.package;
      if (!pkg || typeof pkg !== 'object') {
        res.status(400).json({ error: '请提供有效的 AI 智能中心数据包' });
        return;
      }
      const passphrase =
        typeof body.passphrase === 'string' ? body.passphrase : undefined;
      const mode = body.mode === 'replace' ? 'replace' : 'merge';
      const result = await importAiVaultPackage({ pkg, passphrase, mode });
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({
        error: err instanceof Error ? err.message : '导入 AI 智能中心数据包失败',
      });
    }
  });

  // 2. Independent Stem Separation Service Management
  router.get('/stem-services', async (_req, res) => {
    const data = await listPublicStemServices();
    res.json(data);
  });

  router.post('/stem-services', async (req, res) => {
    try {
      const body = req.body || {};
      const kind = body.kind || 'remote-demucs-http';
      const rawBaseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim() : '';

      if (kind === 'remote-demucs-http' && rawBaseUrl) {
        const urlCheck = await validateExternalHttpUrlAsync(rawBaseUrl);
        if (!urlCheck.ok) {
          res.status(400).json({ error: urlCheck.error });
          return;
        }
      }

      if (typeof body.extraParamsJson === 'string' && body.extraParamsJson.trim()) {
        try {
          const parsed = JSON.parse(body.extraParamsJson);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            res.status(400).json({ error: '附加请求参数必须是 JSON 对象格式' });
            return;
          }
        } catch {
          res.status(400).json({ error: '附加请求参数 JSON 语法无效' });
          return;
        }
      }

      if (typeof body.customHeadersJson === 'string' && body.customHeadersJson.trim()) {
        try {
          const parsed = JSON.parse(body.customHeadersJson);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            res.status(400).json({ error: '自定义请求头必须是 JSON 对象格式' });
            return;
          }
        } catch {
          res.status(400).json({ error: '自定义请求头 JSON 语法无效' });
          return;
        }
      }

      const result = await upsertStemService({
        id: typeof body.id === 'string' ? body.id : undefined,
        name: typeof body.name === 'string' ? body.name : '音源分离服务',
        kind,
        baseUrl: rawBaseUrl,
        endpointPath:
          typeof body.endpointPath === 'string' ? body.endpointPath : '/separate',
        aiProviderId:
          typeof body.aiProviderId === 'string' ? body.aiProviderId : undefined,
        qualityPreset:
          body.qualityPreset === 'balanced' ||
          body.qualityPreset === 'ultra-clean' ||
          body.qualityPreset === 'preserve-harmony'
            ? body.qualityPreset
            : undefined,
        requestFormat:
          body.requestFormat === 'json-base64' ? 'json-base64' : 'multipart',
        fileFieldName:
          typeof body.fileFieldName === 'string' ? body.fileFieldName : undefined,
        authHeaderName:
          typeof body.authHeaderName === 'string' ? body.authHeaderName : undefined,
        authPrefix:
          typeof body.authPrefix === 'string' ? body.authPrefix : undefined,
        customHeadersJson:
          typeof body.customHeadersJson === 'string'
            ? body.customHeadersJson
            : undefined,
        extraParamsJson:
          typeof body.extraParamsJson === 'string' ? body.extraParamsJson : undefined,
        apiKey: typeof body.apiKey === 'string' ? body.apiKey : undefined,
        clearKey: Boolean(body.clearKey),
        enabled: typeof body.enabled === 'boolean' ? body.enabled : true,
        timeoutMs: Number(body.timeoutMs) || 180000,
        setActive: Boolean(body.setActive),
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({
        error: sanitizeErrorMessage(err) || '保存音源分离服务失败',
      });
    }
  });

  router.post('/stem-services/active', async (req, res) => {
    const serviceId =
      req.body?.serviceId === null || typeof req.body?.serviceId === 'string'
        ? req.body.serviceId
        : null;
    const ok = await setActiveStemService(serviceId);
    if (!ok) {
      res.status(404).json({ error: '未找到指定音源分离服务' });
      return;
    }
    res.json({ ok: true, activeStemServiceId: serviceId });
  });

  router.delete('/stem-services/:id', async (req, res) => {
    const ok = await deleteStemService(req.params.id);
    if (!ok) {
      res.status(400).json({ error: '无法删除系统内置分离服务或服务不存在' });
      return;
    }
    res.json({ ok: true });
  });

  router.post('/stem-services/:id/test', async (req, res) => {
    const targetWithKey = await getStemServiceWithKeyById(req.params.id);
    if (!targetWithKey) {
      res.status(404).json({ ok: false, error: '未找到指定音源分离服务' });
      return;
    }
    const target = targetWithKey.service;
    if (target.kind === 'builtin-mdx') {
      const updated = await recordStemServiceProbeResult(target.id, {
        status: 'connected',
      });
      res.json({
        ok: true,
        message: '内置 UVR MDX-Net 引擎 (Voc_FT / Inst_HQ_4 / 双模型精分) 就绪',
        service: updated,
      });
      return;
    }

    if (target.kind === 'custom-ai-hybrid') {
      const resolved = await resolveEffectiveProviderWithKey(target.aiProviderId);
      if (!resolved.ok) {
        const updated = await recordStemServiceProbeResult(target.id, {
          status: 'error',
          error: resolved.error,
        });
        res.json({ ok: false, error: resolved.error, service: updated });
        return;
      }
      const probe = await testProviderConnection(resolved.provider.id);
      if (!probe.ok) {
        const errMsg = `关联的自定义 AI「${resolved.provider.name}」检测未通过：${
          probe.error || '连接失败'
        }`;
        const updated = await recordStemServiceProbeResult(target.id, {
          status: 'error',
          error: errMsg,
        });
        res.json({ ok: false, error: errMsg, service: updated });
        return;
      }
      const updated = await recordStemServiceProbeResult(target.id, {
        status: 'connected',
      });
      res.json({
        ok: true,
        message: `协同引擎就绪：${resolved.provider.name} (${probe.latencyMs}ms) + UVR MDX-Net`,
        service: updated,
      });
      return;
    }

    if (!target.baseUrl) {
      const updated = await recordStemServiceProbeResult(target.id, {
        status: 'error',
        error: '请先填写外部 / 自定义分离服务的 Base URL',
      });
      res.json({ ok: false, error: updated?.lastError, service: updated });
      return;
    }

    const urlCheck = await validateExternalHttpUrlAsync(target.baseUrl);
    if (!urlCheck.ok) {
      const updated = await recordStemServiceProbeResult(target.id, {
        status: 'error',
        error: urlCheck.error,
      });
      res.json({ ok: false, error: urlCheck.error, service: updated });
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const probeUrl = urlCheck.url.toString().replace(/\/+$/, '');
      const probeHeaders = buildStemRemoteHeaders(target, targetWithKey.apiKey);
      const resp = await fetch(probeUrl, {
        method: 'GET',
        headers: probeHeaders,
        signal: controller.signal,
      });
      if (resp.status >= 500) {
        throw new Error(`服务响应异常 (HTTP ${resp.status})`);
      }
      const updated = await recordStemServiceProbeResult(target.id, {
        status: 'connected',
      });
      res.json({
        ok: true,
        message: `已连接至分离服务 (HTTP ${resp.status})`,
        service: updated,
      });
    } catch (err) {
      const errMsg = sanitizeErrorMessage(err) || '无法连接外部音源分离服务';
      const updated = await recordStemServiceProbeResult(target.id, {
        status: 'error',
        error: errMsg,
      });
      res.json({ ok: false, error: errMsg, service: updated });
    } finally {
      clearTimeout(timer);
    }
  });

  // 3. AI Lyrics Assistant Task Proxy
  router.post('/tasks/lyrics', async (req, res) => {
    try {
      const {
        providerId,
        model,
        action,
        rawLyrics,
        trackTitle,
        artistName,
        targetLanguage = 'zh-CN',
        durationSec,
      } = req.body || {};

      const resolved = await resolveEffectiveProviderWithKey(providerId);
      if (!resolved.ok) {
        res.status(400).json({ error: resolved.error });
        return;
      }

      const { provider, apiKey } = resolved;
      const effectiveModel = model || provider.model;
      const caps = inferModelCapabilities(provider.kind, effectiveModel);
      if (!caps.lyricsProcessing) {
        res.status(400).json({
          error: `模型「${effectiveModel}」不支持歌词文本处理，请选择对话/文本推理模型。`,
        });
        return;
      }

      if (!rawLyrics || typeof rawLyrics !== 'string' || !rawLyrics.trim()) {
        res.status(400).json({ error: '当前歌曲暂无歌词文本可供处理' });
        return;
      }

      const hasTimestamps = /\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/.test(rawLyrics);
      const hasWordTags = /<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/.test(rawLyrics);

      if (action === 'translate') {
        const systemInstruction = `You are an acclaimed literary song lyricist and poetic translator.
Translate the given lyrics gracefully into ${
          targetLanguage === 'zh-TW'
            ? 'Traditional Chinese (繁體中文)'
            : targetLanguage === 'en'
            ? 'English'
            : targetLanguage === 'ja'
            ? 'Japanese'
            : 'Simplified Chinese (简体中文)'
        }.
CRITICAL RULES:
1. If the input contains LRC timestamps like [mm:ss.xx], preserve EVERY timestamp line verbatim and insert a paired translation line right beneath it with the SAME timestamp, OR keep existing format intact. NEVER invent or fabricate new word-level <mm:ss.xx> tags!
2. If the input is plain text without timestamps, output plain bilingual lines (original line followed by translated line, or "原文 // 译文") and NEVER fabricate fake timestamps.
3. Return strictly valid JSON: {"bilingualLyrics": string, "summary": string, "isTimedLrc": boolean}`;

        const raw = await callProviderTextCompletion({
          provider,
          apiKey,
          modelOverride: effectiveModel,
          systemInstruction,
          userPrompt: JSON.stringify({
            song: trackTitle || '',
            artist: artistName || '',
            isTimedLrc: hasTimestamps,
            rawLyrics,
          }),
          expectJson: true,
        });

        const parsed = extractJsonFromLlmText<{
          bilingualLyrics: string;
          summary?: string;
        }>(raw);

        res.json({
          action,
          providerName: provider.name,
          modelUsed: effectiveModel,
          isTimedLrc: hasTimestamps,
          hasWordTags,
          bilingualLyrics: parsed.bilingualLyrics || rawLyrics,
          summary: parsed.summary || '已完成诗意双语翻译',
        });
        return;
      }

      if (action === 'detect-language') {
        const raw = await callProviderTextCompletion({
          provider,
          apiKey,
          modelOverride: effectiveModel,
          systemInstruction:
            'Identify the languages and script distribution in the lyrics. Return JSON: {"primaryLanguage": string, "secondaryLanguages": string[], "hasBilingualContent": boolean, "formatType": "lrc-word"|"lrc-line"|"plain-text", "notes": string}. Write notes in Simplified Chinese.',
          userPrompt: rawLyrics,
          expectJson: true,
        });
        const parsed = extractJsonFromLlmText<Record<string, unknown>>(raw);
        res.json({
          action,
          providerName: provider.name,
          modelUsed: effectiveModel,
          isTimedLrc: hasTimestamps,
          hasWordTags,
          result: parsed,
        });
        return;
      }

      if (action === 'proofread') {
        const raw = await callProviderTextCompletion({
          provider,
          apiKey,
          modelOverride: effectiveModel,
          systemInstruction: `Proofread the lyrics for obvious OCR/typo mistakes, broken punctuation, or formatting inconsistencies.
CRITICAL: NEVER alter, shift, or invent [mm:ss.xx] or <mm:ss.xx> timestamps! If input is plain text, do NOT add timestamps.
Return JSON: {"correctedLyrics": string, "changes": string[], "summary": string}. Respond in Simplified Chinese.`,
          userPrompt: JSON.stringify({
            song: trackTitle || '',
            artist: artistName || '',
            isTimedLrc: hasTimestamps,
            rawLyrics,
          }),
          expectJson: true,
        });
        const parsed = extractJsonFromLlmText<{
          correctedLyrics: string;
          changes?: string[];
          summary?: string;
        }>(raw);
        res.json({
          action,
          providerName: provider.name,
          modelUsed: effectiveModel,
          isTimedLrc: hasTimestamps,
          correctedLyrics: parsed.correctedLyrics || rawLyrics,
          changes: parsed.changes || [],
          summary: parsed.summary || '歌词校对完成',
        });
        return;
      }

      if (action === 'explain') {
        const raw = await callProviderTextCompletion({
          provider,
          apiKey,
          modelOverride: effectiveModel,
          systemInstruction:
            'You are a literary music critic. Explain the poetic imagery, emotional arc, metaphors, and core theme of these lyrics in refined Simplified Chinese. Return JSON: {"theme": string, "imagery": string[], "emotionalArc": string, "highlights": [{"line": string, "meaning": string}]}',
          userPrompt: JSON.stringify({
            song: trackTitle || '',
            artist: artistName || '',
            rawLyrics,
          }),
          expectJson: true,
        });
        const parsed = extractJsonFromLlmText<Record<string, unknown>>(raw);
        res.json({
          action,
          providerName: provider.name,
          modelUsed: effectiveModel,
          isTimedLrc: hasTimestamps,
          result: parsed,
        });
        return;
      }

      if (action === 'timeline-align') {
        const raw = await callProviderTextCompletion({
          provider,
          apiKey,
          modelOverride: effectiveModel,
          systemInstruction: `Analyze the LRC timeline integrity of the provided lyrics (given track duration ${
            durationSec || 'unknown'
          } seconds).
STRICT INTEGRITY RULE:
- Do NOT invent or fabricate word-level <mm:ss.xx> timestamps.
- If the input is plain text without timestamps, clearly report that plain text lacks timing markers and recommend importing an LRC source or marking lines manually in the Lyrics Editor while listening; you may suggest an estimated overall offsetMs ONLY if timestamps already exist and show obvious global drift or negative/exceeding-duration anomalies.
Return JSON: {"isTimedLrc": boolean, "hasWordSync": boolean, "issues": string[], "recommendedOffsetMs": number, "advice": string}. Respond in Simplified Chinese.`,
          userPrompt: JSON.stringify({
            song: trackTitle || '',
            durationSec,
            isTimedLrc: hasTimestamps,
            hasWordTags,
            rawLyrics,
          }),
          expectJson: true,
        });
        const parsed = extractJsonFromLlmText<Record<string, unknown>>(raw);
        res.json({
          action,
          providerName: provider.name,
          modelUsed: effectiveModel,
          isTimedLrc: hasTimestamps,
          hasWordTags,
          result: parsed,
        });
        return;
      }

      res.status(400).json({ error: `不支持的歌词任务类型: ${String(action)}` });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'AI 歌词任务处理失败',
      });
    }
  });

  // 4. AI Smart Tuning (DSP Plan) Proxy
  router.post('/tasks/dsp-plan', async (req, res) => {
    try {
      const {
        providerId,
        model,
        instruction,
        currentSettings,
        trackInfo,
        hasSeparatedStems,
      } = req.body || {};

      if (!instruction || typeof instruction !== 'string' || !instruction.trim()) {
        res.status(400).json({ error: '请输入自然语言调音指令' });
        return;
      }

      const resolved = await resolveEffectiveProviderWithKey(providerId);
      if (!resolved.ok) {
        res.status(400).json({ error: resolved.error });
        return;
      }

      const { provider, apiKey } = resolved;
      const effectiveModel = model || provider.model;

      const systemInstruction = `You are LUMINA MUSIC's professional Web Audio DSP mastering engineer.
Translate the user's natural-language tuning instruction into a precise, valid JSON patch for the real AudioDspSettings engine.

Available AudioDspSettings fields & valid ranges:
- masterEnabled: boolean
- qualityMode: "original" | "high" | "lossless" | "auto"
- eqPreset: "标准" | "流行" | "摇滚" | "古典" | "爵士" | "电子" | "人声增强" | "低音增强" | "自定义"
- eqGains: array of 7 numbers in [-12, 12] dB corresponding to [60Hz, 150Hz, 400Hz, 1kHz, 2.4kHz, 6kHz, 15kHz]
- bassBoost: number in [0, 12] dB
- trebleBoost: number in [0, 12] dB
- vocalEnhance: number in [0, 10] dB (2.8kHz vocal clarity peaking boost)
- reverbMix: number in [0, 100] % (spatial convolution reverb)
- stereoWidth: number in [0, 100] % (50 is neutral natural stereo)
- surroundEnabled: boolean
- surroundWidth: number in [0, 100]
- surroundIntensity: number in [0, 100]
- headphoneOptimize: boolean
- loudnessNormalization: boolean
- stemModeActive: boolean (ONLY set true if hasSeparatedStems === true!)
- vocalGain: number in [0, 200] % (effective when stemModeActive is true)
- instrumentalGain: number in [0, 200] % (effective when stemModeActive is true)
- vocalAccompanimentBalance: number in [-100, 100] (ONLY used when hasSeparatedStems === false as fallback M/S vocal vs background balance: +val lowers background, -val lowers center vocal)

CRITICAL HONESTY RULES:
1. If user asks to independently adjust vocal vs accompaniment volume (e.g. "让人声更加清晰，降低伴奏音量") AND hasSeparatedStems is true: set stemModeActive: true and tune vocalGain / instrumentalGain directly (0..200).
2. If hasSeparatedStems is false and user asks to lower accompaniment/increase vocal: you may combine vocalEnhance + moderate positive vocalAccompanimentBalance OR EQ midrange clarity, AND set "suggestStemSeparation": true so the UI recommends running real AI stem separation! Never claim EQ alone achieves true AI stem separation.
3. Always ensure masterEnabled: true and qualityMode !== "original" if applying DSP changes.
4. Only include fields that should change inside "patch".
5. Return strictly valid JSON:
{
  "explanation": string (clear Simplified Chinese explanation of what will change and why),
  "patch": { ... },
  "suggestStemSeparation": boolean,
  "warnings": string[]
}`;

      const raw = await callProviderTextCompletion({
        provider,
        apiKey,
        modelOverride: effectiveModel,
        systemInstruction,
        userPrompt: JSON.stringify({
          instruction: instruction.trim(),
          hasSeparatedStems: Boolean(hasSeparatedStems),
          trackInfo: trackInfo || {},
          currentSettings: currentSettings || {},
        }),
        expectJson: true,
      });

      const parsed = extractJsonFromLlmText<{
        explanation?: string;
        patch?: Record<string, unknown>;
        suggestStemSeparation?: boolean;
        warnings?: string[];
      }>(raw);

      res.json({
        providerName: provider.name,
        modelUsed: effectiveModel,
        explanation: parsed.explanation || '已根据指令生成音效调整建议',
        patch: parsed.patch || {},
        suggestStemSeparation: Boolean(parsed.suggestStemSeparation),
        warnings: Array.isArray(parsed.warnings) ? parsed.warnings : [],
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : '生成智能调音方案失败',
      });
    }
  });

  // 5. AI Music Analysis (enforces strict multimodal capability check for audio-signal tasks)
  router.post('/tasks/analyze-audio', async (req, res) => {
    try {
      const {
        providerId,
        model,
        analysisType = 'comprehensive',
        trackInfo,
        audioBase64,
        audioMimeType,
        hasAudioClip,
      } = req.body || {};

      const resolved = await resolveEffectiveProviderWithKey(providerId);
      if (!resolved.ok) {
        res.status(400).json({ error: resolved.error });
        return;
      }

      const { provider, apiKey } = resolved;
      const effectiveModel = model || provider.model;
      const caps = inferModelCapabilities(provider.kind, effectiveModel);

      const requiresAudioSignal =
        analysisType === 'instruments' || analysisType === 'rhythm-audio';

      if (requiresAudioSignal && !caps.audioInputAnalysis) {
        res.status(400).json({
          error: `模型「${effectiveModel}」(${provider.name}) 为纯文本模型，无法直接接收并听辨音频波形来识别真实乐器或音频节拍。请切换为支持音频输入的多模态模型（如 Google Gemini）后再执行此项分析。`,
          capabilityError: true,
        });
        return;
      }

      if (requiresAudioSignal && (!audioBase64 || !audioMimeType)) {
        res.status(400).json({
          error: '未获取到音频采样片段，无法执行基于真实音频信号的乐器与节奏分析。',
        });
        return;
      }

      const usingRealAudio = Boolean(
        caps.audioInputAnalysis && audioBase64 && audioMimeType
      );

      const systemInstruction = `You are a professional musicologist and audio analyst.
${
  usingRealAudio
    ? 'You have been provided with an actual audio recording segment alongside track metadata. Base instrument recognition, rhythm/BPM feel, timbre, and sonic character directly on what you hear in the audio.'
    : 'You are provided ONLY with track metadata and lyrics (no audio stream). Analyze song style, mood, background, and curation insights based strictly on the provided metadata/lyrics—do NOT claim to have listened to the audio waveform or hallucinate exact audio-only instrument mixes.'
}
Return strictly valid JSON in Simplified Chinese:
{
  "genre": string,
  "mood": string,
  "instruments": string[],
  "rhythmAndTempo": string,
  "curatedSummary": string,
  "tags": string[],
  "analyzedFromAudio": boolean
}`;

      const raw = await callProviderTextCompletion({
        provider,
        apiKey,
        modelOverride: effectiveModel,
        systemInstruction,
        userPrompt: JSON.stringify({
          analysisType,
          hasAudioClip: Boolean(hasAudioClip && usingRealAudio),
          trackInfo: trackInfo || {},
        }),
        expectJson: true,
        audioInline: usingRealAudio
          ? { mimeType: String(audioMimeType), base64Data: String(audioBase64) }
          : undefined,
      });

      const parsed = extractJsonFromLlmText<Record<string, unknown>>(raw);
      res.json({
        providerName: provider.name,
        modelUsed: effectiveModel,
        analyzedFromAudio: usingRealAudio,
        result: {
          ...parsed,
          analyzedFromAudio: usingRealAudio,
        },
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'AI 音乐分析失败',
      });
    }
  });

  // 6. Unified AI Task Manager Intent Router
  router.post('/tasks/route-intent', async (req, res) => {
    try {
      const {
        providerId,
        model,
        prompt,
        trackInfo,
        hasLyrics,
        hasSeparatedStems,
        currentSettings,
      } = req.body || {};

      if (!prompt || typeof prompt !== 'string' || !prompt.trim()) {
        res.status(400).json({ error: '请输入指令或问题' });
        return;
      }

      const resolved = await resolveEffectiveProviderWithKey(providerId);
      const stemData = await listPublicStemServices();
      const activeStem = stemData.services.find(
        (s) => s.id === stemData.activeStemServiceId
      );
      const stemReady = Boolean(
        activeStem &&
          activeStem.enabled &&
          activeStem.kind !== 'none' &&
          (activeStem.kind === 'builtin-mdx' ||
            activeStem.kind === 'custom-ai-hybrid' ||
            Boolean(activeStem.baseUrl))
      );

      if (!resolved.ok) {
        res.status(400).json({ error: resolved.error });
        return;
      }

      const { provider, apiKey } = resolved;
      const effectiveModel = model || provider.model;
      const caps = inferModelCapabilities(provider.kind, effectiveModel);

      const systemInstruction = `You are LUMINA MUSIC's AI Task Manager router.
Classify the user's natural-language request into ONE primary taskType and evaluate capability availability based on the provided system capabilities.
Task types:
- "stem_separation": User asks to separate vocals and accompaniment/instrumental tracks (e.g., "把人声和伴奏分开", "提取人声", "制作伴奏").
- "dsp_tuning": User asks to adjust audio effects, EQ, bass, treble, vocal clarity, reverb, surround, or vocal/instrumental mix volume.
- "lyrics_assistant": User asks to search, translate, detect language, proofread, explain, or check timing of lyrics.
- "audio_analysis": User asks to analyze song style, mood, instruments, rhythm, or track background.
- "general_qa": General music conversation or guidance.

System capability state provided in input:
- stemServiceReady: boolean (${stemReady})
- stemServiceName: "${activeStem?.name || '未配置'}"
- modelSupportsAudioInput: boolean (${caps.audioInputAnalysis})
- hasTrack: boolean
- hasLyrics: boolean
- hasSeparatedStems: boolean

CRITICAL RULES:
1. For "stem_separation", NEVER say the LLM itself separates audio. Check stemServiceReady: if false, set canExecute: false and explain clearly that an independent stem separation service must be configured first. If true and hasTrack, set canExecute: true, requiresConfirmation: true, and ask whether to begin separation.
2. For "audio_analysis" involving audio-only tasks (instruments / audio tempo), if !modelSupportsAudioInput, note honestly that current model is text-only and can only analyze metadata/lyrics unless switched to Gemini multimodal.
3. For "dsp_tuning", provide "dspInstruction": string summarizing the tuning goal so the tuning planner can generate exact parameters for user confirmation.
4. For "lyrics_assistant", set "lyricsAction": "translate" | "detect-language" | "proofread" | "explain" | "timeline-align" | "search".
5. Respond strictly in JSON (Simplified Chinese replyMessage):
{
  "taskType": "stem_separation" | "dsp_tuning" | "lyrics_assistant" | "audio_analysis" | "general_qa",
  "canExecute": boolean,
  "requiresConfirmation": boolean,
  "replyMessage": string,
  "lyricsAction": string | null,
  "dspInstruction": string | null,
  "analysisType": "comprehensive" | "instruments" | "rhythm-audio" | null
}`;

      const raw = await callProviderTextCompletion({
        provider,
        apiKey,
        modelOverride: effectiveModel,
        systemInstruction,
        userPrompt: JSON.stringify({
          prompt: prompt.trim(),
          stemServiceReady: stemReady,
          stemServiceName: activeStem?.name || null,
          modelSupportsAudioInput: caps.audioInputAnalysis,
          hasTrack: Boolean(trackInfo?.id),
          trackInfo: trackInfo || null,
          hasLyrics: Boolean(hasLyrics),
          hasSeparatedStems: Boolean(hasSeparatedStems),
          currentSettings: currentSettings || null,
        }),
        expectJson: true,
      });

      const plan = extractJsonFromLlmText<Record<string, unknown>>(raw);
      res.json({
        providerName: provider.name,
        modelUsed: effectiveModel,
        capabilities: caps,
        stemServiceReady: stemReady,
        stemServiceName: activeStem?.name || null,
        plan,
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'AI 任务调度解析失败',
      });
    }
  });

  // 7. AI MV Theater Intro / Mid-Breaks / Outro Boundary Analyzer (full-track acoustic draft + multimodal frames)
  router.post('/tasks/mv-theater-analyze', async (req, res) => {
    try {
      const {
        providerId,
        model,
        mvDurationSec = 0,
        songDurationSec = 0,
        trackTitle = '',
        artistName = '',
        mvTitle = '',
        firstLyricSec = null,
        lastLyricSec = null,
        headCorrelationCandidates = [],
        tailCorrelationCandidates = [],
        alignmentPlateaus = [],
        localDraft = null,
        mvSilenceSegments = [],
        mvEnergyTimeline = [],
        songEnergyTimeline = [],
        frames = [],
      } = req.body || {};

      const safeMvDur = Math.max(0, Number(mvDurationSec) || 0);
      const safeSongDur = Math.max(0, Number(songDurationSec) || 0);
      if (safeMvDur <= 0) {
        res.status(400).json({ error: '请先等待 MV 视频元数据加载完成再进行 AI 分析' });
        return;
      }

      const sanitizeFrames: { label: string; mimeType: string; base64Data: string }[] =
        Array.isArray(frames)
          ? frames
              .slice(0, 10)
              .filter(
                (f): f is { timestampSec: number; base64Data: string; mimeType?: string } =>
                  Boolean(f && typeof f.base64Data === 'string' && f.base64Data.length > 20)
              )
              .map((f) => ({
                label: `[MV 视频关键帧 · 时刻 t=${Number(f.timestampSec || 0).toFixed(1)}s]`,
                mimeType: typeof f.mimeType === 'string' ? f.mimeType : 'image/jpeg',
                base64Data: f.base64Data,
              }))
          : [];

      const systemInstruction = `You are LUMINA MUSIC's MV Theater synchronization & film-editing director.
Your task is to pinpoint ALL THREE phases comparing the ENTIRE song against the ENTIRE MV video:
1. **前瞻播放段 (Intro)**: Pre-song cinematic/dialogue sequence at MV start BEFORE song audio 0:00 begins (0s -> introEndSec).
2. **中间无音频段 (Mid-Breaks)**: Middle cinematic interludes / dialogue pauses inside the MV where song audio pauses at audioTriggerSec, MV plays clear video with original MV sound from mvStartSec -> mvEndSec, then song audio resumes seamlessly at audioTriggerSec aligned with MV mvEndSec. Keep mvEndSec - mvStartSec >= 1.8. Return [] if none.
3. **后段尾声 (Outro)**: Post-song epilogue/credits scene AFTER the main song audio finishes (outroStartSec -> outroEndSec, up to mvDurationSec).

HOW TO REASON FROM EVIDENCE:
- You are given full-track DSP multi-band alignment results (localDraft and alignmentPlateaus mapping songStartSec..songEndSec to mvStartSec..mvEndSec with lagSec and meanCorrelation), mvSilenceSegments, energy timelines, LRC bounds, and labeled JPEG keyframes.
- Respect strong local acoustic plateau alignments (meanCorrelation >= 0.35). Do NOT invent fake mid-breaks or long intros if plateaus show uninterrupted alignment.
- Clamp MV timestamps within [0, ${safeMvDur.toFixed(2)}] seconds, and song audioTriggerSec within [0, ${safeSongDur.toFixed(2)}] seconds.
- Write all explanations in clear, concise Simplified Chinese.

Return strictly valid JSON matching:
{
  "summary": string,
  "intro": {
    "recommended": boolean,
    "introEndSec": number,
    "confidence": "high" | "medium" | "low",
    "reason": string,
    "evidenceTimestamps": number[]
  },
  "midBreaks": [
    {
      "id": string,
      "label": string,
      "audioTriggerSec": number,
      "mvStartSec": number,
      "mvEndSec": number,
      "confidence": "high" | "medium" | "low",
      "reason": string,
      "evidenceTimestamps": number[]
    }
  ],
  "outro": {
    "recommended": boolean,
    "outroStartSec": number,
    "outroEndSec": number,
    "confidence": "high" | "medium" | "low",
    "reason": string,
    "evidenceTimestamps": number[]
  }
}`;

      const promptPayload = JSON.stringify({
        trackTitle,
        artistName,
        mvTitle,
        mvDurationSec: safeMvDur,
        songDurationSec: safeSongDur,
        extraDurationSec: Number((safeMvDur - safeSongDur).toFixed(2)),
        firstLyricSec,
        lastLyricSec,
        localDraft,
        alignmentPlateaus,
        headCorrelationCandidates,
        tailCorrelationCandidates,
        mvSilenceSegments,
        mvEnergyTimeline,
        songEnergyTimeline,
        attachedVisualFramesCount: sanitizeFrames.length,
      });

      const forceBuiltin = providerId === '__builtin_gemini__';
      const resolved = forceBuiltin
        ? null
        : await getStoredProviderWithKey(
            typeof providerId === 'string' && providerId ? providerId : undefined
          );

      if (providerId && !forceBuiltin) {
        if (!resolved || !resolved.provider.enabled || !resolved.apiKey) {
          res.status(400).json({
            error: `所选 AI 服务商（${resolved?.provider.name || providerId}）未启用或尚未填写 API Key，请前往「AI 智能中心 → API 服务管理」配置后再试。`,
          });
          return;
        }
      }

      let providerName = '';
      let modelUsed = '';
      let usedVisualFrames = false;
      let rawText = '';

      if (resolved && resolved.apiKey && resolved.provider.enabled) {
        const { provider, apiKey } = resolved;
        const effectiveModel = (typeof model === 'string' && model.trim()) || provider.model;
        providerName = provider.name;
        modelUsed = effectiveModel;
        usedVisualFrames =
          sanitizeFrames.length > 0 &&
          (provider.kind === 'gemini' ||
            /gpt-4o|gpt-4\.1|vision|vl|claude|gemini/i.test(effectiveModel));

        rawText = await callProviderTextCompletion({
          provider,
          apiKey,
          modelOverride: effectiveModel,
          systemInstruction,
          userPrompt: promptPayload,
          expectJson: true,
          imageFrames: sanitizeFrames.length > 0 ? sanitizeFrames : undefined,
        });
      } else {
        const builtinKey = getBuiltinGeminiApiKey();
        if (!builtinKey) {
          throw new Error(getBuiltinGeminiMissingReason());
        }
        const ai = new GoogleGenAI({
          apiKey: builtinKey,
          httpOptions: {
            headers: {
              'User-Agent': 'aistudio-build',
            },
          },
        });

        const parts: Array<
          { text: string } | { inlineData: { mimeType: string; data: string } }
        > = [];
        for (const frame of sanitizeFrames) {
          parts.push({ text: frame.label });
          parts.push({
            inlineData: { mimeType: frame.mimeType, data: frame.base64Data },
          });
        }
        parts.push({ text: promptPayload });

        const mvResponseSchema = {
          type: Type.OBJECT,
          properties: {
            summary: { type: Type.STRING },
            intro: {
              type: Type.OBJECT,
              properties: {
                recommended: { type: Type.BOOLEAN },
                introEndSec: { type: Type.NUMBER },
                confidence: { type: Type.STRING },
                reason: { type: Type.STRING },
                evidenceTimestamps: {
                  type: Type.ARRAY,
                  items: { type: Type.NUMBER },
                },
              },
              required: [
                'recommended',
                'introEndSec',
                'confidence',
                'reason',
                'evidenceTimestamps',
              ],
            },
            midBreaks: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  id: { type: Type.STRING },
                  label: { type: Type.STRING },
                  audioTriggerSec: { type: Type.NUMBER },
                  mvStartSec: { type: Type.NUMBER },
                  mvEndSec: { type: Type.NUMBER },
                  confidence: { type: Type.STRING },
                  reason: { type: Type.STRING },
                  evidenceTimestamps: {
                    type: Type.ARRAY,
                    items: { type: Type.NUMBER },
                  },
                },
                required: [
                  'id',
                  'label',
                  'audioTriggerSec',
                  'mvStartSec',
                  'mvEndSec',
                  'confidence',
                  'reason',
                  'evidenceTimestamps',
                ],
              },
            },
            outro: {
              type: Type.OBJECT,
              properties: {
                recommended: { type: Type.BOOLEAN },
                outroStartSec: { type: Type.NUMBER },
                outroEndSec: { type: Type.NUMBER },
                confidence: { type: Type.STRING },
                reason: { type: Type.STRING },
                evidenceTimestamps: {
                  type: Type.ARRAY,
                  items: { type: Type.NUMBER },
                },
              },
              required: [
                'recommended',
                'outroStartSec',
                'outroEndSec',
                'confidence',
                'reason',
                'evidenceTimestamps',
              ],
            },
          },
          required: ['summary', 'intro', 'midBreaks', 'outro'],
        };

        const callSingleBuiltinGemini = async (
          baseModel: 'gemini-3.1-flash-lite' | 'gemini-4-hydrogen',
          thinkingLevel: ThinkingLevel
        ): Promise<string> => {
          const response = await ai.models.generateContent({
            model: baseModel,
            contents: { parts },
            config: {
              systemInstruction,
              thinkingConfig: { thinkingLevel },
              responseMimeType: 'application/json',
              responseSchema: mvResponseSchema,
            },
          });
          return (response.text ?? '').trim();
        };

        const requestedSpec = typeof model === 'string' ? model.trim() : '';
        usedVisualFrames = sanitizeFrames.length > 0;

        if (requestedSpec === '__builtin_auto_ensemble__') {
          const settled = await Promise.allSettled([
            callSingleBuiltinGemini('gemini-3.1-flash-lite', ThinkingLevel.MINIMAL),
            callSingleBuiltinGemini('gemini-4-hydrogen', ThinkingLevel.MEDIUM),
          ]);
          const liteRes =
            settled[0].status === 'fulfilled' && settled[0].value
              ? { model: 'gemini-3.1-flash-lite', text: settled[0].value }
              : null;
          const hydroRes =
            settled[1].status === 'fulfilled' && settled[1].value
              ? { model: 'gemini-4-hydrogen', text: settled[1].value }
              : null;

          if (hydroRes && liteRes) {
            providerName = '内置谷歌 AI 双模型联合引擎';
            modelUsed = 'gemini-4-hydrogen + gemini-3.1-flash-lite';
            let chosenText = hydroRes.text;
            try {
              const parseCandidate = (txt: string) =>
                extractJsonFromLlmText<{
                  intro?: { introEndSec?: number };
                  midBreaks?: unknown[];
                  outro?: { outroStartSec?: number };
                }>(txt);
              const hydroJson = parseCandidate(hydroRes.text);
              const liteJson = parseCandidate(liteRes.text);
              const refIntro = Number(localDraft?.intro?.introEndSec ?? 0);
              const refOutro = Number(localDraft?.outro?.outroStartSec ?? safeMvDur);
              const refMidLen = Array.isArray(localDraft?.midBreaks)
                ? localDraft.midBreaks.length
                : 0;
              const driftScore = (c: ReturnType<typeof parseCandidate>) =>
                Math.abs(Number(c.intro?.introEndSec ?? 0) - refIntro) +
                Math.abs(Number(c.outro?.outroStartSec ?? safeMvDur) - refOutro) +
                Math.abs((Array.isArray(c.midBreaks) ? c.midBreaks.length : 0) - refMidLen) *
                  12;
              if (driftScore(liteJson) + 1.5 < driftScore(hydroJson)) {
                chosenText = liteRes.text;
              }
            } catch {
              try {
                extractJsonFromLlmText(hydroRes.text);
                chosenText = hydroRes.text;
              } catch {
                chosenText = liteRes.text;
              }
            }
            rawText = chosenText;
          } else if (liteRes) {
            providerName = '内置谷歌 AI（Flash Lite 自动接管）';
            modelUsed = 'gemini-3.1-flash-lite';
            rawText = liteRes.text;
          } else if (hydroRes) {
            providerName = '内置谷歌 AI（Hydrogen 自动接管）';
            modelUsed = 'gemini-4-hydrogen';
            rawText = hydroRes.text;
          } else {
            const err1 =
              settled[0].status === 'rejected'
                ? settled[0].reason instanceof Error
                  ? settled[0].reason.message
                  : String(settled[0].reason)
                : '空响应';
            const err2 =
              settled[1].status === 'rejected'
                ? settled[1].reason instanceof Error
                  ? settled[1].reason.message
                  : String(settled[1].reason)
                : '空响应';
            throw new Error(`双内置谷歌模型均暂不可用：${err1} / ${err2}`);
          }
        } else {
          const [rawBase, rawTier] = requestedSpec.split('::');
          const baseModel: 'gemini-3.1-flash-lite' | 'gemini-4-hydrogen' =
            rawBase === 'gemini-3.1-flash-lite'
              ? 'gemini-3.1-flash-lite'
              : 'gemini-4-hydrogen';

          let thinkingLevel: ThinkingLevel =
            baseModel === 'gemini-3.1-flash-lite'
              ? ThinkingLevel.MINIMAL
              : ThinkingLevel.LOW;
          if (rawTier === 'minimal' && baseModel === 'gemini-3.1-flash-lite') {
            thinkingLevel = ThinkingLevel.MINIMAL;
          } else if (rawTier === 'low') {
            thinkingLevel = ThinkingLevel.LOW;
          } else if (rawTier === 'medium') {
            thinkingLevel = ThinkingLevel.MEDIUM;
          } else if (rawTier === 'high') {
            thinkingLevel = ThinkingLevel.HIGH;
          } else if (rawTier === 'xhigh' && baseModel === 'gemini-4-hydrogen') {
            thinkingLevel = ThinkingLevel.XHIGH;
          }

          providerName = '内置 Gemini 多模态引擎';
          modelUsed = rawTier ? `${baseModel} (${rawTier.toUpperCase()})` : baseModel;
          rawText = await callSingleBuiltinGemini(baseModel, thinkingLevel);
        }
      }

      const parsed = extractJsonFromLlmText<{
        summary?: string;
        intro?: {
          recommended?: boolean;
          introEndSec?: number;
          confidence?: string;
          reason?: string;
          evidenceTimestamps?: number[];
        };
        midBreaks?: {
          id?: string;
          label?: string;
          audioTriggerSec?: number;
          mvStartSec?: number;
          mvEndSec?: number;
          confidence?: string;
          reason?: string;
          evidenceTimestamps?: number[];
        }[];
        outro?: {
          recommended?: boolean;
          outroStartSec?: number;
          outroEndSec?: number;
          confidence?: string;
          reason?: string;
          evidenceTimestamps?: number[];
        };
      }>(rawText);

      const clampMv = (v: unknown, fallback = 0) => {
        const n = Number(v);
        if (!Number.isFinite(n)) return fallback;
        return Number(Math.max(0, Math.min(safeMvDur, n)).toFixed(2));
      };

      const clampSong = (v: unknown, fallback = 0) => {
        const n = Number(v);
        if (!Number.isFinite(n)) return fallback;
        return Number(Math.max(0, Math.min(safeSongDur || safeMvDur, n)).toFixed(2));
      };

      const introEndSec = clampMv(parsed.intro?.introEndSec, 0);
      const outroStartSec = clampMv(parsed.outro?.outroStartSec, safeMvDur);
      const outroEndSec = Math.max(
        outroStartSec,
        clampMv(parsed.outro?.outroEndSec, safeMvDur)
      );

      const normConf = (c: unknown): 'high' | 'medium' | 'low' =>
        c === 'high' || c === 'medium' || c === 'low' ? c : 'medium';

      const normTimes = (arr: unknown): number[] =>
        Array.isArray(arr)
          ? arr
              .map((x) => Number(x))
              .filter((x) => Number.isFinite(x) && x >= 0 && x <= safeMvDur)
              .slice(0, 6)
              .map((x) => Number(x.toFixed(1)))
          : [];

      const rawMidSource = Array.isArray(parsed.midBreaks)
        ? parsed.midBreaks
        : Array.isArray(localDraft?.midBreaks)
        ? localDraft.midBreaks
        : [];

      const midBreaks = rawMidSource
        .map((b: Record<string, unknown>, idx: number) => {
          const mvStartSec = clampMv(b?.mvStartSec, 0);
          const mvEndSec = clampMv(b?.mvEndSec, mvStartSec);
          const audioTriggerSec = clampSong(b?.audioTriggerSec, 0);
          return {
            id:
              typeof b?.id === 'string' && b.id.trim()
                ? b.id.trim()
                : `ai-mid-${idx + 1}`,
            label:
              typeof b?.label === 'string' && b.label.trim()
                ? b.label.trim()
                : `中段剧情 ${idx + 1}`,
            audioTriggerSec,
            mvStartSec,
            mvEndSec,
            confidence: normConf(b?.confidence),
            reason:
              typeof b?.reason === 'string' && b.reason.trim()
                ? b.reason.trim()
                : '全曲时间轴对齐跃迁检测到的中段插曲/剧情区。',
            evidenceTimestamps: normTimes(b?.evidenceTimestamps),
          };
        })
        .filter((b: { mvEndSec: number; mvStartSec: number }) => b.mvEndSec - b.mvStartSec >= 1.5);

      res.json({
        providerName,
        modelUsed,
        usedVisualFrames,
        summary:
          parsed.summary ||
          '已完成整首歌与整部 MV 的全曲声纹联合识别，请对照画面帧与音频波形确认前瞻、中段与后段参数。',
        intro: {
          recommended: Boolean(parsed.intro?.recommended && introEndSec > 0.3),
          introEndSec,
          confidence: normConf(parsed.intro?.confidence),
          reason:
            parsed.intro?.reason ||
            '已结合全曲前段声纹对齐偏移与 MV 开场特征完成研判。',
          evidenceTimestamps: normTimes(parsed.intro?.evidenceTimestamps),
        },
        midBreaks,
        outro: {
          recommended: Boolean(
            parsed.outro?.recommended && outroEndSec > outroStartSec + 0.4
          ),
          outroStartSec,
          outroEndSec,
          confidence: normConf(parsed.outro?.confidence),
          reason:
            parsed.outro?.reason ||
            '已结合全曲末段对齐位置与 MV 剩余片尾区间完成研判。',
          evidenceTimestamps: normTimes(parsed.outro?.evidenceTimestamps),
        },
      });
    } catch (err) {
      res.status(500).json({
        error: sanitizeErrorMessage(err) || 'AI 分析 MV 剧场分段失败',
      });
    }
  });

  // 8. AI Audio-First MV-to-Lyrics Automatic Alignment (listens to MV audio + vocal phrases, optional frames)
  router.post('/tasks/mv-lyrics-align', async (req, res) => {
    try {
      const {
        providerId,
        model,
        trackTitle = '',
        artistName = '',
        mvTitle = '',
        mvDurationSec = 0,
        songDurationSec = 0,
        lyricsLines = [],
        audioBase64,
        audioMimeType,
        frames = [],
        mvVocalPhrases = [],
        mvEnergyTimeline = [],
        songEnergyTimeline = [],
        mvSilenceSegments = [],
        alignmentHint = null,
      } = req.body || {};

      const safeMvDur = Math.max(0, Number(mvDurationSec) || 0);
      const safeSongDur = Math.max(0, Number(songDurationSec) || safeMvDur);

      if (safeMvDur <= 0) {
        res.status(400).json({ error: '请先选择并等待 MV 视频元数据加载完成' });
        return;
      }

      if (!Array.isArray(lyricsLines) || lyricsLines.length === 0) {
        res.status(400).json({ error: '请先为该歌曲选择或输入歌词内容' });
        return;
      }

      interface InputLyricItem {
        index: number;
        text: string;
        translation?: string;
        originalTimeSec?: number | null;
        hasStanzaGapBefore?: boolean;
        singUnits?: number;
      }

      const cleanLines: InputLyricItem[] = lyricsLines
        .slice(0, 320)
        .map((item: Record<string, unknown>, idx: number) => ({
          index: typeof item?.index === 'number' ? item.index : idx,
          text: String(item?.text ?? '').trim(),
          translation:
            typeof item?.translation === 'string' && item.translation.trim()
              ? item.translation.trim()
              : undefined,
          originalTimeSec:
            typeof item?.originalTimeSec === 'number' &&
            Number.isFinite(item.originalTimeSec) &&
            item.originalTimeSec >= 0
              ? Number(item.originalTimeSec.toFixed(2))
              : null,
          hasStanzaGapBefore: Boolean(item?.hasStanzaGapBefore),
          singUnits:
            typeof item?.singUnits === 'number' && Number.isFinite(item.singUnits)
              ? Math.max(1, Math.round(item.singUnits))
              : undefined,
        }))
        .filter((l) => l.text.length > 0);

      if (cleanLines.length === 0) {
        res.status(400).json({ error: '未检测到有效的可对齐歌词行' });
        return;
      }

      const resolved = await resolveEffectiveProviderWithKey(
        typeof providerId === 'string' && providerId.trim() ? providerId : undefined
      );
      if (!resolved.ok) {
        res.status(400).json({
          error: `${resolved.error}（若不想配置 API Key，可直接切换回「内置听音 AI（免 API）」使用本地声音对轨）`,
        });
        return;
      }

      const { provider, apiKey } = resolved;
      const effectiveModel =
        (typeof model === 'string' && model.trim()) ||
        provider.model ||
        'gemini-4-hydrogen';
      const caps = inferModelCapabilities(provider.kind, effectiveModel);

      const sanitizeFrames: {
        timestampSec: number;
        label: string;
        mimeType: string;
        base64Data: string;
      }[] = Array.isArray(frames)
        ? frames
            .slice(0, 24)
            .filter(
              (
                f
              ): f is {
                timestampSec: number;
                base64Data: string;
                mimeType?: string;
              } =>
                Boolean(
                  f &&
                    typeof f.base64Data === 'string' &&
                    f.base64Data.length > 20
                )
            )
            .map((f) => {
              const t = Math.max(0, Math.min(safeMvDur, Number(f.timestampSec) || 0));
              return {
                timestampSec: Number(t.toFixed(1)),
                label: `[可选辅助 MV 画面 · t=${t.toFixed(1)}s]`,
                mimeType:
                  typeof f.mimeType === 'string' && f.mimeType.startsWith('image/')
                    ? f.mimeType
                    : 'image/jpeg',
                base64Data: f.base64Data,
              };
            })
        : [];

      const hasAudioPayload = Boolean(
        typeof audioBase64 === 'string' &&
          audioBase64.length > 100 &&
          typeof audioMimeType === 'string' &&
          audioMimeType.startsWith('audio/')
      );

      const usingAudio = Boolean(
        hasAudioPayload && (provider.kind === 'gemini' || caps.audioInputAnalysis)
      );
      const usingVision = Boolean(
        sanitizeFrames.length > 0 &&
          (provider.kind === 'gemini' ||
            /gpt-4o|gpt-4\.1|gpt-4-turbo|gpt-5|o3|o4|vision|vl|glm-4v|pixtral|llava|internvl|doubao|omni|multimodal|claude-3|claude-4|claude-sonnet|claude-opus|gemini/i.test(
              effectiveModel
            ))
      );

      const systemInstruction = `You are LUMINA MUSIC's Audio-First MV-to-Lyrics Synchronization Director.
Your PRIMARY mission: LISTEN carefully to the MV audio track (when attached) and inspect the extracted "mvVocalPhrases" (isolated center singing segments with [startSec, endSec, onsetSec, vocalStrength]) + "mvEnergyTimeline" + "mvSilenceSegments" to align EVERY SINGLE lyric line to the exact timestamp when the singer actually sings it in the MV audio!
(If optional video keyframes are attached, use them strictly as secondary confirmation for intros/outros/on-screen captions — NEVER override clear vocal audio entrances.)

CRITICAL RULES:
1. Return an entry in "lines" for EVERY input lyric index from 0 to ${cleanLines.length - 1} in ascending chronological order. Do NOT skip, merge, or drop any line index.
2. Listen/match against singing physics:
   - Use "singUnits" (approximate syllable count per line) and "hasStanzaGapBefore" (instrumental interlude/verse break indicator) alongside "mvVocalPhrases" onsetSec and breath pauses.
   - Instrumental intros, spoken prologues, guitar solos, and silent breaks must NEVER have lyrics crowded into them.
3. For each line i:
   - "mvTimeSec": exact timestamp (in seconds, within [0, ${safeMvDur.toFixed(2)}]) in the MV audio where the vocalist begins singing line i.
   - "songTimeSec": exact timestamp (in seconds, within [0, ${safeSongDur.toFixed(2)}]) on the standalone song audio timeline (subtracting MV pre-song intro duration and any non-singing mid-MV break durations).
   - "confidence": "high" | "medium" | "low".
   - "cue": short Simplified Chinese note (<= 24 chars) describing the vocal/sound cue (e.g. "听辨人声清唱起音", "换气停顿后主歌切入", "副歌人声能量爆发", "间奏结束后起唱").
4. Also determine MV structural boundaries from the audio:
   - "introEndSec": MV timestamp (s) where the actual song audio 0:00 starts (0 if music begins immediately, or >0 if MV has cinematic/dialogue prologue).
   - "outroStartSec": MV timestamp (s) where main song singing ends and credits/epilogue begin (default near ${Math.min(safeMvDur, safeSongDur).toFixed(2)} if no outro).
   - "mvHasSingingAudio": boolean whether the MV contains audible singing matching the song.
   - "summary": concise Simplified Chinese summary explaining how you listened to the MV vocal track/phrases and matched each section to the lyrics.
5. Ensure strictly monotonic non-decreasing timestamps (line i+1 >= line i) and realistic singing pacing. Never invent timestamps outside [0, ${safeMvDur.toFixed(2)}].`;

      const compactLinesForPrompt = cleanLines.map((l) => ({
        i: l.index,
        lyric: l.text,
        ...(l.translation ? { trans: l.translation } : {}),
        ...(l.singUnits ? { singUnits: l.singUnits } : {}),
        ...(l.hasStanzaGapBefore ? { stanzaGapBefore: true } : {}),
        ...(l.originalTimeSec !== null ? { refTimeSec: l.originalTimeSec } : {}),
      }));

      const userPrompt = JSON.stringify({
        trackTitle,
        artistName,
        mvTitle,
        mvDurationSec: Number(safeMvDur.toFixed(2)),
        songDurationSec: Number(safeSongDur.toFixed(2)),
        hasAudioInput: usingAudio,
        attachedKeyframeCount: sanitizeFrames.length,
        alignmentHint,
        mvVocalPhrases: Array.isArray(mvVocalPhrases)
          ? mvVocalPhrases.slice(0, 90)
          : [],
        mvSilenceSegments: Array.isArray(mvSilenceSegments)
          ? mvSilenceSegments.slice(0, 14)
          : [],
        mvEnergyTimeline: Array.isArray(mvEnergyTimeline)
          ? mvEnergyTimeline.slice(0, 100)
          : [],
        songEnergyTimeline: Array.isArray(songEnergyTimeline)
          ? songEnergyTimeline.slice(0, 80)
          : [],
        totalLyricLines: cleanLines.length,
        lyricsLines: compactLinesForPrompt,
      });

      let rawText = '';
      let modelUsed = effectiveModel;
      const providerName = provider.name;

      if (provider.kind === 'gemini') {
        if (!apiKey) {
          throw new Error(
            provider.id === BUILTIN_GEMINI_PROVIDER_ID
              ? getBuiltinGeminiMissingReason()
              : `服务商「${provider.name}」尚未配置 API Key`
          );
        }
        const ai = new GoogleGenAI({
          apiKey,
          httpOptions: {
            headers: {
              'User-Agent': 'aistudio-build',
            },
          },
        });

        const parts: Array<
          { text: string } | { inlineData: { mimeType: string; data: string } }
        > = [];

        if (usingAudio && audioBase64 && audioMimeType) {
          parts.push({
            text: '[核心依据 · 请仔细听辨以下完整 MV 音轨中的人声歌唱声、咬字起音、换气停顿、间奏与片头片尾静音，并对照 mvVocalPhrases 精准标定每一句歌词的开口秒数]',
          });
          parts.push({
            inlineData: {
              mimeType: String(audioMimeType),
              data: String(audioBase64),
            },
          });
        }

        if (sanitizeFrames.length > 0) {
          parts.push({
            text: '[辅助参考 · 可选 MV 画面截帧，仅用于辅助确认片头片尾或画面字幕，请以人声声音为准]',
          });
          for (const frame of sanitizeFrames) {
            parts.push({ text: frame.label });
            parts.push({
              inlineData: {
                mimeType: frame.mimeType,
                data: frame.base64Data,
              },
            });
          }
        }

        parts.push({ text: userPrompt });

        const alignResponseSchema = {
          type: Type.OBJECT,
          properties: {
            summary: { type: Type.STRING },
            mvHasSingingAudio: { type: Type.BOOLEAN },
            introEndSec: { type: Type.NUMBER },
            outroStartSec: { type: Type.NUMBER },
            lines: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  index: { type: Type.INTEGER },
                  mvTimeSec: { type: Type.NUMBER },
                  songTimeSec: { type: Type.NUMBER },
                  confidence: { type: Type.STRING },
                  cue: { type: Type.STRING },
                },
                required: ['index', 'mvTimeSec', 'songTimeSec', 'confidence', 'cue'],
              },
            },
          },
          required: ['summary', 'mvHasSingingAudio', 'introEndSec', 'outroStartSec', 'lines'],
        };

        const parsedSpec = parseGeminiModelSpec(effectiveModel);
        const resolvedBaseModel = parsedSpec.baseModel;
        modelUsed = resolvedBaseModel;
        const response = await ai.models.generateContent({
          model: resolvedBaseModel,
          contents: { parts },
          config: {
            systemInstruction,
            ...(parsedSpec.thinkingLevel
              ? { thinkingConfig: { thinkingLevel: parsedSpec.thinkingLevel } }
              : {}),
            responseMimeType: 'application/json',
            responseSchema: alignResponseSchema,
          },
        });

        rawText = (response.text ?? '').trim();
        if (!rawText) {
          throw new Error('Gemini 未返回歌词对齐结果');
        }
      } else {
        rawText = await callProviderTextCompletion({
          provider,
          apiKey,
          modelOverride: effectiveModel,
          systemInstruction,
          userPrompt,
          expectJson: true,
          imageFrames: usingVision
            ? sanitizeFrames.map((f) => ({
                label: f.label,
                mimeType: f.mimeType,
                base64Data: f.base64Data,
              }))
            : undefined,
        });
      }

      const parsed = extractJsonFromLlmText<{
        summary?: string;
        mvHasSingingAudio?: boolean;
        introEndSec?: number;
        outroStartSec?: number;
        lines?: Array<{
          index?: number;
          mvTimeSec?: number;
          songTimeSec?: number;
          confidence?: string;
          cue?: string;
        }>;
      }>(rawText);

      const introEndSec = Number(
        Math.max(0, Math.min(safeMvDur * 0.6, Number(parsed.introEndSec) || 0)).toFixed(2)
      );
      const rawOutro = Number(parsed.outroStartSec);
      const outroStartSec = Number(
        Math.max(
          introEndSec,
          Math.min(
            safeMvDur,
            Number.isFinite(rawOutro) && rawOutro > 0 ? rawOutro : safeMvDur
          )
        ).toFixed(2)
      );

      const aiMap = new Map<
        number,
        {
          mvTimeSec: number;
          songTimeSec: number;
          confidence: 'high' | 'medium' | 'low';
          cue: string;
        }
      >();

      if (Array.isArray(parsed.lines)) {
        for (const item of parsed.lines) {
          const idx = Number(item?.index);
          if (!Number.isInteger(idx) || idx < 0 || idx >= cleanLines.length) continue;
          const rawMvT = Number(item?.mvTimeSec);
          const rawSongT = Number(item?.songTimeSec);
          const mvTimeSec = Number.isFinite(rawMvT)
            ? Math.max(0, Math.min(safeMvDur, rawMvT))
            : Math.max(0, Math.min(safeMvDur, (Number.isFinite(rawSongT) ? rawSongT : 0) + introEndSec));
          const songTimeSec = Number.isFinite(rawSongT)
            ? Math.max(0, Math.min(safeSongDur, rawSongT))
            : Math.max(0, Math.min(safeSongDur, mvTimeSec - introEndSec));
          const conf: 'high' | 'medium' | 'low' =
            item?.confidence === 'high' ||
            item?.confidence === 'medium' ||
            item?.confidence === 'low'
              ? item.confidence
              : 'medium';
          aiMap.set(idx, {
            mvTimeSec,
            songTimeSec,
            confidence: conf,
            cue:
              typeof item?.cue === 'string' && item.cue.trim()
                ? item.cue.trim()
                : 'AI 音画自动匹配',
          });
        }
      }

      // Fill any missing indices cleanly by linear interpolation & enforce monotonic non-decreasing timestamps
      const totalN = cleanLines.length;
      const alignedLines = cleanLines.map((line, i) => {
        const hit = aiMap.get(line.index) || aiMap.get(i);
        if (hit) {
          return {
            index: i,
            text: line.text,
            translation: line.translation,
            mvTimeSec: hit.mvTimeSec,
            songTimeSec: hit.songTimeSec,
            confidence: hit.confidence,
            cue: hit.cue,
          };
        }
        // Fallback linear ratio if model missed an index
        const ratio = totalN > 1 ? i / totalN : 0;
        const estSong = Math.max(0, Math.min(safeSongDur - 1, ratio * safeSongDur * 0.92));
        const estMv = Math.max(0, Math.min(safeMvDur - 1, introEndSec + estSong));
        return {
          index: i,
          text: line.text,
          translation: line.translation,
          mvTimeSec: estMv,
          songTimeSec: estSong,
          confidence: 'low' as const,
          cue: '邻近句插值补全',
        };
      });

      for (let i = 0; i < alignedLines.length; i++) {
        if (i > 0) {
          if (alignedLines[i].mvTimeSec < alignedLines[i - 1].mvTimeSec + 0.08) {
            alignedLines[i].mvTimeSec = Math.min(
              safeMvDur,
              alignedLines[i - 1].mvTimeSec + 0.25
            );
          }
          if (alignedLines[i].songTimeSec < alignedLines[i - 1].songTimeSec + 0.08) {
            alignedLines[i].songTimeSec = Math.min(
              safeSongDur,
              alignedLines[i - 1].songTimeSec + 0.25
            );
          }
        }
        alignedLines[i].mvTimeSec = Number(alignedLines[i].mvTimeSec.toFixed(2));
        alignedLines[i].songTimeSec = Number(alignedLines[i].songTimeSec.toFixed(2));
      }

      const formatLrcTag = (sec: number): string => {
        const clamped = Math.max(0, sec);
        const mins = Math.floor(clamped / 60);
        const rem = clamped - mins * 60;
        const secs = Math.floor(rem);
        const cs = Math.min(99, Math.round((rem - secs) * 100));
        return `[${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(cs).padStart(2, '0')}]`;
      };

      const buildLrcText = (mode: 'song' | 'mv') =>
        alignedLines
          .map((l) => {
            const tag = formatLrcTag(mode === 'mv' ? l.mvTimeSec : l.songTimeSec);
            return l.translation ? `${tag}${l.text}\n${tag}${l.translation}` : `${tag}${l.text}`;
          })
          .join('\n');

      res.json({
        providerName,
        modelUsed,
        providerKind: provider.kind,
        usedAudioInput: usingAudio,
        usedVisualFrames: usingVision,
        framesAnalyzedCount: usingVision ? sanitizeFrames.length : 0,
        mvHasSingingAudio:
          typeof parsed.mvHasSingingAudio === 'boolean'
            ? parsed.mvHasSingingAudio
            : hasAudioPayload,
        introEndSec,
        outroStartSec,
        summary:
          parsed.summary ||
          `已由 ${providerName}（${modelUsed}）完成 MV 歌词时间轴自动对轨（共 ${alignedLines.length} 行）。`,
        lines: alignedLines,
        alignedLrcForSong: buildLrcText('song'),
        alignedLrcForMv: buildLrcText('mv'),
      });
    } catch (err) {
      res.status(500).json({
        error: sanitizeErrorMessage(err) || 'AI 看 MV 对齐歌词失败',
      });
    }
  });

  // 9. Custom AI Acoustic-Guided Stem Separation Strategist
  router.post('/tasks/stem-separation-plan', async (req, res) => {
    try {
      const {
        providerId,
        model,
        qualityPreset = 'balanced',
        trackInfo,
        acousticMetrics,
        audioBase64,
        audioMimeType,
      } = req.body || {};

      const resolved = await resolveEffectiveProviderWithKey(
        typeof providerId === 'string' && providerId.trim() ? providerId : undefined
      );
      if (!resolved.ok) {
        res.status(400).json({ error: resolved.error });
        return;
      }

      const { provider, apiKey } = resolved;
      const effectiveModel = (typeof model === 'string' && model.trim()) || provider.model;
      const caps = inferModelCapabilities(provider.kind, effectiveModel);
      const usingRealAudio = Boolean(
        caps.audioInputAnalysis &&
          typeof audioBase64 === 'string' &&
          audioBase64.length > 100 &&
          typeof audioMimeType === 'string' &&
          audioMimeType.startsWith('audio/')
      );

      const safePreset =
        qualityPreset === 'ultra-clean' ||
        qualityPreset === 'preserve-harmony' ||
        qualityPreset === 'balanced'
          ? qualityPreset
          : 'balanced';

      const systemInstruction = `You are LUMINA MUSIC's Senior Acoustic Source-Separation Strategist.
Your role is to analyze a song's acoustic telemetry (stereo width, sub-bass ratio, mid-vocal band ratio, high-frequency air/hi-hat energy, dynamic crest factor, RMS/peak levels), metadata/lyrics, and optional audio sample to compute optimal post-separation spectral refinement parameters for the neural UVR MDX-Net (Voc_FT / Inst_HQ_4) vocal/instrumental splitter.

Target quality preference requested by user: "${safePreset}".
Parameter guidelines & safe ranges:
- subBassCutoffHz (35..140 Hz): Zero-phase Butterworth high-pass cutoff on the Vocal stem (excess low bass returns cleanly to Instrumental via Mix - Vocal conservation). Heavy bass/EDM/rap needs ~82-105Hz; intimate acoustic/ballads need ~58-75Hz.
- bleedSuppression (0.05..0.85): Soft spectral bleed gate during instrumental/quiet gaps. Higher for dense rock/EDM ("ultra-clean" 0.45-0.70); gentler for duets/breathy vocals/harmony preservation ("preserve-harmony" 0.10-0.25).
- centerVocalFocus (0.0..0.50): Subtle Mid/Side focus attenuating wide-panned accompaniment bleed when lead vocal is centered. Keep near 0.0-0.12 if stereo backing vocals/harmonies are desired; 0.22-0.38 for tight lead vocal isolation.
- deEsserStrength (0.0..0.45): High-frequency (>5.5kHz) side/bleed attenuation to prevent hi-hat/cymbal sizzle leaking into vocal stem.
- reverbTailKeep (0.35..0.98): Controls how gently the noise gate releases vocal reverb tails. Keep higher (0.82-0.96) for ballads/ambient; tighter (0.50-0.70) for dry acapella isolation.
- reasoning: Concise Simplified Chinese explanation (<= 70 chars) stating why these parameters suit this specific track.

Return strictly valid JSON:
{
  "qualityPreset": "${safePreset}",
  "subBassCutoffHz": number,
  "bleedSuppression": number,
  "centerVocalFocus": number,
  "deEsserStrength": number,
  "reverbTailKeep": number,
  "reasoning": string
}`;

      const raw = await callProviderTextCompletion({
        provider,
        apiKey,
        modelOverride: effectiveModel,
        systemInstruction,
        userPrompt: JSON.stringify({
          qualityPreset: safePreset,
          hasAudioClip: usingRealAudio,
          trackInfo: trackInfo || {},
          acousticMetrics: acousticMetrics || {},
        }),
        expectJson: true,
        audioInline: usingRealAudio
          ? { mimeType: String(audioMimeType), base64Data: String(audioBase64) }
          : undefined,
      });

      const parsed = extractJsonFromLlmText<Record<string, unknown>>(raw);
      const clampVal = (v: unknown, min: number, max: number, fallback: number) => {
        const n = Number(v);
        if (!Number.isFinite(n)) return fallback;
        return Number(Math.max(min, Math.min(max, n)).toFixed(3));
      };

      const defaultSub =
        safePreset === 'ultra-clean' ? 88 : safePreset === 'preserve-harmony' ? 62 : 78;
      const defaultBleed =
        safePreset === 'ultra-clean' ? 0.52 : safePreset === 'preserve-harmony' ? 0.14 : 0.28;
      const defaultFocus =
        safePreset === 'ultra-clean' ? 0.28 : safePreset === 'preserve-harmony' ? 0.02 : 0.12;
      const defaultDeEss =
        safePreset === 'ultra-clean' ? 0.22 : safePreset === 'preserve-harmony' ? 0.06 : 0.1;
      const defaultReverb =
        safePreset === 'ultra-clean' ? 0.65 : safePreset === 'preserve-harmony' ? 0.94 : 0.82;

      const profile = {
        qualityPreset: safePreset,
        subBassCutoffHz: clampVal(parsed.subBassCutoffHz, 35, 140, defaultSub),
        bleedSuppression: clampVal(parsed.bleedSuppression, 0.05, 0.85, defaultBleed),
        centerVocalFocus: clampVal(parsed.centerVocalFocus, 0, 0.5, defaultFocus),
        deEsserStrength: clampVal(parsed.deEsserStrength, 0, 0.45, defaultDeEss),
        reverbTailKeep: clampVal(parsed.reverbTailKeep, 0.35, 0.98, defaultReverb),
        reasoning:
          typeof parsed.reasoning === 'string' && parsed.reasoning.trim()
            ? parsed.reasoning.trim().slice(0, 180)
            : `已由 ${provider.name} (${effectiveModel}) 根据曲目频谱与立体声特征生成声学优化方案`,
      };

      res.json({
        providerName: provider.name,
        modelUsed: effectiveModel,
        usedAudioInput: usingRealAudio,
        profile,
      });
    } catch (err) {
      res.status(500).json({
        error: sanitizeErrorMessage(err) || 'AI 声学分离策略规划失败',
      });
    }
  });

  return router;
}
