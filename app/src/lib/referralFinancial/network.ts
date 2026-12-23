import "server-only";

import { Connection } from "@solana/web3.js";
import type { ReferralCluster } from "./indexer/core";

export interface GenesisRpc { getGenesisHash(): Promise<string> }
const VALIDATION_TTL_MS = 15_000;
const validated = new WeakMap<GenesisRpc, { expected: string; scope: string; expires: number; result: Promise<string> }>();
const connections = new Map<ReferralCluster, { url: string; rpc: Connection }>();
const fallbacks = new Map<ReferralCluster, { key: string; rpcs: readonly Connection[] }>();

function boundedConnection(url: string): Connection {
  return new Connection(url, { commitment: "finalized", disableRetryOnRateLimit: true,
    fetch: (async (input, init) => fetch(input as Parameters<typeof fetch>[0], {
      ...init, signal: AbortSignal.timeout(8_000),
    } as RequestInit)) as import("@solana/web3.js").FetchFn });
}

/** No implicit vendor, mainnet endpoint, browser URL or credential fallback. */
export function financialRpcFallbacks(cluster: ReferralCluster): readonly Connection[] {
  expectedFinancialGenesis(cluster);
  const value = process.env[`REFERRAL_SOLANA_RPC_FALLBACKS_${cluster === "devnet" ? "DEVNET" : "MAINNET"}`];
  if (!value) return [];
  let urls: string[];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.length > 2 || parsed.some(item => typeof item !== "string")) throw new Error();
    urls = parsed as string[];
    for (const raw of urls) {
      const url = new URL(raw);
      if (raw !== raw.trim() || url.protocol !== "https:" || url.username || url.password || url.hash) throw new Error();
    }
    if (new Set(urls.map(url => new URL(url).href)).size !== urls.length) throw new Error();
  } catch { throw new Error("Invalid financial fallback RPC configuration"); }
  const prior = fallbacks.get(cluster);
  if (prior?.key === value) return prior.rpcs;
  const rpcs = urls.map(boundedConnection);
  fallbacks.set(cluster, { key: value, rpcs });
  return rpcs;
}

export function financialRpcCandidates(cluster: ReferralCluster, preferred?: Connection): readonly Connection[] {
  const candidates = [preferred ?? financialRpc(cluster), ...financialRpcFallbacks(cluster)];
  return candidates.filter((candidate, index) => !candidates.slice(0, index).some(prior => prior === candidate
    || (prior.rpcEndpoint && candidate.rpcEndpoint && prior.rpcEndpoint === candidate.rpcEndpoint)));
}

export function isFinancialGenesisMismatch(error: unknown): boolean {
  const value = error as { message?: string; diagnosticCode?: string } | null;
  return value?.message === "Financial RPC cluster mismatch" || value?.diagnosticCode === "GENESIS_MISMATCH";
}

export async function verifiedFinancialRpc(cluster: ReferralCluster): Promise<Connection> {
  for (const rpc of financialRpcCandidates(cluster)) {
    try { await assertFinancialNetwork(rpc, cluster); return rpc; }
    catch (error) { if (isFinancialGenesisMismatch(error)) throw error; }
  }
  throw new Error("No verified financial RPC available");
}

export function expectedFinancialGenesis(cluster: ReferralCluster): string {
  if (cluster !== "devnet" && cluster !== "mainnet-beta") throw new Error("Invalid financial cluster");
  const value = process.env[`REFERRAL_SOLANA_GENESIS_${cluster === "devnet" ? "DEVNET" : "MAINNET"}`];
  if (!value || value.trim() !== value || !value.trim()) throw new Error(`Missing expected financial genesis for ${cluster}`);
  return value;
}

/** Cache is bound to the exact RPC object, expected pin and cluster, never a hostname alone.
 * Failures are evicted. Expiry uses a monotonic clock, including time spent in flight. */
export async function verifyRpcGenesis(rpc: GenesisRpc, expected: string, scope: string): Promise<string> {
  if (!expected || expected.trim() !== expected) throw new Error("Expected cluster genesis hash is required");
  const now = performance.now();
  const prior = validated.get(rpc);
  if (prior && prior.expected === expected && prior.scope === scope && prior.expires > now) return prior.result;
  const entry = { expected, scope, expires: now + VALIDATION_TTL_MS, result: Promise.resolve("") };
  entry.result = (async () => {
    const actual = await rpc.getGenesisHash();
    if (actual !== expected) throw new Error("Financial RPC cluster mismatch");
    return actual;
  })();
  validated.set(rpc, entry);
  try { return await entry.result; }
  catch (error) { if (validated.get(rpc) === entry) validated.delete(rpc); throw error; }
}

export function assertFinancialNetwork(rpc: GenesisRpc, cluster: ReferralCluster): Promise<string> {
  return verifyRpcGenesis(rpc, expectedFinancialGenesis(cluster), cluster);
}

export function financialRpc(cluster: ReferralCluster): Connection {
  expectedFinancialGenesis(cluster); // Missing pin fails before constructing/using the RPC.
  const url = process.env[`REFERRAL_SOLANA_RPC_${cluster === "devnet" ? "DEVNET" : "MAINNET"}`];
  if (!url) throw new Error(`Missing server-only RPC URL for ${cluster}`);
  const prior = connections.get(cluster);
  if (prior?.url === url) return prior.rpc;
  const rpc = boundedConnection(url);
  connections.set(cluster, { url, rpc });
  return rpc;
}

export async function assertClusterNetwork(cluster: ReferralCluster): Promise<void> {
  await assertFinancialNetwork(financialRpc(cluster), cluster);
}
