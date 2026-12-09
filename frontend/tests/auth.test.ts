import { describe, expect, it } from 'vitest';
import { checkProof, computeSas, extractFingerprint, makeProof, newInviteSecret } from '../src/core/auth.ts';
import { formatBytes, formatEta, categorize, base64ToBytes, bytesToBase64 } from '../src/core/format.ts';

const SDP_A = 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\na=fingerprint:sha-256 AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99:AA:BB:CC:DD:EE:FF:00:11:22:33:44:55:66:77:88:99\r\n';
const SDP_B = 'v=0\r\na=fingerprint:sha-256 11:22:33:44:55:66:77:88:99:00:AA:BB:CC:DD:EE:FF:11:22:33:44:55:66:77:88:99:00:AA:BB:CC:DD:EE:FF\r\n';

describe('peer authentication', () => {
  const fpA = extractFingerprint(SDP_A)!;
  const fpB = extractFingerprint(SDP_B)!;

  it('extracts DTLS fingerprints', () => {
    expect(fpA).toMatch(/^sha-256 AA:BB/);
    expect(extractFingerprint('v=0')).toBeNull();
  });

  it('accepts a proof made with the shared secret and rejects MITM substitutions', () => {
    const secret = newInviteSecret();
    expect(secret).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const hostProof = makeProof(secret, 'host', fpA, fpB);
    // Guest checks: peer role host, peer fp = A, own fp = B
    expect(checkProof(secret, 'host', fpA, fpB, hostProof)).toBe(true);
    // A MITM that swapped fingerprints cannot produce a valid proof
    const fpM = fpA.replace('AA:BB', 'AB:BA');
    expect(checkProof(secret, 'host', fpM, fpB, hostProof)).toBe(false);
    // Wrong secret
    expect(checkProof(newInviteSecret(), 'host', fpA, fpB, hostProof)).toBe(false);
    // Role reflection (sending back the guest's own proof) fails
    const guestProof = makeProof(secret, 'guest', fpB, fpA);
    expect(checkProof(secret, 'host', fpA, fpB, guestProof)).toBe(false);
  });

  it('produces the same SAS on both sides and a different one under MITM', () => {
    const a = computeSas(fpA, fpB);
    const b = computeSas(fpB, fpA);
    expect(a).toEqual(b);
    expect(a.emoji).toHaveLength(4);
    expect(a.digits).toMatch(/^\d{6}$/);
    const fpM = fpA.replace('AA:BB', 'AB:BA');
    expect(computeSas(fpM, fpB)).not.toEqual(a);
  });
});

describe('format helpers', () => {
  it('formats sizes and ETA in pt-BR', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1536)).toBe('1,5 KB');
    expect(formatBytes(5 * 1024 ** 3)).toBe('5,0 GB');
    expect(formatEta(65)).toBe('1 min 5 s');
    expect(formatEta(NaN)).toBe('—');
  });
  it('categorizes by mime and extension (no extension whitelist for transfer)', () => {
    expect(categorize('IMG_0001.HEIC', '')).toBe('image');
    expect(categorize('clip.mov', 'video/quicktime')).toBe('video');
    expect(categorize('x.rar', '')).toBe('archive');
    expect(categorize('dados.xyz123', '')).toBe('other');
  });
  it('round-trips base64', () => {
    const b = new Uint8Array(70_000).map((_, i) => i % 256);
    expect(base64ToBytes(bytesToBase64(b))).toEqual(b);
  });
});
