import type { ClientSignal, ServerSignal } from '@directlink/shared';
import { Emitter } from './emitter.ts';

export type SignalingState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'closed';

interface Events extends Record<string, unknown> {
  message: ServerSignal;
  state: SignalingState;
}

export interface ResumeInfo {
  roomId: string;
  peerId: string;
  token: string;
}

/**
 * WebSocket client for the signaling server, with keep-alive and automatic
 * reconnection. After a reconnect it re-attaches to its room using the secret
 * resume token issued by the server.
 */
export class SignalingClient extends Emitter<Events> {
  private ws: WebSocket | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private attempts = 0;
  private closedByUser = false;
  state: SignalingState = 'idle';
  resume: ResumeInfo | null = null;

  constructor(private readonly url: string) {
    super();
  }

  private setState(s: SignalingState) {
    if (this.state === s) return;
    this.state = s;
    this.emit('state', s);
  }

  connect(): Promise<void> {
    this.closedByUser = false;
    return new Promise((resolve, reject) => {
      this.setState(this.attempts ? 'reconnecting' : 'connecting');
      let settled = false;
      let ws: WebSocket;
      try {
        ws = new WebSocket(this.url);
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
        return;
      }
      this.ws = ws;
      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          ws.close();
          reject(new Error('Tempo esgotado ao conectar ao servidor de sinalização.'));
        }
        // A free-tier host (e.g. Render) sleeps when idle and takes up to ~1 min to wake.
      }, 75_000);
      ws.onopen = () => {
        clearTimeout(timeout);
        this.attempts = 0;
        this.setState('open');
        this.startPing();
        if (this.resume) this.send({ t: 'resume', ...this.resume });
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      ws.onmessage = (ev) => {
        if (typeof ev.data !== 'string') return;
        let msg: ServerSignal;
        try {
          msg = JSON.parse(ev.data) as ServerSignal;
        } catch {
          return;
        }
        if (msg.t === 'pong') return;
        if (msg.t === 'created' || msg.t === 'joined' || msg.t === 'waiting') this.resume = { roomId: msg.roomId, peerId: msg.peerId, token: msg.token };
        this.emit('message', msg);
      };
      ws.onerror = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(new Error('Não foi possível conectar ao servidor de sinalização.'));
        }
      };
      ws.onclose = () => {
        clearTimeout(timeout);
        this.stopPing();
        if (this.ws !== ws) return;
        this.ws = null;
        if (this.closedByUser) {
          this.setState('closed');
          return;
        }
        if (this.resume) this.scheduleReconnect();
        else this.setState('closed');
      };
    });
  }

  private scheduleReconnect() {
    this.setState('reconnecting');
    const delay = Math.min(15_000, 500 * 2 ** this.attempts++);
    this.retryTimer = setTimeout(() => {
      this.connect().catch(() => this.scheduleReconnect());
    }, delay);
  }

  /** Forces a reconnect attempt now (e.g. when the app returns to foreground). */
  poke() {
    if (this.closedByUser || this.state === 'open' || this.state === 'connecting') return;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.attempts = 0;
    this.connect().catch(() => this.scheduleReconnect());
  }

  private startPing() {
    this.stopPing();
    this.pingTimer = setInterval(() => this.send({ t: 'ping' }), 20_000);
  }
  private stopPing() {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  send(msg: ClientSignal): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  close(leave = true) {
    this.closedByUser = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (leave) this.send({ t: 'leave' });
    this.resume = null;
    this.stopPing();
    this.ws?.close();
    this.ws = null;
    this.setState('closed');
  }
}
