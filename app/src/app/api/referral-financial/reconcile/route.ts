import { NextResponse } from "next/server";
import { REFERRAL_PROGRAM_IDS, referralIndexerMode } from "@/lib/referralFinancial/indexer/config";
import type { ReferralCluster } from "@/lib/referralFinancial/indexer/core";
import { advanceReferralCheckpoint, claimReferralCandidates, recordReferralOutcome } from "@/lib/referralFinancial/indexer/queue";
import { processReferralSignature } from "@/lib/referralFinancial/indexer/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (process.env.REFERRAL_ATTRIBUTION_CLUSTER === "mainnet-beta")
    return NextResponse.json({ status: "manual_admin_required" }, { status: 202 });
  const mode = referralIndexerMode();
  if (mode === "DISABLED" && process.env.REFERRAL_ACTIVITY_ENABLED !== "true") return NextResponse.json({ processed: 0, mode }, { status: 202 });
  const expected = process.env.REFERRAL_RECONCILE_SECRET;
  if (!expected || request.headers.get("authorization") !== `Bearer ${expected}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await request.json().catch(() => ({})) as { cluster?: ReferralCluster; limit?: number };
  const cluster = body.cluster;
  if (cluster !== "devnet" && cluster !== "mainnet-beta") return NextResponse.json({ error: "Invalid cluster" }, { status: 400 });
  const limit = Math.min(Math.max(Number(body.limit) || 20, 1), 100);
  const candidates = await claimReferralCandidates(cluster, limit);
  const outcomes = [];
  for (const candidate of candidates) {
    try {
      const result = await processReferralSignature(cluster, candidate.signature, undefined, process.env.REFERRAL_ACTIVITY_ENABLED === "true");
      if (!("verifiedSlot" in result)) throw new Error("Referral indexer became disabled during reconciliation");
      const outcome = { signature: candidate.signature, slot: result.verifiedSlot, state: result.status === "processed" ? "processed" as const : "ignored" as const,
        error: result.reasons.length ? result.reasons.join(",") : undefined };
      await recordReferralOutcome(cluster, outcome);
      await advanceReferralCheckpoint(cluster, REFERRAL_PROGRAM_IDS[cluster], outcome);
      outcomes.push(outcome);
    } catch (error) {
      const outcome = { ...candidate, state: "retry" as const, error: error instanceof Error ? error.message : "unknown error" };
      await recordReferralOutcome(cluster, outcome);
      outcomes.push(outcome);
      break;
    }
  }
  const jsonSafe = JSON.parse(JSON.stringify(outcomes, (_key, value) => typeof value === "bigint" ? value.toString() : value));
  return NextResponse.json({ mode, outcomes: jsonSafe });
}
