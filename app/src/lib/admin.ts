// app/src/lib/admin.ts
import crypto from "crypto";

const COOKIE_NAME = "admin_session";
const SESSION_MAX_AGE_SEC = 60 * 60 * 24 * 7; // 7 days

export function getAdminWallet(): string {
  // Public env (OK to compare on server too)
  return String(process.env.NEXT_PUBLIC_ADMIN_WALLET || "").trim();
}

export function getAdminPassword(): string {
  // Server-only
  return String(process.env.ADMIN_PASSWORD || "").trim();
}

function getSessionSecret(): string {
  const s = String(process.env.ADMIN_SESSION_SECRET || "").trim();
  if (!s) throw new Error("Missing env: ADMIN_SESSION_SECRET");
  return s;
}

function hmac(input: string) {
  const password = getAdminPassword();
  if (!password) throw new Error("Admin authentication unavailable");
  // Same cookie/secret/HMAC mechanism, version-bound to the mandatory password.
  // Legacy cookies issued by the password-optional handler are invalidated.
  return crypto.createHmac("sha256", getSessionSecret())
    .update(`admin-session-v2\0${crypto.createHash("sha256").update(password).digest("hex")}\0${input}`).digest("hex");
}

export function adminAuthConfigured(): boolean {
  return !!getAdminWallet() && !!getAdminPassword() && !!String(process.env.ADMIN_SESSION_SECRET || "").trim();
}

/** Explicit canonical origins, never derived from untrusted forwarded headers. */
export function validAdminOrigin(req: Request, allowMissingOrigin = false): boolean {
  try {
    const local = process.env.NODE_ENV === "development" && !["VERCEL", "AWS_LAMBDA_FUNCTION_NAME", "K_SERVICE", "NETLIFY", "CI"]
      .some(name => process.env[name] !== undefined);
    const configured = process.env.ADMIN_ALLOWED_ORIGINS;
    const values = configured ? configured.split(",").map(value => value.trim())
      : local ? ["http://localhost:3000", "http://127.0.0.1:3000"] : [];
    if (!values.length || values.some(value => {
      const url = new URL(value);
      return url.origin !== value || !!url.username || !!url.password
        || (url.protocol !== "https:" && !(local && ["http://localhost:3000", "http://127.0.0.1:3000"].includes(value)));
    })) return false;
    const origin = new URL(req.url).origin;
    if (!values.includes(origin) || req.headers.get("sec-fetch-site") === "cross-site") return false;
    const supplied = req.headers.get("origin");
    return supplied === origin || (allowMissingOrigin && supplied === null);
  } catch { return false; }
}

export function validAdminPassword(candidate: string): boolean {
  const expected = getAdminPassword();
  if (!expected || !candidate || candidate.length > 1024) return false;
  return crypto.timingSafeEqual(crypto.createHash("sha256").update(expected).digest(),
    crypto.createHash("sha256").update(candidate.trim()).digest());
}

/** Explicit automation token remains separate from browser sessions. */
export function isAdminAutomationRequest(req: Request, expected: string | undefined): boolean {
  if (!expected || !validAdminOrigin(req, true)) return false;
  const actual = req.headers.get("x-live-micro-token") || "";
  return crypto.timingSafeEqual(crypto.createHash("sha256").update(expected).digest(),
    crypto.createHash("sha256").update(actual.trim()).digest());
}

export function makeSessionToken(wallet: string): string {
  const w = String(wallet || "").trim();
  if (!adminAuthConfigured() || w !== getAdminWallet()) throw new Error("Admin authentication unavailable");
  const ts = Math.floor(Date.now() / 1000);
  const payload = `${w}.${ts}`;
  const sig = hmac(payload);
  return `${payload}.${sig}`;
}

function parseCookie(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (!k) continue;
    if (k === COOKIE_NAME && Object.hasOwn(out, k)) return {};
    try { out[k] = decodeURIComponent(rest.join("=") || ""); } catch { return {}; }
  }
  return out;
}

function verifySessionToken(token: string | null): string | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;

  const [wallet, tsStr, sig] = parts;
  const ts = Number(tsStr);
  if (!wallet || !/^\d+$/.test(tsStr) || !Number.isSafeInteger(ts) || !/^[a-f0-9]{64}$/.test(sig)) return null;

  // Expiration
  const now = Math.floor(Date.now() / 1000);
  if (ts < 0 || ts > now + 30 || now - ts >= SESSION_MAX_AGE_SEC) return null;

  const payload = `${wallet}.${ts}`;
  const expected = hmac(payload);

  // timing-safe compare
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return null;
  if (!crypto.timingSafeEqual(a, b)) return null;

  return wallet;
}

export async function isAdminRequest(req: Request): Promise<boolean> {
  return (await adminWalletFromRequest(req)) != null;
}

/** Returns the verified admin wallet for an authenticated request, else null.
 *  Used for audit trails (e.g. disabled_by). */
export async function adminWalletFromRequest(req: Request): Promise<string | null> {
  if (!adminAuthConfigured() || !validAdminOrigin(req, ["GET", "HEAD"].includes(req.method))) return null;
  const cookies = parseCookie(req.headers.get("cookie"));
  const token = cookies[COOKIE_NAME] || null;

  let walletFromToken: string | null;
  try { walletFromToken = verifySessionToken(token); } catch { return null; }
  if (!walletFromToken) return null;

  const adminWallet = getAdminWallet();
  if (!adminWallet) throw new Error("Missing env: NEXT_PUBLIC_ADMIN_WALLET");

  return walletFromToken === adminWallet ? walletFromToken : null;
}
