import { Component, useEffect, type ReactNode } from 'react';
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

function BootScreen() {
  return (
    <div className="flex min-h-full items-center justify-center text-[15px] text-ink-2" data-testid="booting">
      Iniciando…
    </div>
  );
}

export function FatalScreen({ message }: { message: string }) {
  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-4 px-8 text-center" data-testid="fatal">
      <div className="text-bad">
        <IconAlert size={36} />
      </div>
      <h1 className="text-[20px] font-semibold text-ink">O DirectLink não conseguiu iniciar</h1>
      <p className="max-w-sm break-words text-[14px] text-ink-2">{message}</p>
      <button className="rounded-2xl bg-accent px-5 py-3 text-[15px] font-semibold text-white" onClick={() => location.reload()}>
        Recarregar
      </button>
    </div>
  );
}

class ErrorBoundary extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null };
  static getDerivedStateFromError(e: unknown) {
    return { error: (e as Error)?.message || String(e) };
  }
  componentDidCatch(e: unknown) {
    console.error('[ui] render failed', e);
  }
  render() {
    return this.state.error ? <FatalScreen message={this.state.error} /> : this.props.children;
  }
}

export function App() {
  return (
    <ErrorBoundary>
      <Shell />
    </ErrorBoundary>
  );
}

function Shell() {
  const screen = useApp((s) => s.screen);
  const ready = useApp((s) => s.ready);
  const fatal = useApp((s) => s.fatal);
  useEffect(() => {
    void store.init();
  }, []);
  if (!ready) return <BootScreen />;
  if (fatal) return <FatalScreen message={fatal} />;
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
