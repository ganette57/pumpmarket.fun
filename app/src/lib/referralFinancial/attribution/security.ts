import "server-only";

import { createHash, randomBytes } from "node:crypto";
import nacl from "tweetnacl";
import bs58 from "bs58";
import { financialProject, FINANCIAL_PROD_PROJECT } from "../deployment";

export const FINANCIAL_INVITE_COOKIE = "__Host-fm-financial-invite";
export const LOCAL_FINANCIAL_ORIGIN = "http://localhost:3000";
const DEV_SUPABASE = "https://gvdgsulnogkmtdbwftcs.supabase.co";

// Explicit opt-in, not a NODE_ENV-only HTTP exemption. Never infer trust from
// forwarded headers. The documented launcher must bind Next to loopback only.
function requireLocalDevelopment(): void {
  const env = process.env;
  let validRpc = false;
  try { const rpc = new URL(env.REFERRAL_SOLANA_RPC_DEVNET || "");
    validRpc = rpc.protocol === "https:" && !rpc.username && !rpc.password;
  } catch { /* Fail closed without disclosing an endpoint or its credentials. */ }
  const deployed = ["VERCEL", "VERCEL_ENV", "VERCEL_URL", "CI", "NETLIFY", "CONTEXT",
    "AWS_EXECUTION_ENV", "AWS_LAMBDA_FUNCTION_NAME", "K_SERVICE", "WEBSITE_INSTANCE_ID",
    "RENDER", "FLY_APP_NAME", "RAILWAY_ENVIRONMENT", "CODESPACES", "GITPOD_WORKSPACE_ID"];
  if (env.NODE_ENV !== "development" || env.REFERRAL_ATTRIBUTION_LOCALHOST_ENABLED !== "true"
    || deployed.some(key => env[key] !== undefined)
    || env.NEXT_PUBLIC_SUPABASE_URL !== DEV_SUPABASE || env.SUPABASE_URL !== DEV_SUPABASE
    || env.REFERRAL_PG_PROJECT_REF !== "gvdgsulnogkmtdbwftcs"
    || env.REFERRAL_ATTRIBUTION_CLUSTER !== "devnet" || env.NEXT_PUBLIC_SOLANA_CLUSTER !== "devnet"
    || (env.REFERRAL_INDEXER_MODE !== "DISABLED" && !(env.REFERRAL_INDEXER_MODE === "ENABLED"
      && env.REFERRAL_DEVNET_COMMISSION_ENABLED === "true" && env.REFERRAL_FINANCIAL_ENABLE_ACK === "verified-attribution-v1"
      && env.REFERRAL_PAYOUT_EXECUTION_ENABLED === "false" && !env.REFERRAL_PAYOUT_TREASURY))
    || !env.REFERRAL_SOLANA_GENESIS_DEVNET?.trim()
    || env.REFERRAL_SOLANA_GENESIS_DEVNET.trim() !== env.REFERRAL_SOLANA_GENESIS_DEVNET || !validRpc
    || env.NEXT_PUBLIC_SOLANA_RPC !== "https://api.devnet.solana.com"
    || (env.NEXT_PUBLIC_RPC_DEVNET && env.NEXT_PUBLIC_RPC_DEVNET !== "https://api.devnet.solana.com")) {
    throw new AttributionError("Local financial DEV configuration is not approved", 503);
  }
}
export function financialInviteCookieOptions() {
  const local = financialOrigin() === LOCAL_FINANCIAL_ORIGIN;
  return { name: local ? "fm-financial-invite-local-dev" : FINANCIAL_INVITE_COOKIE,
    secure: !local, httpOnly: true as const, sameSite: "lax" as const, path: "/" };
}
export const INVITE_TTL_SECONDS = 30 * 24 * 60 * 60;
export const CHALLENGE_TTL_SECONDS = 300;
export function financialOrigin(): string {
  const value = process.env.REFERRAL_ATTRIBUTION_ORIGIN;
  if (value === LOCAL_FINANCIAL_ORIGIN) { requireLocalDevelopment(); return value; }
  try {
    const url = new URL(value || "");
    if (!value || url.protocol !== "https:" || url.origin !== value || url.username || url.password
      || url.hostname === "localhost" || url.hostname.endsWith(".localhost")) throw new Error();
    return value;
  } catch { throw new AttributionError("Financial HTTPS origin is not configured", 503); }
}
export function requireFinancialJourney(): void {
  if (process.env.REFERRAL_ATTRIBUTION_UI_ENABLED !== "true") throw new AttributionError("Financial enrollment is unavailable", 503);
}
export function financialCluster(): "devnet" | "mainnet-beta" {
  if (process.env.REFERRAL_ATTRIBUTION_CLUSTER === "mainnet-beta") {
    try { if (financialProject() === FINANCIAL_PROD_PROJECT) return "mainnet-beta"; } catch { /* fixed error below */ }
  }
  if (process.env.REFERRAL_ATTRIBUTION_CLUSTER === "devnet"
    && process.env.REFERRAL_PG_PROJECT_REF !== FINANCIAL_PROD_PROJECT) return "devnet";
  throw new AttributionError("Financial cluster deployment is not configured", 503);
}
export function requireFinancialHost(request: Request): void {
  requireFinancialJourney();
  if (new URL(request.url).origin !== financialOrigin()) throw new AttributionError("Unapproved financial origin", 403);
  if (financialOrigin() === LOCAL_FINANCIAL_ORIGIN) {
    for (const header of ["host", "x-forwarded-host"]) {
      const value = request.headers.get(header);
      if (value && value !== "localhost:3000") throw new AttributionError("Unapproved financial host", 403);
    }
    const forwarded = request.headers.get("x-forwarded-proto");
    if (forwarded && forwarded !== "http") throw new AttributionError("Unapproved financial proxy", 403);
  }
}

export class AttributionError extends Error {
  constructor(message: string, public readonly status = 409) { super(message); }
}

export function randomToken(): string { return randomBytes(32).toString("hex"); }
export function randomCode(): string { return randomBytes(16).toString("hex"); }
export function tokenHash(token: string): string {
  if (!/^[a-f0-9]{64}$/.test(token)) throw new AttributionError("Invalid financial invite", 400);
  return createHash("sha256").update(token).digest("hex");
}
export function validFinancialCode(value: string): boolean { return /^[a-f0-9]{32}$/.test(value); }
export function canonicalWallet(value: unknown): string {
  if (typeof value !== "string") throw new AttributionError("Invalid Solana wallet", 400);
  try {
    const bytes = bs58.decode(value);
    if (bytes.length !== 32 || bs58.encode(bytes) !== value) throw new Error("invalid");
    // External ownership requires an Ed25519 signing key; signatures are checked separately.
    return value;
  } catch { throw new AttributionError("Invalid Solana wallet", 400); }
}
export function financialEnvironment(): string {
  const environment = process.env.REFERRAL_ATTRIBUTION_ENVIRONMENT;
  if (!environment || !/^[a-z0-9-]{1,40}$/.test(environment)) {
    throw new AttributionError("Financial attribution environment is not configured", 503);
  }
  return environment;
}
export interface WalletChallenge {
  id: string;
  did: string;
  wallet: string;
  nonce: string;
  domain: string;
  environment: string;
  expires_at: string;
  consumed_at: string | null;
}
export function walletChallengeMessage(challenge: WalletChallenge): string {
  return ["FunMarket financial referral wallet ownership", `Domain: ${challenge.domain}`,
    `Environment: ${challenge.environment}`, "Purpose: bind-wallet-to-financial-identity",
    `Identity: ${challenge.did}`, `Wallet: ${challenge.wallet}`, `Challenge: ${challenge.id}`,
    `Nonce: ${challenge.nonce}`, `Expires: ${challenge.expires_at}`,
    "This is a message signature. It does not submit a transaction or move funds."].join("\n");
}
export function verifyChallenge(challenge: WalletChallenge, signature: string, did: string,
  environment: string, now = new Date()): boolean {
  if (challenge.did !== did || challenge.domain !== financialOrigin()
    || challenge.environment !== environment || challenge.consumed_at
    || !Number.isFinite(Date.parse(challenge.expires_at)) || Date.parse(challenge.expires_at) <= now.getTime()) return false;
  try {
    const key = bs58.decode(canonicalWallet(challenge.wallet));
    const signed = bs58.decode(signature);
    return signed.length === 64 && nacl.sign.detached.verify(
      new TextEncoder().encode(walletChallengeMessage(challenge)), signed, key);
  } catch { return false; }
}

// The cookie is capture evidence only. Identity always comes from the verified bearer token.
export function inviteCookie(request: Request): string | null {
  const name = financialInviteCookieOptions().name;
  const match = (request.headers.get("cookie") || "").split(";")
    .map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  if (!match) return null;
  const value = match.slice(name.length + 1);
  return /^[a-f0-9]{64}$/.test(value) ? value : null;
}
export function requireSameOrigin(request: Request): void {
  requireFinancialHost(request);
  const origin = request.headers.get("origin");
  const site = request.headers.get("sec-fetch-site");
  if (origin !== financialOrigin() || (site && site !== "same-origin")) {
    throw new AttributionError("Financial enrollment requires the approved same origin", 403);
  }
}
