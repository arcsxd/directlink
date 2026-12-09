/**
 * Local transfer history. Stored only on this device (localStorage), never sent
 * anywhere. Message texts are kept (truncated) so users can find them again;
 * received files keep a reference to where they were stored (OPFS or the app's
 * Documents folder) so they can be reopened while they still exist.
 */
import type { StoredRef } from './files.ts';
import type { Transfer } from './transfer.ts';

export interface HistoryEntry {
  id: string;
  tid: string;
  direction: 'out' | 'in';
  kind: 'file' | 'text';
  name: string;
  size: number;
  mime: string;
  text?: string;
  status: 'completed' | 'failed' | 'canceled' | 'rejected';
  at: number;
  peerName: string;
  /** Stable id of the other device (conversation key); absent on older entries. */
  peerDevice?: string;
  sha256?: string;
  /** Only persistent stores are recorded (blobs die with the page). */
  store?: Exclude<StoredRef, { kind: 'blob' }>;
}

const KEY = 'directlink.history.v1';
const MAX = 500;
const MAX_TEXT = 20_000;

type Listener = () => void;
const listeners = new Set<Listener>();
let cache: HistoryEntry[] | null = null;

export function loadHistory(): HistoryEntry[] {
  if (cache) return cache;
  try {
    cache = JSON.parse(localStorage.getItem(KEY) || '[]') as HistoryEntry[];
  } catch {
    cache = [];
  }
  return cache;
}

function persist(list: HistoryEntry[]) {
  cache = list;
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // Quota exceeded: drop the oldest half and retry once.
    try {
      cache = list.slice(0, Math.floor(list.length / 2));
      localStorage.setItem(KEY, JSON.stringify(cache));
    } catch {
      /* give up silently */
    }
  }
  for (const l of listeners) l();
}

export function subscribeHistory(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function recordTransfer(t: Transfer, peerName: string, peerDevice?: string): void {
  if (t.status === 'active' || t.status === 'paused' || t.status === 'awaiting' || t.status === 'request' || t.status === 'interrupted') return;
  const status = t.status;
  const entries: HistoryEntry[] = t.items.map((it) => {
    const base = {
      id: `${t.tid}:${it.meta.id}`,
      tid: t.tid,
      direction: t.direction,
      status: it.status === 'done' ? 'completed' : status === 'completed' ? 'failed' : status,
      at: t.endedAt ?? Date.now(),
      peerName,
      ...(peerDevice ? { peerDevice } : {}),
    } as const;
    if (it.meta.kind === 'text') {
      return { ...base, kind: 'text', name: 'Mensagem', size: it.meta.length, mime: 'text/plain', text: (it.text ?? it.meta.preview).slice(0, MAX_TEXT) };
    }
    const store = it.result && it.result.store.kind !== 'blob' ? it.result.store : undefined;
    return { ...base, kind: 'file', name: it.meta.name, size: it.meta.size, mime: it.meta.mime, sha256: it.sha256, store };
  });
  const list = loadHistory().filter((e) => e.tid !== t.tid);
  persist([...entries, ...list].slice(0, MAX));
}

export function removeHistoryEntry(id: string): void {
  persist(loadHistory().filter((e) => e.id !== id));
}

export function clearHistory(): void {
  persist([]);
}

/** Entries of the conversation with a device, oldest first. Older entries (before
 * device ids existed) are matched by the device's name. */
export function conversationWith(device: string, name?: string): HistoryEntry[] {
  return loadHistory()
    .filter((e) => (e.peerDevice ? e.peerDevice === device : !!name && e.peerName === name))
    .slice()
    .reverse();
}

/** Most recent entry of the conversation with a device. */
export function lastEntryWith(device: string, name?: string): HistoryEntry | undefined {
  return loadHistory().find((e) => (e.peerDevice ? e.peerDevice === device : !!name && e.peerName === name));
}
