import { Component, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import type { Screen } from './hooks/store.ts';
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
            'toast-in flex max-w-sm items-center gap-2 rounded-2xl px-4 py-2.5 text-[14px] font-medium shadow-lg backdrop-blur-xl',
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

/** Navigation depth: deeper = pushed on top (slides in from the right). */
const DEPTH: Record<Screen, number> = { home: 0, pair: 1, history: 1, settings: 1, session: 2 };
type Nav = 'forward' | 'back' | 'fade';

type VTDocument = Document & { startViewTransition?: (cb: () => void) => { finished: Promise<void> } };

export function reducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

function Shell() {
  const target = useApp((s) => s.screen);
  const ready = useApp((s) => s.ready);
  const fatal = useApp((s) => s.fatal);
  // The rendered screen trails the store by one view transition, so the store
  // stays synchronous while the DOM swap is animated.
  const [shown, setShown] = useState(target);
  const fallback = useRef<Nav | null>(null);

  useEffect(() => {
    void store.init();
  }, []);

  useLayoutEffect(() => {
    if (target === shown) return;
    const nav: Nav = DEPTH[target] > DEPTH[shown] ? 'forward' : DEPTH[target] < DEPTH[shown] ? 'back' : 'fade';
    const swap = () => {
      setShown(target);
      window.scrollTo(0, 0);
    };
    const doc = document as VTDocument;
    if (doc.startViewTransition && !reducedMotion()) {
      fallback.current = null;
      document.documentElement.dataset.nav = nav;
      const vt = doc.startViewTransition(() => flushSync(swap));
      void vt.finished.finally(() => {
        if (document.documentElement.dataset.nav === nav) delete document.documentElement.dataset.nav;
      });
    } else {
      fallback.current = reducedMotion() ? null : nav;
      swap();
    }
  }, [target, shown]);

  if (!ready) return <BootScreen />;
  if (fatal) return <FatalScreen message={fatal} />;
  const enter = fallback.current ? `screen-${fallback.current}` : '';
  return (
    <>
      <main key={shown} className={cx('flex min-h-full flex-col', enter)} data-screen={shown}>
        {shown === 'home' && <HomePage />}
        {shown === 'pair' && <PairPage />}
        {shown === 'session' && <SessionPage />}
        {shown === 'history' && <HistoryPage />}
        {shown === 'settings' && <SettingsPage />}
      </main>
      <Toasts />
    </>
  );
}
