import React, { useEffect, useState } from 'react';
import {
  Bookmark,
  Check,
  ChevronRight,
  Coins,
  Crown,
  Gift,
  Lock,
  LogOut,
  MessageSquare,
  Plus,
  Search,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import { formatSignalDateTimeWib, formatSignalPnlText } from '../../lib/signalMetrics.ts';
import { DisplayCurrency, Lang } from '../../lib/i18n.ts';
import { hapticResult, hapticTap } from '../../lib/telegram.ts';
import { TradingChart } from '../TradingChart.tsx';
import { DashboardPayload, MiniAppView, VipTierRecord,
  SignalMilestoneEventDto,} from './types.ts';
import { getIbStatusBadge } from './IbOnboardingView.tsx';
import { getVipBadgeStyle } from './VipClubView.tsx';

// 1. Market Overview
export function MarketOverviewView({ lang }: { lang: Lang }) {
  const [quotes, setQuotes] = useState<
    Array<{
      symbol: string;
      name: string;
      category: string;
      price: string | null;
      changePct24h: string | null;
      status: string;
      source: string;
      timestamp: string;
    }>
  >([]);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [notice, setNotice] = useState('');
  const [selectedSymbol, setSelectedSymbol] = useState('EUR/USD');
  const [chartData, setChartData] = useState<{
    symbol: string;
    available: boolean;
    source: string;
    series: Array<{ time: string; value: number }>;
    reason?: string;
  } | null>(null);

  const load = async () => {
    const res = await apiRequest<{
      quotes: typeof quotes;
      favorites: string[];
      notice: string;
    }>('/api/market/overview');
    setQuotes(res.quotes);
    setFavorites(res.favorites);
    setNotice(res.notice);
  };

  useEffect(() => {
    load().catch((err) => setNotice(err instanceof Error ? err.message : 'Akses dibatasi.'));
  }, []);

  useEffect(() => {
    apiRequest<typeof chartData>(`/api/market/candles?symbol=${encodeURIComponent(selectedSymbol)}`)
      .then(setChartData)
      .catch(() => setChartData(null));
  }, [selectedSymbol]);

  const toggleFav = async (sym: string) => {
    hapticTap();
    await apiRequest('/api/market/watchlist/toggle', {
      method: 'POST',
      body: JSON.stringify({ symbol: sym }),
    });
    load();
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl bg-[#14110E] border border-[#241C15] p-3 text-xs text-[#B8A99A]">
        {notice || (lang === 'id' ? 'Memuat data pasar...' : 'Loading market data...')}
      </div>

      {chartData && (
        <TradingChart
          symbol={chartData.symbol}
          series={chartData.series}
          available={chartData.available}
          source={chartData.source}
          reason={chartData.reason}
        />
      )}

      <div className="divide-y divide-[#241C15] rounded-2xl bg-[#171310] border border-[#241C15]">
        {quotes.map((q) => {
          const isFav = favorites.includes(q.symbol);
          return (
            <div
              key={q.symbol}
              onClick={() => setSelectedSymbol(q.symbol)}
              className={`cursor-pointer p-3.5 flex items-center justify-between gap-3 ${
                selectedSymbol === q.symbol ? 'bg-[#0A0908]/60' : ''
              }`}
            >
              <div className="flex items-center gap-3">
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleFav(q.symbol);
                  }}
                  className="p-1 text-[#B8A99A] hover:text-[#F97316]"
                >
                  <Star className={`w-4 h-4 ${isFav ? 'fill-[#F97316] text-[#F97316]' : ''}`} />
                </button>
                <div>
                  <div className="text-sm font-semibold text-[#FFF8F0]">{q.symbol}</div>
                  <div className="text-[11px] text-[#B8A99A]">
                    {q.name} · {q.status === 'delayed' ? 'Delayed' : q.status} · {q.source}
                  </div>
                </div>
              </div>
              <div className="text-right font-mono-num">
                <div className="text-sm font-bold text-[#FFF8F0]">
                  {q.price ?? (lang === 'id' ? 'Tidak tersedia' : 'Unavailable')}
                </div>
                {q.changePct24h !== null && (
                  <div
                    className={`text-[11px] ${
                      Number(q.changePct24h) >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
                    }`}
                  >
                    {Number(q.changePct24h) >= 0 ? '+' : ''}
                    {q.changePct24h}%
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// 2. Trading Signals
export function TradingSignalsView({
  lang,
  onNavigate,
}: {
  lang: Lang;
  onNavigate?: (view: MiniAppView) => void;
}) {
  const [signals, setSignals] = useState<DashboardPayload['latestSignals']>([]);
  const [vipSignalAccess, setVipSignalAccess] = useState<boolean>(false);
  const [filter, setFilter] = useState('all');
  const [historyModal, setHistoryModal] = useState<Array<{ id: number; newStatus: string; changeNote: string; createdAt: string }> | null>(null);

  useEffect(() => {
    apiRequest<{ signals: DashboardPayload['latestSignals']; vipSignalAccess?: boolean }>('/api/signals')
      .then((r) => {
        setSignals(r.signals);
        setVipSignalAccess(Boolean(r.vipSignalAccess));
      })
      .catch(() => {});
  }, []);

  const filtered = signals.filter((s) => filter === 'all' || s.status === filter);

  const openHistory = async (id: number) => {
    const res = await apiRequest<{ history: NonNullable<typeof historyModal> }>(`/api/signals/${id}/history`);
    setHistoryModal(res.history);
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl jfx-glass p-3 text-[11px] text-[#B8A99A] flex items-center justify-between gap-2">
        <span>
          {lang === 'id'
            ? 'Disclaimer: Sinyal & analisis teknikal bersifat edukatif, bukan saran investasi. Juragan FX tidak mengeksekusi order otomatis.'
            : 'Disclaimer: Signals are educational only, not investment advice. Juragan FX never executes automated orders.'}
        </span>
        <span
          className={`px-2 py-1 rounded-lg text-[10px] font-bold shrink-0 ${
            vipSignalAccess
              ? 'bg-[#10B981]/20 text-[#10B981] border border-[#10B981]/40'
              : 'bg-[#F97316]/15 text-[#FFB25E] border border-[#F97316]/40'
          }`}
        >
          {vipSignalAccess ? 'VIP AI UNLOCKED' : 'STANDARD'}
        </span>
      </div>

      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        {['all', 'active', 'pending', 'tp1_reached', 'closed'].map((st) => (
          <button
            key={st}
            onClick={() => setFilter(st)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium uppercase whitespace-nowrap ${
              filter === st ? 'bg-[#F97316] text-[#0A0908]' : 'bg-[#171310] text-[#B8A99A]'
            }`}
          >
            {st}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-2xl jfx-glass p-8 text-center text-xs text-[#B8A99A]">
          {lang === 'id' ? 'Belum ada sinyal analisis pada filter ini.' : 'No trading signals match this filter.'}
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((s) => (
            <div
              key={s.id}
              className={`rounded-2xl p-4 space-y-2.5 text-xs ${
                s.vipOnly ? 'jfx-glass-gold' : 'jfx-glass'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="text-sm font-bold text-[#FFF8F0] flex items-center gap-2 flex-wrap">
                  <span>
                    {s.instrument} ·{' '}
                    <span className={s.direction === 'BUY' ? 'text-[#10B981]' : 'text-[#EF4444]'}>
                      {s.direction}
                    </span>{' '}
                    · {s.timeframe}
                  </span>
                  {s.vipOnly && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#F97316]/20 border border-[#F97316]/50 text-[#FFB25E] text-[10px] font-bold">
                      <Crown className="w-3 h-3" /> VIP AI
                    </span>
                  )}
                </div>
                <span className="font-mono-num uppercase text-[#F97316] tabular-nums">{s.status}</span>
              </div>

              {s.locked ? (
                <div className="rounded-xl bg-[#0A0908]/80 border border-[#F97316]/40 p-3.5 space-y-2.5">
                  <div className="flex items-center gap-2 text-[#FFB25E] font-semibold">
                    <Lock className="w-4 h-4 shrink-0" />
                    <span>
                      {lang === 'id'
                        ? 'Sinyal AI VIP Eksklusif (Gold / Platinum / Voucher VIP)'
                        : 'Exclusive VIP AI Signal (Gold / Platinum / VIP Pass)'}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#B8A99A]">{s.analysis}</p>
                  {onNavigate && (
                    <div className="flex gap-2">
                      <button
                        onClick={() => onNavigate('vip')}
                        className="px-3 py-1.5 rounded-lg bg-[#F97316] text-[#0A0908] text-[11px] font-bold"
                      >
                        {lang === 'id' ? 'Upgrade VIP Club' : 'Upgrade VIP Club'}
                      </button>
                      <button
                        onClick={() => onNavigate('rewards')}
                        className="px-3 py-1.5 rounded-lg bg-[#171310] border border-[#F97316]/40 text-[#FFB25E] text-[11px] font-semibold"
                      >
                        {lang === 'id' ? 'Tukar Voucher VIP' : 'Redeem VIP Pass'}
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 font-mono-num tabular-nums">
                    <div>
                      <span className="text-[#B8A99A] block text-[10px]">Entry</span>
                      <span className="text-[#FFF8F0]">{s.entryRange}</span>
                    </div>
                    <div>
                      <span className="text-[#B8A99A] block text-[10px]">Stop Loss</span>
                      <span className="text-[#EF4444]">{s.stopLoss}</span>
                    </div>
                    <div>
                      <span className="text-[#B8A99A] block text-[10px]">TP 1 / TP 2</span>
                      <span className="text-[#10B981]">
                        {s.tp1} {s.tp2 ? `/ ${s.tp2}` : ''}
                      </span>
                    </div>
                    <div>
                      <span className="text-[#B8A99A] block text-[10px]">R:R</span>
                      <span className="text-[#F97316]">{s.riskReward}</span>
                    </div>
                  </div>
                  <p className="text-[#B8A99A] leading-relaxed">{s.analysis}</p>
                </>
              )}

              <div className="flex items-center justify-between pt-2 border-t border-[#241C15]/80 text-[11px] text-[#B8A99A]">
                <span>{new Date(s.publishedAt).toLocaleString()}</span>
                {!s.locked && (
                  <button onClick={() => openHistory(s.id)} className="text-[#F97316] hover:underline">
                    Edit History
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {historyModal && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-[#171310] border border-[#3A2E22] p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#FFF8F0]">Signal Edit Audit History</h3>
              <button onClick={() => setHistoryModal(null)} className="text-[#B8A99A]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2 text-xs max-h-72 overflow-y-auto">
              {historyModal.map((h) => (
                <div key={h.id} className="p-2.5 rounded-xl bg-[#0A0908] border border-[#241C15]">
                  <div className="font-semibold text-[#F97316] uppercase">{h.newStatus}</div>
                  <div className="text-[#FFF8F0]">{h.changeNote}</div>
                  <div className="text-[10px] text-[#B8A99A] mt-1">{new Date(h.createdAt).toLocaleString()}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// 3. Economic Calendar
export { EconomicCalendarView } from './EconomicCalendarView.tsx';

// 4. Trading Academy
export function AcademyView({ lang }: { lang: Lang }) {
  const [cats, setCats] = useState<Array<{ id: number; slug: string; nameId: string; nameEn: string }>>([]);
  const [articles, setArticles] = useState<
    Array<{
      id: number;
      categoryId: number;
      titleId: string;
      titleEn: string;
      summaryId: string;
      summaryEn: string;
      contentId: string;
      contentEn: string;
      coverImageUrl: string | null;
      readMinutes: number;
    }>
  >([]);
  const [bookmarks, setBookmarks] = useState<Array<{ articleId: number; progressPct: number }>>([]);
  const [catId, setCatId] = useState<number>(0);
  const [search, setSearch] = useState('');
  const [activeArticle, setActiveArticle] = useState<(typeof articles)[number] | null>(null);
  const [academyNotice, setAcademyNotice] = useState<string | null>(null);

  const load = async () => {
    try {
      const res = await apiRequest<{ categories: typeof cats; articles: typeof articles; bookmarks: typeof bookmarks }>(
        '/api/academy'
      );
      setCats(res.categories);
      setArticles(res.articles);
      setBookmarks(res.bookmarks);
    } catch (err) {
      setAcademyNotice(err instanceof Error ? err.message : 'Akademi gagal dimuat.');
    }
  };

  useEffect(() => {
    load();
  }, []);

  const filtered = articles.filter((a) => {
    const matchesCat = catId === 0 || a.categoryId === catId;
    const title = lang === 'id' ? a.titleId : a.titleEn;
    const summary = lang === 'id' ? a.summaryId : a.summaryEn;
    const matchesSearch = !search || `${title} ${summary}`.toLowerCase().includes(search.toLowerCase());
    return matchesCat && matchesSearch;
  });

  const toggleBookmark = async (articleId: number, progressPct?: number) => {
    try {
    await apiRequest(`/api/academy/articles/${articleId}/bookmark`, {
      method: 'POST',
      body: JSON.stringify(progressPct !== undefined ? { progressPct } : {}),
    });
    if (progressPct === 100) {
      try {
        const res = await apiRequest<{ pointsAwarded: number; alreadyClaimed?: boolean }>(
          `/api/rewards/articles/${articleId}/complete`,
          { method: 'POST' }
        );
        hapticResult('success');
        setAcademyNotice(
          res.alreadyClaimed
            ? lang === 'id'
              ? 'Artikel selesai dibaca.'
              : 'Article marked completed.'
            : lang === 'id'
            ? `Artikel selesai! +${res.pointsAwarded} JFX Poin dikreditkan.`
            : `Article completed! +${res.pointsAwarded} JFX Points credited.`
        );
        setTimeout(() => setAcademyNotice(null), 4000);
      } catch (err) {
        setAcademyNotice(err instanceof Error ? err.message : 'Poin artikel gagal diklaim.');
      }
    }
    load();
    } catch (err) {
      setAcademyNotice(err instanceof Error ? err.message : 'Bookmark gagal disimpan.');
    }
  };

  return (
    <div className="space-y-4">
      {academyNotice && (
        <div className="rounded-xl bg-[#10B981]/15 border border-[#10B981]/40 px-4 py-2.5 text-xs font-semibold text-[#10B981]">
          {academyNotice}
        </div>
      )}
      <div className="relative">
        <Search className="w-4 h-4 text-[#B8A99A] absolute left-3 top-3" />
        <input
          type="text"
          placeholder={lang === 'id' ? 'Cari materi edukasi...' : 'Search academy articles...'}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="w-full rounded-xl bg-[#171310] border border-[#241C15] pl-9 pr-3 py-2.5 text-xs text-[#FFF8F0]"
        />
      </div>

      <div className="flex items-center gap-2 overflow-x-auto pb-1">
        <button
          onClick={() => setCatId(0)}
          className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap ${
            catId === 0 ? 'bg-[#F97316] text-[#0A0908]' : 'bg-[#171310] text-[#B8A99A]'
          }`}
        >
          {lang === 'id' ? 'Semua' : 'All'}
        </button>
        {cats.map((c) => (
          <button
            key={c.id}
            onClick={() => setCatId(c.id)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap ${
              catId === c.id ? 'bg-[#F97316] text-[#0A0908]' : 'bg-[#171310] text-[#B8A99A]'
            }`}
          >
            {lang === 'id' ? c.nameId : c.nameEn}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {filtered.map((a) => {
          const bm = bookmarks.find((b) => b.articleId === a.id);
          return (
            <div
              key={a.id}
              onClick={() => setActiveArticle(a)}
              className="cursor-pointer rounded-2xl bg-[#171310] border border-[#241C15] overflow-hidden hover:border-[#F97316]/50"
            >
              {a.coverImageUrl && (
                <div className="aspect-[16/9] bg-[#0A0908]">
                  <img
                    src={a.coverImageUrl}
                    alt={lang === 'id' ? a.titleId : a.titleEn}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                </div>
              )}
              <div className="p-4 space-y-2">
                <div className="flex items-center justify-between text-[11px] text-[#B8A99A]">
                  <span>{a.readMinutes} min read</span>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleBookmark(a.id);
                    }}
                    className="p-1 text-[#F97316]"
                  >
                    <Bookmark className={`w-4 h-4 ${bm ? 'fill-[#F97316]' : ''}`} />
                  </button>
                </div>
                <h3 className="text-sm font-bold text-[#FFF8F0]">
                  {lang === 'id' ? a.titleId : a.titleEn}
                </h3>
                <p className="text-xs text-[#B8A99A] line-clamp-2">
                  {lang === 'id' ? a.summaryId : a.summaryEn}
                </p>
              </div>
            </div>
          );
        })}
      </div>

      {activeArticle && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-xl rounded-2xl bg-[#171310] border border-[#3A2E22] p-5 space-y-4 max-h-[88dvh] overflow-y-auto">
            <div className="flex items-start justify-between gap-4">
              <h3 className="text-base font-bold text-[#FFF8F0]">
                {lang === 'id' ? activeArticle.titleId : activeArticle.titleEn}
              </h3>
              <button onClick={() => setActiveArticle(null)} className="text-[#B8A99A]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="text-xs leading-relaxed text-[#FFF8F0]/90 whitespace-pre-line">
              {lang === 'id' ? activeArticle.contentId : activeArticle.contentEn}
            </div>
            <button
              onClick={async () => {
                await toggleBookmark(activeArticle.id, 100);
                setActiveArticle(null);
              }}
              className="w-full h-10 rounded-xl bg-[#F97316] text-[#0A0908] text-xs font-bold flex items-center justify-center gap-2"
            >
              <Check className="w-4 h-4" />
              <span>{lang === 'id' ? 'Selesaikan Artikel & Klaim Poin' : 'Complete Article & Claim Points'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// 5. Promotions & Membership Tiers
export function PromotionsAndMembershipView({ lang }: { lang: Lang }) {
  const [tiers, setTiers] = useState<VipTierRecord[]>([]);
  const [promos, setPromos] = useState<
    Array<{
      id: number;
      titleId: string;
      titleEn: string;
      descriptionId: string;
      descriptionEn: string;
      eligibilityRules: string;
      expiresAt: string | null;
    }>
  >([]);

  const [promoError, setPromoError] = useState('');
  useEffect(() => {
    Promise.allSettled([
      apiRequest<{ memberships: VipTierRecord[] }>('/api/memberships'),
      apiRequest<{ promotions: typeof promos }>('/api/promotions'),
    ]).then(([m, p]) => {
      if (m.status === 'fulfilled') setTiers(m.value.memberships);
      if (p.status === 'fulfilled') setPromos(p.value.promotions);
      const failed = [m, p].find((r) => r.status === 'rejected');
      if (failed && failed.status === 'rejected') {
        setPromoError(failed.reason instanceof Error ? failed.reason.message : 'Gagal memuat promosi.');
      }
    });
  }, []);

  return (
    <div className="space-y-5">
      <div className="space-y-3">
        <h2 className="text-base font-bold text-[#FFF8F0]">
          {lang === 'id' ? 'Tingkatan VIP Membership' : 'VIP Membership Tiers'}
        </h2>
        <div className="space-y-2.5">
          {tiers.map((t) => (
            <div key={t.id} className="rounded-2xl jfx-glass p-4 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-sm font-bold text-[#F97316]">{t.name}</span>
                <span className="text-xs font-mono-num text-[#FFF8F0] tabular-nums">
                  Bonus tier +{Number(t.cashbackBonusPct).toFixed(1)}% (total mengikuti ladder rebate)
                </span>
              </div>
              <div className="text-[11px] text-[#B8A99A] tabular-nums">
                {lang === 'id' ? 'Syarat Otomatis:' : 'Auto Upgrade:'}{' '}
                {Number(t.minVolumeLots || 0).toFixed(0)} Lots {lang === 'id' ? 'atau' : 'or'} $
                {Number(t.minLifetimeCashbackUsd || 0).toFixed(0)} Cashback
              </div>
              <ul className="text-xs text-[#FFF8F0]/85 space-y-1 list-disc pl-4">
                {t.benefitsJson.map((b, i) => (
                  <li key={i}>{b}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>

      <div className="space-y-3">
        <h2 className="text-base font-bold text-[#FFF8F0]">
          {lang === 'id' ? 'Promosi Aktif' : 'Active Promotions'}
        </h2>
        {promoError && <p className="text-xs text-[#EF4444]">{promoError}</p>}
        {promos.length === 0 ? (
          <div className="rounded-2xl bg-[#171310] border border-[#241C15] p-6 text-center text-xs text-[#B8A99A]">
            {lang === 'id' ? 'Belum ada promosi aktif saat ini.' : 'No active promotions right now.'}
          </div>
        ) : (
          promos.map((p) => (
            <div key={p.id} className="rounded-2xl bg-[#171310] border border-[#241C15] p-4 space-y-2 text-xs">
              <div className="font-bold text-[#FFF8F0] text-sm">
                {lang === 'id' ? p.titleId : p.titleEn}
              </div>
              <p className="text-[#B8A99A]">{lang === 'id' ? p.descriptionId : p.descriptionEn}</p>
              <div className="text-[11px] text-[#F97316]">
                {p.eligibilityRules}
                {p.expiresAt ? ` · Exp: ${new Date(p.expiresAt).toLocaleDateString()}` : ''}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

// 6. Leaderboard
export function LeaderboardView({ lang }: { lang: Lang }) {
  const [rows, setRows] = useState<Array<{ rank: number; displayName: string; totalLots: string; totalCashbackUsd: string }>>([]);
  const [lbError, setLbError] = useState('');

  useEffect(() => {
    apiRequest<{ leaderboard: typeof rows }>('/api/leaderboard')
      .then((r) => setRows(r.leaderboard))
      .catch((err) => setLbError(err instanceof Error ? err.message : 'Leaderboard terkunci.'));
  }, []);

  return (
    <div className="space-y-3">
      <div className="text-xs text-[#B8A99A]">
        {lang === 'id'
          ? 'Peringkat disusun berdasarkan total cashback terverifikasi di PostgreSQL (identitas disamarkan demi privasi).'
          : 'Ranked strictly by verified cashback totals in PostgreSQL (trader identities anonymized).'}
      </div>
      {lbError ? (
        <div className="rounded-2xl bg-[#171310] border border-[#241C15] p-8 text-center text-xs text-[#B8A99A]">{lbError}</div>
      ) : rows.length === 0 ? (
        <div className="rounded-2xl bg-[#171310] border border-[#241C15] p-8 text-center text-xs text-[#B8A99A]">
          {lang === 'id' ? 'Belum ada peringkat tercatat.' : 'No verified leaderboard entries yet.'}
        </div>
      ) : (
        <div className="divide-y divide-[#241C15] rounded-2xl bg-[#171310] border border-[#241C15]">
          {rows.map((r) => (
            <div key={r.rank} className="p-3.5 flex items-center justify-between text-xs">
              <div className="flex items-center gap-3">
                <span className="w-6 h-6 rounded-full bg-[#0A0908] text-[#F97316] font-mono-num font-bold flex items-center justify-center">
                  {r.rank}
                </span>
                <span className="font-semibold text-[#FFF8F0]">{r.displayName}</span>
              </div>
              <div className="text-right font-mono-num">
                <div className="text-[#F97316] font-bold">${r.totalCashbackUsd}</div>
                <div className="text-[11px] text-[#B8A99A]">{r.totalLots} Lots</div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// 7. Support Tickets
export function SupportView({ lang }: { lang: Lang }) {
  const [tickets, setTickets] = useState<Array<{ id: number; category: string; subject: string; status: string; updatedAt: string }>>([]);
  const [tgHandle, setTgHandle] = useState('@JuraganFXSupport');
  const [showNew, setShowNew] = useState(false);
  const [category, setCategory] = useState('account_verification');
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [attachmentDataUrl, setAttachmentDataUrl] = useState('');
  const [activeTicket, setActiveTicket] = useState<{
    ticket: (typeof tickets)[number];
    messages: Array<{ id: number; senderType: string; message: string; attachmentUrl: string | null; createdAt: string }>;
  } | null>(null);
  const [replyText, setReplyText] = useState('');
  const [supportError, setSupportError] = useState('');

  const load = async () => {
    try {
      const res = await apiRequest<{ tickets: typeof tickets; telegramSupportHandle: string }>('/api/support/tickets');
      setTickets(res.tickets);
      setTgHandle(res.telegramSupportHandle);
      setSupportError('');
    } catch (err) {
      setSupportError(err instanceof Error ? err.message : 'Gagal memuat tiket.');
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleFile = (file?: File) => {
    if (!file) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setSupportError(lang === 'id' ? 'Lampiran harus gambar PNG/JPG/WebP.' : 'Attachment must be PNG/JPG/WebP.');
      return;
    }
    if (file.size > 1_000_000) {
      setSupportError(lang === 'id' ? 'Lampiran maksimal 1MB.' : 'Attachment max 1MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setAttachmentDataUrl(String(reader.result || ''));
    reader.readAsDataURL(file);
  };

  const submitTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    if (subject.trim().length < 3 || message.trim().length < 3) {
      setSupportError(lang === 'id' ? 'Subjek dan pesan minimal 3 karakter.' : 'Subject and message need at least 3 characters.');
      return;
    }
    try {
    await apiRequest('/api/support/tickets', {
      method: 'POST',
      body: JSON.stringify({
        category,
        subject,
        message,
        attachmentUrl: attachmentDataUrl || undefined,
      }),
    });
    hapticResult('success');
    setShowNew(false);
    setSubject('');
    setMessage('');
    setAttachmentDataUrl('');
    setSupportError('');
    load();
    } catch (err) {
      setSupportError(err instanceof Error ? err.message : 'Gagal mengirim tiket.');
    }
  };

  const openTicket = async (id: number) => {
    try {
      const res = await apiRequest<NonNullable<typeof activeTicket>>(`/api/support/tickets/${id}`);
      setActiveTicket(res);
    } catch (err) {
      setSupportError(err instanceof Error ? err.message : 'Gagal membuka tiket.');
    }
  };

  const sendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTicket || replyText.trim().length < 1) return;
    try {
      await apiRequest(`/api/support/tickets/${activeTicket.ticket.id}/messages`, {
        method: 'POST',
        body: JSON.stringify({ message: replyText }),
      });
      setReplyText('');
      openTicket(activeTicket.ticket.id);
    } catch (err) {
      setSupportError(err instanceof Error ? err.message : 'Gagal mengirim balasan.');
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl bg-[#171310] border border-[#241C15] p-4 flex items-center justify-between gap-3">
        <div className="text-xs">
          <div className="font-semibold text-[#FFF8F0]">
            Telegram Support:{' '}
            <a href={`https://t.me/${tgHandle.replace(/^@/, '')}`} target="_blank" rel="noreferrer" className="text-[#F97316] underline">{tgHandle}</a>
          </div>
          {supportError && <p className="text-[#EF4444] mt-1">{supportError}</p>}
          <div className="text-[#B8A99A]">
            {lang === 'id' ? 'Atau buat tiket resmi di bawah ini.' : 'Or open an audited support ticket below.'}
          </div>
        </div>
        <button
          onClick={() => setShowNew(true)}
          className="px-3.5 py-2 rounded-xl bg-[#F97316] text-[#0A0908] text-xs font-bold flex items-center gap-1.5 shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>{lang === 'id' ? 'Buat Tiket' : 'New Ticket'}</span>
        </button>
      </div>

      {tickets.length === 0 ? (
        <div className="rounded-2xl bg-[#171310] border border-[#241C15] p-8 text-center text-xs text-[#B8A99A]">
          {lang === 'id' ? 'Belum ada tiket bantuan.' : 'No support tickets yet.'}
        </div>
      ) : (
        <div className="space-y-2.5">
          {tickets.map((t) => (
            <div
              key={t.id}
              onClick={() => openTicket(t.id)}
              className="cursor-pointer rounded-xl bg-[#171310] border border-[#241C15] p-3.5 flex items-center justify-between text-xs hover:border-[#F97316]/50"
            >
              <div>
                <div className="font-semibold text-[#FFF8F0]">
                  #{t.id} · {t.subject}
                </div>
                <div className="text-[#B8A99A] mt-0.5">
                  {t.category} · {t.status}
                </div>
              </div>
              <ChevronRight className="w-4 h-4 text-[#B8A99A]" />
            </div>
          ))}
        </div>
      )}

      {showNew && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <form
            onSubmit={submitTicket}
            className="w-full max-w-md rounded-2xl bg-[#171310] border border-[#3A2E22] p-5 space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-[#FFF8F0]">New Support Ticket</h3>
              <button type="button" onClick={() => setShowNew(false)} className="text-[#B8A99A]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="w-full rounded-xl bg-[#0A0908] border border-[#3A2E22] px-3 py-2 text-xs text-[#FFF8F0]"
            >
              <option value="account_verification">Account Verification</option>
              <option value="cashback_dispute">Cashback Dispute</option>
              <option value="withdrawal">Withdrawal Inquiry</option>
              <option value="technical">Technical Issue</option>
            </select>
            <input
              type="text"
              required
              placeholder="Subject"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              className="w-full rounded-xl bg-[#0A0908] border border-[#3A2E22] px-3 py-2 text-xs text-[#FFF8F0]"
            />
            <textarea
              required
              rows={4}
              placeholder="Describe your issue..."
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className="w-full rounded-xl bg-[#0A0908] border border-[#3A2E22] px-3 py-2 text-xs text-[#FFF8F0]"
            />
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => handleFile(e.target.files?.[0])}
              className="text-xs text-[#B8A99A]"
            />
            <button type="submit" className="w-full h-10 rounded-xl bg-[#F97316] text-[#0A0908] text-xs font-bold">
              Submit Ticket
            </button>
          </form>
        </div>
      )}

      {activeTicket && (
        <div className="fixed inset-0 z-50 bg-black/75 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-[#171310] border border-[#3A2E22] p-5 space-y-3 max-h-[88dvh] flex flex-col">
            <div className="flex items-center justify-between">
              <div className="text-sm font-bold text-[#FFF8F0]">
                #{activeTicket.ticket.id} · {activeTicket.ticket.subject}
              </div>
              <button onClick={() => setActiveTicket(null)} className="text-[#B8A99A]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto space-y-2.5 text-xs">
              {activeTicket.messages.map((m) => (
                <div
                  key={m.id}
                  className={`p-3 rounded-xl ${
                    m.senderType === 'admin'
                      ? 'bg-[#F97316]/15 border border-[#F97316]/30'
                      : 'bg-[#0A0908] border border-[#241C15]'
                  }`}
                >
                  <div className="font-semibold text-[#F97316] uppercase text-[10px]">{m.senderType}</div>
                  <div className="text-[#FFF8F0] mt-1">{m.message}</div>
                  {m.attachmentUrl && (
                    <img src={m.attachmentUrl} alt="Ticket attachment" className="mt-2 rounded-lg max-h-40" />
                  )}
                </div>
              ))}
            </div>
            <form onSubmit={sendReply} className="flex gap-2">
              <input
                type="text"
                required
                placeholder="Write a reply..."
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
                className="flex-1 rounded-xl bg-[#0A0908] border border-[#3A2E22] px-3 py-2 text-xs text-[#FFF8F0]"
              />
              <button type="submit" className="px-4 py-2 rounded-xl bg-[#F97316] text-[#0A0908] text-xs font-bold">
                <MessageSquare className="w-4 h-4" />
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

// 8. Notifications & Terms & Profile
export function NotificationsView({ lang, onRead }: { lang: Lang; onRead: () => void }) {
  const [list, setList] = useState<Array<{ id: number; title: string; body: string; category: string; isRead: boolean; createdAt: string }>>([]);

  const [signalEvents, setSignalEvents] = useState<SignalMilestoneEventDto[]>([]);
  useEffect(() => {
    apiRequest<{ recentEvents?: SignalMilestoneEventDto[] }>('/api/signals?bucket=all')
      .then((res) => setSignalEvents(res.recentEvents || []))
      .catch(() => setSignalEvents([]));
  }, []);

  const [notifError, setNotifError] = useState('');
  const load = async () => {
    try {
      const res = await apiRequest<{ notifications: typeof list }>('/api/notifications');
      setList(res.notifications);
      setNotifError('');
    } catch (err) {
      setNotifError(err instanceof Error ? err.message : 'Gagal memuat notifikasi.');
    }
  };

  useEffect(() => {
    load();
  }, []);

  const eventLabel = (ev: SignalMilestoneEventDto): { title: string; body: string; cls: string } => {
    const pnlTxt =
      ev.pips !== null && ev.pips !== undefined
        ? `${formatSignalPnlText(ev.pips, ev.instrument, 'pips')}${ev.pnlPct !== null && ev.pnlPct !== undefined ? ` (${ev.pnlPct >= 0 ? '+' : ''}${ev.pnlPct.toFixed(2)}%)` : ''}`
        : null;
    switch (ev.milestoneKey) {
      case 'TP1_HIT':
      case 'TP2_HIT':
      case 'TP3_HIT': {
        const tpTag = ev.milestoneKey.replace('_HIT', '');
        return {
          title: `${ev.instrument} ${ev.direction} · ${ev.partialTp1 && ev.milestoneKey === 'TP1_HIT' ? 'TP1 PARSIAL' : `${tpTag} HIT`}`,
          body: [ev.levelPrice ? `Target ${ev.levelPrice}` : null, pnlTxt].filter(Boolean).join(' · '),
          cls: 'text-[#10B981]',
        };
      }
      case 'BE_ACTIVE':
        return {
          title: `${ev.instrument} ${ev.direction} · BE ACTIVE`,
          body: ev.beLevel
            ? `${lang === 'id' ? 'SL digeser ke entry' : 'SL moved to entry'} ${ev.beLevel}`
            : lang === 'id'
              ? 'Break Even aktif'
              : 'Break Even protected',
          cls: 'text-orange-300',
        };
      case 'BE_CLOSED':
        return {
          title: `${ev.instrument} ${ev.direction} · ${ev.partialTp1 ? 'TP1 PARSIAL · BE' : 'BE CLOSED'}`,
          body: pnlTxt || formatSignalPnlText(0, ev.instrument, 'pips'),
          cls: 'text-orange-300',
        };
      case 'SL_HIT':
        return {
          title: `${ev.instrument} ${ev.direction} · SL HIT`,
          body: [ev.levelPrice ? `SL ${ev.levelPrice}` : null, pnlTxt].filter(Boolean).join(' · '),
          cls: 'text-[#EF4444]',
        };
      default:
        return {
          title: `${ev.instrument} ${ev.direction} · EXPIRED`,
          body: lang === 'id' ? 'Setup melewati batas waktu.' : 'Setup exceeded validity window.',
          cls: 'text-[#D6C9BB]',
        };
    }
  };

  return (
    <div className="space-y-3">
      {signalEvents.length > 0 && (
        <div className="space-y-2">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[#B8A99A]">
            {lang === 'id' ? 'Aktivitas Sinyal' : 'Signal Activity'}
          </div>
          {signalEvents.slice(0, 8).map((ev) => {
            const label = eventLabel(ev);
            return (
              <div key={ev.id} className="rounded-2xl border border-[#241C15] bg-[#171310]/60 p-4 space-y-0.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className={`font-semibold ${label.cls}`}>{label.title}</span>
                  <span className="text-[10px] text-[#B8A99A] shrink-0">{formatSignalDateTimeWib(ev.createdAt)}</span>
                </div>
                {label.body && <p className="text-[#B8A99A]">{label.body}</p>}
              </div>
            );
          })}
        </div>
      )}
      {notifError && <p className="text-xs text-[#EF4444]">{notifError}</p>}
      {list.length === 0 ? (
        <div className="rounded-2xl bg-[#171310] border border-[#241C15] p-8 text-center text-xs text-[#B8A99A]">
          {lang === 'id' ? 'Tidak ada notifikasi.' : 'No notifications.'}
        </div>
      ) : (
        list.map((n) => (
          <div
            key={n.id}
            onClick={async () => {
              if (!n.isRead) {
                try {
                  await apiRequest(`/api/notifications/${n.id}/read`, { method: 'POST' });
                  load();
                  onRead();
                } catch (err) {
                  setNotifError(err instanceof Error ? err.message : 'Gagal menandai dibaca.');
                }
              }
            }}
            className={`cursor-pointer rounded-2xl border p-4 space-y-1 text-xs ${
              n.isRead ? 'bg-[#171310]/60 border-[#241C15]' : 'bg-[#171310] border-[#F97316]/40'
            }`}
          >
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[#FFF8F0]">{n.title}</span>
              <span className="text-[10px] text-[#B8A99A]">{new Date(n.createdAt).toLocaleDateString()}</span>
            </div>
            <p className="text-[#B8A99A]">{n.body}</p>
          </div>
        ))
      )}
    </div>
  );
}

export function ProfileTab({
  data,
  lang,
  currency,
  onPrefChange,
  onProfileUpdated,
  onNavigate,
  onLogout,
}: {
  data: DashboardPayload;
  lang: Lang;
  currency: DisplayCurrency;
  onPrefChange: (patch: Record<string, unknown>) => Promise<void>;
  onProfileUpdated?: () => Promise<void>;
  onNavigate?: (view: MiniAppView) => void;
  onLogout: () => void;
}) {
  const [delMsg, setDelMsg] = useState('');
  const [contactEmail, setContactEmail] = useState(data.user.email || '');
  const [contactPhone, setContactPhone] = useState(data.user.phone || '');
  const [contactSaving, setContactSaving] = useState(false);
  const [contactStatus, setContactStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const prefs = data.preferences;

  useEffect(() => {
    setContactEmail(data.user.email || '');
    setContactPhone(data.user.phone || '');
  }, [data.user.email, data.user.phone]);

  const requestDeletion = async () => {
    if (!window.confirm(lang === 'id' ? 'Kirim permintaan penghapusan akun? Tim akan memprosesnya.' : 'Send account deletion request?')) return;
    try {
      const res = await apiRequest<{ message: string }>('/api/profile/deletion-request', { method: 'POST' });
      setDelMsg(res.message);
    } catch (err) {
      setDelMsg(err instanceof Error ? err.message : 'Gagal mengirim permintaan.');
    }
  };

  const saveContact = async (e: React.FormEvent) => {
    e.preventDefault();
    setContactStatus(null);
    setContactSaving(true);
    try {
      await apiRequest('/api/profile/contact', {
        method: 'PATCH',
        body: JSON.stringify({
          email: contactEmail.trim(),
          phone: contactPhone.trim(),
        }),
      });
      hapticResult('success');
      setContactStatus({
        ok: true,
        text: lang === 'id' ? 'Kontak profil tersimpan.' : 'Profile contact saved.',
      });
      if (onProfileUpdated) {
        await onProfileUpdated();
      }
    } catch (err) {
      hapticResult('error');
      setContactStatus({
        ok: false,
        text: err instanceof Error ? err.message : 'Gagal menyimpan kontak',
      });
    } finally {
      setContactSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl jfx-glass-gold p-4 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3.5 min-w-0">
            {data.user.photoUrl ? (
              <img
                src={data.user.photoUrl}
                alt={data.user.firstName}
                referrerPolicy="no-referrer"
                className="w-12 h-12 rounded-full object-cover border border-[#F97316]/60 shrink-0"
              />
            ) : (
              <div className="w-12 h-12 rounded-full bg-[#0A0908] border border-[#F97316]/60 flex items-center justify-center font-bold text-[#F97316] shrink-0">
                {data.user.firstName.slice(0, 2).toUpperCase()}
              </div>
            )}
            <div className="min-w-0">
              <div className="text-sm font-bold text-[#FFF8F0] truncate">
                {data.user.firstName} {data.user.lastName || ''}
              </div>
              <div className="text-xs text-[#B8A99A] flex items-center gap-1.5 flex-wrap">
                <span>
                  {data.user.username
                    ? `@${data.user.username}`
                    : data.user.telegramId && !data.isDevPreview
                    ? `TG #${data.user.telegramId}`
                    : 'AI Studio Preview'}
                </span>
                <span>·</span>
                {Boolean(
                  data.user.isVipSuperAdmin ||
                    data.featureAccess?.isVipSuperAdmin ||
                    data.featureAccess?.hasActiveMembership ||
                    data.vip?.hasActiveMembership
                ) ? (
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${getVipBadgeStyle(
                      data.vip?.currentTier?.tier ||
                        (data.user.isVipSuperAdmin || data.featureAccess?.isVipSuperAdmin ? 'diamond' : undefined)
                    )}`}
                  >
                    {data.user.isVipSuperAdmin || data.featureAccess?.isVipSuperAdmin
                      ? 'Super Admin · Diamond VIP'
                      : `${data.user.membershipTier} VIP`}
                  </span>
                ) : (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold border bg-[#14110E] border-[#F97316]/25 text-[#EDE4D8]">
                    {data.featureAccess?.membershipStatus === 'expired'
                      ? lang === 'id'
                        ? 'Membership Kedaluwarsa'
                        : 'Membership Expired'
                      : lang === 'id'
                      ? 'Membership: Belum Aktif'
                      : 'Membership: Inactive'}
                  </span>
                )}
                {!data.isDevPreview && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#10B981]/15 border border-[#10B981]/30 text-[#10B981]">
                    Telegram Verified
                  </span>
                )}
              </div>
            </div>
          </div>
          {onNavigate && (
            <button
              onClick={() => {
                hapticTap();
                onNavigate('vip');
              }}
              className="px-3 py-1.5 rounded-xl bg-[#0A0908]/80 border border-[#F97316]/40 text-[11px] font-bold text-[#FFB25E] shrink-0"
            >
              {Boolean(
                data.user.isVipSuperAdmin ||
                  data.featureAccess?.isVipSuperAdmin ||
                  data.featureAccess?.hasActiveMembership ||
                  data.vip?.hasActiveMembership
              )
                ? 'VIP Club'
                : lang === 'id'
                ? 'Jadi VIP via IB'
                : 'Become VIP via IB'}
            </button>
          )}
        </div>

        {/* Separated Membership Status Row */}
        <div className="rounded-xl bg-[#0A0908]/60 border border-white/10 p-3 flex items-center justify-between gap-2 text-xs">
          <div>
            <div className="text-[11px] text-[#B8A99A]">
              {lang === 'id' ? 'Status Membership VIP' : 'VIP Membership Status'}
            </div>
            <div className="font-semibold text-[#FFF8F0] mt-0.5">
              {Boolean(
                data.user.isVipSuperAdmin ||
                  data.featureAccess?.isVipSuperAdmin ||
                  data.featureAccess?.hasActiveMembership ||
                  data.vip?.hasActiveMembership
              )
                ? `${lang === 'id' ? 'Aktif' : 'Active'} · ${data.user.membershipTier}`
                : data.featureAccess?.membershipStatus === 'expired'
                ? lang === 'id'
                  ? 'Kedaluwarsa'
                  : 'Expired'
                : lang === 'id'
                ? 'Belum Aktif'
                : 'Inactive'}
            </div>
          </div>
          {onNavigate && (
            <button
              onClick={() => {
                hapticTap();
                onNavigate('vip');
              }}
              className="px-3 py-1.5 rounded-lg bg-[#F97316] text-[#0A0908] text-[11px] font-bold"
            >
              {Boolean(
                data.user.isVipSuperAdmin ||
                  data.featureAccess?.isVipSuperAdmin ||
                  data.featureAccess?.hasActiveMembership ||
                  data.vip?.hasActiveMembership
              )
                ? 'VIP Club'
                : lang === 'id'
                ? 'Jadi VIP via IB'
                : 'Become VIP via IB'}
            </button>
          )}
        </div>

        {/* Separated Broker & IB Status Row */}
        <div className="rounded-xl bg-[#0A0908]/60 border border-white/10 p-3 flex items-center justify-between gap-2 text-xs">
          <div>
            <div className="text-[11px] text-[#B8A99A]">
              {lang === 'id' ? 'Status Broker & Kemitraan IB' : 'Broker & IB Partnership Status'}
            </div>
            <div className="font-semibold text-[#FFF8F0] mt-0.5">
              Broker:{' '}
              {data.featureAccess?.brokerConnected || data.user.ibVerified
                ? lang === 'id'
                  ? 'Terhubung'
                  : 'Connected'
                : lang === 'id'
                ? 'Belum Terhubung'
                : 'Not Connected'}{' '}
              · {getIbStatusBadge(data.featureAccess?.ibStatus || data.user.ibStatus || 'unverified', lang).label}
            </div>
          </div>
          {onNavigate && (
            <button
              onClick={() => {
                hapticTap();
                onNavigate('onboarding');
              }}
              className="px-3 py-1.5 rounded-lg bg-[#F97316]/20 border border-[#F97316]/40 text-[#FFB25E] text-[11px] font-bold"
            >
              {data.featureAccess?.brokerConnected || data.user.ibVerified
                ? lang === 'id'
                  ? 'Kelola Broker'
                  : 'Manage Broker'
                : lang === 'id'
                ? 'Hubungkan Broker'
                : 'Connect Broker'}
            </button>
          )}
        </div>

        {/* Reward Points Integrated Profile Strip */}
        <div className="rounded-xl bg-[#0A0908]/60 border border-white/10 p-3 flex items-center justify-between text-xs">
          <div className="flex items-center gap-2">
            <Coins className="w-4 h-4 text-[#F97316]" />
            <div>
              <div className="text-[11px] text-[#B8A99A]">
                {lang === 'id' ? 'Poin Reward Aktif' : 'Active Reward Points'}
              </div>
              <div className="font-mono-num font-bold text-[#FFB25E] tabular-nums">
                {(data.rewardPoints?.balance || 0).toLocaleString()} Pts
              </div>
            </div>
          </div>
          {onNavigate && (
            <button
              onClick={() => {
                hapticTap();
                onNavigate('rewards');
              }}
              className="px-3 py-1.5 rounded-lg bg-[#F97316] text-[#0A0908] text-[11px] font-bold inline-flex items-center gap-1"
            >
              <Gift className="w-3.5 h-3.5" />
              <span>{lang === 'id' ? 'Pusat Reward' : 'Rewards'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Optional Contact Information (Email & Phone) */}
      <form onSubmit={saveContact} className="rounded-2xl bg-[#171310] border border-[#241C15] p-4 space-y-3 text-xs">
        <div>
          <div className="font-semibold text-[#FFF8F0]">
            {lang === 'id' ? 'Informasi Kontak Tambahan (Opsional)' : 'Optional Contact Information'}
          </div>
          <p className="text-[11px] text-[#B8A99A] mt-0.5">
            {lang === 'id'
              ? 'Email dan nomor WhatsApp bersifat opsional dan dapat dilengkapi kapan saja untuk verifikasi penarikan dana.'
              : 'Email and phone number are optional and can be added anytime for withdrawal compliance.'}
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
          <div>
            <label className="block text-[11px] text-[#B8A99A] mb-1">Email</label>
            <input
              type="email"
              value={contactEmail}
              disabled={Boolean(data.isDevPreview)}
              onChange={(e) => setContactEmail(e.target.value)}
              placeholder="trader@contoh.com"
              className="w-full rounded-xl bg-[#0A0908] border border-[#3A2E22] px-3 py-2 text-xs text-[#FFF8F0] disabled:opacity-50"
            />
          </div>
          <div>
            <label className="block text-[11px] text-[#B8A99A] mb-1">
              {lang === 'id' ? 'No. Telepon / WhatsApp' : 'Phone / WhatsApp'}
            </label>
            <input
              type="tel"
              value={contactPhone}
              disabled={Boolean(data.isDevPreview)}
              onChange={(e) => setContactPhone(e.target.value)}
              placeholder="+62 812..."
              className="w-full rounded-xl bg-[#0A0908] border border-[#3A2E22] px-3 py-2 text-xs text-[#FFF8F0] disabled:opacity-50"
            />
          </div>
        </div>

        {contactStatus && (
          <p className={`text-[11px] ${contactStatus.ok ? 'text-[#10B981]' : 'text-[#EF4444]'}`}>
            {contactStatus.text}
          </p>
        )}

        <button
          type="submit"
          disabled={contactSaving || Boolean(data.isDevPreview)}
          className="px-4 py-2 rounded-xl bg-[#F97316]/20 border border-[#F97316]/50 text-[#FFB25E] font-semibold hover:bg-[#F97316]/30 disabled:opacity-50"
        >
          {contactSaving
            ? lang === 'id'
              ? 'Menyimpan...'
              : 'Saving...'
            : lang === 'id'
            ? 'Simpan Kontak'
            : 'Save Contact Info'}
        </button>
      </form>

      {/* Language & Currency */}
      <div className="rounded-2xl bg-[#171310] border border-[#241C15] p-4 space-y-3 text-xs">
        <div className="flex items-center justify-between">
          <span className="text-[#FFF8F0] font-medium">{lang === 'id' ? 'Bahasa / Language' : 'Language'}</span>
          <div className="flex gap-1.5">
            {(['id', 'en'] as const).map((l) => (
              <button
                key={l}
                onClick={() => onPrefChange({ language: l })}
                className={`px-3 py-1.5 rounded-lg font-semibold uppercase ${
                  lang === l ? 'bg-[#F97316] text-[#0A0908]' : 'bg-[#0A0908] text-[#B8A99A]'
                }`}
              >
                {l}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between pt-2 border-t border-[#241C15]">
          <span className="text-[#FFF8F0] font-medium">{lang === 'id' ? 'Mata Uang Tampilan' : 'Display Currency'}</span>
          <div className="flex gap-1.5">
            {(['USD', 'IDR'] as const).map((c) => (
              <button
                key={c}
                onClick={() => onPrefChange({ currency: c })}
                className={`px-3 py-1.5 rounded-lg font-semibold ${
                  currency === c ? 'bg-[#F97316] text-[#0A0908]' : 'bg-[#0A0908] text-[#B8A99A]'
                }`}
              >
                {c}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Telegram Notification Preferences */}
      {prefs && (
        <div className="rounded-2xl bg-[#171310] border border-[#241C15] p-4 space-y-2.5 text-xs">
          <div className="font-semibold text-[#FFF8F0]">
            {lang === 'id' ? 'Preferensi Notifikasi Telegram' : 'Telegram Notification Settings'}
          </div>
          {(
            [
              ['notifyRebate', lang === 'id' ? 'Cashback Masuk' : 'Rebate Credited'],
              ['notifyWithdrawal', lang === 'id' ? 'Status Penarikan' : 'Withdrawal Updates'],
              ['notifyReferral', lang === 'id' ? 'Reward Referral' : 'Referral Rewards'],
              ['notifySignals', lang === 'id' ? 'Analisis Trading Baru' : 'New Trading Analysis'],
              ['notifyAnnouncements', lang === 'id' ? 'Pengumuman Platform' : 'Platform Announcements'],
              ['notifyEconomic', lang === 'id' ? 'Berita Ekonomi' : 'Economic News'],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="flex items-center justify-between py-1 text-[#B8A99A]">
              <span>{label}</span>
              <input
                type="checkbox"
                checked={Boolean(prefs[key])}
                onChange={(e) => onPrefChange({ [key]: e.target.checked })}
              />
            </label>
          ))}
        </div>
      )}

      {/* Legal & Account Actions */}
      <div className="rounded-2xl bg-[#171310] border border-[#241C15] p-4 space-y-2.5 text-xs">
        <div className="font-semibold text-[#FFF8F0]">
          {lang === 'id' ? 'Kepatuhan & Privasi' : 'Compliance & Privacy'}
        </div>
        <p className="text-[#B8A99A] leading-relaxed">
          Juragan FX adalah platform mitra resmi independen untuk Exness, bukan broker eksekusi, dan tidak menerima deposit dana trading.
        </p>
        <button
          onClick={requestDeletion}
          className="inline-flex items-center gap-1.5 text-[#EF4444] hover:underline pt-1"
        >
          <Trash2 className="w-3.5 h-3.5" />
          <span>{lang === 'id' ? 'Ajukan Penghapusan Akun' : 'Request Account Deletion'}</span>
        </button>
        {delMsg && <p className="text-[#F97316]">{delMsg}</p>}
      </div>

      <button
        onClick={onLogout}
        className="w-full h-11 rounded-xl bg-[#171310] border border-[#3A2E22] text-xs font-semibold text-[#FFF8F0] flex items-center justify-center gap-2"
      >
        <LogOut className="w-4 h-4 text-[#EF4444]" />
        <span>
          {data.isDevPreview
            ? lang === 'id'
              ? 'Keluar Mode Preview'
              : 'Exit Preview Mode'
            : lang === 'id'
            ? 'Segarkan Sesi Telegram'
            : 'Refresh Telegram Session'}
        </span>
      </button>
    </div>
  );
}
