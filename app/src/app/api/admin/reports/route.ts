// app/api/admin/reports/route.ts
import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { adminWalletFromRequest } from "@/lib/admin";

const database = () => createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);
const REPORTS_BATCH_SIZE = 200;
const MARKET_LOOKUP_BATCH_SIZE = 500;
export const dynamic = "force-dynamic";
export const revalidate = 0;

export async function GET(req: NextRequest) {
  if (!(await adminWalletFromRequest(req))) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  try {
    const supabase = database();
    const url = new URL(req.url);
    const status = url.searchParams.get("status") || "pending"; // pending, reviewed, dismissed, all
    const limitParam = Number(url.searchParams.get("limit") || "0");
    const explicitLimit = Number.isFinite(limitParam) && limitParam > 0
      ? Math.min(1000, Math.floor(limitParam))
      : null;

    const reports: any[] = [];
    if (explicitLimit) {
      let query = supabase
        .from("reports")
        .select(`
          id,
          created_at,
          market_address,
          reporter_address,
          reason,
          details,
          status,
          reviewed_at,
          reviewed_by
        `)
        .order("created_at", { ascending: false })
        .limit(explicitLimit);

      if (status !== "all") {
        query = query.eq("status", status);
      }
      const { data, error } = await query;
      if (error) {
        return NextResponse.json({ error: "Reports unavailable" }, { status: 500, headers: { "Cache-Control": "no-store" } });
      }
      reports.push(...(data || []));
    } else {
      for (let from = 0; ; from += REPORTS_BATCH_SIZE) {
        const to = from + REPORTS_BATCH_SIZE - 1;
        let query = supabase
          .from("reports")
          .select(`
            id,
            created_at,
            market_address,
            reporter_address,
            reason,
            details,
            status,
            reviewed_at,
            reviewed_by
          `)
          .order("created_at", { ascending: false })
          .range(from, to);

        if (status !== "all") {
          query = query.eq("status", status);
        }
        const { data, error } = await query;
        if (error) {
          return NextResponse.json({ error: "Reports unavailable" }, { status: 500, headers: { "Cache-Control": "no-store" } });
        }
        if (!data?.length) break;
        reports.push(...data);
        if (data.length < REPORTS_BATCH_SIZE) break;
      }
    }

    // Get market questions for context
    const marketAddresses = Array.from(new Set((reports || []).map((r) => r.market_address)));    
    let marketMap: Record<string, { question: string; is_blocked: boolean }> = {};
    
    if (marketAddresses.length > 0) {
      for (let i = 0; i < marketAddresses.length; i += MARKET_LOOKUP_BATCH_SIZE) {
        const chunk = marketAddresses.slice(i, i + MARKET_LOOKUP_BATCH_SIZE);
        const { data: markets } = await supabase
          .from("markets")
          .select("market_address, question, is_blocked")
          .in("market_address", chunk);

        if (markets) {
          for (const m of markets) {
            marketMap[m.market_address] = {
              question: m.question || "(Untitled)",
              is_blocked: !!m.is_blocked,
            };
          }
        }
      }
    }

    // Enrich reports with market info
    const enrichedReports = (reports || []).map((r) => ({
      ...r,
      market_question: marketMap[r.market_address]?.question || "(Unknown)",
      market_is_blocked: marketMap[r.market_address]?.is_blocked || false,
    }));

    // Count by status
    const { count: pendingCount } = await supabase
      .from("reports")
      .select("*", { count: "exact", head: true })
      .eq("status", "pending");

    const { count: totalCount } = await supabase
      .from("reports")
      .select("*", { count: "exact", head: true });

    return NextResponse.json({
      ok: true,
      reports: enrichedReports,
      counts: {
        pending: pendingCount || 0,
        total: totalCount || 0,
      },
    }, { headers: { "Cache-Control": "no-store" } });

  } catch {
    return NextResponse.json({ error: "Reports unavailable" }, { status: 500 });
  }
}

// Mark report as reviewed/dismissed
export async function POST(req: NextRequest) {
  const actor = await adminWalletFromRequest(req);
  if (!actor) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  try {
    const supabase = database();
    const body = await req.json();
    
    const report_id = String(body.report_id || "").trim();
    const action = String(body.action || "").trim(); // "reviewed" or "dismissed"

    if (!report_id) {
      return NextResponse.json({ error: "report_id is required" }, { status: 400 });
    }

    if (!["reviewed", "dismissed"].includes(action)) {
      return NextResponse.json({ error: "action must be 'reviewed' or 'dismissed'" }, { status: 400 });
    }

    const { error } = await supabase
      .from("reports")
      .update({
        status: action,
        reviewed_at: new Date().toISOString(),
        reviewed_by: actor,
      })
      .eq("id", report_id);

    if (error) {
      return NextResponse.json({ error: "Report update unavailable" }, { status: 500, headers: { "Cache-Control": "no-store" } });
    }

    return NextResponse.json({
      ok: true,
      action,
      report_id,
    }, { headers: { "Cache-Control": "no-store" } });

  } catch {
    return NextResponse.json({ error: "Report update unavailable" }, { status: 500 });
  }
}
