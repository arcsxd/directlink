/**
 * DirectLink wire protocol.
 *
 * Two independent protocols live here:
 *  1. Signaling protocol (JSON over WebSocket, client <-> signaling server).
 *     The server only brokers WebRTC session setup. It never sees files or messages.
 *  2. Peer protocol (over the WebRTC DataChannel, peer <-> peer).
 *     JSON control messages are sent as strings; file data is sent as binary frames
 *     (see frame.ts).
 */

export const PROTOCOL_VERSION = 1;

// ---------------------------------------------------------------------------
// Signaling protocol
// ---------------------------------------------------------------------------

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

/** Messages sent by the client to the signaling server. */
export type ClientSignal =
  | { t: 'create' }
  | { t: 'join'; code: string }
  /** Rendezvous of two previously paired devices; `key` is derived from their shared secret (hex SHA-256). */
  | { t: 'meet'; key: string }
  | { t: 'resume'; roomId: string; peerId: string; token: string }
  | { t: 'signal'; data: SignalPayload }
  | { t: 'leave' }
  | { t: 'ping' };

/** Messages sent by the signaling server to the client. */
export type ServerSignal =
  | {
      t: 'created';
      roomId: string;
      peerId: string;
      token: string;
      code: string;
      expiresAt: number;
      ice: IceServerConfig[];
    }
  | { t: 'joined'; roomId: string; peerId: string; token: string; ice: IceServerConfig[] }
  /** `meet` with nobody there yet: wait in this room for the other device. */
  | { t: 'waiting'; roomId: string; peerId: string; token: string; ice: IceServerConfig[] }
  | { t: 'resumed'; roomId: string; peerId: string; peerPresent: boolean; ice: IceServerConfig[] }
  | { t: 'peer-joined' }
  | { t: 'peer-left'; temporary: boolean }
  | { t: 'peer-resumed' }
  | { t: 'signal'; data: SignalPayload }
  | { t: 'error'; code: SignalErrorCode; message?: string; retryAfter?: number }
  | { t: 'pong' };

export type SignalErrorCode =
  | 'bad_request'
  | 'not_found'
  | 'expired'
  | 'full'
  | 'rate_limited'
  | 'no_peer'
  | 'server_busy'
  | 'invalid_session';

/** Opaque WebRTC negotiation payload relayed between peers. */
export type SignalPayload =
  | { kind: 'description'; gen: number; description: { type: 'offer' | 'answer'; sdp: string } }
  | { kind: 'candidate'; gen: number; candidate: { candidate: string; sdpMid?: string | null; sdpMLineIndex?: number | null } | null }
  | { kind: 'restart-request' };
// `gen` = PeerConnection generation. The host bumps it when it rebuilds the
// PeerConnection from scratch (as opposed to an ICE restart on the same one).

// ---------------------------------------------------------------------------
// Peer protocol (DataChannel)
// ---------------------------------------------------------------------------

export type Platform = 'ios-app' | 'ios-web' | 'android-web' | 'desktop-web' | 'unknown';

export interface FileItemMeta {
  /** Unique id inside the transfer. */
  id: string;
  /** Numeric handle used in binary frames (unique inside a session). */
  handle: number;
  kind: 'file';
  name: string;
  size: number;
  mime: string;
  lastModified?: number;
}

export interface TextItemMeta {
  id: string;
  kind: 'text';
  /** Length in UTF-16 code units (preview only — the text is sent after acceptance). */
  length: number;
  /** Short preview shown in the request (first characters). */
  preview: string;
}

export type ItemMeta = FileItemMeta | TextItemMeta;

export type PeerMessage =
  | {
      type: 'hello';
      proto: number;
      name: string;
      platform: Platform;
      /** HMAC proof binding the DTLS fingerprints to the invite secret (base64url). */
      proof?: string;
      maxChunk: number;
      /** Stable random id of this installation (used to remember paired devices). */
      device?: string;
    }
  | { type: 'offer'; tid: string; items: ItemMeta[]; totalBytes: number }
  | { type: 'accept'; tid: string; offsets?: Record<string, number> }
  | { type: 'reject'; tid: string; reason?: string }
  | { type: 'text'; tid: string; id: string; text: string }
  | { type: 'file-start'; tid: string; id: string; offset: number }
  | { type: 'file-end'; tid: string; id: string; sha256: string }
  | { type: 'ack'; tid: string; id: string; bytes: number }
  | { type: 'verified'; tid: string; id: string; ok: boolean }
  | { type: 'pause'; tid: string }
  | { type: 'resume'; tid: string }
  | { type: 'resume-request'; tid: string; offsets: Record<string, number> }
  | { type: 'cancel'; tid: string; reason?: string }
  | { type: 'done'; tid: string }
  | { type: 'ping'; ts: number }
  | { type: 'pong'; ts: number }
  | { type: 'bye' }
  /** Remembered-device handshake: tag of the pairing secret each side holds for the other (null = none). */
  | { type: 'remember-sync'; tag: string | null }
  /** New pairing secret (base64url, 32 bytes), sent over the authenticated channel. */
  | { type: 'remember'; secret: string }
  | { type: 'remember-ok'; tag: string };

export type PeerMessageType = PeerMessage['type'];

/** Default sizes — all configurable at runtime. */
export const DEFAULTS = {
  chunkSize: 64 * 1024,
  minChunkSize: 16 * 1024,
  maxChunkSize: 256 * 1024,
  /** Pause sending when the DataChannel buffer is above this. */
  bufferHigh: 4 * 1024 * 1024,
  /** Resume sending when the DataChannel buffer drops below this. */
  bufferLow: 1 * 1024 * 1024,
  /** Max bytes in flight that the receiver has not yet acknowledged as written. */
  ackWindow: 32 * 1024 * 1024,
  /** Receiver sends an ack every N bytes. */
  ackEvery: 1 * 1024 * 1024,
  codeLength: 6,
  codeTtlMs: 10 * 60 * 1000,
} as const;
