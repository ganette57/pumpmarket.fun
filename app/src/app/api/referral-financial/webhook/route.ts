import { NextResponse } from "next/server";
import { referralIndexerMode } from "@/lib/referralFinancial/indexer/config";
import { enqueueReferralCandidates } from "@/lib/referralFinancial/indexer/queue";
import type { ReferralCluster } from "@/lib/referralFinancial/indexer/core";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function signatures(payload: unknown): string[] {
  const rows = Array.isArray(payload) ? payload : [payload];
  return Array.from(new Set(rows.flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    const value = (row as Record<string, unknown>).signature;
    return typeof value === "string" && value.length >= 64 ? [value] : [];
  }))).slice(0, 20);
}

export async function POST(request: Request) {
  if (process.env.REFERRAL_ATTRIBUTION_CLUSTER === "mainnet-beta")
    return NextResponse.json({ status: "manual_admin_required" }, { status: 202 });
  const mode = referralIndexerMode();
  if (mode === "DISABLED" && process.env.REFERRAL_ACTIVITY_ENABLED !== "true") return NextResponse.json({ accepted: false, mode }, { status: 202 });
  const expected = process.env.REFERRAL_WEBHOOK_SECRET;
  if (!expected || request.headers.get("x-referral-webhook-secret") !== expected) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const cluster = request.headers.get("x-referral-cluster") as ReferralCluster;
  if (cluster !== "devnet" && cluster !== "mainnet-beta") return NextResponse.json({ error: "Invalid cluster" }, { status: 400 });
  const candidates = signatures(await request.json().catch(() => null));
  await enqueueReferralCandidates(cluster, candidates.map((signature) => ({ signature, slot: BigInt(0) })));
  return NextResponse.json({ mode, queued: candidates.length }, { status: 202 });
}
