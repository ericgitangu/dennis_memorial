/**
 * Spend and abuse guards for the SMS, OTP and M-Pesa routes.
 * Counters are in-memory, matching the single-instance assumption in
 * auth-store.ts: they reset on restart and are per machine.
 */
const MAX_BODY_BYTES = 2048;

/** Fly-Client-IP is set by Fly's proxy; off Fly it is caller-supplied. */
export function clientIp(headers: Headers): string {
  if (process.env.FLY_APP_NAME) {
    return headers.get("fly-client-ip")?.trim() || "unknown";
  }
  return "unknown";
}

/** A browser Origin must match the host served. No Origin header is allowed. */
export function originAllowed(headers: Headers): boolean {
  const origin = headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === headers.get("host");
  } catch {
    return false;
  }
}

/** Parsed JSON object, or null when oversized or malformed. */
export async function readSmallJson(request: Request): Promise<Record<string, unknown> | null> {
  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export interface Limit {
  key: string;
  max: number;
  windowMs: number;
}

const hits = new Map<string, number[]>();

/** Consumes one unit from every limit, or none if any is exhausted. */
export function consume(limits: Limit[], now = Date.now()): boolean {
  if (hits.size > 10_000) {
    for (const [key, times] of hits) {
      if (times.every((t) => t < now - 24 * 60 * 60 * 1000)) hits.delete(key);
    }
  }
  const fresh = limits.map((l) => (hits.get(l.key) ?? []).filter((t) => t > now - l.windowMs));
  if (limits.some((l, i) => fresh[i].length >= l.max)) return false;
  limits.forEach((l, i) => hits.set(l.key, [...fresh[i], now]));
  return true;
}

export function resetLimits(): void {
  hits.clear();
}
