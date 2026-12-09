import type { IceServerConfig, SignalPayload } from '@directlink/shared';
import { Emitter } from './emitter.ts';
import { extractFingerprint } from './auth.ts';

export type LinkState = 'new' | 'connecting' | 'open' | 'disconnected' | 'failed' | 'closed';
export type Route = 'direct-lan' | 'direct' | 'relay' | 'unknown';

interface Events extends Record<string, unknown> {
  state: LinkState;
  message: string | ArrayBuffer;
  signal: SignalPayload;
  'buffered-low': void;
}

const CHANNEL_LABEL = 'directlink';

/**
 * One RTCPeerConnection + one ordered, reliable DataChannel.
 *
 * The host is always the offerer. Negotiation payloads carry a generation number
 * (`gen`) so a full rebuild (new PeerConnection) can be distinguished from an ICE
 * restart on the same connection. The DTLS certificate is generated once per
 * session and reused across rebuilds, so the fingerprint (and thus the peer
 * verification) stays the same.
 */
export class PeerLink extends Emitter<Events> {
  readonly pc: RTCPeerConnection;
  channel: RTCDataChannel | null = null;
  state: LinkState = 'new';
  private pendingCandidates: RTCIceCandidateInit[] = [];
  private closed = false;

  constructor(
    readonly gen: number,
    readonly isOfferer: boolean,
    iceServers: IceServerConfig[],
    certificate: RTCCertificate | null,
    private readonly bufferLow: number,
  ) {
    super();
    const config: RTCConfiguration = { iceServers: iceServers as RTCIceServer[], iceCandidatePoolSize: 2 };
    if (certificate) config.certificates = [certificate];
    this.pc = new RTCPeerConnection(config);

    this.pc.onicecandidate = (ev) => {
      this.emit('signal', {
        kind: 'candidate',
        gen: this.gen,
        candidate: ev.candidate ? { candidate: ev.candidate.candidate, sdpMid: ev.candidate.sdpMid, sdpMLineIndex: ev.candidate.sdpMLineIndex } : null,
      });
    };
    this.pc.onconnectionstatechange = () => this.onPcState();
    this.pc.oniceconnectionstatechange = () => this.onPcState();
    this.pc.ondatachannel = (ev) => {
      if (ev.channel.label === CHANNEL_LABEL) this.attachChannel(ev.channel);
    };
  }

  async start(): Promise<void> {
    if (!this.isOfferer) return;
    this.attachChannel(this.pc.createDataChannel(CHANNEL_LABEL, { ordered: true }));
    await this.makeOffer(false);
  }

  private async makeOffer(iceRestart: boolean) {
    const offer = await this.pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
    await this.pc.setLocalDescription(offer);
    const d = this.pc.localDescription!;
    this.emit('signal', { kind: 'description', gen: this.gen, description: { type: d.type as 'offer', sdp: d.sdp } });
  }

  /** ICE restart on the same PeerConnection (offerer only). */
  async restartIce(): Promise<void> {
    if (!this.isOfferer || this.closed) return;
    try {
      await this.makeOffer(true);
    } catch (e) {
      console.warn('[peer] ICE restart failed', e);
    }
  }

  async handleSignal(sig: SignalPayload): Promise<void> {
    if (this.closed || sig.kind === 'restart-request') return;
    if (sig.kind === 'description') {
      const desc = sig.description;
      if (desc.type === 'offer' && this.isOfferer) return; // glare is impossible by design; ignore
      await this.pc.setRemoteDescription(desc);
      for (const c of this.pendingCandidates.splice(0)) await this.pc.addIceCandidate(c).catch(() => {});
      if (desc.type === 'offer') {
        const answer = await this.pc.createAnswer();
        await this.pc.setLocalDescription(answer);
        const d = this.pc.localDescription!;
        this.emit('signal', { kind: 'description', gen: this.gen, description: { type: 'answer', sdp: d.sdp } });
      }
      return;
    }
    const cand = sig.candidate ?? undefined;
    if (!this.pc.remoteDescription) {
      if (cand) this.pendingCandidates.push(cand);
      return;
    }
    await this.pc.addIceCandidate(cand).catch((e) => console.debug('[peer] addIceCandidate', e));
  }

  private attachChannel(ch: RTCDataChannel) {
    this.channel = ch;
    ch.binaryType = 'arraybuffer';
    ch.bufferedAmountLowThreshold = this.bufferLow;
    ch.onopen = () => this.setState('open');
    ch.onclose = () => {
      if (!this.closed) this.setState('closed');
    };
    ch.onerror = (e) => console.warn('[peer] channel error', e);
    ch.onmessage = (ev) => this.emit('message', ev.data as string | ArrayBuffer);
    ch.onbufferedamountlow = () => this.emit('buffered-low', undefined);
    if (ch.readyState === 'open') this.setState('open');
  }

  private onPcState() {
    if (this.closed) return;
    const s = this.pc.connectionState ?? this.pc.iceConnectionState;
    const ice = this.pc.iceConnectionState;
    if (s === 'failed' || ice === 'failed') this.setState('failed');
    else if (s === 'disconnected' || ice === 'disconnected') this.setState('disconnected');
    else if ((s === 'connected' || ice === 'connected' || ice === 'completed') && this.channel?.readyState === 'open') this.setState('open');
    else if (s === 'connecting' && this.state === 'new') this.setState('connecting');
  }

  private setState(s: LinkState) {
    if (this.state === s) return;
    this.state = s;
    this.emit('state', s);
  }

  get isOpen(): boolean {
    return this.channel?.readyState === 'open';
  }

  get maxMessageSize(): number {
    return this.pc.sctp?.maxMessageSize || 65536;
  }

  send(data: string | Uint8Array<ArrayBuffer>): boolean {
    const ch = this.channel;
    if (!ch || ch.readyState !== 'open') return false;
    try {
      ch.send(data as string & ArrayBufferView<ArrayBuffer>);
      return true;
    } catch (e) {
      console.warn('[peer] send failed', e);
      return false;
    }
  }

  get bufferedAmount(): number {
    return this.channel?.bufferedAmount ?? 0;
  }

  localFingerprint(): string | null {
    return extractFingerprint(this.pc.localDescription?.sdp);
  }
  remoteFingerprint(): string | null {
    return extractFingerprint(this.pc.remoteDescription?.sdp);
  }

  /** Inspects the selected ICE candidate pair to tell direct vs relayed (TURN). */
  async route(): Promise<Route> {
    try {
      const stats = await this.pc.getStats();
      let pairId: string | undefined;
      stats.forEach((r) => {
        if (r.type === 'transport' && r.selectedCandidatePairId) pairId = r.selectedCandidatePairId as string;
      });
      let pair: RTCIceCandidatePairStats | undefined;
      stats.forEach((r) => {
        if (r.type === 'candidate-pair' && ((pairId && r.id === pairId) || (!pairId && (r as RTCIceCandidatePairStats).nominated && r.state === 'succeeded')))
          pair = r as RTCIceCandidatePairStats;
      });
      if (!pair) return 'unknown';
      const local = stats.get(pair.localCandidateId) as { candidateType?: string } | undefined;
      const remote = stats.get(pair.remoteCandidateId) as { candidateType?: string } | undefined;
      if (local?.candidateType === 'relay' || remote?.candidateType === 'relay') return 'relay';
      if (local?.candidateType === 'host' && remote?.candidateType === 'host') return 'direct-lan';
      return 'direct';
    } catch {
      return 'unknown';
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.channel?.close();
    } catch {
      /* ignore */
    }
    this.pc.close();
    this.setState('closed');
    this.clear();
  }
}

export async function generateCertificate(): Promise<RTCCertificate | null> {
  try {
    return await RTCPeerConnection.generateCertificate({ name: 'ECDSA', namedCurve: 'P-256' } as EcKeyGenParams);
  } catch {
    return null;
  }
}
