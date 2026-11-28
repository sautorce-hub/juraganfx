import React, { Suspense, lazy, useEffect, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { JfxLogo } from './components/BrandAssets.tsx';
import { getTelegramWebApp } from './lib/telegram.ts';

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
  const tg = getTelegramWebApp();
  if (tg?.initData) return 'app';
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
          <div className="min-h-[100dvh] bg-[#080D15] flex flex-col items-center justify-center gap-3">
            <JfxLogo size={42} />
            <span className="text-xs text-[#94A3B8]">Loading Juragan FX...</span>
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
