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

function isTgVersionAtLeast(tg: TelegramWebApp | null, minVersion: string): boolean {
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
    if (typeof document !== 'undefined' && tg.viewportStableHeight) {
      document.documentElement.style.setProperty(
        '--tg-viewport-stable-height',
        `${tg.viewportStableHeight}px`
      );
    }
    if (isTgVersionAtLeast(tg, '8.0') && typeof tg.requestFullscreen === 'function') {
      try {
        tg.requestFullscreen();
      } catch {
        // Ignore on unsupported Telegram versions
      }
    }
  } catch {
    // Safe fallback outside Telegram WebView
  }
  return tg;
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

export function shareOnTelegram(url: string, text: string) {
  const tg = getTelegramWebApp();
  const shareUrl = `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`;
  if (tg?.openTelegramLink) {
    tg.openTelegramLink(shareUrl);
  } else {
    window.open(shareUrl, '_blank', 'noopener,noreferrer');
  }
}
