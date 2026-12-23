import crypto from 'node:crypto';

/**
 * Adapter MetaApi (metaapi.cloud) — REST resmi:
 * - Provisioning: https://mt-provisioning-api-v1.agiliumtrade.agiliumtrade.ai
 *   POST /users/current/accounts (login/password/server/platform=mt5/magic,
 *   header auth-token + transaction-id 32 karakter), POST .../:id/deploy,
 *   POST .../:id/undeploy, GET .../:id (state + connectionStatus + region),
 *   DELETE .../:id.
 * - Client per region: https://mt-client-api-v1.{region}.agiliumtrade.ai
 *   GET .../account-information, GET .../positions, GET .../symbols,
 *   POST .../trade (ORDER_TYPE_BUY/SELL, POSITION_CLOSE_ID).
 * Token dari env METAAPI_TOKEN server saja; tidak pernah dilog/dikirim ke UI.
 * Tanpa token: isMetaApiConfigured() false dan pemanggil wajib jujur
 * "menunggu aktivasi", tidak pura-pura terhubung.
 */

export type MetaApiFetch = (url: string, init?: RequestInit) => Promise<Response>;

let fetchImpl: MetaApiFetch = (url, init) => fetch(url, init);

/** Hanya untuk test: suntik mock fetch MetaApi. */
export function setMetaApiFetchForTest(fn: MetaApiFetch | null) {
  fetchImpl = fn ?? ((url, init) => fetch(url, init));
}

export function metaApiToken(): string {
  return process.env.METAAPI_TOKEN?.trim() || '';
}

export function isMetaApiConfigured(): boolean {
  return metaApiToken().length > 0;
}

export function metaApiRegion(): string {
  return (process.env.METAAPI_REGION?.trim() || 'london').toLowerCase();
}

export class MetaApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status = 502, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const PROVISIONING_HOST = 'https://mt-provisioning-api-v1.agiliumtrade.agiliumtrade.ai';

function clientHost(region: string): string {
  const clean = /^[a-z0-9-]+$/.test(region) ? region : 'london';
  return `https://mt-client-api-v1.${clean}.agiliumtrade.ai`;
}

async function metaApiRequest<T>(
  url: string,
  init: RequestInit & { transactionId?: boolean } = {}
): Promise<T> {
  const token = metaApiToken();
  if (!token) {
    throw new MetaApiError('MetaApi belum diaktifkan admin (METAAPI_TOKEN kosong).', 503, 'METAAPI_NOT_CONFIGURED');
  }
  const headers = new Headers(init.headers || {});
  headers.set('auth-token', token);
  headers.set('Accept', 'application/json');
  if (init.body) headers.set('Content-Type', 'application/json');
  if (init.transactionId) {
    headers.set('transaction-id', crypto.randomBytes(16).toString('hex'));
  }
  let res: Response;
  try {
    res = await fetchImpl(url, { ...init, headers, signal: init.signal ?? AbortSignal.timeout(45_000) });
  } catch (err) {
    throw new MetaApiError(
      `MetaApi tidak terjangkau: ${err instanceof Error ? err.message : 'network error'}`,
      502,
      'METAAPI_NETWORK'
    );
  }
  const text = await res.text().catch(() => '');
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const body = (data ?? {}) as { message?: string; error?: string; details?: unknown };
    const detailCode =
      typeof body.details === 'string'
        ? body.details
        : body.details && typeof body.details === 'object' && 'code' in body.details
          ? String((body.details as { code?: unknown }).code || '')
          : '';
    // Pesan MetaApi tidak memuat password; tetap dibatasi panjangnya.
    const message = String(body.message || body.error || `MetaApi HTTP ${res.status}`).slice(0, 300);
    throw new MetaApiError(message, res.status === 401 || res.status === 403 ? 502 : 400, detailCode || undefined);
  }
  return data as T;
}

export interface MetaApiAccountDto {
  id?: string;
  _id?: string;
  state?: string;
  connectionStatus?: string;
  region?: string;
  login?: string;
  server?: string;
  replicas?: Array<{ region?: string; state?: string; connectionStatus?: string }>;
}

export async function metaApiCreateAccount(input: {
  name: string;
  login: string;
  password: string;
  server: string;
  magic: number;
}): Promise<{ id: string; state: string }> {
  const data = await metaApiRequest<{ id: string; state: string }>(
    `${PROVISIONING_HOST}/users/current/accounts`,
    {
      method: 'POST',
      transactionId: true,
      body: JSON.stringify({
        name: input.name,
        login: input.login,
        password: input.password,
        server: input.server,
        platform: 'mt5',
        magic: input.magic,
        type: 'cloud-g2',
        region: metaApiRegion(),
        keywords: ['Exness'],
      }),
    }
  );
  if (!data?.id) throw new MetaApiError('MetaApi tidak mengembalikan id akun.', 502);
  return data;
}

export async function metaApiGetAccount(accountId: string): Promise<MetaApiAccountDto> {
  return metaApiRequest<MetaApiAccountDto>(
    `${PROVISIONING_HOST}/users/current/accounts/${encodeURIComponent(accountId)}`
  );
}

export async function metaApiDeployAccount(accountId: string): Promise<void> {
  await metaApiRequest(
    `${PROVISIONING_HOST}/users/current/accounts/${encodeURIComponent(accountId)}/deploy`,
    { method: 'POST' }
  );
}

export async function metaApiUndeployAccount(accountId: string): Promise<void> {
  await metaApiRequest(
    `${PROVISIONING_HOST}/users/current/accounts/${encodeURIComponent(accountId)}/undeploy`,
    { method: 'POST' }
  );
}

export async function metaApiRemoveAccount(accountId: string): Promise<void> {
  await metaApiRequest(`${PROVISIONING_HOST}/users/current/accounts/${encodeURIComponent(accountId)}`, {
    method: 'DELETE',
  });
}

export interface MetaApiAccountInformation {
  platform?: string;
  broker?: string;
  currency?: string;
  server?: string;
  balance?: number;
  equity?: number;
  margin?: number;
  freeMargin?: number;
  leverage?: number;
  tradeAllowed?: boolean;
  investorMode?: boolean;
}

export async function metaApiAccountInformation(
  accountId: string,
  region: string
): Promise<MetaApiAccountInformation> {
  return metaApiRequest<MetaApiAccountInformation>(
    `${clientHost(region)}/users/current/accounts/${encodeURIComponent(accountId)}/account-information`
  );
}

export interface MetaApiPosition {
  id: string;
  symbol: string;
  type: string; // POSITION_TYPE_BUY | POSITION_TYPE_SELL
  volume: number;
  openPrice: number;
  currentPrice?: number;
  stopLoss?: number;
  takeProfit?: number;
  profit?: number;
  magic?: number;
  comment?: string;
  time?: string;
}

export async function metaApiPositions(accountId: string, region: string): Promise<MetaApiPosition[]> {
  const data = await metaApiRequest<MetaApiPosition[]>(
    `${clientHost(region)}/users/current/accounts/${encodeURIComponent(accountId)}/positions`
  );
  return Array.isArray(data) ? data : [];
}

export async function metaApiSymbols(accountId: string, region: string): Promise<string[]> {
  const data = await metaApiRequest<string[]>(
    `${clientHost(region)}/users/current/accounts/${encodeURIComponent(accountId)}/symbols`
  );
  return Array.isArray(data) ? data.filter((s) => typeof s === 'string') : [];
}

/** Pilih simbol XAU Exness dari daftar akun (XAUUSDm/XAUUSD/XAUUSDc...), jangan asumsi buta. */
export function pickXauSymbol(symbols: string[]): string | null {
  const upper = symbols.map((s) => ({ raw: s, up: s.toUpperCase() }));
  const exact = upper.find((s) => s.up === 'XAUUSD');
  if (exact) return exact.raw;
  const candidates = upper
    .filter((s) => /^XAUUSD[A-Z0-9._-]*$/.test(s.up))
    .sort((a, b) => a.up.length - b.up.length);
  return candidates[0]?.raw ?? null;
}

export interface MetaApiTradeResult {
  numericCode?: number;
  stringCode?: string;
  message?: string;
  orderId?: string;
  positionId?: string;
}

export async function metaApiTrade(
  accountId: string,
  region: string,
  trade: Record<string, unknown>
): Promise<MetaApiTradeResult> {
  const data = await metaApiRequest<MetaApiTradeResult>(
    `${clientHost(region)}/users/current/accounts/${encodeURIComponent(accountId)}/trade`,
    { method: 'POST', body: JSON.stringify(trade) }
  );
  // Kode MT5 10009 = request completed. Selain itu anggap ditolak.
  if (data && typeof data.numericCode === 'number' && data.numericCode !== 10009) {
    throw new MetaApiError(
      `Order ditolak broker/MetaApi (${data.stringCode || data.numericCode}): ${String(data.message || '').slice(0, 200)}`,
      400,
      data.stringCode
    );
  }
  return data ?? {};
}

export async function metaApiMarketOrder(input: {
  accountId: string;
  region: string;
  side: 'BUY' | 'SELL';
  symbol: string;
  volume: number;
  stopLoss: number;
  takeProfit: number;
  clientId: string;
  magic: number;
}): Promise<MetaApiTradeResult> {
  return metaApiTrade(input.accountId, input.region, {
    actionType: input.side === 'BUY' ? 'ORDER_TYPE_BUY' : 'ORDER_TYPE_SELL',
    symbol: input.symbol,
    volume: input.volume,
    stopLoss: Number(input.stopLoss.toFixed(3)),
    takeProfit: Number(input.takeProfit.toFixed(3)),
    clientId: input.clientId,
    magic: input.magic,
    comment: 'JuraganFX Robot',
  });
}

export async function metaApiClosePosition(input: {
  accountId: string;
  region: string;
  positionId: string;
}): Promise<MetaApiTradeResult> {
  return metaApiTrade(input.accountId, input.region, {
    actionType: 'POSITION_CLOSE_ID',
    positionId: input.positionId,
  });
}
