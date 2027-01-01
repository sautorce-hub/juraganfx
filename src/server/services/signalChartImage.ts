import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

/**
 * Gambar alert Signal per signal untuk bot Telegram — desain
 * "terminal glass" premium2 varian A (disetujui user 30 Des 2026).
 * Chart candlestick XAU M5 asli (biquote MT5, feed yang sama dengan
 * signal) + EMA20/EMA50/VWAP/RSI14 + garis Entry/TP1/TP2/TP3/SL,
 * kartu ENTRY, kartu level TP/SL, dan strip update di bawah.
 * Update tahap: level HIT menyala dengan centang, yang belum tercapai
 * diredupkan, strip menunjukkan pips terkunci/hasil akhir.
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
const fmtPips = (n: number) => {
  const r = Math.round(n * 10) / 10;
  if (r === 0) return '0';
  const s = Number.isInteger(r)
    ? String(Math.abs(r))
    : Math.abs(r).toLocaleString('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return `${r > 0 ? '+' : '-'}${s}`;
};
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const C = {
  ink: '#06070a', panel: '#12141c', card: '#10121a', entryCard: '#181a24',
  txt: '#ffffff', mut: '#969baa', dim: '#696e7d', dimBorder: '#373a46',
  dimChip: '#2d303c', dimNote: '#5a5f6e',
  org: '#ff8c00', orgSoft: '#ff9628', gold: '#ffbe3c', grn: '#32dc96',
  red: '#ff505a', blu: '#60a5fa', pur: '#c084fc', amber: '#ffaa28',
  dark: '#08080a',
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
  BE_CLOSED: { label: 'BE HIT', color: C.org },
  EXPIRED: { label: 'EXPIRED', color: C.mut },
};

type LevelState = 'new' | 'hit' | 'dim';

interface LevelCard {
  lab: string;
  price: number;
  pips: number;
  sub: string;
  color: string;
  state: LevelState;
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
  const show = Math.min(56, candlesAll.length);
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
  const tp1Pips = pipsOf(data.tp1);
  const lockedTp1 = Math.round(tp1Pips * 0.5 * 10) / 10;
  const lockedTp2 = Math.round((tp1Pips * 0.5 + (data.tp2 ? pipsOf(data.tp2) * 0.3 : 0)) * 10) / 10;
  const total = data.totalPips !== null && data.totalPips !== undefined && Number.isFinite(data.totalPips)
    ? Math.round(data.totalPips * 10) / 10
    : null;

  const cards: LevelCard[] = [];
  const tpDefs = [
    { lab: 'TP1', v: data.tp1, sub: 'tutup 50%', color: C.grn },
    ...(data.tp2 ? [{ lab: 'TP2', v: data.tp2, sub: 'tutup 30%', color: C.grn }] : []),
    ...(data.tp3 ? [{ lab: 'TP3', v: data.tp3, sub: 'tutup 20%', color: C.gold }] : []),
  ];
  tpDefs.forEach((d, i) => {
    const state: LevelState = isNew ? 'new' : tpHit(i + 1) ? 'hit' : 'dim';
    cards.push({ lab: d.lab, price: d.v, pips: pipsOf(d.v), sub: d.sub, color: d.color, state });
  });
  // Kartu SL mengikuti SL aktif setelah TP1/TP2 HIT (preview premium2 A).
  let slCard: LevelCard;
  if (stage === 'TP1_HIT') {
    slCard = { lab: 'SL', price: data.entry, pips: 0, sub: 'SL di entry', color: C.red, state: 'dim' };
  } else if (stage === 'TP2_HIT') {
    slCard = { lab: 'SL', price: data.tp1, pips: tp1Pips, sub: 'SL di TP1', color: C.red, state: 'dim' };
  } else if (stage === 'BE_CLOSED') {
    slCard = { lab: 'SL', price: data.entry, pips: 0, sub: 'SL di entry', color: C.red, state: 'hit' };
  } else if (stage === 'SL_HIT') {
    slCard = { lab: 'SL', price: data.sl, pips: pipsOf(data.sl), sub: 'risiko maks', color: C.red, state: 'hit' };
  } else {
    slCard = {
      lab: 'SL', price: data.sl, pips: pipsOf(data.sl), sub: 'risiko maks',
      color: C.red, state: isNew ? 'new' : 'dim',
    };
  }
  cards.push(slCard);

  // Baris SISA POSISI (preview disetujui user 1 Jan 2027): status sisa
  // posisi setelah TP1 HIT — MASIH JALAN, BE HIT, atau CLOSED.
  let sisa: { title: string; sub: string; color: string; icon: 'check' | 'dot' } | null = null;
  if (stage === 'TP1_HIT') {
    sisa = {
      title: 'SISA 50% · MASIH JALAN',
      sub: `Aktif · SL di entry ${fmt(data.entry)}${data.tp2 ? ` · target TP2 ${fmt(data.tp2)}` : ''}`,
      color: C.grn, icon: 'dot',
    };
  } else if (stage === 'TP2_HIT') {
    sisa = {
      title: 'SISA 20% · MASIH JALAN',
      sub: `Aktif · SL di TP1 ${fmt(data.tp1)}${data.tp3 ? ` · target TP3 ${fmt(data.tp3)}` : ''}`,
      color: C.grn, icon: 'dot',
    };
  } else if (stage === 'BE_CLOSED') {
    sisa = {
      title: 'SISA 50% · BE HIT',
      sub: `Tertutup di entry ${fmt(data.entry)} · posisi selesai`,
      color: C.org, icon: 'check',
    };
  } else if (stage === 'TP3_HIT') {
    sisa = {
      title: 'SISA 20% · CLOSED',
      sub: 'Tertutup final · tidak ada sisa aktif',
      color: C.gold, icon: 'check',
    };
  } else if (stage === 'EXPIRED') {
    sisa = {
      title: 'SISA · CLOSED',
      sub: 'Tertutup final · tidak ada sisa aktif',
      color: C.mut, icon: 'check',
    };
  }

  const W = 1080;
  const cardsY = 800;
  const sisaY = cardsY + cards.length * 96 + 12;
  const stripY = sisaY + (sisa ? 118 + 12 : 0);
  const H = stripY + 118 + 36;
  const cx0 = 84; const cx1 = 890;
  const cy0 = 252; const cy1 = 566;

  const levels = [
    ...(data.tp3 ? [{ lab: 'TP3', v: data.tp3, c: C.gold, state: (isNew ? 'new' : tpHit(3) ? 'hit' : 'dim') as LevelState }] : []),
    ...(data.tp2 ? [{ lab: 'TP2', v: data.tp2, c: C.grn, state: (isNew ? 'new' : tpHit(2) ? 'hit' : 'dim') as LevelState }] : []),
    { lab: 'TP1', v: data.tp1, c: C.grn, state: (isNew ? 'new' : tpHit(1) ? 'hit' : 'dim') as LevelState },
    { lab: 'ENTRY', v: data.entry, c: C.txt, state: 'new' as LevelState },
    {
      lab: 'SL', v: data.sl, c: C.red,
      state: (isNew ? 'new' : stage === 'SL_HIT' || stage === 'BE_CLOSED' ? 'hit' : 'dim') as LevelState,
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
  const mono = 'DejaVu Sans Mono, monospace';
  const text = (x: number, y: number, s: string, size: number, fill: string, weight = 'bold', anchor = 'start', family = font) =>
    `<text x="${x}" y="${y}" font-family="${family}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}">${esc(s)}</text>`;
  const checkMark = (x: number, y: number, color: string, scale = 1) =>
    `<polyline points="${x - 10 * scale},${y} ${x - 3 * scale},${y + 8 * scale} ${x + 11 * scale},${y - 9 * scale}" fill="none" stroke="${color}" stroke-width="${5 * scale}" stroke-linecap="round" stroke-linejoin="round"/>`;
  const tint = (hex: string, f: number) => {
    const n = parseInt(hex.slice(1), 16);
    const r = Math.round(((n >> 16) & 255) * f);
    const g = Math.round(((n >> 8) & 255) * f);
    const b = Math.round((n & 255) * f);
    return `rgb(${r},${g},${b})`;
  };

  const parts: string[] = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">`);
  parts.push(`<defs><linearGradient id="topglow" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${C.org}" stop-opacity="0.20"/><stop offset="100%" stop-color="${C.org}" stop-opacity="0"/></linearGradient></defs>`);
  parts.push(`<rect width="${W}" height="${H}" fill="${C.ink}"/><rect width="${W}" height="320" fill="url(#topglow)"/>`);

  // Header terminal glass
  parts.push(text(48, 84, 'JURAGAN FX', 40, C.txt));
  parts.push(text(48, 118, `TERMINAL · XAU/USD ${data.timeframe}`, 24, C.orgSoft, 'bold', 'start', mono));
  parts.push(`<rect x="790" y="42" width="242" height="62" rx="31" fill="${C.org}"/>`);
  parts.push(text(911, 84, 'VIP GOLD+', 30, '#0a0a0a', 'bold', 'middle'));

  // Panel chart glass
  parts.push(`<rect x="48" y="140" width="984" height="520" rx="32" fill="${C.panel}" fill-opacity="0.94" stroke="${C.org}" stroke-opacity="0.45" stroke-width="2"/>`);
  parts.push(text(80, 218, `${dir === 'BUY' ? '▲' : '▼'} ${isNew ? 'SIGNAL' : 'UPDATE'} ${dir}`, 52, dirColor));
  const stagePill = STAGE_PILL[stage];
  if (stagePill) {
    parts.push(`<rect x="700" y="168" width="300" height="64" rx="32" fill="${stagePill.color}"/>`);
    parts.push(text(850, 211, stagePill.label, 34, C.dark, 'bold', 'middle'));
  } else if (data.publishedAt) {
    const wib = new Date(data.publishedAt)
      .toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hour12: false })
      .replace(':', '.');
    parts.push(text(1000, 210, `${wib} WIB`, 26, '#aaafbe', 'bold', 'end', mono));
  }
  candles.forEach((c, i) => {
    const cc = c.c >= c.o ? C.grn : C.red;
    const top = Y(Math.max(c.o, c.c));
    const bot = Y(Math.min(c.o, c.c));
    parts.push(`<line x1="${X(i)}" y1="${Y(c.h)}" x2="${X(i)}" y2="${Y(c.l)}" stroke="${cc}" stroke-width="3"/>`);
    parts.push(`<rect x="${X(i) - cw * 0.3}" y="${top}" width="${cw * 0.6}" height="${Math.max(bot - top, 3)}" fill="${cc}"/>`);
  });
  const poly = (series: number[], color: string) =>
    `<polyline points="${series.map((v, i) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(' ')}" fill="none" stroke="${color}" stroke-width="3" opacity="0.9"/>`;
  parts.push(poly(e20, C.blu), poly(e50, C.pur), poly(vwap, C.amber));
  const chipYs = levels.map((lv) => Math.min(Math.max(Y(lv.v), cy0 + 8), cy1 - 8));
  const order = chipYs.map((y, i) => i).sort((a, b) => chipYs[a] - chipYs[b]);
  for (let k = 1; k < order.length; k++) {
    const prev = order[k - 1]; const cur = order[k];
    if (chipYs[cur] - chipYs[prev] < 46) chipYs[cur] = chipYs[prev] + 46;
  }
  const overflow = chipYs[order[order.length - 1]] - (cy1 + 26);
  if (overflow > 0) for (let i = 0; i < chipYs.length; i++) chipYs[i] -= overflow;
  levels.forEach((lv, li) => {
    const yy = Y(lv.v);
    const chipY = chipYs[li];
    const col = lv.state === 'dim' ? C.dim : lv.c;
    parts.push(`<line x1="80" y1="${yy}" x2="900" y2="${yy}" stroke="${col}" stroke-width="${lv.state === 'hit' ? 3 : 2}" stroke-opacity="${lv.state === 'hit' ? 0.85 : 0.55}" stroke-dasharray="14 12"/>`);
    if (Math.abs(chipY - yy) > 4) {
      parts.push(`<line x1="900" y1="${yy}" x2="905" y2="${chipY}" stroke="${col}" stroke-width="2" stroke-opacity="0.7"/>`);
    }
    parts.push(`<rect x="905" y="${chipY - 20}" width="105" height="40" rx="10" fill="${col}"/>`);
    if (lv.state === 'hit') {
      parts.push(checkMark(928, chipY, C.dark, 0.75));
      parts.push(text(968, chipY + 8, lv.lab, 21, C.dark, 'bold', 'middle'));
    } else {
      parts.push(text(957, chipY + 8, lv.lab, 22, C.dark, 'bold', 'middle'));
    }
  });
  parts.push(text(80, 624, `EMA20 · EMA50 · VWAP · RSI ${rsi[rsi.length - 1].toFixed(1).replace('.', ',')}`, 24, C.mut, 'bold', 'start', mono));

  // Kartu ENTRY
  parts.push(`<rect x="48" y="688" width="984" height="90" rx="26" fill="${C.entryCard}" stroke="#5a5f73" stroke-width="2"/>`);
  parts.push(text(80, 746, 'ENTRY', 30, '#aaafbe'));
  parts.push(text(1000, 752, fmt(data.entry), 52, C.txt, 'bold', 'end', mono));

  // Kartu level TP/SL
  cards.forEach((card, i) => {
    const y = cardsY + i * 96;
    const hit = card.state === 'hit';
    const dim = card.state === 'dim';
    const bg = hit ? tint(card.color, 0.22) : dim ? '#0d0e14' : C.card;
    const border = dim ? C.dimBorder : card.color;
    const chipBg = dim ? C.dimChip : card.color;
    const chipTxt = dim ? C.dim : C.dark;
    const priceCol = dim ? C.dim : C.txt;
    const pipsCol = dim ? C.dim : card.color;
    const noteCol = dim ? C.dimNote : hit ? '#c8cdd7' : C.mut;
    parts.push(`<rect x="48" y="${y}" width="984" height="82" rx="22" fill="${bg}" stroke="${border}" stroke-width="${hit ? 3 : 2}"/>`);
    if (hit) {
      parts.push(`<rect x="68" y="${y + 16}" width="128" height="50" rx="14" fill="${chipBg}"/>`);
      parts.push(checkMark(94, y + 41, chipTxt, 0.9));
      parts.push(text(148, y + 52, card.lab, 28, chipTxt, 'bold', 'middle'));
      parts.push(text(222, y + 57, fmt(card.price), 42, priceCol, 'bold', 'start', mono));
    } else {
      parts.push(`<rect x="68" y="${y + 16}" width="108" height="50" rx="14" fill="${chipBg}"/>`);
      parts.push(text(122, y + 52, card.lab, 30, chipTxt, 'bold', 'middle'));
      parts.push(text(205, y + 57, fmt(card.price), 42, priceCol, 'bold', 'start', mono));
    }
    parts.push(text(1000, y + 40, `${fmtPips(card.pips)} pips`, 34, pipsCol, 'bold', 'end'));
    parts.push(text(1000, y + 70, hit ? `${card.sub} · HIT` : card.sub, 23, noteCol, 'normal', 'end'));
  });

  // Kartu SISA POSISI di bawah kartu level, di atas strip hasil.
  if (sisa) {
    parts.push(`<rect x="48" y="${sisaY}" width="984" height="118" rx="26" fill="${tint(sisa.color, 0.18)}" stroke="${sisa.color}" stroke-width="3"/>`);
    parts.push(`<circle cx="103" cy="${sisaY + 59}" r="27" fill="${sisa.color}"/>`);
    if (sisa.icon === 'check') {
      parts.push(checkMark(103, sisaY + 59, '#0a0a0a', 1.1));
    } else {
      parts.push(`<circle cx="103" cy="${sisaY + 59}" r="11" fill="#0a0a0a"/>`);
    }
    parts.push(text(152, sisaY + 36, 'SISA POSISI', 24, C.mut, 'bold', 'start', mono));
    parts.push(text(152, sisaY + 78, sisa.title, 40, sisa.color));
    parts.push(text(152, sisaY + 106, sisa.sub, 25, '#bec3d1', 'normal'));
  }

  // Strip bawah: rencana signal baru / update hasil
  let strip: { title: string; sub: string; big: string; color: string; icon: 'check' | 'cross' | 'clock' };
  if (isNew) {
    strip = {
      title: 'TP1 HIT → SL ke entry',
      sub: 'TP2 HIT → SL ke TP1 · satu posisi',
      big: fmtPips(tp1Pips), color: dirColor, icon: 'check',
    };
  } else if (stage === 'TP1_HIT') {
    strip = {
      title: 'UPDATE · TP1 HIT',
      sub: `50% terkunci ${fmtPips(lockedTp1)} pips · sisa 50% jalan, SL di entry`,
      big: fmtPips(lockedTp1), color: C.grn, icon: 'check',
    };
  } else if (stage === 'TP2_HIT') {
    strip = {
      title: 'UPDATE · TP2 HIT',
      sub: `80% terkunci ${fmtPips(lockedTp2)} pips · sisa 20%, SL di TP1`,
      big: fmtPips(lockedTp2), color: C.grn, icon: 'check',
    };
  } else if (stage === 'TP3_HIT') {
    const v = total ?? Math.round((lockedTp2 + (data.tp3 ? pipsOf(data.tp3) * 0.2 : 0)) * 10) / 10;
    strip = {
      title: 'SELESAI · TP3 HIT',
      sub: `Semua target tercapai · hasil akhir ${fmtPips(v)} pips`,
      big: fmtPips(v), color: C.gold, icon: 'check',
    };
  } else if (stage === 'SL_HIT') {
    const v = total ?? pipsOf(data.sl);
    strip = {
      title: 'SELESAI · SL HIT',
      sub: `Posisi tertutup · hasil akhir ${fmtPips(v)} pips`,
      big: fmtPips(v), color: C.red, icon: 'cross',
    };
  } else if (stage === 'BE_CLOSED') {
    const v = total ?? lockedTp1;
    strip = {
      title: 'SELESAI · BE HIT',
      sub: `Sisa 50% tertutup di entry · hasil akhir ${fmtPips(v)} pips`,
      big: fmtPips(v), color: C.org, icon: 'check',
    };
  } else {
    const v = total ?? 0;
    strip = {
      title: 'SELESAI · EXPIRED',
      sub: `Waktu habis, sisa ditutup · hasil akhir ${fmtPips(v)} pips`,
      big: fmtPips(v), color: C.mut, icon: 'clock',
    };
  }
  parts.push(`<rect x="48" y="${stripY}" width="984" height="118" rx="26" fill="${tint(strip.color, 0.18)}" stroke="${strip.color}" stroke-width="2"/>`);
  parts.push(`<circle cx="103" cy="${stripY + 59}" r="27" fill="${strip.color}"/>`);
  if (strip.icon === 'check') {
    parts.push(checkMark(103, stripY + 59, '#0a0a0a', 1.1));
  } else if (strip.icon === 'cross') {
    parts.push(`<path d="M92 ${stripY + 48} L114 ${stripY + 70} M114 ${stripY + 48} L92 ${stripY + 70}" stroke="#0a0a0a" stroke-width="6" stroke-linecap="round"/>`);
  } else {
    parts.push(`<path d="M103 ${stripY + 44} L103 ${stripY + 59} L114 ${stripY + 66}" fill="none" stroke="#0a0a0a" stroke-width="5" stroke-linecap="round"/>`);
  }
  parts.push(text(152, stripY + 52, strip.title, 34, C.txt));
  parts.push(text(152, stripY + 94, strip.sub, 26, '#bec3d1', 'normal'));
  parts.push(text(1004, stripY + 76, strip.big, 42, strip.color, 'bold', 'end'));

  parts.push('</svg>');
  return parts.join('\n');
}

/**
 * Render PNG alert Signal desain terminal glass premium2 untuk satu
 * signal+tahap, di-cache per id+tahap supaya banyak penerima tidak
 * render ulang. Return null bila gagal (pemanggil fallback banner).
 */
export async function renderSignalChartPng(data: SignalChartData): Promise<string | null> {
  try {
    const cachePath = path.join(os.tmpdir(), `jfx-signal-chart-premium2-sisa-${data.signalId}-${data.stage}.png`);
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
