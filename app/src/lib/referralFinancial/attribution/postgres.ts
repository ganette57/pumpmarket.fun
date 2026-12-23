import "server-only";

import { createHash, X509Certificate } from "node:crypto";
import { checkServerIdentity } from "node:tls";
import type { Pool, PoolConfig } from "pg";
import { AttributionError } from "./security";
import { financialProject } from "../deployment";

// This installation is approved for DEV only. PROD requires a separate review.
const DEV_PROJECT_REF = "gvdgsulnogkmtdbwftcs";
const VERIFIER = "referral_attribution_verifier";
type FinancialLogin = "referral_financial_login_a" | "referral_financial_login_b";
type Environment = Readonly<Record<string, string | undefined>>;
const actions = new Set(["capture", "enroll", "challenge", "read_challenge", "prove_wallet",
  "revoke_wallet", "prepare_eligibility", "observe_head", "open_eligibility", "flag_review", "summary"]);
const unavailable = () => new AttributionError("Dedicated financial database unavailable", 503);

export interface FinancialConnection {
  query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  release(destroy?: boolean): void;
}
export interface FinancialPool { connect(): Promise<FinancialConnection> }

/** No URI, pg environment defaults, administrative login, JWT or Supabase fallback. */
export function financialPostgresConfig(env: Environment = process.env): { options: PoolConfig; login: FinancialLogin } {
  let approvedProject: string;
  try { approvedProject = financialProject(env); } catch { throw unavailable(); }
  const host = env.REFERRAL_PG_HOST;
  const user = env.REFERRAL_PG_USER;
  const password = env.REFERRAL_PG_PASSWORD;
  const project = env.REFERRAL_PG_PROJECT_REF;
  const ca = env.REFERRAL_PG_CA_CERT?.replace(/\\n/g, "\n");
  if (!host || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.pooler\.supabase\.com$/.test(host)
    || project !== approvedProject || env.REFERRAL_PG_DATABASE !== "postgres"
    || env.REFERRAL_PG_PORT !== "6543" || !password?.trim() || password.length > 4096
    || !user || !new RegExp(`^referral_financial_login_[ab]\\.${approvedProject}$`).test(user)
    || !ca || ca.length > 65536 || env.NODE_TLS_REJECT_UNAUTHORIZED === "0"
    // pg's val() treats empty/false options as absent. Reject these ambient
    // startup overrides rather than letting PGOPTIONS choose a session role.
    || env.PGOPTIONS || env.PGREPLICATION || env.PGBINARY || env.NODE_PG_FORCE_NATIVE) throw unavailable();
  try {
    const certificates = ca.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g);
    if (!certificates?.length || ca.replace(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g, "").trim()) throw unavailable();
    for (const pem of certificates) {
      const certificate = new X509Certificate(pem);
      if (!certificate.ca || Date.parse(certificate.validFrom) > Date.now()
        || Date.parse(certificate.validTo) <= Date.now()) throw unavailable();
    }
  } catch { throw unavailable(); }
  return {
    login: user.split(".")[0] as FinancialLogin,
    options: {
      host, user, password, database: "postgres", port: 6543,
      ssl: { ca, rejectUnauthorized: true, servername: host, checkServerIdentity, minVersion: "TLSv1.2" },
      options: "", client_encoding: "UTF8", sslnegotiation: "postgres", pipeline: false,
      application_name: "funmarket-referral-attribution",
      max: 1, connectionTimeoutMillis: 5000, idleTimeoutMillis: 10000,
      maxLifetimeSeconds: 60, allowExitOnIdle: true,
      query_timeout: 10000, keepAlive: true,
    },
  };
}

// Only reviewed constant messages can escape the DB boundary. Never expose detail,
// hint, constraint names, SQL, driver stacks, DSNs or connection error messages.
const businessMessages = new Set([
  "financial object input required", "verified Privy DID required", "financial wallet required",
  "eligibility is missing or closed", "financial environment mismatch",
  "wallet belongs to a different financial identity", "wallet revoked; fresh ownership challenge required",
  "invalid or expired financial capture", "same-identity self-referral", "same-wallet self-referral",
  "referrer payout wallet has no active ownership proof", "financial referrer is immutable",
  "enroll identity first", "wallet belongs to another identity", "too many financial wallet challenges",
  "unknown ownership challenge", "expired or consumed ownership challenge", "signature evidence required",
  "wallet not owned", "wallet ownership is not active", "unconfigured or mismatched cluster genesis",
  "closed or stale financial eligibility", "ownership proof revoked", "a later finalized boundary is required",
  "unknown financial attribution action", "immutable ownership proof", "immutable or consumed challenge",
  "immutable eligibility evidence",
  "financial origin is not configured", "financial origin mismatch", "financial cluster is not approved",
]);
function businessError(error: unknown): AttributionError | null {
  if (!error || typeof error !== "object") return null;
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (code === "P0001" && typeof message === "string" && businessMessages.has(message)) return new AttributionError(message, 409);
  if (code === "P0002" && message === "unknown financial invite") return new AttributionError(message, 404);
  if (code === "42501") return new AttributionError("Financial attribution operation is not authorized", 403);
  if (["23505", "23503", "23514", "23502", "22P02"].includes(String(code))) {
    return new AttributionError("Financial attribution input conflicts with existing or invalid data", 409);
  }
  return null;
}

async function assertIdentity(client: FinancialConnection, login: FinancialLogin, active: string = login) {
  const { rows } = await client.query("SELECT session_user::text AS session_role, current_user::text AS active_role");
  if (rows.length !== 1 || rows[0].session_role !== login || rows[0].active_role !== active) throw unavailable();
}

/** Exported factory permits isolated tests without creating any network client. */
export function financialPostgresAdapter(pool: FinancialPool, login: FinancialLogin) {
  if (login !== "referral_financial_login_a" && login !== "referral_financial_login_b") throw unavailable();
  return {
    async command<T>(action: string, input: Record<string, unknown>): Promise<T> {
      if (!actions.has(action) || !input || typeof input !== "object" || Array.isArray(input)) {
        throw new AttributionError("Unsupported financial command input", 400);
      }
      let serialized: string;
      try {
        serialized = JSON.stringify(input);
        if (typeof serialized !== "string") throw new Error("invalid input");
      } catch { throw new AttributionError("Invalid financial command input", 400); }
      let client: FinancialConnection | undefined;
      let transactionOpen = false;
      let executing = false;
      let destroy = false;
      try {
        client = await pool.connect();
        // Also attempt cleanup if BEGIN succeeds remotely but its acknowledgement is lost.
        transactionOpen = true;
        await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
        await assertIdentity(client, login);
        await client.query("SET LOCAL search_path = pg_catalog");
        await client.query("SET LOCAL statement_timeout = '5000ms'");
        await client.query("SET LOCAL lock_timeout = '2000ms'");
        await client.query("SET LOCAL idle_in_transaction_session_timeout = '5000ms'");
        await client.query("SET LOCAL ROLE referral_attribution_verifier");
        await assertIdentity(client, login, VERIFIER);
        executing = true;
        const result = await client.query(
          "SELECT public.referral_attribution_command($1::text, $2::jsonb) AS result", [action, serialized]);
        executing = false;
        if (result.rows.length !== 1 || !Object.prototype.hasOwnProperty.call(result.rows[0], "result")) throw unavailable();
        await client.query("COMMIT");
        transactionOpen = false;
        // SET LOCAL is reset by PostgreSQL at transaction end. Also check the
        // frontend's next borrowed Supavisor backend; never release a raised role.
        await assertIdentity(client, login);
        return result.rows[0].result as T;
      } catch (error) {
        let clean = false;
        if (transactionOpen && client) {
          try {
            await client.query("ROLLBACK");
            await assertIdentity(client, login);
            clean = true;
          } catch { /* discard below; never log driver errors */ }
        }
        const known = executing && clean ? businessError(error) : null;
        destroy = !known;
        // No retry, including COMMIT uncertainty or a failed post-COMMIT check.
        throw known ?? unavailable();
      } finally {
        try { client?.release(destroy); } catch { throw unavailable(); }
      }
    },
  };
}

let cached: { fingerprint: string; pool: Pool; adapter: ReturnType<typeof financialPostgresAdapter> } | undefined;
function createPool(options: PoolConfig): Pool {
  // Both application and diagnostics use this one driver/TLS connection path.
  const { Pool: PostgresPool } = require("pg") as typeof import("pg");
  const pool = new PostgresPool(options);
  pool.on("error", () => { /* pg removes failed idle clients; no secret-bearing logging */ });
  return pool;
}

/** Dedicated diagnostic lifetime: never borrow/end the application's cached pool. */
export function createFinancialPostgresPool(env: Environment = process.env): { pool: Pool; login: FinancialLogin } {
  try {
    const { options, login } = financialPostgresConfig(env);
    return { pool: createPool(options), login };
  } catch { throw unavailable(); }
}

function retire() {
  const previous = cached;
  cached = undefined;
  // end waits for acquired clients; in-flight transactions are not interrupted.
  if (previous) void previous.pool.end().catch(() => {});
}

export function attributionPostgres() {
  try {
    // Revalidate every call, even with a cached pool; removal of config fails closed.
    const { options, login } = financialPostgresConfig();
    const fingerprint = createHash("sha256").update(JSON.stringify(options)).digest("hex");
    if (cached?.fingerprint === fingerprint) return cached.adapter;
    retire();
    // Load only after config validation, so pg cannot select its optional native
    // transport from ambient environment at module import time.
    const pool = createPool(options);
    const adapter = financialPostgresAdapter(pool, login);
    cached = { fingerprint, pool, adapter };
    return adapter;
  } catch { retire(); throw unavailable(); }
}
