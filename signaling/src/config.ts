/** Configuration loaded exclusively from environment variables (no secrets in the repo). */
export interface ServerConfig {
  port: number;
  host: string;
  /** Allowed browser origins. Empty = allow any (development only). */
  allowedOrigins: string[];
  /** Trust X-Forwarded-For (set when running behind a reverse proxy / PaaS). */
  trustProxy: boolean;
  codeLength: number;
  codeTtlMs: number;
  /** How long a disconnected peer keeps its slot so it can resume. */
  resumeGraceMs: number;
  maxRoomAgeMs: number;
  maxRooms: number;
  maxConnectionsPerIp: number;
  createLimit: { max: number; windowMs: number };
  joinFailLimit: { max: number; windowMs: number };
  messageLimit: { max: number; windowMs: number };
  stunUrls: string[];
  turnUrls: string[];
  /** coturn `static-auth-secret` (TURN REST API). Preferred over static credentials. */
  turnSecret?: string;
  turnUsername?: string;
  turnCredential?: string;
  turnTtlSec: number;
  /** Cloudflare Realtime TURN key (credentials are minted by Cloudflare's API). */
  cloudflareTurnKeyId?: string;
  cloudflareTurnApiToken?: string;
  /** Metered.ca TURN: app subdomain (<app>.metered.live) and API key. */
  meteredApp?: string;
  meteredApiKey?: string;
}

const int = (v: string | undefined, d: number) => {
  const n = v === undefined || v === '' ? NaN : Number(v);
  return Number.isFinite(n) ? n : d;
};
const list = (v: string | undefined) =>
  (v ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  return {
    port: int(env.PORT, 8787),
    host: env.HOST || '0.0.0.0',
    allowedOrigins: list(env.ALLOWED_ORIGINS),
    trustProxy: env.TRUST_PROXY === 'true' || env.TRUST_PROXY === '1',
    codeLength: Math.min(10, Math.max(6, int(env.CODE_LENGTH, 6))),
    codeTtlMs: int(env.CODE_TTL_SECONDS, 600) * 1000,
    resumeGraceMs: int(env.RESUME_GRACE_SECONDS, 120) * 1000,
    maxRoomAgeMs: int(env.MAX_ROOM_AGE_HOURS, 12) * 3600 * 1000,
    maxRooms: int(env.MAX_ROOMS, 10_000),
    maxConnectionsPerIp: int(env.MAX_CONNECTIONS_PER_IP, 20),
    createLimit: { max: int(env.CREATE_LIMIT, 30), windowMs: 10 * 60 * 1000 },
    joinFailLimit: { max: int(env.JOIN_FAIL_LIMIT, 10), windowMs: 10 * 60 * 1000 },
    messageLimit: { max: int(env.MESSAGE_LIMIT, 300), windowMs: 10 * 1000 },
    stunUrls: env.STUN_URLS !== undefined ? list(env.STUN_URLS) : ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'],
    turnUrls: list(env.TURN_URLS),
    turnSecret: env.TURN_SECRET || undefined,
    turnUsername: env.TURN_USERNAME || undefined,
    turnCredential: env.TURN_CREDENTIAL || undefined,
    turnTtlSec: int(env.TURN_TTL_SECONDS, 6 * 3600),
    cloudflareTurnKeyId: env.CLOUDFLARE_TURN_KEY_ID || undefined,
    cloudflareTurnApiToken: env.CLOUDFLARE_TURN_API_TOKEN || undefined,
    meteredApp: env.METERED_APP || undefined,
    meteredApiKey: env.METERED_API_KEY || undefined,
  };
}
