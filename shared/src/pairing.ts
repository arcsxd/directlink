/**
 * Pairing helpers: numeric codes and invite links.
 *
 * An invite link carries two values in the URL *fragment* (never sent to any server):
 *   #/join/<code>.<secret>
 * - code:   numeric room code, sent to the signaling server to find the room.
 * - secret: 128-bit random value that never leaves the two devices. It is used to
 *           authenticate the WebRTC DTLS fingerprints (see auth in the frontend),
 *           which defeats a man-in-the-middle signaling server.
 */

const CODE_RE = /^\d{4,10}$/;
const SECRET_RE = /^[A-Za-z0-9_-]{16,64}$/;

export function normalizeCode(input: string): string {
  return input.replace(/\D/g, '');
}

export function isValidCode(code: string, length?: number): boolean {
  if (!CODE_RE.test(code)) return false;
  return length === undefined || code.length === length;
}

export function formatCode(code: string): string {
  if (code.length === 6) return `${code.slice(0, 3)} ${code.slice(3)}`;
  if (code.length === 8) return `${code.slice(0, 4)} ${code.slice(4)}`;
  return code;
}

export interface InviteData {
  code: string;
  secret?: string;
}

export function buildInviteFragment(code: string, secret: string): string {
  return `#/join/${code}.${secret}`;
}

/**
 * Parses anything a user might scan or paste: a full URL, a fragment, a custom
 * scheme link (directlink://join/...), or a bare numeric code.
 */
export function parseInvite(input: string): InviteData | null {
  const raw = input.trim();
  if (!raw) return null;
  const bare = normalizeCode(raw);
  if (/^[\d\s-]+$/.test(raw) && isValidCode(bare)) return { code: bare };

  const m = raw.match(/join\/(\d{4,10})(?:\.([A-Za-z0-9_-]{16,64}))?/);
  if (!m || !m[1]) return null;
  const code = m[1];
  const secret = m[2];
  if (secret !== undefined && !SECRET_RE.test(secret)) return { code };
  return secret ? { code, secret } : { code };
}
