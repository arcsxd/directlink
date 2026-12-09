/**
 * Transfer engine — transport agnostic (runs over any ordered, reliable message
 * channel; in the app that is a WebRTC DataChannel).
 *
 * Guarantees / features:
 *  - Files are streamed in chunks read progressively from the source.
 *  - Two-level flow control:
 *      a) DataChannel bufferedAmount (local send buffer, backpressure), and
 *      b) an application ack window: the receiver acknowledges bytes it has
 *         actually *written*, so a slow disk on the receiver cannot make memory
 *         grow without bounds.
 *  - Incremental SHA-256 on both sides; the receiver verifies every file.
 *  - Pause / resume from either side, cancel from either side.
 *  - Recovery after a broken connection: the receiver tells the sender the
 *    exact byte offset it has persisted for each file and the sender resumes
 *    from there (re-hashing the prefix locally).
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { DEFAULTS, decodeFrame, encodeFrame, FRAME_HEADER, type FileItemMeta, type ItemMeta, type PeerMessage, type TextItemMeta } from '@directlink/shared';
import { Emitter } from './emitter.ts';
import { bytesToHex, randomId } from './format.ts';
import { createSink, type FileSink, type FileSource, type ReceivedFile, type SinkPreference } from './files.ts';

export interface Channel {
  send(data: string | Uint8Array<ArrayBuffer>): boolean;
  readonly bufferedAmount: number;
  readonly isOpen: boolean;
}

export type TransferStatus = 'awaiting' | 'request' | 'active' | 'paused' | 'interrupted' | 'completed' | 'rejected' | 'canceled' | 'failed';
export type ItemStatus = 'queued' | 'active' | 'verifying' | 'done' | 'failed' | 'canceled';

export interface ItemState {
  meta: ItemMeta;
  status: ItemStatus;
  /** Sender: bytes handed to the channel. Receiver: bytes written to storage. */
  bytes: number;
  /** Sender only: bytes acknowledged (written) by the receiver. */
  acked: number;
  text?: string;
  sha256?: string;
  result?: ReceivedFile;
  previewUrl?: string;
  error?: string;
}

export interface Transfer {
  tid: string;
  direction: 'out' | 'in';
  status: TransferStatus;
  items: ItemState[];
  totalBytes: number;
  /** Bytes confirmed at the destination (sender) / written (receiver). */
  doneBytes: number;
  /** Sender only: bytes handed to the channel. */
  sentBytes: number;
  createdAt: number;
  startedAt?: number;
  endedAt?: number;
  speed: number;
  eta: number;
  pausedBy?: 'me' | 'peer';
  error?: string;
}

export type OutgoingItem = { kind: 'file'; source: FileSource } | { kind: 'text'; text: string };

interface Events extends Record<string, unknown> {
  update: Transfer;
  finished: Transfer;
  request: Transfer;
}

interface Waiter {
  resolve: () => void;
}

/** Resolves pending waits when notified (or after a timeout, as a safety net). */
class Waker {
  private waiters: Waiter[] = [];
  wait(timeoutMs = 250): Promise<void> {
    return new Promise((resolve) => {
      const w: Waiter = { resolve };
      const t = setTimeout(() => {
        this.waiters = this.waiters.filter((x) => x !== w);
        resolve();
      }, timeoutMs);
      w.resolve = () => {
        clearTimeout(t);
        resolve();
      };
      this.waiters.push(w);
    });
  }
  notify() {
    const ws = this.waiters;
    this.waiters = [];
    for (const w of ws) w.resolve();
  }
}

export const MAX_ITEMS_PER_TRANSFER = 200;
/** Texts longer than this are sent as a .txt file (DataChannel message size limits). */
export const MAX_INLINE_TEXT = 32_000;

export interface TransferOptions {
  chunkSize: number;
  sink: SinkPreference;
  bufferHigh?: number;
  ackWindow?: number;
  ackEvery?: number;
}

interface OutState {
  sources: Map<string, FileSource>;
  texts: Map<string, string>;
  run: number;
}
interface InState {
  sinks: Map<string, FileSink>;
  hashers: Map<string, ReturnType<typeof sha256.create>>;
  lastAck: Map<string, number>;
}

export class TransferManager extends Emitter<Events> {
  readonly transfers = new Map<string, Transfer>();
  private out = new Map<string, OutState>();
  private inc = new Map<string, InState>();
  private handles = new Map<number, { tid: string; id: string }>();
  private nextHandle = 1;
  private channel: Channel | null = null;
  private waker = new Waker();
  private queue: Promise<void> = Promise.resolve();
  private samples = new Map<string, { t: number; b: number }>();
  private tick: ReturnType<typeof setInterval> | null = null;
  peerMaxChunk: number = DEFAULTS.maxChunkSize;
  channelMaxMessage = 256 * 1024;

  constructor(public opts: TransferOptions) {
    super();
  }

  // -------------------------------------------------------------------------
  // Channel lifecycle

  setChannel(ch: Channel | null): void {
    this.channel = ch;
    this.waker.notify();
    if (!ch) {
      for (const t of this.transfers.values()) {
        if (t.status === 'active' || t.status === 'paused') {
          t.status = 'interrupted';
          if (t.direction === 'out') this.out.get(t.tid)!.run++; // abort the send loop
          this.touch(t);
        }
      }
      return;
    }
    // Resume what was interrupted. The receiver drives recovery because it knows
    // exactly how many bytes it persisted.
    this.enqueue(async () => {
      for (const t of this.transfers.values()) {
        if (t.direction === 'in' && (t.status === 'interrupted' || t.status === 'active')) {
          this.sendMsg({ type: 'resume-request', tid: t.tid, offsets: this.receiverOffsets(t) });
          t.status = 'active';
          this.touch(t);
        }
        if (t.direction === 'out' && t.status === 'awaiting') this.sendOffer(t);
      }
    });
  }

  /** Called when the channel's send buffer drains (bufferedamountlow). */
  wake(): void {
    this.waker.notify();
  }

  private ensureTick() {
    if (this.tick) return;
    this.tick = setInterval(() => this.updateRates(), 500);
  }

  dispose(): void {
    if (this.tick) clearInterval(this.tick);
    this.tick = null;
    for (const t of this.transfers.values()) {
      if (!isFinal(t.status)) this.cleanup(t, 'canceled');
    }
    this.clear();
  }

  // -------------------------------------------------------------------------
  // Outgoing

  /** Creates an outgoing transfer and sends the offer. Returns the transfer id. */
  send(items: OutgoingItem[]): string {
    if (!items.length) throw new Error('Nada para enviar.');
    if (items.length > MAX_ITEMS_PER_TRANSFER) throw new Error(`Máximo de ${MAX_ITEMS_PER_TRANSFER} itens por envio.`);
    const tid = randomId();
    const st: OutState = { sources: new Map(), texts: new Map(), run: 0 };
    const states: ItemState[] = [];
    let total = 0;
    for (const it of items) {
      const id = randomId(6);
      if (it.kind === 'text' && it.text.length <= MAX_INLINE_TEXT) {
        const meta: TextItemMeta = { id, kind: 'text', length: it.text.length, preview: it.text.slice(0, 140) };
        st.texts.set(id, it.text);
        states.push({ meta, status: 'queued', bytes: 0, acked: 0, text: it.text });
      } else {
        const source = it.kind === 'file' ? it.source : textAsSource(it.text);
        const meta: FileItemMeta = {
          id,
          handle: this.nextHandle++,
          kind: 'file',
          name: source.name,
          size: source.size,
          mime: source.mime,
          lastModified: source.lastModified,
        };
        st.sources.set(id, source);
        total += source.size;
        states.push({ meta, status: 'queued', bytes: 0, acked: 0, previewUrl: source.previewUrl });
      }
    }
    const t: Transfer = { tid, direction: 'out', status: 'awaiting', items: states, totalBytes: total, doneBytes: 0, sentBytes: 0, createdAt: Date.now(), speed: 0, eta: NaN };
    this.transfers.set(tid, t);
    this.out.set(tid, st);
    this.sendOffer(t);
    this.touch(t);
    return tid;
  }

  private sendOffer(t: Transfer) {
    this.sendMsg({ type: 'offer', tid: t.tid, items: t.items.map((i) => i.meta), totalBytes: t.totalBytes });
  }

  private effectiveChunk(): number {
    return Math.max(DEFAULTS.minChunkSize / 4, Math.min(this.opts.chunkSize, this.peerMaxChunk, this.channelMaxMessage - FRAME_HEADER));
  }

  private async runSender(t: Transfer, offsets: Record<string, number>) {
    const st = this.out.get(t.tid)!;
    const run = ++st.run;
    const alive = () => st.run === run && this.channel?.isOpen === true && (t.status === 'active' || t.status === 'paused');
    t.startedAt ??= Date.now();
    this.ensureTick();

    // Texts first (cheap), unless the receiver already has them.
    for (const item of t.items) {
      if (item.meta.kind !== 'text' || item.status === 'done') continue;
      if (offsets[item.meta.id] === 1) {
        item.status = 'done';
        continue;
      }
      if (!alive()) return;
      this.sendMsg({ type: 'text', tid: t.tid, id: item.meta.id, text: st.texts.get(item.meta.id)! });
      item.status = 'verifying';
    }

    const high = this.opts.bufferHigh ?? DEFAULTS.bufferHigh;
    const window = this.opts.ackWindow ?? DEFAULTS.ackWindow;

    for (const item of t.items) {
      if (item.meta.kind !== 'file' || item.status === 'done' || item.status === 'failed') continue;
      const meta = item.meta;
      const source = st.sources.get(meta.id)!;
      const start = Math.min(offsets[meta.id] ?? 0, meta.size);
      const chunk = this.effectiveChunk();
      item.status = 'active';
      item.bytes = start;
      item.acked = Math.max(item.acked, start);
      this.recount(t);
      if (!this.sendMsg({ type: 'file-start', tid: t.tid, id: meta.id, offset: start })) return;

      const hasher = sha256.create();
      // Re-hash the prefix the receiver already has (resume case).
      for (let p = 0; p < start; ) {
        if (!alive()) return;
        const data = await source.read(p, Math.min(4 * 1024 * 1024, start - p));
        if (!data.byteLength) break;
        hasher.update(data);
        p += data.byteLength;
      }

      let pos = start;
      while (pos < meta.size) {
        if (!alive()) return;
        if (t.status === 'paused') {
          await this.waker.wait(500);
          continue;
        }
        const ch = this.channel!;
        if (ch.bufferedAmount > high || pos - item.acked > window) {
          await this.waker.wait(ch.bufferedAmount > high ? 50 : 250);
          continue;
        }
        let data: Uint8Array;
        try {
          data = await source.read(pos, Math.min(chunk, meta.size - pos));
        } catch (e) {
          return this.fail(t, `Falha ao ler "${meta.name}": ${(e as Error).message}`);
        }
        if (!data.byteLength) return this.fail(t, `Arquivo "${meta.name}" mudou durante o envio.`);
        if (!alive()) return;
        hasher.update(data);
        if (!ch.send(encodeFrame(meta.handle, pos, data))) return; // channel broke → interrupted
        pos += data.byteLength;
        item.bytes = pos;
        t.sentBytes += data.byteLength;
      }
      if (!alive()) return;
      item.sha256 = bytesToHex(hasher.digest());
      item.status = 'verifying';
      this.sendMsg({ type: 'file-end', tid: t.tid, id: meta.id, sha256: item.sha256 });
      this.touch(t);
    }
  }

  // -------------------------------------------------------------------------
  // Incoming

  accept(tid: string): void {
    const t = this.transfers.get(tid);
    if (!t || t.direction !== 'in' || t.status !== 'request') return;
    t.status = 'active';
    t.startedAt = Date.now();
    this.ensureTick();
    this.sendMsg({ type: 'accept', tid });
    this.touch(t);
  }

  reject(tid: string): void {
    const t = this.transfers.get(tid);
    if (!t || t.direction !== 'in' || t.status !== 'request') return;
    this.sendMsg({ type: 'reject', tid });
    this.cleanup(t, 'rejected');
  }

  private receiverOffsets(t: Transfer): Record<string, number> {
    const o: Record<string, number> = {};
    for (const i of t.items) o[i.meta.id] = i.meta.kind === 'text' ? (i.status === 'done' ? 1 : 0) : i.bytes;
    return o;
  }

  // -------------------------------------------------------------------------
  // Controls (either side)

  pause(tid: string): void {
    const t = this.transfers.get(tid);
    if (!t || t.status !== 'active') return;
    t.status = 'paused';
    t.pausedBy = 'me';
    this.sendMsg({ type: 'pause', tid });
    this.touch(t);
  }

  resume(tid: string): void {
    const t = this.transfers.get(tid);
    if (!t || t.status !== 'paused') return;
    t.status = 'active';
    t.pausedBy = undefined;
    this.sendMsg({ type: 'resume', tid });
    this.waker.notify();
    this.touch(t);
  }

  cancel(tid: string): void {
    const t = this.transfers.get(tid);
    if (!t || isFinal(t.status)) return;
    this.sendMsg({ type: 'cancel', tid });
    this.cleanup(t, 'canceled');
  }

  // -------------------------------------------------------------------------
  // Inbound messages

  handleBinary(buf: ArrayBuffer): void {
    const f = decodeFrame(buf);
    if (!f) return;
    const ref = this.handles.get(f.handle);
    if (!ref) return;
    const payload = f.payload;
    this.enqueue(async () => {
      const t = this.transfers.get(ref.tid);
      const inState = this.inc.get(ref.tid);
      if (!t || !inState || isFinal(t.status)) return;
      const item = t.items.find((i) => i.meta.id === ref.id)!;
      const sink = inState.sinks.get(ref.id);
      if (!sink || item.status !== 'active') return;
      if (f.offset !== item.bytes) {
        if (f.offset < item.bytes) return; // duplicate after a resume
        return this.fail(t, 'Dados fora de ordem recebidos.', true);
      }
      inState.hashers.get(ref.id)!.update(payload);
      try {
        await sink.write(payload);
      } catch (e) {
        const err = e as Error;
        const quota = err?.name === 'QuotaExceededError' || /quota/i.test(err?.message ?? '');
        return this.fail(t, quota ? 'Sem espaço: o armazenamento disponível para o app acabou durante a gravação.' : `Falha ao gravar: ${err?.message}`, true);
      }
      item.bytes += payload.byteLength;
      t.doneBytes += payload.byteLength;
      const last = inState.lastAck.get(ref.id) ?? 0;
      if (item.bytes - last >= (this.opts.ackEvery ?? DEFAULTS.ackEvery)) {
        inState.lastAck.set(ref.id, item.bytes);
        this.sendMsg({ type: 'ack', tid: t.tid, id: ref.id, bytes: item.bytes });
      }
    });
  }

  handleMessage(msg: PeerMessage): void {
    switch (msg.type) {
      case 'offer':
        return this.onOffer(msg);
      case 'accept':
      case 'resume-request': {
        const t = this.transfers.get(msg.tid);
        if (!t || t.direction !== 'out' || isFinal(t.status)) return;
        if (msg.type === 'accept' && t.status !== 'awaiting') return;
        if (t.status !== 'paused') t.status = 'active';
        this.touch(t);
        void this.runSender(t, msg.type === 'accept' ? (msg.offsets ?? {}) : msg.offsets);
        return;
      }
      case 'reject': {
        const t = this.transfers.get(msg.tid);
        if (t && t.direction === 'out' && !isFinal(t.status)) this.cleanup(t, 'rejected');
        return;
      }
      case 'ack': {
        const t = this.transfers.get(msg.tid);
        const item = t?.items.find((i) => i.meta.id === msg.id);
        if (!t || !item || t.direction !== 'out') return;
        item.acked = Math.max(item.acked, Math.min(msg.bytes, item.meta.kind === 'file' ? item.meta.size : 0));
        this.recount(t);
        this.waker.notify();
        return;
      }
      case 'verified': {
        const t = this.transfers.get(msg.tid);
        const item = t?.items.find((i) => i.meta.id === msg.id);
        if (!t || !item || t.direction !== 'out') return;
        item.status = msg.ok ? 'done' : 'failed';
        if (msg.ok && item.meta.kind === 'file') item.acked = item.meta.size;
        if (!msg.ok) item.error = 'Falha na verificação SHA-256 no destino.';
        this.recount(t);
        this.touch(t);
        if (t.items.every((i) => i.status === 'done' || i.status === 'failed')) {
          const failed = t.items.some((i) => i.status === 'failed');
          this.finish(t, failed ? 'failed' : 'completed', failed ? 'Um ou mais arquivos falharam na verificação.' : undefined);
        }
        return;
      }
      case 'done': {
        const t = this.transfers.get(msg.tid);
        if (!t || t.direction !== 'out' || isFinal(t.status)) return;
        const failed = t.items.some((i) => i.status === 'failed');
        this.finish(t, failed ? 'failed' : 'completed', failed ? 'Um ou mais arquivos falharam na verificação.' : undefined);
        return;
      }
      case 'pause':
      case 'resume': {
        const t = this.transfers.get(msg.tid);
        if (!t || isFinal(t.status)) return;
        if (msg.type === 'pause' && t.status === 'active') {
          t.status = 'paused';
          t.pausedBy = 'peer';
        } else if (msg.type === 'resume' && t.status === 'paused') {
          t.status = 'active';
          t.pausedBy = undefined;
          this.waker.notify();
        }
        this.touch(t);
        return;
      }
      case 'cancel': {
        const t = this.transfers.get(msg.tid);
        if (t && !isFinal(t.status)) this.cleanup(t, 'canceled', 'Cancelado pelo outro dispositivo.');
        return;
      }
      case 'text':
      case 'file-start':
      case 'file-end':
        this.enqueue(() => this.onReceiverMessage(msg));
        return;
      default:
        return;
    }
  }

  private onOffer(msg: Extract<PeerMessage, { type: 'offer' }>) {
    if (this.transfers.has(msg.tid)) return; // re-sent offer after reconnect
    if (msg.items.length > MAX_ITEMS_PER_TRANSFER) {
      this.sendMsg({ type: 'reject', tid: msg.tid, reason: 'too_many_items' });
      return;
    }
    const ids = new Set<string>();
    for (const it of msg.items) {
      if (ids.has(it.id) || (it.kind === 'file' && this.handles.has(it.handle))) {
        this.sendMsg({ type: 'reject', tid: msg.tid, reason: 'invalid_offer' });
        return;
      }
      ids.add(it.id);
    }
    for (const it of msg.items) if (it.kind === 'file') this.handles.set(it.handle, { tid: msg.tid, id: it.id });
    const total = msg.items.reduce((s, i) => s + (i.kind === 'file' ? i.size : 0), 0);
    const t: Transfer = {
      tid: msg.tid,
      direction: 'in',
      status: 'request',
      items: msg.items.map((meta) => ({ meta, status: 'queued', bytes: 0, acked: 0 })),
      totalBytes: total,
      doneBytes: 0,
      sentBytes: 0,
      createdAt: Date.now(),
      speed: 0,
      eta: NaN,
    };
    this.transfers.set(t.tid, t);
    this.inc.set(t.tid, { sinks: new Map(), hashers: new Map(), lastAck: new Map() });
    this.touch(t);
    this.emit('request', t);
  }

  private async onReceiverMessage(msg: Extract<PeerMessage, { type: 'text' | 'file-start' | 'file-end' }>) {
    const t = this.transfers.get(msg.tid);
    const st = this.inc.get(msg.tid);
    if (!t || !st || t.direction !== 'in' || isFinal(t.status) || t.status === 'request') return;
    const item = t.items.find((i) => i.meta.id === msg.id);
    if (!item) return;

    if (msg.type === 'text') {
      if (item.meta.kind !== 'text' || item.status === 'done') return;
      item.text = msg.text;
      item.status = 'done';
      this.sendMsg({ type: 'verified', tid: t.tid, id: item.meta.id, ok: true });
      this.touch(t);
      return this.checkComplete(t);
    }
    if (item.meta.kind !== 'file') return;
    const meta = item.meta;

    if (msg.type === 'file-start') {
      if (item.status === 'done' || item.status === 'failed') {
        // Already finished before a reconnect: the verdict may have been lost.
        this.sendMsg({ type: 'verified', tid: t.tid, id: meta.id, ok: item.status === 'done' });
        return;
      }
      let sink = st.sinks.get(meta.id);
      // Resuming *behind* what we already persisted is fine (e.g. the old SCTP
      // association survived and delivered in-flight frames): frames with an
      // offset below item.bytes are dropped as duplicates until the sender
      // catches up. A resume *ahead* of our data would leave a gap.
      if (sink && msg.offset > item.bytes) return this.fail(t, 'Retomada inconsistente.', true);
      if (!sink) {
        if (msg.offset !== 0) return this.fail(t, 'Retomada inconsistente.', true);
        try {
          sink = await createSink({ tid: t.tid, name: meta.name, size: meta.size, mime: meta.mime }, this.opts.sink);
        } catch (e) {
          return this.fail(t, `Não foi possível criar o arquivo: ${(e as Error).message}`, true);
        }
        st.sinks.set(meta.id, sink);
        st.hashers.set(meta.id, sha256.create());
        t.doneBytes -= item.bytes;
        item.bytes = 0;
      }
      item.status = 'active';
      this.touch(t);
      return;
    }

    // file-end
    if (item.status !== 'active') return;
    const sink = st.sinks.get(meta.id);
    const hasher = st.hashers.get(meta.id);
    if (!sink || !hasher) return;
    this.sendMsg({ type: 'ack', tid: t.tid, id: meta.id, bytes: item.bytes });
    item.status = 'verifying';
    this.touch(t);
    const digest = bytesToHex(hasher.digest());
    item.sha256 = digest;
    const ok = digest === msg.sha256 && item.bytes === meta.size;
    if (ok) {
      try {
        item.result = await sink.finish();
        item.status = 'done';
      } catch (e) {
        item.status = 'failed';
        item.error = `Falha ao finalizar: ${(e as Error).message}`;
      }
    } else {
      await sink.abort();
      item.status = 'failed';
      item.error = item.bytes !== meta.size ? 'Tamanho recebido diferente do original.' : 'SHA-256 não confere — arquivo corrompido.';
    }
    st.sinks.delete(meta.id);
    st.hashers.delete(meta.id);
    this.sendMsg({ type: 'verified', tid: t.tid, id: meta.id, ok: item.status === 'done' });
    this.touch(t);
    this.checkComplete(t);
  }

  private checkComplete(t: Transfer) {
    if (!t.items.every((i) => i.status === 'done' || i.status === 'failed')) return;
    this.sendMsg({ type: 'done', tid: t.tid });
    const failed = t.items.some((i) => i.status === 'failed');
    this.finish(t, failed ? 'failed' : 'completed', failed ? 'Um ou mais arquivos falharam na verificação de integridade.' : undefined);
  }

  // -------------------------------------------------------------------------
  // Helpers

  private enqueue(fn: () => Promise<void> | void) {
    this.queue = this.queue.then(fn).catch((e) => console.error('[transfer]', e));
  }

  /** Resolves when all queued receiver work is done (used by tests). */
  idle(): Promise<void> {
    return this.queue;
  }

  private sendMsg(msg: PeerMessage): boolean {
    return this.channel?.send(JSON.stringify(msg)) ?? false;
  }

  private recount(t: Transfer) {
    if (t.direction === 'out') t.doneBytes = t.items.reduce((s, i) => s + (i.meta.kind === 'file' ? i.acked : 0), 0);
  }

  private fail(t: Transfer, error: string, notifyPeer = false) {
    if (isFinal(t.status)) return;
    if (notifyPeer) this.sendMsg({ type: 'cancel', tid: t.tid, reason: error.slice(0, 200) });
    this.cleanup(t, 'failed', error);
  }

  private cleanup(t: Transfer, status: TransferStatus, error?: string) {
    const o = this.out.get(t.tid);
    if (o) o.run++;
    const i = this.inc.get(t.tid);
    if (i) {
      for (const s of i.sinks.values()) void s.abort();
      i.sinks.clear();
    }
    for (const it of t.items) if (it.status !== 'done' && it.status !== 'failed') it.status = 'canceled';
    this.finish(t, status, error);
  }

  private finish(t: Transfer, status: TransferStatus, error?: string) {
    t.status = status;
    t.error = error;
    t.endedAt = Date.now();
    t.speed = 0;
    t.eta = NaN;
    const o = this.out.get(t.tid);
    if (o) {
      for (const s of o.sources.values()) s.release();
      this.out.delete(t.tid);
    }
    this.inc.delete(t.tid);
    for (const it of t.items) if (it.meta.kind === 'file') this.handles.delete(it.meta.handle);
    this.waker.notify();
    this.touch(t);
    this.emit('finished', t);
  }

  private updateRates() {
    const now = performance.now();
    let anyActive = false;
    for (const t of this.transfers.values()) {
      if (t.status !== 'active') {
        this.samples.delete(t.tid);
        if (t.status === 'paused') t.speed = 0;
        continue;
      }
      anyActive = true;
      const prev = this.samples.get(t.tid);
      const bytes = t.direction === 'out' ? Math.max(t.doneBytes, t.sentBytes - (this.channel?.bufferedAmount ?? 0)) : t.doneBytes;
      if (prev) {
        const dt = (now - prev.t) / 1000;
        const inst = dt > 0 ? Math.max(0, bytes - prev.b) / dt : 0;
        t.speed = t.speed ? t.speed * 0.7 + inst * 0.3 : inst;
        t.eta = t.speed > 0 ? (t.totalBytes - t.doneBytes) / t.speed : NaN;
      }
      this.samples.set(t.tid, { t: now, b: bytes });
      this.touch(t);
    }
    if (!anyActive && this.tick) {
      clearInterval(this.tick);
      this.tick = null;
    }
  }

  private touch(t: Transfer) {
    this.emit('update', t);
  }
}

export function isFinal(s: TransferStatus): boolean {
  return s === 'completed' || s === 'rejected' || s === 'canceled' || s === 'failed';
}

/** Long texts are transferred as an in-memory .txt file. */
export function textAsSource(text: string): FileSource {
  const bytes = new TextEncoder().encode(text);
  return {
    name: 'mensagem.txt',
    size: bytes.byteLength,
    mime: 'text/plain;charset=utf-8',
    read: async (o, l) => bytes.subarray(o, o + l),
    release: () => {},
  };
}
