import { useSyncExternalStore } from 'react';
import { parseInvite } from '@directlink/shared';
import { Session, type SessionSnapshot } from '../core/session.ts';
import { effectiveSignalingUrl, loadSettings, saveSettings, type Settings } from '../core/settings.ts';
import { detectCapabilities, type Capabilities } from '../core/platform.ts';
import type { FileSource } from '../core/files.ts';
import { isNativeApp, onNative } from '../native/bridge.ts';
import { forgetPeer, getPeer, lastPeer } from '../core/devices.ts';

export type Screen = 'home' | 'pair' | 'session' | 'history' | 'settings';

export interface Toast {
  id: number;
  text: string;
  tone: 'info' | 'success' | 'error';
}

export interface ComposeItem {
  key: string;
  source: FileSource;
}

export interface AppState {
  ready: boolean;
  /** Startup failure shown instead of a blank screen. */
  fatal?: string;
  /** Remembered device whose conversation is open (also while it is offline). */
  conversation: string | null;
  screen: Screen;
  /** What the user tapped on Home (affects default pairing tab and landing view). */
  intent: 'send' | 'receive';
  pairMode: 'show' | 'join';
  settings: Settings;
  caps: Capabilities;
  session: SessionSnapshot;
  compose: ComposeItem[];
  toasts: Toast[];
}

type Listener = () => void;

class AppStore {
  private listeners = new Set<Listener>();
  session: Session;
  state: AppState;
  private toastId = 0;

  constructor() {
    const settings = loadSettings();
    const caps: Capabilities = { native: isNativeApp(), opfsWritable: false, webShareFiles: false, camera: false, clipboardRead: false };
    this.session = new Session(settings, caps);
    this.state = {
      ready: false,
      screen: 'home',
      conversation: null,
      intent: 'send',
      pairMode: 'show',
      settings,
      caps,
      session: this.session.snapshot,
      compose: [],
      toasts: [],
    };
    this.bindSession();
    applyTheme(settings.theme);
  }

  private initStarted = false;

  async init() {
    if (this.initStarted) return; // React StrictMode runs effects twice in development
    this.initStarted = true;
    wakeServer(this.state.settings);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') wakeServer(this.state.settings);
    });
    const watchdog = setTimeout(() => {
      if (!this.state.ready) this.set({ ready: true, fatal: 'A inicialização demorou demais. Feche e abra o app de novo; se continuar, abra o endereço no Safari.' });
    }, 10_000);
    let caps = this.state.caps;
    try {
      caps = await detectCapabilities();
    } catch (e) {
      console.warn('[init] capability detection failed', e);
    }
    try {
      this.session.dispose();
      this.session = new Session(this.state.settings, caps);
      this.bindSession();
    } catch (e) {
      console.error('[init] failed', e);
      clearTimeout(watchdog);
      this.set({ ready: true, fatal: (e as Error)?.message || String(e) });
      return;
    }
    clearTimeout(watchdog);
    if (this.state.fatal) return;
    this.set({ caps, ready: true, session: this.session.snapshot });
    const invited = this.consumeInviteFromUrl();
    window.addEventListener('hashchange', () => this.consumeInviteFromUrl());
    // Reconnect to the last remembered device on its own (both apps open = connected).
    const last = lastPeer();
    if (!invited && last) void this.session.meet(last);
    if (isNativeApp()) {
      onNative('link.open', ({ url }) => this.openInvite(url));
    }
  }

  private bindSession() {
    const s = this.session;
    s.on('change', (snap) => {
      const prev = this.state.session;
      const patch: Partial<AppState> = { session: snap };
      // Jump into the conversation only when the user was actively pairing; a
      // remembered device reconnecting in the background must not yank the screen.
      if (snap.conn === 'connected' && prev.conn !== 'connected' && this.state.screen === 'pair') patch.screen = 'session';
      if (snap.peer?.device && snap.peer.device !== this.state.conversation && (this.state.screen !== 'session' || !this.state.conversation)) patch.conversation = snap.peer.device;
      this.set(patch);
    });
    s.on('request', () => {
      if (this.state.screen !== 'session' && !this.state.settings.autoAccept) this.toast('Nova solicitação de transferência', 'info');
    });
    s.on('finished', (t) => {
      if (t.status === 'completed') {
        const textOnly = t.items.every((i) => i.meta.kind === 'text');
        if (textOnly && t.direction === 'in') {
          if (this.state.screen !== 'session') this.toast(`Nova mensagem de ${this.state.session.peer?.name ?? 'outro aparelho'}`, 'info');
        } else if (!textOnly || this.state.screen !== 'session') {
          this.toast(t.direction === 'in' ? 'Recebido e verificado (SHA-256)' : 'Enviado com sucesso', 'success');
        }
      }
      else if (t.status === 'failed') this.toast(t.error ?? 'Falha na transferência', 'error');
      else if (t.status === 'rejected' && t.direction === 'out') this.toast('O destinatário recusou a transferência', 'info');
    });
  }

  private consumeInviteFromUrl(): boolean {
    const hash = location.hash;
    if (!/#\/join\//.test(hash)) return false;
    const ok = this.openInvite(hash);
    // Do not leave the secret in the address bar / history.
    history.replaceState(null, '', location.pathname + location.search);
    return ok;
  }

  /** Opens the conversation with a remembered device and connects to it if needed. */
  openConversation(device: string) {
    const peer = getPeer(device);
    if (!peer) return;
    this.set({ screen: 'session', conversation: device });
    const s = this.state.session;
    const busy = s.peer?.device === device ? s.conn === 'connected' || s.conn === 'reconnecting' : false;
    const waiting = s.meeting?.device === device && (s.conn === 'waiting-peer' || s.conn === 'connecting-server' || s.conn === 'connecting');
    if (!busy && !waiting) void this.session.meet(peer);
  }

  forgetDevice(device: string) {
    if (this.session.rememberedDevice === device || this.state.session.meeting?.device === device) this.session.leave();
    forgetPeer(device);
    if (this.state.conversation === device) this.set({ conversation: null, screen: this.state.screen === 'session' ? 'home' : this.state.screen });
  }

  openInvite(text: string): boolean {
    const inv = parseInvite(text);
    if (!inv) return false;
    const custom = text.match(/[?&]s=([^&#]+)/)?.[1];
    if (custom) {
      try {
        const url = decodeURIComponent(custom);
        if (/^wss?:\/\//.test(url)) this.updateSettings({ ...this.state.settings, signalingUrl: url });
      } catch {
        /* ignore malformed */
      }
    }
    this.set({ screen: 'pair', pairMode: 'join', intent: 'receive' });
    void this.session.join(inv.code, inv.secret);
    return true;
  }

  subscribe = (fn: Listener) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getState = () => this.state;

  set(patch: Partial<AppState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }

  go(screen: Screen) {
    this.set({ screen });
  }

  startPairing(intent: 'send' | 'receive') {
    const connected = this.state.session.conn === 'connected';
    if (connected) {
      this.set({ screen: 'session', intent });
      return;
    }
    this.set({ screen: 'pair', intent, pairMode: 'show' });
    const c = this.state.session.conn;
    if (this.state.session.role !== 'host' || c === 'idle' || c === 'error' || c === 'closed') void this.session.host();
  }

  setPairMode(mode: 'show' | 'join') {
    this.set({ pairMode: mode });
    if (mode === 'show') {
      const s = this.state.session;
      if (s.role !== 'host' || s.conn === 'error' || s.conn === 'closed' || s.conn === 'idle') void this.session.host();
    }
  }

  updateSettings(settings: Settings) {
    saveSettings(settings);
    this.session.updateSettings(settings);
    const themeChanged = settings.theme !== this.state.settings.theme;
    this.set({ settings });
    const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    // Crossfade the whole page when the theme flips (falls back to an instant switch).
    if (themeChanged && doc.startViewTransition && !calm) doc.startViewTransition(() => applyTheme(settings.theme));
    else applyTheme(settings.theme);
  }

  addCompose(sources: FileSource[]) {
    const items = sources.map((source) => ({ key: Math.random().toString(36).slice(2), source }));
    this.set({ compose: [...this.state.compose, ...items] });
  }
  removeCompose(key: string) {
    const it = this.state.compose.find((c) => c.key === key);
    it?.source.release();
    this.set({ compose: this.state.compose.filter((c) => c.key !== key) });
  }
  /** Hands the composed files to the transfer engine (which releases them when done). */
  takeCompose(): FileSource[] {
    const out = this.state.compose.map((c) => c.source);
    this.set({ compose: [] });
    return out;
  }

  toast(text: string, tone: Toast['tone'] = 'info') {
    const id = ++this.toastId;
    this.set({ toasts: [...this.state.toasts, { id, text, tone }].slice(-3) });
    setTimeout(() => this.set({ toasts: this.state.toasts.filter((t) => t.id !== id) }), 3500);
  }

  leaveSession() {
    this.session.leave();
    this.set({ screen: 'home' });
  }
}

export function applyTheme(theme: Settings['theme']) {
  const dark = theme === 'dark' || (theme === 'system' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
  document.documentElement.classList.toggle('dark', !!dark);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0B0C10' : '#F4F5F7');
}

export const store = new AppStore();

if (typeof window !== 'undefined') {
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', () => applyTheme(store.state.settings.theme));
  // Exposed for automated end-to-end tests and debugging (no secrets inside).
  (window as unknown as { __directlink: AppStore }).__directlink = store;
}

export function useApp<T>(selector: (s: AppState) => T): T {
  return useSyncExternalStore(store.subscribe, () => selector(store.getState()));
}

/**
 * Free hosting tiers put the signaling server to sleep when idle. A cheap HTTP
 * request as soon as the app opens starts waking it while the user is still
 * choosing what to do, so pairing does not wait the full cold start.
 */
function wakeServer(settings: Settings) {
  try {
    const url = new URL(effectiveSignalingUrl(settings));
    url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
    url.pathname = '/health';
    void fetch(url, { mode: 'no-cors', cache: 'no-store' }).catch(() => {});
  } catch {
    /* invalid URL: the connection attempt will report it */
  }
}
