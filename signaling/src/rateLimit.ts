/** Fixed-window counter keyed by an arbitrary string (usually the client IP). */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  /** Returns true if the key is currently over the limit (without recording a hit). */
  isLimited(key: string, now = Date.now()): boolean {
    const e = this.hits.get(key);
    return !!e && e.resetAt > now && e.count >= this.max;
  }

  /** Records a hit. Returns false if the key is (now) over the limit. */
  hit(key: string, now = Date.now()): boolean {
    let e = this.hits.get(key);
    if (!e || e.resetAt <= now) {
      e = { count: 0, resetAt: now + this.windowMs };
      this.hits.set(key, e);
    }
    e.count++;
    return e.count <= this.max;
  }

  retryAfterSec(key: string, now = Date.now()): number {
    const e = this.hits.get(key);
    return e ? Math.max(1, Math.ceil((e.resetAt - now) / 1000)) : 0;
  }

  sweep(now = Date.now()): void {
    for (const [k, e] of this.hits) if (e.resetAt <= now) this.hits.delete(k);
  }
}
