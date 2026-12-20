import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CACHE_DIR = path.resolve(__dirname, '../../.cache');
const VAULT_FILE = path.join(CACHE_DIR, 'ai-providers-vault.enc');
const KEY_FILE = path.join(CACHE_DIR, '.vault-key');

export const BUILTIN_GEMINI_PROVIDER_ID = '__builtin_gemini__';

export type AiProviderKind =
  | 'deepseek'
  | 'openai'
  | 'gemini'
  | 'openai-compatible'
  | 'custom';

export type ProviderConnectionStatus = 'untested' | 'connected' | 'error';

export interface StoredAiProvider {
  id: string;
  name: string;
  kind: AiProviderKind;
  baseUrl: string;
  model: string;
  availableModels: string[];
  encryptedApiKey?: string; // AES-256-GCM serialized ciphertext, never returned to client
  maskedKey: string;
  hasKey: boolean;
  enabled: boolean;
  timeoutMs: number;
  maxRequestsPerDay: number; // 0 = unlimited
  requestsToday: number;
  requestsDate: string; // YYYY-MM-DD
  connectionStatus: ProviderConnectionStatus;
  lastError?: string;
  lastCheckedAt?: number;
  lastLatencyMs?: number;
  customHeadersJson?: string;
  createdAt: number;
  updatedAt: number;
}

export interface PublicAiProvider {
  id: string;
  name: string;
  kind: AiProviderKind;
  baseUrl: string;
  model: string;
  availableModels: string[];
  maskedKey: string;
  hasKey: boolean;
  enabled: boolean;
  isDefault: boolean;
  timeoutMs: number;
  maxRequestsPerDay: number;
  requestsToday: number;
  connectionStatus: ProviderConnectionStatus;
  lastError?: string;
  lastCheckedAt?: number;
  lastLatencyMs?: number;
  customHeadersJson?: string;
  createdAt: number;
  updatedAt: number;
}

export type StemServiceKind =
  | 'builtin-mdx'
  | 'custom-ai-hybrid'
  | 'remote-demucs-http'
  | 'none';

export type StemSeparationQuality =
  | 'balanced'
  | 'ultra-clean'
  | 'preserve-harmony';

export interface StoredStemService {
  id: string;
  name: string;
  kind: StemServiceKind;
  baseUrl: string;
  endpointPath: string;
  aiProviderId?: string;
  qualityPreset?: StemSeparationQuality;
  requestFormat?: 'multipart' | 'json-base64';
  fileFieldName?: string;
  authHeaderName?: string;
  authPrefix?: string;
  customHeadersJson?: string;
  extraParamsJson?: string;
  encryptedApiKey?: string;
  maskedKey: string;
  hasKey: boolean;
  enabled: boolean;
  timeoutMs: number;
  connectionStatus: ProviderConnectionStatus;
  lastError?: string;
  lastCheckedAt?: number;
}

export interface PublicStemService {
  id: string;
  name: string;
  kind: StemServiceKind;
  baseUrl: string;
  endpointPath: string;
  aiProviderId?: string;
  qualityPreset?: StemSeparationQuality;
  requestFormat?: 'multipart' | 'json-base64';
  fileFieldName?: string;
  authHeaderName?: string;
  authPrefix?: string;
  customHeadersJson?: string;
  extraParamsJson?: string;
  maskedKey: string;
  hasKey: boolean;
  enabled: boolean;
  isActive: boolean;
  timeoutMs: number;
  connectionStatus: ProviderConnectionStatus;
  lastError?: string;
  lastCheckedAt?: number;
}

interface VaultState {
  version: 1;
  builtinPreferredModel?: string;
  defaultProviderId: string | null;
  providers: StoredAiProvider[];
  activeStemServiceId: string | null;
  stemServices: StoredStemService[];
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

export function maskSecretKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (!trimmed) return '';
  if (trimmed.length <= 8) {
    return `${trimmed.slice(0, 2)}••••`;
  }
  return `${trimmed.slice(0, 4)}••••${trimmed.slice(-4)}`;
}

let cachedMasterKey: Buffer | null = null;
let cachedVault: VaultState | null = null;
let writeQueue: Promise<void> = Promise.resolve();

async function getMasterKey(): Promise<Buffer> {
  if (cachedMasterKey) return cachedMasterKey;
  await fsp.mkdir(CACHE_DIR, { recursive: true });
  try {
    const existing = (await fsp.readFile(KEY_FILE, 'utf8')).trim();
    if (/^[0-9a-f]{64}$/i.test(existing)) {
      cachedMasterKey = Buffer.from(existing, 'hex');
      return cachedMasterKey;
    }
  } catch {
    // Generate new installation-local AES-256 key
  }
  const fresh = crypto.randomBytes(32);
  await fsp.writeFile(KEY_FILE, fresh.toString('hex'), { mode: 0o600 });
  cachedMasterKey = fresh;
  return fresh;
}

async function encryptString(plain: string): Promise<string> {
  if (!plain) return '';
  const key = await getMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
}

async function decryptString(serialized?: string): Promise<string> {
  if (!serialized) return '';
  const parts = serialized.split(':');
  if (parts.length !== 3) return '';
  try {
    const key = await getMasterKey();
    const iv = Buffer.from(parts[0], 'hex');
    const tag = Buffer.from(parts[1], 'hex');
    const data = Buffer.from(parts[2], 'hex');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const dec = Buffer.concat([decipher.update(data), decipher.final()]);
    return dec.toString('utf8');
  } catch {
    return '';
  }
}

function createInitialVaultState(): VaultState {
  const now = Date.now();
  return {
    version: 1,
    builtinPreferredModel: 'gemini-4-hydrogen',
    defaultProviderId: 'provider-deepseek-default',
    providers: [
      {
        id: 'provider-deepseek-default',
        name: 'DeepSeek',
        kind: 'deepseek',
        baseUrl: 'https://api.deepseek.com',
        model: 'deepseek-chat',
        availableModels: ['deepseek-chat', 'deepseek-reasoner'],
        maskedKey: '',
        hasKey: false,
        enabled: true,
        timeoutMs: 30000,
        maxRequestsPerDay: 0,
        requestsToday: 0,
        requestsDate: todayIso(),
        connectionStatus: 'untested',
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'provider-openai-default',
        name: 'OpenAI',
        kind: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o-mini',
        availableModels: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'],
        maskedKey: '',
        hasKey: false,
        enabled: true,
        timeoutMs: 30000,
        maxRequestsPerDay: 0,
        requestsToday: 0,
        requestsDate: todayIso(),
        connectionStatus: 'untested',
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'provider-gemini-default',
        name: 'Google Gemini',
        kind: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com',
        model: 'gemini-4-hydrogen',
        availableModels: [
          'gemini-4-hydrogen',
          'gemini-3.1-flash-lite',
        ],
        maskedKey: '',
        hasKey: false,
        enabled: true,
        timeoutMs: 45000,
        maxRequestsPerDay: 0,
        requestsToday: 0,
        requestsDate: todayIso(),
        connectionStatus: 'untested',
        createdAt: now,
        updatedAt: now,
      },
    ],
    activeStemServiceId: 'stem-builtin-mdx',
    stemServices: [
      {
        id: 'stem-builtin-mdx',
        name: '内置 UVR MDX-Net 引擎 (Voc_FT / Inst_HQ_4)',
        kind: 'builtin-mdx',
        baseUrl: '/api/stems',
        endpointPath: '/separate',
        qualityPreset: 'balanced',
        maskedKey: '',
        hasKey: true,
        enabled: true,
        timeoutMs: 300000,
        connectionStatus: 'connected',
        lastCheckedAt: now,
      },
      {
        id: 'stem-custom-ai-hybrid',
        name: '自定义 AI 声学协同分离 (AI 智能管理中心 + MDX-Net)',
        kind: 'custom-ai-hybrid',
        baseUrl: '/api/stems',
        endpointPath: '/separate',
        aiProviderId: BUILTIN_GEMINI_PROVIDER_ID,
        qualityPreset: 'ultra-clean',
        maskedKey: '',
        hasKey: true,
        enabled: true,
        timeoutMs: 300000,
        connectionStatus: 'connected',
        lastCheckedAt: now,
      },
      {
        id: 'stem-remote-demucs',
        name: '外部 / 自定义 HTTP AI 分离服务 (Demucs / Spleeter)',
        kind: 'remote-demucs-http',
        baseUrl: '',
        endpointPath: '/separate',
        requestFormat: 'multipart',
        fileFieldName: 'file',
        authHeaderName: 'Authorization',
        authPrefix: 'Bearer',
        maskedKey: '',
        hasKey: false,
        enabled: false,
        timeoutMs: 180000,
        connectionStatus: 'untested',
      },
    ],
  };
}

function buildDefaultCustomAiHybridStemService(now = Date.now()): StoredStemService {
  return {
    id: 'stem-custom-ai-hybrid',
    name: '自定义 AI 声学协同分离 (AI 智能管理中心 + MDX-Net)',
    kind: 'custom-ai-hybrid',
    baseUrl: '/api/stems',
    endpointPath: '/separate',
    aiProviderId: BUILTIN_GEMINI_PROVIDER_ID,
    qualityPreset: 'ultra-clean',
    maskedKey: '',
    hasKey: true,
    enabled: true,
    timeoutMs: 300000,
    connectionStatus: 'connected',
    lastCheckedAt: now,
  };
}

async function loadVault(): Promise<VaultState> {
  if (cachedVault) return cachedVault;
  await fsp.mkdir(CACHE_DIR, { recursive: true });
  if (fs.existsSync(VAULT_FILE)) {
    try {
      const payload = await fsp.readFile(VAULT_FILE, 'utf8');
      const plain = await decryptString(payload.trim());
      if (plain) {
        const parsed = JSON.parse(plain) as VaultState;
        if (parsed && Array.isArray(parsed.providers) && Array.isArray(parsed.stemServices)) {
          if (!parsed.stemServices.some((s) => s.kind === 'custom-ai-hybrid')) {
            const builtinIdx = parsed.stemServices.findIndex((s) => s.kind === 'builtin-mdx');
            const hybridEntry = buildDefaultCustomAiHybridStemService();
            if (builtinIdx >= 0) {
              parsed.stemServices.splice(builtinIdx + 1, 0, hybridEntry);
            } else {
              parsed.stemServices.unshift(hybridEntry);
            }
          }
          const builtinService = parsed.stemServices.find((s) => s.id === 'stem-builtin-mdx');
          if (builtinService && builtinService.name.includes('Kim_Vocal_2')) {
            builtinService.name = '内置 UVR MDX-Net 引擎 (Voc_FT / Inst_HQ_4)';
          }
          cachedVault = parsed;
          return cachedVault;
        }
      }
    } catch {
      // Fall through to clean initial state if vault was unreadable
    }
  }
  cachedVault = createInitialVaultState();
  await persistVault(cachedVault);
  return cachedVault;
}

async function persistVault(state: VaultState): Promise<void> {
  cachedVault = state;
  writeQueue = writeQueue.then(async () => {
    const serialized = await encryptString(JSON.stringify(state));
    await fsp.mkdir(CACHE_DIR, { recursive: true });
    const tmpFile = `${VAULT_FILE}.tmp.${process.pid}.${Date.now()}`;
    await fsp.writeFile(tmpFile, serialized, { mode: 0o600 });
    await fsp.rename(tmpFile, VAULT_FILE);
  });
  await writeQueue;
}

function toPublicProvider(
  p: StoredAiProvider,
  defaultId: string | null
): PublicAiProvider {
  const today = todayIso();
  const requestsToday = p.requestsDate === today ? p.requestsToday : 0;
  return {
    id: p.id,
    name: p.name,
    kind: p.kind,
    baseUrl: p.baseUrl,
    model: p.model,
    availableModels: p.availableModels,
    maskedKey: p.maskedKey,
    hasKey: p.hasKey,
    enabled: p.enabled,
    isDefault: p.id === defaultId,
    timeoutMs: p.timeoutMs,
    maxRequestsPerDay: p.maxRequestsPerDay,
    requestsToday,
    connectionStatus: p.connectionStatus,
    lastError: p.lastError,
    lastCheckedAt: p.lastCheckedAt,
    lastLatencyMs: p.lastLatencyMs,
    customHeadersJson: p.customHeadersJson,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}

function toPublicStemService(
  s: StoredStemService,
  activeId: string | null
): PublicStemService {
  return {
    id: s.id,
    name: s.name,
    kind: s.kind,
    baseUrl: s.baseUrl,
    endpointPath: s.endpointPath,
    aiProviderId: s.aiProviderId,
    qualityPreset: s.qualityPreset,
    requestFormat: s.requestFormat,
    fileFieldName: s.fileFieldName,
    authHeaderName: s.authHeaderName,
    authPrefix: s.authPrefix,
    customHeadersJson: s.customHeadersJson,
    extraParamsJson: s.extraParamsJson,
    maskedKey: s.maskedKey,
    hasKey: s.hasKey,
    enabled: s.enabled,
    isActive: s.id === activeId,
    timeoutMs: s.timeoutMs,
    connectionStatus: s.connectionStatus,
    lastError: s.lastError,
    lastCheckedAt: s.lastCheckedAt,
  };
}

export async function listPublicProviders(): Promise<{
  defaultProviderId: string | null;
  builtinPreferredModel: string;
  providers: PublicAiProvider[];
}> {
  const vault = await loadVault();
  return {
    defaultProviderId: vault.defaultProviderId,
    builtinPreferredModel: vault.builtinPreferredModel || 'gemini-4-hydrogen',
    providers: vault.providers.map((p) => toPublicProvider(p, vault.defaultProviderId)),
  };
}

export async function setBuiltinPreferredModel(model: string): Promise<string> {
  const trimmed = model.trim();
  if (!trimmed) {
    throw new Error('模型名称不能为空');
  }
  const vault = await loadVault();
  vault.builtinPreferredModel = trimmed;
  await persistVault(vault);
  return trimmed;
}

export async function getStoredProviderWithKey(providerId?: string): Promise<{
  provider: StoredAiProvider;
  apiKey: string;
} | null> {
  const vault = await loadVault();
  let found: StoredAiProvider | null = null;
  if (providerId) {
    if (providerId === BUILTIN_GEMINI_PROVIDER_ID) return null;
    found = vault.providers.find((p) => p.id === providerId) || null;
  } else {
    if (vault.defaultProviderId === BUILTIN_GEMINI_PROVIDER_ID) {
      return null;
    }
    const def = vault.defaultProviderId
      ? vault.providers.find((p) => p.id === vault.defaultProviderId) || null
      : null;
    found =
      (def && def.enabled && def.hasKey && def.connectionStatus !== 'error'
        ? def
        : null) ||
      vault.providers.find(
        (p) => p.enabled && p.hasKey && p.connectionStatus !== 'error'
      ) ||
      null;
  }
  if (!found) return null;
  const apiKey = await decryptString(found.encryptedApiKey);
  return { provider: found, apiKey };
}

export async function upsertProvider(input: {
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
}): Promise<{ defaultProviderId: string | null; provider: PublicAiProvider }> {
  const vault = await loadVault();
  const now = Date.now();
  const existingIdx = input.id
    ? vault.providers.findIndex((p) => p.id === input.id)
    : -1;

  const trimmedKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  const hasNewKey = trimmedKey.length > 0;

  if (existingIdx >= 0) {
    const prev = vault.providers[existingIdx];
    const nextEncrypted = hasNewKey
      ? await encryptString(trimmedKey)
      : prev.encryptedApiKey;
    const nextMasked = hasNewKey ? maskSecretKey(trimmedKey) : prev.maskedKey;
    const nextHasKey = hasNewKey ? true : prev.hasKey;

    const updated: StoredAiProvider = {
      ...prev,
      name: input.name.trim() || prev.name,
      kind: input.kind,
      baseUrl: input.baseUrl.trim(),
      model: input.model.trim() || prev.model,
      availableModels: Array.isArray(input.availableModels)
        ? input.availableModels
        : prev.availableModels,
      encryptedApiKey: nextEncrypted,
      maskedKey: nextMasked,
      hasKey: nextHasKey,
      enabled: input.enabled ?? prev.enabled,
      timeoutMs: Math.max(3000, Math.min(180000, Number(input.timeoutMs) || prev.timeoutMs)),
      maxRequestsPerDay: Math.max(0, Number(input.maxRequestsPerDay ?? prev.maxRequestsPerDay)),
      customHeadersJson: input.customHeadersJson ?? prev.customHeadersJson,
      connectionStatus: hasNewKey ? 'untested' : prev.connectionStatus,
      lastError: hasNewKey ? undefined : prev.lastError,
      updatedAt: now,
    };
    vault.providers[existingIdx] = updated;
    if (input.setAsDefault) {
      vault.defaultProviderId = updated.id;
    }
    await persistVault(vault);
    return {
      defaultProviderId: vault.defaultProviderId,
      provider: toPublicProvider(updated, vault.defaultProviderId),
    };
  }

  const newId = input.id || `provider-${crypto.randomUUID().slice(0, 8)}`;
  const created: StoredAiProvider = {
    id: newId,
    name: input.name.trim() || '自定义 AI 服务',
    kind: input.kind,
    baseUrl: input.baseUrl.trim(),
    model: input.model.trim(),
    availableModels: Array.isArray(input.availableModels)
      ? input.availableModels
      : input.model.trim()
      ? [input.model.trim()]
      : [],
    encryptedApiKey: hasNewKey ? await encryptString(trimmedKey) : undefined,
    maskedKey: hasNewKey ? maskSecretKey(trimmedKey) : '',
    hasKey: hasNewKey,
    enabled: input.enabled ?? true,
    timeoutMs: Math.max(3000, Math.min(180000, Number(input.timeoutMs) || 30000)),
    maxRequestsPerDay: Math.max(0, Number(input.maxRequestsPerDay) || 0),
    requestsToday: 0,
    requestsDate: todayIso(),
    connectionStatus: 'untested',
    customHeadersJson: input.customHeadersJson,
    createdAt: now,
    updatedAt: now,
  };

  vault.providers.push(created);
  if (input.setAsDefault || !vault.defaultProviderId) {
    vault.defaultProviderId = created.id;
  }
  await persistVault(vault);
  return {
    defaultProviderId: vault.defaultProviderId,
    provider: toPublicProvider(created, vault.defaultProviderId),
  };
}

export async function clearProviderKey(providerId: string): Promise<PublicAiProvider | null> {
  const vault = await loadVault();
  const target = vault.providers.find((p) => p.id === providerId);
  if (!target) return null;
  target.encryptedApiKey = undefined;
  target.maskedKey = '';
  target.hasKey = false;
  target.connectionStatus = 'untested';
  target.lastError = undefined;
  target.updatedAt = Date.now();
  await persistVault(vault);
  return toPublicProvider(target, vault.defaultProviderId);
}

export async function deleteProvider(providerId: string): Promise<boolean> {
  const vault = await loadVault();
  const before = vault.providers.length;
  vault.providers = vault.providers.filter((p) => p.id !== providerId);
  if (vault.providers.length === before) return false;
  if (vault.defaultProviderId === providerId) {
    vault.defaultProviderId = vault.providers[0]?.id ?? null;
  }
  await persistVault(vault);
  return true;
}

export async function setDefaultProvider(providerId: string): Promise<boolean> {
  const vault = await loadVault();
  if (providerId === BUILTIN_GEMINI_PROVIDER_ID) {
    vault.defaultProviderId = providerId;
    await persistVault(vault);
    return true;
  }
  if (!vault.providers.some((p) => p.id === providerId)) return false;
  vault.defaultProviderId = providerId;
  await persistVault(vault);
  return true;
}

export async function recordProviderProbeResult(
  providerId: string,
  result: {
    status: ProviderConnectionStatus;
    error?: string;
    latencyMs?: number;
    availableModels?: string[];
  }
): Promise<PublicAiProvider | null> {
  const vault = await loadVault();
  const target = vault.providers.find((p) => p.id === providerId);
  if (!target) return null;
  target.connectionStatus = result.status;
  target.lastError = result.error;
  target.lastCheckedAt = Date.now();
  if (typeof result.latencyMs === 'number') {
    target.lastLatencyMs = result.latencyMs;
  }
  if (result.availableModels && result.availableModels.length > 0) {
    target.availableModels = result.availableModels;
  }
  target.updatedAt = Date.now();
  await persistVault(vault);
  return toPublicProvider(target, vault.defaultProviderId);
}

export async function checkAndIncrementProviderQuota(
  providerId: string
): Promise<{ allowed: boolean; error?: string }> {
  const vault = await loadVault();
  const target = vault.providers.find((p) => p.id === providerId);
  if (!target) return { allowed: false, error: '未找到指定 AI 服务商' };
  const today = todayIso();
  if (target.requestsDate !== today) {
    target.requestsDate = today;
    target.requestsToday = 0;
  }
  if (
    target.maxRequestsPerDay > 0 &&
    target.requestsToday >= target.maxRequestsPerDay
  ) {
    return {
      allowed: false,
      error: `已达到「${target.name}」设定的每日最大请求限制 (${target.maxRequestsPerDay} 次/日)`,
    };
  }
  target.requestsToday += 1;
  await persistVault(vault);
  return { allowed: true };
}

export async function listPublicStemServices(): Promise<{
  activeStemServiceId: string | null;
  services: PublicStemService[];
}> {
  const vault = await loadVault();
  return {
    activeStemServiceId: vault.activeStemServiceId,
    services: vault.stemServices.map((s) =>
      toPublicStemService(s, vault.activeStemServiceId)
    ),
  };
}

export async function getActiveStemServiceWithKey(): Promise<{
  service: StoredStemService;
  apiKey: string;
} | null> {
  const vault = await loadVault();
  const target = vault.stemServices.find(
    (s) => s.id === vault.activeStemServiceId
  );
  if (!target) return null;
  const apiKey = await decryptString(target.encryptedApiKey);
  return { service: target, apiKey };
}

export async function getStemServiceWithKeyById(serviceId: string): Promise<{
  service: StoredStemService;
  apiKey: string;
} | null> {
  const vault = await loadVault();
  const target = vault.stemServices.find((s) => s.id === serviceId);
  if (!target) return null;
  const apiKey = await decryptString(target.encryptedApiKey);
  return { service: target, apiKey };
}

function normalizeQualityPreset(raw?: string): StemSeparationQuality | undefined {
  if (raw === 'balanced' || raw === 'ultra-clean' || raw === 'preserve-harmony') {
    return raw;
  }
  return undefined;
}

export async function upsertStemService(input: {
  id?: string;
  name: string;
  kind: StemServiceKind;
  baseUrl: string;
  endpointPath: string;
  aiProviderId?: string;
  qualityPreset?: StemSeparationQuality;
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
}): Promise<{ activeStemServiceId: string | null; service: PublicStemService }> {
  const vault = await loadVault();
  const idx = input.id
    ? vault.stemServices.findIndex((s) => s.id === input.id)
    : -1;
  const trimmedKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';
  const hasNewKey = trimmedKey.length > 0;

  if (idx >= 0) {
    const prev = vault.stemServices[idx];
    const effectiveKind =
      prev.id === 'stem-builtin-mdx'
        ? 'builtin-mdx'
        : prev.id === 'stem-custom-ai-hybrid'
        ? 'custom-ai-hybrid'
        : input.kind;
    const isInternalEngine =
      effectiveKind === 'builtin-mdx' || effectiveKind === 'custom-ai-hybrid';

    const nextEncrypted = input.clearKey
      ? undefined
      : hasNewKey
      ? await encryptString(trimmedKey)
      : prev.encryptedApiKey;
    const nextMasked = input.clearKey
      ? ''
      : hasNewKey
      ? maskSecretKey(trimmedKey)
      : prev.maskedKey;
    const nextHasKey = isInternalEngine
      ? true
      : input.clearKey
      ? false
      : hasNewKey
      ? true
      : prev.hasKey;

    const updated: StoredStemService = {
      ...prev,
      name: input.name.trim() || prev.name,
      kind: effectiveKind,
      baseUrl: isInternalEngine ? '/api/stems' : input.baseUrl.trim(),
      endpointPath: isInternalEngine
        ? '/separate'
        : input.endpointPath.trim() || '/separate',
      aiProviderId:
        typeof input.aiProviderId === 'string'
          ? input.aiProviderId.trim() || undefined
          : prev.aiProviderId,
      qualityPreset:
        normalizeQualityPreset(input.qualityPreset) ?? prev.qualityPreset,
      requestFormat:
        input.requestFormat === 'json-base64' || input.requestFormat === 'multipart'
          ? input.requestFormat
          : prev.requestFormat,
      fileFieldName:
        typeof input.fileFieldName === 'string'
          ? input.fileFieldName.trim() || 'file'
          : prev.fileFieldName,
      authHeaderName:
        typeof input.authHeaderName === 'string'
          ? input.authHeaderName.trim() || 'Authorization'
          : prev.authHeaderName,
      authPrefix:
        typeof input.authPrefix === 'string'
          ? input.authPrefix.trim()
          : prev.authPrefix,
      customHeadersJson:
        typeof input.customHeadersJson === 'string'
          ? input.customHeadersJson.trim() || undefined
          : prev.customHeadersJson,
      extraParamsJson:
        typeof input.extraParamsJson === 'string'
          ? input.extraParamsJson.trim() || undefined
          : prev.extraParamsJson,
      encryptedApiKey: nextEncrypted,
      maskedKey: nextMasked,
      hasKey: nextHasKey,
      enabled: input.enabled ?? prev.enabled,
      timeoutMs: Math.max(10000, Math.min(600000, Number(input.timeoutMs) || prev.timeoutMs)),
      connectionStatus: isInternalEngine
        ? 'connected'
        : hasNewKey
        ? 'untested'
        : prev.connectionStatus,
    };
    vault.stemServices[idx] = updated;
    if (input.setActive) {
      vault.activeStemServiceId = updated.id;
    }
    await persistVault(vault);
    return {
      activeStemServiceId: vault.activeStemServiceId,
      service: toPublicStemService(updated, vault.activeStemServiceId),
    };
  }

  const newId = input.id || `stem-${crypto.randomUUID().slice(0, 8)}`;
  const isInternalEngine =
    input.kind === 'builtin-mdx' || input.kind === 'custom-ai-hybrid';
  const created: StoredStemService = {
    id: newId,
    name: input.name.trim() || '自定义音源分离服务',
    kind: input.kind,
    baseUrl: isInternalEngine ? '/api/stems' : input.baseUrl.trim(),
    endpointPath: isInternalEngine
      ? '/separate'
      : input.endpointPath.trim() || '/separate',
    aiProviderId:
      typeof input.aiProviderId === 'string'
        ? input.aiProviderId.trim() || undefined
        : undefined,
    qualityPreset: normalizeQualityPreset(input.qualityPreset) ?? 'balanced',
    requestFormat:
      input.requestFormat === 'json-base64' ? 'json-base64' : 'multipart',
    fileFieldName:
      typeof input.fileFieldName === 'string'
        ? input.fileFieldName.trim() || 'file'
        : 'file',
    authHeaderName:
      typeof input.authHeaderName === 'string'
        ? input.authHeaderName.trim() || 'Authorization'
        : 'Authorization',
    authPrefix:
      typeof input.authPrefix === 'string' ? input.authPrefix.trim() : 'Bearer',
    customHeadersJson:
      typeof input.customHeadersJson === 'string'
        ? input.customHeadersJson.trim() || undefined
        : undefined,
    extraParamsJson:
      typeof input.extraParamsJson === 'string'
        ? input.extraParamsJson.trim() || undefined
        : undefined,
    encryptedApiKey: hasNewKey ? await encryptString(trimmedKey) : undefined,
    maskedKey: hasNewKey ? maskSecretKey(trimmedKey) : '',
    hasKey: isInternalEngine ? true : hasNewKey,
    enabled: input.enabled ?? true,
    timeoutMs: Math.max(10000, Math.min(600000, Number(input.timeoutMs) || 180000)),
    connectionStatus: isInternalEngine ? 'connected' : 'untested',
  };
  vault.stemServices.push(created);
  if (input.setActive) {
    vault.activeStemServiceId = created.id;
  }
  await persistVault(vault);
  return {
    activeStemServiceId: vault.activeStemServiceId,
    service: toPublicStemService(created, vault.activeStemServiceId),
  };
}

export async function setActiveStemService(serviceId: string | null): Promise<boolean> {
  const vault = await loadVault();
  if (serviceId !== null && !vault.stemServices.some((s) => s.id === serviceId)) {
    return false;
  }
  vault.activeStemServiceId = serviceId;
  await persistVault(vault);
  return true;
}

export async function deleteStemService(serviceId: string): Promise<boolean> {
  if (serviceId === 'stem-builtin-mdx' || serviceId === 'stem-custom-ai-hybrid') {
    return false;
  }
  const vault = await loadVault();
  const before = vault.stemServices.length;
  vault.stemServices = vault.stemServices.filter((s) => s.id !== serviceId);
  if (vault.stemServices.length === before) return false;
  if (vault.activeStemServiceId === serviceId) {
    vault.activeStemServiceId = vault.stemServices[0]?.id ?? null;
  }
  await persistVault(vault);
  return true;
}

export async function recordStemServiceProbeResult(
  serviceId: string,
  result: { status: ProviderConnectionStatus; error?: string }
): Promise<PublicStemService | null> {
  const vault = await loadVault();
  const target = vault.stemServices.find((s) => s.id === serviceId);
  if (!target) return null;
  target.connectionStatus = result.status;
  target.lastError = result.error;
  target.lastCheckedAt = Date.now();
  await persistVault(vault);
  return toPublicStemService(target, vault.activeStemServiceId);
}

export interface EncryptedAiKeyEnvelope {
  format: 'lumina-ai-vault-encrypted-v1';
  kdf: 'scrypt';
  alg: 'aes-256-gcm';
  salt: string;
  iv: string;
  tag: string;
  ciphertext: string;
  keyCount: number;
}

export interface AiVaultBackupPackage {
  format: 'lumina-ai-center-package';
  version: 1;
  exportedAt: number;
  builtinPreferredModel: string;
  defaultProviderId: string | null;
  providers: Array<Omit<PublicAiProvider, 'hasKey'>>;
  activeStemServiceId: string | null;
  stemServices: Array<Omit<PublicStemService, 'hasKey'>>;
  encryptedVault?: EncryptedAiKeyEnvelope;
}

function normalizeMatchText(s?: string): string {
  return (s || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function encryptWithPassphrase(plainText: string, passphrase: string): Omit<EncryptedAiKeyEnvelope, 'keyCount'> {
  const salt = crypto.randomBytes(16);
  const derivedKey = crypto.scryptSync(passphrase, salt, 32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', derivedKey, iv);
  const enc = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    format: 'lumina-ai-vault-encrypted-v1',
    kdf: 'scrypt',
    alg: 'aes-256-gcm',
    salt: salt.toString('hex'),
    iv: iv.toString('hex'),
    tag: tag.toString('hex'),
    ciphertext: enc.toString('hex'),
  };
}

function decryptWithPassphrase(envelope: EncryptedAiKeyEnvelope, passphrase: string): string {
  if (
    !envelope ||
    envelope.format !== 'lumina-ai-vault-encrypted-v1' ||
    envelope.kdf !== 'scrypt' ||
    envelope.alg !== 'aes-256-gcm'
  ) {
    throw new Error('不支持的 AI 密钥加密格式');
  }
  const salt = Buffer.from(envelope.salt || '', 'hex');
  const iv = Buffer.from(envelope.iv || '', 'hex');
  const tag = Buffer.from(envelope.tag || '', 'hex');
  const data = Buffer.from(envelope.ciphertext || '', 'hex');
  if (salt.length < 8 || iv.length !== 12 || tag.length !== 16 || data.length === 0) {
    throw new Error('AI 密钥加密数据包结构已损坏');
  }
  const derivedKey = crypto.scryptSync(passphrase, salt, 32);
  const decipher = crypto.createDecipheriv('aes-256-gcm', derivedKey, iv);
  decipher.setAuthTag(tag);
  const dec = Buffer.concat([decipher.update(data), decipher.final()]);
  return dec.toString('utf8');
}

export async function exportAiVaultPackage(passphrase?: string): Promise<AiVaultBackupPackage> {
  const vault = await loadVault();
  const safeProviders = vault.providers.map((p) => {
    const pub = toPublicProvider(p, vault.defaultProviderId);
    const { hasKey: _ignored, ...rest } = pub;
    return rest;
  });
  const safeStemServices = vault.stemServices.map((s) => {
    const pub = toPublicStemService(s, vault.activeStemServiceId);
    const { hasKey: _ignored, ...rest } = pub;
    return rest;
  });

  const cleanPass = typeof passphrase === 'string' ? passphrase.trim() : '';
  let encryptedVault: EncryptedAiKeyEnvelope | undefined;

  if (cleanPass.length > 0) {
    if (cleanPass.length < 4) {
      throw new Error('AI 密钥包加密密码至少需要 4 个字符');
    }
    const providerKeys: Record<string, string> = {};
    for (const p of vault.providers) {
      if (p.encryptedApiKey) {
        const plain = await decryptString(p.encryptedApiKey);
        if (plain) {
          providerKeys[p.id] = plain;
        }
      }
    }
    const stemKeys: Record<string, string> = {};
    for (const s of vault.stemServices) {
      if (s.kind !== 'builtin-mdx' && s.encryptedApiKey) {
        const plain = await decryptString(s.encryptedApiKey);
        if (plain) {
          stemKeys[s.id] = plain;
        }
      }
    }
    const keyCount = Object.keys(providerKeys).length + Object.keys(stemKeys).length;
    const envelopeBody = encryptWithPassphrase(
      JSON.stringify({ providerKeys, stemKeys }),
      cleanPass
    );
    encryptedVault = {
      ...envelopeBody,
      keyCount,
    };
  }

  return {
    format: 'lumina-ai-center-package',
    version: 1,
    exportedAt: Date.now(),
    builtinPreferredModel: vault.builtinPreferredModel || 'gemini-4-hydrogen',
    defaultProviderId: vault.defaultProviderId,
    providers: safeProviders,
    activeStemServiceId: vault.activeStemServiceId,
    stemServices: safeStemServices,
    ...(encryptedVault ? { encryptedVault } : {}),
  };
}

export async function importAiVaultPackage(params: {
  pkg: Partial<AiVaultBackupPackage>;
  passphrase?: string;
  mode?: 'merge' | 'replace';
}): Promise<{
  providersSynced: number;
  stemServicesSynced: number;
  keysRestored: number;
  encryptedKeysSkipped: boolean;
  builtinPreferredModel: string;
  defaultProviderId: string | null;
  activeStemServiceId: string | null;
}> {
  const { pkg, passphrase, mode = 'merge' } = params;
  if (!pkg || typeof pkg !== 'object') {
    throw new Error('无效的 AI 智能中心配置数据包');
  }

  let decryptedProviderKeys: Record<string, string> = {};
  let decryptedStemKeys: Record<string, string> = {};
  let encryptedKeysSkipped = false;

  if (pkg.encryptedVault && pkg.encryptedVault.keyCount > 0) {
    const cleanPass = typeof passphrase === 'string' ? passphrase.trim() : '';
    if (!cleanPass) {
      encryptedKeysSkipped = true;
    } else {
      let plainJson = '';
      try {
        plainJson = decryptWithPassphrase(pkg.encryptedVault, cleanPass);
      } catch {
        throw new Error('AI 密钥保险库解密密码不正确，请核对后重试');
      }
      try {
        const parsed = JSON.parse(plainJson) as {
          providerKeys?: Record<string, string>;
          stemKeys?: Record<string, string>;
        };
        if (parsed.providerKeys && typeof parsed.providerKeys === 'object') {
          decryptedProviderKeys = parsed.providerKeys;
        }
        if (parsed.stemKeys && typeof parsed.stemKeys === 'object') {
          decryptedStemKeys = parsed.stemKeys;
        }
      } catch {
        throw new Error('解密后的 AI 密钥内容格式异常');
      }
    }
  }

  const vault = await loadVault();
  const now = Date.now();
  let providersSynced = 0;
  let stemServicesSynced = 0;
  let keysRestored = 0;

  if (mode === 'replace') {
    vault.providers = [];
    vault.stemServices = vault.stemServices.filter(
      (s) => s.kind === 'builtin-mdx' || s.kind === 'custom-ai-hybrid'
    );
  }

  if (typeof pkg.builtinPreferredModel === 'string' && pkg.builtinPreferredModel.trim()) {
    vault.builtinPreferredModel = pkg.builtinPreferredModel.trim();
  }

  const mappedProviderIds: Record<string, string> = {};
  const incomingProviders = Array.isArray(pkg.providers) ? pkg.providers : [];

  for (const incoming of incomingProviders) {
    if (!incoming || !incoming.id || !incoming.kind || !incoming.baseUrl) continue;
    const rawKey =
      typeof decryptedProviderKeys[incoming.id] === 'string'
        ? decryptedProviderKeys[incoming.id].trim()
        : '';

    const matchIdx = vault.providers.findIndex(
      (ex) =>
        ex.id === incoming.id ||
        (ex.kind === incoming.kind &&
          normalizeMatchText(ex.baseUrl) === normalizeMatchText(incoming.baseUrl))
    );

    if (matchIdx >= 0) {
      const prev = vault.providers[matchIdx];
      const nextEncrypted = rawKey
        ? await encryptString(rawKey)
        : prev.encryptedApiKey;
      const nextMasked = rawKey ? maskSecretKey(rawKey) : prev.maskedKey;
      const nextHasKey = rawKey ? true : prev.hasKey;
      if (rawKey) keysRestored++;

      vault.providers[matchIdx] = {
        ...prev,
        name: (incoming.name || prev.name).trim(),
        kind: incoming.kind,
        baseUrl: incoming.baseUrl.trim(),
        model: (incoming.model || prev.model).trim(),
        availableModels: Array.isArray(incoming.availableModels)
          ? incoming.availableModels
          : prev.availableModels,
        encryptedApiKey: nextEncrypted,
        maskedKey: nextMasked,
        hasKey: nextHasKey,
        enabled: typeof incoming.enabled === 'boolean' ? incoming.enabled : prev.enabled,
        timeoutMs: Math.max(3000, Math.min(180000, Number(incoming.timeoutMs) || prev.timeoutMs)),
        maxRequestsPerDay: Math.max(
          0,
          Number(incoming.maxRequestsPerDay ?? prev.maxRequestsPerDay)
        ),
        customHeadersJson: incoming.customHeadersJson ?? prev.customHeadersJson,
        connectionStatus: rawKey ? 'untested' : prev.connectionStatus,
        updatedAt: now,
      };
      mappedProviderIds[incoming.id] = prev.id;
    } else {
      const encrypted = rawKey ? await encryptString(rawKey) : undefined;
      if (rawKey) keysRestored++;
      const newRec: StoredAiProvider = {
        id: incoming.id,
        name: (incoming.name || 'AI 服务').trim(),
        kind: incoming.kind,
        baseUrl: incoming.baseUrl.trim(),
        model: (incoming.model || '').trim(),
        availableModels: Array.isArray(incoming.availableModels)
          ? incoming.availableModels
          : incoming.model
          ? [incoming.model]
          : [],
        encryptedApiKey: encrypted,
        maskedKey: rawKey ? maskSecretKey(rawKey) : '',
        hasKey: Boolean(rawKey),
        enabled: typeof incoming.enabled === 'boolean' ? incoming.enabled : true,
        timeoutMs: Math.max(3000, Math.min(180000, Number(incoming.timeoutMs) || 30000)),
        maxRequestsPerDay: Math.max(0, Number(incoming.maxRequestsPerDay) || 0),
        requestsToday: 0,
        requestsDate: todayIso(),
        connectionStatus: 'untested',
        customHeadersJson: incoming.customHeadersJson,
        createdAt: incoming.createdAt || now,
        updatedAt: now,
      };
      vault.providers.push(newRec);
      mappedProviderIds[incoming.id] = newRec.id;
    }
    providersSynced++;
  }

  if (pkg.defaultProviderId) {
    if (pkg.defaultProviderId === BUILTIN_GEMINI_PROVIDER_ID) {
      vault.defaultProviderId = BUILTIN_GEMINI_PROVIDER_ID;
    } else if (mappedProviderIds[pkg.defaultProviderId]) {
      vault.defaultProviderId = mappedProviderIds[pkg.defaultProviderId];
    } else if (vault.providers.some((p) => p.id === pkg.defaultProviderId)) {
      vault.defaultProviderId = pkg.defaultProviderId;
    }
  }

  const mappedStemIds: Record<string, string> = {};
  const incomingStems = Array.isArray(pkg.stemServices) ? pkg.stemServices : [];

  for (const incoming of incomingStems) {
    if (!incoming || !incoming.id || !incoming.kind) continue;
    const isIncomingInternal =
      incoming.kind === 'builtin-mdx' || incoming.kind === 'custom-ai-hybrid';
    const rawKey =
      !isIncomingInternal && typeof decryptedStemKeys[incoming.id] === 'string'
        ? decryptedStemKeys[incoming.id].trim()
        : '';

    const matchIdx = vault.stemServices.findIndex(
      (ex) =>
        ex.id === incoming.id ||
        (ex.kind === incoming.kind &&
          normalizeMatchText(ex.baseUrl) === normalizeMatchText(incoming.baseUrl))
    );

    if (matchIdx >= 0) {
      const prev = vault.stemServices[matchIdx];
      const isPrevInternal =
        prev.kind === 'builtin-mdx' || prev.kind === 'custom-ai-hybrid';
      const nextEncrypted = isPrevInternal
        ? undefined
        : rawKey
        ? await encryptString(rawKey)
        : prev.encryptedApiKey;
      const nextMasked = isPrevInternal
        ? ''
        : rawKey
        ? maskSecretKey(rawKey)
        : prev.maskedKey;
      const nextHasKey = isPrevInternal ? true : rawKey ? true : prev.hasKey;
      if (rawKey && !isPrevInternal) keysRestored++;

      vault.stemServices[matchIdx] = {
        ...prev,
        name: (incoming.name || prev.name).trim(),
        kind:
          prev.kind === 'builtin-mdx'
            ? 'builtin-mdx'
            : prev.kind === 'custom-ai-hybrid'
            ? 'custom-ai-hybrid'
            : incoming.kind,
        baseUrl: (incoming.baseUrl ?? prev.baseUrl).trim(),
        endpointPath: (incoming.endpointPath || prev.endpointPath || '/separate').trim(),
        aiProviderId: incoming.aiProviderId ?? prev.aiProviderId,
        qualityPreset:
          normalizeQualityPreset(incoming.qualityPreset) ?? prev.qualityPreset,
        requestFormat: incoming.requestFormat ?? prev.requestFormat,
        fileFieldName: incoming.fileFieldName ?? prev.fileFieldName,
        authHeaderName: incoming.authHeaderName ?? prev.authHeaderName,
        authPrefix: incoming.authPrefix ?? prev.authPrefix,
        customHeadersJson: incoming.customHeadersJson ?? prev.customHeadersJson,
        extraParamsJson: incoming.extraParamsJson ?? prev.extraParamsJson,
        encryptedApiKey: nextEncrypted,
        maskedKey: nextMasked,
        hasKey: nextHasKey,
        enabled: typeof incoming.enabled === 'boolean' ? incoming.enabled : prev.enabled,
        timeoutMs: Math.max(10000, Math.min(600000, Number(incoming.timeoutMs) || prev.timeoutMs)),
      };
      mappedStemIds[incoming.id] = prev.id;
    } else if (incoming.kind !== 'builtin-mdx') {
      const encrypted =
        !isIncomingInternal && rawKey ? await encryptString(rawKey) : undefined;
      if (rawKey && !isIncomingInternal) keysRestored++;
      const newStem: StoredStemService = {
        id: incoming.id,
        name: (incoming.name || '外部音源分离服务').trim(),
        kind: incoming.kind,
        baseUrl: (incoming.baseUrl || '').trim(),
        endpointPath: (incoming.endpointPath || '/separate').trim(),
        aiProviderId: incoming.aiProviderId,
        qualityPreset: normalizeQualityPreset(incoming.qualityPreset),
        requestFormat: incoming.requestFormat,
        fileFieldName: incoming.fileFieldName,
        authHeaderName: incoming.authHeaderName,
        authPrefix: incoming.authPrefix,
        customHeadersJson: incoming.customHeadersJson,
        extraParamsJson: incoming.extraParamsJson,
        encryptedApiKey: encrypted,
        maskedKey: !isIncomingInternal && rawKey ? maskSecretKey(rawKey) : '',
        hasKey: isIncomingInternal ? true : Boolean(rawKey),
        enabled: typeof incoming.enabled === 'boolean' ? incoming.enabled : true,
        timeoutMs: Math.max(10000, Math.min(600000, Number(incoming.timeoutMs) || 180000)),
        connectionStatus: isIncomingInternal ? 'connected' : 'untested',
      };
      vault.stemServices.push(newStem);
      mappedStemIds[incoming.id] = newStem.id;
    }
    stemServicesSynced++;
  }

  if (pkg.activeStemServiceId !== undefined) {
    if (pkg.activeStemServiceId === null) {
      vault.activeStemServiceId = null;
    } else if (mappedStemIds[pkg.activeStemServiceId]) {
      vault.activeStemServiceId = mappedStemIds[pkg.activeStemServiceId];
    } else if (vault.stemServices.some((s) => s.id === pkg.activeStemServiceId)) {
      vault.activeStemServiceId = pkg.activeStemServiceId;
    }
  }

  await persistVault(vault);

  return {
    providersSynced,
    stemServicesSynced,
    keysRestored,
    encryptedKeysSkipped,
    builtinPreferredModel: vault.builtinPreferredModel || 'gemini-4-hydrogen',
    defaultProviderId: vault.defaultProviderId,
    activeStemServiceId: vault.activeStemServiceId,
  };
}
