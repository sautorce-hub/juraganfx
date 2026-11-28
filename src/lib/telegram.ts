export interface TelegramWebAppUser {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  photo_url?: string;
  language_code?: string;
}

export interface TelegramWebApp {
  initData: string;
  initDataUnsafe?: {
    user?: TelegramWebAppUser;
    start_param?: string;
  };
  platform?: string;
  version?: string;
  colorScheme?: 'light' | 'dark';
  themeParams?: Record<string, string>;
  viewportHeight?: number;
  viewportStableHeight?: number;
  isExpanded?: boolean;
  isVersionAtLeast?: (version: string) => boolean;
  onEvent?: (eventType: string, cb: () => void) => void;
  offEvent?: (eventType: string, cb: () => void) => void;
  ready: () => void;
  expand: () => void;
  requestFullscreen?: () => void;
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  setBottomBarColor?: (color: string) => void;
  openLink?: (url: string) => void;
  openTelegramLink?: (url: string) => void;
  BackButton?: {
    show: () => void;
    hide: () => void;
    onClick: (cb: () => void) => void;
    offClick: (cb: () => void) => void;
  };
  MainButton?: {
    setText: (text: string) => void;
    show: () => void;
    hide: () => void;
    onClick: (cb: () => void) => void;
    offClick: (cb: () => void) => void;
  };
  HapticFeedback?: {
    impactOccurred: (style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft') => void;
    notificationOccurred: (type: 'error' | 'success' | 'warning') => void;
    selectionChanged: () => void;
  };
}

declare global {
  interface Window {
    Telegram?: {
      WebApp?: TelegramWebApp;
    };
  }
}

export function getTelegramWebApp(): TelegramWebApp | null {
  if (typeof window === 'undefined') return null;
  return window.Telegram?.WebApp || null;
}

export function isTgVersionAtLeast(tg: TelegramWebApp | null, minVersion: string): boolean {
  if (!tg) return false;
  if (typeof tg.isVersionAtLeast === 'function') {
    return tg.isVersionAtLeast(minVersion);
  }
  const current = (tg.version || '0.0').split('.').map((n) => Number(n) || 0);
  const target = minVersion.split('.').map((n) => Number(n) || 0);
  const len = Math.max(current.length, target.length);
  for (let i = 0; i < len; i++) {
    const a = current[i] || 0;
    const b = target[i] || 0;
    if (a > b) return true;
    if (a < b) return false;
  }
  return true;
}

/**
 * Detects whether the app is genuinely running inside a Telegram Mini App WebView
 * (Android, iOS, Desktop, macOS, WebA, WebK) rather than a standalone browser.
 */
export function isInsideTelegramApp(): boolean {
  if (typeof window === 'undefined') return false;
  const tg = getTelegramWebApp();
  if (!tg) return false;
  if (typeof tg.initData === 'string' && tg.initData.trim().length > 0) {
    return true;
  }
  if (tg.platform && tg.platform !== 'unknown') {
    return true;
  }
  if (typeof window.location?.hash === 'string' && window.location.hash.includes('tgWebAppData=')) {
    return true;
  }
  return false;
}

let viewportListenerBound = false;

function syncViewportCssVar(tg: TelegramWebApp) {
  if (typeof document === 'undefined') return;
  const h = tg.viewportStableHeight || tg.viewportHeight;
  if (h && Number.isFinite(h)) {
    document.documentElement.style.setProperty('--tg-viewport-stable-height', `${h}px`);
  }
}

export function initTelegramWebApp() {
  const tg = getTelegramWebApp();
  if (!tg) return null;
  try {
    tg.ready();
    tg.expand();
    if (isTgVersionAtLeast(tg, '6.1')) {
      tg.setHeaderColor?.('#070B12');
      tg.setBackgroundColor?.('#070B12');
    }
    if (isTgVersionAtLeast(tg, '7.10')) {
      tg.setBottomBarColor?.('#0B111C');
    }
    syncViewportCssVar(tg);
    if (!viewportListenerBound && typeof tg.onEvent === 'function') {
      viewportListenerBound = true;
      tg.onEvent('viewportChanged', () => syncViewportCssVar(tg));
    }
    if (isTgVersionAtLeast(tg, '8.0') && typeof tg.requestFullscreen === 'function') {
      try {
        tg.requestFullscreen();
      } catch {
        // Ignore on unsupported Telegram desktop/web clients
      }
    }
  } catch {
    // Safe fallback outside Telegram WebView
  }
  return tg;
}

export function showTelegramBackButton(onClick: () => void) {
  const tg = getTelegramWebApp();
  if (!tg?.BackButton || !isTgVersionAtLeast(tg, '6.1')) return;
  try {
    tg.BackButton.show();
    tg.BackButton.onClick(onClick);
  } catch {
    // Ignore unsupported clients
  }
}

export function hideTelegramBackButton(onClick?: () => void) {
  const tg = getTelegramWebApp();
  if (!tg?.BackButton || !isTgVersionAtLeast(tg, '6.1')) return;
  try {
    if (onClick) tg.BackButton.offClick(onClick);
    tg.BackButton.hide();
  } catch {
    // Ignore unsupported clients
  }
}

export function hapticTap(style: 'light' | 'medium' | 'heavy' = 'light') {
  try {
    const tg = getTelegramWebApp();
    if (isTgVersionAtLeast(tg, '6.1')) {
      tg?.HapticFeedback?.impactOccurred(style);
    }
  } catch {
    // Ignore outside Telegram
  }
}

export function hapticResult(type: 'success' | 'error' | 'warning') {
  try {
    const tg = getTelegramWebApp();
    if (isTgVersionAtLeast(tg, '6.1')) {
      tg?.HapticFeedback?.notificationOccurred(type);
    }
  } catch {
    // Ignore outside Telegram
  }
}

export function openTelegramUrl(url: string) {
  const tg = getTelegramWebApp();
  if (tg?.openTelegramLink && isInsideTelegramApp()) {
    tg.openTelegramLink(url);
  } else if (typeof window !== 'undefined') {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

export function openExternalUrl(url: string) {
  const tg = getTelegramWebApp();
  if (tg?.openLink && isInsideTelegramApp()) {
    tg.openLink(url);
  } else if (typeof window !== 'undefined') {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

export function shareOnTelegram(url: string, text: string) {
  const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`;
  openTelegramUrl(shareUrl);
}
