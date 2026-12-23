import "server-only";
import { PublicKey } from "@solana/web3.js";
import { supabaseServer } from "@/lib/supabaseServer";
import { financialCluster } from "../attribution/security";
import { verifiedFinancialRpc, expectedFinancialGenesis } from "../network";
import { referralIndexerMode, REFERRAL_PROGRAM_IDS } from "./config";
import { recordReferralOutcome, advanceReferralCheckpoint } from "./queue";
import { processReferralSignature } from "./service";

export interface ProcessingStatus {
  enabled: boolean; running: boolean; interrupted: boolean; discovering: boolean;
  pending: string; processed: string; ignored: string; retry: string; failed: string;
  lastStartedAt: string | null; lastFinishedAt: string | null; lastError: string | null;
  activationSlot: string | null; cursor: string | null;
}
const cluster = "mainnet-beta" as const;
function requireMainnet() {
  if (financialCluster() !== cluster) throw new Error("Manual calculation requires Mainnet");
}
async function command(action: string, input: Record<string, unknown> = {}) {
  const { data, error } = await supabaseServer().rpc("referral_program_discovery_command", {
    action_in: action, input_in: { ...input, cluster, genesis: expectedFinancialGenesis(cluster) },
  });
  if (error) throw new Error("Manual calculation state unavailable");
  return data;
}
export async function referralProcessingStatus(): Promise<ProcessingStatus> {
  requireMainnet();
  return command("status");
}

/** No timer, worker, public trigger, user session or transfer. Called only after
 * the existing Admin session AND scoped Ed25519 command proof are verified.
 * One discovery page or one financial transaction per request, never a long job.
 */
export async function manualReferralBatch(proof: { nonce: string; expires: number; actor: string }) {
  requireMainnet();
  if (process.env.REFERRAL_MANUAL_CALCULATION_ENABLED !== "true"
    || process.env.REFERRAL_ACTIVITY_ENABLED !== "true" || referralIndexerMode() !== "ENABLED")
    return { status: "disabled", processed: 0, done: false, paymentExecuted: false };
  const rpc = await verifiedFinancialRpc(cluster), program = REFERRAL_PROGRAM_IDS[cluster];
  const run = await command("start_run", proof);
  if (!run) return { status: "disabled", processed: 0, done: false, paymentExecuted: false };
  if (run.busy) return { status: "busy", processed: 0, done: false, paymentExecuted: false, progress: await referralProcessingStatus() };
  let processed = 0, code: string | null = null;
  try {
    const progress = await referralProcessingStatus();
    // Finish collecting the chronological snapshot before processing: otherwise
    // a newer creator claim could be settled before older trade fees are queued.
    const discover = progress.discovering || (progress.pending === "0" && progress.retry === "0" && progress.failed === "0");
    if (discover) {
      const job = await command("claim", { runLease: run.runLease });
      if (!job || job.program_id !== program || !/^[0-9]+$/.test(String(job.activation_slot)))
        throw new Error("Discovery identity mismatch");
      const page = await rpc.getSignaturesForAddress(new PublicKey(program), {
        before: job.before_signature || undefined, limit: 50,
      }, "finalized");
      if (page.some(row => row.confirmationStatus !== "finalized" || !Number.isSafeInteger(row.slot) || row.slot < 0)
        || page.some((row, i) => i > 0 && row.slot > page[i - 1].slot)) throw new Error("Invalid finalized discovery history");
      const anchor = job.head ? page.findIndex(row => row.signature === job.head) : -1;
      const boundary = BigInt(job.activation_slot), cutoff = page.findIndex(row => BigInt(row.slot) < boundary);
      const stop = anchor >= 0 ? anchor : cutoff >= 0 ? cutoff : page.length;
      const done = anchor >= 0 || cutoff >= 0 || (!job.head && page.length < 50);
      if (job.head && anchor < 0 && cutoff < 0 && page.length < 50) {
        code = "ARCHIVAL_ANCHOR_UNAVAILABLE"; throw new Error("Missing archival anchor");
      }
      const rows = page.slice(0, stop).filter(row => !row.err).map(row => ({ signature: row.signature, slot: String(row.slot) }));
      await command("complete", { runLease: run.runLease, lease: job.lease, rows, done,
        target: job.target_head || page[0]?.signature || null, before: done ? null : page.at(-1)?.signature || null });
      // This batch has only performed discovery. Next request processes its queue.
    } else {
      const candidate = await command("next", { runLease: run.runLease });
      if (candidate) {
        try {
          const result = await processReferralSignature(cluster, candidate.signature, undefined, true);
          if (!("verifiedSlot" in result)) throw new Error("Ingestion disabled");
          const outcome = { signature: candidate.signature, slot: result.verifiedSlot,
            state: result.status === "processed" ? "processed" as const : "ignored" as const };
          await recordReferralOutcome(cluster, outcome);
          await advanceReferralCheckpoint(cluster, program, outcome);
          processed = 1;
        } catch {
          await recordReferralOutcome(cluster, { signature: candidate.signature, slot: BigInt(candidate.slot), state: "retry", error: "verified_ingestion_retry" });
          code = "VERIFIED_TRANSACTION_RETRY";
        }
      } else code = "OLDEST_TRANSACTION_WAITING_OR_REVIEW_REQUIRED";
    }
  } catch {
    code ??= "VERIFIED_BATCH_UNAVAILABLE";
  }
  // If killed before this acknowledgement the SQL lease expires; discovery
  // cursor and queue remain durable, and a fresh Admin click resumes safely.
  await command("finish_run", { runLease: run.runLease, error: code });
  const progress: ProcessingStatus = await referralProcessingStatus();
  const done = !code && !progress.discovering && [progress.pending, progress.retry, progress.failed].every(value => value === "0");
  return { status: code ? "paused" : "processed", processed, done, code, progress, paymentExecuted: false };
}
