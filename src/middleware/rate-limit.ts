interface RateLimitEntry { timestamps: number[] }
const store = new Map<string, RateLimitEntry>();
const CLEANUP_INTERVAL_MS = 60_000;
let lastCleanup = Date.now();

function cleanup(windowMs: number) {
  const now = Date.now();
  if (now - lastCleanup < CLEANUP_INTERVAL_MS) return;
  lastCleanup = now;
  const cutoff = now - windowMs;
  for (const [key, entry] of store) {
    entry.timestamps = entry.timestamps.filter((t) => t > cutoff);
    if (entry.timestamps.length === 0) store.delete(key);
  }
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  limit: number;
  resetMs: number;
}

export function checkRateLimit(key: string, limit: number, windowMs: number): RateLimitResult {
  const now = Date.now();
  cleanup(windowMs);
  let entry = store.get(key);
  if (!entry) { entry = { timestamps: [] }; store.set(key, entry); }
  const cutoff = now - windowMs;
  entry.timestamps = entry.timestamps.filter((t) => t > cutoff);
  if (entry.timestamps.length >= limit) {
    const oldest = entry.timestamps[0] ?? now;
    return { allowed: false, remaining: 0, limit, resetMs: oldest + windowMs - now };
  }
  entry.timestamps.push(now);
  return { allowed: true, remaining: limit - entry.timestamps.length, limit, resetMs: windowMs };
}
