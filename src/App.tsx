import React, { Suspense, lazy, useEffect, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { JfxLogo } from './components/BrandAssets.tsx';
import { isInsideTelegramApp } from './lib/telegram.ts';

const LandingPage = lazy(() =>
  import('./pages/LandingPage.tsx').then((m) => ({ default: m.LandingPage }))
);
const MiniApp = lazy(() =>
  import('./pages/MiniApp.tsx').then((m) => ({ default: m.MiniApp }))
);
const AdminDashboard = lazy(() =>
  import('./pages/AdminDashboard.tsx').then((m) => ({ default: m.AdminDashboard }))
);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: 1,
    },
  },
});

type AppRoute = 'landing' | 'app' | 'admin';

function resolveInitialRoute(): AppRoute {
  if (typeof window === 'undefined') return 'landing';
  const path = window.location.pathname;
  if (path.startsWith('/admin')) return 'admin';
  if (path.startsWith('/app')) return 'app';
  if (isInsideTelegramApp()) return 'app';
  return 'landing';
}

export default function App() {
  const [route, setRoute] = useState<AppRoute>(resolveInitialRoute);

  const navigate = (next: AppRoute) => {
    setRoute(next);
    const nextPath = next === 'landing' ? '/' : next === 'app' ? '/app' : '/admin';
    if (window.location.pathname !== nextPath) {
      window.history.pushState({}, '', nextPath);
    }
  };

  useEffect(() => {
    const onPop = () => setRoute(resolveInitialRoute());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <Suspense
        fallback={
          <div
            className="min-h-[100dvh] flex flex-col items-center justify-center gap-5 p-6 text-center"
            style={{
              background:
                'radial-gradient(ellipse 90% 45% at 50% -8%, rgba(249,115,22,0.30), transparent 70%), #050505',
              fontFamily: "'Nunito', 'Plus Jakarta Sans', sans-serif",
            }}
          >
            <JfxLogo size={104} />
            <div>
              <div className="text-2xl font-black tracking-tight text-white">
                Juragan <span className="text-[#F97316]">FX</span>
              </div>
              <div className="text-[11px] font-black tracking-[0.28em] text-[#FFB25E] mt-1.5">
                FOREX IB PARTNER
              </div>
            </div>
            <div className="w-48 h-1.5 rounded-full bg-[rgba(249,115,22,0.22)] overflow-hidden">
              <div className="h-full w-1/2 rounded-full bg-gradient-to-r from-[#EA580C] via-[#F97316] to-[#F59E0B] animate-pulse" />
            </div>
            <p className="text-xs font-semibold text-[#B8A99A] m-0">
              Mengautentikasi akun Telegram Anda secara otomatis...
            </p>
          </div>
        }
      >
        {route === 'landing' && (
          <LandingPage
            onLaunchWebApp={() => navigate('app')}
            onOpenAdmin={() => navigate('admin')}
          />
        )}
        {route === 'app' && <MiniApp onExitToLanding={() => navigate('landing')} />}
        {route === 'admin' && <AdminDashboard onExitToLanding={() => navigate('landing')} />}
      </Suspense>
    </QueryClientProvider>
  );
}
