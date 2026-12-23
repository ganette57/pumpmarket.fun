import "server-only";

import { randomUUID } from "node:crypto";
import { verifyPrivyToken, readBearerToken, PrivyAuthError } from "../../privyServer";
import type { ReferralCluster } from "../indexer/core";
import { attributionCommand as databaseCommand } from "./database";
import { expectedFinancialGenesis } from "../network";
import type { FinancialSummary } from "../journey/types";
import { boundaryCanOpen, clusterBoundaryRpc, observeBoundary } from "./boundary";
import { AttributionError, canonicalWallet, financialEnvironment, financialOrigin, financialCluster, inviteCookie,
  randomCode, randomToken, tokenHash, verifyChallenge, walletChallengeMessage, type WalletChallenge } from "./security";

function attributionCommand<T = unknown>(action: string, input: Record<string, unknown>): Promise<T> {
  return databaseCommand<T>(action, { ...input, environment: financialEnvironment(), origin: financialOrigin() });
}

export async function financialSummary(request: Request): Promise<FinancialSummary> {
  const identity = await financialIdentity(request);
  const cluster = financialCluster();
  const summary = await attributionCommand<FinancialSummary>("summary", { did: identity.userId, cluster });
  const genesis = expectedFinancialGenesis(cluster);
  for (const wallet of summary.wallets) {
    if (wallet.state === "ready" && wallet.genesis !== genesis) wallet.state = "stale";
  }
  return { ...summary, link: summary.code ? `${financialOrigin()}/r/${summary.code}` : null };
}

export async function financialIdentity(request: Request) {
  const token = readBearerToken(request);
  if (!token) throw new PrivyAuthError("Missing Privy access token");
  return verifyPrivyToken(token);
}

export async function enrollFinancialIdentity(request: Request) {
  const identity = await financialIdentity(request);
  if (!identity.embeddedSolanaAddress) throw new AttributionError("Embedded wallet creation is pending; retry enrollment");
  const cookie = inviteCookie(request);
  return attributionCommand("enroll", { did: identity.userId,
    wallet: canonicalWallet(identity.embeddedSolanaAddress), code: randomCode(),
    capture_hash: cookie ? tokenHash(cookie) : null, environment: financialEnvironment() });
}

export async function issueFinancialChallenge(request: Request, walletInput: unknown) {
  const identity = await financialIdentity(request);
  const challenge = await attributionCommand<WalletChallenge>("challenge", { did: identity.userId,
    wallet: canonicalWallet(walletInput), id: randomUUID(), nonce: randomToken(),
    domain: financialOrigin(), environment: financialEnvironment() });
  return { challengeId: challenge.id, message: walletChallengeMessage(challenge), expiresAt: challenge.expires_at };
}

export async function verifyFinancialChallenge(request: Request, id: unknown, signature: unknown) {
  const identity = await financialIdentity(request);
  if (typeof id !== "string" || typeof signature !== "string" || signature.length > 128) throw new AttributionError("Invalid ownership proof", 400);
  const challenge = await attributionCommand<WalletChallenge>("read_challenge", { did: identity.userId, id });
  if (!verifyChallenge(challenge, signature, identity.userId, financialEnvironment())) throw new AttributionError("Invalid or expired wallet signature", 403);
  return attributionCommand("prove_wallet", { did: identity.userId, id, signature });
}

export async function revokeFinancialWallet(request: Request, wallet: unknown) {
  const identity = await financialIdentity(request);
  return attributionCommand("revoke_wallet", { did: identity.userId, wallet: canonicalWallet(wallet) });
}

export async function establishEligibility(request: Request, walletInput: unknown, clusterInput: unknown) {
  const identity = await financialIdentity(request);
  const wallet = canonicalWallet(walletInput);
  if (clusterInput !== "devnet" && clusterInput !== "mainnet-beta") throw new AttributionError("Invalid financial cluster", 400);
  if (clusterInput !== financialCluster()) throw new AttributionError("Financial cluster is not approved", 403);
  const cluster: ReferralCluster = clusterInput;
  const { rpc, genesis } = clusterBoundaryRpc(cluster);
  // Validate even a previously-ready row; never return it solely on stored state.
  const pending = await attributionCommand<{ id: string; state: string; observed_head: string | null; genesis: string | null }>("prepare_eligibility",
    { did: identity.userId, wallet, cluster });
  if (pending.state === "no_referrer") return pending;
  const observed = await observeBoundary(rpc, genesis);
  if (pending.genesis != null && pending.genesis !== observed.genesisHash) throw new AttributionError("Stored financial eligibility genesis mismatch", 503);
  if (pending.state === "ready") {
    return attributionCommand("open_eligibility", { did: identity.userId, id: pending.id,
      finalized_slot: observed.finalized.toString(), genesis });
  }
  if (pending.observed_head === null) {
    return attributionCommand("observe_head", { did: identity.userId, id: pending.id,
      head: observed.head.toString(), genesis });
  }
  if (!boundaryCanOpen(BigInt(pending.observed_head), observed)) return { ...pending, retryable: true };
  return attributionCommand("open_eligibility", { did: identity.userId, id: pending.id,
    finalized_slot: observed.finalized.toString(), genesis });
}
