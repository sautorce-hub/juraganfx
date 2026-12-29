import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

/**
 * Gambar alert sinyal per sinyal untuk bot Telegram — varian A "kartu level".
 * Chart candlestick XAU M5 asli (biquote MT5, feed yang sama dengan sinyal)
 * + EMA20/EMA50/VWAP/RSI14 + garis Entry/TP1/TP2/TP3/SL, lalu kartu level
 * TP/SL besar di bawahnya. Update tahap: level HIT ditandai centang menyala,
 * yang tidak tercapai diredupkan, hasil pips di bar bawah.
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
  publishedAt?: string | null;
}

interface Candle { t: number; o: number; h: number; l: number; c: number }

const fmt = (n: number) => n.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtPips = (n: number) => `${n >= 0 ? '+' : ''}${n.toLocaleString('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const C = {
  ink: '#07070a', panel: '#111015', card: '#17161c', txt: '#fcfaf6', mut: '#aca69e',
  org: '#f97316', gold: '#f5b731', amber: '#ffb042', grn: '#2dd4a0',
  red: '#f85a5a', blu: '#60a5fa', pur: '#c084fc', line: '#3a342e', grid: '#26242a',
  dimBorder: '#2c2a30', dimChip: '#3a3a40', dimTxt: '#6f6f76', dimPips: '#55555c',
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
  TP1_HIT: { label: 'TP1 HIT', color: C.grn },
  TP2_HIT: { label: 'TP2 HIT', color: C.grn },
  TP3_HIT: { label: 'TP3 HIT', color: C.gold },
  SL_HIT: { label: 'SL HIT', color: C.red },
  BE_CLOSED: { label: 'BE', color: C.org },
  EXPIRED: { label: 'EXPIRED', color: C.mut },
};

type LevelState = 'new' | 'hit' | 'active' | 'dim' | 'moved' | 'be';

interface LevelCard {
  lab: string;
  price: number;
  pips: number;
  sub: string;
  color: string;
  hitBg: string;
  state: LevelState;
  status: string;
}

export function buildSignalChartSvg(data: SignalChartData, candlesAll: Candle[]): string {
  const dir = data.direction.toUpperCase() === 'SELL' ? 'SELL' : 'BUY';
  const dirColor = dir === 'BUY' ? C.grn : C.red;
  const stage = data.stage || 'NEW';
  const isNew = stage === 'NEW';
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

  const pipsOf = (to: number) => Math.round(Math.abs(to - data.entry) * 10)
    * (dir === 'BUY' ? Math.sign(to - data.entry) : Math.sign(data.entry - to));
  const tpHit = (n: number) =>
    (stage === 'TP1_HIT' && n === 1)
    || (stage === 'TP2_HIT' && n <= 2)
    || (stage === 'TP3_HIT' && n <= 3)
    || (stage === 'BE_CLOSED' && n === 1);
  const terminal = stage === 'TP3_HIT' || stage === 'SL_HIT' || stage === 'BE_CLOSED' || stage === 'EXPIRED';

  const cards: LevelCard[] = [];
  const tpDefs = [
    { lab: 'TP1', v: data.tp1, sub: 'tutup 50%', color: C.grn, hitBg: '#0d2b21' },
    ...(data.tp2 ? [{ lab: 'TP2', v: data.tp2, sub: 'tutup 30%', color: C.grn, hitBg: '#0d2b21' }] : []),
    ...(data.tp3 ? [{ lab: 'TP3', v: data.tp3, sub: 'tutup 20%', color: C.gold, hitBg: '#2b2108' }] : []),
  ];
  tpDefs.forEach((d, i) => {
    const n = i + 1;
    let state: LevelState = 'new';
    let status = '›';
    if (!isNew) {
      if (tpHit(n)) { state = 'hit'; status = 'HIT'; }
      else if (!terminal) { state = 'active'; status = 'AKTIF'; }
      else { state = 'dim'; status = '—'; }
    }
    cards.push({ lab: d.lab, price: d.v, pips: pipsOf(d.v), sub: d.sub, color: d.color, hitBg: d.hitBg, state, status });
  });
  // Kartu SL: harga mengikuti SL aktif setelah TP1/TP2 HIT.
  let slPrice = data.sl;
  let slState: LevelState = 'new';
  let slStatus = '›';
  if (stage === 'TP1_HIT') { slPrice = data.entry; slState = 'moved'; slStatus = '→ ENTRY'; }
  else if (stage === 'TP2_HIT') { slPrice = data.tp1; slState = 'moved'; slStatus = '→ TP1'; }
  else if (stage === 'SL_HIT') { slState = 'hit'; slStatus = 'HIT'; }
  else if (stage === 'BE_CLOSED') { slPrice = data.entry; slState = 'be'; slStatus = 'BE'; }
  else if (terminal) { slState = 'dim'; slStatus = '—'; }
  cards.push({
    lab: 'SL', price: slPrice, pips: pipsOf(data.sl), sub: 'risiko maks',
    color: C.red, hitBg: '#2e1414', state: slState, status: slStatus,
  });

  const W = 1080;
  const x0 = 36; const x1 = W - 36;
  const chartY0 = 176; const chartY1 = 560;
  const entryY = chartY1 + 24; const entryH = 84;
  const cardsY = entryY + entryH + 16;
  const cardH = 104; const cardGap = 16;
  const cardsH = cards.length * cardH + (cards.length - 1) * cardGap;
  const bottomY = cardsY + cardsH + 24;
  const H = bottomY + 92 + 36;
  const cx0 = x0 + 24; const cx1 = x1 - 168;
  const cy0 = chartY0 + 64; const cy1 = chartY1 - 64;

  const levels = [
    ...(data.tp3 ? [{ lab: 'TP3', v: data.tp3, c: C.gold, hit: tpHit(3), dim: terminal && !tpHit(3) }] : []),
    ...(data.tp2 ? [{ lab: 'TP2', v: data.tp2, c: C.grn, hit: tpHit(2), dim: terminal && !tpHit(2) }] : []),
    { lab: 'TP1', v: data.tp1, c: C.grn, hit: tpHit(1), dim: terminal && !tpHit(1) },
    { lab: 'ENTRY', v: data.entry, c: C.txt, hit: false, dim: false },
    {
      lab: 'SL', v: data.sl, c: C.red,
      hit: stage === 'SL_HIT' || stage === 'BE_CLOSED',
      dim: stage === 'TP3_HIT' || stage === 'EXPIRED',
    },
  ];
  let lo = Math.min(...candles.map((c) => c.l), ...levels.map((l) => l.v));
  let hi = Math.max(...candles.map((c) => c.h), ...levels.map((l) => l.v));
  const pad = (hi - lo) * 0.06 || 1;
  lo -= pad; hi += pad;
  const Y = (v: number) => cy0 + ((hi - v) / (hi - lo)) * (cy1 - cy0);
  const cw = (cx1 - cx0) / show;
  const X = (i: number) => cx0 + i * cw + cw / 2;
  const font = 'DejaVu Sans, sans-serif';
  const text = (x: number, y: number, s: string, size: number, fill: string, weight = 'bold', anchor = 'start') =>
    `<text x="${x}" y="${y}" font-family="${font}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${esc(s)}</text>`;
  const checkMark = (x: number, y: number, color: string, scale = 1) =>
    `<polyline points="${x - 9 * scale},${y} ${x - 3 * scale},${y + 7 * scale} ${x + 10 * scale},${y - 8 * scale}" fill="none" stroke="${color}" stroke-width="${4 * scale}" stroke-linecap="round" stroke-linejoin="round"/>`;

  let logo = '';
  try {
    const logoPath = path.join(process.cwd(), 'public', 'assets', 'jfx-logo-transparan.png');
    const b64 = fs.readFileSync(logoPath).toString('base64');
    logo = `<image x="30" y="22" width="104" height="104" href="data:image/png;base64,${b64}"/>`;
  } catch { /* logo opsional */ }

  const stagePill = STAGE_PILL[stage];
  const pillText = stagePill ? stagePill.label : `${dir === 'BUY' ? '▲' : '▼'} ${dir}`;
  const pillColor = stagePill ? stagePill.color : dirColor;
  const pillW = Math.max(196, 44 + pillText.length * 20);

  const parts: string[] = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`);
  parts.push(`<defs><radialGradient id="glow" cx="88%" cy="0%" r="55%"><stop offset="0%" stop-color="${C.org}" stop-opacity="0.35"/><stop offset="100%" stop-color="${C.org}" stop-opacity="0"/></radialGradient></defs>`);
  parts.push(`<rect width="${W}" height="${H}" fill="${C.ink}"/><rect width="${W}" height="${H}" fill="url(#glow)"/>`);
  parts.push(logo);
  parts.push(text(152, 78, 'JURAGAN FX', 46, C.txt));
  parts.push(text(154, 118, `${isNew ? 'SINYAL' : 'UPDATE'} ${dir} XAU/USD · ${data.timeframe}`, 23, C.org));
  parts.push(`<rect x="${W - 56 - pillW}" y="30" width="${pillW}" height="58" rx="29" fill="${pillColor}"/>`);
  parts.push(text(W - 56 - pillW / 2, 69, pillText, 30, '#0a0f0a', 'bold', 'middle'));
  parts.push(`<rect x="${W - 252}" y="100" width="196" height="46" rx="23" fill="${C.gold}"/>`);
  parts.push(text(W - 154, 132, 'VIP GOLD+', 25, '#1e1404', 'bold', 'middle'));

  // Panel chart analisa
  parts.push(`<rect x="${x0}" y="${chartY0}" width="${x1 - x0}" height="${chartY1 - chartY0}" rx="26" fill="${C.panel}" stroke="${C.line}" stroke-width="2"/>`);
  parts.push(text(x0 + 24, chartY0 + 40, `EMA20 · EMA50 · VWAP · RSI ${rsi[rsi.length - 1].toFixed(1).replace('.', ',')}`, 22, C.mut));
  for (let i = 0; i < 5; i++) {
    const v = lo + ((hi - lo) * i) / 4;
    const yy = Y(v);
    parts.push(`<line x1="${cx0}" y1="${yy}" x2="${cx1}" y2="${yy}" stroke="${C.grid}" stroke-width="1"/>`);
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
  const chipYs = levels.map((lv) => Y(lv.v));
  const order = chipYs.map((y, i) => i).sort((a, b) => chipYs[a] - chipYs[b]);
  for (let k = 1; k < order.length; k++) {
    const prev = order[k - 1]; const cur = order[k];
    if (chipYs[cur] - chipYs[prev] < 40) chipYs[cur] = chipYs[prev] + 40;
  }
  const overflow = chipYs[order[order.length - 1]] - (chartY1 - 24);
  if (overflow > 0) for (let i = 0; i < chipYs.length; i++) chipYs[i] -= overflow;
  levels.forEach((lv, li) => {
    const yy = Y(lv.v);
    const chipY = chipYs[li];
    const col = lv.dim ? C.dimTxt : lv.c;
    parts.push(`<line x1="${cx0}" y1="${yy}" x2="${cx1}" y2="${yy}" stroke="${col}" stroke-width="${lv.hit ? 4 : 2}" stroke-dasharray="10 8"/>`);
    if (Math.abs(chipY - yy) > 4) {
      parts.push(`<line x1="${cx1}" y1="${yy}" x2="${cx1 + 8}" y2="${chipY}" stroke="${col}" stroke-width="2"/>`);
    }
    if (lv.hit || lv.dim) {
      parts.push(`<rect x="${cx1 + 8}" y="${chipY - 18}" width="154" height="36" rx="9" fill="${C.panel}" stroke="${col}" stroke-width="2"/>`);
      if (lv.hit) parts.push(checkMark(cx1 + 34, chipY, col, 0.8));
      parts.push(text(cx1 + (lv.hit ? 98 : 85), chipY + 7, lv.lab, 20, col, 'bold', 'middle'));
    } else {
      parts.push(`<rect x="${cx1 + 8}" y="${chipY - 18}" width="154" height="36" rx="9" fill="${lv.c}"/>`);
      parts.push(text(cx1 + 85, chipY + 7, lv.lab, 20, '#0a0a0a', 'bold', 'middle'));
    }
  });
  // Strip RSI di dasar panel chart
  const ry0 = chartY1 - 52; const ry1 = chartY1 - 16;
  parts.push(`<polyline points="${rsi.map((v, i) => `${X(i).toFixed(1)},${(ry1 - ((ry1 - ry0) * v) / 100).toFixed(1)}`).join(' ')}" fill="none" stroke="${C.amber}" stroke-width="2" opacity="0.75"/>`);

  // Kartu ENTRY
  const wib = data.publishedAt
    ? new Date(data.publishedAt).toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit' }).replace(':', '.')
    : '';
  const entryRight = stage === 'TP1_HIT' || stage === 'BE_CLOSED'
    ? { s: 'SL → entry', c: C.org }
    : stage === 'TP2_HIT'
      ? { s: 'SL → TP1', c: C.org }
      : { s: wib ? `${wib} WIB` : '', c: C.mut };
  parts.push(`<rect x="${x0}" y="${entryY}" width="${x1 - x0}" height="${entryH}" rx="20" fill="#1d1c22" stroke="#4a4750" stroke-width="2"/>`);
  parts.push(text(x0 + 28, entryY + 54, 'ENTRY', 30, C.mut));
  parts.push(text(W / 2, entryY + 58, fmt(data.entry), 44, C.txt, 'bold', 'middle'));
  if (entryRight.s) parts.push(text(x1 - 28, entryY + 52, entryRight.s, 26, entryRight.c, 'bold', 'end'));

  // Kartu level TP/SL (varian A)
  cards.forEach((card, i) => {
    const y = cardsY + i * (cardH + cardGap);
    const dim = card.state === 'dim';
    const hit = card.state === 'hit' || card.state === 'be';
    const border = dim ? C.dimBorder : card.color;
    const bg = hit ? card.hitBg : dim ? '#141318' : C.card;
    const chipBg = dim ? C.dimChip : card.color;
    const chipTxt = dim ? '#9a9aa2' : '#0a0a0a';
    const priceCol = dim ? C.dimTxt : C.txt;
    const pipsCol = dim ? C.dimPips : card.color;
    const subCol = dim ? C.dimPips : C.mut;
    const statusCol = dim ? C.dimPips : card.state === 'new' ? C.mut : card.color;
    parts.push(`<rect x="${x0}" y="${y}" width="${x1 - x0}" height="${cardH}" rx="22" fill="${bg}" stroke="${border}" stroke-width="2.5"/>`);
    parts.push(`<rect x="${x0 + 20}" y="${y + 22}" width="150" height="60" rx="16" fill="${chipBg}"/>`);
    parts.push(text(x0 + 95, y + 63, card.lab, 34, chipTxt, 'bold', 'middle'));
    parts.push(text(x0 + 196, y + 66, fmt(card.price), 46, priceCol));
    parts.push(text(640, y + 52, `${card.pips >= 0 ? '+' : ''}${card.pips} pips`, 38, pipsCol));
    parts.push(text(652, y + 86, card.sub, 24, subCol, 'normal'));
    parts.push(text(x1 - 30, y + 62, card.status, 28, statusCol, 'bold', 'end'));
    if (hit) parts.push(checkMark(x1 - 30 - card.status.length * 19 - 18, y + 52, statusCol, 1));
  });

  // Bar bawah: footer sinyal baru / hasil update
  if (isNew) {
    parts.push(text(W / 2, bottomY + 34, 'TP1 HIT → SL ke entry · TP2 HIT → SL ke TP1', 27, C.org, 'bold', 'middle'));
    parts.push(text(W / 2, bottomY + 72, 'Akun Zero Exness disarankan', 24, C.mut, 'normal', 'middle'));
  } else {
    const total = data.totalPips !== null && data.totalPips !== undefined && Number.isFinite(data.totalPips)
      ? data.totalPips : null;
    let barText = '';
    let barColor = C.grn;
    let barBg = '#0d2b21';
    if (stage === 'TP1_HIT') {
      const locked = total ?? Math.round(pipsOf(data.tp1) * 0.5 * 10) / 10;
      barText = `Terkunci ${fmtPips(locked)} pips · sisa 50% aman`;
    } else if (stage === 'TP2_HIT') {
      barText = `Terkunci ${fmtPips(total ?? 0)} pips · sisa 20% aman`;
    } else if (stage === 'TP3_HIT') {
      barText = `Hasil akhir ${fmtPips(total ?? 0)} pips`;
      barColor = C.gold; barBg = '#2b2108';
    } else if (stage === 'SL_HIT') {
      barText = `Hasil akhir ${fmtPips(total ?? pipsOf(data.sl))} pips`;
      barColor = C.red; barBg = '#2e1414';
    } else if (stage === 'BE_CLOSED') {
      barText = `Hasil akhir ${fmtPips(total ?? 0)} pips dari TP1`;
      barColor = C.org; barBg = '#2b1a08';
    } else {
      barText = `Hasil akhir ${fmtPips(total ?? 0)} pips`;
      barColor = C.mut; barBg = '#1d1c22';
    }
    parts.push(`<rect x="${x0}" y="${bottomY}" width="${x1 - x0}" height="72" rx="20" fill="${barBg}" stroke="${barColor}" stroke-width="2.5"/>`);
    parts.push(text(W / 2, bottomY + 47, barText, 32, barColor, 'bold', 'middle'));
  }

  parts.push('</svg>');
  return parts.join('\n');
}

/**
 * Render PNG alert sinyal varian A untuk satu sinyal+tahap, di-cache per
 * id+tahap supaya banyak penerima tidak render ulang. Return null bila gagal
 * (pemanggil fallback banner statis).
 */
export async function renderSignalChartPng(data: SignalChartData): Promise<string | null> {
  try {
    const cachePath = path.join(os.tmpdir(), `jfx-signal-chart-a-${data.signalId}-${data.stage}.png`);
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
