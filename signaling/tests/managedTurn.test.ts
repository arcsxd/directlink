import { describe, expect, it } from 'vitest';
import { managedTurnProvider, parseIceResponse } from '../src/managedTurn.ts';
import { loadConfig } from '../src/config.ts';

describe('managed TURN', () => {
  it('picks the provider from the environment', () => {
    expect(managedTurnProvider(loadConfig({}))).toBeNull();
    expect(managedTurnProvider(loadConfig({ CLOUDFLARE_TURN_KEY_ID: 'k', CLOUDFLARE_TURN_API_TOKEN: 't' }))).toBe('cloudflare');
    expect(managedTurnProvider(loadConfig({ METERED_APP: 'a', METERED_API_KEY: 'k' }))).toBe('metered');
    expect(managedTurnProvider(loadConfig({ CLOUDFLARE_TURN_KEY_ID: 'k' }))).toBeNull();
  });

  it('normalizes provider responses and drops port-53 and malformed entries', () => {
    const cf = {
      iceServers: [
        { urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:53'] },
        {
          urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'turn:turn.cloudflare.com:53?transport=udp', 'turns:turn.cloudflare.com:443?transport=tcp'],
          username: 'u',
          credential: 'c',
        },
      ],
    };
    expect(parseIceResponse(cf)).toEqual([
      { urls: ['stun:stun.cloudflare.com:3478'] },
      { urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'turns:turn.cloudflare.com:443?transport=tcp'], username: 'u', credential: 'c' },
    ]);
    // Single object form and bare array form (Metered).
    expect(parseIceResponse({ iceServers: { urls: 'turn:x:3478', username: 'u', credential: 'c' } })).toEqual([{ urls: ['turn:x:3478'], username: 'u', credential: 'c' }]);
    expect(parseIceResponse([{ urls: 'turn:x:80', username: 'u', credential: 'c' }, { urls: 'turn:y:80' }, { urls: 'http://evil' }, null])).toEqual([
      { urls: ['turn:x:80'], username: 'u', credential: 'c' },
    ]);
    expect(parseIceResponse('nope')).toEqual([]);
  });
});
