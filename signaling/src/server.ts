import { createServer, type IncomingMessage, type Server } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { parseClientSignal, type ServerSignal } from '@directlink/shared';
import type { ServerConfig } from './config.ts';
import { buildIceServers } from './ice.ts';
import { ManagedTurn } from './managedTurn.ts';
import { RateLimiter } from './rateLimit.ts';
import { RoomManager, type Conn } from './rooms.ts';

export interface SignalingServer {
  http: Server;
  rooms: RoomManager;
  listen(): Promise<number>;
  close(): Promise<void>;
}

interface SockConn extends Conn {
  ws: WebSocket;
  ip: string;
}

function clientIp(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const fwd = req.headers['x-forwarded-for'];
    const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim();
    if (first) return first;
  }
  return req.socket.remoteAddress ?? 'unknown';
}

export function createSignalingServer(cfg: ServerConfig, log: (...a: unknown[]) => void = console.log): SignalingServer {
  const turn = new ManagedTurn(cfg, log);
  turn.start();
  const staticTurn = cfg.turnUrls.length > 0 && !!(cfg.turnSecret || (cfg.turnUsername && cfg.turnCredential));
  const rooms = new RoomManager({
    codeLength: cfg.codeLength,
    codeTtlMs: cfg.codeTtlMs,
    resumeGraceMs: cfg.resumeGraceMs,
    maxRoomAgeMs: cfg.maxRoomAgeMs,
    maxRooms: cfg.maxRooms,
    iceServers: () => [...buildIceServers(cfg), ...turn.current],
  });
  const createLimiter = new RateLimiter(cfg.createLimit.max, cfg.createLimit.windowMs);
  // Remembered devices re-meet on every app launch / reconnection: generous but bounded.
  const meetLimiter = new RateLimiter(cfg.createLimit.max * 4, cfg.createLimit.windowMs);
  const joinFailLimiter = new RateLimiter(cfg.joinFailLimit.max, cfg.joinFailLimit.windowMs);
  const connsPerIp = new Map<string, number>();

  const http = createServer((req, res) => {
    const cors = { 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
    if (req.url === '/health' || req.url === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json', ...cors });
      // `relay` tells whether clients get a TURN relay (needed across most mobile networks); no secrets here.
      const relay = staticTurn ? 'static' : turn.provider ? (turn.current.length ? turn.provider : `${turn.provider} (pending)`) : 'none';
      res.end(JSON.stringify({ ok: true, rooms: rooms.size, relay }));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', ...cors });
    res.end('DirectLink signaling server. Connect with WebSocket. This server never stores files or messages.\n');
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024 });

  http.on('upgrade', (req, socket, head) => {
    const origin = req.headers.origin;
    if (cfg.allowedOrigins.length && (!origin || !cfg.allowedOrigins.includes(origin))) {
      log(`[directlink] rejected WebSocket from origin ${JSON.stringify(origin ?? null)} (not in ALLOWED_ORIGINS)`);
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    const ip = clientIp(req, cfg.trustProxy);
    const n = connsPerIp.get(ip) ?? 0;
    if (n >= cfg.maxConnectionsPerIp) {
      socket.write('HTTP/1.1 429 Too Many Requests\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (ws: WebSocket, req: IncomingMessage) => {
    const ip = clientIp(req, cfg.trustProxy);
    connsPerIp.set(ip, (connsPerIp.get(ip) ?? 0) + 1);
    const msgLimiter = new RateLimiter(cfg.messageLimit.max, cfg.messageLimit.windowMs);
    const conn: SockConn = {
      ws,
      ip,
      send(msg: ServerSignal) {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
      },
    };

    ws.on('message', (raw, isBinary) => {
      if (isBinary) return conn.send({ t: 'error', code: 'bad_request' });
      if (!msgLimiter.hit('m')) {
        conn.send({ t: 'error', code: 'rate_limited', retryAfter: msgLimiter.retryAfterSec('m') });
        ws.close(4029, 'rate limited');
        return;
      }
      const msg = parseClientSignal(raw.toString());
      if (!msg) return conn.send({ t: 'error', code: 'bad_request' });
      switch (msg.t) {
        case 'ping':
          return conn.send({ t: 'pong' });
        case 'create':
          if (!createLimiter.hit(ip)) return conn.send({ t: 'error', code: 'rate_limited', retryAfter: createLimiter.retryAfterSec(ip) });
          rooms.create(conn);
          return;
        case 'meet':
          if (!meetLimiter.hit(ip)) return conn.send({ t: 'error', code: 'rate_limited', retryAfter: meetLimiter.retryAfterSec(ip) });
          rooms.meet(conn, msg.key);
          return;
        case 'join': {
          if (joinFailLimiter.isLimited(ip)) {
            return conn.send({ t: 'error', code: 'rate_limited', retryAfter: joinFailLimiter.retryAfterSec(ip) });
          }
          const r = rooms.join(conn, msg.code);
          if (r !== 'ok') {
            joinFailLimiter.hit(ip);
            conn.send({ t: 'error', code: r });
          }
          return;
        }
        case 'resume':
          if (joinFailLimiter.isLimited(ip)) {
            return conn.send({ t: 'error', code: 'rate_limited', retryAfter: joinFailLimiter.retryAfterSec(ip) });
          }
          if (!rooms.resume(conn, msg.roomId, msg.peerId, msg.token)) {
            joinFailLimiter.hit(ip);
            conn.send({ t: 'error', code: 'invalid_session' });
          }
          return;
        case 'signal':
          if (!rooms.relay(conn, msg.data)) conn.send({ t: 'error', code: 'no_peer' });
          return;
        case 'leave':
          rooms.leave(conn);
          return;
      }
    });
    ws.on('close', () => {
      rooms.disconnected(conn);
      const left = (connsPerIp.get(ip) ?? 1) - 1;
      if (left <= 0) connsPerIp.delete(ip);
      else connsPerIp.set(ip, left);
    });
    ws.on('error', () => ws.terminate());
  });

  const timer = setInterval(() => {
    rooms.sweep();
    createLimiter.sweep();
    meetLimiter.sweep();
    joinFailLimiter.sweep();
    for (const ws of wss.clients) {
      const state = ws as WebSocket & { __alive?: boolean };
      if (state.__alive === false) {
        ws.terminate();
        continue;
      }
      state.__alive = false;
      ws.ping();
    }
  }, 15_000);
  timer.unref();
  wss.on('connection', (ws) => {
    const state = ws as WebSocket & { __alive?: boolean };
    state.__alive = true;
    ws.on('pong', () => (state.__alive = true));
  });

  return {
    http,
    rooms,
    listen: () =>
      new Promise((resolve) => {
        http.listen(cfg.port, cfg.host, () => {
          const addr = http.address();
          const port = typeof addr === 'object' && addr ? addr.port : cfg.port;
          log(`[directlink] signaling listening on ${cfg.host}:${port}`);
          resolve(port);
        });
      }),
    close: () =>
      new Promise((resolve) => {
        clearInterval(timer);
        turn.stop();
        for (const ws of wss.clients) ws.terminate();
        wss.close();
        http.close(() => resolve());
      }),
  };
}
