import "server-only";

import { adminWalletFromRequest, getAdminPassword } from "@/lib/admin";
import { supabaseServer } from "@/lib/supabaseServer";
import { issueAdminWalletProof, verifyAdminWalletProof } from "./walletProof";
import { AttributionError, canonicalWallet, financialCluster, requireSameOrigin } from "../attribution/security";
import { financialProject, FINANCIAL_PROD_PROJECT } from "../deployment";
import { referralIndexerMode } from "../indexer/config";
import { decodePayoutPackage, exportPayoutPackage, verifyPayoutPackage } from "../payouts/external";
import { executeSignedPayout, reconcilePayout } from "../payouts/execution";
import type { PayoutIntent } from "../payouts/verification";
import { manualReferralBatch, referralProcessingStatus } from "../indexer/automatic";

const DEV_URL = "https://gvdgsulnogkmtdbwftcs.supabase.co";
const actions = new Set(["calculate_commissions", "overview", "referrer_details", "prepare", "approve", "reject", "set_minimum", "export_payout", "submit_payout", "reconcile_payout"]);

export async function financialAdminCommand(request: Request, body: Record<string, unknown>, challengeOnly = false) {
  requireSameOrigin(request);
  const cluster = financialCluster();
  const production = cluster === "mainnet-beta" && financialProject() === FINANCIAL_PROD_PROJECT;
  // Opt-in is scoped to the known DEV project; never infer PROD from a URL.
  if (production ? process.env.REFERRAL_ADMIN_ENABLED !== "true" : (process.env.REFERRAL_ADMIN_DEV_ENABLED !== "true" || cluster !== "devnet"
    || process.env.SUPABASE_URL !== DEV_URL || process.env.NEXT_PUBLIC_SUPABASE_URL !== DEV_URL
    || process.env.REFERRAL_PG_PROJECT_REF !== "gvdgsulnogkmtdbwftcs"
    || (process.env.REFERRAL_INDEXER_MODE !== "DISABLED" && !(process.env.REFERRAL_DEVNET_COMMISSION_ENABLED === "true"
      && process.env.REFERRAL_INDEXER_MODE === "ENABLED" && process.env.REFERRAL_FINANCIAL_ENABLE_ACK === "verified-attribution-v1")))) {
    throw new AttributionError("Financial administration is not configured for DEV", 503);
  }
  if (production) referralIndexerMode();
  if (!getAdminPassword()) {
    throw new AttributionError("Financial admin authorization is not configured", 503);
  }
  // Existing signed Admin session PLUS independent Ed25519 proof by its wallet.
  // No browser-supplied wallet or Privy identity is accepted as authority.
  const wallet = await adminWalletFromRequest(request);
  if (!wallet) throw new AttributionError("Admin session required", 403);
  const action = body.action;
  if (typeof action !== "string" || !actions.has(action)) throw new AttributionError("Unsupported financial admin action", 400);
  const input: Record<string, unknown> = { cluster };
  // All authority fields are reconstructed server-side, never forwarded.
  if (action === "calculate_commissions") {
    if (!production || body.confirm !== "CALCULATE_VERIFIED_MAINNET_NO_PAYOUT")
      throw new AttributionError("Explicit Mainnet calculation confirmation required", 400);
    input.confirm = "CALCULATE_VERIFIED_MAINNET_NO_PAYOUT";
  } else if (["export_payout", "submit_payout", "reconcile_payout"].includes(action)) {
    if (typeof body.payoutId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.payoutId)) throw new AttributionError("Invalid payout", 400);
    input.payoutId = body.payoutId;
    if (action === "submit_payout") {
      if (body.confirm !== "BROADCAST_APPROVED_REFERRAL_PAYMENT" || typeof body.signedTransaction !== "string" || body.signedTransaction.length > 2000) throw new AttributionError("Explicit broadcast confirmation required", 400);
      const pack = decodePayoutPackage(body.packageToken);
      if (pack.intent.id !== body.payoutId || pack.intent.cluster !== cluster) throw new AttributionError("Payout package mismatch", 400);
      input.packageToken = body.packageToken; input.signedTransaction = body.signedTransaction;
    }
  } else if (action === "referrer_details") {
    input.referrerWallet = canonicalWallet(body.referrerWallet);
    const offset = body.offset ?? 0;
    if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0 || offset > 10000) throw new AttributionError("Invalid pagination", 400);
    input.offset = offset;
  } else if (action === "overview") {
    if (body.wallet !== undefined && body.wallet !== "") input.wallet = canonicalWallet(body.wallet);
    if (body.status !== undefined && body.status !== "") {
      if (!["pending", "available", "reserved", "paid", "cancelled"].includes(String(body.status))) throw new AttributionError("Invalid status", 400);
      input.status = body.status;
    }
    for (const name of ["limit", "offset"] as const) if (body[name] !== undefined) {
      const value = body[name];
      if (typeof value !== "number" || !Number.isInteger(value) || value < (name === "limit" ? 1 : 0)
        || value > (name === "limit" ? 50 : 10000)) throw new AttributionError("Invalid pagination", 400);
      input[name] = value;
    }
  } else {
    if (body.confirm !== (production ? "FINANCIAL_DECISION_NO_TRANSFER" : "DEV_PREPARATION_NO_TRANSFER")) throw new AttributionError(production ? "Explicit financial preparation confirmation required" : "Explicit DEV preparation confirmation required", 400);
    if (action === "prepare") {
      if (typeof body.cutoff !== "string" || !Number.isFinite(Date.parse(body.cutoff))) throw new AttributionError("Invalid cutoff", 400);
      input.cutoff = new Date(body.cutoff).toISOString();
    } else if (action === "set_minimum") {
      if (typeof body.minimumLamports !== "string" || !/^[1-9][0-9]{0,18}$/.test(body.minimumLamports)
        || BigInt(body.minimumLamports) < BigInt(10000000)
        || BigInt(body.minimumLamports) > BigInt("9223372036854775807")) throw new AttributionError("Minimum must be at least 0.01 SOL in integer lamports", 400);
      input.minimumLamports = body.minimumLamports;
    } else {
      if (typeof body.batchId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.batchId)) throw new AttributionError("Invalid batch", 400);
      input.batchId = body.batchId;
      if (action === "reject") {
        if (typeof body.reason !== "string" || body.reason.trim().length < 1 || body.reason.length > 500) throw new AttributionError("Decision reason required", 400);
        input.reason = body.reason.trim();
      }
    }
  }
  canonicalWallet(wallet);
  const command = { action, input };
  if (challengeOnly) return issueAdminWalletProof(request, wallet, command);
  const proof = verifyAdminWalletProof(request, wallet, command, body.proofToken, body.proofSignature);
  // A five-minute, session/command-bound signature authorizes only consecutive
  // short calculation batches. SQL records its nonce and serializes every batch.
  // It cannot authorize a payment or any other administrative command.
  if (action === "calculate_commissions") return manualReferralBatch({ ...proof, actor: `wallet:${wallet}` });
  const { data, error } = await supabaseServer().rpc("referral_financial_wallet_admin_command", {
    action_in: action, input_in: input, actor_in: `wallet:${wallet}`,
    nonce_in: proof.nonce, expires_in: proof.expires,
  });
  if (error) {
    // Fixed business codes only, never raw SQL messages or provider details.
    const messages: Record<string, string> = {
      "blocked commissions require review before preparation": "Blocked commissions require review before preparation",
      "blocked batch cannot be approved": "Blocked batch cannot be approved",
      "no eligible beneficiary above minimum": "No eligible beneficiary above minimum",
      "DEV preparation requires all commissions disabled": "Commissions must remain disabled for DEV preparation",
      "only a draft payout batch can be approved": "Batch is no longer a draft; refresh before deciding",
      "processing or terminal payout batch cannot be cancelled": "Batch can no longer be rejected here",
    };
    throw new AttributionError(messages[error.message] || "Financial administration unavailable; refresh before retrying", messages[error.message] ? 409 : 503);
  }
  if (action === "export_payout") return { ok: true, paymentExecuted: false, package: await exportPayoutPackage(data as PayoutIntent) };
  if (action === "submit_payout") {
    const pack = await verifyPayoutPackage(body.packageToken);
    return { ok: true, broadcastRequested: true, ...await executeSignedPayout(pack.intent, body.signedTransaction as string, pack.lastValidBlockHeight) };
  }
  if (action === "reconcile_payout") {
    const plan = data as PayoutIntent & { transactionSignature: string | null };
    if (!plan.transactionSignature) throw new AttributionError("No submitted signature to reconcile", 409);
    return { ok: true, paymentExecuted: false, reconciled: await reconcilePayout(plan, plan.transactionSignature) };
  }
  if (action === "overview") return { ...data, processing: production ? await referralProcessingStatus() : null,
    externalPreparationEnabled: process.env.REFERRAL_PAYOUT_PREPARATION_ENABLED === "true"
    && !!process.env.REFERRAL_PAYOUT_TREASURY?.trim(), serverBroadcastEnabled: process.env.REFERRAL_PAYOUT_EXECUTION_ENABLED === "true"
    && process.env.REFERRAL_PAYOUT_ENABLE_ACK === "approved-weekly-payout-v1" };
  return data;
}
