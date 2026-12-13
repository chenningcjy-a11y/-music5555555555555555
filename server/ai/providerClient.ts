import dns from 'node:dns/promises';
import net from 'node:net';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  type AiProviderKind,
  BUILTIN_GEMINI_PROVIDER_ID,
  checkAndIncrementProviderQuota,
  getStoredProviderWithKey,
  listPublicProviders,
  recordProviderProbeResult,
  type StoredAiProvider,
} from './keyVault.ts';

export const BUILTIN_GEMINI_MODEL_IDS = [
  'gemini-4-hydrogen',
  'gemini-3.1-flash-lite',
  '__builtin_auto_ensemble__',
  'gemini-4-hydrogen::low',
  'gemini-4-hydrogen::medium',
  'gemini-4-hydrogen::high',
  'gemini-4-hydrogen::xhigh',
  'gemini-3.1-flash-lite::minimal',
  'gemini-3.1-flash-lite::low',
  'gemini-3.1-flash-lite::medium',
  'gemini-3.1-flash-lite::high',
];

export function getBuiltinGeminiApiKey(): string {
  return (process.env.GEMINI_API_KEY || process.env.API_KEY || '').trim();
}

export function getBuiltinGeminiMissingReason(): string {
  return '当前运行环境尚未从 Google AI Studio 注入 GEMINI_API_KEY（常见于 GitHub 导入项目或尚未在 AI Studio 的 Settings > Secrets 面板关联密钥）。无需在应用内输入密钥，请在 AI Studio 的 Settings > Secrets 添加或选择 GEMINI_API_KEY 后刷新页面即可直接使用 Gemini 4 Hydrogen 与 Gemini 3.1 Flash Lite。';
}

export function buildVirtualBuiltinGeminiProvider(): StoredAiProvider {
  const now = Date.now();
  return {
    id: BUILTIN_GEMINI_PROVIDER_ID,
    name: '原生态 Google Gemini（内置免密钥）',
    kind: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    model: 'gemini-4-hydrogen',
    availableModels: BUILTIN_GEMINI_MODEL_IDS,
    maskedKey: '内置原生态服务',
    hasKey: true,
    enabled: true,
    timeoutMs: 60000,
    maxRequestsPerDay: 0,
    requestsToday: 0,
    requestsDate: new Date().toISOString().slice(0, 10),
    connectionStatus: 'connected',
    createdAt: now,
    updatedAt: now,
  };
}

export function parseGeminiModelSpec(rawModel: string): {
  baseModel: string;
  thinkingLevel?: ThinkingLevel;
} {
  const trimmed = (rawModel || '').trim();
  if (!trimmed || trimmed === '__builtin_auto_ensemble__') {
    return { baseModel: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.MEDIUM };
  }
  const [rawBase, rawTier] = trimmed.split('::');
  const baseModel = (rawBase || 'gemini-4-hydrogen').trim();
  const lower = baseModel.toLowerCase();

  // Only Gemini 3 and Gemini 4 series models support thinkingConfig.thinkingLevel
  if (!lower.startsWith('gemini-4') && !lower.startsWith('gemini-3')) {
    return { baseModel };
  }

  const isFlashLite = lower.includes('flash-lite');
  const supportsXHigh =
    lower === 'gemini-4-hydrogen' || lower === 'gemini-4-neon';
  const supportsMinimal = isFlashLite || lower.startsWith('gemini-3');

  if (rawTier) {
    const tier = rawTier.trim().toLowerCase();
    if (tier === 'minimal') {
      return {
        baseModel,
        thinkingLevel: supportsMinimal
          ? ThinkingLevel.MINIMAL
          : ThinkingLevel.LOW,
      };
    }
    if (tier === 'low') return { baseModel, thinkingLevel: ThinkingLevel.LOW };
    if (tier === 'medium') {
      return { baseModel, thinkingLevel: ThinkingLevel.MEDIUM };
    }
    if (tier === 'high') return { baseModel, thinkingLevel: ThinkingLevel.HIGH };
    if (tier === 'xhigh') {
      return {
        baseModel,
        thinkingLevel: supportsXHigh ? ThinkingLevel.XHIGH : ThinkingLevel.HIGH,
      };
    }
  }

  return {
    baseModel,
    thinkingLevel: isFlashLite ? ThinkingLevel.MINIMAL : ThinkingLevel.LOW,
  };
}

export async function resolveEffectiveProviderWithKey(
  providerId?: string
): Promise<
  | { ok: true; provider: StoredAiProvider; apiKey: string; isBuiltin: boolean }
  | { ok: false; error: string }
> {
  const trimmedId = typeof providerId === 'string' ? providerId.trim() : '';
  const builtinKey = getBuiltinGeminiApiKey();

  if (trimmedId === BUILTIN_GEMINI_PROVIDER_ID) {
    return {
      ok: true,
      provider: buildVirtualBuiltinGeminiProvider(),
      apiKey: builtinKey,
      isBuiltin: true,
    };
  }

  if (trimmedId) {
    const explicit = await getStoredProviderWithKey(trimmedId);
    if (!explicit) {
      return { ok: false, error: `未找到所选 AI 服务商 (${trimmedId})` };
    }
    if (!explicit.provider.enabled) {
      return {
        ok: false,
        error: `所选 AI 服务商「${explicit.provider.name}」当前处于禁用状态，请先在「API 服务管理」启用。`,
      };
    }
    if (!explicit.apiKey) {
      return {
        ok: false,
        error: `所选 AI 服务商「${explicit.provider.name}」尚未配置 API Key，请前往「API 服务管理」填写您的密钥，或切换为「原生态 Google Gemini」。`,
      };
    }
    return { ok: true, provider: explicit.provider, apiKey: explicit.apiKey, isBuiltin: false };
  }

  // No explicit providerId: honour explicit built-in default if chosen, else working user provider, else native Gemini
  const publicMeta = await listPublicProviders();
  if (publicMeta.defaultProviderId === BUILTIN_GEMINI_PROVIDER_ID) {
    return {
      ok: true,
      provider: buildVirtualBuiltinGeminiProvider(),
      apiKey: builtinKey,
      isBuiltin: true,
    };
  }

  const autoUser = await getStoredProviderWithKey(undefined);
  if (
    autoUser &&
    autoUser.provider.enabled &&
    autoUser.apiKey &&
    autoUser.provider.connectionStatus !== 'error'
  ) {
    return {
      ok: true,
      provider: autoUser.provider,
      apiKey: autoUser.apiKey,
      isBuiltin: false,
    };
  }

  return {
    ok: true,
    provider: buildVirtualBuiltinGeminiProvider(),
    apiKey: builtinKey,
    isBuiltin: true,
  };
}

export interface ModelCapabilities {
  textReasoning: boolean;
  lyricsProcessing: boolean;
  dspPlanning: boolean;
  audioInputAnalysis: boolean;
  stemSeparation: boolean; // Always false for LLM text/multimodal APIs; requires dedicated separation service
  stemSeparationAssist: boolean; // Acoustic-guided adaptive DSP/MDX parameter planning
  note?: string;
}

export interface DiscoveredModel {
  id: string;
  label: string;
  capabilities: ModelCapabilities;
}

const DEPRECATED_GEMINI_IDS = new Set([
  'gemini-1.5-flash',
  'gemini-1.5-pro',
  'gemini-pro',
  'gemini-2.0-flash',
  'gemini-2.0-pro',
  'gemini-2.0-flash-thinking',
]);

export function inferModelCapabilities(
  kind: AiProviderKind,
  modelId: string
): ModelCapabilities {
  const m = (modelId || '').toLowerCase();

  if (kind === 'gemini') {
    const isTextOrMultimodal =
      !m.includes('embedding') && !m.includes('tts') && !m.includes('image');
    return {
      textReasoning: isTextOrMultimodal,
      lyricsProcessing: isTextOrMultimodal,
      dspPlanning: isTextOrMultimodal,
      audioInputAnalysis:
        m.includes('gemini-4') ||
        m.includes('gemini-3') ||
        m.includes('gemini-2.5') ||
        m.includes('transcribe'),
      stemSeparation: false,
      stemSeparationAssist: isTextOrMultimodal,
      note: '支持多模态听音与 AI 声学协同分离策略规划（配合内置 MDX-Net 执行精细分离）',
    };
  }

  if (kind === 'deepseek') {
    return {
      textReasoning: true,
      lyricsProcessing: true,
      dspPlanning: true,
      audioInputAnalysis: false,
      stemSeparation: false,
      stemSeparationAssist: true,
      note: 'DeepSeek 可作为 AI 声学协同分离顾问，结合频谱统计与曲风特征动态优化 MDX-Net 分离与降串音参数',
    };
  }

  if (kind === 'openai' || kind === 'openai-compatible') {
    const supportsAudio = m.includes('audio-preview') || m.includes('gpt-4o-audio');
    return {
      textReasoning: true,
      lyricsProcessing: true,
      dspPlanning: true,
      audioInputAnalysis: supportsAudio,
      stemSeparation: false,
      stemSeparationAssist: true,
      note: supportsAudio
        ? '支持音频输入理解与 AI 声学协同分离策略规划'
        : '支持 AI 声学协同分离策略规划（基于频谱遥测与曲风特征智能优化去串音/低频截止参数）',
    };
  }

  return {
    textReasoning: true,
    lyricsProcessing: true,
    dspPlanning: true,
    audioInputAnalysis: false,
    stemSeparation: false,
    stemSeparationAssist: true,
    note: '支持 AI 声学协同分离策略规划；如需第三方波形分离节点，请在音源分离服务配置外部 HTTP API',
  };
}

function normalizeOpenAiBaseUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return 'https://api.openai.com/v1';
  if (/\/v\d+(?:alpha|beta)?$/i.test(trimmed)) return trimmed;
  if (trimmed.includes('api.deepseek.com')) return trimmed;
  return `${trimmed}/v1`;
}

function parseCustomHeaders(rawJson?: string): Record<string, string> {
  if (!rawJson || !rawJson.trim()) return {};
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (
        typeof v === 'string' &&
        k.toLowerCase() !== 'authorization' &&
        k.toLowerCase() !== 'x-goog-api-key'
      ) {
        clean[k] = v;
      }
    }
    return clean;
  } catch {
    return {};
  }
}

function isPrivateOrRestrictedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a >= 224) return true; // multicast/reserved
  return false;
}

function isPrivateOrRestrictedIp(ip: string): boolean {
  const trimmed = ip.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const version = net.isIP(trimmed);
  if (version === 4) {
    return isPrivateOrRestrictedIpv4(trimmed);
  }
  if (version === 6) {
    if (trimmed === '::' || trimmed === '::1') return true;
    if (trimmed.startsWith('::ffff:')) {
      return isPrivateOrRestrictedIpv4(trimmed.slice(7));
    }
    if (trimmed.startsWith('fe80:') || trimmed.startsWith('fc') || trimmed.startsWith('fd')) {
      return true;
    }
    return false;
  }
  return true;
}

export async function validateExternalHttpUrlAsync(
  rawUrl: string
): Promise<{ ok: true; url: URL } | { ok: false; error: string }> {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    return { ok: false, error: '外部服务 URL 不能为空' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: '外部服务 URL 格式无效，必须以 https:// 或 http:// 开头' };
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { ok: false, error: '仅支持 http:// 或 https:// 协议的外部服务地址' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: '外部服务 URL 不允许内嵌用户名或密码，请改用鉴权头配置' };
  }
  const hostname = parsed.hostname.toLowerCase();
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname === 'metadata.google.internal'
  ) {
    return { ok: false, error: '出于安全限制，不允许访问本机回环或内网保留域名' };
  }
  if (net.isIP(hostname.replace(/^\[|\]$/g, '')) !== 0) {
    if (isPrivateOrRestrictedIp(hostname)) {
      return { ok: false, error: '出于安全限制，不允许访问内网、回环或保留网段 IP 地址' };
    }
    return { ok: true, url: parsed };
  }
  try {
    const records = await dns.lookup(hostname, { all: true, verbatim: true });
    if (!records || records.length === 0) {
      return { ok: false, error: `无法解析外部服务域名: ${hostname}` };
    }
    for (const rec of records) {
      if (isPrivateOrRestrictedIp(rec.address)) {
        return {
          ok: false,
          error: '出于安全限制，目标域名解析到了内网或保留 IP 地址，已拒绝访问',
        };
      }
    }
  } catch {
    return { ok: false, error: `外部服务域名 DNS 解析失败: ${hostname}` };
  }
  return { ok: true, url: parsed };
}

export function sanitizeStemCustomHeaders(rawJson?: string): Record<string, string> {
  if (!rawJson || !rawJson.trim()) return {};
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const blocked = new Set([
      'host',
      'content-length',
      'connection',
      'transfer-encoding',
      'authorization',
      'cookie',
      'set-cookie',
    ]);
    const clean: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v !== 'string') continue;
      const key = k.trim();
      if (!key || !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(key)) continue;
      if (blocked.has(key.toLowerCase())) continue;
      if (/[\r\n]/.test(v)) continue;
      clean[key] = v.trim();
    }
    return clean;
  } catch {
    return {};
  }
}

function buildTimeoutSignal(timeoutMs: number, externalSignal?: AbortSignal): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error(`请求超时 (${Math.round(timeoutMs / 1000)}s)`)),
    Math.max(3000, timeoutMs)
  );
  const onAbort = () => controller.abort(externalSignal?.reason);
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener('abort', onAbort, { once: true });
    }
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onAbort);
    },
  };
}

export function sanitizeErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    // Scrub anything resembling sk-... or AIza... tokens
    const cleaned = err.message
      .replace(/sk-[a-zA-Z0-9_-]{8,}/g, 'sk-***')
      .replace(/AIza[a-zA-Z0-9_-]{8,}/g, 'AIza***');
    if (/API key should be set|Missing API key/i.test(cleaned)) {
      return 'Google Gemini 服务暂未在运行环境注入 GEMINI_API_KEY（无需在应用中手动输入，请在 Google AI Studio 的 Settings > Secrets 中关联或添加 GEMINI_API_KEY）。';
    }
    if (/API_KEY_INVALID|API key not valid/i.test(cleaned)) {
      return 'Google Gemini API 密钥无效，请在 Google AI Studio 的 Settings > Secrets 面板检查或重新选择 GEMINI_API_KEY。';
    }
    if (/PERMISSION_DENIED|\b403\b/i.test(cleaned)) {
      return 'Google Gemini 权限被拒绝 (403)，请在 Google AI Studio 的 Settings > Secrets 面板确认 GEMINI_API_KEY 是否有效且未受限。';
    }
    if (/RESOURCE_EXHAUSTED|\b429\b/i.test(cleaned)) {
      return 'Google Gemini 请求额度暂时达到上限 (429)，可切换为 gemini-3.1-flash-lite 或稍后重试。';
    }
    if (/NOT_FOUND|\b404\b/i.test(cleaned)) {
      return `所请求的 Gemini 模型不可用或不受支持 (404)：${cleaned}`;
    }
    return cleaned;
  }
  return '第三方 AI 接口调用失败';
}

export async function fetchModelsFromProvider(
  providerId: string
): Promise<{
  models: DiscoveredModel[];
  supportsModelListing: boolean;
  message?: string;
}> {
  if (providerId === BUILTIN_GEMINI_PROVIDER_ID) {
    return {
      models: BUILTIN_GEMINI_MODEL_IDS.map((id) => ({
        id,
        label: id,
        capabilities: inferModelCapabilities('gemini', parseGeminiModelSpec(id).baseModel),
      })),
      supportsModelListing: true,
    };
  }

  const resolved = await getStoredProviderWithKey(providerId);
  if (!resolved) {
    throw new Error('未找到对应的 AI 服务商配置');
  }
  const { provider, apiKey } = resolved;
  if (!apiKey) {
    throw new Error(`「${provider.name}」尚未填写 API Key`);
  }

  const { signal, cleanup } = buildTimeoutSignal(Math.min(15000, provider.timeoutMs));

  try {
    if (provider.kind === 'gemini') {
      const base = (provider.baseUrl || 'https://generativelanguage.googleapis.com').replace(
        /\/+$/,
        ''
      );
      const res = await fetch(`${base}/v1beta/models`, {
        method: 'GET',
        headers: {
          'x-goog-api-key': apiKey,
        },
        signal,
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        const msg =
          (errJson as { error?: { message?: string } })?.error?.message ||
          `HTTP ${res.status}`;
        throw new Error(msg);
      }

      const data = (await res.json()) as {
        models?: { name?: string; displayName?: string; supportedGenerationMethods?: string[] }[];
      };

      const rawIds = (data.models || [])
        .filter((m) =>
          (m.supportedGenerationMethods || []).includes('generateContent')
        )
        .map((m) => (m.name || '').replace(/^models\//, ''))
        .filter((id) => id && !DEPRECATED_GEMINI_IDS.has(id));

      // Merge curated active Gemini models supported by @google/genai if not present
      const mergedIds = Array.from(
        new Set([
          'gemini-4-hydrogen',
          'gemini-3.1-flash-lite',
          ...rawIds,
        ])
      );

      const models: DiscoveredModel[] = mergedIds.map((id) => ({
        id,
        label: id,
        capabilities: inferModelCapabilities('gemini', id),
      }));

      await recordProviderProbeResult(provider.id, {
        status: 'connected',
        availableModels: mergedIds,
      });

      return { models, supportsModelListing: true };
    }

    // OpenAI / DeepSeek / OpenAI-compatible / Custom
    const base = normalizeOpenAiBaseUrl(provider.baseUrl);
    const customHeaders = parseCustomHeaders(provider.customHeadersJson);
    const res = await fetch(`${base}/models`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: 'application/json',
        ...customHeaders,
      },
      signal,
    });

    if (!res.ok) {
      if (provider.kind === 'custom' && (res.status === 404 || res.status === 405)) {
        return {
          models: provider.availableModels.map((id) => ({
            id,
            label: id,
            capabilities: inferModelCapabilities(provider.kind, id),
          })),
          supportsModelListing: false,
          message: '该自定义服务未提供 /models 列表接口，请手动输入模型名称',
        };
      }
      const errBody = await res.json().catch(() => ({}));
      const msg =
        (errBody as { error?: { message?: string }; message?: string })?.error?.message ||
        (errBody as { message?: string })?.message ||
        `HTTP ${res.status}`;
      throw new Error(msg);
    }

    const json = (await res.json()) as { data?: { id?: string }[]; models?: { id?: string }[] };
    const list = (json.data || json.models || [])
      .map((item) => item?.id)
      .filter((id): id is string => typeof id === 'string' && id.trim().length > 0);

    const uniqueIds = Array.from(new Set(list));
    if (uniqueIds.length > 0) {
      await recordProviderProbeResult(provider.id, {
        status: 'connected',
        availableModels: uniqueIds,
      });
    }

    return {
      models: uniqueIds.map((id) => ({
        id,
        label: id,
        capabilities: inferModelCapabilities(provider.kind, id),
      })),
      supportsModelListing: uniqueIds.length > 0,
      message:
        uniqueIds.length === 0
          ? '接口未返回模型列表，请手动填写模型名称'
          : undefined,
    };
  } catch (err) {
    const safeMsg = sanitizeErrorMessage(err);
    throw new Error(safeMsg);
  } finally {
    cleanup();
  }
}

export async function testProviderConnection(
  providerId: string,
  modelOverride?: string
): Promise<{
  ok: boolean;
  latencyMs: number;
  error?: string;
  modelsFound?: number;
}> {
  if (providerId === BUILTIN_GEMINI_PROVIDER_ID) {
    const apiKey = getBuiltinGeminiApiKey();
    if (!apiKey) {
      return {
        ok: false,
        latencyMs: 0,
        error: getBuiltinGeminiMissingReason(),
        modelsFound: BUILTIN_GEMINI_MODEL_IDS.length,
      };
    }
    const startedAt = Date.now();
    const targetModel =
      modelOverride && modelOverride.trim() && modelOverride !== '__builtin_auto_ensemble__'
        ? modelOverride.trim()
        : 'gemini-3.1-flash-lite::minimal';
    try {
      const text = await callProviderTextCompletion({
        provider: buildVirtualBuiltinGeminiProvider(),
        apiKey,
        modelOverride: targetModel,
        systemInstruction: 'Reply strictly with OK.',
        userPrompt: 'ping',
        expectJson: false,
      });
      const latencyMs = Date.now() - startedAt;
      if (!text) throw new Error('Gemini 响应为空');
      return {
        ok: true,
        latencyMs,
        modelsFound: BUILTIN_GEMINI_MODEL_IDS.length,
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - startedAt,
        error: sanitizeErrorMessage(err),
      };
    }
  }

  const resolved = await getStoredProviderWithKey(providerId);
  if (!resolved) {
    return { ok: false, latencyMs: 0, error: '未找到服务商配置' };
  }
  const { provider, apiKey } = resolved;
  if (!apiKey) {
    await recordProviderProbeResult(provider.id, {
      status: 'error',
      error: '尚未配置 API Key',
    });
    return { ok: false, latencyMs: 0, error: '尚未填写 API Key' };
  }

  const startedAt = Date.now();
  try {
    // Prefer /models probe; if custom endpoint doesn't support /models, send a minimal ping completion
    try {
      const listRes = await fetchModelsFromProvider(provider.id);
      if (listRes.supportsModelListing) {
        const latencyMs = Date.now() - startedAt;
        await recordProviderProbeResult(provider.id, {
          status: 'connected',
          latencyMs,
          availableModels: listRes.models.map((m) => m.id),
        });
        return {
          ok: true,
          latencyMs,
          modelsFound: listRes.models.length,
        };
      }
    } catch (listErr) {
      if (provider.kind !== 'custom') {
        throw listErr;
      }
    }

    // Minimal completion probe for custom endpoints without /models
    const text = await callProviderTextCompletion({
      provider,
      apiKey,
      modelOverride: provider.model,
      systemInstruction: 'Reply strictly with OK.',
      userPrompt: 'ping',
      expectJson: false,
    });
    const latencyMs = Date.now() - startedAt;
    if (!text) throw new Error('模型返回为空');
    await recordProviderProbeResult(provider.id, {
      status: 'connected',
      latencyMs,
    });
    return { ok: true, latencyMs };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    const safeErr = sanitizeErrorMessage(err);
    await recordProviderProbeResult(provider.id, {
      status: 'error',
      error: safeErr,
      latencyMs,
    });
    return { ok: false, latencyMs, error: safeErr };
  }
}

export async function callProviderTextCompletion(params: {
  provider: StoredAiProvider;
  apiKey: string;
  modelOverride?: string;
  systemInstruction: string;
  userPrompt: string;
  expectJson?: boolean;
  audioInline?: { mimeType: string; base64Data: string };
  imageFrames?: { label: string; mimeType: string; base64Data: string }[];
  signal?: AbortSignal;
}): Promise<string> {
  const {
    provider,
    apiKey,
    modelOverride,
    systemInstruction,
    userPrompt,
    expectJson,
    audioInline,
    imageFrames,
    signal: externalSignal,
  } = params;

  const model = (modelOverride || provider.model || '').trim();
  if (!model) {
    throw new Error(`服务商「${provider.name}」未指定模型名称`);
  }
  if (!provider.enabled) {
    throw new Error(`服务商「${provider.name}」当前处于禁用状态`);
  }
  if (!apiKey) {
    if (provider.id === BUILTIN_GEMINI_PROVIDER_ID) {
      throw new Error(getBuiltinGeminiMissingReason());
    }
    throw new Error(`服务商「${provider.name}」尚未配置 API Key`);
  }

  if (provider.id !== BUILTIN_GEMINI_PROVIDER_ID) {
    const quota = await checkAndIncrementProviderQuota(provider.id);
    if (!quota.allowed) {
      throw new Error(quota.error || '超出每日请求限制');
    }
  }

  const { signal, cleanup } = buildTimeoutSignal(provider.timeoutMs, externalSignal);

  try {
    if (provider.kind === 'gemini') {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const parts: Array<
        | { text: string }
        | { inlineData: { mimeType: string; data: string } }
      > = [];
      if (audioInline) {
        parts.push({
          inlineData: {
            mimeType: audioInline.mimeType,
            data: audioInline.base64Data,
          },
        });
      }
      if (imageFrames && imageFrames.length > 0) {
        for (const frame of imageFrames) {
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

      const { baseModel, thinkingLevel } = parseGeminiModelSpec(model);

      const response = await ai.models.generateContent({
        model: baseModel,
        contents: { parts },
        config: {
          systemInstruction,
          ...(expectJson ? { responseMimeType: 'application/json' } : {}),
          ...(thinkingLevel ? { thinkingConfig: { thinkingLevel } } : {}),
        },
      });

      const out = (response.text ?? '').trim();
      if (!out) throw new Error('Gemini 返回内容为空');
      return out;
    }

    if (audioInline) {
      throw new Error(
        `当前模型「${model}」(${provider.name}) 不支持直接接收原始音频流输入，请切换至支持音频的多模态模型（如 Google Gemini）。`
      );
    }

    // OpenAI / DeepSeek / OpenAI-compatible / Custom
    const base = normalizeOpenAiBaseUrl(provider.baseUrl);
    const customHeaders = parseCustomHeaders(provider.customHeadersJson);
    const endpoint = `${base}/chat/completions`;

    const lowerModel = model.toLowerCase();
    const supportsVision =
      Boolean(imageFrames && imageFrames.length > 0) &&
      (provider.kind === 'openai' ||
        provider.kind === 'openai-compatible' ||
        provider.kind === 'custom') &&
      /gpt-4o|gpt-4\.1|gpt-4-turbo|gpt-5|o3|o4|vision|vl|glm-4v|pixtral|llava|internvl|doubao|omni|multimodal|claude-3|claude-4|claude-sonnet|claude-opus|gemini/i.test(
        lowerModel
      );

    const userContent: unknown = supportsVision
      ? [
          { type: 'text', text: userPrompt },
          ...imageFrames!.flatMap((f) => [
            { type: 'text', text: f.label },
            {
              type: 'image_url',
              image_url: {
                url: `data:${f.mimeType};base64,${f.base64Data}`,
                detail: 'low',
              },
            },
          ]),
        ]
      : userPrompt;

    const body: Record<string, unknown> = {
      model,
      messages: [
        { role: 'system', content: systemInstruction },
        { role: 'user', content: userContent },
      ],
    };

    // DeepSeek reasoner does not always accept response_format json_object on older revisions,
    // so only pass response_format when explicitly safe or let JSON parser strip markdown fences
    if (expectJson && !model.includes('reasoner')) {
      body.response_format = { type: 'json_object' };
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        ...customHeaders,
      },
      body: JSON.stringify(body),
      signal,
    });

    const rawText = await res.text();
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      // keep rawText fallback
    }

    if (!res.ok) {
      const errMsg =
        (parsed?.error as { message?: string })?.message ||
        (parsed?.message as string) ||
        `HTTP ${res.status}: ${rawText.slice(0, 180)}`;
      throw new Error(`[${provider.name} · ${model}] ${errMsg}`);
    }

    const choices = parsed?.choices as
      | Array<{ message?: { content?: string } }>
      | undefined;
    const content = choices?.[0]?.message?.content?.trim();
    if (!content) {
      throw new Error(`${provider.name} 返回了空响应`);
    }
    return content;
  } catch (err) {
    throw new Error(sanitizeErrorMessage(err));
  } finally {
    cleanup();
  }
}

export function extractJsonFromLlmText<T>(raw: string): T {
  const withoutThink = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fenced = withoutThink.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : withoutThink).trim();
  try {
    return JSON.parse(candidate) as T;
  } catch {
    const objStart = candidate.indexOf('{');
    const objEnd = candidate.lastIndexOf('}');
    const arrStart = candidate.indexOf('[');
    const arrEnd = candidate.lastIndexOf(']');
    if (
      arrStart !== -1 &&
      arrEnd > arrStart &&
      (objStart === -1 || arrStart < objStart)
    ) {
      return JSON.parse(candidate.slice(arrStart, arrEnd + 1)) as T;
    }
    if (objStart !== -1 && objEnd > objStart) {
      return JSON.parse(candidate.slice(objStart, objEnd + 1)) as T;
    }
    throw new Error('AI 返回的内容不是有效的 JSON 格式');
  }
}

export { Type };
