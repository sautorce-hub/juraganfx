// In-memory session token store (never stored in localStorage/sessionStorage)
let userToken: string | null = null;
let adminToken: string | null = null;

export function setUserSessionToken(token: string | null) {
  userToken = token;
}

export function getUserSessionToken(): string | null {
  return userToken;
}

export function setAdminSessionToken(token: string | null) {
  adminToken = token;
}

export function getAdminSessionToken(): string | null {
  return adminToken;
}

export class ApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit & { authMode?: 'user' | 'admin' | 'none' } = {}
): Promise<T> {
  const { authMode = 'user', headers, ...rest } = options;
  const reqHeaders = new Headers(headers || {});

  if (!reqHeaders.has('Content-Type') && rest.body && typeof rest.body === 'string') {
    reqHeaders.set('Content-Type', 'application/json');
  }

  if (authMode === 'user' && userToken) {
    reqHeaders.set('Authorization', `Bearer ${userToken}`);
  } else if (authMode === 'admin' && adminToken) {
    reqHeaders.set('Authorization', `Bearer ${adminToken}`);
  }

  const res = await fetch(path, {
    ...rest,
    headers: reqHeaders,
  });

  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    if (!res.ok) {
      throw new ApiError(`Request failed (${res.status})`, res.status);
    }
    return (await res.text()) as unknown as T;
  }

  const data = (await res.json()) as { error?: string; code?: string };
  if (!res.ok) {
    throw new ApiError(data.error || `Request failed (${res.status})`, res.status, data.code);
  }
  return data as T;
}
