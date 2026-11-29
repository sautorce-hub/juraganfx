import { GoogleGenAI } from '@google/genai';
import { and, desc, eq, gte } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { aiAnalysisRecords, aiUsageLogs, appSettings } from '../../db/schema.ts';
import { getUserEffectiveTier } from './gamification.ts';
import { LedgerError } from './ledger.ts';

const RISK_DISCLOSURE_ID =
  'Catatan Kepatuhan: Analisis ini bersifat edukasi dan informasional semata (AI-assisted / rule-based), bukan nasihat keuangan atau jaminan profit. Perdagangan Forex & CFD mengandung risiko kerugian tinggi.';
const RISK_DISCLOSURE_EN =
  'Risk Disclosure: This analysis is for educational and informational purposes only (AI-assisted / rule-based), not personal financial advice or a profit guarantee. Forex & CFD trading carries substantial risk of loss.';

const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen';
const DEFAULT_OPENAI_MODEL = 'gpt-4o-mini';

export type AiExecutionStatus =
  | 'success'
  | 'missing_api_key'
  | 'provider_error'
  | 'timeout'
  | 'disabled'
  | 'no_market_data';

export function redactSecrets(input: string): string {
  if (!input) return '';
  let sanitized = input
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_API_KEY]')
    .replace(/sk-[0-9A-Za-z_-]{16,}/g, '[REDACTED_API_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED_TOKEN]')
    .replace(/([?&](?:api_?key|key|token|secret)=)[^&\s]+/gi, '$1[REDACTED]');

  const envSecrets = [process.env.GEMINI_API_KEY, process.env.OPENAI_API_KEY, process.env.MARKET_DATA_API_KEY];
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

function normalizeModelForProvider(provider: string, rawModel: string | undefined): string {
  const trimmed = rawModel?.trim();
  if (provider === 'openai') {
    return trimmed || DEFAULT_OPENAI_MODEL;
  }
  if (!trimmed || /^gemini-(1\.5|2\.0)/i.test(trimmed)) {
    return DEFAULT_GEMINI_MODEL;
  }
  return trimmed;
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
  const dailyLimit = Math.max(1, Number(map.get('ai_daily_limit_per_user') || 10));

  const hasGeminiKey = Boolean(process.env.GEMINI_API_KEY?.trim());
  const hasOpenAiKey = Boolean(process.env.OPENAI_API_KEY?.trim());
  const keyPresentForProvider =
    provider === 'gemini' ? hasGeminiKey : provider === 'openai' ? hasOpenAiKey : false;

  const modeDisabled = defaultMode === 'deterministic' || defaultMode === 'rule_based' || defaultMode === 'off';

  return {
    enabled: envEnabled && settingEnabled && !modeDisabled,
    defaultMode,
    provider,
    model,
    dailyLimit,
    hasGeminiKey,
    hasOpenAiKey,
    keyPresentForProvider,
  };
}

async function checkUserAiQuota(userId: number | null, dailyLimit: number): Promise<{
  allowed: boolean;
  used: number;
  limit: number;
}> {
  if (!userId) return { allowed: true, used: 0, limit: dailyLimit };
  const startOfDay = new Date();
  startOfDay.setUTCHours(0, 0, 0, 0);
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
    if (!eff.ibVerified && !isVipSuperAdmin) {
      throw new LedgerError(
        'Verifikasi akun trading IB Juragan FX diperlukan untuk menggunakan fitur analisis AI.',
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

async function invokeStructuredLlm(params: {
  userId: number | null;
  scope: string;
  systemPrompt: string;
  userPrompt: string;
  preCheckedAccess?: boolean;
}): Promise<{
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
}> {
  const cfg = await getAiRuntimeConfig();
  if (!params.preCheckedAccess) {
    await verifyAiAccessAndQuota(params.userId, params.scope, cfg);
  }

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
      aiStatus: 'disabled',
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
        aiStatus: 'missing_api_key',
        latencyMs: 0,
        error: msg,
      };
    }

    try {
      const ai = new GoogleGenAI({
        apiKey: process.env.GEMINI_API_KEY!.trim(),
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });
      const response = await Promise.race([
        ai.models.generateContent({
          model: cfg.model || DEFAULT_GEMINI_MODEL,
          contents: `${params.systemPrompt}\n\nRespond strictly with valid JSON only.\n\nINPUT DATA:\n${params.userPrompt}`,
          config: {
            responseMimeType: 'application/json',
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
      await db.insert(aiUsageLogs).values({
        userId: params.userId,
        scope: params.scope,
        provider: 'gemini',
        model: cfg.model || DEFAULT_GEMINI_MODEL,
        status: 'success',
        latencyMs,
      });
      return {
        ok: true,
        provider: 'gemini',
        model: cfg.model || DEFAULT_GEMINI_MODEL,
        configuredProvider: 'gemini',
        configuredModel: cfg.model || DEFAULT_GEMINI_MODEL,
        keyPresent: true,
        aiStatus: 'success',
        latencyMs,
        data: parsed,
      };
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'Gemini call failed';
      const safeMsg = redactSecrets(rawMsg);
      const isTimeout = /timeout|timed out|aborted/i.test(safeMsg);
      const latencyMs = Date.now() - startMs;
      await db.insert(aiUsageLogs).values({
        userId: params.userId,
        scope: params.scope,
        provider: 'gemini',
        model: cfg.model,
        status: 'error',
        latencyMs,
        errorMessage: safeMsg,
      });
      return {
        ok: false,
        provider: 'rule_based',
        model: 'deterministic',
        configuredProvider: 'gemini',
        configuredModel: cfg.model,
        keyPresent: true,
        aiStatus: isTimeout ? 'timeout' : 'provider_error',
        latencyMs,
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
    aiStatus: 'missing_api_key',
    latencyMs: 0,
    error: unsupportedMsg,
  };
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
            ? 'Volatilitas moderat; konfirmasi penutupan candle H1 sebelum mengambil posisi baru.'
            : 'Moderate volatility; wait for H1 candle close confirmation.',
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
  liveContext?: { xauPrice?: string | null; usdIdrRate?: string | null };
}): Promise<{
  reply: string;
  model: string;
  timestamp: string;
}> {
  const lang = params.language === 'en' ? 'en' : 'id';
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  if (!geminiKey) {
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

  const model = DEFAULT_GEMINI_MODEL;
  const startMs = Date.now();
  const xauInfo = params.liveContext?.xauPrice
    ? `$${params.liveContext.xauPrice}`
    : lang === 'en'
    ? 'unavailable'
    : 'belum tersedia';
  const idrInfo = params.liveContext?.usdIdrRate
    ? `Rp ${Math.round(Number(params.liveContext.usdIdrRate)).toLocaleString('id-ID')}/USD`
    : lang === 'en'
    ? 'follows reference rate'
    : 'mengikuti kurs referensi';

  const systemInstruction = [
    lang === 'en'
      ? 'You are Juragan AI, the official virtual assistant for the Juragan FX platform.'
      : 'Anda adalah Juragan AI, asisten virtual resmi platform Juragan FX.',
    lang === 'en'
      ? 'Reply in concise, clear, helpful English (or match the language the user writes in).'
      : 'Jawab dalam Bahasa Indonesia yang ringkas, elegan, jelas, dan membantu (atau ikuti bahasa yang digunakan pengguna).',
    'Fakta platform Juragan FX:',
    '- Platform mitra multi-broker resmi untuk Exness dan HFM (HF Markets) dengan pencatatan rebate cashback berbasis ledger audit.',
    '- Non-custodial: Juragan FX bukan broker eksekusi, tidak menerima deposit trading, dan TIDAK PERNAH meminta password MT4/MT5.',
    '- Struktur rebate transparan 4-Tier VIP: Bronze (dasar 50%, maks. 65% dgn booster), Silver (60%, maks. 75%), Gold (70%, maks. 85%), dan Platinum (80%, maks. 90% dari komisi mitra yang diterima).',
    '- Mendukung dua skema komisi estimasi broker: Komisi Tetap per Lot (mis. XAUUSD Raw/Zero $1.50, HFM Premium $5.00, XAUUSDR Pro $1.00) & Bagian Spread (20% Standard/Cent, 17% Pro). Hasil simulasi bersifat estimasi dan bergantung pada aturan broker.',
    '- Metode pencairan cashback: Bank lokal Indonesia (BCA, BRI, BNI, Mandiri, CIMB, BSI), E-Wallet (DANA, OVO, GoPay, ShopeePay), PayPal, dan USDT (TRC20/BEP20).',
    '- Fitur VIP Club gratis sesuai verifikasi akun & aktivitas: sinyal kuantitatif, scanner market, AI outlook, Smart Trading Journal, Risk Guardian, dan JFX Points.',
    `- Live reference context: XAU/USD = ${xauInfo}, USD/IDR = ${idrInfo}.`,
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

  try {
    const ai = new GoogleGenAI({
      apiKey: geminiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const chat = ai.chats.create({
      model,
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

    await db.insert(aiUsageLogs).values({
      userId: null,
      scope: 'public_chatbot',
      provider: 'gemini',
      model,
      status: 'success',
      latencyMs: Date.now() - startMs,
    });

    return {
      reply: replyText,
      model,
      timestamp: new Date().toISOString(),
    };
  } catch (err) {
    const msg = redactSecrets(err instanceof Error ? err.message : 'Gagal menghubungi layanan Gemini AI');
    await db.insert(aiUsageLogs).values({
      userId: null,
      scope: 'public_chatbot',
      provider: 'gemini',
      model,
      status: 'error',
      latencyMs: Date.now() - startMs,
      errorMessage: msg,
    });
    const outErr = new Error(
      lang === 'en'
        ? `Unable to reach AI assistant right now (${msg}).`
        : `Asisten AI sedang mengalami gangguan sementara (${msg}).`
    ) as Error & { statusCode?: number };
    outErr.statusCode = 502;
    throw outErr;
  }
}
