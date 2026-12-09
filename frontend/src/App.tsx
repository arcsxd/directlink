import { useEffect } from 'react';
import { store, useApp } from './hooks/store.ts';
import { HomePage } from './pages/HomePage.tsx';
import { PairPage } from './pages/PairPage.tsx';
import { SessionPage } from './pages/SessionPage.tsx';
import { HistoryPage } from './pages/HistoryPage.tsx';
import { SettingsPage } from './pages/SettingsPage.tsx';
import { cx } from './components/UI.tsx';
import { IconCheck, IconAlert } from './components/Icons.tsx';

function Toasts() {
  const toasts = useApp((s) => s.toasts);
  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-[60] flex flex-col items-center gap-2 px-4" style={{ paddingTop: 'calc(env(safe-area-inset-top) + 60px)' }}>
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          className={cx(
            'rise flex max-w-sm items-center gap-2 rounded-2xl px-4 py-2.5 text-[14px] font-medium shadow-lg backdrop-blur-xl',
            t.tone === 'error' ? 'bg-bad text-white' : t.tone === 'success' ? 'bg-ink text-canvas' : 'bg-surface text-ink ring-1 ring-line',
          )}
        >
          {t.tone === 'success' && <IconCheck size={17} className="text-ok" />}
          {t.tone === 'error' && <IconAlert size={17} />}
          {t.text}
        </div>
      ))}
    </div>
  );
}

export function App() {
  const screen = useApp((s) => s.screen);
  const ready = useApp((s) => s.ready);
  useEffect(() => {
    void store.init();
  }, []);
  if (!ready) return null;
  return (
    <>
      <main key={screen} className="min-h-full" data-screen={screen}>
        {screen === 'home' && <HomePage />}
        {screen === 'pair' && <PairPage />}
        {screen === 'session' && <SessionPage />}
        {screen === 'history' && <HistoryPage />}
        {screen === 'settings' && <SettingsPage />}
      </main>
      <Toasts />
    </>
  );
}
