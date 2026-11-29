import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Calendar, Clock, RefreshCw } from 'lucide-react';
import { Lang } from '../../lib/i18n.ts';

type ImpactFilterCode = '-1,0,1' | '1' | '0,1' | '0' | '-1';

interface CurrencyPreset {
  id: string;
  label: string;
  currencies: string;
  countries: string;
}

const TRUSTED_TRADINGVIEW_WIDGET_BASES = [
  'https://www.tradingview-widget.com/embed-widget/events/',
  'https://s.tradingview.com/embed-widget/events/',
] as const;

const CURRENCY_PRESETS: CurrencyPreset[] = [
  {
    id: 'major',
    label: 'Major (All)',
    currencies: 'USD,EUR,GBP,JPY,AUD,CAD,CHF,NZD,CNY',
    countries: 'us,eu,gb,jp,au,ca,ch,nz,cn',
  },
  { id: 'usd', label: 'USD (US)', currencies: 'USD', countries: 'us' },
  { id: 'eur', label: 'EUR (EU)', currencies: 'EUR', countries: 'eu,de,fr' },
  { id: 'gbp', label: 'GBP (UK)', currencies: 'GBP', countries: 'gb' },
  { id: 'jpy', label: 'JPY (JP)', currencies: 'JPY', countries: 'jp' },
  { id: 'aud_nzd', label: 'AUD / NZD', currencies: 'AUD,NZD', countries: 'au,nz' },
  { id: 'cad_chf', label: 'CAD / CHF', currencies: 'CAD,CHF', countries: 'ca,ch' },
  { id: 'idr', label: 'IDR (ID)', currencies: 'IDR', countries: 'id' },
];

export function buildTradingViewCalendarUrl(params: {
  baseIndex?: number;
  lang: Lang;
  importanceFilter: ImpactFilterCode;
  currencyFilter: string;
  countryFilter: string;
}): string {
  const baseUrl =
    TRUSTED_TRADINGVIEW_WIDGET_BASES[params.baseIndex === 1 ? 1 : 0];
  const url = new URL(baseUrl);
  if (
    url.protocol !== 'https:' ||
    (url.hostname !== 'www.tradingview-widget.com' && url.hostname !== 's.tradingview.com')
  ) {
    throw new Error('Untrusted Economic Calendar widget origin');
  }

  const locale = params.lang === 'id' ? 'id' : 'en';
  url.searchParams.set('locale', locale);

  const settings = {
    colorTheme: 'dark',
    isTransparent: true,
    width: '100%',
    height: '100%',
    locale,
    importanceFilter: params.importanceFilter,
    currencyFilter: params.currencyFilter,
    countryFilter: params.countryFilter,
    timezone: 'Asia/Jakarta',
  };

  url.hash = encodeURIComponent(JSON.stringify(settings));
  return url.toString();
}

function formatJakartaTime(now: Date): string {
  try {
    return new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Jakarta',
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(now);
  } catch {
    return now.toISOString().slice(11, 16) + ' UTC';
  }
}

export function EconomicCalendarView({ lang }: { lang: Lang }) {
  const [impactFilter, setImpactFilter] = useState<ImpactFilterCode>('-1,0,1');
  const [currencyPresetId, setCurrencyPresetId] = useState<string>('major');
  const [hostIndex, setHostIndex] = useState<0 | 1>(0);
  const [reloadNonce, setReloadNonce] = useState<number>(0);
  const [widgetState, setWidgetState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [wibNow, setWibNow] = useState<string>(() => formatJakartaTime(new Date()));

  useEffect(() => {
    const timer = window.setInterval(() => {
      setWibNow(formatJakartaTime(new Date()));
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const selectedCurrency = useMemo(
    () => CURRENCY_PRESETS.find((c) => c.id === currencyPresetId) ?? CURRENCY_PRESETS[0],
    [currencyPresetId]
  );

  const widgetUrl = useMemo(
    () =>
      buildTradingViewCalendarUrl({
        baseIndex: hostIndex,
        lang,
        importanceFilter: impactFilter,
        currencyFilter: selectedCurrency.currencies,
        countryFilter: selectedCurrency.countries,
      }),
    [hostIndex, lang, impactFilter, selectedCurrency]
  );

  const frameKey = `${hostIndex}-${lang}-${impactFilter}-${currencyPresetId}-${reloadNonce}`;

  useEffect(() => {
    setWidgetState('loading');
    const timeoutId = window.setTimeout(() => {
      setWidgetState((prev) => (prev === 'loading' ? 'error' : prev));
    }, 15_000);
    return () => window.clearTimeout(timeoutId);
  }, [frameKey]);

  const handleRetry = (targetHost?: 0 | 1) => {
    if (targetHost !== undefined) {
      setHostIndex(targetHost);
    }
    setWidgetState('loading');
    setReloadNonce((n) => n + 1);
  };

  const impactOptions: Array<{
    code: ImpactFilterCode;
    label: string;
    dotColor?: string;
  }> = [
    { code: '-1,0,1', label: lang === 'id' ? 'Semua' : 'All' },
    { code: '1', label: 'High', dotColor: 'bg-[#EF4444]' },
    { code: '0,1', label: 'Med + High', dotColor: 'bg-[#D4AF37]' },
    { code: '0', label: 'Medium', dotColor: 'bg-[#D4AF37]' },
    { code: '-1', label: 'Low', dotColor: 'bg-[#94A3B8]' },
  ];

  return (
    <div className="space-y-4 w-full max-w-full overflow-x-hidden">
      {/* Header Section */}
      <div className="rounded-2xl bg-[#111827] border border-slate-800 p-4 sm:p-5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Calendar className="w-5 h-5 text-[#D4AF37] shrink-0" />
              <h2 className="font-display text-lg sm:text-xl font-bold text-[#F8FAFC] tracking-tight">
                Economic Calendar
              </h2>
            </div>
            <p className="text-xs sm:text-sm text-[#94A3B8] mt-1">
              {lang === 'id'
                ? 'Pantau event ekonomi global dan pergerakan pasar'
                : 'Pantau event ekonomi global dan pergerakan pasar'}
            </p>
          </div>

          <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
            <div className="text-left sm:text-right text-xs">
              <div className="text-[#94A3B8] flex items-center sm:justify-end gap-1.5">
                <Clock className="w-3.5 h-3.5 text-[#D4AF37] shrink-0" />
                <span>WIB · Asia/Jakarta</span>
              </div>
              <div className="font-mono-num tabular-nums font-semibold text-[#F8FAFC] mt-0.5">
                {wibNow} WIB
              </div>
            </div>

            <button
              type="button"
              onClick={() => handleRetry()}
              className="min-h-[44px] px-3.5 py-2 rounded-xl bg-[#0B111C] border border-slate-800 hover:border-[#D4AF37]/50 text-xs font-semibold text-[#F8FAFC] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-[#D4AF37] ${widgetState === 'loading' ? 'animate-spin' : ''}`} />
              <span>{lang === 'id' ? 'Muat Ulang' : 'Reload'}</span>
            </button>
          </div>
        </div>

        {/* Clean Unboxed Metadata Line */}
        <div className="pt-2 border-t border-slate-800/80 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-[#94A3B8]">
          <span>
            {lang === 'id' ? 'Sumber' : 'Source'}: TradingView Economic Calendar
          </span>
          <span aria-hidden="true">·</span>
          <span>
            {lang === 'id'
              ? 'Default zona waktu WIB (UTC+7)'
              : 'Default timezone WIB (Asia/Jakarta, UTC+7)'}
          </span>
          <span aria-hidden="true">·</span>
          <span>
            {lang === 'id'
              ? 'Tab Hari Ini / Minggu Ini / Rentang Tanggal tersedia langsung di widget'
              : 'Today / This Week / Date Range controls available inside the calendar'}
          </span>
        </div>
      </div>

      {/* Filter Bar (Impact + Currency/Country) */}
      <div className="rounded-2xl bg-[#111827] border border-slate-800 p-4 space-y-3">
        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold text-[#94A3B8]">
            {lang === 'id' ? 'Filter Dampak Event' : 'Impact Filter'}
          </div>
          <div className="flex flex-wrap gap-2">
            {impactOptions.map((opt) => {
              const active = impactFilter === opt.code;
              return (
                <button
                  key={opt.code}
                  type="button"
                  onClick={() => setImpactFilter(opt.code)}
                  className={`min-h-[40px] sm:min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-2 whitespace-nowrap shrink-0 border transition-colors ${
                    active
                      ? 'bg-[#D4AF37] border-[#D4AF37] text-[#080D15]'
                      : 'bg-[#0B111C] border-slate-800 text-[#CBD5E1] hover:border-slate-700'
                  }`}
                >
                  {opt.dotColor && (
                    <span
                      className={`w-2 h-2 rounded-sm shrink-0 ${active ? 'bg-[#080D15]' : opt.dotColor}`}
                      aria-hidden="true"
                    />
                  )}
                  <span>{opt.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-1.5 pt-2 border-t border-slate-800/80">
          <div className="text-[11px] font-semibold text-[#94A3B8]">
            {lang === 'id' ? 'Filter Negara / Mata Uang' : 'Country / Currency Filter'}
          </div>
          <div className="flex flex-wrap gap-2">
            {CURRENCY_PRESETS.map((preset) => {
              const active = currencyPresetId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => setCurrencyPresetId(preset.id)}
                  className={`min-h-[40px] sm:min-h-[44px] px-3 py-2 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 border transition-colors ${
                    active
                      ? 'bg-[#D4AF37]/15 border-[#D4AF37]/60 text-[#F3D97E]'
                      : 'bg-[#0B111C] border-slate-800 text-[#94A3B8] hover:text-[#F8FAFC] hover:border-slate-700'
                  }`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Embedded TradingView Economic Calendar Iframe */}
      <div className="rounded-2xl bg-[#0B111C] border border-slate-800 overflow-hidden w-full max-w-full">
        <div className="relative w-full max-w-full overflow-hidden">
          {widgetState === 'loading' && (
            <div
              className="absolute inset-0 z-10 bg-[#0B111C] p-4 space-y-3 flex flex-col justify-between pointer-events-none"
              aria-hidden="true"
            >
              <div className="space-y-2.5">
                <div className="h-9 w-2/3 rounded-lg bg-[#111827] animate-pulse" />
                {Array.from({ length: 7 }).map((_, idx) => (
                  <div key={idx} className="h-12 w-full rounded-xl bg-[#111827] border border-slate-800/70 animate-pulse" />
                ))}
              </div>
              <div className="text-[11px] text-[#94A3B8] text-center">
                {lang === 'id'
                  ? 'Memuat TradingView Economic Calendar...'
                  : 'Loading TradingView Economic Calendar...'}
              </div>
            </div>
          )}

          {widgetState === 'error' ? (
            <div className="p-6 sm:p-10 text-center space-y-4 min-h-[380px] flex flex-col items-center justify-center">
              <div className="w-12 h-12 rounded-2xl bg-rose-500/10 border border-rose-500/30 flex items-center justify-center">
                <AlertTriangle className="w-6 h-6 text-[#EF4444]" />
              </div>
              <div className="space-y-1.5 max-w-md">
                <h3 className="text-sm sm:text-base font-bold text-[#F8FAFC]">
                  {lang === 'id'
                    ? 'Gagal Memuat Widget Economic Calendar'
                    : 'Unable to Load Economic Calendar Widget'}
                </h3>
                <p className="text-xs text-[#94A3B8] leading-relaxed">
                  {lang === 'id'
                    ? 'Koneksi ke penyedia widget TradingView terganggu atau diblokir oleh jaringan Anda. Silakan muat ulang atau coba server cadangan.'
                    : 'Connection to the TradingView calendar widget was interrupted or blocked by your network. Please try reloading or switch to the fallback host.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => handleRetry(0)}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-[#D4AF37] text-[#080D15] text-xs font-bold inline-flex items-center gap-1.5"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>{lang === 'id' ? 'Coba Lagi' : 'Try Again'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleRetry(hostIndex === 0 ? 1 : 0)}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-[#111827] border border-slate-700 text-[#F8FAFC] text-xs font-semibold"
                >
                  {lang === 'id' ? 'Coba Server Alternatif' : 'Try Alternative Host'}
                </button>
              </div>
            </div>
          ) : (
            <iframe
              key={frameKey}
              src={widgetUrl}
              title="TradingView Economic Calendar"
              loading="lazy"
              scrolling="no"
              referrerPolicy="origin-when-cross-origin"
              onLoad={() => setWidgetState('ready')}
              onError={() => setWidgetState('error')}
              className="block w-full max-w-full border-0 h-[560px] sm:h-[640px] lg:h-[700px] bg-transparent"
            />
          )}
        </div>

        {/* Honest Source & Delay Attribution */}
        <div className="border-t border-slate-800/80 px-4 py-3 text-[11px] text-[#94A3B8] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5">
          <span>
            {lang === 'id'
              ? 'Menampilkan waktu event, mata uang/negara, tingkat dampak, Actual, Forecast, dan Previous.'
              : 'Displays event times, currency/country, impact rating, Actual, Forecast, and Previous values.'}
          </span>
          <span className="shrink-0 text-[#CBD5E1]">
            {lang === 'id'
              ? 'Data mengikuti jadwal penyedia widget (dapat tertunda).'
              : 'Data schedule provided by TradingView (updates may be delayed).'}
          </span>
        </div>
      </div>
    </div>
  );
}
