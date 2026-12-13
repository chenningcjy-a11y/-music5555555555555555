import {
  AiProviderConfig,
  AiProviderKind,
  AiVaultBackupPackage,
  DiscoveredModel,
  ModelCapabilities,
  StemServiceConfig,
  StemServiceKind,
} from '../../types/ai';

export const BUILTIN_GEMINI_PROVIDER_ID = '__builtin_gemini__';

export function inferClientModelCapabilities(
  kind: AiProviderKind,
  modelId: string
): ModelCapabilities {
  const m = (modelId || '').toLowerCase();
  if (kind === 'gemini') {
    const isEnsemble = m === '__builtin_auto_ensemble__';
    const isTextOrMultimodal =
      !m.includes('embedding') && !m.includes('tts') && !m.includes('image');
    return {
      textReasoning: isTextOrMultimodal || isEnsemble,
      lyricsProcessing: isTextOrMultimodal || isEnsemble,
      dspPlanning: isTextOrMultimodal || isEnsemble,
      audioInputAnalysis:
        isEnsemble ||
        m.includes('gemini-4') ||
        m.includes('gemini-3') ||
        m.includes('gemini-2.5') ||
        m.includes('transcribe'),
      stemSeparation: false,
      stemSeparationAssist: isTextOrMultimodal || isEnsemble,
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
      note: '支持作为 AI 声学协同分离顾问，结合频谱统计与曲风特征动态优化 MDX-Net 去串音与低频截止参数',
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
        ? '支持文本/音频理解与 AI 声学协同分离策略规划'
        : '支持 AI 声学协同分离策略规划（结合频谱特征优化分离精细度）',
    };
  }
  return {
    textReasoning: true,
    lyricsProcessing: true,
    dspPlanning: true,
    audioInputAnalysis: false,
    stemSeparation: false,
    stemSeparationAssist: true,
    note: '支持 AI 声学协同分离策略规划；如需第三方波形分离节点，可在下方配置自定义 HTTP 分离服务',
  };
}

async function parseApiJson<T>(res: Response, fallbackError: string): Promise<T> {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const text = await res.text();
  const trimmed = text.trim();
  if (
    contentType.includes('text/html') ||
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<!DOCTYPE') ||
    trimmed.startsWith('<html') ||
    trimmed.startsWith('<')
  ) {
    throw new Error('当前为纯静态托管环境，后端 AI 代理接口不可用');
  }
  let parsed: unknown = null;
  try {
    parsed = trimmed ? JSON.parse(trimmed) : null;
  } catch {
    throw new Error(`${fallbackError} (${res.status})`);
  }
  if (!res.ok) {
    const errMsg =
      parsed && typeof parsed === 'object' && 'error' in parsed && typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : '';
    throw new Error(errMsg || `${fallbackError} (${res.status})`);
  }
  return parsed as T;
}

export async function fetchProviders(): Promise<{
  defaultProviderId: string | null;
  builtinPreferredModel?: string;
  providers: AiProviderConfig[];
  builtinGeminiAvailable?: boolean;
  builtinGeminiModels?: string[];
  builtinGeminiReason?: string | null;
  securityMode: string;
}> {
  const res = await fetch('/api/ai/providers', { headers: { Accept: 'application/json' } });
  return parseApiJson(res, '加载 AI 服务配置失败');
}

export async function saveBuiltinPreferredModel(model: string): Promise<string> {
  const res = await fetch('/api/ai/builtin-model', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ model }),
  });
  const json = await parseApiJson<{ ok: boolean; builtinPreferredModel: string }>(
    res,
    '保存内置模型选择失败'
  );
  return json.builtinPreferredModel;
}

export async function exportAiVaultPackage(
  passphrase?: string
): Promise<AiVaultBackupPackage> {
  const res = await fetch('/api/ai/vault-export', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(
      passphrase && passphrase.trim() ? { passphrase: passphrase.trim() } : {}
    ),
  });
  return parseApiJson(res, '打包导出 AI 智能中心数据失败');
}

export async function importAiVaultPackage(params: {
  pkg: Partial<AiVaultBackupPackage>;
  passphrase?: string;
  mode?: 'merge' | 'replace';
}): Promise<{
  ok: boolean;
  providersSynced: number;
  stemServicesSynced: number;
  keysRestored: number;
  encryptedKeysSkipped: boolean;
  builtinPreferredModel: string;
  defaultProviderId: string | null;
  activeStemServiceId: string | null;
}> {
  const res = await fetch('/api/ai/vault-import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      package: params.pkg,
      passphrase: params.passphrase?.trim() || undefined,
      mode: params.mode || 'merge',
    }),
  });
  return parseApiJson(res, '导入还原 AI 智能中心数据失败');
}

export async function saveProvider(payload: {
  id?: string;
  name: string;
  kind: AiProviderKind;
  baseUrl: string;
  model: string;
  availableModels?: string[];
  apiKey?: string;
  enabled?: boolean;
  timeoutMs?: number;
  maxRequestsPerDay?: number;
  customHeadersJson?: string;
  setAsDefault?: boolean;
}): Promise<{ defaultProviderId: string | null; provider: AiProviderConfig }> {
  const res = await fetch('/api/ai/providers', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseApiJson(res, '保存服务商失败');
}

export async function deleteProviderById(id: string): Promise<void> {
  const res = await fetch(`/api/ai/providers/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    await parseApiJson(res, '删除服务商失败');
  }
}

export async function deleteProviderKey(id: string): Promise<AiProviderConfig> {
  const res = await fetch(`/api/ai/providers/${encodeURIComponent(id)}/key`, {
    method: 'DELETE',
    headers: { Accept: 'application/json' },
  });
  const json = await parseApiJson<{ provider: AiProviderConfig }>(res, '删除 API Key 失败');
  return json.provider;
}

export async function setDefaultProviderById(id: string): Promise<void> {
  const res = await fetch(`/api/ai/providers/${encodeURIComponent(id)}/default`, {
    method: 'POST',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    await parseApiJson(res, '切换默认服务商失败');
  }
}

export async function testProviderApi(
  id: string,
  model?: string
): Promise<{
  ok: boolean;
  latencyMs: number;
  error?: string;
  modelsFound?: number;
  provider?: AiProviderConfig;
}> {
  const res = await fetch(`/api/ai/providers/${encodeURIComponent(id)}/test`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      ...(model ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(model ? { body: JSON.stringify({ model }) } : {}),
  });
  return parseApiJson(res, '测试服务连通性失败');
}

export async function fetchProviderModels(id: string): Promise<{
  models: DiscoveredModel[];
  supportsModelListing: boolean;
  message?: string;
}> {
  const res = await fetch(`/api/ai/providers/${encodeURIComponent(id)}/models`, {
    headers: { Accept: 'application/json' },
  });
  return parseApiJson(res, '获取模型列表失败');
}

export async function fetchStemServices(): Promise<{
  activeStemServiceId: string | null;
  services: StemServiceConfig[];
}> {
  const res = await fetch('/api/ai/stem-services', {
    headers: { Accept: 'application/json' },
  });
  return parseApiJson(res, '加载音源分离服务配置失败');
}

export async function saveStemService(payload: {
  id?: string;
  name: string;
  kind: StemServiceKind;
  baseUrl: string;
  endpointPath: string;
  aiProviderId?: string;
  qualityPreset?: 'balanced' | 'ultra-clean' | 'preserve-harmony';
  requestFormat?: 'multipart' | 'json-base64';
  fileFieldName?: string;
  authHeaderName?: string;
  authPrefix?: string;
  customHeadersJson?: string;
  extraParamsJson?: string;
  apiKey?: string;
  clearKey?: boolean;
  enabled?: boolean;
  timeoutMs?: number;
  setActive?: boolean;
}): Promise<{ activeStemServiceId: string | null; service: StemServiceConfig }> {
  const res = await fetch('/api/ai/stem-services', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseApiJson(res, '保存音源分离服务失败');
}

export async function setActiveStemServiceId(serviceId: string | null): Promise<void> {
  const res = await fetch('/api/ai/stem-services/active', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ serviceId }),
  });
  if (!res.ok) {
    await parseApiJson(res, '切换音源分离服务失败');
  }
}

export async function deleteStemServiceById(id: string): Promise<void> {
  const res = await fetch(`/api/ai/stem-services/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    await parseApiJson(res, '删除分离服务失败');
  }
}

export async function testStemServiceById(id: string): Promise<{
  ok: boolean;
  message?: string;
  error?: string;
  service?: StemServiceConfig;
}> {
  const res = await fetch(`/api/ai/stem-services/${encodeURIComponent(id)}/test`, {
    method: 'POST',
    headers: { Accept: 'application/json' },
  });
  return parseApiJson(res, '测试分离服务失败');
}
