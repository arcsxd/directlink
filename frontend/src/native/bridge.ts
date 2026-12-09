/**
 * NativeBridge — JavaScript side.
 *
 * When the frontend runs inside the DirectLink iOS app (WKWebView), the Swift
 * side registers a WKScriptMessageHandlerWithReply named "directlink" and
 * injects `window.__DIRECTLINK_NATIVE__` at document start. Every call returns
 * a Promise resolved by Swift (`replyHandler`).
 *
 * Request  : { v: 1, method: string, params: object }
 * Response : { ok: true, result } | { ok: false, error: string }
 * Events   : Swift calls window.__directlinkNativeEmit(name, payload)
 *
 * In a regular browser `isNativeApp()` is false and callers use web APIs.
 */

export interface NativeFileDescriptor {
  id: string;
  name: string;
  size: number;
  mime: string;
  /** Optional small preview (data: URL) generated natively for images/videos. */
  thumbnail?: string;
}

export interface NativeInfo {
  platform: 'ios';
  appVersion: string;
  osVersion: string;
  model: string;
  bridgeVersion: number;
  deviceName: string;
}

export interface NativeMethods {
  'app.info': [Record<string, never>, NativeInfo];
  'app.keepAwake': [{ on: boolean }, null];
  'app.backgroundTask': [{ begin: boolean }, null];
  'app.openExternal': [{ url: string }, null];
  'haptics.impact': [{ style: 'light' | 'medium' | 'heavy' | 'success' | 'warning' | 'error' }, null];
  'picker.documents': [{ multiple: boolean }, NativeFileDescriptor[]];
  'picker.media': [{ limit: number }, NativeFileDescriptor[]];
  'scanner.scanQR': [Record<string, never>, { text: string } | null];
  'clipboard.read': [Record<string, never>, { text?: string; file?: NativeFileDescriptor } | null];
  'clipboard.write': [{ text: string }, null];
  'file.read': [{ id: string; offset: number; length: number }, string];
  'file.release': [{ id: string }, null];
  'file.beginWrite': [{ name: string; size: number; mime: string }, { id: string }];
  'file.write': [{ id: string; offset: number; data: string }, null];
  'file.finish': [{ id: string }, NativeFileDescriptor];
  'file.abort': [{ id: string }, null];
  'file.exists': [{ id: string }, boolean];
  'file.delete': [{ id: string }, null];
  'file.share': [{ id: string }, { completed: boolean }];
  'file.preview': [{ id: string }, null];
  'file.saveToPhotos': [{ id: string }, null];
  'file.export': [{ id: string }, { completed: boolean }];
  'share.text': [{ text: string }, { completed: boolean }];
  'inbox.take': [Record<string, never>, NativeFileDescriptor[]];
  'app.stayConnected': [{ on: boolean }, null];
  'notify.permission': [{ request: boolean }, 'granted' | 'denied' | 'default'];
  'notify.show': [{ title: string; body: string; tag: string }, null];
}

export type NativeMethod = keyof NativeMethods;

export interface NativeEvents {
  'app.state': { state: 'active' | 'inactive' | 'background' };
  'inbox.available': { count: number };
  'link.open': { url: string };
}

interface WebkitHandler {
  postMessage(msg: unknown): Promise<unknown>;
}

declare global {
  interface Window {
    __DIRECTLINK_NATIVE__?: { platform: 'ios'; bridgeVersion: number };
    __directlinkNativeEmit?: (name: string, payload: unknown) => void;
    webkit?: { messageHandlers?: Record<string, WebkitHandler | undefined> };
  }
}

function handler(): WebkitHandler | undefined {
  return typeof window !== 'undefined' ? window.webkit?.messageHandlers?.directlink : undefined;
}

export function isNativeApp(): boolean {
  return typeof window !== 'undefined' && !!window.__DIRECTLINK_NATIVE__ && !!handler();
}

export class NativeError extends Error {
  constructor(
    message: string,
    readonly method: string,
  ) {
    super(message);
  }
}

export async function callNative<M extends NativeMethod>(method: M, params: NativeMethods[M][0]): Promise<NativeMethods[M][1]> {
  const h = handler();
  if (!h) throw new NativeError('Recurso nativo indisponível fora do app iOS.', method);
  const res = (await h.postMessage({ v: 1, method, params })) as { ok: boolean; result?: unknown; error?: string } | null;
  if (!res || typeof res !== 'object') throw new NativeError('Resposta inválida da ponte nativa.', method);
  if (!res.ok) throw new NativeError(res.error || 'Falha na operação nativa.', method);
  return res.result as NativeMethods[M][1];
}

type Listener = (payload: unknown) => void;
const listeners = new Map<string, Set<Listener>>();

if (typeof window !== 'undefined') {
  window.__directlinkNativeEmit = (name: string, payload: unknown) => {
    for (const fn of listeners.get(name) ?? []) fn(payload);
  };
}

export function onNative<E extends keyof NativeEvents>(name: E, fn: (p: NativeEvents[E]) => void): () => void {
  let set = listeners.get(name);
  if (!set) listeners.set(name, (set = new Set()));
  set.add(fn as Listener);
  return () => set!.delete(fn as Listener);
}

/** Best-effort haptic feedback (no-op on the web). */
export function haptic(style: NativeMethods['haptics.impact'][0]['style'] = 'light'): void {
  if (isNativeApp()) callNative('haptics.impact', { style }).catch(() => {});
  else if (typeof navigator !== 'undefined' && 'vibrate' in navigator) navigator.vibrate?.(style === 'error' ? [30, 40, 30] : 10);
}
