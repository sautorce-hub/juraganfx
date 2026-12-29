import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

/**
 * Gambar chart analisa per sinyal untuk alert bot Telegram.
 * Candlestick XAU M5 asli (biquote MT5, feed yang sama dengan sinyal)
 * + EMA20/EMA50/VWAP/RSI14 + garis Entry/TP1/TP2/TP3/SL.
 * SVG dirender jadi PNG via ImageMagick `convert` di server;
 * bila gagal, pemanggil fallback ke banner statis.
 */

const execFileAsync = promisify(execFile);

export interface SignalChartData {
  signalId: number;
  stage: string;
  direction: string;
  timeframe: string;
  entry: number;
  tp1: number;
  tp2: number | null;
  tp3: number | null;
  sl: number;
  totalPips?: number | null;
}

interface Candle { t: number; o: number; h: number; l: number; c: number }

const fmt = (n: number) => n.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const C = {
  ink: '#07070a', panel: '#111015', txt: '#fcfaf6', mut: '#aca69e',
  org: '#f97316', gold: '#f5b731', amber: '#ffb042', grn: '#2dd4a0',
  red: '#f85a5a', blu: '#60a5fa', pur: '#c084fc', line: '#3a342e', grid: '#26242a',
};

function ema(vals: number[], n: number): number[] {
  const k = 2 / (n + 1);
  const out: number[] = [];
  let e = vals[0];
  for (const v of vals) { e = v * k + e * (1 - k); out.push(e); }
  return out;
}

function rsi14(closes: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < closes.length; i++) {
    if (i < 14) { out.push(50); continue; }
    let g = 0; let l = 0;
    for (let j = i - 13; j <= i; j++) {
      const d = closes[j] - closes[j - 1];
      g += Math.max(d, 0); l += Math.max(-d, 0);
    }
    out.push(l === 0 ? 100 : 100 - 100 / (1 + g / l));
  }
  return out;
}

async function fetchCandles(limit = 160): Promise<Candle[]> {
  const res = await fetch(`https://biquote.io/api/XAUUSD/ohlc?interval=5m&limit=${limit}`, {
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new Error(`biquote ohlc ${res.status}`);
  const json = (await res.json()) as {
    bars?: Array<{ openTime: string; open: number; high: number; low: number; close: number }>;
  };
  const bars = (json.bars || []).slice().reverse();
  return bars
    .map((b) => ({
      t: new Date(b.openTime).getTime(),
      o: Number(b.open), h: Number(b.high), l: Number(b.low), c: Number(b.close),
    }))
    .filter((b) => [b.o, b.h, b.l, b.c].every((v) => Number.isFinite(v) && v > 0));
}

const STAGE_PILL: Record<string, { label: string; color: string }> = {
  TP1_HIT: { label: 'TP1 KENA', color: C.grn },
  TP2_HIT: { label: 'TP2 KENA', color: C.grn },
  TP3_HIT: { label: 'TP3 KENA', color: C.gold },
  SL_HIT: { label: 'SL KENA', color: C.red },
  BE_CLOSED: { label: 'BE — SL DI ENTRY', color: C.amber },
  EXPIRED: { label: 'EXPIRED', color: C.mut },
};

export function buildSignalChartSvg(data: SignalChartData, candlesAll: Candle[]): string {
  const dir = data.direction.toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
  const dirColor = dir === 'BUY' ? C.grn : C.red;
  const closes = candlesAll.map((c) => c.c);
  const e20All = ema(closes, 20);
  const e50All = ema(closes, 50);
  const rsiAll = rsi14(closes);
  // VWAP sesi: kumulatif sejak awal hari UTC terakhir pada data.
  const vwapAll: number[] = [];
  let pv = 0; let vv = 0; let day = -1;
  for (const c of candlesAll) {
    const d = new Date(c.t).getUTCDate();
    if (d !== day) { day = d; pv = 0; vv = 0; }
    const tp = (c.h + c.l + c.c) / 3;
    const vol = Math.max(c.h - c.l, 0.01);
    pv += tp * vol; vv += vol;
    vwapAll.push(pv / vv);
  }
  const show = Math.min(72, candlesAll.length);
  const candles = candlesAll.slice(-show);
  const e20 = e20All.slice(-show);
  const e50 = e50All.slice(-show);
  const vwap = vwapAll.slice(-show);
  const rsi = rsiAll.slice(-show);

  const W = 1080; const H = 1080;
  const x0 = 36; const y0 = 176; const x1 = W - 36; const y1 = 1010;
  const cx0 = x0 + 24; const cy0 = y0 + 96; const cx1 = x1 - 168; const cy1 = y1 - 150;
  const levels = [
    ...(data.tp3 ? [{ lab: 'TP3', v: data.tp3, c: C.gold }] : []),
    ...(data.tp2 ? [{ lab: 'TP2', v: data.tp2, c: C.grn }] : []),
    { lab: 'TP1', v: data.tp1, c: C.grn },
    { lab: 'ENTRY', v: data.entry, c: C.txt },
    { lab: 'SL', v: data.sl, c: C.red },
  ];
  let lo = Math.min(...candles.map((c) => c.l), ...levels.map((l) => l.v));
  let hi = Math.max(...candles.map((c) => c.h), ...levels.map((l) => l.v));
  const pad = (hi - lo) * 0.06 || 1;
  lo -= pad; hi += pad;
  const Y = (v: number) => cy0 + ((hi - v) / (hi - lo)) * (cy1 - cy0);
  const cw = (cx1 - cx0) / show;
  const X = (i: number) => cx0 + i * cw + cw / 2;
  const font = 'DejaVu Sans, sans-serif';

  let logo = '';
  try {
    const logoPath = path.join(process.cwd(), 'public', 'assets', 'jfx-logo-transparan.png');
    const b64 = fs.readFileSync(logoPath).toString('base64');
    logo = `<image x="30" y="22" width="104" height="104" href="data:image/png;base64,${b64}"/>`;
  } catch { /* logo opsional */ }

  const stagePill = STAGE_PILL[data.stage];
  const pillText = stagePill ? stagePill.label : `${dir === 'BUY' ? '▲' : '▼'} ${dir} · ${esc(data.timeframe)}`;
  const pillColor = stagePill ? stagePill.color : dirColor;
  const pillW = 34 + pillText.length * 19;

  const parts: string[] = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`);
  parts.push(`<defs><radialGradient id="glow" cx="88%" cy="0%" r="55%"><stop offset="0%" stop-color="${C.org}" stop-opacity="0.35"/><stop offset="100%" stop-color="${C.org}" stop-opacity="0"/></radialGradient></defs>`);
  parts.push(`<rect width="${W}" height="${H}" fill="${C.ink}"/><rect width="${W}" height="${H}" fill="url(#glow)"/>`);
  parts.push(logo);
  parts.push(`<text x="152" y="78" font-family="${font}" font-size="46" font-weight="bold" fill="${C.txt}">JURAGAN FX</text>`);
  parts.push(`<text x="154" y="118" font-family="${font}" font-size="23" font-weight="bold" fill="${C.amber}">FOREX IB PARTNER · SINYAL XAU/USD</text>`);
  parts.push(`<rect x="${W - 56 - pillW}" y="34" width="${pillW}" height="58" rx="29" fill="${pillColor}"/>`);
  parts.push(`<text x="${W - 56 - pillW / 2}" y="73" font-family="${font}" font-size="30" font-weight="bold" fill="#0a0f0a" text-anchor="middle">${esc(pillText)}</text>`);
  parts.push(`<rect x="${W - 252}" y="104" width="196" height="46" rx="23" fill="${C.gold}"/>`);
  parts.push(`<text x="${W - 154}" y="136" font-family="${font}" font-size="25" font-weight="bold" fill="#1e1404" text-anchor="middle">VIP GOLD+</text>`);

  // Panel chart
  parts.push(`<rect x="${x0}" y="${y0}" width="${x1 - x0}" height="${y1 - y0}" rx="26" fill="${C.panel}" stroke="${C.line}" stroke-width="2"/>`);
  parts.push(`<text x="${x0 + 24}" y="${y0 + 44}" font-family="${font}" font-size="28" font-weight="bold" fill="${C.txt}">XAU/USD · ${esc(data.timeframe)} · chart analisa</text>`);
  parts.push(`<text x="${x0 + 24}" y="${y0 + 78}" font-family="${font}" font-size="22" fill="${C.mut}">Candlestick asli · level sinyal tergambar di chart</text>`);
  [['EMA20', C.blu], ['EMA50', C.pur], ['VWAP', C.amber]].forEach(([lab, c], i) => {
    const lx = x1 - 372 + i * 122;
    parts.push(`<line x1="${lx}" y1="${y0 + 36}" x2="${lx + 34}" y2="${y0 + 36}" stroke="${c}" stroke-width="4"/>`);
    parts.push(`<text x="${lx + 42}" y="${y0 + 44}" font-family="${font}" font-size="21" font-weight="bold" fill="${c}">${lab}</text>`);
  });
  for (let i = 0; i < 6; i++) {
    const v = lo + ((hi - lo) * i) / 5;
    const yy = Y(v);
    parts.push(`<line x1="${cx0}" y1="${yy}" x2="${cx1}" y2="${yy}" stroke="${C.grid}" stroke-width="1"/>`);
    parts.push(`<text x="${cx1 + 12}" y="${yy + 7}" font-family="${font}" font-size="20" fill="${C.mut}">${fmt(v)}</text>`);
  }
  candles.forEach((c, i) => {
    const cc = c.c >= c.o ? C.grn : C.red;
    const top = Y(Math.max(c.o, c.c));
    const bot = Y(Math.min(c.o, c.c));
    parts.push(`<line x1="${X(i)}" y1="${Y(c.h)}" x2="${X(i)}" y2="${Y(c.l)}" stroke="${cc}" stroke-width="2"/>`);
    parts.push(`<rect x="${X(i) - cw * 0.32}" y="${top}" width="${cw * 0.64}" height="${Math.max(bot - top, 3)}" fill="${cc}"/>`);
  });
  const poly = (series: number[], color: string) =>
    `<polyline points="${series.map((v, i) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(' ')}" fill="none" stroke="${color}" stroke-width="3"/>`;
  parts.push(poly(e20, C.blu), poly(e50, C.pur), poly(vwap, C.amber));
  for (const lv of levels) {
    const yy = Y(lv.v);
    const hit = (data.stage === 'TP1_HIT' && lv.lab === 'TP1')
      || (data.stage === 'TP2_HIT' && (lv.lab === 'TP1' || lv.lab === 'TP2'))
      || (data.stage === 'TP3_HIT' && lv.lab.startsWith('TP'))
      || (data.stage === 'SL_HIT' && lv.lab === 'SL');
    parts.push(`<line x1="${cx0}" y1="${yy}" x2="${cx1}" y2="${yy}" stroke="${lv.c}" stroke-width="${hit ? 4 : 2}" stroke-dasharray="10 8"/>`);
    parts.push(`<rect x="${cx1 + 8}" y="${yy - 18}" width="154" height="36" rx="9" fill="${lv.c}"/>`);
    parts.push(`<text x="${cx1 + 18}" y="${yy + 7}" font-family="${font}" font-size="20" font-weight="bold" fill="#0a0a0a">${lv.lab} ${fmt(lv.v)}</text>`);
  }
  // RSI
  const ry0 = y1 - 132; const ry1 = y1 - 28;
  parts.push(`<text x="${x0 + 24}" y="${ry0 + 4}" font-family="${font}" font-size="21" font-weight="bold" fill="${C.mut}">RSI 14</text>`);
  parts.push(`<text x="${x0 + 112}" y="${ry0 + 4}" font-family="${font}" font-size="23" font-weight="bold" fill="${C.amber}">${rsi[rsi.length - 1].toFixed(1)}</text>`);
  for (const lv of [30, 70]) {
    const yy = ry1 - ((ry1 - ry0) * lv) / 100;
    parts.push(`<line x1="${cx0}" y1="${yy}" x2="${cx1}" y2="${yy}" stroke="#463c32" stroke-width="1"/>`);
  }
  parts.push(`<polyline points="${rsi.map((v, i) => `${X(i).toFixed(1)},${(ry1 - ((ry1 - ry0) * v) / 100).toFixed(1)}`).join(' ')}" fill="none" stroke="${C.amber}" stroke-width="3"/>`);
  parts.push('</svg>');
  return parts.join('\n');
}

/**
 * Render PNG chart analisa untuk satu sinyal+tahap, di-cache per id+tahap
 * supaya banyak penerima tidak render ulang. Return null bila gagal
 * (pemanggil fallback banner statis).
 */
export async function renderSignalChartPng(data: SignalChartData): Promise<string | null> {
  try {
    const cachePath = path.join(os.tmpdir(), `jfx-signal-chart-${data.signalId}-${data.stage}.png`);
    if (fs.existsSync(cachePath) && fs.statSync(cachePath).size > 10_000) return cachePath;
    const candles = await fetchCandles();
    if (candles.length < 60) return null;
    const svg = buildSignalChartSvg(data, candles);
    const svgPath = `${cachePath}.svg`;
    fs.writeFileSync(svgPath, svg);
    await execFileAsync('convert', [svgPath, cachePath], { timeout: 20_000 });
    fs.rmSync(svgPath, { force: true });
    return fs.existsSync(cachePath) && fs.statSync(cachePath).size > 10_000 ? cachePath : null;
  } catch {
    return null;
  }
}
