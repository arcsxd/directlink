import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { ServerSignal } from '@directlink/shared';
import { loadConfig } from '../src/config.ts';
import { createSignalingServer, type SignalingServer } from '../src/server.ts';
import { buildIceServers } from '../src/ice.ts';
import { RoomManager, type Conn } from '../src/rooms.ts';

class Client {
  ws: WebSocket;
  queue: ServerSignal[] = [];
  waiters: ((m: ServerSignal) => void)[] = [];
  closed = false;
  constructor(url: string, origin?: string) {
    this.ws = new WebSocket(url, origin ? { origin } : undefined);
    this.ws.on('message', (d) => {
      const m = JSON.parse(d.toString()) as ServerSignal;
      const w = this.waiters.shift();
      if (w) w(m);
      else this.queue.push(m);
    });
    this.ws.on('close', () => (this.closed = true));
  }
  open() {
    return new Promise<void>((res, rej) => {
      this.ws.once('open', () => res());
      this.ws.once('error', rej);
    });
  }
  send(m: unknown) {
    this.ws.send(JSON.stringify(m));
  }
  next(timeout = 2000): Promise<ServerSignal> {
    const q = this.queue.shift();
    if (q) return Promise.resolve(q);
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('timeout')), timeout);
      this.waiters.push((m) => {
        clearTimeout(t);
        res(m);
      });
    });
  }
  close() {
    this.ws.close();
  }
}

let server: SignalingServer;
let url: string;
const clients: Client[] = [];
async function client(origin?: string) {
  const c = new Client(url, origin);
  clients.push(c);
  await c.open();
  return c;
}

beforeEach(async () => {
  const cfg = loadConfig({ PORT: '0', HOST: '127.0.0.1', JOIN_FAIL_LIMIT: '3', STUN_URLS: 'stun:stun.example.org:3478' });
  server = createSignalingServer(cfg, () => {});
  const port = await server.listen();
  url = `ws://127.0.0.1:${port}`;
});
afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  await server.close();
});

describe('signaling server', () => {
  it('meet: remembered devices rendezvous by key, in either order, and relay signals', async () => {
    const key = 'a'.repeat(64);
    const a = await client();
    a.send({ t: 'meet', key });
    const w = await a.next();
    expect(w.t).toBe('waiting');
    const b = await client();
    b.send({ t: 'meet', key });
    expect((await b.next()).t).toBe('joined');
    expect((await a.next()).t).toBe('peer-joined');
    b.send({ t: 'signal', data: { kind: 'restart-request' } });
    expect(await a.next()).toEqual({ t: 'signal', data: { kind: 'restart-request' } });
    // The key was released: a third device with the same key starts a new wait.
    const c = await client();
    c.send({ t: 'meet', key });
    expect((await c.next()).t).toBe('waiting');
  });

  it('meet: different keys never pair; a waiting device that leaves frees its key', async () => {
    const a = await client();
    a.send({ t: 'meet', key: '1'.repeat(64) });
    expect((await a.next()).t).toBe('waiting');
    const b = await client();
    b.send({ t: 'meet', key: '2'.repeat(64) });
    expect((await b.next()).t).toBe('waiting');
    a.close();
    await new Promise((r) => setTimeout(r, 100));
    const c = await client();
    c.send({ t: 'meet', key: '1'.repeat(64) });
    expect((await c.next()).t).toBe('waiting'); // not joined to a vanished device
  });

  it('meet: rejects malformed keys', async () => {
    const a = await client();
    a.send({ t: 'meet', key: 'not-hex' });
    const m = await a.next();
    expect(m.t).toBe('error');
  });

  it('pairs two peers with a code and relays signals both ways', async () => {
    const a = await client();
    a.send({ t: 'create' });
    const created = await a.next();
    expect(created.t).toBe('created');
    if (created.t !== 'created') return;
    expect(created.code).toMatch(/^\d{6}$/);
    expect(created.ice[0]?.urls).toEqual(['stun:stun.example.org:3478']);

    const b = await client();
    b.send({ t: 'join', code: created.code });
    expect((await b.next()).t).toBe('joined');
    expect((await a.next()).t).toBe('peer-joined');

    const offer = { kind: 'description', gen: 0, description: { type: 'offer', sdp: 'v=0 test' } };
    a.send({ t: 'signal', data: offer });
    expect(await b.next()).toEqual({ t: 'signal', data: offer });
    const cand = { kind: 'candidate', gen: 0, candidate: { candidate: 'candidate:1 1 udp 1 1.2.3.4 5 typ host', sdpMid: '0', sdpMLineIndex: 0 } };
    b.send({ t: 'signal', data: cand });
    expect(await a.next()).toEqual({ t: 'signal', data: cand });
  });

  it('codes are single-use: a third device cannot join', async () => {
    const a = await client();
    a.send({ t: 'create' });
    const created = (await a.next()) as Extract<ServerSignal, { t: 'created' }>;
    const b = await client();
    b.send({ t: 'join', code: created.code });
    await b.next();
    const c = await client();
    c.send({ t: 'join', code: created.code });
    expect(await c.next()).toMatchObject({ t: 'error', code: 'not_found' });
  });

  it('rate-limits brute force of join codes', async () => {
    const c = await client();
    for (let i = 0; i < 3; i++) {
      c.send({ t: 'join', code: '000000' });
      // either not_found (normal) - the code is random so collisions are extremely unlikely
      expect((await c.next()).t).toBe('error');
    }
    c.send({ t: 'join', code: '000001' });
    expect(await c.next()).toMatchObject({ t: 'error', code: 'rate_limited' });
  });

  it('rejects malformed messages without crashing', async () => {
    const c = await client();
    c.ws.send('garbage');
    expect(await c.next()).toMatchObject({ t: 'error', code: 'bad_request' });
    c.send({ t: 'signal', data: { kind: 'description', gen: 0, description: { type: 'offer', sdp: 1 } } });
    expect(await c.next()).toMatchObject({ t: 'error', code: 'bad_request' });
    c.send({ t: 'ping' });
    expect(await c.next()).toEqual({ t: 'pong' });
  });

  it('lets a disconnected peer resume its session with its token', async () => {
    const a = await client();
    a.send({ t: 'create' });
    const created = (await a.next()) as Extract<ServerSignal, { t: 'created' }>;
    const b = await client();
    b.send({ t: 'join', code: created.code });
    const joined = (await b.next()) as Extract<ServerSignal, { t: 'joined' }>;
    await a.next(); // peer-joined
    b.close();
    expect(await a.next()).toEqual({ t: 'peer-left', temporary: true });

    const b2 = await client();
    b2.send({ t: 'resume', roomId: joined.roomId, peerId: joined.peerId, token: 'wrong-token' });
    expect(await b2.next()).toMatchObject({ t: 'error', code: 'invalid_session' });
    b2.send({ t: 'resume', roomId: joined.roomId, peerId: joined.peerId, token: joined.token });
    expect(await b2.next()).toMatchObject({ t: 'resumed', peerPresent: true });
    expect(await a.next()).toEqual({ t: 'peer-resumed' });
    b2.send({ t: 'signal', data: { kind: 'restart-request' } });
    expect(await a.next()).toEqual({ t: 'signal', data: { kind: 'restart-request' } });
  });

  it('enforces the origin allowlist', async () => {
    await server.close();
    const cfg = loadConfig({ PORT: '0', HOST: '127.0.0.1', ALLOWED_ORIGINS: 'https://ok.example' });
    server = createSignalingServer(cfg, () => {});
    const port = await server.listen();
    url = `ws://127.0.0.1:${port}`;
    await expect(client('https://evil.example')).rejects.toBeTruthy();
    const ok = await client('https://ok.example');
    ok.send({ t: 'ping' });
    expect(await ok.next()).toEqual({ t: 'pong' });
  });
});

describe('room expiry', () => {
  it('expires unused codes and notifies the host', () => {
    const sent: ServerSignal[] = [];
    const conn: Conn = { send: (m) => sent.push(m) };
    const rm = new RoomManager({ codeLength: 6, codeTtlMs: 1000, resumeGraceMs: 1000, maxRoomAgeMs: 1e9, maxRooms: 10, iceServers: () => [] });
    rm.create(conn, 0);
    const code = (sent[0] as Extract<ServerSignal, { t: 'created' }>).code;
    rm.sweep(2000);
    expect(sent.at(-1)).toMatchObject({ t: 'error', code: 'expired' });
    const joiner: Conn = { send: () => {} };
    expect(rm.join(joiner, code, 2001)).toBe('not_found');
    expect(rm.size).toBe(0);
  });
});

describe('ice', () => {
  it('mints coturn REST credentials without exposing the secret', () => {
    const cfg = loadConfig({ TURN_URLS: 'turn:turn.example.org:3478', TURN_SECRET: 's3cret', STUN_URLS: '' });
    const ice = buildIceServers(cfg, 1_000_000);
    expect(ice).toHaveLength(1);
    expect(ice[0]!.username).toMatch(/^\d+:[0-9a-f]+$/);
    expect(ice[0]!.credential).toBeTruthy();
    expect(JSON.stringify(ice)).not.toContain('s3cret');
  });
});
