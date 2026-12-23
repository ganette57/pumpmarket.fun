import "server-only";

import { supabaseServer } from "@/lib/supabaseServer";
import type { ReferralCluster } from "./core";
import type { ReconciliationCandidate, ReconciliationOutcome } from "./reconciliation";
import { assertClusterNetwork } from "../network";

export async function enqueueReferralCandidates(cluster: ReferralCluster, candidates: readonly ReconciliationCandidate[]): Promise<void> {
  if (candidates.length > 100) throw new RangeError("candidate batch exceeds 100");
  await assertClusterNetwork(cluster);
  const supabase = supabaseServer();
  const { error } = await supabase.from("referral_indexer_transactions").upsert(
    candidates.map((candidate) => ({ cluster, signature: candidate.signature, slot: candidate.slot.toString(), status: "pending" })),
    { onConflict: "cluster,signature", ignoreDuplicates: true },
  );
  if (error) throw new Error(`Unable to enqueue referral candidates: ${error.message}`);
}

export async function claimReferralCandidates(cluster: ReferralCluster, limit = 20): Promise<ReconciliationCandidate[]> {
  await assertClusterNetwork(cluster);
  const { data, error } = await supabaseServer().rpc("referral_claim_indexer_transactions", { cluster_in: cluster, limit_in: limit });
  if (error) throw new Error(`Unable to claim referral candidates: ${error.message}`);
  return (data ?? []).map((row: { signature: string; slot: string | number }) => ({ signature: row.signature, slot: BigInt(row.slot) }));
}

export async function recordReferralOutcome(cluster: ReferralCluster, outcome: ReconciliationOutcome): Promise<void> {
  const terminal = outcome.state === "processed" || outcome.state === "ignored" || outcome.state === "failed";
  const retryAt = outcome.state === "retry" ? new Date(Date.now() + 60_000).toISOString() : null;
  const { error } = await supabaseServer().from("referral_indexer_transactions").update({
    slot: outcome.slot.toString(), status: outcome.state, last_error: outcome.error ?? null, next_retry_at: retryAt,
    processed_at: terminal ? new Date().toISOString() : null,
  }).eq("cluster", cluster).eq("signature", outcome.signature);
  if (error) throw new Error(`Unable to record referral outcome: ${error.message}`);
}

export async function advanceReferralCheckpoint(cluster: ReferralCluster, programId: string, candidate: ReconciliationCandidate): Promise<boolean> {
  const { data, error } = await supabaseServer().rpc("referral_advance_indexer_checkpoint", {
    cluster_in: cluster, program_id_in: programId, finalized_slot_in: candidate.slot.toString(), finalized_signature_in: candidate.signature,
  });
  if (error) throw new Error(`Unable to advance referral checkpoint: ${error.message}`);
  return Boolean(data);
}
