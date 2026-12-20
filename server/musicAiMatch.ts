import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
  callProviderTextCompletion,
  extractJsonFromLlmText,
  getBuiltinGeminiApiKey,
  getBuiltinGeminiMissingReason,
  parseGeminiModelSpec,
  resolveEffectiveProviderWithKey,
  sanitizeErrorMessage,
} from './ai/providerClient.ts';
import type { WebMusicSourceId } from './musicWebSearch.ts';

export interface AiMatchCandidateInput {
  id: string;
  source: WebMusicSourceId;
  sourceLabel: string;
  title: string;
  artist: string;
  album: string;
  durationSec?: number;
}

export interface AiMatchQueryGroupInput {
  query: string;
  candidates: AiMatchCandidateInput[];
}

export interface AiMatchQueryDecision {
  query: string;
  canonicalTitle: string;
  canonicalArtist: string;
  bestCandidateId: string;
  perSourceBest: Record<string, string>;
  reason: string;
}

export interface AiMatchBatchResult {
  matches: AiMatchQueryDecision[];
  providerName: string;
  modelUsed: string;
}

const VALID_SOURCES = new Set<string>(['netease', 'joox', 'kuwo', 'kugou', 'audius']);

interface RawLlmMatchItem {
  query?: unknown;
  canonicalTitle?: unknown;
  canonicalArtist?: unknown;
  bestCandidateId?: unknown;
  perSourceBest?: unknown;
  reason?: unknown;
}

function normalizeLlmMatches(
  rawItems: RawLlmMatchItem[],
  groups: AiMatchQueryGroupInput[]
): AiMatchQueryDecision[] {
  const groupByQuery = new Map<string, AiMatchQueryGroupInput>();
  for (const g of groups) {
    groupByQuery.set(g.query.trim().toLowerCase(), g);
  }

  const decisions: AiMatchQueryDecision[] = [];
  const handledQueries = new Set<string>();

  for (const item of rawItems) {
    if (!item || typeof item !== 'object') continue;
    const rawQuery = typeof item.query === 'string' ? item.query.trim() : '';
    const group =
      groupByQuery.get(rawQuery.toLowerCase()) ||
      groups.find((g) => !handledQueries.has(g.query) && rawQuery && g.query.includes(rawQuery));
    if (!group) continue;
    if (handledQueries.has(group.query)) continue;
    handledQueries.add(group.query);

    const validIds = new Set(group.candidates.map((c) => c.id));
    const candidateById = new Map(group.candidates.map((c) => [c.id, c]));

    let bestCandidateId =
      typeof item.bestCandidateId === 'string' && validIds.has(item.bestCandidateId.trim())
        ? item.bestCandidateId.trim()
        : '';

    const perSourceBest: Record<string, string> = {};
    if (Array.isArray(item.perSourceBest)) {
      for (const entry of item.perSourceBest) {
        if (!entry || typeof entry !== 'object') continue;
        const src =
          typeof (entry as { source?: unknown }).source === 'string'
            ? (entry as { source: string }).source.trim()
            : '';
        const cid =
          typeof (entry as { candidateId?: unknown }).candidateId === 'string'
            ? (entry as { candidateId: string }).candidateId.trim()
            : '';
        if (VALID_SOURCES.has(src) && cid && validIds.has(cid)) {
          const cand = candidateById.get(cid);
          if (cand && cand.source === src) {
            perSourceBest[src] = cid;
          }
        }
      }
    } else if (item.perSourceBest && typeof item.perSourceBest === 'object') {
      for (const [src, rawCid] of Object.entries(item.perSourceBest as Record<string, unknown>)) {
        const cid = typeof rawCid === 'string' ? rawCid.trim() : '';
        if (VALID_SOURCES.has(src) && cid && validIds.has(cid)) {
          const cand = candidateById.get(cid);
          if (cand && cand.source === src) {
            perSourceBest[src] = cid;
          }
        }
      }
    }

    if (!bestCandidateId) {
      bestCandidateId =
        perSourceBest.joox ||
        perSourceBest.netease ||
        perSourceBest.kuwo ||
        perSourceBest.kugou ||
        perSourceBest.audius ||
        group.candidates[0]?.id ||
        '';
    }

    if (bestCandidateId) {
      const bestCand = candidateById.get(bestCandidateId);
      if (bestCand && !perSourceBest[bestCand.source]) {
        perSourceBest[bestCand.source] = bestCand.id;
      }
    }

    const bestCandObj = bestCandidateId ? candidateById.get(bestCandidateId) : undefined;
    const canonicalTitle =
      typeof item.canonicalTitle === 'string' && item.canonicalTitle.trim()
        ? item.canonicalTitle.trim()
        : bestCandObj?.title || group.query;
    const canonicalArtist =
      typeof item.canonicalArtist === 'string' && item.canonicalArtist.trim()
        ? item.canonicalArtist.trim()
        : bestCandObj?.artist || '';
    const reason =
      typeof item.reason === 'string' && item.reason.trim()
        ? item.reason.trim().slice(0, 80)
        : canonicalArtist
        ? `优先匹配 ${canonicalArtist} 原唱正版版本`
        : 'AI 已匹配最热门正版版本';

    decisions.push({
      query: group.query,
      canonicalTitle,
      canonicalArtist,
      bestCandidateId,
      perSourceBest,
      reason,
    });
  }

  return decisions;
}

export async function matchBestSongsWithAi(params: {
  groups: AiMatchQueryGroupInput[];
  providerId?: string;
  modelName?: string;
}): Promise<AiMatchBatchResult> {
  const cleanGroups = params.groups
    .filter((g) => g && typeof g.query === 'string' && g.query.trim() && Array.isArray(g.candidates) && g.candidates.length > 0)
    .slice(0, 20)
    .map((g) => ({
      query: g.query.trim(),
      candidates: g.candidates.slice(0, 24),
    }));

  if (cleanGroups.length === 0) {
    return {
      matches: [],
      providerName: 'AI 选曲引擎',
      modelUsed: 'none',
    };
  }

  const resolvedRes = await resolveEffectiveProviderWithKey(params.providerId || undefined);
  if (!resolvedRes.ok) {
    throw new Error(resolvedRes.error);
  }

  const systemInstruction = `You are a global music catalog and chart authority.
For each searched song query and its candidate search results across platforms (joox, netease, kuwo, audius), identify the MOST FAMOUS, ICONIC ORIGINAL ARTIST & DEFINITIVE HIT RECORDING unless the query explicitly names a different artist, cover, or remix.
Examples:
- Query "Drivers License" (without artist) -> MUST pick Olivia Rodrigo's official studio version from album "SOUR", NOT covers, tribute singers, or obscure tracks sharing that name.
- Query "晴天" (without artist) -> MUST pick 周杰伦 (Jay Chou)'s original version from 《叶惠美》.
- Query "Blank Space" -> MUST pick Taylor Swift's original version.
- Query "Shape of You" -> MUST pick Ed Sheeran's original version.
- If the query specifies an artist (e.g. "泡沫 邓紫棋" or "Drivers License Olivia Rodrigo"), match that artist's official studio version.

Selection rules:
1. Strictly reject covers (翻唱/女声版/男声版/Cover), DJ/TikTok remixes, sped-up/slowed-down edits, karaoke/伴奏/instrumental tracks, ringtones (<90s), and unrelated songs unless explicitly requested in the query.
2. For each query, return:
   - "query": exact input query string
   - "canonicalTitle": canonical song title
   - "canonicalArtist": the famous/intended primary artist name
   - "bestCandidateId": the single best candidate "id" overall from that query's candidates (preferring official studio recording with complete full-track metadata; prefer joox/netease/kuwo when identical original versions exist)
   - "perSourceBest": array of { "source": sourceId, "candidateId": id } picking the best matching original track inside EACH platform source present in the candidates
   - "reason": concise Chinese explanation (<= 24 chars), e.g. "匹配 Olivia Rodrigo 原唱正版《SOUR》"
3. Only output exact "id" strings that exist in that query's candidates array.`;

  const compactInput = cleanGroups.map((g) => ({
    query: g.query,
    candidates: g.candidates.map((c) => ({
      id: c.id,
      source: c.source,
      title: c.title,
      artist: c.artist,
      album: c.album,
      durationSec: c.durationSec ?? null,
    })),
  }));

  if (!resolvedRes.isBuiltin) {
    const effectiveModel = (params.modelName || resolvedRes.provider.model || '').trim();
    const userPrompt = `${JSON.stringify({ queries: compactInput })}

Return strictly a valid JSON object matching this exact schema:
{"matches": [{"query": "...", "canonicalTitle": "...", "canonicalArtist": "...", "bestCandidateId": "...", "perSourceBest": [{"source": "joox", "candidateId": "..."}], "reason": "..."}]}`;

    const rawText = await callProviderTextCompletion({
      provider: resolvedRes.provider,
      apiKey: resolvedRes.apiKey,
      modelOverride: effectiveModel,
      systemInstruction,
      userPrompt,
      expectJson: true,
    });

    const parsedJson = extractJsonFromLlmText<unknown>(rawText);
    let rawMatches: RawLlmMatchItem[] = [];
    if (Array.isArray(parsedJson)) {
      rawMatches = parsedJson as RawLlmMatchItem[];
    } else if (parsedJson && typeof parsedJson === 'object') {
      const obj = parsedJson as Record<string, unknown>;
      const arr =
        obj.matches ??
        obj.results ??
        obj.items ??
        Object.values(obj).find((v) => Array.isArray(v));
      if (Array.isArray(arr)) {
        rawMatches = arr as RawLlmMatchItem[];
      }
    }

    return {
      matches: normalizeLlmMatches(rawMatches, cleanGroups),
      providerName: resolvedRes.provider.name,
      modelUsed: effectiveModel,
    };
  }

  const apiKey = getBuiltinGeminiApiKey();
  if (!apiKey) {
    throw new Error(getBuiltinGeminiMissingReason());
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });

  const requestedModel = (params.modelName || '').trim();
  const modelSpec =
    requestedModel && (requestedModel.startsWith('gemini-') || requestedModel === '__builtin_auto_ensemble__')
      ? requestedModel
      : 'gemini-4-hydrogen::low';
  const { baseModel, thinkingLevel } = parseGeminiModelSpec(modelSpec);

  try {
    const response = await ai.models.generateContent({
      model: baseModel,
      contents: JSON.stringify({ queries: compactInput }),
      config: {
        systemInstruction,
        ...(thinkingLevel ? { thinkingConfig: { thinkingLevel } } : {}),
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            matches: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  query: { type: Type.STRING },
                  canonicalTitle: { type: Type.STRING },
                  canonicalArtist: { type: Type.STRING },
                  bestCandidateId: { type: Type.STRING },
                  perSourceBest: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        source: { type: Type.STRING },
                        candidateId: { type: Type.STRING },
                      },
                      required: ['source', 'candidateId'],
                    },
                  },
                  reason: { type: Type.STRING },
                },
                required: [
                  'query',
                  'canonicalTitle',
                  'canonicalArtist',
                  'bestCandidateId',
                  'perSourceBest',
                  'reason',
                ],
              },
            },
          },
          required: ['matches'],
        },
      },
    });

    const jsonText = (response.text ?? '{}').trim();
    const parsed = JSON.parse(jsonText) as { matches?: RawLlmMatchItem[] };
    const rawMatches = Array.isArray(parsed.matches) ? parsed.matches : [];

    return {
      matches: normalizeLlmMatches(rawMatches, cleanGroups),
      providerName: '原生态 Google Gemini',
      modelUsed: baseModel,
    };
  } catch (err) {
    throw new Error(sanitizeErrorMessage(err));
  }
}
