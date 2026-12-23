import "server-only";
import { createHmac } from "node:crypto";
import { isIP } from "node:net";

const WINDOW = 900;
const localCounters = new Map<string, { count: number; end: number }>();
// One atomic Redis operation; IP counter cannot consume the global quota after
// exhausting its own quota. Do not reset TTL on each failed attempt.
const SCRIPT = `local ip=redis.call('INCR',KEYS[1]); if ip==1 then redis.call('EXPIRE',KEYS[1],900) end;
if ip>5 then return {0,redis.call('TTL',KEYS[1])} end;
local total=redis.call('INCR',KEYS[2]); if total==1 then redis.call('EXPIRE',KEYS[2],900) end;
if total>50 then return {0,redis.call('TTL',KEYS[2])} end; return {1,0}`;

export async function limitAdminLogin(req: Request): Promise<{ allowed: boolean; retryAfter: number }> {
  const secret = process.env.ADMIN_SESSION_SECRET?.trim();
  if (!secret) throw new Error("Admin rate limiter unavailable");
  // Vercel overwrites x-forwarded-for at its trusted ingress. Never trust an
  // arbitrary self-hosted/proxied header; unknown clients share a bounded bucket.
  const header = process.env.VERCEL === "1" ? req.headers.get("x-forwarded-for")?.trim() : null;
  const ip = header && isIP(header) ? header : "unknown-client";
  const scope = new URL(req.url).origin;
  const digest = (value: string) => createHmac("sha256", secret).update(`admin-login:${scope}:${value}`).digest("hex");
  const keys = [`admin-login:{${digest("scope")}}:${digest(ip)}`, `admin-login:{${digest("scope")}}:global`];
  const local = process.env.NODE_ENV === "development" && !["VERCEL", "AWS_LAMBDA_FUNCTION_NAME", "K_SERVICE", "NETLIFY", "CI"]
    .some(name => process.env[name] !== undefined);
  if (local) {
    const now = Date.now();
    localCounters.forEach((value, key) => { if (value.end <= now) localCounters.delete(key); });
    if (localCounters.size > 1000) throw new Error("Admin rate limiter unavailable");
    for (let index = 0; index < keys.length; index++) {
      const key = keys[index];
      let value = localCounters.get(key);
      if (!value) { value = { count: 0, end: now + WINDOW * 1000 }; localCounters.set(key, value); }
      if (++value.count > (index === 0 ? 5 : 50)) return { allowed: false, retryAfter: Math.ceil((value.end - now) / 1000) };
    }
    return { allowed: true, retryAfter: 0 };
  }
  try {
    const endpoint = new URL(process.env.ADMIN_RATE_LIMIT_REDIS_REST_URL || "");
    const token = process.env.ADMIN_RATE_LIMIT_REDIS_REST_TOKEN;
    if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash
      || endpoint.pathname !== "/" || !token?.trim()) throw new Error();
    const response = await fetch(endpoint.href, { method: "POST", cache: "no-store", redirect: "error",
      signal: AbortSignal.timeout(4000), headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(["EVAL", SCRIPT, "2", ...keys]) });
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (data.error || !Array.isArray(data.result) || data.result.length !== 2
      || ![0, 1].includes(data.result[0]) || !Number.isInteger(data.result[1])) throw new Error();
    return { allowed: data.result[0] === 1, retryAfter: Math.max(1, Math.min(WINDOW, data.result[1])) };
  } catch { throw new Error("Admin rate limiter unavailable"); }
}
