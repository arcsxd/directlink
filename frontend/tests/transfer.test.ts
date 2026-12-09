import { describe, expect, it } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { parsePeerMessage } from '@directlink/shared';
import { TransferManager, type Channel, type Transfer } from '../src/core/transfer.ts';
import type { FileSource } from '../src/core/files.ts';

/** In-memory ordered channel with a simulated send buffer. */
class FakeChannel implements Channel {
  peer!: FakeChannel;
  isOpen = true;
  bufferedAmount = 0;
  target!: TransferManager;
  tamper?: (d: Uint8Array) => void;
  sent = 0;
  breakAfterBytes?: number;
  onBreak?: () => void;

  send(data: string | Uint8Array<ArrayBuffer>): boolean {
    if (!this.isOpen) return false;
    const size = typeof data === 'string' ? data.length : data.byteLength;
    const copy = typeof data === 'string' ? data : data.slice();
    if (typeof copy !== 'string' && this.tamper) this.tamper(copy);
    this.bufferedAmount += size;
    this.sent += size;
    if (this.breakAfterBytes !== undefined && this.sent > this.breakAfterBytes) {
      this.breakAfterBytes = undefined;
      setTimeout(() => this.onBreak?.(), 0);
    }
    setTimeout(() => {
      this.bufferedAmount -= size;
      if (!this.isOpen || !this.peer.isOpen) return;
      if (typeof copy === 'string') {
        const msg = parsePeerMessage(copy);
        if (msg) this.peer.target.handleMessage(msg);
      } else this.peer.target.handleBinary(copy.buffer);
    }, 0);
    return true;
  }
}

function link(a: TransferManager, b: TransferManager) {
  const ca = new FakeChannel();
  const cb = new FakeChannel();
  ca.peer = cb;
  cb.peer = ca;
  ca.target = a;
  cb.target = b;
  a.setChannel(ca);
  b.setChannel(cb);
  return { ca, cb };
}

function bytesSource(name: string, data: Uint8Array, mime = 'application/octet-stream'): FileSource {
  return {
    name,
    size: data.byteLength,
    mime,
    read: async (o, l) => data.slice(o, o + l),
    release: () => {},
  };
}

function waitFor(m: TransferManager, tid: string, pred: (t: Transfer) => boolean, ms = 20_000): Promise<Transfer> {
  return new Promise((resolve, reject) => {
    const t0 = m.transfers.get(tid);
    if (t0 && pred(t0)) return resolve(t0);
    const timer = setTimeout(() => reject(new Error(`timeout: ${JSON.stringify(m.transfers.get(tid)?.status)}`)), ms);
    const off = m.on('update', (t) => {
      if (t.tid === tid && pred(t)) {
        clearTimeout(timer);
        off();
        resolve(t);
      }
    });
  });
}

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const opts = { chunkSize: 16 * 1024, sink: 'memory' as const, ackEvery: 64 * 1024, ackWindow: 512 * 1024, bufferHigh: 256 * 1024 };

async function blobBytes(t: Transfer, i: number): Promise<Uint8Array> {
  const r = t.items[i]!.result!;
  if (r.store.kind !== 'blob') throw new Error('expected blob');
  return new Uint8Array(await r.store.blob.arrayBuffer());
}

describe('TransferManager', () => {
  it('transfers text + several files byte-exactly with SHA-256 verification', async () => {
    const A = new TransferManager(opts);
    const B = new TransferManager(opts);
    link(A, B);
    B.on('request', (t) => B.accept(t.tid));
    const f1 = new Uint8Array(randomBytes(3 * 1024 * 1024 + 123));
    const f2 = new Uint8Array(0); // empty file
    const f3 = new Uint8Array(randomBytes(70_001));
    const tid = A.send([
      { kind: 'text', text: 'Olá, DirectLink! https://example.com 🚀' },
      { kind: 'file', source: bytesSource('video.mov', f1, 'video/quicktime') },
      { kind: 'file', source: bytesSource('vazio.bin', f2) },
      { kind: 'file', source: bytesSource('arquivo.custom-ext', f3) },
    ]);
    const tb = await waitFor(B, tid, (t) => t.status === 'completed');
    const ta = await waitFor(A, tid, (t) => t.status === 'completed');
    expect(tb.items[0]!.text).toBe('Olá, DirectLink! https://example.com 🚀');
    expect(sha(await blobBytes(tb, 1))).toBe(sha(f1));
    expect((await blobBytes(tb, 2)).byteLength).toBe(0);
    expect(sha(await blobBytes(tb, 3))).toBe(sha(f3));
    expect(tb.items[1]!.sha256).toBe(sha(f1));
    expect(ta.items.every((i) => i.status === 'done')).toBe(true);
    expect(ta.doneBytes).toBe(ta.totalBytes);
    A.dispose();
    B.dispose();
  });

  it('sends very long texts as a .txt file', async () => {
    const A = new TransferManager(opts);
    const B = new TransferManager(opts);
    link(A, B);
    B.on('request', (t) => B.accept(t.tid));
    const text = 'x'.repeat(100_000) + 'fim';
    const tid = A.send([{ kind: 'text', text }]);
    const tb = await waitFor(B, tid, (t) => t.status === 'completed');
    expect(tb.items[0]!.meta.kind).toBe('file');
    expect(new TextDecoder().decode(await blobBytes(tb, 0))).toBe(text);
  });

  it('supports rejection by the receiver', async () => {
    const A = new TransferManager(opts);
    const B = new TransferManager(opts);
    link(A, B);
    B.on('request', (t) => B.reject(t.tid));
    const tid = A.send([{ kind: 'text', text: 'oi' }]);
    await waitFor(A, tid, (t) => t.status === 'rejected');
  });

  it('detects corruption via SHA-256', async () => {
    const A = new TransferManager(opts);
    const B = new TransferManager(opts);
    const { ca } = link(A, B);
    let flipped = false;
    ca.tamper = (d) => {
      if (!flipped && d.byteLength > 1000) {
        d[500]! ^= 0xff;
        flipped = true;
      }
    };
    B.on('request', (t) => B.accept(t.tid));
    const tid = A.send([{ kind: 'file', source: bytesSource('x.bin', new Uint8Array(randomBytes(200_000))) }]);
    const tb = await waitFor(B, tid, (t) => t.status === 'failed');
    expect(tb.items[0]!.error).toMatch(/SHA-256/);
    await waitFor(A, tid, (t) => t.status === 'failed');
  });

  it('pauses and resumes', async () => {
    const A = new TransferManager(opts);
    const B = new TransferManager(opts);
    link(A, B);
    B.on('request', (t) => B.accept(t.tid));
    const data = new Uint8Array(randomBytes(2 * 1024 * 1024));
    const tid = A.send([{ kind: 'file', source: bytesSource('p.bin', data) }]);
    await waitFor(B, tid, (t) => t.doneBytes > 200_000);
    B.pause(tid);
    await waitFor(A, tid, (t) => t.status === 'paused' && t.pausedBy === 'peer');
    await new Promise((r) => setTimeout(r, 100));
    const frozen = A.transfers.get(tid)!.sentBytes;
    await new Promise((r) => setTimeout(r, 200));
    expect(A.transfers.get(tid)!.sentBytes).toBe(frozen);
    B.resume(tid);
    const tb = await waitFor(B, tid, (t) => t.status === 'completed');
    expect(sha(await blobBytes(tb, 0))).toBe(sha(data));
  });

  it('cancels from the sender and cleans up on the receiver', async () => {
    const A = new TransferManager(opts);
    const B = new TransferManager(opts);
    link(A, B);
    B.on('request', (t) => B.accept(t.tid));
    const src = bytesSource('c.bin', new Uint8Array(randomBytes(4 * 1024 * 1024)));
    const fastRead = src.read;
    src.read = async (o, l) => {
      await new Promise((r) => setTimeout(r, 5));
      return fastRead(o, l);
    };
    const tid = A.send([{ kind: 'file', source: src }]);
    await waitFor(B, tid, (t) => t.doneBytes > 100_000);
    A.cancel(tid);
    const tb = await waitFor(B, tid, (t) => t.status === 'canceled');
    expect(tb.items[0]!.status).toBe('canceled');
  });

  it('resumes from the persisted offset after the connection breaks', async () => {
    const A = new TransferManager(opts);
    const B = new TransferManager(opts);
    const { ca, cb } = link(A, B);
    B.on('request', (t) => B.accept(t.tid));
    const data = new Uint8Array(randomBytes(3 * 1024 * 1024 + 7));
    ca.breakAfterBytes = 1_200_000;
    let broke!: () => void;
    const brokePromise = new Promise<void>((r) => (broke = r));
    ca.onBreak = () => {
      ca.isOpen = false;
      cb.isOpen = false;
      A.setChannel(null);
      B.setChannel(null);
      broke();
    };
    const tid = A.send([
      { kind: 'text', text: 'antes da queda' },
      { kind: 'file', source: bytesSource('r.bin', data) },
    ]);
    await brokePromise;
    expect(A.transfers.get(tid)!.status).toBe('interrupted');
    await B.idle();
    const persisted = B.transfers.get(tid)!.items[1]!.bytes;
    expect(persisted).toBeGreaterThan(0);
    expect(persisted).toBeLessThan(data.byteLength);

    link(A, B); // "reconnected"
    const tb = await waitFor(B, tid, (t) => t.status === 'completed');
    await waitFor(A, tid, (t) => t.status === 'completed');
    expect(sha(await blobBytes(tb, 1))).toBe(sha(data));
    expect(tb.items[0]!.text).toBe('antes da queda');
  });

  it('tolerates a resume request while the old channel is still delivering (duplicates dropped)', async () => {
    const A = new TransferManager(opts);
    const B = new TransferManager(opts);
    const { ca, cb } = link(A, B);
    B.on('request', (t) => B.accept(t.tid));
    const data = new Uint8Array(randomBytes(2 * 1024 * 1024 + 5));
    const tid = A.send([{ kind: 'file', source: bytesSource('d.bin', data) }]);
    await waitFor(B, tid, (t) => t.doneBytes > 300_000);
    // Re-attach the very same channels (as after an ICE restart that kept SCTP alive).
    A.setChannel(ca);
    B.setChannel(cb);
    const tb = await waitFor(B, tid, (t) => t.status === 'completed' || t.status === 'failed');
    expect(tb.status).toBe('completed');
    expect(sha(await blobBytes(tb, 0))).toBe(sha(data));
  });
});

