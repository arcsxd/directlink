import { createHmac, randomBytes } from 'node:crypto';
import type { IceServerConfig } from '@directlink/shared';
import type { ServerConfig } from './config.ts';

/**
 * Builds the ICE server list handed to clients.
 *
 * With TURN_SECRET set, short-lived credentials are minted following the
 * "TURN REST API" scheme implemented by coturn (use-auth-secret):
 *   username   = <unix-expiry>:<random>
 *   credential = base64(HMAC-SHA1(secret, username))
 * The long-term secret never leaves the server.
 */
export function buildIceServers(cfg: ServerConfig, now = Date.now()): IceServerConfig[] {
  const servers: IceServerConfig[] = [];
  if (cfg.stunUrls.length) servers.push({ urls: cfg.stunUrls });
  if (cfg.turnUrls.length) {
    if (cfg.turnSecret) {
      const expiry = Math.floor(now / 1000) + cfg.turnTtlSec;
      const username = `${expiry}:${randomBytes(6).toString('hex')}`;
      const credential = createHmac('sha1', cfg.turnSecret).update(username).digest('base64');
      servers.push({ urls: cfg.turnUrls, username, credential });
    } else if (cfg.turnUsername && cfg.turnCredential) {
      servers.push({ urls: cfg.turnUrls, username: cfg.turnUsername, credential: cfg.turnCredential });
    }
  }
  return servers;
}
