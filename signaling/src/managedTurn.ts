import type { IceServerConfig } from '@directlink/shared';
import type { ServerConfig } from './config.ts';

/**
 * Hosted TURN providers that mint credentials through an HTTP API, so nobody
 * has to run coturn. The API key stays on this server (environment variable);
 * clients only receive the resulting short-lived (Cloudflare) or per-app
 * (Metered) TURN username/credential, which is how TURN works.
 */
export type TurnProvider = 'cloudflare' | 'metered';

export function managedTurnProvider(cfg: ServerConfig): TurnProvider | null {
  if (cfg.cloudflareTurnKeyId && cfg.cloudflareTurnApiToken) return 'cloudflare';
  if (cfg.meteredApp && cfg.meteredApiKey) return 'metered';
  return null;
}

const asArray = (u: unknown): string[] => (Array.isArray(u) ? u : [u]).filter((x): x is string => typeof x === 'string');

/**
 * Normalizes a provider response (an `iceServers` array/object or a bare array)
 * into TURN entries. Drops port-53 URLs (browsers block/time out on them) and
 * anything that is not a stun:/turn:/turns: URL.
 */
export function parseIceResponse(body: unknown): IceServerConfig[] {
  const raw = body && typeof body === 'object' && 'iceServers' in body ? (body as { iceServers: unknown }).iceServers : body;
  const list = Array.isArray(raw) ? raw : raw && typeof raw === 'object' ? [raw] : [];
  const out: IceServerConfig[] = [];
  for (const e of list) {
    if (!e || typeof e !== 'object') continue;
    const { urls, username, credential } = e as { urls?: unknown; username?: unknown; credential?: unknown };
    const ok = asArray(urls).filter((u) => /^(stun|turns?):/i.test(u) && !/:53(\?|$)/.test(u));
    if (!ok.length) continue;
    const isTurn = ok.some((u) => /^turns?:/i.test(u));
    if (isTurn && (typeof username !== 'string' || typeof credential !== 'string')) continue;
    out.push(isTurn ? { urls: ok, username: username as string, credential: credential as string } : { urls: ok });
  }
  return out;
}

async function fetchJson(url: string, init: RequestInit): Promise<unknown> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function fetchManagedIce(cfg: ServerConfig, provider: TurnProvider, ttlSec: number): Promise<IceServerConfig[]> {
  if (provider === 'cloudflare') {
    const body = await fetchJson(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(cfg.cloudflareTurnKeyId!)}/credentials/generate-ice-servers`, {
      method: 'POST',
      headers: { authorization: `Bearer ${cfg.cloudflareTurnApiToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ ttl: ttlSec }),
    });
    return parseIceResponse(body);
  }
  const url = `https://${encodeURIComponent(cfg.meteredApp!)}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(cfg.meteredApiKey!)}`;
  return parseIceResponse(await fetchJson(url, { method: 'GET' }));
}

/** Keeps a fresh copy of the managed TURN servers in memory. */
export class ManagedTurn {
  private servers: IceServerConfig[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  readonly provider: TurnProvider | null;
  /** Credential lifetime requested from the provider (refreshed at half-life). */
  private readonly ttlSec: number;

  constructor(
    private readonly cfg: ServerConfig,
    private readonly log: (...a: unknown[]) => void = console.log,
  ) {
    this.provider = managedTurnProvider(cfg);
    this.ttlSec = Math.min(Math.max(cfg.turnTtlSec, 3600), 48 * 3600);
  }

  get current(): IceServerConfig[] {
    return this.servers;
  }

  start(): void {
    if (this.provider) void this.refresh();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  private async refresh(): Promise<void> {
    let next = 60_000;
    try {
      const s = await fetchManagedIce(this.cfg, this.provider!, this.ttlSec);
      if (!s.some((x) => asArray(x.urls).some((u) => /^turns?:/i.test(u)))) throw new Error('no TURN servers in the response');
      this.servers = s;
      next = (this.ttlSec * 1000) / 2;
      this.log(`[directlink] TURN (${this.provider}) credentials refreshed: ${s.flatMap((x) => asArray(x.urls)).filter((u) => /^turns?:/i.test(u)).length} relay URLs`);
    } catch (e) {
      this.log(`[directlink] TURN (${this.provider}) refresh failed: ${e instanceof Error ? e.message : String(e)} — retrying in 60 s`);
    }
    if (!this.stopped) {
      this.timer = setTimeout(() => void this.refresh(), next);
      this.timer.unref?.();
    }
  }
}
