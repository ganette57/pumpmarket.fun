import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { supabaseServer } from "@/lib/supabaseServer";
import { financialCluster } from "../attribution/security";
import { assertFinancialNetwork, financialRpc } from "../network";
import { buildUnsignedPayout, validatePayoutIntent, type PayoutIntent } from "./verification";
import type { Connection } from "@solana/web3.js";
export interface ExternalPayoutPackage {
  version: 1; intent: PayoutIntent; unsignedTransaction: string; lastValidBlockHeight: number; expires: number;
}
function mac(payload: string): Buffer {
  const secret = process.env.ADMIN_SESSION_SECRET;
  if (!secret?.trim()) throw new Error("Payout package authorization unavailable");
  return createHmac("sha256", secret).update(`referral-external-payout-v1\0${payload}`).digest();
}
export async function readApprovedPayout(payoutId: string): Promise<PayoutIntent> {
  const { data, error } = await supabaseServer().rpc("referral_read_approved_payout_plan", {
    payout_id_in: payoutId, cluster_in: financialCluster(),
  });
  if (error || !data) throw new Error("Approved payout plan unavailable");
  validatePayoutIntent(data);
  return data;
}
export async function exportPayoutPackage(intent: PayoutIntent, rpc: Connection = financialRpc(intent.cluster), now = Date.now()) {
  if (process.env.REFERRAL_PAYOUT_PREPARATION_ENABLED !== "true" || process.env.REFERRAL_PAYOUT_TREASURY !== intent.source
    || intent.cluster !== financialCluster()) throw new Error("External payout preparation is disabled");
  await assertFinancialNetwork(rpc, intent.cluster);
  const head = await rpc.getLatestBlockhash("finalized");
  const tx = buildUnsignedPayout(intent, head.blockhash, head.lastValidBlockHeight);
  const proposed = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString("base64");
  // Pin BEFORE exposing signable bytes. Re-export must not create a second
  // independently payable message for the same payout, even before submission.
  const { data, error } = await supabaseServer().rpc("referral_pin_external_payout_package", { input_in: {
    payoutId: intent.id, cluster: intent.cluster, source: intent.source, recipient: intent.recipient,
    amountLamports: intent.amountLamports, unsignedTransaction: proposed, blockhash: head.blockhash,
    lastValidBlockHeight: String(head.lastValidBlockHeight),
  } });
  if (error || !data || typeof data.unsignedTransaction !== "string" || !/^[0-9]+$/.test(data.lastValidBlockHeight)) throw new Error("External payout package reservation unavailable");
  const pack: ExternalPayoutPackage = { version: 1, intent,
    unsignedTransaction: data.unsignedTransaction,
    lastValidBlockHeight: Number(data.lastValidBlockHeight), expires: Math.floor(now / 1000) + 300 };
  const payload = Buffer.from(JSON.stringify(pack)).toString("base64url");
  return { version: 1, packageToken: `${payload}.${mac(payload).toString("base64url")}` };
}
/** A capability only for this approved public payout plan, never an Admin session. */
export function decodePayoutPackage(token: unknown, now = Date.now()): ExternalPayoutPackage {
  if (typeof token !== "string" || token.length > 4096) throw new Error("Invalid payout package");
  const parts = token.split("."); if (parts.length !== 2) throw new Error("Invalid payout package");
  const provided = Buffer.from(parts[1], "base64url"), expected = mac(parts[0]);
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) throw new Error("Invalid payout package");
  const pack: ExternalPayoutPackage = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
  if (pack.version !== 1 || pack.intent.cluster !== financialCluster() || !Number.isSafeInteger(pack.expires)
    || pack.expires <= Math.floor(now / 1000) || pack.expires > Math.floor(now / 1000) + 300) throw new Error("Expired or mismatched payout package");
  validatePayoutIntent(pack.intent);
  return pack;
}
export async function verifyPayoutPackage(token: unknown, forSigning = false) {
  const pack = decodePayoutPackage(token);
  if (forSigning && process.env.REFERRAL_PAYOUT_PREPARATION_ENABLED !== "true") throw new Error("External signing preparation is disabled");
  const current = await readApprovedPayout(pack.intent.id);
  for (const key of ["id", "cluster", "source", "recipient", "amountLamports", "approvedBy"] as const) {
    if (current[key] !== pack.intent[key]) throw new Error("Payout package no longer matches its approval");
  }
  if (process.env.REFERRAL_PAYOUT_TREASURY !== current.source
    || (forSigning && current.payoutStatus !== "approved")) throw new Error("Payout is no longer available for signing");
  const rpc = financialRpc(current.cluster);
  await assertFinancialNetwork(rpc, current.cluster);
  const { Transaction } = await import("@solana/web3.js");
  const tx = Transaction.from(Buffer.from(pack.unsignedTransaction, "base64"));
  if (!tx.recentBlockhash || !tx.serializeMessage().equals(buildUnsignedPayout(pack.intent, tx.recentBlockhash, pack.lastValidBlockHeight).serializeMessage())
    || !(await rpc.isBlockhashValid(tx.recentBlockhash, { commitment: "finalized" })).value
    || await rpc.getBlockHeight("finalized") > pack.lastValidBlockHeight) throw new Error("Payout package blockhash expired or altered");
  return { ...pack, intent: current };
}
