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
import { detectPlatform, type Capabilities } from './platform.ts';
import { clampChunk, effectiveSignalingUrl, defaultSignalingUrl, parseExtraIce, type Settings } from './settings.ts';
import { callNative, isNativeApp, onNative, haptic } from '../native/bridge.ts';

export type ConnState = 'idle' | 'connecting-server' | 'waiting-peer' | 'connecting' | 'connected' | 'reconnecting' | 'closed' | 'error';

export interface PeerInfo {
  name: string;
  platform: Platform;
  verification: 'verified' | 'unverified' | 'failed';
  sas: { emoji: string[]; digits: string } | null;
}

export interface SessionSnapshot {
  conn: ConnState;
  role: Role | null;
  signaling: SignalingState;
  code?: string;
  codeExpiresAt?: number;
  inviteUrl?: string;
  error?: string;
  errorCode?: SignalErrorCode | 'auth_failed' | 'lost' | 'server';
  peer?: PeerInfo;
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
  private unsubs: (() => void)[] = [];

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
    });
    this.transfers.on('finished', (t) => {
      recordTransfer(t, this.snap.peer?.name ?? 'Dispositivo');
      if (t.status === 'completed') haptic('success');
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

  private set(patch: Partial<SessionSnapshot>) {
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
    this.set({ conn: 'connecting-server', error: undefined, errorCode: undefined });
    await sig.connect();
    return sig;
  }

  /** Creates a room and waits for the other device (shows QR / code). */
  async host(): Promise<void> {
    this.resetPeer();
    this.role = 'host';
    this.secret = newInviteSecret();
    this.set({ role: 'host', code: undefined, inviteUrl: undefined, peer: undefined });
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
    this.set({ role: 'guest', code, inviteUrl: undefined, peer: undefined });
    try {
      const sig = await this.openSignaling();
      sig.send({ t: 'join', code });
    } catch (e) {
      this.fail('server', (e as Error).message);
    }
  }

  private inviteUrl(code: string): string {
    const base = publicAppUrl();
    const custom = this.settings.signalingUrl.trim();
    const sigParam = custom && custom !== defaultSignalingUrl() ? `?s=${encodeURIComponent(custom)}` : '';
    if (base.startsWith('directlink://')) return `directlink://join/${code}.${this.secret}${sigParam}`;
    return `${base}${buildInviteFragment(code, this.secret!)}${sigParam}`;
  }

  private async onServer(m: ServerSignal) {
    switch (m.t) {
      case 'created':
        this.ice = [...m.ice, ...parseExtraIce(this.settings)];
        this.set({ conn: 'waiting-peer', code: m.code, codeExpiresAt: m.expiresAt, inviteUrl: this.inviteUrl(m.code) });
        return;
      case 'joined':
        this.ice = [...m.ice, ...parseExtraIce(this.settings)];
        this.set({ conn: 'connecting' });
        await this.createLink();
        return;
      case 'resumed':
        if (m.ice.length) this.ice = [...m.ice, ...parseExtraIce(this.settings)];
        if (m.peerPresent && !this.link?.isOpen) this.recover();
        return;
      case 'peer-joined':
        haptic('light');
        this.set({ conn: 'connecting' });
        await this.createLink();
        return;
      case 'peer-resumed':
        if (!this.link?.isOpen) this.recover();
        return;
      case 'peer-left':
        if (!m.temporary && !this.link?.isOpen) this.close('O outro dispositivo saiu da sessão.');
        return;
      case 'signal':
        return this.onSignal(m.data);
      case 'error':
        if (m.code === 'no_peer') return; // peer temporarily offline; signals will be re-sent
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
    this.link = link;
    old?.close();
    this.attachedChannel = null;
    this.transfers.setChannel(null);

    link.on('signal', (data) => {
      if (link === this.link) this.signaling?.send({ t: 'signal', data });
    });
    link.on('state', (s) => {
      if (link !== this.link) return;
      if (s === 'open') this.onLinkOpen(link);
      else if (s === 'disconnected') {
        if (this.disconnectTimer) clearTimeout(this.disconnectTimer);
        this.disconnectTimer = setTimeout(() => {
          if (link === this.link && link.state === 'disconnected') this.onLinkLost();
        }, 4000);
      } else if (s === 'failed' || s === 'closed') this.onLinkLost();
    });
    link.on('message', (d) => {
      if (link !== this.link) return;
      this.lastSeen = Date.now();
      if (typeof d === 'string') {
        const msg = parsePeerMessage(d);
        if (msg) this.onPeerMessage(msg);
      } else this.transfers.handleBinary(d);
    });
    link.on('buffered-low', () => this.transfers.wake());
    if (isHost) await link.start();
  }

  /** DataChannel currently attached to the transfer engine (null when detached). */
  private attachedChannel: RTCDataChannel | null = null;

  private onLinkOpen(link: PeerLink) {
    if (link.channel && link.channel === this.attachedChannel) {
      // ICE recovered on its own; SCTP never broke, nothing to resume.
      if (this.snap.conn === 'reconnecting') this.set({ conn: 'connected' });
      return;
    }
    this.attachedChannel = link.channel;
    this.lostSince = null;
    this.restartAttempts = 0;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.lastSeen = Date.now();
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
    this.sendHello(link);
    this.transfers.setChannel(ch);
    this.startKeepalive();
    void this.refreshRoute();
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
    };
    link.send(JSON.stringify(hello));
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
        if (this.snap.conn !== 'connected') haptic('success');
        this.set({ conn: 'connected', error: undefined, errorCode: undefined, peer: { name: msg.name || 'Dispositivo', platform: msg.platform, verification, sas } });
        return;
      }
      case 'ping':
        this.link?.send(JSON.stringify({ type: 'pong', ts: msg.ts } satisfies PeerMessage));
        return;
      case 'pong':
        return;
      case 'bye':
        this.close('O outro dispositivo encerrou a conexão.');
        return;
      default:
        this.transfers.handleMessage(msg);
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

  private async refreshRoute() {
    const r = (await this.link?.route()) ?? 'unknown';
    if (r !== this.snap.route) this.set({ route: r });
  }

  private onLinkLost() {
    if (this.disposed || this.snap.conn === 'closed' || this.snap.conn === 'error') return;
    this.attachedChannel = null;
    this.transfers.setChannel(null);
    if (this.lostSince === null) this.lostSince = Date.now();
    this.set({ conn: 'reconnecting' });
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
    if (this.lostSince !== null && Date.now() - this.lostSince > RECONNECT_GIVE_UP_MS) {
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
    if (this.disposed || !this.role) return;
    this.signaling?.poke();
    if (this.snap.conn === 'connected' && this.link?.isOpen) {
      this.lastSeen = Math.max(this.lastSeen, Date.now() - 15_000);
      return;
    }
    if (this.snap.conn === 'connected' || this.snap.conn === 'reconnecting') this.onLinkLost();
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
    this.link?.close();
    this.link = null;
    this.attachedChannel = null;
    this.gen = 0;
    this.lostSince = null;
    this.restartAttempts = 0;
    this.transfers.setChannel(null);
    for (const t of [this.reconnectTimer, this.disconnectTimer]) if (t) clearTimeout(t);
    if (this.keepaliveTimer) clearInterval(this.keepaliveTimer);
    if (this.routeTimer) clearInterval(this.routeTimer);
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
    this.link?.send(JSON.stringify({ type: 'bye' } satisfies PeerMessage));
    for (const t of this.transfers.transfers.values()) if (!isFinal(t.status)) this.transfers.cancel(t.tid);
    this.resetPeer();
    this.role = null;
    this.set({ conn: 'idle', role: null, code: undefined, inviteUrl: undefined, peer: undefined, error: undefined, errorCode: undefined, route: 'unknown' });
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
