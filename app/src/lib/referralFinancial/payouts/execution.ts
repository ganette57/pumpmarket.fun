import "server-only";
import { Transaction, PublicKey, type Connection } from "@solana/web3.js";
import bs58 from "bs58";
import { supabaseServer } from "@/lib/supabaseServer";
import { assertFinancialNetwork, expectedFinancialGenesis, financialRpc } from "../network";
import { buildUnsignedPayout, validatePayoutIntent, verifyFinalizedPayout, type PayoutIntent } from "./verification";

export interface PayoutStore {
  claim(input: Record<string, unknown>): Promise<{ status: string; signature: string }>;
  record(receipt: Awaited<ReturnType<typeof verifyFinalizedPayout>>): Promise<void>;
}
export function payoutExecutionStore(): PayoutStore {
  return {
    async claim(input) {
      const { data, error } = await supabaseServer().rpc("referral_claim_payout_execution", { input_in: input });
      if (error || !data || typeof data.status !== "string" || typeof data.signature !== "string") throw new Error("Payout reservation unavailable; reconcile before retrying");
      return data;
    },
    async record(input) {
      const { error } = await supabaseServer().rpc("referral_record_finalized_payout", { input_in: input });
      if (error) throw new Error("Payout confirmation unavailable; reconcile the same signature");
    },
  };
}
function executionConfigured(intent: PayoutIntent) {
  const env = process.env, project = env.REFERRAL_PAYOUT_PROJECT_REF;
  if (env.REFERRAL_PAYOUT_EXECUTION_ENABLED !== "true" || env.REFERRAL_PAYOUT_ENABLE_ACK !== "approved-weekly-payout-v1"
    || env.REFERRAL_PAYOUT_CLUSTER !== intent.cluster || env.REFERRAL_PAYOUT_TREASURY !== intent.source
    || !project || !/^[a-z]{20}$/.test(project)
    || env.SUPABASE_URL !== `https://${project}.supabase.co` || env.NEXT_PUBLIC_SUPABASE_URL !== env.SUPABASE_URL
    || (intent.cluster === "devnet" ? project !== "gvdgsulnogkmtdbwftcs" : project !== "lrzxrciozsujfpxbazmq")) {
    throw new Error("Payout execution is disabled or inconsistently configured");
  }
  const required = intent.cluster === "devnet" ? "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" : "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
  if (expectedFinancialGenesis(intent.cluster) !== required) throw new Error("Payout genesis pin is not the approved cluster identity");
}
/** Caller obtains a signature externally. This module never handles a private key. */
export async function executeSignedPayout(intent: PayoutIntent, signedBase64: string, lastValidBlockHeight: number,
  store: PayoutStore = payoutExecutionStore(), rpc: Connection = financialRpc(intent.cluster)) {
  executionConfigured(intent);
  validatePayoutIntent(intent);
  if (signedBase64.length > 2000 || Buffer.from(signedBase64, "base64").toString("base64") !== signedBase64) throw new Error("Invalid signed payout encoding");
  const raw = Buffer.from(signedBase64, "base64"), tx = Transaction.from(raw);
  if (!tx.recentBlockhash || !tx.verifySignatures() || tx.signatures.length !== 1 || !tx.signature
    || !tx.serializeMessage().equals(buildUnsignedPayout({ ...intent, batchStatus: "approved", payoutStatus: "approved" }, tx.recentBlockhash, lastValidBlockHeight).serializeMessage())) {
    throw new Error("Signed payout does not match its approved plan");
  }
  const signature = bs58.encode(tx.signature);
  await assertFinancialNetwork(rpc, intent.cluster);
  const [balance, fee, height, valid] = await Promise.all([
    rpc.getBalanceAndContext(new PublicKey(intent.source), "finalized"), rpc.getFeeForMessage(tx.compileMessage(), "finalized"),
    rpc.getBlockHeight("finalized"), rpc.isBlockhashValid(tx.recentBlockhash, { commitment: "finalized" }),
  ]);
  if (!valid.value || !Number.isSafeInteger(height) || height > lastValidBlockHeight
    || !Number.isSafeInteger(balance.value) || balance.value < 0 || !Number.isSafeInteger(balance.context.slot)
    || fee.value === null || !Number.isSafeInteger(fee.value) || fee.value < 0) throw new Error("Expired payout or unsafe treasury evidence");
  // Durable CAS + source-wide funding reservation MUST commit before any broadcast.
  const claimed = await store.claim({ payoutId: intent.id, cluster: intent.cluster, source: intent.source,
    recipient: intent.recipient, amountLamports: intent.amountLamports, signature, signedTransaction: signedBase64,
    blockhash: tx.recentBlockhash, lastValidBlockHeight: String(lastValidBlockHeight),
    balanceSlot: String(balance.context.slot), balanceLamports: String(balance.value), feeLamports: String(fee.value) });
  if (claimed.signature !== signature || !["processing", "uncertain", "confirmed"].includes(claimed.status)) throw new Error("Unexpected payout reservation");
  if (claimed.status === "confirmed") return { status: "confirmed", signature };
  await assertFinancialNetwork(rpc, intent.cluster);
  try {
    const sent = await rpc.sendRawTransaction(raw, { skipPreflight: false, preflightCommitment: "finalized", maxRetries: 0 });
    if (sent !== signature) throw new Error("Unexpected submission acknowledgement");
    return { status: "submitted", signature };
  } catch {
    // Never replace or release a possibly submitted payment. Reconcile this exact
    // signature; rebroadcasting identical signed bytes is idempotent on Solana.
    return { status: "uncertain", signature };
  }
}

/** Read-only chain verification, then exact ledger acknowledgement. No broadcast. */
export async function reconcilePayout(intent: PayoutIntent, signature: string,
  store: PayoutStore = payoutExecutionStore(), rpc: Connection = financialRpc(intent.cluster)) {
  const receipt = await verifyFinalizedPayout(rpc, intent, signature);
  await store.record(receipt);
  return receipt;
}
