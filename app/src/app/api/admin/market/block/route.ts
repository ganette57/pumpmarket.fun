import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { adminWalletFromRequest } from "@/lib/admin";

const database = () => createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!
);

export async function POST(req: NextRequest) {
  const actor = await adminWalletFromRequest(req);
  if (!actor) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: { "Cache-Control": "no-store" } });
  try {
    const supabaseAdmin = database();
    const body = await req.json();
    const { market_address, action, reason } = body;

    if (!market_address) {
      return NextResponse.json({ error: "market_address required" }, { status: 400 });
    }

    if (!action || !["block", "unblock"].includes(action)) {
      return NextResponse.json({ error: "action must be 'block' or 'unblock'" }, { status: 400 });
    }

    const { data: market, error: fetchError } = await supabaseAdmin
      .from("markets")
      .select("market_address, is_blocked, resolution_status")
      .eq("market_address", market_address)
      .single();

    if (fetchError || !market) {
      return NextResponse.json({ error: "Market not found" }, { status: 404 });
    }

    if (action === "block" && ["finalized", "cancelled"].includes(market.resolution_status)) {
      return NextResponse.json(
        { error: "Cannot block a finalized or cancelled market" },
        { status: 400 }
      );
    }

    const nowIso = new Date().toISOString();

    if (action === "block") {
      const { error: updateError } = await supabaseAdmin
        .from("markets")
        .update({
          is_blocked: true,
          blocked_reason: reason || "Blocked by admin",
          blocked_at: nowIso,
          blocked_by: actor,
        })
        .eq("market_address", market_address);

      if (updateError) {
        return NextResponse.json({ error: "Failed to block market" }, { status: 500 });
      }

      return NextResponse.json({
        ok: true,
        action: "blocked",
        market_address,
        blocked_at: nowIso,
      });
    } else {
      const { error: updateError } = await supabaseAdmin
        .from("markets")
        .update({
          is_blocked: false,
          blocked_reason: null,
          blocked_at: null,
          blocked_by: null,
        })
        .eq("market_address", market_address);

      if (updateError) {
        return NextResponse.json({ error: "Failed to unblock market" }, { status: 500 });
      }

      return NextResponse.json({
        ok: true,
        action: "unblocked",
        market_address,
      });
    }
  } catch {
    return NextResponse.json({ error: "Block operation unavailable" }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  // Existing public moderation status read: no mutation or administrator data.
  const supabaseAdmin = database();
  const { searchParams } = new URL(req.url);
  const market_address = searchParams.get("market_address");

  if (!market_address) {
    return NextResponse.json({ error: "market_address required" }, { status: 400 });
  }

  const { data, error } = await supabaseAdmin
    .from("markets")
    .select("market_address, is_blocked, blocked_reason, blocked_at, blocked_by")
    .eq("market_address", market_address)
    .single();

  if (error || !data) {
    return NextResponse.json({ error: "Market not found" }, { status: 404 });
  }

  return NextResponse.json({
    market_address: data.market_address,
    is_blocked: !!data.is_blocked,
    blocked_reason: data.blocked_reason,
    blocked_at: data.blocked_at,
    blocked_by: data.blocked_by,
  });
}
