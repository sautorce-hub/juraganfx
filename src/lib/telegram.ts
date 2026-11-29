export interface TelegramWebAppUser {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  photo_url?: string;
  language_code?: string;
}

export interface TelegramSafeAreaInset {
  top: number;
  bottom: number;
  left: number;
  right: number;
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
  isFullscreen?: boolean;
  safeAreaInset?: TelegramSafeAreaInset;
  contentSafeAreaInset?: TelegramSafeAreaInset;
  isVersionAtLeast?: (version: string) => boolean;
  onEvent?: (eventType: string, cb: () => void) => void;
  offEvent?: (eventType: string, cb: () => void) => void;
  ready: () => void;
  expand: () => void;
  requestFullscreen?: () => void;
  exitFullscreen?: () => void;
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

let layoutListenersBound = false;

function setOptionalInsetVar(rootStyle: CSSStyleDeclaration, cssVar: string, val: unknown) {
  if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
    rootStyle.setProperty(cssVar, `${Math.round(val)}px`);
  } else {
    rootStyle.removeProperty(cssVar);
  }
}

function setRequiredInsetVar(rootStyle: CSSStyleDeclaration, cssVar: string, val: unknown) {
  if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
    rootStyle.setProperty(cssVar, `${Math.round(val)}px`);
  } else {
    rootStyle.setProperty(cssVar, '0px');
  }
}

export function syncTelegramLayoutMetrics(tgInstance?: TelegramWebApp | null) {
  if (typeof document === 'undefined') return;
  const tg = tgInstance ?? getTelegramWebApp();
  const root = document.documentElement;
  const rootStyle = root.style;

  if (!tg) {
    root.removeAttribute('data-tg-fullscreen');
    return;
  }

  const stableHeight =
    typeof tg.viewportStableHeight === 'number' &&
    Number.isFinite(tg.viewportStableHeight) &&
    tg.viewportStableHeight > 0
      ? tg.viewportStableHeight
      : typeof tg.viewportHeight === 'number' &&
        Number.isFinite(tg.viewportHeight) &&
        tg.viewportHeight > 0
      ? tg.viewportHeight
      : null;

  if (stableHeight !== null) {
    rootStyle.setProperty('--tg-viewport-stable-height', `${Math.round(stableHeight)}px`);
  } else {
    rootStyle.removeProperty('--tg-viewport-stable-height');
  }

  if (
    typeof tg.viewportHeight === 'number' &&
    Number.isFinite(tg.viewportHeight) &&
    tg.viewportHeight > 0
  ) {
    rootStyle.setProperty('--tg-viewport-height', `${Math.round(tg.viewportHeight)}px`);
  }

  // System safe area (status bar, notch, Android/iOS home indicator).
  // Omit when unavailable so CSS fallback env(safe-area-inset-*) applies without double padding.
  if (tg.safeAreaInset && typeof tg.safeAreaInset === 'object') {
    setOptionalInsetVar(rootStyle, '--jfx-safe-top', tg.safeAreaInset.top);
    setOptionalInsetVar(rootStyle, '--jfx-safe-bottom', tg.safeAreaInset.bottom);
    setOptionalInsetVar(rootStyle, '--jfx-safe-left', tg.safeAreaInset.left);
    setOptionalInsetVar(rootStyle, '--jfx-safe-right', tg.safeAreaInset.right);
  } else {
    rootStyle.removeProperty('--jfx-safe-top');
    rootStyle.removeProperty('--jfx-safe-bottom');
    rootStyle.removeProperty('--jfx-safe-left');
    rootStyle.removeProperty('--jfx-safe-right');
  }

  // Telegram native UI overlay inset (Close button, fullscreen header controls, bottom bar).
  if (tg.contentSafeAreaInset && typeof tg.contentSafeAreaInset === 'object') {
    setRequiredInsetVar(rootStyle, '--jfx-content-safe-top', tg.contentSafeAreaInset.top);
    setRequiredInsetVar(rootStyle, '--jfx-content-safe-bottom', tg.contentSafeAreaInset.bottom);
    setRequiredInsetVar(rootStyle, '--jfx-content-safe-left', tg.contentSafeAreaInset.left);
    setRequiredInsetVar(rootStyle, '--jfx-content-safe-right', tg.contentSafeAreaInset.right);
  } else {
    rootStyle.setProperty('--jfx-content-safe-top', '0px');
    rootStyle.setProperty('--jfx-content-safe-bottom', '0px');
    rootStyle.setProperty('--jfx-content-safe-left', '0px');
    rootStyle.setProperty('--jfx-content-safe-right', '0px');
  }

  root.setAttribute('data-tg-fullscreen', tg.isFullscreen ? 'true' : 'false');
}

export function bindTelegramLayoutListeners() {
  if (typeof window === 'undefined') return () => {};
  const tg = getTelegramWebApp();
  const handleSync = () => syncTelegramLayoutMetrics(getTelegramWebApp());

  handleSync();

  if (tg && !layoutListenersBound && typeof tg.onEvent === 'function') {
    layoutListenersBound = true;
    tg.onEvent('viewportChanged', handleSync);
    tg.onEvent('safeAreaChanged', handleSync);
    tg.onEvent('contentSafeAreaChanged', handleSync);
    tg.onEvent('fullscreenChanged', handleSync);
  }

  window.addEventListener('resize', handleSync, { passive: true });
  window.visualViewport?.addEventListener('resize', handleSync, { passive: true });

  return () => {
    window.removeEventListener('resize', handleSync);
    window.visualViewport?.removeEventListener('resize', handleSync);
  };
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
    bindTelegramLayoutListeners();
    if (isTgVersionAtLeast(tg, '8.0') && typeof tg.requestFullscreen === 'function') {
      try {
        tg.requestFullscreen();
        syncTelegramLayoutMetrics(tg);
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => syncTelegramLayoutMetrics(tg));
        }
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
