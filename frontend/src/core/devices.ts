/**
 * Remembered devices ("conversations").
 *
 * After two devices pair once (QR, link or code), they agree on a 256-bit
 * secret over the already-authenticated WebRTC channel and keep it locally.
 * Later, both derive the same rendezvous key from it and ask the signaling
 * server to `meet`: no new QR or code needed. The server only sees
 * SHA-256("directlink-meet-v1|" + secret), never the secret, and the secret also
 * authenticates the new connection (HMAC over the DTLS fingerprints, like an
 * invite link).
 *
 * Nothing here leaves the device except through that channel.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import type { Platform } from '@directlink/shared';
import { bytesToHex, randomId } from './format.ts';

export interface KnownPeer {
  /** The other installation's stable id. */
  device: string;
  name: string;
  platform: Platform;
  /** Shared pairing secret (base64url, 32 bytes). */
  secret: string;
  pairedAt: number;
  lastSeen: number;
}

const DEVICE_KEY = 'directlink.device.v1';
const PEERS_KEY = 'directlink.peers.v1';
const MAX_PEERS = 50;

let deviceIdCache: string | null = null;

/** Stable random id of this installation (not tied to any hardware identifier). */
export function deviceId(): string {
  if (deviceIdCache) return deviceIdCache;
  let id: string | null = null;
  try {
    id = localStorage.getItem(DEVICE_KEY);
  } catch {
    /* storage unavailable: id lives for this page only */
  }
  if (!id || !/^[A-Za-z0-9_-]{16,64}$/.test(id)) {
    id = randomId(16);
    try {
      localStorage.setItem(DEVICE_KEY, id);
    } catch {
      /* ignore */
    }
  }
  deviceIdCache = id;
  return id;
}

export function newPairSecret(): string {
  return randomId(32); // 256 bits, 43 base64url chars
}

/** Rendezvous key sent to the signaling server (cannot be reversed into the secret). */
export function meetKey(secret: string): string {
  return bytesToHex(sha256(utf8ToBytes(`directlink-meet-v1|${secret}`)));
}

/** Short fingerprint of a secret, used to check both sides hold the same one. */
export function secretTag(secret: string): string {
  return bytesToHex(sha256(utf8ToBytes(`directlink-tag-v1|${secret}`))).slice(0, 32);
}

type Listener = () => void;
const listeners = new Set<Listener>();
let cache: KnownPeer[] | null = null;

export function loadPeers(): KnownPeer[] {
  if (cache) return cache;
  try {
    const raw = JSON.parse(localStorage.getItem(PEERS_KEY) || '[]') as unknown;
    cache = Array.isArray(raw) ? (raw as KnownPeer[]).filter((p) => p && typeof p.device === 'string' && typeof p.secret === 'string') : [];
  } catch {
    cache = [];
  }
  return cache;
}

function persist(list: KnownPeer[]) {
  cache = [...list].sort((a, b) => b.lastSeen - a.lastSeen).slice(0, MAX_PEERS);
  try {
    localStorage.setItem(PEERS_KEY, JSON.stringify(cache));
  } catch {
    /* storage full or unavailable: remembered only for this page */
  }
  for (const l of listeners) l();
}

export function subscribePeers(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getPeer(device: string): KnownPeer | undefined {
  return loadPeers().find((p) => p.device === device);
}

export function savePeer(p: KnownPeer): void {
  persist([p, ...loadPeers().filter((x) => x.device !== p.device)]);
}

/** Updates name/platform/last-seen of a known peer (no-op if unknown). */
export function touchPeer(device: string, patch: Partial<Pick<KnownPeer, 'name' | 'platform' | 'lastSeen'>>): void {
  const p = getPeer(device);
  if (p) savePeer({ ...p, ...patch });
}

export function forgetPeer(device: string): void {
  persist(loadPeers().filter((p) => p.device !== device));
}

/** Most recently connected remembered device, if any. */
export function lastPeer(): KnownPeer | undefined {
  return loadPeers()[0];
}
