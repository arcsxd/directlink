import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { ServerSignal, SignalPayload, IceServerConfig } from '@directlink/shared';

/** Minimal connection abstraction so the room logic is testable without sockets. */
export interface Conn {
  send(msg: ServerSignal): void;
  /** Room membership bound to this connection. */
  roomId?: string;
  peerId?: string;
}

interface Peer {
  id: string;
  token: string;
  conn: Conn | null;
  disconnectedAt: number | null;
}

interface Room {
  id: string;
  code: string | null;
  /** Rendezvous key while the room waits for the second remembered device. */
  meetKey: string | null;
  codeExpiresAt: number;
  createdAt: number;
  peers: Map<string, Peer>;
}

export interface RoomOptions {
  codeLength: number;
  codeTtlMs: number;
  resumeGraceMs: number;
  maxRoomAgeMs: number;
  maxRooms: number;
  iceServers: () => IceServerConfig[];
}

const b64 = (n: number) => randomBytes(n).toString('base64url');

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

export type JoinResult = 'ok' | 'not_found' | 'expired' | 'full';

/**
 * Room registry. A room holds at most two peers. Its numeric code is single-use:
 * it is removed from the index as soon as the second peer joins, and it expires
 * after `codeTtlMs`. Peers that disconnect keep their slot for `resumeGraceMs`
 * and can come back with their secret resume token.
 */
export class RoomManager {
  private rooms = new Map<string, Room>();
  private codes = new Map<string, string>(); // code -> roomId
  private meets = new Map<string, string>(); // meet key -> roomId (one waiting device)

  constructor(private readonly opt: RoomOptions) {}

  get size(): number {
    return this.rooms.size;
  }

  private newCode(): string | null {
    const max = 10 ** this.opt.codeLength;
    for (let i = 0; i < 50; i++) {
      const code = randomInt(0, max).toString().padStart(this.opt.codeLength, '0');
      if (!this.codes.has(code)) return code;
    }
    return null;
  }

  create(conn: Conn, now = Date.now()): boolean {
    this.detach(conn, now);
    if (this.rooms.size >= this.opt.maxRooms) {
      conn.send({ t: 'error', code: 'server_busy' });
      return false;
    }
    const code = this.newCode();
    if (!code) {
      conn.send({ t: 'error', code: 'server_busy' });
      return false;
    }
    const room: Room = { id: b64(12), code, meetKey: null, codeExpiresAt: now + this.opt.codeTtlMs, createdAt: now, peers: new Map() };
    const peer: Peer = { id: b64(9), token: b64(24), conn, disconnectedAt: null };
    room.peers.set(peer.id, peer);
    this.rooms.set(room.id, room);
    this.codes.set(code, room.id);
    conn.roomId = room.id;
    conn.peerId = peer.id;
    conn.send({ t: 'created', roomId: room.id, peerId: peer.id, token: peer.token, code, expiresAt: room.codeExpiresAt, ice: this.opt.iceServers() });
    return true;
  }

  join(conn: Conn, code: string, now = Date.now()): JoinResult {
    const roomId = this.codes.get(code);
    const room = roomId ? this.rooms.get(roomId) : undefined;
    if (!room) return 'not_found';
    if (room.codeExpiresAt <= now) {
      this.expireCode(room);
      return 'expired';
    }
    if (room.peers.size >= 2) return 'full';
    this.detach(conn, now);
    const peer: Peer = { id: b64(9), token: b64(24), conn, disconnectedAt: null };
    room.peers.set(peer.id, peer);
    // Single-use code: nobody else can join with it now.
    this.codes.delete(code);
    room.code = null;
    conn.roomId = room.id;
    conn.peerId = peer.id;
    conn.send({ t: 'joined', roomId: room.id, peerId: peer.id, token: peer.token, ice: this.opt.iceServers() });
    this.other(room, peer.id)?.conn?.send({ t: 'peer-joined' });
    return 'ok';
  }

  /**
   * Rendezvous for two devices that paired before. The key is derived from a
   * secret only they hold; the server never sees the secret. The first device
   * waits in a fresh room; the second joins it, and the key is released.
   */
  meet(conn: Conn, key: string, now = Date.now()): boolean {
    this.detach(conn, now);
    const waitingId = this.meets.get(key);
    const waiting = waitingId ? this.rooms.get(waitingId) : undefined;
    const host = waiting ? [...waiting.peers.values()][0] : undefined;
    if (waiting && host?.conn && host.conn !== conn && waiting.peers.size === 1) {
      const peer: Peer = { id: b64(9), token: b64(24), conn, disconnectedAt: null };
      waiting.peers.set(peer.id, peer);
      this.meets.delete(key);
      waiting.meetKey = null;
      conn.roomId = waiting.id;
      conn.peerId = peer.id;
      conn.send({ t: 'joined', roomId: waiting.id, peerId: peer.id, token: peer.token, ice: this.opt.iceServers() });
      host.conn.send({ t: 'peer-joined' });
      return true;
    }
    // Stale waiting room (its device went away): replace it.
    if (waiting) this.deleteRoom(waiting);
    if (this.rooms.size >= this.opt.maxRooms) {
      conn.send({ t: 'error', code: 'server_busy' });
      return false;
    }
    const room: Room = { id: b64(12), code: null, meetKey: key, codeExpiresAt: 0, createdAt: now, peers: new Map() };
    const peer: Peer = { id: b64(9), token: b64(24), conn, disconnectedAt: null };
    room.peers.set(peer.id, peer);
    this.rooms.set(room.id, room);
    this.meets.set(key, room.id);
    conn.roomId = room.id;
    conn.peerId = peer.id;
    conn.send({ t: 'waiting', roomId: room.id, peerId: peer.id, token: peer.token, ice: this.opt.iceServers() });
    return true;
  }

  resume(conn: Conn, roomId: string, peerId: string, token: string): boolean {
    const room = this.rooms.get(roomId);
    const peer = room?.peers.get(peerId);
    if (!room || !peer || !safeEqual(peer.token, token)) return false;
    if (peer.conn && peer.conn !== conn) {
      const old = peer.conn;
      old.roomId = undefined;
      old.peerId = undefined;
    }
    peer.conn = conn;
    peer.disconnectedAt = null;
    conn.roomId = room.id;
    conn.peerId = peer.id;
    const other = this.other(room, peer.id);
    conn.send({ t: 'resumed', roomId: room.id, peerId: peer.id, peerPresent: !!other?.conn, ice: this.opt.iceServers() });
    other?.conn?.send({ t: 'peer-resumed' });
    return true;
  }

  relay(conn: Conn, data: SignalPayload): boolean {
    const room = conn.roomId ? this.rooms.get(conn.roomId) : undefined;
    if (!room || !conn.peerId) return false;
    const other = this.other(room, conn.peerId);
    if (!other?.conn) return false;
    other.conn.send({ t: 'signal', data });
    return true;
  }

  /** Explicit, permanent leave. */
  leave(conn: Conn): void {
    const room = conn.roomId ? this.rooms.get(conn.roomId) : undefined;
    if (room && conn.peerId) {
      room.peers.delete(conn.peerId);
      this.other(room, conn.peerId)?.conn?.send({ t: 'peer-left', temporary: false });
      if (room.peers.size === 0) this.deleteRoom(room);
    }
    conn.roomId = undefined;
    conn.peerId = undefined;
  }

  /** Socket closed unexpectedly: keep the slot for resumption. */
  disconnected(conn: Conn, now = Date.now()): void {
    const room = conn.roomId ? this.rooms.get(conn.roomId) : undefined;
    const peer = room && conn.peerId ? room.peers.get(conn.peerId) : undefined;
    if (!room || !peer || peer.conn !== conn) return;
    if (room.meetKey) {
      // Nobody else was there yet: a waiting room has nothing to resume.
      this.deleteRoom(room);
      return;
    }
    peer.conn = null;
    peer.disconnectedAt = now;
    this.other(room, peer.id)?.conn?.send({ t: 'peer-left', temporary: true });
  }

  private detach(conn: Conn, now: number) {
    if (conn.roomId) this.leave(conn);
    void now;
  }

  private other(room: Room, peerId: string): Peer | undefined {
    for (const p of room.peers.values()) if (p.id !== peerId) return p;
    return undefined;
  }

  private expireCode(room: Room) {
    if (room.code) this.codes.delete(room.code);
    room.code = null;
  }

  private deleteRoom(room: Room) {
    this.expireCode(room);
    if (room.meetKey && this.meets.get(room.meetKey) === room.id) this.meets.delete(room.meetKey);
    room.meetKey = null;
    this.rooms.delete(room.id);
  }

  /** Periodic cleanup of expired codes, stale peers and old rooms. */
  sweep(now = Date.now()): void {
    for (const room of this.rooms.values()) {
      if (room.code && room.codeExpiresAt <= now) {
        this.expireCode(room);
        if (room.peers.size < 2) {
          for (const p of room.peers.values()) p.conn?.send({ t: 'error', code: 'expired', message: 'O código expirou.' });
          this.deleteRoom(room);
          continue;
        }
      }
      for (const p of [...room.peers.values()]) {
        if (p.disconnectedAt !== null && now - p.disconnectedAt > this.opt.resumeGraceMs) {
          room.peers.delete(p.id);
          this.other(room, p.id)?.conn?.send({ t: 'peer-left', temporary: false });
        }
      }
      if (room.peers.size === 0 || now - room.createdAt > this.opt.maxRoomAgeMs) {
        for (const p of room.peers.values()) p.conn?.send({ t: 'error', code: 'invalid_session', message: 'Sessão encerrada.' });
        this.deleteRoom(room);
      }
    }
  }
}
