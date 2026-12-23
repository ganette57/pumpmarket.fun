import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { supabaseServer } from "@/lib/supabaseServer";
import { financialCluster, financialEnvironment } from "@/lib/referralFinancial/attribution/security";
import { syncReferralActivity } from "@/lib/referralFinancial/indexer/activity";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export async function GET(request: Request) {
  const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
  if (process.env.REFERRAL_ATTRIBUTION_CLUSTER === "mainnet-beta") return reply({ status: "manual_admin_required" }, 202);
  if (process.env.REFERRAL_BACKGROUND_ENABLED !== "true" || process.env.REFERRAL_ACTIVITY_ENABLED !== "true") return reply({ status: "disabled" }, 202);
  const secret = process.env.CRON_SECRET;
  if (!secret) return reply({ error: "Financial scheduler is not configured" }, 503);
  const expected = Buffer.from(`Bearer ${secret}`), supplied = Buffer.from(request.headers.get("authorization") || "");
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) return reply({ error: "Unauthorized" }, 401);
  try {
    const cluster = financialCluster(), environment = financialEnvironment();
    const { data, error } = await supabaseServer().rpc("referral_next_activity_identity", { cluster_in: cluster, environment_in: environment });
    if (error) throw new Error("Unavailable");
    if (!data) return reply({ status: "up_to_date_or_busy", processed: 0 });
    return reply(await syncReferralActivity(String(data), environment, cluster));
  } catch { return reply({ error: "Financial verification unavailable; no payout attempted" }, 503); }
}
