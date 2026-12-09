/**
 * Peer authentication on top of WebRTC.
 *
 * WebRTC already encrypts everything end-to-end with DTLS (and SCTP over DTLS for
 * DataChannels): a TURN relay only ever sees ciphertext. The weak point is the
 * signaling channel: a malicious signaling server could swap the DTLS
 * fingerprints in the SDP and sit in the middle. We close that gap in two ways:
 *
 * 1. Invite secret (QR code / link): a 128-bit secret travels only in the URL
 *    fragment between the two devices. Each peer sends
 *    HMAC-SHA256(secret, "directlink-v1|<role>|<own fingerprint>|<peer fingerprint>").
 *    A MITM cannot forge it without the secret => automatic verification.
 * 2. Numeric code only (no secret): both screens show a Short Authentication
 *    String (emoji) derived from both fingerprints. If they match on both
 *    devices, nobody is in the middle.
 */
import { hmac } from '@noble/hashes/hmac.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { randomId, toBase64Url } from './format.ts';

export type Role = 'host' | 'guest';

export function newInviteSecret(): string {
  return randomId(16); // 128 bits, base64url (22 chars)
}

/** Extracts the DTLS certificate fingerprint ("sha-256 AB:CD:...") from an SDP. */
export function extractFingerprint(sdp: string | undefined | null): string | null {
  if (!sdp) return null;
  const m = sdp.match(/^a=fingerprint:(\S+)\s+([0-9A-Fa-f:]+)\s*$/m);
  return m ? `${m[1]!.toLowerCase()} ${m[2]!.toUpperCase()}` : null;
}

function proofInput(role: Role, own: string, peer: string): Uint8Array {
  return utf8ToBytes(`directlink-v1|${role}|${own}|${peer}`);
}

export function makeProof(secret: string, role: Role, ownFp: string, peerFp: string): string {
  return toBase64Url(hmac(sha256, utf8ToBytes(secret), proofInput(role, ownFp, peerFp)));
}

export function checkProof(secret: string, peerRole: Role, peerFp: string, ownFp: string, proof: string): boolean {
  const expected = makeProof(secret, peerRole, peerFp, ownFp);
  if (expected.length !== proof.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ proof.charCodeAt(i);
  return diff === 0;
}

const EMOJI = [
  '🍎', '🍌', '🍇', '🍉', '🍒', '🍍', '🥝', '🥕', '🌽', '🍄', '🌵', '🌻', '🌙', '⭐', '☀️', '⚡',
  '🔥', '💧', '❄️', '🌈', '🎈', '🎁', '🎸', '🎺', '🥁', '⚽', '🏀', '🎾', '🚗', '🚲', '✈️', '🚀',
  '⛵', '🏠', '🗻', '🏝️', '🐶', '🐱', '🦊', '🐼', '🐨', '🦁', '🐸', '🐙', '🐢', '🦋', '🐝', '🐳',
  '🦉', '🐧', '🔑', '🔔', '📌', '📎', '✏️', '📷', '💡', '🧲', '🧩', '🎲', '👑', '💎', '🛟', '⚓',
];

/** Short Authentication String: 4 emoji (24 bits) + a 6-digit number. */
export function computeSas(fpA: string, fpB: string): { emoji: string[]; digits: string } {
  const [x, y] = [fpA, fpB].sort();
  const h = sha256(utf8ToBytes(`directlink-sas|${x}|${y}`));
  const n = (h[0]! << 16) | (h[1]! << 8) | h[2]!;
  const emoji = [18, 12, 6, 0].map((s) => EMOJI[(n >> s) & 63]!);
  const digits = (((h[3]! << 16) | (h[4]! << 8) | h[5]!) % 1_000_000).toString().padStart(6, '0');
  return { emoji, digits };
}
