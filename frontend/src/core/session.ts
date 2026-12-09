/**
 * Session orchestrator: signaling + WebRTC link + peer authentication +
 * transfer engine + reconnection. One Session = one pairing between two devices.
 */
import { DEFAULTS, PROTOCOL_VERSION, buildInviteFragment, parsePeerMessage, type IceServerConfig, type PeerMessage, type Platform, type ServerSignal, type SignalErrorCode } from '@directlink/shared';
import { Emitter } from './emitter.ts';
import { SignalingClient, type SignalingState } from './signaling.ts';
import { PeerLink, generateCertificate, type Route } from './peer.ts';
import { checkProof, computeSas, makeProof, newInviteSecret, type Role } from './auth.ts';
import { TransferManager, isFinal, type Channel, type OutgoingItem, type Transfer } from './transfer.ts';
import { recordTransfer } from './history.ts';
import { deviceId, getPeer, meetKey, newPairSecret, savePeer, secretTag, touchPeer, type KnownPeer } from './devices.ts';
import { detectPlatform, type Capabilities } from './platform.ts';
import { clampChunk, effectiveSignalingUrl, defaultSignalingUrl, parseExtraIce, type Settings } from './settings.ts';
import { callNative, isNativeApp, onNative, haptic } from '../native/bridge.ts';
import { appInBackground, showNotification } from './notify.ts';
import { browserStorageRoom } from './files.ts';
import { formatBytes } from './format.ts';

export type ConnState = 'idle' | 'connecting-server' | 'waiting-peer' | 'connecting' | 'connected' | 'reconnecting' | 'closed' | 'error';

export interface PeerInfo {
  name: string;
  platform: Platform;
  verification: 'verified' | 'unverified' | 'failed';
  sas: { emoji: string[]; digits: string } | null;
  /** The other installation's stable id (absent on old versions). */
  device?: string;
}

export interface SessionSnapshot {
  conn: ConnState;
  role: Role | null;
  signaling: SignalingState;
  code?: string;
  codeExpiresAt?: number;
  inviteUrl?: string;
  error?: string;
  errorCode?: SignalErrorCode | 'auth_failed' | 'lost' | 'server' | 'unreachable';
  /** The signaling server is taking long to answer (probably waking up). */
  serverSlow?: boolean;
  peer?: PeerInfo;
  /** Remembered device this session is waiting for / reconnecting to (no code). */
  meeting?: { device: string; name: string };
  route: Route;
  transfers: Transfer[];
}

interface Events extends Record<string, unknown> {
  change: SessionSnapshot;
  request: Transfer;
  finished: Transfer;
}

const ERRORS: Partial<Record<SignalErrorCode, string>> = {
  not_found: 'Código não encontrado ou já utilizado.',
  expired: 'O código expirou. Gere um novo.',
  full: 'Esta sessão já tem dois dispositivos.',
  rate_limited: 'Muitas tentativas. Aguarde um pouco e tente novamente.',
  server_busy: 'Servidor ocupado. Tente novamente em instantes.',
  invalid_session: 'Sessão encerrada no servidor.',
};

const RECONNECT_GIVE_UP_MS = 3 * 60 * 1000;

export function publicAppUrl(): string {
  const fromEnv = (import.meta.env as Record<string, string | undefined>).VITE_PUBLIC_URL;
  if (fromEnv) return fromEnv.replace(/#.*$/, '');
  if (typeof location !== 'undefined' && /^https?:$/.test(location.protocol)) return `${location.origin}${location.pathname}`;
  return 'directlink://';
}

export class Session extends Emitter<Events> {
  private signaling: SignalingClient | null = null;
  private link: PeerLink | null = null;
  private gen = 0;
  private cert: RTCCertificate | null = null;
  private certReady: Promise<void>;
  private ice: IceServerConfig[] = [];
  private secret: string | null = null;
  private role: Role | null = null;
  readonly transfers: TransferManager;
  private snap: SessionSnapshot;
  private emitTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private disconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  private routeTimer: ReturnType<typeof setInterval> | null = null;
  private lostSince: number | null = null;
  private restartAttempts = 0;
  private lastSeen = 0;
  private disposed = false;
  private wakeLock: { release(): Promise<void> } | null = null;
  private awake = false;
  private linger = false;
  /** The current pairing produced an open DataChannel at least once. */
  private everOpened = false;
  private firstTries = 0;
  private firstTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubs: (() => void)[] = [];
  /** Remembered device this session belongs to (reconnects to it automatically). */
  private meetTarget: KnownPeer | null = null;
  /** False after the user disconnects on purpose (until they reconnect or reopen the app). */
  private autoMeet = true;
  private meetTimer: ReturnType<typeof setTimeout> | null = null;
  private meetWatchdog: ReturnType<typeof setTimeout> | null = null;
  private meetSeq = 0;
  private peerDevice: string | null = null;
  private peerTag: string | null | undefined = undefined;
  private pendingSecret: string | null = null;
  /** The server told us the other device left the room (its app closed or lost signaling). */
  private peerAway = false;

  constructor(
    private settings: Settings,
    private readonly caps: Capabilities,
  ) {
    super();
    this.transfers = new TransferManager({
      chunkSize: clampChunk(settings.chunkSize),
      sink: caps.native ? 'native' : caps.opfsWritable ? 'opfs' : 'memory',
    });
    this.snap = { conn: 'idle', role: null, signaling: 'idle', route: 'unknown', transfers: [] };
    this.certReady = generateCertificate().then((c) => {
      this.cert = c;
    });
    this.transfers.on('update', () => this.changed(false));
    this.transfers.on('request', (t) => {
      haptic('medium');
      this.emit('request', t);
      if (this.settings.autoAccept) void this.autoAccept(t);
      this.notifyIncoming(t);
    });
    this.transfers.on('finished', (t) => {
      recordTransfer(t, this.snap.peer?.name ?? 'Dispositivo', this.peerDevice ?? undefined);
      if (t.status === 'completed') haptic('success');
      if (t.status === 'completed' && t.direction === 'in' && t.items.some((i) => i.meta.kind === 'file')) this.notifyIncoming(t, true);
      else if (t.status === 'failed') haptic('error');
      this.emit('finished', t);
      this.updateAwake();
    });

    const onVisible = () => {
      if (document.visibilityState === 'visible') this.onForeground();
    };
    document.addEventListener('visibilitychange', onVisible);
    this.unsubs.push(() => document.removeEventListener('visibilitychange', onVisible));
    if (isNativeApp()) {
      this.unsubs.push(
        onNative('app.state', ({ state }) => {
          if (state === 'active') this.onForeground();
        }),
      );
    }
  }

  get snapshot(): SessionSnapshot {
    return this.snap;
  }

  updateSettings(s: Settings) {
    this.settings = s;
    this.transfers.opts.chunkSize = clampChunk(s.chunkSize);
  }

  // -------------------------------------------------------------------------
  // State

  /** Recent connection events (no payloads), kept in memory for diagnostics. */
  readonly trace: string[] = [];
  private seenKinds = new Set<string>();
  private note(ev: string) {
    this.trace.push(`${(performance.now() / 1000).toFixed(3)} ${ev}`);
    if (this.trace.length > 80) this.trace.shift();
  }

  private set(patch: Partial<SessionSnapshot>) {
    if (patch.conn && patch.conn !== this.snap.conn) this.note(`conn ${this.snap.conn}→${patch.conn}`);
    this.snap = { ...this.snap, ...patch };
    this.changed(true);
  }

  private changed(immediate: boolean) {
    if (this.disposed) return;
    const flush = () => {
      this.emitTimer = null;
      this.snap = { ...this.snap, transfers: [...this.transfers.transfers.values()].map((t) => ({ ...t, items: t.items.map((i) => ({ ...i })) })).reverse() };
      this.emit('change', this.snap);
      this.updateAwake();
    };
    if (immediate) {
      if (this.emitTimer) clearTimeout(this.emitTimer);
      flush();
    } else if (!this.emitTimer) this.emitTimer = setTimeout(flush, 120);
  }

  // -------------------------------------------------------------------------
  // Pairing

  private async openSignaling(): Promise<SignalingClient> {
    this.signaling?.close();
    const url = effectiveSignalingUrl(this.settings);
    const sig = new SignalingClient(url);
    this.signaling = sig;
    sig.on('state', (s) => {
      if (sig !== this.signaling) return;
      this.set({ signaling: s });
    });
    sig.on('message', (m) => {
      if (sig !== this.signaling) return;
      void this.onServer(m);
    });
    this.set({ conn: 'connecting-server', error: undefined, errorCode: undefined, serverSlow: false });
    const slow = setTimeout(() => {
      if (sig === this.signaling && this.snap.signaling !== 'open') this.set({ serverSlow: true });
    }, 4000);
    try {
      await sig.connect();
    } finally {
      clearTimeout(slow);
      if (this.snap.serverSlow) this.set({ serverSlow: false });
    }
    return sig;
  }

  /** Creates a room and waits for the other device (shows QR / code). */
  async host(): Promise<void> {
    this.resetPeer();
    this.role = 'host';
    this.secret = newInviteSecret();
    this.meetTarget = null;
    this.set({ role: 'host', code: undefined, inviteUrl: undefined, peer: undefined, meeting: undefined });
    try {
      const sig = await this.openSignaling();
      sig.send({ t: 'create' });
    } catch (e) {
      this.fail('server', (e as Error).message);
    }
  }

  /** Joins a room by numeric code (secret present when coming from QR/link). */
  async join(code: string, secret?: string): Promise<void> {
    this.resetPeer();
    this.role = 'guest';
    this.secret = secret ?? null;
    this.meetTarget = null;
    this.set({ role: 'guest', code, inviteUrl: undefined, peer: undefined, meeting: undefined });
    try {
      const sig = await this.openSignaling();
      sig.send({ t: 'join', code });
    } catch (e) {
      this.fail('server', (e as Error).message);
    }
  }

  /**
   * Waits for / connects to a remembered device: both sides call this and the
   * server pairs them by a key derived from their shared secret. The secret
   * also authenticates the connection (like an invite link).
   */
  async meet(peer: KnownPeer): Promise<void> {
    if (this.disposed) return;
    this.autoMeet = true;
    if (this.meetTimer) clearTimeout(this.meetTimer);
    this.meetTimer = null;
    this.resetPeer();
    this.role = null;
    this.secret = peer.secret;
    this.meetTarget = peer;
    this.set({ role: null, code: undefined, inviteUrl: undefined, peer: undefined, meeting: { device: peer.device, name: peer.name }, route: 'unknown' });
    this.note(`meet ${peer.device.slice(0, 6)}`);
    const seq = ++this.meetSeq;
    try {
      const sig = await this.openSignaling();
      if (seq !== this.meetSeq) return;
      sig.send({ t: 'meet', key: meetKey(peer.secret) });
    } catch (e) {
      if (seq !== this.meetSeq) return; // superseded by a newer attempt
      this.fail('server', (e as Error).message);
      this.scheduleMeet(15_000);
    }
  }

  /** Device this session is bound to, if it is a remembered one. */
  get rememberedDevice(): string | null {
    return this.meetTarget?.device ?? null;
  }

  /** Re-enters the rendezvous for the remembered device, if any. Returns true if it will. */
  private fallbackToMeet(delayMs = 400): boolean {
    const target = this.meetTarget ? (getPeer(this.meetTarget.device) ?? null) : null;
    if (!target || !this.autoMeet || this.disposed) return false;
    this.meetTarget = target;
    this.scheduleMeet(delayMs);
    return true;
  }

  private scheduleMeet(delayMs: number) {
    if (this.meetTimer) clearTimeout(this.meetTimer);
    this.meetTimer = setTimeout(() => {
      this.meetTimer = null;
      const target = this.meetTarget;
      // The data channel can still read "open" for a while after the path died:
      // trust the session state instead.
      if (target && this.autoMeet && this.snap.conn !== 'connected') void this.meet(target);
    }, delayMs);
  }

  /** If a remembered-device connection does not come up, start the rendezvous over. */
  private armMeetWatchdog() {
    if (!this.meetTarget) return;
    if (this.meetWatchdog) clearTimeout(this.meetWatchdog);
    this.meetWatchdog = setTimeout(() => {
      this.meetWatchdog = null;
      if (this.snap.conn !== 'connected') this.fallbackToMeet(0);
    }, 20_000);
  }

  private inviteUrl(code: string): string {
    const base = publicAppUrl();
    const custom = this.settings.signalingUrl.trim();
    const sigParam = custom && custom !== defaultSignalingUrl() ? `?s=${encodeURIComponent(custom)}` : '';
    if (base.startsWith('directlink://')) return `directlink://join/${code}.${this.secret}${sigParam}`;
    return `${base}${buildInviteFragment(code, this.secret!)}${sigParam}`;
  }

  private async onServer(m: ServerSignal) {
    if (m.t !== 'signal') this.note(`server ${m.t}`);
    switch (m.t) {
      case 'created':
        this.ice = [...m.ice, ...parseExtraIce(this.settings)];
        this.set({ conn: 'waiting-peer', code: m.code, codeExpiresAt: m.expiresAt, inviteUrl: this.inviteUrl(m.code) });
        return;
      case 'waiting':
        this.ice = [...m.ice, ...parseExtraIce(this.settings)];
        this.role = 'host';
        this.set({ conn: 'waiting-peer', role: 'host' });
        return;
      case 'joined':
        this.ice = [...m.ice, ...parseExtraIce(this.settings)];
        this.role = 'guest';
        this.set({ conn: 'connecting', role: 'guest' });
        this.armMeetWatchdog();
        await this.createLink();
        return;
      case 'resumed':
        this.peerAway = !m.peerPresent;
        if (m.ice.length) this.ice = [...m.ice, ...parseExtraIce(this.settings)];
        if (m.peerPresent && !this.link?.isOpen) this.recover();
        return;
      case 'peer-joined':
        this.peerAway = false;
        haptic('light');
        this.set({ conn: 'connecting' });
        this.armMeetWatchdog();
        await this.createLink();
        return;
      case 'peer-resumed':
        this.peerAway = false;
        if (!this.link?.isOpen) this.recover();
        return;
      case 'peer-left':
        this.peerAway = true;
        if (this.link?.isOpen) {
          // The P2P path may still be alive (only the other's signaling dropped) or
          // already dead (its app was closed). Probe now instead of waiting for ICE.
          if (this.meetTarget) this.probePeer();
          return;
        }
        // A remembered device that went away (app closed, iOS suspended it…):
        // wait for it again right away instead of holding a dead room.
        if (this.fallbackToMeet()) return;
        if (!m.temporary) this.close('O outro dispositivo saiu da sessão.');
        return;
      case 'signal':
        return this.onSignal(m.data);
      case 'error':
        if (m.code === 'no_peer') return; // peer temporarily offline; signals will be re-sent
        if (this.meetTarget && !this.link?.isOpen && this.autoMeet) {
          // Rendezvous problems are retried quietly (rate limit, server restart, expired room).
          this.scheduleMeet(m.code === 'rate_limited' ? Math.max(5, m.retryAfter ?? 30) * 1000 : 3000);
          return;
        }
        if (this.snap.conn === 'connected' && m.code !== 'invalid_session') return;
        if (m.code === 'invalid_session' && this.link?.isOpen) return; // P2P still alive
        this.fail(m.code, ERRORS[m.code] ?? m.message ?? 'Erro no servidor de sinalização.');
        return;
      default:
        return;
    }
  }

  private async onSignal(data: Extract<ServerSignal, { t: 'signal' }>['data']) {
    if (data.kind === 'restart-request') {
      if (this.role === 'host') this.recover(true);
      return;
    }
    if (this.role === 'guest' && data.kind === 'description' && data.description.type === 'offer' && (!this.link || data.gen > this.link.gen)) {
      await this.createLink(data.gen);
    }
    if (!this.link || data.gen !== this.link.gen) return;
    try {
      await this.link.handleSignal(data);
    } catch (e) {
      console.warn('[session] signal handling failed', e);
    }
  }

  // -------------------------------------------------------------------------
  // WebRTC link

  private async createLink(gen?: number) {
    await this.certReady;
    if (this.disposed) return;
    const isHost = this.role === 'host';
    if (gen !== undefined) this.gen = gen;
    else if (this.link) this.gen++;
    const old = this.link;
    const link = new PeerLink(this.gen, isHost, this.ice, this.cert, DEFAULTS.bufferLow);
    this.note(`createLink g${this.gen} ${isHost ? 'host' : 'guest'}`);
    this.link = link;
    old?.close();
    this.detachChannel();

    link.on('signal', (data) => {
      if (link === this.link) this.signaling?.send({ t: 'signal', data });
    });
    link.on('state', (s) => {
      this.note(`link g${link.gen} ${s}${link === this.link ? '' : ' (stale)'}`);
      if (link !== this.link) return;
      if (s === 'open') this.onLinkOpen(link);
      else if (s === 'disconnected') {
        if (this.disconnectTimer) clearTimeout(this.disconnectTimer);
        this.disconnectTimer = setTimeout(() => {
          if (link === this.link && link.state === 'disconnected') this.onLinkLost();
        }, 4000);
      } else if (s === 'failed' && !this.everOpened) this.onFirstConnectFailed();
      else if (s === 'failed' || s === 'closed') this.onLinkLost();
    });
    if (!this.everOpened) this.armFirstConnect(link);
    link.on('message', (d) => {
      if (link !== this.link) return;
      this.lastSeen = Date.now();
      if (typeof d === 'string') {
        const msg = parsePeerMessage(d);
        const kind = msg ? msg.type : 'invalid';
        if (!this.seenKinds.has(kind)) {
          this.seenKinds.add(kind);
          this.note(`peer first ${kind}`);
        }
        if (msg) this.onPeerMessage(msg);
      } else if (this.peerHelloChannel === link.channel) this.transfers.handleBinary(d);
      else if (this.early.length < 512) this.early.push(d);
    });
    link.on('buffered-low', () => this.transfers.wake());
    if (isHost) await link.start();
  }

  /** DataChannel currently attached to the transfer engine (null when detached). */
  private attachedChannel: RTCDataChannel | null = null;
  /** Channel on which the peer's hello has been received. */
  private peerHelloChannel: RTCDataChannel | null = null;
  private helloTimer: ReturnType<typeof setInterval> | null = null;
  /** Transfer traffic that arrived before our side of the handshake completed. */
  private early: (PeerMessage | ArrayBuffer)[] = [];

  private onLinkOpen(link: PeerLink) {
    this.everOpened = true;
    if (this.firstTimer) clearTimeout(this.firstTimer);
    if (link.channel && link.channel === this.attachedChannel) {
      // ICE recovered on its own; SCTP never broke, nothing to resume.
      if (this.snap.conn === 'reconnecting') this.set({ conn: 'connected' });
      return;
    }
    this.note(`attach g${link.gen}`);
    this.attachedChannel = link.channel;
    this.lostSince = null;
    this.restartAttempts = 0;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.lastSeen = Date.now();
    // The very first message on a fresh channel can occasionally be lost on the
    // side that created it (observed in Chromium), so the handshake is retried
    // until the peer's hello arrives, and transfers only start once both hellos
    // have been seen on this channel (resume requests included).
    this.sendHello(link);
    if (this.helloTimer) clearInterval(this.helloTimer);
    let tries = 0;
    this.helloTimer = setInterval(() => {
      if (link !== this.link || this.peerHelloChannel === link.channel || ++tries > 20) {
        if (this.helloTimer) clearInterval(this.helloTimer);
        this.helloTimer = null;
        return;
      }
      this.sendHello(link);
    }, 1000);
    this.startKeepalive();
    void this.refreshRoute();
  }

  /** Both hellos exchanged on this channel: hand it to the transfer engine. */
  private bindTransfers(link: PeerLink) {
    this.peerHelloChannel = link.channel;
    if (this.helloTimer) clearInterval(this.helloTimer);
    this.helloTimer = null;
    const ch: Channel = {
      send: (d) => link.send(d),
      get bufferedAmount() {
        return link.bufferedAmount;
      },
      get isOpen() {
        return link.isOpen;
      },
    };
    this.transfers.channelMaxMessage = link.maxMessageSize;
    this.transfers.setChannel(ch);
    for (const m of this.early.splice(0)) {
      if (m instanceof ArrayBuffer) this.transfers.handleBinary(m);
      else this.onPeerMessage(m);
    }
  }

  private detachChannel() {
    this.early.length = 0;
    this.attachedChannel = null;
    this.peerHelloChannel = null;
    if (this.helloTimer) clearInterval(this.helloTimer);
    this.helloTimer = null;
    this.transfers.setChannel(null);
  }

  private sendHello(link: PeerLink) {
    const own = link.localFingerprint();
    const peer = link.remoteFingerprint();
    const proof = this.secret && own && peer ? makeProof(this.secret, this.role!, own, peer) : undefined;
    const hello: PeerMessage = {
      type: 'hello',
      proto: PROTOCOL_VERSION,
      name: this.settings.deviceName.slice(0, 64) || 'Dispositivo',
      platform: detectPlatform(),
      proof,
      maxChunk: DEFAULTS.maxChunkSize,
      device: deviceId(),
    };
    const ok = link.send(JSON.stringify(hello));
    this.note(`hello sent g${link.gen} ${ok ? 'ok' : `FAILED (channel ${link.channel?.readyState})`}`);
  }

  private onPeerMessage(msg: PeerMessage) {
    switch (msg.type) {
      case 'hello': {
        const link = this.link!;
        const own = link.localFingerprint();
        const peerFp = link.remoteFingerprint();
        const peerRole: Role = this.role === 'host' ? 'guest' : 'host';
        let verification: PeerInfo['verification'] = 'unverified';
        if (this.secret && msg.proof && own && peerFp) {
          verification = checkProof(this.secret, peerRole, peerFp, own, msg.proof) ? 'verified' : 'failed';
        }
        const sas = own && peerFp ? computeSas(own, peerFp) : null;
        this.transfers.peerMaxChunk = msg.maxChunk || DEFAULTS.chunkSize;
        if (verification === 'failed') {
          this.set({ peer: { name: msg.name, platform: msg.platform, verification, sas } });
          this.fail('auth_failed', 'Falha na verificação de segurança: a conexão pode estar sendo interceptada. Conexão encerrada.');
          this.link?.close();
          return;
        }
        if (this.peerHelloChannel === link.channel) {
          // Peer is still retrying: it has not received our hello yet.
          this.sendHello(link);
          return;
        }
        this.bindTransfers(link);
        if (this.meetWatchdog) clearTimeout(this.meetWatchdog);
        this.meetWatchdog = null;
        const name = msg.name || 'Dispositivo';
        this.peerDevice = msg.device ?? null;
        if (this.peerDevice) touchPeer(this.peerDevice, { name, platform: msg.platform, lastSeen: Date.now() });
        if (this.snap.conn !== 'connected') haptic('success');
        this.set({ conn: 'connected', error: undefined, errorCode: undefined, meeting: undefined, peer: { name, platform: msg.platform, verification, sas, device: this.peerDevice ?? undefined } });
        // Remember this device (or confirm we already share a secret).
        if (this.peerDevice && this.peerDevice !== deviceId()) {
          const mine = getPeer(this.peerDevice);
          link.send(JSON.stringify({ type: 'remember-sync', tag: mine ? secretTag(mine.secret) : null } satisfies PeerMessage));
          this.mySyncSent = true;
          if (this.peerTag !== undefined) this.resolveRemember();
        }
        return;
      }
      case 'ping':
        this.link?.send(JSON.stringify({ type: 'pong', ts: msg.ts } satisfies PeerMessage));
        return;
      case 'pong':
        return;
      case 'bye':
        this.close('O outro dispositivo encerrou a conexão.');
        this.fallbackToMeet(1000); // quietly wait until it comes back
        return;
      case 'remember-sync':
      case 'remember':
      case 'remember-ok':
        if (!this.link || this.peerHelloChannel !== this.link.channel) {
          if (this.early.length < 512) this.early.push(msg);
          return;
        }
        this.onRemember(msg);
        return;
      default:
        if (this.link && this.peerHelloChannel === this.link.channel) this.transfers.handleMessage(msg);
        else if (this.early.length < 512) this.early.push(msg); // peer bound first; replay once our handshake completes
    }
  }

  private mySyncSent = false;
  private probeTimer: ReturnType<typeof setTimeout> | null = null;

  /** Ping the peer; no traffic within 3 s means the link is gone. */
  private probePeer() {
    const link = this.link;
    if (!link?.isOpen || this.probeTimer) return;
    const sentAt = Date.now();
    link.send(JSON.stringify({ type: 'ping', ts: sentAt } satisfies PeerMessage));
    this.probeTimer = setTimeout(() => {
      this.probeTimer = null;
      if (link === this.link && this.lastSeen < sentAt && this.snap.conn === 'connected') {
        this.note('probe: no answer');
        this.onLinkLost();
      }
    }, 3000);
  }

  private onRemember(msg: Extract<PeerMessage, { type: 'remember-sync' | 'remember' | 'remember-ok' }>) {
    const dev = this.peerDevice;
    const peer = this.snap.peer;
    if (!dev || !peer) return;
    if (msg.type === 'remember-sync') {
      this.peerTag = msg.tag;
      if (this.mySyncSent) this.resolveRemember();
      return;
    }
    if (msg.type === 'remember') {
      // The other side generated a new pairing secret for us: keep it and confirm.
      const rec: KnownPeer = { device: dev, name: peer.name, platform: peer.platform, secret: msg.secret, pairedAt: Date.now(), lastSeen: Date.now() };
      savePeer(rec);
      this.meetTarget = rec;
      this.note('remembered (received)');
      this.link?.send(JSON.stringify({ type: 'remember-ok', tag: secretTag(msg.secret) } satisfies PeerMessage));
      return;
    }
    if (this.pendingSecret && msg.tag === secretTag(this.pendingSecret)) {
      const rec: KnownPeer = { device: dev, name: peer.name, platform: peer.platform, secret: this.pendingSecret, pairedAt: Date.now(), lastSeen: Date.now() };
      this.pendingSecret = null;
      savePeer(rec);
      this.meetTarget = rec;
      this.note('remembered (generated)');
    }
  }

  /** Both tags known: keep the shared secret, or (one side only) issue a new one. */
  private resolveRemember() {
    const dev = this.peerDevice;
    if (!dev || this.peerTag === undefined) return;
    const mine = getPeer(dev);
    const myTag = mine ? secretTag(mine.secret) : null;
    if (mine && myTag === this.peerTag) {
      this.meetTarget = mine;
      return;
    }
    // Exactly one side (the smaller device id) generates, so they never race.
    if (deviceId() < dev && !this.pendingSecret) {
      this.pendingSecret = newPairSecret();
      this.link?.send(JSON.stringify({ type: 'remember', secret: this.pendingSecret } satisfies PeerMessage));
    }
  }

  private startKeepalive() {
    if (this.keepaliveTimer) clearInterval(this.keepaliveTimer);
    this.keepaliveTimer = setInterval(() => {
      const link = this.link;
      if (!link?.isOpen) return;
      link.send(JSON.stringify({ type: 'ping', ts: Date.now() } satisfies PeerMessage));
      // No traffic at all for 20 s while "open" = the path is dead (e.g. iOS suspended the peer).
      if (Date.now() - this.lastSeen > 20_000) this.onLinkLost();
    }, 5000);
    if (this.routeTimer) clearInterval(this.routeTimer);
    this.routeTimer = setInterval(() => void this.refreshRoute(), 10_000);
  }

  private get hasRelay(): boolean {
    return this.ice.some((sv) => (Array.isArray(sv.urls) ? sv.urls : [sv.urls]).some((u) => /^turns?:/i.test(u)));
  }

  /** First connection of a pairing: give ICE (incl. TURN over TCP/TLS) a bounded time. */
  private armFirstConnect(link: PeerLink) {
    if (this.firstTimer) clearTimeout(this.firstTimer);
    this.firstTimer = setTimeout(() => {
      if (link === this.link && !this.everOpened && !link.isOpen) this.onFirstConnectFailed();
    }, this.hasRelay ? 30_000 : 20_000);
  }

  /** The devices never managed to connect: retry once with a fresh PeerConnection, then explain. */
  private onFirstConnectFailed() {
    if (this.disposed || this.everOpened || this.snap.conn === 'error' || this.snap.conn === 'closed') return;
    this.firstTries++;
    this.note(`first connect failed (try ${this.firstTries}, relay ${this.hasRelay})`);
    if (this.firstTries < 2) {
      // The host drives the retry; the guest follows the new offer.
      if (this.role === 'host') void this.createLink();
      return;
    }
    if (this.firstTimer) clearTimeout(this.firstTimer);
    this.link?.close();
    this.fail(
      'unreachable',
      this.hasRelay
        ? 'Não foi possível conectar os aparelhos, nem pelo servidor de retransmissão. Confira se os dois estão com internet e tente de novo.'
        : 'Os aparelhos estão em redes que bloqueiam a conexão direta (comum no 4G/5G). Para funcionar entre redes diferentes, o servidor precisa de um retransmissor TURN configurado.',
    );
  }

  private async refreshRoute() {
    const r = (await this.link?.route()) ?? 'unknown';
    if (r !== this.snap.route) this.set({ route: r });
  }

  private onLinkLost() {
    if (this.disposed || this.snap.conn === 'closed' || this.snap.conn === 'error') return;
    this.detachChannel();
    if (this.lostSince === null) this.lostSince = Date.now();
    this.set({ conn: 'reconnecting' });
    // The other app already left the room: meet it again instead of waiting here.
    if (this.peerAway && this.fallbackToMeet(0)) return;
    this.recover();
  }

  /**
   * Recovery strategy:
   *  host  : ICE restart on the same PeerConnection; if that does not work within
   *          8 s, rebuild the PeerConnection (new generation).
   *  guest : asks the host (via signaling) to restart.
   */
  private recover(fromPeerRequest = false) {
    if (this.disposed) return;
    // Remembered device: after a short in-room attempt, the rendezvous is the
    // more reliable path (works even if the other app was restarted).
    if (this.meetTarget && this.lostSince !== null && Date.now() - this.lostSince > 15_000 && this.fallbackToMeet(0)) return;
    if (this.lostSince !== null && Date.now() - this.lostSince > RECONNECT_GIVE_UP_MS) {
      if (this.fallbackToMeet(0)) return;
      this.fail('lost', 'Não foi possível restabelecer a conexão.');
      return;
    }
    this.signaling?.poke();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.role === 'host') {
      if (this.link && this.restartAttempts === 0 && !fromPeerRequest && this.link.state !== 'closed') {
        this.restartAttempts++;
        void this.link.restartIce();
      } else {
        this.restartAttempts++;
        void this.createLink();
      }
    } else {
      this.signaling?.send({ t: 'signal', data: { kind: 'restart-request' } });
    }
    this.reconnectTimer = setTimeout(() => {
      if (!this.link?.isOpen && this.snap.conn === 'reconnecting') this.recover();
    }, 8000);
  }

  private onForeground() {
    if (this.disposed) return;
    const c = this.snap.conn;
    if (this.meetTarget && this.autoMeet && (c === 'closed' || c === 'error' || (!this.role && c === 'idle'))) {
      this.fallbackToMeet(0);
      return;
    }
    if (!this.role) return;
    this.signaling?.poke();
    if (this.snap.conn === 'connected' && this.link?.isOpen) {
      this.lastSeen = Math.max(this.lastSeen, Date.now() - 15_000);
      return;
    }
    if (this.snap.conn === 'connected' || this.snap.conn === 'reconnecting') this.onLinkLost();
  }

  /** Accepts an offer without asking, unless the browser clearly has no room for it. */
  private async autoAccept(t: Transfer) {
    const hasFiles = t.items.some((i) => i.meta.kind === 'file');
    if (hasFiles && !this.caps.native) {
      const room = await browserStorageRoom().catch(() => null);
      if (room !== null && room < t.totalBytes) return; // leave it for the user, with the storage warning
    }
    if (t.status === 'request') this.transfers.accept(t.tid);
  }

  private notifyIncoming(t: Transfer, done = false) {
    if (!this.settings.notify || !appInBackground()) return;
    const who = this.snap.peer?.name ?? 'DirectLink';
    const files = t.items.filter((i) => i.meta.kind === 'file');
    let body: string;
    if (done) {
      const first = files[0]?.meta;
      body = files.length === 1 && first?.kind === 'file' ? `Recebido: ${first.name}` : `${files.length} arquivos recebidos`;
    } else if (!files.length) {
      const m = t.items[0]?.meta;
      body = m?.kind === 'text' ? m.preview + (m.length > m.preview.length ? '…' : '') : 'Nova mensagem';
    } else {
      const one = files.length === 1 ? files[0]?.meta : undefined;
      body = `Enviando ${one?.kind === 'file' ? one.name : `${files.length} arquivos`} (${formatBytes(t.totalBytes)})`;
      if (!this.settings.autoAccept) body = `Quer enviar ${body.slice(9)} — abra para aceitar`;
    }
    void showNotification(who, body, t.tid);
  }

  // -------------------------------------------------------------------------
  // Transfers API

  send(items: OutgoingItem[]): string {
    const tid = this.transfers.send(items);
    haptic('light');
    return tid;
  }
  accept(tid: string) {
    this.transfers.accept(tid);
  }
  reject(tid: string) {
    this.transfers.reject(tid);
  }
  pause(tid: string) {
    this.transfers.pause(tid);
  }
  resume(tid: string) {
    this.transfers.resume(tid);
  }
  cancel(tid: string) {
    this.transfers.cancel(tid);
  }

  private updateAwake() {
    // Native app: keep the connection for the ~30 s iOS grants after leaving the app,
    // so messages arriving right after switching away still land (and notify).
    const linger = isNativeApp() && this.settings.notify && this.snap.conn === 'connected';
    if (linger !== this.linger) {
      this.linger = linger;
      callNative('app.stayConnected', { on: linger }).catch(() => {});
    }
    const busy = [...this.transfers.transfers.values()].some((t) => !isFinal(t.status) && t.status !== 'request' && t.status !== 'awaiting');
    if (busy === this.awake || !this.settings.keepAwake) return;
    this.awake = busy;
    if (isNativeApp()) {
      callNative('app.keepAwake', { on: busy }).catch(() => {});
      return;
    }
    const nav = navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } };
    if (busy && nav.wakeLock) {
      nav.wakeLock
        .request('screen')
        .then((l) => (this.wakeLock = l))
        .catch(() => {});
    } else if (!busy && this.wakeLock) {
      void this.wakeLock.release().catch(() => {});
      this.wakeLock = null;
    }
  }

  // -------------------------------------------------------------------------
  // Teardown

  private resetPeer() {
    // Detach first: closing the old link must not be taken for a lost connection.
    const old = this.link;
    this.link = null;
    old?.close();
    this.detachChannel();
    this.everOpened = false;
    this.firstTries = 0;
    if (this.firstTimer) clearTimeout(this.firstTimer);
    this.firstTimer = null;
    this.gen = 0;
    this.lostSince = null;
    this.restartAttempts = 0;
    for (const t of [this.reconnectTimer, this.disconnectTimer]) if (t) clearTimeout(t);
    if (this.keepaliveTimer) clearInterval(this.keepaliveTimer);
    if (this.routeTimer) clearInterval(this.routeTimer);
    if (this.meetWatchdog) clearTimeout(this.meetWatchdog);
    this.meetWatchdog = null;
    this.peerDevice = null;
    this.peerTag = undefined;
    this.pendingSecret = null;
    this.mySyncSent = false;
    this.peerAway = false;
    this.signaling?.close();
    this.signaling = null;
  }

  private fail(code: SessionSnapshot['errorCode'], message: string) {
    this.set({ conn: 'error', error: message, errorCode: code });
  }

  private close(message?: string) {
    this.link?.close();
    this.transfers.setChannel(null);
    this.signaling?.close();
    this.set({ conn: 'closed', error: message });
  }

  /** User-initiated end of the session. */
  leave() {
    this.autoMeet = false; // the user disconnected on purpose
    if (this.meetTimer) clearTimeout(this.meetTimer);
    this.meetTimer = null;
    this.link?.send(JSON.stringify({ type: 'bye' } satisfies PeerMessage));
    for (const t of this.transfers.transfers.values()) if (!isFinal(t.status)) this.transfers.cancel(t.tid);
    this.resetPeer();
    this.role = null;
    this.set({ conn: 'idle', role: null, code: undefined, inviteUrl: undefined, peer: undefined, meeting: undefined, error: undefined, errorCode: undefined, route: 'unknown' });
  }

  dispose() {
    this.leave();
    this.disposed = true;
    this.transfers.dispose();
    for (const u of this.unsubs) u();
    if (this.awake) {
      this.awake = false;
      if (isNativeApp()) callNative('app.keepAwake', { on: false }).catch(() => {});
    }
    this.clear();
  }

  /** Exposed for the UI capability notice. */
  get storageKind(): 'native' | 'opfs' | 'memory' {
    return this.caps.native ? 'native' : this.caps.opfsWritable ? 'opfs' : 'memory';
  }
}
