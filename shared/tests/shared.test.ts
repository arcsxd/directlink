import { describe, expect, it } from 'vitest';
import { decodeFrame, encodeFrame, FRAME_HEADER } from '../src/frame.ts';
import { formatCode, parseInvite, buildInviteFragment } from '../src/pairing.ts';
import { parseClientSignal, parsePeerMessage } from '../src/validate.ts';

describe('frame', () => {
  it('round-trips handle, offset and payload', () => {
    const payload = new Uint8Array([1, 2, 3, 250, 255]);
    const f = encodeFrame(42, 5_000_000_123, payload);
    expect(f.byteLength).toBe(FRAME_HEADER + 5);
    const d = decodeFrame(f.buffer);
    expect(d).not.toBeNull();
    expect(d!.handle).toBe(42);
    expect(d!.offset).toBe(5_000_000_123);
    expect(Array.from(d!.payload)).toEqual([1, 2, 3, 250, 255]);
  });
  it('rejects garbage', () => {
    expect(decodeFrame(new Uint8Array(4))).toBeNull();
    expect(decodeFrame(new Uint8Array(32))).toBeNull();
  });
});

describe('pairing', () => {
  it('formats codes', () => {
    expect(formatCode('123456')).toBe('123 456');
  });
  it('parses bare codes, links and fragments', () => {
    expect(parseInvite('123 456')).toEqual({ code: '123456' });
    const secret = 'abcdefghijklmnopqrstuv';
    expect(parseInvite(`https://x.github.io/directlink/${buildInviteFragment('123456', secret)}`)).toEqual({ code: '123456', secret });
    expect(parseInvite(`directlink://join/654321.${secret}`)).toEqual({ code: '654321', secret });
    expect(parseInvite('hello')).toBeNull();
    expect(parseInvite('12')).toBeNull();
  });
});

describe('validation', () => {
  it('accepts valid client signals and rejects invalid ones', () => {
    expect(parseClientSignal('{"t":"join","code":"123456"}')).toEqual({ t: 'join', code: '123456' });
    expect(parseClientSignal('{"t":"join","code":"12a456"}')).toBeNull();
    expect(parseClientSignal('{"t":"nope"}')).toBeNull();
    expect(parseClientSignal('not json')).toBeNull();
    expect(
      parseClientSignal(JSON.stringify({ t: 'signal', data: { kind: 'description', gen: 0, description: { type: 'offer', sdp: 'v=0' } } })),
    ).not.toBeNull();
    expect(parseClientSignal(JSON.stringify({ t: 'signal', data: { kind: 'description', gen: 0, description: { type: 'pwn', sdp: 'v=0' } } }))).toBeNull();
  });
  it('validates peer messages', () => {
    const offer = {
      type: 'offer',
      tid: 't1',
      totalBytes: 10,
      items: [
        { id: 'a', kind: 'file', handle: 1, name: 'x.bin', size: 10, mime: 'application/octet-stream' },
        { id: 'b', kind: 'text', length: 5, preview: 'hello' },
      ],
    };
    expect(parsePeerMessage(JSON.stringify(offer))).toMatchObject({ type: 'offer', tid: 't1' });
    expect(parsePeerMessage(JSON.stringify({ ...offer, items: [{ id: '../../etc', kind: 'file' }] }))).toBeNull();
    expect(parsePeerMessage(JSON.stringify({ type: 'file-end', tid: 't', id: 'a', sha256: 'zz' }))).toBeNull();
    expect(parsePeerMessage(JSON.stringify({ type: 'ack', tid: 't', id: 'a', bytes: -1 }))).toBeNull();
  });
});
