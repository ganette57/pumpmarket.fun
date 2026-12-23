import "server-only";
import { PublicKey } from "@solana/web3.js";
import { supabaseServer } from "@/lib/supabaseServer";
import { financialRpcCandidates, assertFinancialNetwork, isFinancialGenesisMismatch } from "../network";
import { recordReferralOutcome } from "./queue";
import { processReferralSignature } from "./service";
import type { ReferralCluster } from "./core";

interface ActivityJob { cluster: ReferralCluster; wallet: string; head_signature: string | null;
  before_signature: string | null; forward_before: string | null; forward_head: string | null; backfill_complete: boolean; lease: string }

/** Persist verified activity even while accrual is disabled. No payer/signer here. */
export async function syncReferralActivity(did: string, environment: string, cluster: ReferralCluster) {
  // Production accounting is processed only by the signed Admin calculation.
  // Do not let a user's dashboard claim/finish queue rows ahead of that snapshot.
  if (cluster === "mainnet-beta") return { status: "manual_admin_required", processed: 0 };
  if (process.env.REFERRAL_ACTIVITY_ENABLED !== "true") return { status: "disabled", processed: 0 };
  const db = supabaseServer();
  const { data, error } = await db.rpc("referral_claim_activity_job", { did_in: did, environment_in: environment, cluster_in: cluster });
  if (error) throw new Error("Activity migration or permission unavailable");
  if (!data) return { status: "up_to_date_or_busy", processed: 0 };
  const job = data as ActivityJob;
  if (job.cluster !== cluster) throw new Error("Activity cluster mismatch");
  const rpcs = financialRpcCandidates(cluster);
  // Enqueue before advancing discovery cursors; a crash cannot lose discovered work.
  async function discover(before?: string, until?: string) {
    let best: Awaited<ReturnType<(typeof rpcs)[number]["getSignaturesForAddress"]>> | null = null;
    for (const rpc of rpcs) {
      try {
        await assertFinancialNetwork(rpc, cluster);
        const rows = await rpc.getSignaturesForAddress(new PublicKey(job.wallet), { limit: 20, before, until }, "finalized");
        if (rows.some(row => !Number.isSafeInteger(row.slot) || row.slot < 0 || !row.signature
          || row.confirmationStatus !== "finalized")) throw new Error("Invalid finalized history");
        if (best === null || rows.length > best.length) best = rows;
        if (rows.length === 20) break;
      } catch (e) { if (isFinancialGenesisMismatch(e) || (e instanceof Error && e.message === "Invalid finalized history")) throw e; }
    }
    if (best === null) throw new Error("Finalized history unavailable");
    const queued = await db.rpc("referral_enqueue_activity", { cluster_in: cluster, wallet_in: job.wallet,
      rows_in: best.filter(row => !row.err).map(row => ({ signature: row.signature, slot: String(row.slot) })) });
    if (queued.error) throw new Error("Activity discovery queue unavailable");
    return best;
  }
  let head = job.head_signature, before = job.before_signature, complete = job.backfill_complete;
  let forwardBefore = job.forward_before, forwardHead = job.forward_head;
  // Forward pagination is separate from historical backfill: even a gap larger
  // than one page is exhausted before the head advances, without skipping trades.
  const recent = await discover(forwardBefore || undefined, head || undefined);
  if (!head) { head = recent[0]?.signature || null; before = recent.at(-1)?.signature || null; complete = recent.length < 20; }
  else if (recent.length < 20) { head = forwardHead || recent[0]?.signature || head; forwardBefore = null; forwardHead = null; }
  else { forwardHead ||= recent[0].signature; forwardBefore = recent.at(-1)!.signature; }
  if (!complete && before) { const older = await discover(before); before = older.at(-1)?.signature || before; complete = older.length < 20; }
  await db.rpc("referral_complete_activity_job", { input_in: { cluster, wallet: job.wallet, lease: job.lease,
    head, before, forwardBefore, forwardHead, backfillComplete: complete } }).then(({ error: failure }) => { if (failure) throw new Error("Activity checkpoint unavailable"); });
  const claimed = await db.rpc("referral_claim_activity_transactions", { cluster_in: cluster, wallet_in: job.wallet });
  if (claimed.error) throw new Error("Activity queue claim unavailable");
  const candidates = ((claimed.data || []) as { signature: string; slot: string }[]).map(row => ({ signature: row.signature, slot: BigInt(row.slot) }));
  let processed = 0;
  for (const candidate of candidates) {
    try {
      const result = await processReferralSignature(cluster, candidate.signature, undefined, true);
      if (!("verifiedSlot" in result)) throw new Error("Activity verification unavailable");
      await recordReferralOutcome(cluster, { signature: candidate.signature, slot: result.verifiedSlot,
        state: result.status === "processed" ? "processed" : "ignored" });
      processed++;
    } catch {
      await recordReferralOutcome(cluster, { ...candidate, state: "retry", error: "verified_financial_evidence_unavailable" });
    }
  }
  // Fresh transactions take priority over archive enrichment. Each existing
  // wallet lease permits at most two metadata replays, always in forced DRY_RUN.
  if (!candidates.length) {
    const missing = await db.rpc("referral_missing_activity_details", { did_in: did, environment_in: environment, cluster_in: cluster, wallet_in: job.wallet });
    if (missing.error) throw new Error("Activity details migration unavailable");
    for (const row of (missing.data || []) as { signature: string }[]) {
      try { await processReferralSignature(cluster, row.signature, undefined, true, true); }
      catch { /* Verified history stays intact; unavailable amounts are never estimated. */ }
    }
  }
  return { status: "synced", processed };
}
