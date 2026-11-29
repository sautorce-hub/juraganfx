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

async function getAiRuntimeConfig() {
  const rows = await db.select().from(appSettings);
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const envEnabled = process.env.ENABLE_AI_ANALYSIS !== 'false';
  const settingEnabled = map.get('enable_ai_analysis') !== 'false';
  const provider = (map.get('ai_provider') || process.env.AI_PROVIDER || 'gemini').toLowerCase();
  const model = map.get('ai_model') || process.env.AI_MODEL || 'gemini-4-hydrogen';
  const dailyLimit = Math.max(1, Number(map.get('ai_daily_limit_per_user') || 10));

  return {
    enabled: envEnabled && settingEnabled,
    provider,
    model,
    dailyLimit,
    hasGeminiKey: Boolean(process.env.GEMINI_API_KEY?.trim()),
    hasOpenAiKey: Boolean(process.env.OPENAI_API_KEY?.trim()),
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

async function invokeStructuredLlm(params: {
  userId: number | null;
  scope: string;
  systemPrompt: string;
  userPrompt: string;
}): Promise<{
  ok: boolean;
  provider: string;
  model: string;
  data?: Record<string, unknown>;
  error?: string;
}> {
  const cfg = await getAiRuntimeConfig();
  let effectiveDailyLimit = cfg.dailyLimit;
  let isVipSuperAdmin = false;

  if (params.userId !== null) {
    const eff = await getUserEffectiveTier(db, params.userId);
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
    await db.insert(aiUsageLogs).values({
      userId: params.userId,
      scope: params.scope,
      provider: 'rule_based',
      model: 'deterministic',
      status: 'fallback',
      errorMessage: 'AI analysis disabled via ENABLE_AI_ANALYSIS',
    });
    return { ok: false, provider: 'rule_based', model: 'deterministic', error: 'disabled' };
  }

  const quota = isVipSuperAdmin
    ? { allowed: true, used: 0, limit: 999999 }
    : await checkUserAiQuota(params.userId, effectiveDailyLimit);
  if (!quota.allowed) {
    await db.insert(aiUsageLogs).values({
      userId: params.userId,
      scope: params.scope,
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

  const startMs = Date.now();

  if (cfg.provider === 'gemini' && cfg.hasGeminiKey) {
    try {
      const ai = new GoogleGenAI({
        apiKey: process.env.GEMINI_API_KEY!.trim(),
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });
      const response = await ai.models.generateContent({
        model: cfg.model || 'gemini-4-hydrogen',
        contents: `${params.systemPrompt}\n\nRespond strictly with valid JSON only.\n\nINPUT DATA:\n${params.userPrompt}`,
        config: {
          responseMimeType: 'application/json',
        },
      });
      const rawText = response.text || '{}';
      const parsed = JSON.parse(rawText) as Record<string, unknown>;
      await db.insert(aiUsageLogs).values({
        userId: params.userId,
        scope: params.scope,
        provider: 'gemini',
        model: cfg.model || 'gemini-4-hydrogen',
        status: 'success',
        latencyMs: Date.now() - startMs,
      });
      return { ok: true, provider: 'gemini', model: cfg.model || 'gemini-4-hydrogen', data: parsed };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gemini call failed';
      await db.insert(aiUsageLogs).values({
        userId: params.userId,
        scope: params.scope,
        provider: 'gemini',
        model: cfg.model,
        status: 'error',
        latencyMs: Date.now() - startMs,
        errorMessage: msg,
      });
      return { ok: false, provider: 'rule_based', model: 'deterministic', error: msg };
    }
  }

  if (cfg.provider === 'openai' && cfg.hasOpenAiKey) {
    try {
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${process.env.OPENAI_API_KEY!.trim()}`,
        },
        body: JSON.stringify({
          model: cfg.model || 'gpt-4o-mini',
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: params.systemPrompt },
            { role: 'user', content: params.userPrompt },
          ],
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) {
        throw new Error(`OpenAI HTTP ${res.status}`);
      }
      const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const content = json.choices?.[0]?.message?.content || '{}';
      const parsed = JSON.parse(content) as Record<string, unknown>;
      await db.insert(aiUsageLogs).values({
        userId: params.userId,
        scope: params.scope,
        provider: 'openai',
        model: cfg.model || 'gpt-4o-mini',
        status: 'success',
        latencyMs: Date.now() - startMs,
      });
      return { ok: true, provider: 'openai', model: cfg.model || 'gpt-4o-mini', data: parsed };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'OpenAI call failed';
      await db.insert(aiUsageLogs).values({
        userId: params.userId,
        scope: params.scope,
        provider: 'openai',
        model: cfg.model,
        status: 'error',
        latencyMs: Date.now() - startMs,
        errorMessage: msg,
      });
      return { ok: false, provider: 'rule_based', model: 'deterministic', error: msg };
    }
  }

  await db.insert(aiUsageLogs).values({
    userId: params.userId,
    scope: params.scope,
    provider: 'rule_based',
    model: 'deterministic',
    status: 'fallback',
    errorMessage: 'No AI provider API key configured; deterministic fallback used',
  });
  return { ok: false, provider: 'rule_based', model: 'deterministic', error: 'no_api_key' };
}

export async function generateMarketOutlook(params: {
  userId: number | null;
  language: 'id' | 'en';
  instrumentsSummary: Array<{
    symbol: string;
    price: string | null;
    trend?: string;
    rsi14?: number | null;
    setupSummary?: string;
  }>;
  upcomingEvents: Array<{ title: string; currency: string; impact: string; eventTime: string }>;
}) {
  const disclosure = params.language === 'id' ? RISK_DISCLOSURE_ID : RISK_DISCLOSURE_EN;
  const refKey = `daily:${new Date().toISOString().slice(0, 10)}:${params.language}`;

  const llm = await invokeStructuredLlm({
    userId: params.userId,
    scope: 'market_daily',
    systemPrompt: `You are a quantitative Forex research assistant for Juragan FX. Summarize ONLY the provided verified market metrics and economic events in ${params.language === 'id' ? 'Indonesian' : 'English'}. Never invent prices, never guarantee profit, and return JSON keys: { "title": string, "summary": string, "bullishBias": string[], "bearishBias": string[], "keyRisks": string[], "focusInstruments": string[] }.`,
    userPrompt: JSON.stringify({
      instruments: params.instrumentsSummary,
      upcomingEvents: params.upcomingEvents,
    }),
  });

  const activeQuotes = params.instrumentsSummary.filter((i) => i.price !== null);
  const title =
    (llm.ok && typeof llm.data?.title === 'string' && llm.data.title) ||
    (params.language === 'id'
      ? 'Ringkasan Intelijen Pasar Harian Juragan FX'
      : 'Juragan FX Daily Market Intelligence Outlook');

  const summary =
    (llm.ok && typeof llm.data?.summary === 'string' && llm.data.summary) ||
    (params.language === 'id'
      ? `Pemantauan terhadap ${activeQuotes.length} instrumen dengan data harga terverifikasi dan ${params.upcomingEvents.length} agenda ekonomi terdekat. Fokuskan disiplin manajemen risiko menjelang rilis berita berimpak tinggi.`
      : `Monitoring ${activeQuotes.length} instruments with verified market quotes and ${params.upcomingEvents.length} upcoming economic releases. Maintain strict position sizing around high-impact sessions.`);

  const structuredJson = llm.ok && llm.data
    ? llm.data
    : {
        title,
        summary,
        bullishBias: params.instrumentsSummary
          .filter((i) => i.trend === 'bullish')
          .map((i) => `${i.symbol} (${i.price ?? 'N/A'})`),
        bearishBias: params.instrumentsSummary
          .filter((i) => i.trend === 'bearish')
          .map((i) => `${i.symbol} (${i.price ?? 'N/A'})`),
        keyRisks: params.upcomingEvents
          .filter((e) => e.impact === 'high')
          .map((e) => `${e.currency} ${e.title}`),
        focusInstruments: activeQuotes.slice(0, 4).map((i) => i.symbol),
      };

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

  return saved;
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
  }>;
}) {
  const disclosure = params.language === 'id' ? RISK_DISCLOSURE_ID : RISK_DISCLOSURE_EN;
  const refKey = `news:${new Date().toISOString().slice(0, 10)}:${params.language}`;

  const llm = await invokeStructuredLlm({
    userId: params.userId,
    scope: 'news',
    systemPrompt: `You are a macroeconomic Forex analyst. Separate objective calendar facts from conditional scenario analysis. Language: ${params.language === 'id' ? 'Indonesian' : 'English'}. Return JSON: { "title": string, "summary": string, "scenarios": [{ "event": string, "currency": string, "bullishCase": string, "bearishCase": string, "affectedPairs": string[], "uncertaintyNote": string }] }.`,
    userPrompt: JSON.stringify({ events: params.events }),
  });

  const title =
    (llm.ok && typeof llm.data?.title === 'string' && llm.data.title) ||
    (params.language === 'id'
      ? 'Briefing Berita Makro & Skenario Dampak Forex'
      : 'Macro News Briefing & Conditional Forex Scenarios');

  const summary =
    (llm.ok && typeof llm.data?.summary === 'string' && llm.data.summary) ||
    (params.language === 'id'
      ? `Analisis ${params.events.length} agenda ekonomi terjadwal (FOMC/Fed, CPI, NFP, Suku Bangsa & PMI). Skenario di bawah memisahkan data kalender aktual dari interpretasi volatilitas pasar.`
      : `Analysis of ${params.events.length} scheduled macro releases (Fed/CPI/NFP/Central Banks/PMI). Scenarios separate factual calendar values from conditional volatility commentary.`);

  const fallbackScenarios = params.events.slice(0, 6).map((ev) => ({
    event: `${ev.currency} — ${ev.title}`,
    currency: ev.currency,
    bullishCase:
      params.language === 'id'
        ? `Jika rilis aktual lebih kuat dari proyeksi (${ev.forecastValue || 'N/A'}), mata uang ${ev.currency} berpotensi menguat sementara.`
        : `If actual beats forecast (${ev.forecastValue || 'N/A'}), ${ev.currency} may experience short-term upward pressure.`,
    bearishCase:
      params.language === 'id'
        ? `Jika rilis aktual di bawah proyeksi atau revisi melemah, ${ev.currency} rentan mengalami tekanan jual.`
        : `If actual misses forecast or shows dovish/weaker revisions, ${ev.currency} may face selling pressure.`,
    affectedPairs: ev.currency === 'USD' ? ['EUR/USD', 'GBP/USD', 'USD/JPY', 'XAU/USD'] : [`${ev.currency}/USD`],
    uncertaintyNote:
      params.language === 'id'
        ? 'Waspadai pelebaran spread dan slippage saat detik rilis berita berimpak tinggi.'
        : 'Expect spread widening and potential slippage during high-impact release windows.',
  }));

  const structuredJson = llm.ok && llm.data ? llm.data : { title, summary, scenarios: fallbackScenarios };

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

  return saved;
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

  const model = 'gemini-4-hydrogen';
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

  // Build strict alternating user/model history for Gemini chats API, ending on 'model'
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
    const msg = err instanceof Error ? err.message : 'Gagal menghubungi layanan Gemini AI';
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
