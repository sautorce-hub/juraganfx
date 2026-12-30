import { GoogleGenAI, Schema, Type } from '@google/genai';
import { and, desc, eq, gte, lte, ne } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  aiAnalysisRecords,
  aiUsageLogs,
  appSettings,
  economicEvents,
  marketInstruments,
  tradingSignals,
} from '../../db/schema.ts';
import { getUserEffectiveTier } from './gamification.ts';
import { computeIndicatorSnapshot, IndicatorSnapshot } from './indicators.ts';
import { LedgerError } from './ledger.ts';
import { getStoredCandles, SupportedTimeframe } from './ohlcvProvider.ts';
import { getSignalLessonsPromptContext } from './aiSignalLearning.ts';

const RISK_DISCLOSURE_ID =
  'Catatan Kepatuhan: Analisis ini bersifat edukasi dan informasional semata (AI-assisted / rule-based), bukan nasihat keuangan atau jaminan profit. Perdagangan Forex & CFD mengandung risiko kerugian tinggi.';
const RISK_DISCLOSURE_EN =
  'Risk Disclosure: This analysis is for educational and informational purposes only (AI-assisted / rule-based), not personal financial advice or a profit guarantee. Forex & CFD trading carries substantial risk of loss.';

const DEFAULT_GEMINI_MODEL = 'gemini-flash-lite-latest';
const DEFAULT_GEMINI_FALLBACK_MODELS: readonly string[] = ['gemini-3.1-flash-lite'];
const DEPRECATED_GEMINI_MODEL_REGEX = /^(?:models\/)?(?:gemini-(?:1\.5|2\.0)(?:-[a-z0-9._-]+)?|gemini-pro)$/i;
const DEFAULT_OPENAI_MODEL = 'gpt-4o-mini';
const UPSTAGE_BASE_URL = 'https://api.upstage.ai/v1';
const YOU_COM_BASE_URL = 'https://api.you.com/v1';
const YOU_COM_GLM_MODEL = 'glm-5.3';
const DEFAULT_YOU_COM_TIMEOUT_MS = 45_000;
const UPSTAGE_FALLBACK_MODEL = 'solar-pro-4';
const DEFAULT_UPSTAGE_TIMEOUT_MS = 55_000;
const MAX_GEMINI_COOLDOWN_MS = 300_000;
const COOLDOWN_LOG_THROTTLE_MS = 30_000;

export function resolveUpstageTimeoutMs(): number {
  const raw = Number(process.env.UPSTAGE_TIMEOUT_MS || process.env.UPSTAGE_REQUEST_TIMEOUT_MS || '');
  if (Number.isFinite(raw) && raw > 0) {
    if (process.env.NODE_ENV === 'test') {
      return Math.round(raw);
    }
    return Math.min(60_000, Math.max(45_000, Math.round(raw)));
  }
  return DEFAULT_UPSTAGE_TIMEOUT_MS;
}

export type AiExecutionStatus =
  | 'success'
  | 'missing_api_key'
  | 'provider_error'
  | 'rate_limited'
  | 'timeout'
  | 'disabled'
  | 'no_market_data';

export function redactSecrets(input: string): string {
  if (!input) return '';
  let sanitized = input
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_API_KEY]')
    .replace(/sk-[0-9A-Za-z_-]{16,}/g, '[REDACTED_API_KEY]')
    .replace(/up_[0-9A-Za-z_-]{16,}/g, '[REDACTED_API_KEY]')
    .replace(/postgres(?:ql)?:\/\/[^\s'"]+/gi, '[REDACTED_DATABASE_URL]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED_TOKEN]')
    .replace(/(x-goog-api-key\s*[:=]\s*)[^\s'",}]+/gi, '$1[REDACTED_API_KEY]')
    .replace(/([?&](?:api_?key|key|token|secret)=)[^&\s]+/gi, '$1[REDACTED]');

  const envSecrets = [
    process.env.GEMINI_API_KEY,
    process.env.OPENAI_API_KEY,
    process.env.UPSTAGE_API_KEY,
    process.env.YDC_API_KEY,
    process.env.MARKET_DATA_API_KEY,
    process.env.DATABASE_URL,
  ];
  for (const secret of envSecrets) {
    const trimmed = secret?.trim();
    if (trimmed && trimmed.length >= 8) {
      sanitized = sanitized.split(trimmed).join('[REDACTED_SECRET]');
    }
  }
  return sanitized.slice(0, 400);
}

export function logPipelineEvent(
  level: 'info' | 'warn' | 'error',
  payload: {
    endpoint: string;
    status: string;
    marketDataCount?: number;
    eventsCount?: number;
    newsCount?: number;
    aiProvider?: string;
    aiModel?: string;
    aiKeyPresent?: boolean;
    aiStatus?: string;
    httpStatus?: number | null;
    timeoutMs?: number | null;
    fallbackReason?: string | null;
    latencyMs?: number;
    errorMessage?: string | null;
  }
) {
  const safePayload = {
    ts: new Date().toISOString(),
    component: 'juraganfx_ai_news',
    endpoint: payload.endpoint,
    status: payload.status,
    marketDataCount: payload.marketDataCount ?? 0,
    eventsCount: payload.eventsCount ?? 0,
    newsCount: payload.newsCount ?? 0,
    aiProvider: payload.aiProvider ?? 'none',
    aiModel: payload.aiModel ?? 'none',
    aiKeyPresent: Boolean(payload.aiKeyPresent),
    aiStatus: payload.aiStatus ?? 'unknown',
    ...(payload.httpStatus !== undefined ? { httpStatus: payload.httpStatus } : {}),
    ...(payload.timeoutMs !== undefined ? { timeoutMs: payload.timeoutMs } : {}),
    ...(payload.fallbackReason !== undefined
      ? { fallbackReason: payload.fallbackReason ? redactSecrets(payload.fallbackReason) : null }
      : {}),
    latencyMs: payload.latencyMs ?? 0,
    errorMessage: payload.errorMessage ? redactSecrets(payload.errorMessage) : null,
  };
  const line = JSON.stringify(safePayload);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else if (process.env.NODE_ENV !== 'test') {
    console.info(line);
  }
}

function normalizeGeminiModelId(rawModel: string | undefined): string | null {
  const trimmed = rawModel?.trim().replace(/^models\//i, '');
  if (!trimmed || DEPRECATED_GEMINI_MODEL_REGEX.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function normalizeModelForProvider(provider: string, rawModel: string | undefined): string {
  const trimmed = rawModel?.trim();
  if (provider === 'openai') {
    return trimmed || DEFAULT_OPENAI_MODEL;
  }
  return normalizeGeminiModelId(trimmed) || DEFAULT_GEMINI_MODEL;
}

export function resolveGeminiFallbackModels(primaryModel: string, rawFallbackOverride?: string): string[] {
  const raw =
    rawFallbackOverride?.trim() ||
    process.env.GEMINI_FALLBACK_MODELS?.trim() ||
    process.env.AI_GEMINI_FALLBACK_MODELS?.trim() ||
    process.env.AI_FALLBACK_MODELS?.trim() ||
    '';
  const trimmed = raw.trim();
  if (/^(none|off|disabled)$/i.test(trimmed)) {
    return [];
  }
  const sourceList = trimmed
    ? trimmed.split(',')
    : [...DEFAULT_GEMINI_FALLBACK_MODELS];

  const seen = new Set<string>([primaryModel]);
  const out: string[] = [];
  for (const candidate of sourceList) {
    const normalized = normalizeGeminiModelId(candidate);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

export async function getAiRuntimeConfig() {
  const rows = await db.select().from(appSettings);
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const envEnabled = process.env.ENABLE_AI_ANALYSIS !== 'false';
  const settingEnabled = map.get('enable_ai_analysis') !== 'false';
  const defaultMode = (
    process.env.AI_DEFAULT_MODE ||
    map.get('ai_default_mode') ||
    'auto'
  )
    .trim()
    .toLowerCase();

  const provider = (
    map.get('ai_provider') ||
    process.env.AI_PROVIDER ||
    process.env.AI_DEFAULT_PROVIDER ||
    'gemini'
  )
    .trim()
    .toLowerCase();

  const rawModel =
    map.get('ai_model') ||
    process.env.AI_MODEL ||
    process.env.AI_DEFAULT_MODEL ||
    undefined;
  const model = normalizeModelForProvider(provider, rawModel);
  const rawFallback =
    process.env.GEMINI_FALLBACK_MODELS?.trim() ||
    process.env.AI_GEMINI_FALLBACK_MODELS?.trim() ||
    process.env.AI_FALLBACK_MODELS?.trim() ||
    map.get('ai_fallback_models')?.trim() ||
    undefined;
  const fallbackModels = provider === 'gemini' ? resolveGeminiFallbackModels(model, rawFallback) : [];
  const modelChain = provider === 'gemini' ? [model, ...fallbackModels] : [model];
  const dailyLimit = Math.max(1, Number(map.get('ai_daily_limit_per_user') || 10));

  const hasGeminiKey = Boolean(process.env.GEMINI_API_KEY?.trim());
  const hasOpenAiKey = Boolean(process.env.OPENAI_API_KEY?.trim());
  const hasUpstageKey = Boolean(process.env.UPSTAGE_API_KEY?.trim());
  const keyPresentForProvider =
    provider === 'gemini' ? hasGeminiKey : provider === 'openai' ? hasOpenAiKey : false;

  const modeDisabled = defaultMode === 'deterministic' || defaultMode === 'rule_based' || defaultMode === 'off';

  return {
    enabled: envEnabled && settingEnabled && !modeDisabled,
    defaultMode,
    provider,
    model,
    fallbackModels,
    modelChain,
    dailyLimit,
    hasGeminiKey,
    hasOpenAiKey,
    hasUpstageKey,
    keyPresentForProvider,
  };
}

async function checkUserAiQuota(userId: number | null, dailyLimit: number): Promise<{
  allowed: boolean;
  used: number;
  limit: number;
}> {
  if (!userId) return { allowed: true, used: 0, limit: dailyLimit };
  // Quota days run on WIB (UTC+7), the user's day, not UTC: a UTC
  // boundary at 07:00 WIB otherwise splits one Jakarta day in two.
  const wibNow = new Date(Date.now() + 7 * 3600 * 1000);
  const startOfDay = new Date(
    Date.UTC(wibNow.getUTCFullYear(), wibNow.getUTCMonth(), wibNow.getUTCDate()) - 7 * 3600 * 1000
  );
  const logs = await db
    .select()
    .from(aiUsageLogs)
    .where(
      and(
        eq(aiUsageLogs.userId, userId),
        eq(aiUsageLogs.status, 'success'),
        gte(aiUsageLogs.createdAt, startOfDay)
      )
    );
  return {
    allowed: logs.length < dailyLimit,
    used: logs.length,
    limit: dailyLimit,
  };
}

function parseJsonFromLlmText(rawText: string): Record<string, unknown> {
  const cleaned = rawText
    .trim()
    .replace(/^```json\s*/i, '')
    .replace(/^```\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  const parsed = JSON.parse(cleaned || '{}') as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('AI provider returned non-object JSON payload');
  }
  return parsed as Record<string, unknown>;
}

async function verifyAiAccessAndQuota(
  userId: number | null,
  scope: string,
  cfg: Awaited<ReturnType<typeof getAiRuntimeConfig>>
) {
  let effectiveDailyLimit = cfg.dailyLimit;
  let isVipSuperAdmin = false;

  if (userId !== null) {
    const eff = await getUserEffectiveTier(db, userId);
    isVipSuperAdmin = Boolean(eff.isVipSuperAdmin);
    if (eff.rank === 0 && !isVipSuperAdmin) {
      throw new LedgerError(
        'Membership Juragan FX aktif diperlukan untuk menggunakan fitur analisis AI.',
        403
      );
    }
    if (eff.aiDailyQuota > 0) {
      effectiveDailyLimit = eff.aiDailyQuota;
    }
  }

  if (!cfg.enabled) {
    return;
  }

  const quota = isVipSuperAdmin
    ? { allowed: true, used: 0, limit: 999999 }
    : await checkUserAiQuota(userId, effectiveDailyLimit);
  if (!quota.allowed) {
    await db.insert(aiUsageLogs).values({
      userId,
      scope,
      provider: cfg.provider,
      model: cfg.model,
      status: 'rate_limited',
      errorMessage: `Daily AI analysis quota reached (${quota.used}/${quota.limit})`,
    });
    throw Object.assign(
      new LedgerError(
        `Kuota harian analisis AI (${quota.limit}/hari) untuk tier membership Anda telah tercapai. Upgrade tier untuk kuota lebih besar.`,
        429
      ),
      { rateLimited: true, quotaUsed: quota.used, quotaLimit: quota.limit }
    );
  }
}

interface StructuredLlmResult {
  ok: boolean;
  provider: string;
  model: string;
  configuredProvider: string;
  configuredModel: string;
  keyPresent: boolean;
  aiStatus: AiExecutionStatus;
  latencyMs: number;
  data?: Record<string, unknown>;
  error?: string;
}

const inFlightLlmRequests = new Map<string, Promise<StructuredLlmResult>>();
const llmResponseCache = new Map<string, { expiresAt: number; result: StructuredLlmResult }>();
const LLM_CACHE_TTL_MS = 5 * 60 * 1000;

interface ModelRateLimitState {
  cooldownUntilMs: number;
  consecutive429: number;
  lastMessage: string;
}

const geminiModelRateLimits = new Map<string, ModelRateLimitState>();
let lastConfiguredGeminiChain: string[] = [DEFAULT_GEMINI_MODEL, ...DEFAULT_GEMINI_FALLBACK_MODELS];
let lastGlobalCooldownLogAtMs = 0;

function isModelInCooldown(model: string, nowMs = Date.now()): {
  inCooldown: boolean;
  retryAfterMs: number;
  state: ModelRateLimitState | undefined;
} {
  const state = geminiModelRateLimits.get(model);
  if (state && nowMs < state.cooldownUntilMs) {
    return { inCooldown: true, retryAfterMs: state.cooldownUntilMs - nowMs, state };
  }
  return { inCooldown: false, retryAfterMs: 0, state };
}

function recordGeminiModel429(model: string, retryAfterMs: number | null): {
  cooldownMs: number;
  retrySec: number;
  consecutive429: number;
  message: string;
} {
  const prev = geminiModelRateLimits.get(model);
  const consecutive429 = (prev?.consecutive429 ?? 0) + 1;
  const baseCooldownMs = Math.min(180_000, 20_000 * Math.pow(2, consecutive429 - 1));
  const cooldownMs =
    retryAfterMs && retryAfterMs > 0
      ? Math.min(MAX_GEMINI_COOLDOWN_MS, Math.max(baseCooldownMs, retryAfterMs))
      : baseCooldownMs;
  const retrySec = Math.max(1, Math.ceil(cooldownMs / 1000));
  const message = `Batas permintaan Gemini AI (${model}) tercapai (HTTP 429). Cooldown otomatis ${retrySec} detik (backoff #${consecutive429}).`;
  geminiModelRateLimits.set(model, {
    cooldownUntilMs: Date.now() + cooldownMs,
    consecutive429,
    lastMessage: message,
  });
  return { cooldownMs, retrySec, consecutive429, message };
}

function clearGeminiModelCooldown(model: string) {
  geminiModelRateLimits.delete(model);
}

export function getAiRateLimitStatus(modelChain?: string[]): {
  isRateLimited: boolean;
  cooldownUntil: string | null;
  retryAfterSeconds: number;
  consecutive429: number;
  message: string | null;
} {
  const chain = modelChain && modelChain.length > 0 ? modelChain : lastConfiguredGeminiChain;
  const now = Date.now();
  const activeStates = chain
    .map((m) => ({ model: m, state: geminiModelRateLimits.get(m) }))
    .filter((item): item is { model: string; state: ModelRateLimitState } =>
      Boolean(item.state && now < item.state.cooldownUntilMs)
    );

  const allLimited = chain.length > 0 && activeStates.length === chain.length;
  if (!allLimited) {
    return {
      isRateLimited: false,
      cooldownUntil: null,
      retryAfterSeconds: 0,
      consecutive429: 0,
      message: null,
    };
  }

  const earliestRecoveryMs = Math.min(...activeStates.map((s) => s.state.cooldownUntilMs));
  const retryAfterSeconds = Math.max(1, Math.ceil((earliestRecoveryMs - now) / 1000));
  const maxConsecutive429 = Math.max(...activeStates.map((s) => s.state.consecutive429));
  const modelsList = activeStates.map((s) => s.model).join(', ');
  return {
    isRateLimited: true,
    cooldownUntil: new Date(earliestRecoveryMs).toISOString(),
    retryAfterSeconds,
    consecutive429: maxConsecutive429,
    message: `Seluruh model Gemini (${modelsList}) mencapai batas permintaan (HTTP 429). Cooldown otomatis tersisa ${retryAfterSeconds} detik.`,
  };
}

export function resetAiRateLimitStateForTests() {
  geminiModelRateLimits.clear();
  lastConfiguredGeminiChain = [
    DEFAULT_GEMINI_MODEL,
    ...resolveGeminiFallbackModels(DEFAULT_GEMINI_MODEL),
  ];
  lastGlobalCooldownLogAtMs = 0;
  llmResponseCache.clear();
  inFlightLlmRequests.clear();
}

type GeminiErrorKind =
  | 'rate_limit'
  | 'auth_invalid'
  | 'invalid_model'
  | 'bad_request'
  | 'timeout'
  | 'provider_error';

function parseRetryAfterHeaderValue(headerVal: string | null | undefined): number | null {
  if (!headerVal) return null;
  const trimmed = headerVal.trim();
  const numericSec = Number(trimmed);
  if (Number.isFinite(numericSec) && numericSec > 0) {
    return Math.min(MAX_GEMINI_COOLDOWN_MS, Math.round(numericSec * 1000));
  }
  const parsedDateMs = Date.parse(trimmed);
  if (Number.isFinite(parsedDateMs) && parsedDateMs > Date.now()) {
    return Math.min(MAX_GEMINI_COOLDOWN_MS, parsedDateMs - Date.now());
  }
  return null;
}

function parseRetryAfterMs(err: unknown, rawMsg: string, capturedHeader?: string | null): number | null {
  const fromCaptured = parseRetryAfterHeaderValue(capturedHeader);
  if (fromCaptured !== null) {
    return fromCaptured;
  }

  const anyErr = err as {
    retryAfterMs?: number;
    response?: { headers?: { get?: (name: string) => string | null } };
    headers?: { get?: (name: string) => string | null } | Record<string, string | undefined>;
  } | null;

  if (typeof anyErr?.retryAfterMs === 'number' && Number.isFinite(anyErr.retryAfterMs) && anyErr.retryAfterMs > 0) {
    return Math.min(MAX_GEMINI_COOLDOWN_MS, Math.round(anyErr.retryAfterMs));
  }

  const headerVal: string | null | undefined =
    anyErr?.response?.headers?.get?.('retry-after') ??
    (typeof (anyErr?.headers as { get?: (name: string) => string | null } | undefined)?.get === 'function'
      ? (anyErr?.headers as { get: (name: string) => string | null }).get('retry-after')
      : (anyErr?.headers as Record<string, string | undefined> | undefined)?.['retry-after']);

  const fromErrHeader = parseRetryAfterHeaderValue(headerVal);
  if (fromErrHeader !== null) {
    return fromErrHeader;
  }

  const retryDelayMatch = rawMsg.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/i);
  if (retryDelayMatch) {
    return Math.min(MAX_GEMINI_COOLDOWN_MS, Math.round(Number(retryDelayMatch[1]) * 1000));
  }
  const secMatch = rawMsg.match(/retry\s*(?:after|in)?\s*(\d+(?:\.\d+)?)\s*(?:s|sec|seconds)/i);
  if (secMatch) {
    return Math.min(MAX_GEMINI_COOLDOWN_MS, Math.round(Number(secMatch[1]) * 1000));
  }
  const msMatch = rawMsg.match(/retry\s*(?:after|in)?\s*(\d+)\s*ms/i);
  if (msMatch) {
    return Math.min(MAX_GEMINI_COOLDOWN_MS, Number(msMatch[1]));
  }
  return null;
}

function classifyGeminiError(err: unknown, capturedRetryAfterHeader?: string | null): {
  kind: GeminiErrorKind;
  httpStatus: number | null;
  retryAfterMs: number | null;
  message: string;
} {
  const anyErr = err as {
    status?: number;
    statusCode?: number;
    code?: number | string;
    message?: string;
    error?: { code?: number; status?: string };
  } | null;
  const rawMsg = err instanceof Error ? err.message : String(err || 'AI error');
  const directStatus = Number(anyErr?.status ?? anyErr?.statusCode ?? anyErr?.error?.code ?? anyErr?.code ?? NaN);
  const msgStatusMatch =
    rawMsg.match(/"code"\s*:\s*(\d{3})/) ||
    rawMsg.match(/\bstatus[:\s]+(\d{3})\b/i) ||
    rawMsg.match(/\bHTTP\s+(\d{3})\b/i);
  const parsedStatus =
    Number.isFinite(directStatus) && directStatus >= 400 && directStatus < 600
      ? directStatus
      : msgStatusMatch
      ? Number(msgStatusMatch[1])
      : null;

  const isAuthError =
    parsedStatus === 401 ||
    parsedStatus === 403 ||
    /API_KEY_INVALID|API key not valid|invalid api key|PERMISSION_DENIED|UNAUTHENTICATED|unauthorized/i.test(rawMsg);
  if (isAuthError) {
    return { kind: 'auth_invalid', httpStatus: parsedStatus ?? 401, retryAfterMs: null, message: rawMsg };
  }

  const is429 =
    parsedStatus === 429 ||
    /\b429\b|RESOURCE_EXHAUSTED|too many requests|quota exceeded|rate.?limit/i.test(rawMsg);
  if (is429) {
    return {
      kind: 'rate_limit',
      httpStatus: 429,
      retryAfterMs: parseRetryAfterMs(err, rawMsg, capturedRetryAfterHeader),
      message: rawMsg,
    };
  }

  const isInvalidModel =
    parsedStatus === 404 ||
    /NOT_FOUND|is not found for API version|model.*not found|not supported for generateContent/i.test(rawMsg);
  if (isInvalidModel) {
    return { kind: 'invalid_model', httpStatus: parsedStatus ?? 404, retryAfterMs: null, message: rawMsg };
  }

  const isBadRequest =
    parsedStatus === 400 ||
    /INVALID_ARGUMENT|FAILED_PRECONDITION|malformed/i.test(rawMsg);
  if (isBadRequest) {
    return { kind: 'bad_request', httpStatus: parsedStatus ?? 400, retryAfterMs: null, message: rawMsg };
  }

  if (/timeout|timed out|aborted/i.test(rawMsg)) {
    return { kind: 'timeout', httpStatus: parsedStatus, retryAfterMs: null, message: rawMsg };
  }

  return { kind: 'provider_error', httpStatus: parsedStatus, retryAfterMs: null, message: rawMsg };
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isEligibleForUpstageFallback(classified: {
  kind: GeminiErrorKind;
  httpStatus: number | null;
  message: string;
}): boolean {
  if (classified.kind === 'rate_limit') return true;
  if (
    classified.kind === 'provider_error' &&
    (classified.httpStatus === 503 || /\b503\b|service.?unavailable|\bUNAVAILABLE\b/i.test(classified.message))
  ) {
    return true;
  }
  return false;
}

function formatSchemaKeysHint(schema?: Schema): string {
  if (!schema || !schema.properties) return '';
  const keys = Object.keys(schema.properties);
  const req = Array.isArray(schema.required) ? schema.required : keys;
  return `\n\nRespond ONLY with a valid JSON object including keys: ${req.join(', ')}.`;
}

async function executeUpstageFetchWithTimeout(params: {
  apiKey: string;
  payload: Record<string, unknown>;
  timeoutMs: number;
  emptyErrorMessage: string;
}): Promise<{ httpStatus: number; content: string; upstageLatencyMs: number }> {
  const attemptStart = Date.now();
  const controller = new AbortController();
  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
  let didTimeout = false;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutHandle = setTimeout(() => {
      didTimeout = true;
      const timeoutErr = new Error(
        `Upstage ${UPSTAGE_FALLBACK_MODEL} timed out after ${params.timeoutMs}ms`
      ) as Error & { name: string; isUpstageTimeout?: boolean };
      timeoutErr.name = 'TimeoutError';
      timeoutErr.isUpstageTimeout = true;
      controller.abort(timeoutErr);
      reject(timeoutErr);
    }, params.timeoutMs);
  });

  const runFetch = async () => {
    const res = await fetch(`${UPSTAGE_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${params.apiKey}`,
      },
      body: JSON.stringify(params.payload),
      signal: controller.signal,
    });

    const httpStatus = res.status;
    if (!res.ok) {
      let bodyText = '';
      try {
        bodyText = await res.text();
      } catch {
        // ignore body read error
      }
      const errObj = new Error(
        `Upstage HTTP ${httpStatus}${bodyText ? `: ${bodyText.slice(0, 200)}` : ''}`
      ) as Error & { statusCode?: number };
      errObj.statusCode = httpStatus;
      throw errObj;
    }

    const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const content = json.choices?.[0]?.message?.content || '';
    if (!content.trim()) {
      const emptyErr = new Error(params.emptyErrorMessage) as Error & { statusCode?: number };
      emptyErr.statusCode = httpStatus;
      throw emptyErr;
    }

    return {
      httpStatus,
      content,
      upstageLatencyMs: Date.now() - attemptStart,
    };
  };

  try {
    return await Promise.race([runFetch(), timeoutPromise]);
  } catch (err) {
    const anyErr = err as { name?: string; isUpstageTimeout?: boolean; statusCode?: number } | null;
    const elapsedMs = Date.now() - attemptStart;
    if (
      didTimeout ||
      anyErr?.isUpstageTimeout ||
      anyErr?.name === 'TimeoutError' ||
      anyErr?.name === 'AbortError'
    ) {
      const timeoutErr = new Error(
        `Upstage ${UPSTAGE_FALLBACK_MODEL} timed out after ${params.timeoutMs}ms (upstageElapsed=${elapsedMs}ms)`
      ) as Error & { isUpstageTimeout?: boolean; elapsedMs?: number };
      timeoutErr.isUpstageTimeout = true;
      timeoutErr.elapsedMs = elapsedMs;
      throw timeoutErr;
    }
    throw err;
  } finally {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }
  }
}

async function invokeUpstageStructuredFallback(params: {
  userId: number | null;
  scope: string;
  systemPrompt: string;
  userPrompt: string;
  responseSchema?: Schema;
  configuredModel: string;
  configuredProvider?: string;
  startMs: number;
  fallbackReason: string;
  originalAiStatus: 'rate_limited' | 'provider_error';
  originalError: string;
}): Promise<StructuredLlmResult> {
  const upstageKey = process.env.UPSTAGE_API_KEY?.trim();
  if (!upstageKey) {
    return {
      ok: false,
      provider: 'rule_based',
      model: 'deterministic',
      configuredProvider: params.configuredProvider ?? 'gemini',
      configuredModel: params.configuredModel,
      keyPresent: true,
      aiStatus: params.originalAiStatus,
      latencyMs: Date.now() - params.startMs,
      error: params.originalError,
    };
  }

  const upstageTimeoutMs = resolveUpstageTimeoutMs();
  logPipelineEvent('warn', {
    endpoint: params.scope,
    status: 'fallback_switch',
    aiProvider: 'upstage',
    aiModel: UPSTAGE_FALLBACK_MODEL,
    aiKeyPresent: true,
    aiStatus: params.originalAiStatus,
    httpStatus: null,
    timeoutMs: upstageTimeoutMs,
    fallbackReason: params.fallbackReason,
    latencyMs: Date.now() - params.startMs,
    errorMessage: `Switching to Upstage ${UPSTAGE_FALLBACK_MODEL} (${params.fallbackReason}, timeout=${upstageTimeoutMs}ms)`,
  });

  const upstageAttemptStart = Date.now();
  try {
    const fetched = await executeUpstageFetchWithTimeout({
      apiKey: upstageKey,
      timeoutMs: upstageTimeoutMs,
      emptyErrorMessage: 'Upstage mengembalikan respons kosong',
      payload: {
        model: UPSTAGE_FALLBACK_MODEL,
        temperature: 0.2,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content: `${params.systemPrompt}${formatSchemaKeysHint(params.responseSchema)}`,
          },
          { role: 'user', content: `INPUT DATA:\n${params.userPrompt}` },
        ],
      },
    });

    const parsed = parseJsonFromLlmText(fetched.content);
    const totalLatencyMs = Date.now() - params.startMs;

    await db.insert(aiUsageLogs).values({
      userId: params.userId,
      scope: params.scope,
      provider: 'upstage',
      model: UPSTAGE_FALLBACK_MODEL,
      status: 'success',
      latencyMs: fetched.upstageLatencyMs,
    });

    logPipelineEvent('info', {
      endpoint: params.scope,
      status: 'fallback_success',
      aiProvider: 'upstage',
      aiModel: UPSTAGE_FALLBACK_MODEL,
      aiKeyPresent: true,
      aiStatus: 'success',
      httpStatus: fetched.httpStatus,
      timeoutMs: upstageTimeoutMs,
      fallbackReason: params.fallbackReason,
      latencyMs: totalLatencyMs,
      errorMessage: null,
    });

    return {
      ok: true,
      provider: 'upstage',
      model: UPSTAGE_FALLBACK_MODEL,
      configuredProvider: 'gemini',
      configuredModel: params.configuredModel || DEFAULT_GEMINI_MODEL,
      keyPresent: true,
      aiStatus: 'success',
      latencyMs: totalLatencyMs,
      data: parsed,
    };
  } catch (err) {
    const anyErr = err as { statusCode?: number; status?: number; isUpstageTimeout?: boolean } | null;
    const rawMsg = err instanceof Error ? err.message : 'Upstage fallback failed';
    const safeMsg = redactSecrets(rawMsg);
    const httpStatus = Number.isFinite(Number(anyErr?.statusCode ?? anyErr?.status))
      ? Number(anyErr?.statusCode ?? anyErr?.status)
      : null;
    const isTimeout = Boolean(anyErr?.isUpstageTimeout) || /timeout|timed out|aborted/i.test(safeMsg);
    const isRateLimited = httpStatus === 429 || /\b429\b|quota|rate.?limit/i.test(safeMsg);
    const failureStatus: AiExecutionStatus = isTimeout
      ? 'timeout'
      : isRateLimited
      ? 'rate_limited'
      : 'provider_error';
    const upstageLatencyMs = Date.now() - upstageAttemptStart;
    const totalLatencyMs = Date.now() - params.startMs;

    await db.insert(aiUsageLogs).values({
      userId: params.userId,
      scope: params.scope,
      provider: 'upstage',
      model: UPSTAGE_FALLBACK_MODEL,
      status: isTimeout ? 'timeout' : isRateLimited ? 'rate_limited' : 'error',
      latencyMs: upstageLatencyMs,
      errorMessage: safeMsg,
    });

    logPipelineEvent('warn', {
      endpoint: params.scope,
      status: isTimeout ? 'timeout' : isRateLimited ? 'rate_limited' : 'error',
      aiProvider: 'upstage',
      aiModel: UPSTAGE_FALLBACK_MODEL,
      aiKeyPresent: true,
      aiStatus: failureStatus,
      httpStatus,
      timeoutMs: upstageTimeoutMs,
      fallbackReason: isTimeout
        ? `${params.fallbackReason}_upstage_timeout`
        : `${params.fallbackReason}_upstage_failed`,
      latencyMs: totalLatencyMs,
      errorMessage: isTimeout
        ? `Upstage ${UPSTAGE_FALLBACK_MODEL} timed out (timeout=${upstageTimeoutMs}ms, upstageElapsed=${upstageLatencyMs}ms, totalElapsed=${totalLatencyMs}ms): ${safeMsg}`
        : `Upstage ${UPSTAGE_FALLBACK_MODEL} failed (HTTP ${httpStatus ?? 'N/A'}, timeout=${upstageTimeoutMs}ms, upstageElapsed=${upstageLatencyMs}ms): ${safeMsg}`,
    });

    return {
      ok: false,
      provider: 'rule_based',
      model: 'deterministic',
      configuredProvider: 'gemini',
      configuredModel: params.configuredModel,
      keyPresent: true,
      aiStatus: isTimeout
        ? 'timeout'
        : isRateLimited || params.originalAiStatus === 'rate_limited'
        ? 'rate_limited'
        : 'provider_error',
      latencyMs: totalLatencyMs,
      error: `${redactSecrets(params.originalError)} | Upstage fallback failed: ${safeMsg}`,
    };
  }
}

async function invokeStructuredLlm(params: {
  userId: number | null;
  scope: string;
  systemPrompt: string;
  userPrompt: string;
  preCheckedAccess?: boolean;
  responseSchema?: Schema;
  dedupeKey?: string;
  bypassCache?: boolean;
}): Promise<StructuredLlmResult> {
  const cfg = await getAiRuntimeConfig();
  if (!params.preCheckedAccess) {
    await verifyAiAccessAndQuota(params.userId, params.scope, cfg);
  }

  if (params.dedupeKey && !params.bypassCache) {
    const cached = llmResponseCache.get(params.dedupeKey);
    if (cached && Date.now() < cached.expiresAt) {
      return { ...cached.result, latencyMs: 0 };
    }
    if (cached) llmResponseCache.delete(params.dedupeKey);
  }

  if (params.dedupeKey && inFlightLlmRequests.has(params.dedupeKey)) {
    return inFlightLlmRequests.get(params.dedupeKey)!;
  }

  const runCall = async (): Promise<StructuredLlmResult> => {
    if (!cfg.enabled) {
      const reason =
        cfg.defaultMode === 'deterministic' || cfg.defaultMode === 'rule_based'
          ? `Mode AI dikonfigurasi ke ${cfg.defaultMode} via AI_DEFAULT_MODE`
          : 'Analisis AI dinonaktifkan via konfigurasi server (ENABLE_AI_ANALYSIS=false)';
      await db.insert(aiUsageLogs).values({
        userId: params.userId,
        scope: params.scope,
        provider: 'rule_based',
        model: 'deterministic',
        status: 'fallback',
        errorMessage: reason,
      });
      return {
        ok: false,
        provider: 'rule_based',
        model: 'deterministic',
        configuredProvider: cfg.provider,
        configuredModel: cfg.model,
        keyPresent: cfg.keyPresentForProvider,
        aiStatus: 'disabled' as AiExecutionStatus,
        latencyMs: 0,
        error: reason,
      };
    }

    const startMs = Date.now();
    const timeoutMs = Math.max(4000, Number(process.env.AI_REQUEST_TIMEOUT_MS || 20000));

    if (cfg.provider === 'gemini') {
      if (!cfg.hasGeminiKey) {
        const msg = 'API key Gemini (GEMINI_API_KEY) belum dikonfigurasi di server.';
        await db.insert(aiUsageLogs).values({
          userId: params.userId,
          scope: params.scope,
          provider: 'rule_based',
          model: 'deterministic',
          status: 'fallback',
          errorMessage: msg,
        });
        return {
          ok: false,
          provider: 'rule_based',
          model: 'deterministic',
          configuredProvider: cfg.provider,
          configuredModel: cfg.model,
          keyPresent: false,
          aiStatus: 'missing_api_key' as AiExecutionStatus,
          latencyMs: 0,
          error: msg,
        };
      }

      const modelChain = cfg.modelChain.length > 0 ? cfg.modelChain : [cfg.model || DEFAULT_GEMINI_MODEL];
      lastConfiguredGeminiChain = modelChain;

      const nowMs = Date.now();
      const availableModels = modelChain.filter((m) => !isModelInCooldown(m, nowMs).inCooldown);
      if (availableModels.length === 0) {
        const rlStatus = getAiRateLimitStatus(modelChain);
        if (nowMs - lastGlobalCooldownLogAtMs >= COOLDOWN_LOG_THROTTLE_MS) {
          lastGlobalCooldownLogAtMs = nowMs;
          logPipelineEvent('warn', {
            endpoint: params.scope,
            status: 'cooldown_short_circuit',
            aiProvider: 'gemini',
            aiModel: modelChain.join(','),
            aiKeyPresent: true,
            aiStatus: 'rate_limited',
            httpStatus: 429,
            fallbackReason: 'all_models_in_cooldown',
            latencyMs: 0,
            errorMessage: rlStatus.message,
          });
        }
        const cooldownMsg =
          rlStatus.message ||
          `Seluruh model Gemini mencapai batas permintaan (HTTP 429). Cooldown otomatis tersisa ${rlStatus.retryAfterSeconds} detik.`;
        if (cfg.hasUpstageKey) {
          const upstageRes = await invokeUpstageStructuredFallback({
            userId: params.userId,
            scope: params.scope,
            systemPrompt: params.systemPrompt,
            userPrompt: params.userPrompt,
            responseSchema: params.responseSchema,
            configuredModel: cfg.model || DEFAULT_GEMINI_MODEL,
            startMs,
            fallbackReason: 'all_gemini_models_in_cooldown',
            originalAiStatus: 'rate_limited',
            originalError: cooldownMsg,
          });
          if (upstageRes.ok && params.dedupeKey) {
            llmResponseCache.set(params.dedupeKey, {
              expiresAt: Date.now() + LLM_CACHE_TTL_MS,
              result: upstageRes,
            });
          }
          return upstageRes;
        }
        return {
          ok: false,
          provider: 'rule_based',
          model: 'deterministic',
          configuredProvider: 'gemini',
          configuredModel: cfg.model,
          keyPresent: true,
          aiStatus: 'rate_limited',
          latencyMs: 0,
          error: cooldownMsg,
        };
      }

      let capturedRetryAfterHeader: string | null = null;
      const ai = new GoogleGenAI({
        apiKey: process.env.GEMINI_API_KEY!.trim(),
        httpOptions: {
          headers: { 'User-Agent': 'aistudio-build' },
          fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
            const res = await fetch(input, init);
            if (res.status === 429) {
              capturedRetryAfterHeader = res.headers?.get?.('retry-after') ?? null;
            }
            return res;
          }) as typeof fetch,
        },
      });

      const maxAttempts = 2;
      let lastRateLimitMessage = '';

      for (let mIdx = 0; mIdx < availableModels.length; mIdx++) {
        const currentModel = availableModels[mIdx];
        const hasNextModel = mIdx < availableModels.length - 1;
        let modelAttemptStartMs = Date.now();
        let lastErr: unknown = null;
        let lastRetryAfterHeader: string | null = null;
        let rateLimitedOnCurrentModel = false;

        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          capturedRetryAfterHeader = null;
          try {
            const response = await Promise.race([
              ai.models.generateContent({
                model: currentModel,
                contents: `INPUT DATA:\n${params.userPrompt}`,
                config: {
                  systemInstruction: params.systemPrompt,
                  responseMimeType: 'application/json',
                  ...(params.responseSchema ? { responseSchema: params.responseSchema } : {}),
                },
              }),
              new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error(`AI provider request timed out after ${timeoutMs}ms`)), timeoutMs)
              ),
            ]);

            const rawText = response.text || '';
            if (!rawText.trim()) {
              throw new Error('Gemini mengembalikan respons kosong');
            }
            const parsed = parseJsonFromLlmText(rawText);
            const latencyMs = Date.now() - startMs;

            clearGeminiModelCooldown(currentModel);

            await db.insert(aiUsageLogs).values({
              userId: params.userId,
              scope: params.scope,
              provider: 'gemini',
              model: currentModel,
              status: 'success',
              latencyMs,
            });

            logPipelineEvent('info', {
              endpoint: params.scope,
              status: currentModel !== cfg.model ? 'fallback_success' : 'ok',
              aiProvider: 'gemini',
              aiModel: currentModel,
              aiKeyPresent: true,
              aiStatus: 'success',
              httpStatus: 200,
              fallbackReason:
                currentModel !== cfg.model ? `primary_${cfg.model}_rate_limited_or_unavailable` : null,
              latencyMs,
              errorMessage:
                currentModel !== cfg.model
                  ? `Fallback succeeded using ${currentModel} (primary ${cfg.model} unavailable/rate-limited)`
                  : null,
            });

            const successRes: StructuredLlmResult = {
              ok: true,
              provider: 'gemini',
              model: currentModel,
              configuredProvider: 'gemini',
              configuredModel: cfg.model || DEFAULT_GEMINI_MODEL,
              keyPresent: true,
              aiStatus: 'success',
              latencyMs,
              data: parsed,
            };
            if (params.dedupeKey) {
              llmResponseCache.set(params.dedupeKey, {
                expiresAt: Date.now() + LLM_CACHE_TTL_MS,
                result: successRes,
              });
            }
            return successRes;
          } catch (err) {
            lastErr = err;
            lastRetryAfterHeader = capturedRetryAfterHeader;
            const classified = classifyGeminiError(err, capturedRetryAfterHeader);
            if (classified.kind === 'rate_limit') {
              const shouldRetrySameModel =
                attempt < maxAttempts &&
                (classified.retryAfterMs === null || classified.retryAfterMs <= 5000);
              if (shouldRetrySameModel) {
                const backoffMs =
                  process.env.NODE_ENV === 'test'
                    ? Math.min(80, classified.retryAfterMs ?? 30)
                    : classified.retryAfterMs !== null
                    ? Math.min(5000, classified.retryAfterMs)
                    : 800 * attempt + Math.floor(Math.random() * 250);
                await sleepMs(backoffMs);
                continue;
              }
              rateLimitedOnCurrentModel = true;
              break;
            }
            // Non-rate-limit error: do NOT retry or switch models
            break;
          }
        }

        const classified = classifyGeminiError(lastErr, lastRetryAfterHeader);
        const safeMsg = redactSecrets(classified.message);
        const attemptLatencyMs = Date.now() - modelAttemptStartMs;
        const totalLatencyMs = Date.now() - startMs;

        if (rateLimitedOnCurrentModel || classified.kind === 'rate_limit') {
          const rl = recordGeminiModel429(currentModel, classified.retryAfterMs);
          lastRateLimitMessage = rl.message;
          await db.insert(aiUsageLogs).values({
            userId: params.userId,
            scope: params.scope,
            provider: 'gemini',
            model: currentModel,
            status: 'rate_limited',
            latencyMs: attemptLatencyMs,
            errorMessage: safeMsg,
          });
          logPipelineEvent('warn', {
            endpoint: params.scope,
            status: hasNextModel ? 'fallback_switch' : 'rate_limited',
            aiProvider: 'gemini',
            aiModel: currentModel,
            aiKeyPresent: true,
            aiStatus: 'rate_limited',
            httpStatus: 429,
            fallbackReason: hasNextModel ? 'http_429_rate_limit' : 'all_models_rate_limited',
            latencyMs: attemptLatencyMs,
            errorMessage: hasNextModel
              ? `HTTP 429 on ${currentModel}; switching to fallback ${availableModels[mIdx + 1]}`
              : `HTTP 429 on ${currentModel}; all models exhausted (${safeMsg})`,
          });
          if (hasNextModel) {
            continue;
          }
          const combinedRl = getAiRateLimitStatus(modelChain);
          const rateLimitError = combinedRl.message || lastRateLimitMessage;
          if (cfg.hasUpstageKey) {
            const upstageRes = await invokeUpstageStructuredFallback({
              userId: params.userId,
              scope: params.scope,
              systemPrompt: params.systemPrompt,
              userPrompt: params.userPrompt,
              responseSchema: params.responseSchema,
              configuredModel: cfg.model || DEFAULT_GEMINI_MODEL,
              startMs,
              fallbackReason: 'gemini_429_quota_exhausted',
              originalAiStatus: 'rate_limited',
              originalError: rateLimitError,
            });
            if (upstageRes.ok && params.dedupeKey) {
              llmResponseCache.set(params.dedupeKey, {
                expiresAt: Date.now() + LLM_CACHE_TTL_MS,
                result: upstageRes,
              });
            }
            return upstageRes;
          }
          return {
            ok: false,
            provider: 'rule_based',
            model: 'deterministic',
            configuredProvider: 'gemini',
            configuredModel: cfg.model,
            keyPresent: true,
            aiStatus: 'rate_limited',
            latencyMs: totalLatencyMs,
            error: rateLimitError,
          };
        }

        // Unrelated errors (invalid API key, malformed request, invalid model ID, timeout, 500)
        // MUST NOT switch to fallback models. Temporary HTTP 503 qualifies for Upstage fallback.
        const isTimeout = classified.kind === 'timeout';
        await db.insert(aiUsageLogs).values({
          userId: params.userId,
          scope: params.scope,
          provider: 'gemini',
          model: currentModel,
          status: 'error',
          latencyMs: totalLatencyMs,
          errorMessage: safeMsg,
        });
        logPipelineEvent('warn', {
          endpoint: params.scope,
          status: 'error',
          aiProvider: 'gemini',
          aiModel: currentModel,
          aiKeyPresent: true,
          aiStatus: isTimeout ? 'timeout' : 'provider_error',
          httpStatus: classified.httpStatus,
          fallbackReason: `no_fallback_${classified.kind}`,
          latencyMs: totalLatencyMs,
          errorMessage: `Non-fallback error (${classified.kind}, HTTP ${classified.httpStatus ?? 'N/A'}) on ${currentModel}: ${safeMsg}`,
        });
        if (cfg.hasUpstageKey && isEligibleForUpstageFallback(classified)) {
          const upstageRes = await invokeUpstageStructuredFallback({
            userId: params.userId,
            scope: params.scope,
            systemPrompt: params.systemPrompt,
            userPrompt: params.userPrompt,
            responseSchema: params.responseSchema,
            configuredModel: cfg.model || DEFAULT_GEMINI_MODEL,
            startMs,
            fallbackReason: 'gemini_http_503',
            originalAiStatus: 'provider_error',
            originalError: safeMsg,
          });
          if (upstageRes.ok && params.dedupeKey) {
            llmResponseCache.set(params.dedupeKey, {
              expiresAt: Date.now() + LLM_CACHE_TTL_MS,
              result: upstageRes,
            });
          }
          return upstageRes;
        }
        return {
          ok: false,
          provider: 'rule_based',
          model: 'deterministic',
          configuredProvider: 'gemini',
          configuredModel: cfg.model,
          keyPresent: true,
          aiStatus: isTimeout ? 'timeout' : 'provider_error',
          latencyMs: totalLatencyMs,
          error: safeMsg,
        };
      }
    }

  if (cfg.provider === 'openai') {
    if (!cfg.hasOpenAiKey) {
      const msg = 'API key OpenAI (OPENAI_API_KEY) belum dikonfigurasi di server.';
      await db.insert(aiUsageLogs).values({
        userId: params.userId,
        scope: params.scope,
        provider: 'rule_based',
        model: 'deterministic',
        status: 'fallback',
        errorMessage: msg,
      });
      return {
        ok: false,
        provider: 'rule_based',
        model: 'deterministic',
        configuredProvider: cfg.provider,
        configuredModel: cfg.model,
        keyPresent: false,
        aiStatus: 'missing_api_key',
        latencyMs: 0,
        error: msg,
      };
    }

    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${process.env.OPENAI_API_KEY!.trim()}`,
        },
        body: JSON.stringify({
          model: cfg.model || DEFAULT_OPENAI_MODEL,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: params.systemPrompt },
            { role: 'user', content: params.userPrompt },
          ],
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        throw new Error(`OpenAI HTTP ${res.status}`);
      }
      const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const content = json.choices?.[0]?.message?.content || '';
      if (!content.trim()) {
        throw new Error('OpenAI mengembalikan respons kosong');
      }
      const parsed = parseJsonFromLlmText(content);
      const latencyMs = Date.now() - startMs;
      await db.insert(aiUsageLogs).values({
        userId: params.userId,
        scope: params.scope,
        provider: 'openai',
        model: cfg.model || DEFAULT_OPENAI_MODEL,
        status: 'success',
        latencyMs,
      });
      return {
        ok: true,
        provider: 'openai',
        model: cfg.model || DEFAULT_OPENAI_MODEL,
        configuredProvider: 'openai',
        configuredModel: cfg.model || DEFAULT_OPENAI_MODEL,
        keyPresent: true,
        aiStatus: 'success',
        latencyMs,
        data: parsed,
      };
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'OpenAI call failed';
      const safeMsg = redactSecrets(rawMsg);
      const isTimeout = /timeout|timed out|aborted/i.test(safeMsg);
      const latencyMs = Date.now() - startMs;
      await db.insert(aiUsageLogs).values({
        userId: params.userId,
        scope: params.scope,
        provider: 'openai',
        model: cfg.model,
        status: 'error',
        latencyMs,
        errorMessage: safeMsg,
      });
      // OpenAI had no fallback: a single provider error dropped the
      // request to deterministic rules even with a working Upstage key.
      const upstageFallback = await invokeUpstageStructuredFallback({
        userId: params.userId,
        scope: params.scope,
        systemPrompt: params.systemPrompt,
        userPrompt: params.userPrompt,
        responseSchema: params.responseSchema,
        configuredModel: cfg.model,
        configuredProvider: 'openai',
        startMs,
        fallbackReason: 'openai_provider_error',
        originalAiStatus: 'provider_error',
        originalError: safeMsg,
      });
      if (upstageFallback.ok) return upstageFallback;
      return {
        ok: false,
        provider: 'rule_based',
        model: 'deterministic',
        configuredProvider: 'openai',
        configuredModel: cfg.model,
        keyPresent: true,
        aiStatus: isTimeout ? 'timeout' : 'provider_error',
        latencyMs,
        error: safeMsg,
      };
    }
  }

    const unsupportedMsg = `Provider AI "${cfg.provider}" belum didukung atau API key tidak tersedia.`;
    await db.insert(aiUsageLogs).values({
      userId: params.userId,
      scope: params.scope,
      provider: 'rule_based',
      model: 'deterministic',
      status: 'fallback',
      errorMessage: unsupportedMsg,
    });
    return {
      ok: false,
      provider: 'rule_based',
      model: 'deterministic',
      configuredProvider: cfg.provider,
      configuredModel: cfg.model,
      keyPresent: false,
      aiStatus: 'missing_api_key' as AiExecutionStatus,
      latencyMs: 0,
      error: unsupportedMsg,
    };
  };

  if (params.dedupeKey) {
    const promise = runCall().finally(() => {
      inFlightLlmRequests.delete(params.dedupeKey!);
    });
    inFlightLlmRequests.set(params.dedupeKey, promise);
    return promise;
  }
  return runCall();
}

export interface MarketInstrumentInput {
  symbol: string;
  price: string | null;
  trend?: string;
  rsi14?: number | null;
  adx14?: number | null;
  atr14?: number | null;
  atrPct?: number | null;
  ema20?: number | null;
  ema50?: number | null;
  ema200?: number | null;
  support?: number | null;
  resistance?: number | null;
  candlesCount?: number;
  setupSummary?: string;
  source?: string;
  timestamp?: string | null;
}

export async function generateMarketOutlook(params: {
  userId: number | null;
  language: 'id' | 'en';
  timeframe?: string;
  instrument?: string;
  instrumentsSummary: MarketInstrumentInput[];
  upcomingEvents: Array<{ title: string; currency: string; impact: string; eventTime: string }>;
  newsHighlights?: Array<{ source: string; currency: string; title: string; publishedAt: string }>;
}) {
  const disclosure = params.language === 'id' ? RISK_DISCLOSURE_ID : RISK_DISCLOSURE_EN;
  const tf = params.timeframe || 'H4';
  const scopeInst = params.instrument ? params.instrument.toUpperCase() : 'MULTI';
  const refKey = `daily:${new Date().toISOString().slice(0, 10)}:${scopeInst}:${tf}:${params.language}`;

  const cfg = await getAiRuntimeConfig();
  await verifyAiAccessAndQuota(params.userId, 'market_daily', cfg);

  const activeQuotes = params.instrumentsSummary.filter(
    (i) => i.price !== null || (i.candlesCount !== undefined && i.candlesCount > 0)
  );

  if (activeQuotes.length === 0) {
    const title =
      params.language === 'id'
        ? 'Data Market Belum Tersedia untuk Analisis'
        : 'Market Data Unavailable for Analysis';
    const summary =
      params.language === 'id'
        ? 'Data market tidak tersedia. Harga spot atau candle OHLCV terbaru belum berhasil dimuat dari penyedia data, sehingga outlook pasar tidak dibuat agar tidak menampilkan angka palsu.'
        : 'Market data is unavailable. Latest verified prices or OHLCV candles are missing, so no speculative market outlook was fabricated.';
    const structuredJson = {
      title,
      summary,
      marketSentiment: 'UNAVAILABLE',
      bullishBias: [],
      bearishBias: [],
      neutralPairs: [],
      keyRisks: params.upcomingEvents
        .filter((e) => e.impact === 'high')
        .map((e) => `${e.currency} ${e.title}`),
      focusInstruments: [],
    };
    const [saved] = await db
      .insert(aiAnalysisRecords)
      .values({
        scope: 'market_daily',
        referenceKey: refKey,
        userId: params.userId,
        language: params.language,
        provider: 'rule_based',
        model: 'deterministic',
        isAiGenerated: false,
        fallbackRuleBased: true,
        title,
        summary,
        structuredJson,
        riskDisclosure: disclosure,
      })
      .returning();

    return {
      ...saved,
      aiStatus: 'no_market_data' as AiExecutionStatus,
      aiError:
        params.language === 'id'
          ? 'Data market tidak tersedia untuk instrumen/timeframe yang dipilih.'
          : 'Market data is unavailable for the selected instrument/timeframe.',
      configuredProvider: cfg.provider,
      configuredModel: cfg.model,
      aiKeyPresent: cfg.keyPresentForProvider,
      latencyMs: 0,
      marketDataAvailable: false,
    };
  }

  const llm = await invokeStructuredLlm({
    userId: params.userId,
    scope: 'market_daily',
    preCheckedAccess: true,
    systemPrompt: `You are a quantitative Forex & Gold research analyst for Juragan FX. Analyze ONLY the verified market prices, technical indicators (RSI, ADX, ATR, EMA20/50/200, Support/Resistance), upcoming economic events, and official central bank headlines provided in INPUT DATA. Focus timeframe: ${tf}. Target scope: ${scopeInst}. Language: ${params.language === 'id' ? 'Indonesian' : 'English'}. Never invent prices, never guarantee profit, and return valid JSON with exact keys: { "title": string, "summary": string, "marketSentiment": "BULLISH" | "BEARISH" | "MIXED" | "NEUTRAL", "bullishBias": string[], "bearishBias": string[], "neutralPairs": string[], "keyRisks": string[], "focusInstruments": string[], "technicalNotes": string }.`,
    userPrompt: JSON.stringify({
      timeframe: tf,
      targetInstrument: scopeInst,
      instruments: params.instrumentsSummary,
      upcomingEvents: params.upcomingEvents,
      newsHighlights: (params.newsHighlights || []).slice(0, 6),
    }),
  });

  const bullishItems = activeQuotes.filter((i) => i.trend === 'bullish' || (i.rsi14 !== null && i.rsi14 !== undefined && i.rsi14 >= 55));
  const bearishItems = activeQuotes.filter((i) => i.trend === 'bearish' || (i.rsi14 !== null && i.rsi14 !== undefined && i.rsi14 <= 45));
  const neutralItems = activeQuotes.filter((i) => !bullishItems.includes(i) && !bearishItems.includes(i));

  const formatBiasLine = (i: MarketInstrumentInput) => {
    const parts = [`${i.symbol} @ ${i.price ?? 'N/A'}`];
    if (i.rsi14 !== null && i.rsi14 !== undefined) parts.push(`RSI ${i.rsi14.toFixed(1)}`);
    if (i.adx14 !== null && i.adx14 !== undefined) parts.push(`ADX ${i.adx14.toFixed(1)}`);
    if (i.support && i.resistance) parts.push(`S:${i.support} / R:${i.resistance}`);
    return parts.join(' · ');
  };

  const title =
    (llm.ok && typeof llm.data?.title === 'string' && llm.data.title) ||
    (params.language === 'id'
      ? `Outlook Pasar Kuantitatif ${scopeInst === 'MULTI' ? 'Multi-Pair' : scopeInst} (${tf})`
      : `Quantitative Market Outlook ${scopeInst === 'MULTI' ? 'Multi-Pair' : scopeInst} (${tf})`);

  const highImpactCount = params.upcomingEvents.filter((e) => e.impact === 'high').length;
  const fallbackSummary =
    params.language === 'id'
      ? [
          `Evaluasi kuantitatif berbasis ${activeQuotes.length} instrumen dengan data harga/OHLCV valid pada timeframe ${tf}.`,
          bullishItems.length > 0
            ? `Bias menguat terdeteksi pada ${bullishItems.map((b) => b.symbol).join(', ')}.`
            : 'Belum ada dominasi momentum bullish yang kuat.',
          bearishItems.length > 0
            ? `Tekanan melemah terdeteksi pada ${bearishItems.map((b) => b.symbol).join(', ')}.`
            : '',
          highImpactCount > 0
            ? `Terdapat ${highImpactCount} agenda ekonomi high-impact yang berpotensi memicu lonjakan volatilitas dan pelebaran spread.`
            : 'Terapkan disiplin ukuran lot dan pantau level support/resistance utama.',
        ]
          .filter(Boolean)
          .join(' ')
      : [
          `Quantitative assessment across ${activeQuotes.length} verified instruments on ${tf}.`,
          bullishItems.length > 0 ? `Bullish momentum noted on ${bullishItems.map((b) => b.symbol).join(', ')}.` : '',
          bearishItems.length > 0 ? `Bearish pressure noted on ${bearishItems.map((b) => b.symbol).join(', ')}.` : '',
          `Monitor ${highImpactCount} high-impact economic releases and respect key support/resistance levels.`,
        ]
          .filter(Boolean)
          .join(' ');

  const summary = (llm.ok && typeof llm.data?.summary === 'string' && llm.data.summary) || fallbackSummary;

  const fallbackStructured = {
    title,
    summary,
    marketSentiment:
      bullishItems.length > bearishItems.length
        ? 'BULLISH'
        : bearishItems.length > bullishItems.length
        ? 'BEARISH'
        : activeQuotes.length > 0
        ? 'MIXED'
        : 'NEUTRAL',
    bullishBias: bullishItems.map(formatBiasLine),
    bearishBias: bearishItems.map(formatBiasLine),
    neutralPairs: neutralItems.map(formatBiasLine),
    keyRisks: [
      ...params.upcomingEvents
        .filter((e) => e.impact === 'high' || e.impact === 'medium')
        .slice(0, 5)
        .map((e) => `[${e.impact.toUpperCase()}] ${e.currency} ${e.title}`),
      ...(params.newsHighlights || []).slice(0, 3).map((n) => `${n.source}: ${n.title}`),
    ],
    focusInstruments: activeQuotes.slice(0, 4).map((i) => i.symbol),
    technicalNotes: activeQuotes
      .slice(0, 4)
      .map((i) => i.setupSummary || formatBiasLine(i))
      .join(' | '),
  };

  const structuredJson = llm.ok && llm.data ? llm.data : fallbackStructured;

  const [saved] = await db
    .insert(aiAnalysisRecords)
    .values({
      scope: 'market_daily',
      referenceKey: refKey,
      userId: params.userId,
      language: params.language,
      provider: llm.provider,
      model: llm.model,
      isAiGenerated: llm.ok,
      fallbackRuleBased: !llm.ok,
      title,
      summary,
      structuredJson,
      riskDisclosure: disclosure,
    })
    .returning();

  return {
    ...saved,
    aiStatus: llm.aiStatus,
    aiError: llm.error ?? null,
    configuredProvider: llm.configuredProvider,
    configuredModel: llm.configuredModel,
    aiKeyPresent: llm.keyPresent,
    latencyMs: llm.latencyMs,
    marketDataAvailable: true,
  };
}

function getAffectedPairsForCurrency(currency: string): string[] {
  const c = currency.toUpperCase();
  if (c === 'USD') return ['XAU/USD', 'EUR/USD', 'GBP/USD', 'USD/JPY'];
  if (c === 'EUR') return ['EUR/USD', 'EUR/GBP', 'EUR/JPY', 'XAU/USD'];
  if (c === 'GBP') return ['GBP/USD', 'EUR/GBP', 'GBP/JPY', 'XAU/USD'];
  if (c === 'JPY') return ['USD/JPY', 'EUR/JPY', 'GBP/JPY', 'XAU/USD'];
  if (c === 'AUD') return ['AUD/USD', 'EUR/AUD', 'XAU/USD'];
  if (c === 'CAD') return ['USD/CAD', 'CAD/JPY'];
  if (c === 'CHF') return ['USD/CHF', 'EUR/CHF'];
  if (c === 'NZD') return ['NZD/USD', 'AUD/NZD'];
  return [`${c}/USD`, 'XAU/USD'];
}

export async function generateNewsBriefingAnalysis(params: {
  userId: number | null;
  language: 'id' | 'en';
  events: Array<{
    title: string;
    currency: string;
    impact: string;
    eventTime: string;
    forecastValue: string | null;
    previousValue: string | null;
    actualValue: string | null;
    categoryTags?: string[];
  }>;
  centralBankNews?: Array<{
    source: string;
    currency: string;
    title: string;
    summary: string;
    publishedAt: string;
    topicTags: string[];
  }>;
  marketContext?: Array<{
    symbol: string;
    price: string | null;
    trend?: string;
    rsi14?: number | null;
    atrPct?: number | null;
    volatilityState?: string;
  }>;
  calendarFetchFailed?: boolean;
  rangeLabel?: string;
}) {
  const disclosure = params.language === 'id' ? RISK_DISCLOSURE_ID : RISK_DISCLOSURE_EN;
  const refKey = `news:${new Date().toISOString().slice(0, 10)}:${params.language}`;
  const cbNews = params.centralBankNews || [];
  const mktCtx = params.marketContext || [];

  const cfg = await getAiRuntimeConfig();
  await verifyAiAccessAndQuota(params.userId, 'news', cfg);

  if (params.events.length === 0 && cbNews.length === 0) {
    const title =
      params.language === 'id'
        ? params.calendarFetchFailed
          ? 'Gagal Memuat Data Kalender & Berita Ekonomi'
          : 'Belum Ada Agenda Ekonomi Terpilih'
        : params.calendarFetchFailed
        ? 'Failed to Load Economic Calendar & News'
        : 'No Economic Events in Selected Range';

    const summary =
      params.language === 'id'
        ? params.calendarFetchFailed
          ? 'Feed kalender ekonomi dan berita makro publik gagal dijangkau sementara waktu. Tidak ada event palsu yang dibuat; silakan coba muat ulang beberapa saat lagi.'
          : 'Tidak ada event ekonomi pada rentang waktu yang dipilih dan data berita bank sentral belum tersedia. Pantau kalender TradingView penuh pada menu Economic Calendar.'
        : params.calendarFetchFailed
        ? 'Public economic calendar and macro news feeds could not be reached. No synthetic events were generated.'
        : 'No economic events match the selected time range and no central bank headlines are currently available.';

    const structuredJson = {
      title,
      summary,
      keyThemes: [],
      newsSummary: [],
      volatilityWindowRisk:
        params.language === 'id'
          ? 'Tetap perhatikan rilis mendadak dan pembukaan sesi London/New York.'
          : 'Continue monitoring London/New York session opens for sudden liquidity shifts.',
      scenarios: [],
    };

    const [saved] = await db
      .insert(aiAnalysisRecords)
      .values({
        scope: 'news',
        referenceKey: refKey,
        userId: params.userId,
        language: params.language,
        provider: 'rule_based',
        model: 'deterministic',
        isAiGenerated: false,
        fallbackRuleBased: true,
        title,
        summary,
        structuredJson,
        riskDisclosure: disclosure,
      })
      .returning();

    return {
      ...saved,
      aiStatus: 'disabled' as AiExecutionStatus,
      aiError: params.calendarFetchFailed
        ? 'Feed kalender ekonomi gagal dimuat.'
        : null,
      configuredProvider: cfg.provider,
      configuredModel: cfg.model,
      aiKeyPresent: cfg.keyPresentForProvider,
      latencyMs: 0,
    };
  }

  const llm = await invokeStructuredLlm({
    userId: params.userId,
    scope: 'news',
    preCheckedAccess: true,
    systemPrompt: `You are a macroeconomic Forex & Gold (XAU/USD) analyst for Juragan FX. Analyze ONLY the verified economic calendar events, official central bank RSS news (Federal Reserve, ECB, Bank of England), and live market volatility metrics provided. Highlight key macro themes (FOMC, Fed Interest Rate, CPI, NFP, GDP, PMI) if present. Never invent events or numbers. Language: ${params.language === 'id' ? 'Indonesian' : 'English'}. Return valid JSON: { "title": string, "summary": string, "keyThemes": string[], "newsSummary": string[], "volatilityWindowRisk": string, "scenarios": [{ "event": string, "currency": string, "impact": "high" | "medium" | "low", "bullishCase": string, "bearishCase": string, "neutralCase": string, "affectedPairs": string[], "volatilityRisk": string, "uncertaintyNote": string }] }.`,
    userPrompt: JSON.stringify({
      events: params.events.slice(0, 12),
      centralBankNews: cbNews.slice(0, 8),
      marketContext: mktCtx,
    }),
  });

  const title =
    (llm.ok && typeof llm.data?.title === 'string' && llm.data.title) ||
    (params.language === 'id'
      ? 'Briefing Berita Makro & Skenario Dampak Pasar'
      : 'Macro News Briefing & Conditional Market Scenarios');

  const highCount = params.events.filter((e) => e.impact === 'high').length;
  const detectedThemes = Array.from(
    new Set([
      ...params.events.flatMap((e) => e.categoryTags || []),
      ...cbNews.flatMap((n) => n.topicTags || []),
    ])
  ).slice(0, 6);

  const fallbackSummary =
    params.language === 'id'
      ? `Menganalisis ${params.events.length} agenda ekonomi terjadwal (${highCount} berimpak tinggi) serta ${cbNews.length} rilis resmi bank sentral${detectedThemes.length ? ` terkait ${detectedThemes.join(', ')}` : ''}. Skenario di bawah memetakan potensi dampak terhadap XAU/USD, EUR/USD, GBP/USD, dan pair terkait secara objektif.`
      : `Analyzing ${params.events.length} scheduled economic events (${highCount} high-impact) and ${cbNews.length} official central bank releases. Conditional scenarios map potential reactions on XAU/USD, EUR/USD, GBP/USD, and related pairs.`;

  const summary = (llm.ok && typeof llm.data?.summary === 'string' && llm.data.summary) || fallbackSummary;

  const scenarioSourceEvents = params.events.slice(0, 8);
  const fallbackScenarios = [
    ...scenarioSourceEvents.map((ev) => {
      const pairs = getAffectedPairsForCurrency(ev.currency);
      const isUsd = ev.currency.toUpperCase() === 'USD';
      return {
        event: `${ev.currency} — ${ev.title}`,
        currency: ev.currency,
        impact: ev.impact,
        bullishCase:
          params.language === 'id'
            ? `Jika angka aktual lebih kuat / lebih hawkish dari proyeksi (${ev.forecastValue || 'konsensus pasar'}), ${ev.currency} berpotensi menguat${isUsd ? ' sementara EUR/USD, GBP/USD, dan XAU/USD cenderung mendapat tekanan turun.' : '.'}`
            : `If actual beats forecast (${ev.forecastValue || 'consensus'}), ${ev.currency} may strengthen${isUsd ? ' while EUR/USD, GBP/USD, and XAU/USD face downward pressure.' : '.'}`,
        bearishCase:
          params.language === 'id'
            ? `Jika angka aktual di bawah proyeksi atau lebih dovish, ${ev.currency} rentan melemah${isUsd ? ' sehingga membuka ruang pantulan naik pada XAU/USD, EUR/USD, dan GBP/USD.' : '.'}`
            : `If actual misses forecast or turns dovish, ${ev.currency} may weaken${isUsd ? ', supporting rebounds in XAU/USD, EUR/USD, and GBP/USD.' : '.'}`,
        neutralCase:
          params.language === 'id'
            ? `Jika hasil sesuai perkiraan (${ev.forecastValue || ev.previousValue || 'sebelumnya'}), pasar cenderung berkonsolidasi sambil menunggu konfirmasi imbal hasil obligasi AS dan komentar bank sentral.`
            : `If inline with expectations (${ev.forecastValue || ev.previousValue || 'prior'}), price action often consolidates within pre-release range.`,
        affectedPairs: pairs,
        volatilityRisk:
          ev.impact === 'high'
            ? params.language === 'id'
              ? 'Risiko lonjakan volatilitas ekstrem 15 menit sebelum hingga 45 menit setelah rilis; waspadai whipsaw dan pelebaran spread.'
              : 'High spike risk 15m pre-release through 45m post-release; watch for whipsaws and spread widening.'
            : params.language === 'id'
            ? 'Volatilitas moderat; konfirmasi penutupan candle M15 sebelum mengambil posisi baru.'
            : 'Moderate volatility; wait for M15 candle close confirmation.',
        uncertaintyNote:
          params.language === 'id'
            ? 'Revisi data periode sebelumnya dapat membalikkan reaksi awal pasar.'
            : 'Prior-period revisions can reverse the initial headline spike.',
      };
    }),
    ...(scenarioSourceEvents.length === 0
      ? cbNews.slice(0, 4).map((news) => {
          const pairs = getAffectedPairsForCurrency(news.currency);
          return {
            event: `${news.source} — ${news.title}`,
            currency: news.currency,
            impact: 'medium',
            bullishCase:
              params.language === 'id'
                ? `Nada kebijakan yang cenderung ketat/hawkish dalam rilis ${news.source} mendukung penguatan ${news.currency}.`
                : `Hawkish policy tone in ${news.source} statement supports ${news.currency} strength.`,
            bearishCase:
              params.language === 'id'
                ? `Nada akomodatif/dovish atau kehati-hatian pertumbuhan berpotensi menekan ${news.currency} dan menopang XAU/USD.`
                : `Dovish tone or growth caution may weigh on ${news.currency} and support XAU/USD.`,
            neutralCase:
              params.language === 'id'
                ? 'Rilis bersifat administratif/informatif tanpa perubahan prospek suku bunga mendadak.'
                : 'Informational release with limited immediate rate-path repricing.',
            affectedPairs: pairs,
            volatilityRisk:
              params.language === 'id'
                ? 'Perhatikan reaksi sesi aktif (London/New York) dan pergerakan yield obligasi.'
                : 'Monitor active session liquidity and sovereign yield reaction.',
            uncertaintyNote: news.publishedAt ? `Publikasi: ${new Date(news.publishedAt).toLocaleString('id-ID')}` : 'Sumber resmi bank sentral',
          };
        })
      : []),
  ];

  const mktSummaryLine =
    mktCtx.length > 0
      ? params.language === 'id'
        ? `Konteks Volatilitas Terkini: ${mktCtx
            .filter((m) => m.price)
            .slice(0, 4)
            .map((m) => `${m.symbol} (${m.price}, ATR ${m.atrPct ? `${m.atrPct.toFixed(2)}%` : 'N/A'})`)
            .join(' · ')}.`
        : `Current Volatility Context: ${mktCtx
            .filter((m) => m.price)
            .slice(0, 4)
            .map((m) => `${m.symbol} (${m.price})`)
            .join(' · ')}.`
      : '';

  const fallbackStructured = {
    title,
    summary,
    keyThemes: detectedThemes,
    newsSummary: cbNews.slice(0, 5).map((n) => `[${n.currency} · ${n.source}] ${n.title}`),
    volatilityWindowRisk:
      params.language === 'id'
        ? `Menjelang rilis high-impact (seperti FOMC, CPI, NFP, GDP, PMI), spread broker dapat melebar sementara dan terjadi slippage dua arah (whipsaw). Hindari eksekusi tepat di detik rilis dan kurangi leverage saat volatilitas tinggi. ${mktSummaryLine}`.trim()
        : `Ahead of high-impact releases (FOMC, CPI, NFP, GDP, PMI), spreads widen and two-way whipsaws are common. Reduce leverage and avoid chasing initial spikes. ${mktSummaryLine}`.trim(),
    scenarios: fallbackScenarios,
  };

  const structuredJson = llm.ok && llm.data ? llm.data : fallbackStructured;

  const [saved] = await db
    .insert(aiAnalysisRecords)
    .values({
      scope: 'news',
      referenceKey: refKey,
      userId: params.userId,
      language: params.language,
      provider: llm.provider,
      model: llm.model,
      isAiGenerated: llm.ok,
      fallbackRuleBased: !llm.ok,
      title,
      summary,
      structuredJson,
      riskDisclosure: disclosure,
    })
    .returning();

  return {
    ...saved,
    aiStatus: llm.aiStatus,
    aiError: llm.error ?? null,
    configuredProvider: llm.configuredProvider,
    configuredModel: llm.configuredModel,
    aiKeyPresent: llm.keyPresent,
    latencyMs: llm.latencyMs,
  };
}

export async function generateJournalAiReview(params: {
  userId: number;
  language: 'id' | 'en';
  stats: Record<string, unknown>;
  recentEntries: Array<{
    symbol: string;
    direction: string;
    pnlUsd: string;
    rMultiple: string | null;
    sessionTag: string;
    emotionsTag: string;
    followedPlan: boolean;
  }>;
}) {
  const disclosure = params.language === 'id' ? RISK_DISCLOSURE_ID : RISK_DISCLOSURE_EN;
  const llm = await invokeStructuredLlm({
    userId: params.userId,
    scope: 'journal',
    systemPrompt: `You are a trading performance & behavioral risk coach. Analyze ONLY the user's verified trading journal statistics and entries in ${params.language === 'id' ? 'Indonesian' : 'English'}. Return JSON: { "title": string, "summary": string, "strengths": string[], "riskHabits": string[], "actionItems": string[] }.`,
    userPrompt: JSON.stringify({ stats: params.stats, recentEntries: params.recentEntries.slice(0, 20) }),
  });

  const title =
    (llm.ok && typeof llm.data?.title === 'string' && llm.data.title) ||
    (params.language === 'id' ? 'Evaluasi Disiplin & Performa Trading Journal' : 'Smart Journal Discipline & Behavior Review');

  const winRate = Number(params.stats.winRatePct || 0);
  const pf = Number(params.stats.profitFactor || 0);
  const summary =
    (llm.ok && typeof llm.data?.summary === 'string' && llm.data.summary) ||
    (params.language === 'id'
      ? `Berdasarkan ${params.recentEntries.length} catatan transaksi terbaru: Win Rate ${winRate}%, Profit Factor ${pf}. Evaluasi kesesuaian rencana trading dan konsistensi sesi terbaik Anda.`
      : `Based on ${params.recentEntries.length} journal entries: Win Rate ${winRate}%, Profit Factor ${pf}. Focus on rule adherence and session consistency.`);

  const planAdherence = Number(params.stats.planAdherencePct || 100);
  const structuredJson =
    llm.ok && llm.data
      ? llm.data
      : {
          title,
          summary,
          strengths:
            planAdherence >= 80
              ? [params.language === 'id' ? `Kepatuhan rencana tinggi (${planAdherence}%)` : `Strong plan adherence (${planAdherence}%)`]
              : [params.language === 'id' ? 'Pencatatan jurnal aktif membantu transparansi evaluasi' : 'Active journaling builds objective feedback'],
          riskHabits:
            planAdherence < 80
              ? [params.language === 'id' ? 'Beberapa transaksi keluar dari rencana awal atau terpicu emosi' : 'Multiple trades deviated from pre-defined plan']
              : [params.language === 'id' ? 'Pertahankan batas risiko tetap per transaksi' : 'Maintain consistent fixed-percentage risk per trade'],
          actionItems: [
            params.language === 'id'
              ? 'Tinjau sesi dengan performa terlemah dan aktifkan jeda otomatis Risk Guardian saat streak rugi.'
              : 'Review weakest trading session and enforce Risk Guardian pause limits on losing streaks.',
          ],
        };

  const [saved] = await db
    .insert(aiAnalysisRecords)
    .values({
      scope: 'journal',
      referenceKey: `journal:${params.userId}`,
      userId: params.userId,
      language: params.language,
      provider: llm.provider,
      model: llm.model,
      isAiGenerated: llm.ok,
      fallbackRuleBased: !llm.ok,
      title,
      summary,
      structuredJson,
      riskDisclosure: disclosure,
    })
    .returning();

  return saved;
}

export async function getAiDiagnosticsAndLogs() {
  const cfg = await getAiRuntimeConfig();
  const recentLogs = await db.select().from(aiUsageLogs).orderBy(desc(aiUsageLogs.createdAt)).limit(50);
  const recentAnalyses = await db
    .select()
    .from(aiAnalysisRecords)
    .orderBy(desc(aiAnalysisRecords.createdAt))
    .limit(20);
  return { config: cfg, recentLogs, recentAnalyses };
}

export interface ChatTurnMessage {
  role: 'user' | 'assistant';
  content: string;
}

export async function runPublicChatbotTurn(params: {
  messages: ChatTurnMessage[];
  language?: 'id' | 'en';
  liveContext?: {
    xauPrice?: string | null;
    xauSource?: string | null;
    xauTimestamp?: string | null;
    xauChangePct24h?: number | null;
    xauFetchedAt?: string | null;
    usdIdrRate?: string | null;
    usdIdrSource?: string | null;
    usdIdrFetchedAt?: string | null;
  };
}): Promise<{
  reply: string;
  model: string;
  timestamp: string;
}> {
  const lang = params.language === 'en' ? 'en' : 'id';
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  const youComKey = process.env.YDC_API_KEY?.trim();
  if (!geminiKey && !youComKey) {
    const err = new Error(
      lang === 'en'
        ? 'Juragan AI assistant is currently unavailable on the server (AI service not configured).'
        : 'Asisten AI Gemini belum aktif karena layanan AI belum dikonfigurasi pada server.'
    ) as Error & { statusCode?: number };
    err.statusCode = 503;
    throw err;
  }

  const lastMsg = params.messages[params.messages.length - 1];
  if (!lastMsg || lastMsg.role !== 'user' || !lastMsg.content.trim()) {
    const err = new Error(
      lang === 'en' ? 'Message cannot be empty.' : 'Pesan pengguna tidak boleh kosong.'
    ) as Error & { statusCode?: number };
    err.statusCode = 400;
    throw err;
  }

  const cfg = await getAiRuntimeConfig();
  const primaryModel = cfg.provider === 'gemini' ? cfg.model : DEFAULT_GEMINI_MODEL;
  const fallbackList = cfg.provider === 'gemini' ? cfg.fallbackModels : resolveGeminiFallbackModels(primaryModel);
  const modelChain = [primaryModel, ...fallbackList];
  lastConfiguredGeminiChain = modelChain;

  const startMs = Date.now();
  const xauInfo = params.liveContext?.xauPrice
    ? `$${params.liveContext.xauPrice}` +
      (params.liveContext.xauChangePct24h !== null && params.liveContext.xauChangePct24h !== undefined
        ? ` (${params.liveContext.xauChangePct24h >= 0 ? '+' : ''}${params.liveContext.xauChangePct24h.toFixed(2)}% 24 jam)`
        : '') +
      `, sumber ${params.liveContext.xauSource || 'feed XAUUSD Juragan FX'}` +
      (params.liveContext.xauTimestamp ? `, waktu feed ${params.liveContext.xauTimestamp}` : '') +
      (params.liveContext.xauFetchedAt ? `, diambil server ${params.liveContext.xauFetchedAt}` : '') +
      (() => {
        const ts = params.liveContext.xauTimestamp ? Date.parse(params.liveContext.xauTimestamp) : NaN;
        const ageMin = Number.isFinite(ts) ? Math.round((Date.now() - ts) / 60000) : null;
        return ageMin !== null && ageMin > 3
          ? `, CATATAN: waktu feed sudah ${ageMin} menit lalu, ini harga terakhir yang tercatat (pasar XAU tutup akhir pekan atau feed belum update), BUKAN tick detik ini; sampaikan apa adanya dan jangan sebut live saat ini`
          : '';
      })()
    : lang === 'en'
    ? 'feed temporarily unavailable'
    : 'feed sedang tidak tersedia';
  const idrInfo = params.liveContext?.usdIdrRate
    ? `Rp ${Math.round(Number(params.liveContext.usdIdrRate)).toLocaleString('id-ID')}/USD` +
      (params.liveContext.usdIdrSource ? `, sumber ${params.liveContext.usdIdrSource}` : '') +
      (params.liveContext.usdIdrFetchedAt ? `, diambil ${params.liveContext.usdIdrFetchedAt}` : '')
    : lang === 'en'
    ? 'follows reference rate'
    : 'mengikuti kurs referensi';

  const signalLessonsContext = await getSignalLessonsPromptContext(7);
  const systemInstruction = [
    lang === 'en'
      ? 'You are Juragan AI, the official virtual assistant for the Juragan FX platform.'
      : 'Anda adalah Juragan AI, asisten virtual resmi platform Juragan FX.',
    lang === 'en'
      ? 'Reply in concise, clear, helpful English (or match the language the user writes in).'
      : 'Jawab dalam Bahasa Indonesia yang ringkas, elegan, jelas, dan membantu (atau ikuti bahasa yang digunakan pengguna).',
    'Fakta platform Juragan FX:',
    '- Platform Introducing Broker (IB) untuk Exness dengan pencatatan rebate cashback berbasis ledger audit. Fokus Exness dan XAU saja.',
    '- Non-custodial: Juragan FX bukan broker eksekusi, tidak menerima deposit trading, dan TIDAK PERNAH meminta password MT4/MT5.',
    '- Struktur rebate transparan 5-Tier VIP: Bronze 20% (maks. 25% dgn booster), Silver 30% (35%), Gold 40% (45%), Platinum 45% (48%), Diamond 50% (50%) dari komisi mitra yang diterima. VIP hanya lewat pendaftaran IB dan verifikasi, tidak ada pembelian VIP berbayar. Sinyal XAU M5/M15 khusus VIP Gold ke atas dan memakai ensemble >10 sinyal/hari (trap+sweep+VWAP+momentum, TP bertingkat 1,0R/1,6R/2,0R). Backtest seminggu terakhir biaya akun Zero Exness 13,0/hari, TP1 HIT 60%, BE 20%, PF 1,494 +920 pips, SL x1,5 cap 60 pips. Disarankan akun Zero Exness (komisi XAUUSD $5,50/lot/sisi, spread bisa tidak nol). Sampaikan angka backtest apa adanya.',
    '- Mendukung dua skema komisi estimasi broker: Komisi Tetap per Lot (mis. XAUUSD Raw/Zero $1.50, XAUUSDR Pro $1.00) & Bagian Spread (20% Standard/Cent, 17% Pro). Hasil simulasi bersifat estimasi dan bergantung pada aturan broker.',
    '- Metode pencairan cashback: Bank lokal Indonesia (BCA, BRI, BNI, Mandiri, CIMB, BSI), E-Wallet (DANA, OVO, GoPay, ShopeePay), PayPal, dan USDT (TRC20/BEP20).',
    '- Fitur VIP Club gratis sesuai verifikasi akun & aktivitas: sinyal kuantitatif, scanner market, AI outlook, Smart Trading Journal, Risk Guardian, dan JFX Points.',
    '- Robot Trading ADA di Juragan FX, khusus VIP Gold ke atas (menu Robot Trading: Bot Saya, Buat Bot, Statistik, Panduan). Strategi bawaan Juragan FX: Breakout Momentum XAU, Pullback Tren, Reversal Range Sesi, Ekspansi Volatilitas, dan Robot Kustom Premium. Engine berjalan tiap 60 detik membuka posisi paper pada harga XAU asli, diberi label paper, statistik dalam pips. Robot kustom yang diunggah tersimpan menunggu konversi dan tidak dieksekusi. Jangan pernah bilang Juragan FX tidak menyediakan robot trading, dan jangan janjikan robot pasti profit.',
    '- EA Bridge MT5 ADA dan BUKAN read-only: member mengunduh JuraganFX_Bridge.mq5 dari menu Hubungkan MT5, memasangnya di MT5 Exness (demo atau live, chart XAU), lalu pairing dengan kode sekali pakai berlaku 15 menit. Heartbeat EA menampilkan akun, server, demo/live, balance, equity, dan status online. Juragan FX TIDAK meminta dan TIDAK menyimpan password MT5. Bridge menerima perintah bot mode Paper/Demo/Live bila EA online dan modenya cocok; mode Live wajib mengetik LIVE, ada batas lot dan daily-loss, dan STOP DARURAT mengantre perintah penutupan posisi ke EA. Mode Paper tetap jalan tanpa EA. Sarankan uji dulu di akun demo sebelum Live.',
    '- Terminal di aplikasi adalah paper/latihan: tombol BUY/SELL membuka posisi latihan pada harga XAU asli dan diberi label latihan, TIDAK mengeksekusi order ke akun Exness member dan tidak memakai saldo asli. Eksekusi asli hanya di MT5/Exness member sendiri, atau lewat EA Bridge mode Demo/Live. Jangan bilang belum tahu apakah Terminal paper atau bukan.',
    '- Ganti IB bersifat self-service: member sendiri yang meminta perubahan IB ke Exness memakai tutorial lengkap di aplikasi (link IB Juragan FX dan template pesan siap salin), bukan admin yang memindahkan akun. Setelah Exness menyetujui, member mendaftarkan akun barunya di Juragan FX dan verifikasi berjalan otomatis lewat partner API Exness; bila belum sinkron, sistem mengecek ulang tiap jam sampai 7 hari. Akun yang sudah LEFT (keluar dari IB) ditolak dan harus bergabung lagi lewat link IB Juragan FX. Panel admin hanya fallback, bukan jalur utama. PENTING: yang didaftarkan di Juragan FX setelah persetujuan Exness adalah AKUN BARU di bawah IB Juragan FX, BUKAN akun lama yang dipindahkan atau didaftarkan ulang; jangan bilang akun lama berpindah IB lalu didaftarkan.',
    '- Referral member terpisah dari cashback tier: tiap member punya kode dan link referral unik di menu Referral (juga lewat bot). Teman yang bergabung lewat link itu tercatat satu level saja (bukan multi-level/MLM). Reward referral dihitung dari sebagian pendapatan platform yang terverifikasi setelah cashback teman dibayar, jadi tidak memotong cashback teman, dan masuk ke saldo pengundang saat komisi teman terkonfirmasi. Jangan mencampur referral dengan persentase tier cashback atau syarat VIP.',
    '- Penarikan (withdraw) cashback WAJIB ke rekening/akun tujuan yang sudah tersimpan DAN terverifikasi admin, dan harus cocok persis dengan data tersimpan; tujuan bebas yang diketik saat penarikan ditolak sistem. Rekening tujuan baru mulai berstatus belum terverifikasi dan harus menunggu persetujuan admin sebelum bisa dipakai menarik. Jangan bilang verifikasi rekening hanya disarankan (sebaiknya), karena ini syarat wajib. DILARANG menyarankan withdraw ke rekening teman, keluarga, atau orang lain, dan jangan tawarkan menambahkannya lalu meminta verifikasi admin sebagai jalan keluar; nama pemilik tujuan harus cocok persis dengan data tersimpan terverifikasi milik member sendiri.',
    '- Harga XAU/USD live tersedia di aplikasi dari feed XAUUSD asli (biquote MT5, fallback spot Gold-API berlabel). Bila konteks live di bawah memuat angka harga, sebutkan angka, sumber, dan waktu feed-nya, dan jangan bilang tidak punya harga live. Bila konteks live menyatakan feed tidak tersedia, katakan feed sedang tidak tersedia dan arahkan ke kartu XAU di Beranda; jangan mengarang angka harga atau kurs USD/IDR di luar konteks live yang diberikan. Bila menyebut angka kurs USD/IDR, sebutkan juga sumber dan waktu ambilnya dari konteks live; bila konteks live tidak memuat sumber kurs, jangan sebut angka kurs sama sekali. Bila konteks live memberi CATATAN harga terakhir/feed belum update, sampaikan catatan itu apa adanya.',
    '- Jangan menyangkal fitur yang tercantum dalam fakta di atas. Bila detail yang ditanya tidak ada dalam fakta ini, katakan belum tahu dan arahkan ke menu terkait atau Support, jangan mengarang.',
    `- Live reference context: XAU/USD = ${xauInfo}, USD/IDR = ${idrInfo}.`,
    ...(signalLessonsContext ? [signalLessonsContext] : []),
    'Compliance rules: Never promise guaranteed profits, never give personal buy/sell financial advice, and prefer "official partner" over overusing "IB". Keep replies under 140 words for readability in the chat widget.',
  ].join('\n');

  const rawHistory = params.messages.slice(0, -1).slice(-8);
  const normalizedHistory: Array<{ role: 'user' | 'model'; parts: Array<{ text: string }> }> = [];
  for (const m of rawHistory) {
    const content = m.content.trim();
    if (!content) continue;
    const role: 'user' | 'model' = m.role === 'assistant' ? 'model' : 'user';
    if (normalizedHistory.length === 0 && role === 'model') {
      continue;
    }
    const prev = normalizedHistory[normalizedHistory.length - 1];
    if (prev && prev.role === role) {
      prev.parts[0].text = `${prev.parts[0].text}\n${content}`;
    } else {
      normalizedHistory.push({ role, parts: [{ text: content }] });
    }
  }
  let finalMessage = lastMsg.content.trim();
  if (normalizedHistory.length > 0 && normalizedHistory[normalizedHistory.length - 1].role === 'user') {
    const trailingUser = normalizedHistory.pop()!;
    finalMessage = `${trailingUser.parts[0].text}\n${finalMessage}`;
  }

  // You.com Inference Router (GLM) is the primary assistant when configured;
  // Gemini/Upstage below remain fallbacks so chat never hard-fails on GLM.
  if (youComKey) {
    const glmMessages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
      { role: 'system', content: systemInstruction },
    ];
    for (const m of rawHistory) {
      const content = m.content.trim();
      if (content) glmMessages.push({ role: m.role, content });
    }
    glmMessages.push({ role: 'user', content: lastMsg.content.trim() });
    const glmStart = Date.now();
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), DEFAULT_YOU_COM_TIMEOUT_MS);
      let res: Response;
      try {
        res = await fetch(`${YOU_COM_BASE_URL}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-API-Key': youComKey,
            Authorization: `Bearer ${youComKey}`,
            'User-Agent': 'JuraganFX/1.0',
          },
          body: JSON.stringify({
            model: process.env.YDC_GLM_MODEL?.trim() || YOU_COM_GLM_MODEL,
            temperature: 0.3,
            max_tokens: 1200,
            messages: glmMessages,
          }),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      const data = (await res.json().catch(() => null)) as {
        choices?: Array<{ message?: { content?: string } }>;
        error?: { message?: string };
      } | null;
      const reply = data?.choices?.[0]?.message?.content?.trim();
      if (!res.ok || !reply) {
        throw new Error(data?.error?.message || `You.com GLM HTTP ${res.status}`);
      }
      await db.insert(aiUsageLogs).values({
        userId: null,
        scope: 'public_chatbot',
        provider: 'you-com',
        model: process.env.YDC_GLM_MODEL?.trim() || YOU_COM_GLM_MODEL,
        status: 'success',
        latencyMs: Date.now() - glmStart,
      });
      logPipelineEvent('info', {
        endpoint: 'public_chatbot',
        status: 'ok',
        aiProvider: 'you-com',
        aiModel: process.env.YDC_GLM_MODEL?.trim() || YOU_COM_GLM_MODEL,
        httpStatus: 200,
        aiKeyPresent: true,
        aiStatus: 'success',
        latencyMs: Date.now() - startMs,
      });
      return {
        reply,
        model: process.env.YDC_GLM_MODEL?.trim() || YOU_COM_GLM_MODEL,
        timestamp: new Date().toISOString(),
      };
    } catch (glmErr) {
      const safeMsg = redactSecrets(glmErr instanceof Error ? glmErr.message : 'You.com GLM failed');
      await db.insert(aiUsageLogs).values({
        userId: null,
        scope: 'public_chatbot',
        provider: 'you-com',
        model: process.env.YDC_GLM_MODEL?.trim() || YOU_COM_GLM_MODEL,
        status: 'error',
        latencyMs: Date.now() - glmStart,
        errorMessage: safeMsg,
      }).catch(() => undefined);
      logPipelineEvent('warn', {
        endpoint: 'public_chatbot',
        status: 'fallback_switch',
        aiProvider: 'you-com',
        aiModel: process.env.YDC_GLM_MODEL?.trim() || YOU_COM_GLM_MODEL,
        aiKeyPresent: true,
        aiStatus: 'provider_error',
        fallbackReason: 'you_com_glm_failed',
        latencyMs: Date.now() - startMs,
        errorMessage: `You.com GLM failed, falling back: ${safeMsg}`,
      });
      if (!geminiKey) {
        const outErr = new Error(
          lang === 'en'
            ? 'Unable to reach AI assistant right now.'
            : 'Asisten AI sedang mengalami gangguan sementara.'
        ) as Error & { statusCode?: number };
        outErr.statusCode = 502;
        throw outErr;
      }
    }
  }

  const upstageKey = process.env.UPSTAGE_API_KEY?.trim();
  const tryUpstageChatFallback = async (fallbackReason: string): Promise<{
    reply: string;
    model: string;
    timestamp: string;
  } | null> => {
    if (!upstageKey) return null;
    const upstageTimeoutMs = resolveUpstageTimeoutMs();
    logPipelineEvent('warn', {
      endpoint: 'public_chatbot',
      status: 'fallback_switch',
      aiProvider: 'upstage',
      aiModel: UPSTAGE_FALLBACK_MODEL,
      aiKeyPresent: true,
      aiStatus: 'rate_limited',
      httpStatus: null,
      timeoutMs: upstageTimeoutMs,
      fallbackReason,
      latencyMs: Date.now() - startMs,
      errorMessage: `Switching public chatbot to Upstage ${UPSTAGE_FALLBACK_MODEL} (${fallbackReason}, timeout=${upstageTimeoutMs}ms)`,
    });

    const chatMessages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
      { role: 'system', content: systemInstruction },
    ];
    for (const m of rawHistory) {
      const content = m.content.trim();
      if (content) {
        chatMessages.push({ role: m.role, content });
      }
    }
    chatMessages.push({ role: 'user', content: lastMsg.content.trim() });

    const upstageAttemptStart = Date.now();
    try {
      const fetched = await executeUpstageFetchWithTimeout({
        apiKey: upstageKey,
        timeoutMs: upstageTimeoutMs,
        emptyErrorMessage:
          lang === 'en' ? 'Empty response received from Upstage AI.' : 'Respons AI kosong dari Upstage API.',
        payload: {
          model: UPSTAGE_FALLBACK_MODEL,
          temperature: 0.3,
          messages: chatMessages,
        },
      });
      const totalLatencyMs = Date.now() - startMs;
      await db.insert(aiUsageLogs).values({
        userId: null,
        scope: 'public_chatbot',
        provider: 'upstage',
        model: UPSTAGE_FALLBACK_MODEL,
        status: 'success',
        latencyMs: fetched.upstageLatencyMs,
      });
      logPipelineEvent('info', {
        endpoint: 'public_chatbot',
        status: 'fallback_success',
        aiProvider: 'upstage',
        aiModel: UPSTAGE_FALLBACK_MODEL,
        httpStatus: fetched.httpStatus,
        timeoutMs: upstageTimeoutMs,
        fallbackReason,
        aiKeyPresent: true,
        aiStatus: 'success',
        latencyMs: totalLatencyMs,
      });
      return {
        reply: fetched.content.trim(),
        model: UPSTAGE_FALLBACK_MODEL,
        timestamp: new Date().toISOString(),
      };
    } catch (upstageErr) {
      const anyErr = upstageErr as { statusCode?: number; status?: number; isUpstageTimeout?: boolean } | null;
      const safeUpstageMsg = redactSecrets(
        upstageErr instanceof Error ? upstageErr.message : 'Upstage chat fallback failed'
      );
      const httpStatus = Number.isFinite(Number(anyErr?.statusCode ?? anyErr?.status))
        ? Number(anyErr?.statusCode ?? anyErr?.status)
        : null;
      const isTimeout = Boolean(anyErr?.isUpstageTimeout) || /timeout|timed out|aborted/i.test(safeUpstageMsg);
      const isRateLimited = httpStatus === 429 || /\b429\b|quota|rate.?limit/i.test(safeUpstageMsg);
      const upstageLatencyMs = Date.now() - upstageAttemptStart;
      const totalLatencyMs = Date.now() - startMs;
      await db.insert(aiUsageLogs).values({
        userId: null,
        scope: 'public_chatbot',
        provider: 'upstage',
        model: UPSTAGE_FALLBACK_MODEL,
        status: isTimeout ? 'timeout' : isRateLimited ? 'rate_limited' : 'error',
        latencyMs: upstageLatencyMs,
        errorMessage: safeUpstageMsg,
      });
      logPipelineEvent('warn', {
        endpoint: 'public_chatbot',
        status: isTimeout ? 'timeout' : isRateLimited ? 'rate_limited' : 'error',
        aiProvider: 'upstage',
        aiModel: UPSTAGE_FALLBACK_MODEL,
        aiKeyPresent: true,
        aiStatus: isTimeout ? 'timeout' : isRateLimited ? 'rate_limited' : 'provider_error',
        httpStatus,
        timeoutMs: upstageTimeoutMs,
        fallbackReason: isTimeout ? `${fallbackReason}_upstage_timeout` : `${fallbackReason}_upstage_failed`,
        latencyMs: totalLatencyMs,
        errorMessage: isTimeout
          ? `Upstage ${UPSTAGE_FALLBACK_MODEL} timed out (timeout=${upstageTimeoutMs}ms, upstageElapsed=${upstageLatencyMs}ms): ${safeUpstageMsg}`
          : `Upstage ${UPSTAGE_FALLBACK_MODEL} failed (HTTP ${httpStatus ?? 'N/A'}, timeout=${upstageTimeoutMs}ms): ${safeUpstageMsg}`,
      });
      return null;
    }
  };

  const nowMs = Date.now();
  const availableModels = modelChain.filter((m) => !isModelInCooldown(m, nowMs).inCooldown);
  if (availableModels.length === 0) {
    const rlStatus = getAiRateLimitStatus(modelChain);
    if (nowMs - lastGlobalCooldownLogAtMs >= COOLDOWN_LOG_THROTTLE_MS) {
      lastGlobalCooldownLogAtMs = nowMs;
      logPipelineEvent('warn', {
        endpoint: 'public_chatbot',
        status: 'cooldown_short_circuit',
        aiProvider: 'gemini',
        aiModel: modelChain.join(','),
        httpStatus: 429,
        fallbackReason: 'all_models_in_cooldown',
        aiKeyPresent: true,
        aiStatus: 'rate_limited',
        latencyMs: 0,
        errorMessage: rlStatus.message,
      });
    }
    const upstageChat = await tryUpstageChatFallback('all_gemini_models_in_cooldown');
    if (upstageChat) {
      return upstageChat;
    }
    const outErr = new Error(
      lang === 'en'
        ? `AI assistant temporarily rate-limited. Please retry in ${rlStatus.retryAfterSeconds}s.`
        : `Asisten AI sedang mencapai batas permintaan sementara. Coba lagi dalam ${rlStatus.retryAfterSeconds} detik.`
    ) as Error & { statusCode?: number };
    outErr.statusCode = 429;
    throw outErr;
  }

  let capturedChatRetryAfterHeader: string | null = null;
  const ai = new GoogleGenAI({
    apiKey: geminiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const res = await fetch(input, init);
        if (res.status === 429) {
          capturedChatRetryAfterHeader = res.headers?.get?.('retry-after') ?? null;
        }
        return res;
      }) as typeof fetch,
    },
  });

  let lastErr: unknown = null;
  let lastSwitchReason: string | null = availableModels.includes(primaryModel) ? null : 'primary_in_cooldown';

  for (let mIdx = 0; mIdx < availableModels.length; mIdx++) {
    const currentModel = availableModels[mIdx];
    const hasNextModel = mIdx < availableModels.length - 1;
    capturedChatRetryAfterHeader = null;
    try {
      const chat = ai.chats.create({
        model: currentModel,
        history: normalizedHistory,
        config: {
          systemInstruction,
        },
      });

      const response = await chat.sendMessage({ message: finalMessage });
      const replyText = response.text?.trim();
      if (!replyText) {
        throw new Error(
          lang === 'en'
            ? 'Empty response received from Gemini AI.'
            : 'Respons AI kosong dari Gemini API.'
        );
      }

      clearGeminiModelCooldown(currentModel);
      const latencyMs = Date.now() - startMs;
      await db.insert(aiUsageLogs).values({
        userId: null,
        scope: 'public_chatbot',
        provider: 'gemini',
        model: currentModel,
        status: 'success',
        latencyMs,
      });
      const isFallbackSuccess = currentModel !== primaryModel;
      logPipelineEvent('info', {
        endpoint: 'public_chatbot',
        status: isFallbackSuccess ? 'fallback_success' : 'ok',
        aiProvider: 'gemini',
        aiModel: currentModel,
        httpStatus: 200,
        fallbackReason: isFallbackSuccess ? lastSwitchReason || 'http_429_rate_limit' : null,
        aiKeyPresent: true,
        aiStatus: 'success',
        latencyMs,
      });

      return {
        reply: replyText,
        model: currentModel,
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      lastErr = err;
      const classified = classifyGeminiError(err, capturedChatRetryAfterHeader);
      const safeMsg = redactSecrets(classified.message);
      if (classified.kind === 'rate_limit') {
        lastSwitchReason = 'http_429_rate_limit';
        recordGeminiModel429(currentModel, classified.retryAfterMs);
        await db.insert(aiUsageLogs).values({
          userId: null,
          scope: 'public_chatbot',
          provider: 'gemini',
          model: currentModel,
          status: 'rate_limited',
          latencyMs: Date.now() - startMs,
          errorMessage: safeMsg,
        });
        logPipelineEvent('warn', {
          endpoint: 'public_chatbot',
          status: hasNextModel ? 'fallback_switch' : 'rate_limited',
          aiProvider: 'gemini',
          aiModel: currentModel,
          aiKeyPresent: true,
          aiStatus: 'rate_limited',
          httpStatus: 429,
          fallbackReason: hasNextModel ? 'http_429_rate_limit' : 'all_models_rate_limited',
          latencyMs: Date.now() - startMs,
          errorMessage: hasNextModel
            ? `HTTP 429 on ${currentModel}; switching to ${availableModels[mIdx + 1]}`
            : `HTTP 429 on ${currentModel}; all models rate-limited`,
        });
        if (hasNextModel) {
          continue;
        }
        const upstageChat = await tryUpstageChatFallback('gemini_429_quota_exhausted');
        if (upstageChat) {
          return upstageChat;
        }
        const outErr = new Error(
          lang === 'en'
            ? 'AI assistant temporarily rate-limited. Please try again shortly.'
            : 'Asisten AI sedang mencapai batas permintaan sementara. Silakan coba lagi sebentar.'
        ) as Error & { statusCode?: number };
        outErr.statusCode = 429;
        throw outErr;
      }

      const latencyMs = Date.now() - startMs;
      await db.insert(aiUsageLogs).values({
        userId: null,
        scope: 'public_chatbot',
        provider: 'gemini',
        model: currentModel,
        status: 'error',
        latencyMs,
        errorMessage: safeMsg,
      });
      logPipelineEvent('warn', {
        endpoint: 'public_chatbot',
        status: 'error',
        aiProvider: 'gemini',
        aiModel: currentModel,
        httpStatus: classified.httpStatus,
        fallbackReason: classified.kind,
        aiKeyPresent: true,
        aiStatus: classified.kind === 'timeout' ? 'timeout' : 'provider_error',
        latencyMs,
        errorMessage: `Non-fallback error (${classified.kind}, HTTP ${classified.httpStatus ?? 'N/A'}) on ${currentModel}: ${safeMsg}`,
      });
      if (isEligibleForUpstageFallback(classified)) {
        const upstageChat = await tryUpstageChatFallback('gemini_http_503');
        if (upstageChat) {
          return upstageChat;
        }
      }
      const outErr = new Error(
        lang === 'en'
          ? `Unable to reach AI assistant right now (${safeMsg}).`
          : `Asisten AI sedang mengalami gangguan sementara (${safeMsg}).`
      ) as Error & { statusCode?: number };
      outErr.statusCode = 502;
      throw outErr;
    }
  }

  const fallbackErrMsg = redactSecrets(lastErr instanceof Error ? lastErr.message : 'Gagal menghubungi layanan Gemini AI');
  const outErr = new Error(
    lang === 'en'
      ? `Unable to reach AI assistant right now (${fallbackErrMsg}).`
      : `Asisten AI sedang mengalami gangguan sementara (${fallbackErrMsg}).`
  ) as Error & { statusCode?: number };
  outErr.statusCode = 502;
  throw outErr;
}

// ---------------------------------------------------------------------------
// AI Market Analysis (Multi-Timeframe Summary) & AI Signal Validation Gate
// ---------------------------------------------------------------------------

export type AiSignalValidationDecision = 'APPROVED' | 'REJECTED' | 'WAITING' | 'UNAVAILABLE';
export type AiMarketBias = 'Bullish' | 'Bearish' | 'Neutral';

export interface AiConfidenceFactor {
  factor: string;
  impact: 'positive' | 'negative' | 'neutral';
  detail: string;
}

export interface SignalAiMetadata {
  aiMarketBias: AiMarketBias;
  aiValidation: AiSignalValidationDecision;
  aiConfidenceScore: number | null;
  aiConfidenceFactors?: AiConfidenceFactor[];
  idealEntryZone?: string | null;
  aiSummary: string;
  supportingFactors: string[];
  mainRisks: string[];
  invalidationConditions: string;
  rejectionReason: string | null;
  provider: string;
  model: string;
  isAiGenerated: boolean;
  aiStatus: AiExecutionStatus;
  analyzedAt: string;
  recordId?: number | null;
}

export interface PairAiMarketSummaryTimeframeRow {
  timeframe: 'M5' | 'M15';
  bias: AiMarketBias;
  price: number | null;
  rsi14: number | null;
  adx14: number | null;
  atr14: number | null;
  macdHistogram: number | null;
  ema20: number | null;
  ema50: number | null;
  ema200: number | null;
  bollingerPercentB: number | null;
  structureLabel: string;
  support: number | null;
  resistance: number | null;
  isStale: boolean;
  lastCandleAt: string | null;
}

export interface PairAiMarketSummaryDto {
  instrument: string;
  language: 'id' | 'en';
  aiMarketBias: AiMarketBias;
  aiAvailable: boolean;
  isAiGenerated: boolean;
  aiStatus: AiExecutionStatus | 'pending_refresh';
  cached: boolean;
  aiConfidenceScore: number | null;
  aiConfidenceFactors: AiConfidenceFactor[];
  timeframeAlignmentSummary: string;
  summary: string;
  supportLevels: number[];
  resistanceLevels: number[];
  breakoutRiskNote: string;
  entryZoneNote: string;
  mainRisks: string[];
  upcomingHighImpactEvents: Array<{
    title: string;
    currency: string;
    impact: string;
    eventTime: string;
  }>;
  timeframes: PairAiMarketSummaryTimeframeRow[];
  candleWatermark: string;
  analyzedAt: string;
  provider: string;
  model: string;
  errorMessage?: string | null;
  riskDisclosure: string;
}

const SIGNAL_AI_TFS: Array<'M5' | 'M15'> = ['M5', 'M15'];

function normalizeAiBias(raw: unknown, fallback: AiMarketBias = 'Neutral'): AiMarketBias {
  if (typeof raw !== 'string') return fallback;
  const v = raw.trim().toLowerCase();
  if (v === 'bullish' || v === 'buy') return 'Bullish';
  if (v === 'bearish' || v === 'sell') return 'Bearish';
  if (v === 'neutral' || v === 'ranging' || v === 'mixed') return 'Neutral';
  return fallback;
}

function normalizeValidationDecision(raw: unknown): Exclude<AiSignalValidationDecision, 'UNAVAILABLE'> {
  if (typeof raw !== 'string') return 'WAITING';
  const v = raw.trim().toUpperCase();
  if (v === 'APPROVE' || v === 'APPROVED') return 'APPROVED';
  if (v === 'REJECT' || v === 'REJECTED') return 'REJECTED';
  return 'WAITING';
}

function normalizeStringArray(raw: unknown, max = 5): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => (typeof item === 'string' ? redactSecrets(item.trim()) : ''))
    .filter(Boolean)
    .slice(0, max);
}

function normalizeConfidenceFactors(raw: unknown, max = 6): AiConfidenceFactor[] {
  if (!Array.isArray(raw)) return [];
  const out: AiConfidenceFactor[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const factor = typeof obj.factor === 'string' ? redactSecrets(obj.factor.trim()) : '';
    const detail = typeof obj.detail === 'string' ? redactSecrets(obj.detail.trim()) : '';
    const rawImpact = typeof obj.impact === 'string' ? obj.impact.trim().toLowerCase() : 'neutral';
    const impact: 'positive' | 'negative' | 'neutral' =
      rawImpact === 'positive' || rawImpact === 'negative' ? rawImpact : 'neutral';
    if (factor && detail) {
      out.push({ factor, impact, detail });
    }
    if (out.length >= max) break;
  }
  return out;
}

function deriveBiasFromSnapshot(snap: IndicatorSnapshot | null): AiMarketBias {
  if (!snap) return 'Neutral';
  if (snap.ema20 !== null && snap.ema50 !== null) {
    if (
      snap.lastClose > snap.ema20 &&
      snap.ema20 > snap.ema50 &&
      (snap.ema200 === null || snap.lastClose > snap.ema200 || snap.marketStructure.trend !== 'bearish')
    ) {
      return 'Bullish';
    }
    if (
      snap.lastClose < snap.ema20 &&
      snap.ema20 < snap.ema50 &&
      (snap.ema200 === null || snap.lastClose < snap.ema200 || snap.marketStructure.trend !== 'bullish')
    ) {
      return 'Bearish';
    }
  }
  if (snap.marketStructure.trend === 'bullish') return 'Bullish';
  if (snap.marketStructure.trend === 'bearish') return 'Bearish';
  return 'Neutral';
}

function buildCompactTfSummary(
  tf: 'M5' | 'M15',
  snap: IndicatorSnapshot | null,
  decimals: number,
  isStale: boolean,
  lastCandleAt: string | null
) {
  if (!snap) {
    return {
      timeframe: tf,
      available: false,
      isStale: true,
      bias: 'Neutral' as AiMarketBias,
      price: null,
      rsi14: null,
      adx14: null,
      plusDi: null,
      minusDi: null,
      atr14: null,
      atrPct: null,
      macdHistogram: null,
      ema20: null,
      ema50: null,
      ema200: null,
      distEma20Atr: null,
      bollingerPercentB: null,
      structureLabel: 'Unavailable',
      support: null,
      resistance: null,
      lastCandleAt,
    };
  }
  const price = Number(snap.lastClose.toFixed(decimals));
  const atr = snap.atr14 && snap.atr14 > 0 ? snap.atr14 : null;
  const distEma20Atr =
    atr && snap.ema20 !== null ? Number((Math.abs(snap.lastClose - snap.ema20) / atr).toFixed(2)) : null;
  return {
    timeframe: tf,
    available: true,
    isStale,
    bias: deriveBiasFromSnapshot(snap),
    price,
    rsi14: snap.rsi14 !== null ? Number(snap.rsi14.toFixed(2)) : null,
    adx14: snap.adx14 ? Number(snap.adx14.adx.toFixed(2)) : null,
    plusDi: snap.adx14 ? Number(snap.adx14.plusDi.toFixed(2)) : null,
    minusDi: snap.adx14 ? Number(snap.adx14.minusDi.toFixed(2)) : null,
    atr14: atr !== null ? Number(atr.toFixed(decimals)) : null,
    atrPct: snap.atrPct !== null ? Number(snap.atrPct.toFixed(3)) : null,
    macdHistogram: snap.macd ? Number(snap.macd.histogram.toFixed(decimals <= 2 ? 2 : 4)) : null,
    ema20: snap.ema20 !== null ? Number(snap.ema20.toFixed(decimals)) : null,
    ema50: snap.ema50 !== null ? Number(snap.ema50.toFixed(decimals)) : null,
    ema200: snap.ema200 !== null ? Number(snap.ema200.toFixed(decimals)) : null,
    distEma20Atr,
    bollingerPercentB: snap.bollinger ? Number(snap.bollinger.percentB.toFixed(3)) : null,
    structureLabel: snap.marketStructure.structureLabel,
    support:
      snap.supportLevels.length > 0
        ? Number(snap.supportLevels[snap.supportLevels.length - 1].toFixed(decimals))
        : null,
    resistance:
      snap.resistanceLevels.length > 0
        ? Number(snap.resistanceLevels[snap.resistanceLevels.length - 1].toFixed(decimals))
        : null,
    lastCandleAt,
  };
}

function buildExplainableMarketAudit(params: {
  direction?: 'BUY' | 'SELL';
  snap: IndicatorSnapshot;
  mtfRows: ReturnType<typeof buildCompactTfSummary>[];
  decimals: number;
  riskReward?: number;
  highImpactCount: number;
  lang?: 'id' | 'en';
}): {
  factors: AiConfidenceFactor[];
  baselineScore: number;
  idealEntryZone: string;
} {
  const { direction, snap, mtfRows, decimals, riskReward, highImpactCount, lang = 'id' } = params;
  const factors: AiConfidenceFactor[] = [];
  let score = 50;

  const targetBias: AiMarketBias | null =
    direction === 'BUY' ? 'Bullish' : direction === 'SELL' ? 'Bearish' : null;
  const availMtf = mtfRows.filter((r) => r.available && !r.isStale);
  const m15Row = mtfRows.find((r) => r.timeframe === 'M15');
  const m15Bias = m15Row?.bias ?? 'Neutral';
  const sameBiasCount = targetBias
    ? availMtf.filter((r) => r.bias === targetBias).length
    : Math.max(
        availMtf.filter((r) => r.bias === 'Bullish').length,
        availMtf.filter((r) => r.bias === 'Bearish').length
      );
  const oppBiasCount = targetBias
    ? availMtf.filter((r) => r.bias !== 'Neutral' && r.bias !== targetBias).length
    : Math.min(
        availMtf.filter((r) => r.bias === 'Bullish').length,
        availMtf.filter((r) => r.bias === 'Bearish').length
      );

  if (oppBiasCount === 0 && sameBiasCount >= 2) {
    score += 14;
    factors.push({
      factor: 'MTF Alignment (M5–M15)',
      impact: 'positive',
      detail:
        lang === 'id'
          ? `${sameBiasCount}/${availMtf.length} timeframe M5–M15 searah tanpa konflik trend.`
          : `${sameBiasCount}/${availMtf.length} M5–M15 timeframes aligned with zero conflict.`,
    });
  } else if (oppBiasCount > 0) {
    score -= 12;
    factors.push({
      factor: 'MTF Divergence',
      impact: 'negative',
      detail:
        lang === 'id'
          ? `Terdapat perbedaan bias antar timeframe M5–M15 (M15: ${m15Bias}).`
          : `Cross-timeframe divergence across M5–M15 (M15: ${m15Bias}).`,
    });
  } else {
    factors.push({
      factor: 'MTF Alignment (M5–M15)',
      impact: 'neutral',
      detail:
        lang === 'id'
          ? `${sameBiasCount}/${Math.max(1, availMtf.length)} timeframe mendukung bias utama (M15: ${m15Bias}).`
          : `${sameBiasCount}/${Math.max(1, availMtf.length)} timeframes support primary bias (M15: ${m15Bias}).`,
    });
  }

  const adxVal = snap.adx14?.adx ?? 0;
  if (adxVal >= 25) {
    score += 10;
    factors.push({
      factor: 'ADX Trend Strength',
      impact: 'positive',
      detail: `ADX ${adxVal.toFixed(1)} (>= 25) mengonfirmasi kekuatan trend.`,
    });
  } else if (adxVal >= 20) {
    score += 4;
    factors.push({
      factor: 'ADX Trend Strength',
      impact: 'neutral',
      detail: `ADX ${adxVal.toFixed(1)} moderat (20–25); tetap disiplin dengan SL.`,
    });
  } else {
    score -= 12;
    factors.push({
      factor: 'Weak / Sideways ADX',
      impact: 'negative',
      detail: `ADX ${adxVal.toFixed(1)} < 20 menandakan momentum trend lemah / ranging.`,
    });
  }

  const atr = snap.atr14 && snap.atr14 > 0 ? snap.atr14 : 0;
  const distAtr =
    atr > 0 && snap.ema20 !== null ? Math.abs(snap.lastClose - snap.ema20) / atr : null;
  const pctB = snap.bollinger?.percentB ?? null;
  if (distAtr !== null && distAtr <= 1.25 && (pctB === null || (pctB >= 0.15 && pctB <= 0.85))) {
    score += 8;
    factors.push({
      factor: 'Entry Proximity & Volatility',
      impact: 'positive',
      detail: `Jarak ke EMA20 ${distAtr.toFixed(2)} ATR (ideal, tidak mengejar harga).`,
    });
  } else if ((distAtr !== null && distAtr > 1.75) || (pctB !== null && (pctB > 0.92 || pctB < 0.08))) {
    score -= 10;
    factors.push({
      factor: 'Extension / Overbought Risk',
      impact: 'negative',
      detail: `Harga cukup jauh dari EMA20 (${distAtr?.toFixed(2) ?? '—'} ATR) atau mendekati batas Bollinger (%B ${pctB?.toFixed(2) ?? '—'}).`,
    });
  }

  if (snap.breakout?.falseBreakoutRisk) {
    score -= 14;
    factors.push({
      factor: 'False Breakout Warning',
      impact: 'negative',
      detail: 'Penutupan breakout lemah / penolakan wick berlawanan arah terdeteksi.',
    });
  }

  if (typeof riskReward === 'number') {
    if (riskReward >= 1.8) {
      score += 6;
      factors.push({
        factor: 'Risk/Reward & S/R Room',
        impact: 'positive',
        detail: `R:R terstruktur 1:${riskReward.toFixed(2)} dengan ruang gerak ke TP1.`,
      });
    } else if (riskReward < 1.5) {
      score -= 8;
      factors.push({
        factor: 'Tight Risk/Reward',
        impact: 'negative',
        detail: `R:R ${riskReward.toFixed(2)} di bawah standar optimal.`,
      });
    }
  }

  if (highImpactCount > 0) {
    score -= 6;
    factors.push({
      factor: 'Macro Event Volatility',
      impact: 'negative',
      detail: `${highImpactCount} rilis high-impact aktif dalam jendela pantauan.`,
    });
  }

  const ema20 = snap.ema20 ?? snap.lastClose;
  const zoneLow = (ema20 - atr * 0.25).toFixed(decimals);
  const zoneHigh = (ema20 + atr * 0.25).toFixed(decimals);
  const idealEntryZone =
    atr > 0
      ? `${zoneLow} – ${zoneHigh} (EMA20 ± 0.25 ATR)`
      : `${snap.lastClose.toFixed(decimals)}`;

  return {
    factors: factors.slice(0, 6),
    baselineScore: Math.max(10, Math.min(95, Math.round(score))),
    idealEntryZone,
  };
}

const SIGNAL_VALIDATION_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    aiMarketBias: { type: Type.STRING, enum: ['Bullish', 'Bearish', 'Neutral'] },
    decision: { type: Type.STRING, enum: ['APPROVE', 'REJECT', 'WAIT'] },
    aiConfidenceScore: { type: Type.INTEGER },
    aiConfidenceFactors: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          factor: { type: Type.STRING },
          impact: { type: Type.STRING, enum: ['positive', 'negative', 'neutral'] },
          detail: { type: Type.STRING },
        },
        required: ['factor', 'impact', 'detail'],
      },
    },
    idealEntryZone: { type: Type.STRING },
    aiSummary: { type: Type.STRING },
    supportingFactors: { type: Type.ARRAY, items: { type: Type.STRING } },
    mainRisks: { type: Type.ARRAY, items: { type: Type.STRING } },
    invalidationConditions: { type: Type.STRING },
    rejectionReason: { type: Type.STRING, nullable: true },
  },
  required: [
    'aiMarketBias',
    'decision',
    'aiConfidenceScore',
    'aiSummary',
    'supportingFactors',
    'mainRisks',
    'invalidationConditions',
  ],
};

const MARKET_SUMMARY_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    aiMarketBias: { type: Type.STRING, enum: ['Bullish', 'Bearish', 'Neutral'] },
    aiConfidenceScore: { type: Type.INTEGER },
    aiConfidenceFactors: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          factor: { type: Type.STRING },
          impact: { type: Type.STRING, enum: ['positive', 'negative', 'neutral'] },
          detail: { type: Type.STRING },
        },
        required: ['factor', 'impact', 'detail'],
      },
    },
    timeframeAlignmentSummary: { type: Type.STRING },
    summary: { type: Type.STRING },
    breakoutRiskNote: { type: Type.STRING },
    entryZoneNote: { type: Type.STRING },
    mainRisks: { type: Type.ARRAY, items: { type: Type.STRING } },
  },
  required: [
    'aiMarketBias',
    'timeframeAlignmentSummary',
    'summary',
    'breakoutRiskNote',
    'entryZoneNote',
    'mainRisks',
  ],
};

export async function validateTradingSignalWithAi(params: {
  instrument: string;
  timeframe: SupportedTimeframe;
  direction: 'BUY' | 'SELL';
  strategyCode: string;
  decimals: number;
  candleTime: Date;
  entryMin: number;
  entryMax: number;
  stopLoss: number;
  tp1: number;
  tp2: number;
  tp3: number;
  riskReward: number;
  confluenceScore: number;
  scoreBreakdown: Record<string, number>;
  technicalReasons: string[];
  invalidationConditions: string;
  snap: IndicatorSnapshot;
  isStale?: boolean;
  multiTimeframeSnapshots?: Partial<
    Record<'M5' | 'M15', { snap: IndicatorSnapshot | null; isStale: boolean; lastCandleAt: string | null }>
  >;
  upcomingEvents?: Array<{ title: string; currency: string; impact: string; eventTime: string }>;
}): Promise<{ meta: SignalAiMetadata; recordId: number | null }> {
  const symbol = params.instrument.trim().toUpperCase();
  const refKey = `val:${symbol}:${params.timeframe.toUpperCase()}:${params.direction}:${params.candleTime.toISOString()}`;
  const disclosure = RISK_DISCLOSURE_ID;

  // Deduplicate on exact (symbol, timeframe, direction, closed candle timestamp)
  const existingRows = await db
    .select()
    .from(aiAnalysisRecords)
    .where(and(eq(aiAnalysisRecords.scope, 'signal_validation'), eq(aiAnalysisRecords.referenceKey, refKey)))
    .orderBy(desc(aiAnalysisRecords.createdAt))
    .limit(1);

  if (existingRows.length > 0) {
    const existing = existingRows[0];
    const sj = (existing.structuredJson || {}) as Record<string, unknown>;
    const cachedDecision = sj.aiValidation as AiSignalValidationDecision | undefined;
    const cachedStatus = typeof sj.aiStatus === 'string' ? sj.aiStatus : '';
    const ageMs = Date.now() - existing.createdAt.getTime();
    const rateLimitRecovered =
      cachedStatus === 'rate_limited' && !getAiRateLimitStatus().isRateLimited;
    const missingKeyNowReady =
      cachedStatus === 'missing_api_key' && Boolean(process.env.GEMINI_API_KEY?.trim());
    if (
      cachedDecision &&
      (cachedDecision !== 'UNAVAILABLE' ||
        (ageMs < 3 * 60 * 1000 && !rateLimitRecovered && !missingKeyNowReady))
    ) {
      return {
        recordId: existing.id,
        meta: {
          aiMarketBias: normalizeAiBias(sj.aiMarketBias, deriveBiasFromSnapshot(params.snap)),
          aiValidation: cachedDecision,
          aiConfidenceScore: typeof sj.aiConfidenceScore === 'number' ? sj.aiConfidenceScore : null,
          aiConfidenceFactors: normalizeConfidenceFactors(sj.aiConfidenceFactors),
          idealEntryZone: typeof sj.idealEntryZone === 'string' ? sj.idealEntryZone : null,
          aiSummary: typeof sj.aiSummary === 'string' ? sj.aiSummary : existing.summary,
          supportingFactors: normalizeStringArray(sj.supportingFactors, 5),
          mainRisks: normalizeStringArray(sj.mainRisks, 5),
          invalidationConditions:
            typeof sj.invalidationConditions === 'string'
              ? sj.invalidationConditions
              : params.invalidationConditions,
          rejectionReason: typeof sj.rejectionReason === 'string' ? sj.rejectionReason : null,
          provider: existing.provider,
          model: existing.model,
          isAiGenerated: existing.isAiGenerated,
          aiStatus: (typeof sj.aiStatus === 'string' ? sj.aiStatus : existing.isAiGenerated ? 'success' : 'provider_error') as AiExecutionStatus,
          analyzedAt: existing.createdAt.toISOString(),
          recordId: existing.id,
        },
      };
    }
  }

  const deterministicBias = deriveBiasFromSnapshot(params.snap);

  // Reject stale / incomplete market telemetry before touching AI
  if (
    params.isStale ||
    !Number.isFinite(params.snap.lastClose) ||
    params.snap.lastClose <= 0 ||
    !params.snap.atr14 ||
    params.snap.atr14 <= 0
  ) {
    const reason = 'Data candle atau volatilitas ATR tidak lengkap/stale; sinyal ditolak oleh AI gate.';
    const meta: SignalAiMetadata = {
      aiMarketBias: deterministicBias,
      aiValidation: 'REJECTED',
      aiConfidenceScore: null,
      aiConfidenceFactors: [
        { factor: 'OHLCV Telemetry', impact: 'negative', detail: 'Data candle stale atau ATR tidak valid.' },
      ],
      idealEntryZone: null,
      aiSummary: reason,
      supportingFactors: [],
      mainRisks: ['Data OHLCV stale atau ATR tidak valid'],
      invalidationConditions: params.invalidationConditions,
      rejectionReason: reason,
      provider: 'rule_based',
      model: 'deterministic',
      isAiGenerated: false,
      aiStatus: 'no_market_data',
      analyzedAt: new Date().toISOString(),
    };
    const [saved] = await db
      .insert(aiAnalysisRecords)
      .values({
        scope: 'signal_validation',
        referenceKey: refKey,
        userId: null,
        language: 'id',
        provider: 'rule_based',
        model: 'deterministic',
        isAiGenerated: false,
        fallbackRuleBased: true,
        title: `${symbol} ${params.timeframe} ${params.direction} — REJECTED (Stale Data)`,
        summary: reason,
        structuredJson: {
          ...meta,
          instrument: symbol,
          timeframe: params.timeframe,
          direction: params.direction,
          strategyCode: params.strategyCode,
          technicalConfluenceScore: params.confluenceScore,
          candleTime: params.candleTime.toISOString(),
          signalId: null,
        },
        riskDisclosure: disclosure,
      })
      .returning();
    meta.recordId = saved.id;
    return { meta, recordId: saved.id };
  }

  const mtfPayload = SIGNAL_AI_TFS.map((tf) => {
    const entry = params.multiTimeframeSnapshots?.[tf];
    if (entry) {
      return buildCompactTfSummary(tf, entry.snap, params.decimals, entry.isStale, entry.lastCandleAt);
    }
    if (tf === params.timeframe) {
      return buildCompactTfSummary(tf, params.snap, params.decimals, false, params.candleTime.toISOString());
    }
    return buildCompactTfSummary(tf, null, params.decimals, true, null);
  });

  const highImpactEvents = (params.upcomingEvents || []).filter((e) => e.impact === 'high');
  const auditBaseline = buildExplainableMarketAudit({
    direction: params.direction,
    snap: params.snap,
    mtfRows: mtfPayload,
    decimals: params.decimals,
    riskReward: params.riskReward,
    highImpactCount: highImpactEvents.length,
    lang: 'id',
  });

  const promptData = {
    instrument: symbol,
    timeframe: params.timeframe,
    candidateSetup: {
      direction: params.direction,
      strategyCode: params.strategyCode,
      entryZone: [params.entryMin, params.entryMax],
      idealEntryZoneHint: auditBaseline.idealEntryZone,
      stopLoss: params.stopLoss,
      tp1: params.tp1,
      tp2: params.tp2,
      tp3: params.tp3,
      riskReward: params.riskReward,
      technicalConfluenceScore: params.confluenceScore,
      scoreBreakdown: params.scoreBreakdown,
      technicalReasons: params.technicalReasons.slice(0, 6),
      invalidationConditions: params.invalidationConditions,
    },
    multiTimeframeIndicators: mtfPayload,
    explainableTelemetryFactors: auditBaseline.factors,
    upcomingEvents: (params.upcomingEvents || []).slice(0, 6),
  };

  const llm = await invokeStructuredLlm({
    userId: null,
    scope: 'signal_validation',
    preCheckedAccess: true,
    dedupeKey: refKey,
    bypassCache: true,
    responseSchema: SIGNAL_VALIDATION_SCHEMA,
    systemPrompt: `You are the senior quantitative trading risk officer for Juragan FX. Critically audit a proposed ${params.direction} signal on ${symbol} (${params.timeframe}) strictly using the verified OHLCV indicator telemetry across M5 and M15 ONLY (never expect or reference other timeframes), Support/Resistance, R:R, and economic calendar events in INPUT DATA.
Rules:
1. Never invent prices, news, or indicators not present in INPUT DATA.
2. Evaluate: M5–M15 multi-timeframe alignment, trend (EMA 20/50/200), momentum (RSI/MACD), trend strength (ADX/+DI/-DI), volatility/chasing risk (distance from EMA20 in ATR & Bollinger %B), false breakout risk, SL room vs ATR, S/R blocking TP1, and high-impact news volatility risk.
3. Choose decision:
   - "APPROVE" ONLY if setup quality is solid, aligned across M5–M15, not overly chased, and free of critical contradictions/event spikes.
   - "WAIT" if direction has merit but entry is extended/early or M5–M15 timeframe confirmation is mixed/conflicting.
   - "REJECT" if setup conflicts with M15 trend, choppy ranging regime, false breakout risk, blocked by nearby S/R, or unsafe around high-impact news.
4. Provide an independent, honest, explainable "aiConfidenceScore" (0-100) backed by specific "aiConfidenceFactors" (do NOT clone technicalConfluenceScore blindly or use arbitrary numbers).
5. Provide concise Indonesian explanations (1-2 sentences for aiSummary) and "idealEntryZone" grounded in INPUT DATA.`,
    userPrompt: JSON.stringify(promptData),
  });

  const nowIso = new Date().toISOString();

  if (!llm.ok || !llm.data) {
    // CRITICAL RULE: NEVER auto-approve when AI is unavailable/failed/timed out/rate-limited
    const safeError = redactSecrets(llm.error || 'Layanan validasi AI tidak tersedia.');
    const isRateLimited = llm.aiStatus === 'rate_limited';
    const meta: SignalAiMetadata = {
      aiMarketBias: deterministicBias,
      aiValidation: 'UNAVAILABLE',
      aiConfidenceScore: null,
      aiConfidenceFactors: auditBaseline.factors,
      idealEntryZone: auditBaseline.idealEntryZone,
      aiSummary: isRateLimited
        ? `Gemini AI Rate Limit (HTTP 429): ${safeError}. Publikasi sinyal ditahan otomatis sambil menunggu pemulihan kuota.`
        : `AI Unavailable (${safeError}). Publikasi sinyal ditahan karena validasi Gemini AI belum tersedia.`,
      supportingFactors: [],
      mainRisks: [
        isRateLimited
          ? 'Kuota permintaan Gemini AI mencapai batas sementara (HTTP 429); sistem menerapkan backoff & cache otomatis.'
          : 'Validasi AI tidak aktif atau mengalami timeout; sinyal ditahan hingga konfirmasi AI tersedia.',
      ],
      invalidationConditions: params.invalidationConditions,
      rejectionReason: isRateLimited
        ? `Gemini HTTP 429 Rate Limit: ${safeError}`
        : `AI Unavailable: ${safeError}`,
      provider: llm.provider,
      model: llm.model,
      isAiGenerated: false,
      aiStatus: llm.aiStatus,
      analyzedAt: nowIso,
    };

    const [saved] = await db
      .insert(aiAnalysisRecords)
      .values({
        scope: 'signal_validation',
        referenceKey: refKey,
        userId: null,
        language: 'id',
        provider: llm.provider,
        model: llm.model,
        isAiGenerated: false,
        fallbackRuleBased: true,
        title: `${symbol} ${params.timeframe} ${params.direction} — AI UNAVAILABLE`,
        summary: meta.aiSummary,
        structuredJson: {
          ...meta,
          instrument: symbol,
          timeframe: params.timeframe,
          direction: params.direction,
          strategyCode: params.strategyCode,
          technicalConfluenceScore: params.confluenceScore,
          candleTime: params.candleTime.toISOString(),
          signalId: null,
        },
        riskDisclosure: disclosure,
      })
      .returning();
    meta.recordId = saved.id;
    return { meta, recordId: saved.id };
  }

  const aiDecision = normalizeValidationDecision(llm.data.decision);
  const aiMarketBias = normalizeAiBias(llm.data.aiMarketBias, deterministicBias);
  const rawScore = Number(llm.data.aiConfidenceScore);
  const aiConfidenceScore = Number.isFinite(rawScore)
    ? Math.max(0, Math.min(100, Math.round(rawScore)))
    : auditBaseline.baselineScore;
  const parsedFactors = normalizeConfidenceFactors(llm.data.aiConfidenceFactors, 6);
  const aiConfidenceFactors = parsedFactors.length > 0 ? parsedFactors : auditBaseline.factors;
  const idealEntryZone =
    typeof llm.data.idealEntryZone === 'string' && llm.data.idealEntryZone.trim()
      ? redactSecrets(llm.data.idealEntryZone.trim())
      : auditBaseline.idealEntryZone;
  const aiSummary =
    typeof llm.data.aiSummary === 'string' && llm.data.aiSummary.trim()
      ? redactSecrets(llm.data.aiSummary.trim())
      : `Validasi AI (${aiDecision}) untuk ${symbol} ${params.direction} (${params.timeframe}).`;
  const supportingFactors = normalizeStringArray(llm.data.supportingFactors, 5);
  const mainRisks = normalizeStringArray(llm.data.mainRisks, 5);
  const invalidationConditions =
    typeof llm.data.invalidationConditions === 'string' && llm.data.invalidationConditions.trim()
      ? redactSecrets(llm.data.invalidationConditions.trim())
      : params.invalidationConditions;
  const rawRej =
    typeof llm.data.rejectionReason === 'string' && llm.data.rejectionReason.trim()
      ? redactSecrets(llm.data.rejectionReason.trim())
      : null;
  const rejectionReason =
    aiDecision === 'APPROVED' ? null : rawRej || aiSummary;

  const meta: SignalAiMetadata = {
    aiMarketBias,
    aiValidation: aiDecision,
    aiConfidenceScore,
    aiConfidenceFactors,
    idealEntryZone,
    aiSummary,
    supportingFactors,
    mainRisks,
    invalidationConditions,
    rejectionReason,
    provider: llm.provider,
    model: llm.model,
    isAiGenerated: true,
    aiStatus: 'success',
    analyzedAt: nowIso,
  };

  const [saved] = await db
    .insert(aiAnalysisRecords)
    .values({
      scope: 'signal_validation',
      referenceKey: refKey,
      userId: null,
      language: 'id',
      provider: llm.provider,
      model: llm.model,
      isAiGenerated: true,
      fallbackRuleBased: false,
      title: `${symbol} ${params.timeframe} ${params.direction} — ${aiDecision}`,
      summary: aiSummary,
      structuredJson: {
        ...meta,
        instrument: symbol,
        timeframe: params.timeframe,
        direction: params.direction,
        strategyCode: params.strategyCode,
        technicalConfluenceScore: params.confluenceScore,
        candleTime: params.candleTime.toISOString(),
        signalId: null,
      },
      riskDisclosure: disclosure,
    })
    .returning();
  meta.recordId = saved.id;
  return { meta, recordId: saved.id };
}

export async function linkAiValidationRecordToSignal(
  recordId: number | null | undefined,
  signalId: number
): Promise<void> {
  if (!recordId || !signalId) return;
  const [row] = await db
    .select()
    .from(aiAnalysisRecords)
    .where(eq(aiAnalysisRecords.id, recordId))
    .limit(1);
  if (!row) return;
  const nextJson = {
    ...(row.structuredJson || {}),
    signalId,
  };
  await db
    .update(aiAnalysisRecords)
    .set({ structuredJson: nextJson })
    .where(eq(aiAnalysisRecords.id, recordId));
}

async function collectPairMultiTimeframeContext(instrument: string) {
  const symbol = instrument.trim().toUpperCase() === 'BTC/USD' ? 'BTC/USD' : 'XAU/USD';
  const [instRow] = await db
    .select()
    .from(marketInstruments)
    .where(eq(marketInstruments.symbol, symbol))
    .limit(1);
  const decimals = instRow?.decimals ?? (symbol === 'BTC/USD' ? 1 : 2);

  const now = new Date();
  const upcomingHorizon = new Date(now.getTime() + 24 * 3600 * 1000);
  const pastWindow = new Date(now.getTime() - 2 * 3600 * 1000);
  const eventsRaw = await db
    .select()
    .from(economicEvents)
    .where(and(gte(economicEvents.eventTime, pastWindow), lte(economicEvents.eventTime, upcomingHorizon)))
    .orderBy(economicEvents.eventTime)
    .limit(12);

  const relevantEvents = eventsRaw
    .filter((ev) => {
      const c = ev.currency.toUpperCase();
      return c === 'USD' || symbol.includes(c) || ev.impact === 'high';
    })
    .slice(0, 6)
    .map((ev) => ({
      title: ev.title,
      currency: ev.currency,
      impact: ev.impact,
      eventTime: ev.eventTime.toISOString(),
    }));

  const tfSnapshots: Record<'M5' | 'M15', { snap: IndicatorSnapshot | null; isStale: boolean; lastCandleAt: string | null }> = {
    M5: { snap: null, isStale: true, lastCandleAt: null },
    M15: { snap: null, isStale: true, lastCandleAt: null },
  };

  for (const tf of SIGNAL_AI_TFS) {
    const stored = await getStoredCandles(symbol, tf, 220);
    const closed = stored.bars.filter((b) => b.isClosed !== false);
    const snap = closed.length >= 30 ? computeIndicatorSnapshot(closed) : null;
    tfSnapshots[tf] = {
      snap,
      isStale: stored.validation.isStale,
      lastCandleAt: stored.validation.lastCandleAt,
    };
  }

  const tfRows: PairAiMarketSummaryTimeframeRow[] = SIGNAL_AI_TFS.map((tf) => {
    const entry = tfSnapshots[tf];
    const compact = buildCompactTfSummary(tf, entry.snap, decimals, entry.isStale, entry.lastCandleAt);
    return {
      timeframe: tf,
      bias: compact.bias,
      price: compact.price,
      rsi14: compact.rsi14,
      adx14: compact.adx14,
      atr14: compact.atr14,
      macdHistogram: compact.macdHistogram,
      ema20: compact.ema20,
      ema50: compact.ema50,
      ema200: compact.ema200,
      bollingerPercentB: compact.bollingerPercentB,
      structureLabel: compact.structureLabel,
      support: compact.support,
      resistance: compact.resistance,
      isStale: entry.isStale,
      lastCandleAt: entry.lastCandleAt,
    };
  });

  const m15Snap = tfSnapshots.M15.snap;
  const refSnap = m15Snap || tfSnapshots.M5.snap;

  const supportLevels = Array.from(
    new Set(
      [...(m15Snap?.supportLevels || [])]
        .map((n) => Number(n.toFixed(decimals)))
    )
  )
    .sort((a, b) => a - b)
    .slice(-4);
  const resistanceLevels = Array.from(
    new Set(
      [...(m15Snap?.resistanceLevels || [])]
        .map((n) => Number(n.toFixed(decimals)))
    )
  )
    .sort((a, b) => a - b)
    .slice(0, 4);

  const candleWatermark = SIGNAL_AI_TFS.map(
    (tf) => `${tf}:${tfSnapshots[tf].lastCandleAt || 'none'}`
  ).join('|');

  const bullVotes = tfRows.filter((r) => r.bias === 'Bullish').length;
  const bearVotes = tfRows.filter((r) => r.bias === 'Bearish').length;
  const fallbackBias: AiMarketBias =
    bullVotes >= 2 || (bullVotes > bearVotes && deriveBiasFromSnapshot(m15Snap) === 'Bullish')
      ? 'Bullish'
      : bearVotes >= 2 || (bearVotes > bullVotes && deriveBiasFromSnapshot(m15Snap) === 'Bearish')
      ? 'Bearish'
      : 'Neutral';

  const compactRows = SIGNAL_AI_TFS.map((tf) => {
    const entry = tfSnapshots[tf];
    return buildCompactTfSummary(tf, entry.snap, decimals, entry.isStale, entry.lastCandleAt);
  });

  return {
    symbol,
    decimals,
    tfSnapshots,
    tfRows,
    compactRows,
    refSnap,
    supportLevels,
    resistanceLevels,
    relevantEvents,
    candleWatermark,
    fallbackBias,
  };
}

export async function getOrRefreshPairAiMarketSummary(params: {
  userId: number | null;
  instrument: string;
  language?: 'id' | 'en';
  forceRefresh?: boolean;
}): Promise<PairAiMarketSummaryDto> {
  const lang: 'id' | 'en' = params.language === 'en' ? 'en' : 'id';
  const disclosure = lang === 'id' ? RISK_DISCLOSURE_ID : RISK_DISCLOSURE_EN;
  const ctx = await collectPairMultiTimeframeContext(params.instrument);
  const refKey = `summary:${ctx.symbol}:${lang}`;
  const cfg = await getAiRuntimeConfig();

  if (!params.forceRefresh) {
    const [latestCached] = await db
      .select()
      .from(aiAnalysisRecords)
      .where(and(eq(aiAnalysisRecords.scope, 'signal_market_summary'), eq(aiAnalysisRecords.referenceKey, refKey)))
      .orderBy(desc(aiAnalysisRecords.createdAt))
      .limit(1);

    if (latestCached) {
      const sj = (latestCached.structuredJson || {}) as Record<string, unknown>;
      const ageMs = Date.now() - latestCached.createdAt.getTime();
      if (sj.candleWatermark === ctx.candleWatermark || ageMs < 15 * 60 * 1000) {
        return {
          instrument: ctx.symbol,
          language: lang,
          aiMarketBias: normalizeAiBias(sj.aiMarketBias, ctx.fallbackBias),
          aiAvailable: Boolean(latestCached.isAiGenerated),
          isAiGenerated: Boolean(latestCached.isAiGenerated),
          aiStatus: (typeof sj.aiStatus === 'string'
            ? sj.aiStatus
            : latestCached.isAiGenerated
            ? 'success'
            : 'missing_api_key') as AiExecutionStatus,
          cached: true,
          aiConfidenceScore: typeof sj.aiConfidenceScore === 'number' ? sj.aiConfidenceScore : null,
          aiConfidenceFactors: normalizeConfidenceFactors(sj.aiConfidenceFactors),
          timeframeAlignmentSummary:
            typeof sj.timeframeAlignmentSummary === 'string' ? sj.timeframeAlignmentSummary : '',
          summary: latestCached.summary,
          supportLevels: Array.isArray(sj.supportLevels) ? (sj.supportLevels as number[]) : ctx.supportLevels,
          resistanceLevels: Array.isArray(sj.resistanceLevels)
            ? (sj.resistanceLevels as number[])
            : ctx.resistanceLevels,
          breakoutRiskNote: typeof sj.breakoutRiskNote === 'string' ? sj.breakoutRiskNote : '',
          entryZoneNote: typeof sj.entryZoneNote === 'string' ? sj.entryZoneNote : '',
          mainRisks: normalizeStringArray(sj.mainRisks, 5),
          upcomingHighImpactEvents: ctx.relevantEvents,
          timeframes: ctx.tfRows,
          candleWatermark: ctx.candleWatermark,
          analyzedAt: latestCached.createdAt.toISOString(),
          provider: latestCached.provider,
          model: latestCached.model,
          errorMessage: typeof sj.errorMessage === 'string' ? sj.errorMessage : null,
          riskDisclosure: latestCached.riskDisclosure || disclosure,
        };
      }
    }
  } else if (params.userId !== null) {
    // Enforce membership & daily AI quota BEFORE checking market data completeness
    await verifyAiAccessAndQuota(params.userId, 'signal_market_summary', cfg);
  }

  const alignedCount = ctx.tfRows.filter((r) => r.bias === ctx.fallbackBias && ctx.fallbackBias !== 'Neutral').length;
  const baseAlignmentStr =
    lang === 'id'
      ? `${alignedCount}/4 timeframe (M5–M15) searah (${ctx.fallbackBias})`
      : `${alignedCount}/4 timeframes (M5–M15) aligned (${ctx.fallbackBias})`;

  if (!ctx.refSnap) {
    return {
      instrument: ctx.symbol,
      language: lang,
      aiMarketBias: 'Neutral',
      aiAvailable: false,
      isAiGenerated: false,
      aiStatus: 'no_market_data',
      cached: false,
      aiConfidenceScore: null,
      aiConfidenceFactors: [],
      timeframeAlignmentSummary: baseAlignmentStr,
      summary:
        lang === 'id'
          ? `Data OHLCV untuk ${ctx.symbol} belum cukup untuk dianalisis.`
          : `Insufficient OHLCV candles available for ${ctx.symbol}.`,
      supportLevels: [],
      resistanceLevels: [],
      breakoutRiskNote: '',
      entryZoneNote: '',
      mainRisks: [],
      upcomingHighImpactEvents: ctx.relevantEvents,
      timeframes: ctx.tfRows,
      candleWatermark: ctx.candleWatermark,
      analyzedAt: new Date().toISOString(),
      provider: 'rule_based',
      model: 'deterministic',
      errorMessage: 'Insufficient market candles',
      riskDisclosure: disclosure,
    };
  }

  const auditBaseline = buildExplainableMarketAudit({
    snap: ctx.refSnap,
    mtfRows: ctx.compactRows,
    decimals: ctx.decimals,
    highImpactCount: ctx.relevantEvents.filter((e) => e.impact === 'high').length,
    lang,
  });

  // Non-refresh read without valid cache: do NOT call Gemini automatically on GET polls
  if (!params.forceRefresh) {
    const statusHint: PairAiMarketSummaryDto['aiStatus'] = !cfg.enabled
      ? 'disabled'
      : !cfg.keyPresentForProvider
      ? 'missing_api_key'
      : 'pending_refresh';
    return {
      instrument: ctx.symbol,
      language: lang,
      aiMarketBias: ctx.fallbackBias,
      aiAvailable: false,
      isAiGenerated: false,
      aiStatus: statusHint,
      cached: false,
      aiConfidenceScore: auditBaseline.baselineScore,
      aiConfidenceFactors: auditBaseline.factors,
      timeframeAlignmentSummary: baseAlignmentStr,
      summary:
        statusHint === 'missing_api_key' || statusHint === 'disabled'
          ? lang === 'id'
            ? 'AI Market Summary tidak aktif di server (AI Unavailable). Menampilkan ringkasan teknikal multi-timeframe M5–M15 berbasis OHLCV.'
            : 'AI Market Summary is unavailable on the server. Showing verified M5–M15 OHLCV technical summary.'
          : lang === 'id'
          ? 'Klik "Perbarui Analisis AI" untuk menghasilkan ringkasan pasar multi-timeframe M5–M15 terbaru dengan Gemini.'
          : 'Click "Refresh AI Analysis" to generate a multi-timeframe M5–M15 market summary with Gemini.',
      supportLevels: ctx.supportLevels,
      resistanceLevels: ctx.resistanceLevels,
      breakoutRiskNote:
        lang === 'id'
          ? 'Konfirmasi penutupan candle & ADX >= 20 diperlukan sebelum mengikuti breakout.'
          : 'Confirm candle close and ADX >= 20 before entering breakouts.',
      entryZoneNote:
        lang === 'id'
          ? `Area entry ideal di sekitar ${auditBaseline.idealEntryZone}; hindari mengejar harga yang terlalu jauh dari EMA 20.`
          : `Prefer pullback zones near ${auditBaseline.idealEntryZone} and avoid chasing extended moves.`,
      mainRisks: ctx.relevantEvents
        .filter((e) => e.impact === 'high')
        .map((e) => `${e.currency} High-Impact: ${e.title}`),
      upcomingHighImpactEvents: ctx.relevantEvents,
      timeframes: ctx.tfRows,
      candleWatermark: ctx.candleWatermark,
      analyzedAt: new Date().toISOString(),
      provider: 'rule_based',
      model: 'deterministic',
      errorMessage:
        statusHint === 'missing_api_key'
          ? 'GEMINI_API_KEY belum dikonfigurasi'
          : statusHint === 'disabled'
          ? 'AI analysis disabled'
          : null,
      riskDisclosure: disclosure,
    };
  }

  const llm = await invokeStructuredLlm({
    userId: params.userId,
    scope: 'signal_market_summary',
    preCheckedAccess: true,
    dedupeKey: `summary:${ctx.symbol}:${lang}:${ctx.candleWatermark}`,
    bypassCache: Boolean(params.forceRefresh),
    responseSchema: MARKET_SUMMARY_SCHEMA,
    systemPrompt: `You are Juragan FX's senior quantitative market strategist. Produce a disciplined Multi-Timeframe (M5, M15, M30, and H1 ONLY — never reference or require timeframes above H1) market summary for ${ctx.symbol} strictly from the verified OHLCV indicator metrics, Support/Resistance levels, and economic calendar events provided in INPUT DATA.
Rules:
- Never fabricate prices, news, or economic numbers.
- State clearly whether M5/M15/M30/H1 are aligned or conflicted, assess breakout vs false breakout risk (ADX, %B, EMA20 extension), note ideal entry zone (${auditBaseline.idealEntryZone}) vs late chasing risk, and highlight upcoming high-impact events.
- Compute an explainable "aiConfidenceScore" (0-100) backed by specific "aiConfidenceFactors".
- Language: ${lang === 'id' ? 'Indonesian' : 'English'}.`,
    userPrompt: JSON.stringify({
      instrument: ctx.symbol,
      timeframes: ctx.tfRows,
      supportLevels: ctx.supportLevels,
      resistanceLevels: ctx.resistanceLevels,
      explainableTelemetryFactors: auditBaseline.factors,
      idealEntryZoneHint: auditBaseline.idealEntryZone,
      upcomingEvents: ctx.relevantEvents,
    }),
  });

  const nowIso = new Date().toISOString();
  if (!llm.ok || !llm.data) {
    const safeErr = redactSecrets(llm.error || 'AI service unavailable');
    const isRateLimited = llm.aiStatus === 'rate_limited';
    return {
      instrument: ctx.symbol,
      language: lang,
      aiMarketBias: ctx.fallbackBias,
      aiAvailable: false,
      isAiGenerated: false,
      aiStatus: llm.aiStatus,
      cached: false,
      aiConfidenceScore: null,
      aiConfidenceFactors: auditBaseline.factors,
      timeframeAlignmentSummary: baseAlignmentStr,
      summary: isRateLimited
        ? lang === 'id'
          ? `Gemini AI Rate Limit (HTTP 429): ${safeErr} Menampilkan ringkasan teknikal M5–M15 terverifikasi untuk ${ctx.symbol} (${ctx.fallbackBias}).`
          : `Gemini AI Rate Limit (HTTP 429): ${safeErr} Showing verified M5–M15 technical summary for ${ctx.symbol} (${ctx.fallbackBias}).`
        : lang === 'id'
        ? `AI Unavailable (${safeErr}). Ringkasan kuantitatif teknikal: bias dominan ${ctx.fallbackBias} pada ${ctx.symbol}.`
        : `AI Unavailable (${safeErr}). Technical summary: ${ctx.symbol} bias ${ctx.fallbackBias}.`,
      supportLevels: ctx.supportLevels,
      resistanceLevels: ctx.resistanceLevels,
      breakoutRiskNote:
        lang === 'id'
          ? 'Validasi breakout membutuhkan ADX >= 20 dan penutupan candle di luar level struktur.'
          : 'Breakout confirmation requires ADX >= 20 and clean candle close beyond structure.',
      entryZoneNote:
        lang === 'id'
          ? `Tunggu konfirmasi struktur atau area pullback di dekat ${auditBaseline.idealEntryZone}.`
          : `Wait for structure confirmation or pullback near ${auditBaseline.idealEntryZone}.`,
      mainRisks: [safeErr],
      upcomingHighImpactEvents: ctx.relevantEvents,
      timeframes: ctx.tfRows,
      candleWatermark: ctx.candleWatermark,
      analyzedAt: nowIso,
      provider: llm.provider,
      model: llm.model,
      errorMessage: safeErr,
      riskDisclosure: disclosure,
    };
  }

  const aiMarketBias = normalizeAiBias(llm.data.aiMarketBias, ctx.fallbackBias);
  const rawScore = Number(llm.data.aiConfidenceScore);
  const aiConfidenceScore = Number.isFinite(rawScore)
    ? Math.max(0, Math.min(100, Math.round(rawScore)))
    : auditBaseline.baselineScore;
  const parsedFactors = normalizeConfidenceFactors(llm.data.aiConfidenceFactors, 6);
  const aiConfidenceFactors = parsedFactors.length > 0 ? parsedFactors : auditBaseline.factors;
  const timeframeAlignmentSummary =
    typeof llm.data.timeframeAlignmentSummary === 'string' && llm.data.timeframeAlignmentSummary.trim()
      ? redactSecrets(llm.data.timeframeAlignmentSummary.trim())
      : baseAlignmentStr;
  const summary =
    typeof llm.data.summary === 'string' && llm.data.summary.trim()
      ? redactSecrets(llm.data.summary.trim())
      : baseAlignmentStr;
  const breakoutRiskNote =
    typeof llm.data.breakoutRiskNote === 'string' && llm.data.breakoutRiskNote.trim()
      ? redactSecrets(llm.data.breakoutRiskNote.trim())
      : '';
  const entryZoneNote =
    typeof llm.data.entryZoneNote === 'string' && llm.data.entryZoneNote.trim()
      ? redactSecrets(llm.data.entryZoneNote.trim())
      : '';
  const mainRisks = normalizeStringArray(llm.data.mainRisks, 5);

  const structuredJson = {
    aiMarketBias,
    aiStatus: llm.aiStatus,
    aiConfidenceScore,
    aiConfidenceFactors,
    timeframeAlignmentSummary,
    supportLevels: ctx.supportLevels,
    resistanceLevels: ctx.resistanceLevels,
    breakoutRiskNote,
    entryZoneNote,
    mainRisks,
    candleWatermark: ctx.candleWatermark,
    errorMessage: null,
  };

  const [saved] = await db
    .insert(aiAnalysisRecords)
    .values({
      scope: 'signal_market_summary',
      referenceKey: refKey,
      userId: params.userId,
      language: lang,
      provider: llm.provider,
      model: llm.model,
      isAiGenerated: true,
      fallbackRuleBased: false,
      title: `${ctx.symbol} Multi-Timeframe AI Summary`,
      summary,
      structuredJson,
      riskDisclosure: disclosure,
    })
    .returning();

  return {
    instrument: ctx.symbol,
    language: lang,
    aiMarketBias,
    aiAvailable: true,
    isAiGenerated: true,
    aiStatus: 'success',
    cached: false,
    aiConfidenceScore,
    aiConfidenceFactors,
    timeframeAlignmentSummary,
    summary,
    supportLevels: ctx.supportLevels,
    resistanceLevels: ctx.resistanceLevels,
    breakoutRiskNote,
    entryZoneNote,
    mainRisks,
    upcomingHighImpactEvents: ctx.relevantEvents,
    timeframes: ctx.tfRows,
    candleWatermark: ctx.candleWatermark,
    analyzedAt: saved.createdAt.toISOString(),
    provider: llm.provider,
    model: llm.model,
    errorMessage: null,
    riskDisclosure: disclosure,
  };
}

export interface AiValidationGroupStats {
  totalSignals: number;
  activeCount: number;
  wins: number;
  losses: number;
  breakEvens: number;
  expiredCount: number;
  winRatePct: number;
  profitFactor: number;
  expectancyR: number;
  netR: number;
}

export interface AiSignalValidationEvaluationDto {
  totalEvaluated: number;
  approvedCount: number;
  rejectedCount: number;
  waitingCount: number;
  unavailableCount: number;
  withAiValidation: AiValidationGroupStats;
  withoutAiValidation: AiValidationGroupStats;
  byPair: Array<{
    pair: string;
    approvedCount: number;
    rejectedCount: number;
    waitingCount: number;
    unavailableCount: number;
    approvedWins: number;
    approvedLosses: number;
    approvedWinRatePct: number;
    unvalidatedWins: number;
    unvalidatedLosses: number;
    unvalidatedWinRatePct: number;
  }>;
  byTimeframe: Array<{
    timeframe: string;
    approvedCount: number;
    rejectedCount: number;
    waitingCount: number;
    unavailableCount: number;
    approvedWins: number;
    approvedLosses: number;
    approvedWinRatePct: number;
    unvalidatedWins: number;
    unvalidatedLosses: number;
    unvalidatedWinRatePct: number;
  }>;
}

function classifySignalOutcome(s: typeof tradingSignals.$inferSelect) {
  const isOpen =
    !s.closedAt &&
    ['pending_entry', 'active', 'be_active', 'tp1_reached', 'tp2_reached'].includes(s.status);
  const isBe =
    s.status === 'break_even' ||
    (s.status === 'closed' && s.realizedR !== null && Number(s.realizedR) === 0);
  const isWin =
    !isOpen &&
    !isBe &&
    (s.status === 'tp3_reached' ||
      (['tp1_reached', 'tp2_reached'].includes(s.status) && Boolean(s.closedAt)) ||
      (s.status === 'closed' && s.realizedR !== null && Number(s.realizedR) > 0));
  const isLoss =
    !isOpen &&
    !isBe &&
    (s.status === 'sl_reached' ||
      (s.status === 'closed' && s.realizedR !== null && Number(s.realizedR) < 0));
  const isExpired = !isOpen && ['expired', 'invalidated', 'cancelled'].includes(s.status);
  const r =
    s.realizedR !== null ? Number(s.realizedR) : isWin ? 1.5 : isLoss ? -1 : 0;
  return { isOpen, isBe, isWin, isLoss, isExpired, r };
}

function summarizeAiGroup(rows: Array<typeof tradingSignals.$inferSelect>): AiValidationGroupStats {
  let activeCount = 0;
  let wins = 0;
  let losses = 0;
  let breakEvens = 0;
  let expiredCount = 0;
  let grossWinR = 0;
  let grossLossR = 0;
  let netR = 0;

  for (const s of rows) {
    const o = classifySignalOutcome(s);
    if (o.isOpen) activeCount++;
    else if (o.isWin) {
      wins++;
      grossWinR += Math.max(0, o.r);
      netR += o.r;
    } else if (o.isLoss) {
      losses++;
      grossLossR += Math.abs(o.r);
      netR += o.r;
    } else if (o.isBe) {
      breakEvens++;
    } else if (o.isExpired) {
      expiredCount++;
    }
  }

  const decided = wins + losses;
  return {
    totalSignals: rows.length,
    activeCount,
    wins,
    losses,
    breakEvens,
    expiredCount,
    winRatePct: decided > 0 ? Number(((wins / decided) * 100).toFixed(2)) : 0,
    profitFactor:
      grossLossR > 0 ? Number((grossWinR / grossLossR).toFixed(2)) : grossWinR > 0 ? 99.0 : 0,
    expectancyR: decided > 0 ? Number((netR / decided).toFixed(2)) : 0,
    netR: Number(netR.toFixed(2)),
  };
}

export async function getAiSignalValidationEvaluation(filters?: {
  instrument?: string;
  timeframe?: string;
}): Promise<AiSignalValidationEvaluationDto> {
  const [valRecords, allSignals] = await Promise.all([
    db
      .select()
      .from(aiAnalysisRecords)
      .where(eq(aiAnalysisRecords.scope, 'signal_validation'))
      .orderBy(desc(aiAnalysisRecords.createdAt))
      .limit(500),
    db
      .select()
      .from(tradingSignals)
      .where(ne(tradingSignals.approvalStatus, 'rejected'))
      .orderBy(desc(tradingSignals.publishedAt)),
  ]);

  const filteredRecords = valRecords.filter((rec) => {
    const sj = (rec.structuredJson || {}) as Record<string, unknown>;
    const inst = typeof sj.instrument === 'string' ? sj.instrument : '';
    const tf = typeof sj.timeframe === 'string' ? sj.timeframe : '';
    if (filters?.instrument && inst !== filters.instrument) return false;
    if (filters?.timeframe && tf !== filters.timeframe) return false;
    return true;
  });

  const filteredSignals = allSignals.filter((sig) => {
    if (filters?.instrument && sig.instrument !== filters.instrument) return false;
    if (filters?.timeframe && sig.timeframe !== filters.timeframe) return false;
    return true;
  });

  let approvedCount = 0;
  let rejectedCount = 0;
  let waitingCount = 0;
  let unavailableCount = 0;

  const pairCountMap = new Map<string, { approved: number; rejected: number; waiting: number; unavailable: number }>();
  const tfCountMap = new Map<string, { approved: number; rejected: number; waiting: number; unavailable: number }>();

  for (const rec of filteredRecords) {
    const sj = (rec.structuredJson || {}) as Record<string, unknown>;
    const decision = String(sj.aiValidation || 'UNAVAILABLE').toUpperCase();
    const pair = typeof sj.instrument === 'string' && sj.instrument ? sj.instrument : 'UNKNOWN';
    const tf = typeof sj.timeframe === 'string' && sj.timeframe ? sj.timeframe : 'H1';

    const pRow = pairCountMap.get(pair) || { approved: 0, rejected: 0, waiting: 0, unavailable: 0 };
    const tRow = tfCountMap.get(tf) || { approved: 0, rejected: 0, waiting: 0, unavailable: 0 };

    if (decision === 'APPROVED') {
      approvedCount++;
      pRow.approved++;
      tRow.approved++;
    } else if (decision === 'REJECTED') {
      rejectedCount++;
      pRow.rejected++;
      tRow.rejected++;
    } else if (decision === 'WAITING') {
      waitingCount++;
      pRow.waiting++;
      tRow.waiting++;
    } else {
      unavailableCount++;
      pRow.unavailable++;
      tRow.unavailable++;
    }
    pairCountMap.set(pair, pRow);
    tfCountMap.set(tf, tRow);
  }

  const approvedSignals: Array<typeof tradingSignals.$inferSelect> = [];
  const unvalidatedSignals: Array<typeof tradingSignals.$inferSelect> = [];

  for (const sig of filteredSignals) {
    const ind = (sig.indicatorsJson || {}) as Record<string, unknown>;
    const aiMeta = (ind.aiMeta || null) as Partial<SignalAiMetadata> | null;
    if (aiMeta?.aiValidation === 'APPROVED') {
      approvedSignals.push(sig);
    } else {
      unvalidatedSignals.push(sig);
    }
  }

  const pairKeys = Array.from(
    new Set([
      ...pairCountMap.keys(),
      ...filteredSignals.map((s) => s.instrument),
    ])
  ).filter((k) => k && k !== 'UNKNOWN');

  const byPair = pairKeys.map((pair) => {
    const counts = pairCountMap.get(pair) || { approved: 0, rejected: 0, waiting: 0, unavailable: 0 };
    const appStats = summarizeAiGroup(approvedSignals.filter((s) => s.instrument === pair));
    const unvStats = summarizeAiGroup(unvalidatedSignals.filter((s) => s.instrument === pair));
    return {
      pair,
      approvedCount: counts.approved,
      rejectedCount: counts.rejected,
      waitingCount: counts.waiting,
      unavailableCount: counts.unavailable,
      approvedWins: appStats.wins,
      approvedLosses: appStats.losses,
      approvedWinRatePct: appStats.winRatePct,
      unvalidatedWins: unvStats.wins,
      unvalidatedLosses: unvStats.losses,
      unvalidatedWinRatePct: unvStats.winRatePct,
    };
  });

  const byTimeframe = SIGNAL_AI_TFS.map((timeframe) => {
    const counts = tfCountMap.get(timeframe) || { approved: 0, rejected: 0, waiting: 0, unavailable: 0 };
    const appStats = summarizeAiGroup(
      approvedSignals.filter((s) => s.timeframe.toUpperCase() === timeframe)
    );
    const unvStats = summarizeAiGroup(
      unvalidatedSignals.filter((s) => s.timeframe.toUpperCase() === timeframe)
    );
    return {
      timeframe,
      approvedCount: counts.approved,
      rejectedCount: counts.rejected,
      waitingCount: counts.waiting,
      unavailableCount: counts.unavailable,
      approvedWins: appStats.wins,
      approvedLosses: appStats.losses,
      approvedWinRatePct: appStats.winRatePct,
      unvalidatedWins: unvStats.wins,
      unvalidatedLosses: unvStats.losses,
      unvalidatedWinRatePct: unvStats.winRatePct,
    };
  });

  return {
    totalEvaluated: filteredRecords.length,
    approvedCount,
    rejectedCount,
    waitingCount,
    unavailableCount,
    withAiValidation: summarizeAiGroup(approvedSignals),
    withoutAiValidation: summarizeAiGroup(unvalidatedSignals),
    byPair,
    byTimeframe,
  };
}

