/**
 * Runtime validation for untrusted input (signaling messages and peer messages).
 * Kept dependency-free so it can run in the server, the browser and tests.
 */
import type { ClientSignal, PeerMessage, SignalPayload, ItemMeta } from './protocol.ts';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown, max = 1_000_000): v is string => typeof v === 'string' && v.length <= max;
const isId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v);
const isNonNegInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

export function parseSignalPayload(v: unknown): SignalPayload | null {
  if (!isObj(v)) return null;
  if (v.kind === 'restart-request') return { kind: 'restart-request' };
  const gen = v.gen;
  if (v.kind === 'description') {
    const d = v.description;
    if (!isNonNegInt(gen) || !isObj(d) || (d.type !== 'offer' && d.type !== 'answer') || !isStr(d.sdp, 64_000)) return null;
    return { kind: 'description', gen, description: { type: d.type, sdp: d.sdp } };
  }
  if (v.kind === 'candidate') {
    if (!isNonNegInt(gen)) return null;
    if (v.candidate === null) return { kind: 'candidate', gen, candidate: null };
    const c = v.candidate;
    if (!isObj(c) || !isStr(c.candidate, 2_000)) return null;
    const sdpMid = c.sdpMid === undefined || c.sdpMid === null ? null : isStr(c.sdpMid, 64) ? c.sdpMid : undefined;
    const idx = c.sdpMLineIndex === undefined || c.sdpMLineIndex === null ? null : isNonNegInt(c.sdpMLineIndex) ? c.sdpMLineIndex : undefined;
    if (sdpMid === undefined || idx === undefined) return null;
    return { kind: 'candidate', gen, candidate: { candidate: c.candidate, sdpMid, sdpMLineIndex: idx } };
  }
  return null;
}

const DEVICE_RE = /^[A-Za-z0-9_-]{16,64}$/;
const TAG_RE = /^[0-9a-f]{32}$/;
const SECRET_RE = /^[A-Za-z0-9_-]{43}$/;

export function parseClientSignal(raw: string): ClientSignal | null {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObj(v)) return null;
  switch (v.t) {
    case 'create':
    case 'leave':
    case 'ping':
      return { t: v.t };
    case 'join':
      return isStr(v.code, 16) && /^\d{4,10}$/.test(v.code) ? { t: 'join', code: v.code } : null;
    case 'meet':
      return typeof v.key === 'string' && /^[0-9a-f]{64}$/.test(v.key) ? { t: 'meet', key: v.key } : null;
    case 'resume':
      return isId(v.roomId) && isId(v.peerId) && isStr(v.token, 128)
        ? { t: 'resume', roomId: v.roomId, peerId: v.peerId, token: v.token }
        : null;
    case 'signal': {
      const data = parseSignalPayload(v.data);
      return data ? { t: 'signal', data } : null;
    }
    default:
      return null;
  }
}

function parseItems(v: unknown): ItemMeta[] | null {
  if (!Array.isArray(v) || v.length === 0 || v.length > 10_000) return null;
  const out: ItemMeta[] = [];
  for (const it of v) {
    if (!isObj(it) || !isId(it.id)) return null;
    if (it.kind === 'file') {
      if (!isNonNegInt(it.handle) || it.handle > 0xffffffff || !isStr(it.name, 1024) || !isNonNegInt(it.size) || !isStr(it.mime, 256)) return null;
      out.push({
        id: it.id,
        handle: it.handle,
        kind: 'file',
        name: it.name,
        size: it.size,
        mime: it.mime,
        lastModified: isNonNegInt(it.lastModified) ? it.lastModified : undefined,
      });
    } else if (it.kind === 'text') {
      if (!isNonNegInt(it.length) || !isStr(it.preview, 512)) return null;
      out.push({ id: it.id, kind: 'text', length: it.length, preview: it.preview });
    } else return null;
  }
  return out;
}

function parseOffsets(v: unknown): Record<string, number> | null {
  if (!isObj(v)) return null;
  const out: Record<string, number> = {};
  for (const [k, n] of Object.entries(v)) {
    if (!isId(k) || !isNonNegInt(n)) return null;
    out[k] = n;
  }
  return out;
}

/** Validates a JSON control message received from the remote peer. */
export function parsePeerMessage(raw: string): PeerMessage | null {
  if (raw.length > 4_000_000) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObj(v) || typeof v.type !== 'string') return null;
  const tid = v.tid;
  switch (v.type) {
    case 'hello':
      if (!isNonNegInt(v.proto) || !isStr(v.name, 64) || !isStr(v.platform, 32) || !isNonNegInt(v.maxChunk)) return null;
      if (v.proof !== undefined && !isStr(v.proof, 128)) return null;
      if (v.device !== undefined && !(typeof v.device === 'string' && DEVICE_RE.test(v.device))) return null;
      return {
        type: 'hello',
        proto: v.proto,
        name: v.name,
        platform: (['ios-app', 'ios-web', 'android-web', 'desktop-web'].includes(v.platform as string) ? v.platform : 'unknown') as never,
        proof: v.proof as string | undefined,
        maxChunk: v.maxChunk,
        ...(v.device !== undefined ? { device: v.device as string } : {}),
      };
    case 'offer': {
      if (!isId(tid) || !isNonNegInt(v.totalBytes)) return null;
      const items = parseItems(v.items);
      return items ? { type: 'offer', tid, items, totalBytes: v.totalBytes } : null;
    }
    case 'accept': {
      if (!isId(tid)) return null;
      if (v.offsets === undefined) return { type: 'accept', tid };
      const offsets = parseOffsets(v.offsets);
      return offsets ? { type: 'accept', tid, offsets } : null;
    }
    case 'reject':
    case 'cancel':
      if (!isId(tid)) return null;
      return { type: v.type, tid, reason: isStr(v.reason, 200) ? v.reason : undefined };
    case 'text':
      return isId(tid) && isId(v.id) && isStr(v.text, 2_000_000) ? { type: 'text', tid, id: v.id, text: v.text } : null;
    case 'file-start':
      return isId(tid) && isId(v.id) && isNonNegInt(v.offset) ? { type: 'file-start', tid, id: v.id, offset: v.offset } : null;
    case 'file-end':
      return isId(tid) && isId(v.id) && isStr(v.sha256, 64) && /^[0-9a-f]{64}$/.test(v.sha256)
        ? { type: 'file-end', tid, id: v.id, sha256: v.sha256 }
        : null;
    case 'ack':
      return isId(tid) && isId(v.id) && isNonNegInt(v.bytes) ? { type: 'ack', tid, id: v.id, bytes: v.bytes } : null;
    case 'verified':
      return isId(tid) && isId(v.id) && typeof v.ok === 'boolean' ? { type: 'verified', tid, id: v.id, ok: v.ok } : null;
    case 'pause':
    case 'resume':
    case 'done':
      return isId(tid) ? { type: v.type, tid } : null;
    case 'resume-request': {
      if (!isId(tid)) return null;
      const offsets = parseOffsets(v.offsets);
      return offsets ? { type: 'resume-request', tid, offsets } : null;
    }
    case 'ping':
    case 'pong':
      return isNonNegInt(v.ts) ? { type: v.type, ts: v.ts } : null;
    case 'bye':
      return { type: 'bye' };
    case 'remember-sync':
      return v.tag === null || (typeof v.tag === 'string' && TAG_RE.test(v.tag)) ? { type: 'remember-sync', tag: v.tag as string | null } : null;
    case 'remember':
      return typeof v.secret === 'string' && SECRET_RE.test(v.secret) ? { type: 'remember', secret: v.secret } : null;
    case 'remember-ok':
      return typeof v.tag === 'string' && TAG_RE.test(v.tag) ? { type: 'remember-ok', tag: v.tag } : null;
    default:
      return null;
  }
}
