import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { isAdminRequest } from "@/lib/admin";
import { settlePlayForMarket } from "@/lib/playSettlement";
import { verifyAdminMarketCommit, AdminMarketEvidenceError } from "@/lib/adminMarketVerification";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function env(name: string) {
  const v = process.env[name];
  if (!v) throw new Error(`Missing env: ${name}`);
  return v;
}

function supabaseAdmin() {
  return createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false },
  });
}

function jsonError(message: string, status: number, extra?: Record<string, unknown>) {
  return NextResponse.json({ ok: false, error: message, ...(extra || {}) }, { status });
}

export async function POST(req: Request) {
  const ok = await isAdminRequest(req);
  if (!ok) return jsonError("Unauthorized", 401);

  try {
    const body = await req.json().catch(() => ({}));

    const market = String(body?.market || body?.market_address || "").trim();
    const requestedSignature = String(body?.tx_sig || body?.txSig || body?.signature || "").trim();
    const requestedReason = String(body?.reason || "admin").trim();

    if (!market || !requestedSignature || !["admin", "no_proposal_24h", "no_proposal_48h"].includes(requestedReason)) {
      return jsonError("Missing or invalid market / tx_sig / reason", 400);
    }

    const supabase = supabaseAdmin();

    // Play refund — attempted on EVERY success path below, including the
    // already-cancelled ones, so a cancel whose Play half failed the first
    // time is repaired simply by re-running the same admin action. The
    // engine is idempotent, so the repeat calls cost one no-op query and can
    // never double-refund. No winning outcome is expected on a cancel: the
    // engine refunds every open stake at cost and writes realized_pnl 0.
    //
    // It cannot throw and never changes `ok` — the on-chain cancel has
    // already landed. Failures surface in `play_settlement`.
    const okWithPlay = async (payload: Record<string, unknown>) =>
      NextResponse.json({
        ...payload,
        play_settlement: await settlePlayForMarket(market),
      });

    // Fetch current state
    const { data: cur, error: curErr } = await supabase
      .from("markets")
      .select("resolution_status, resolved, cancelled, cancel_tx")
      .eq("market_address", market)
      .maybeSingle();

    if (curErr) throw curErr;
    if (!cur) return jsonError("Market not found", 404);

    const status = String(cur.resolution_status || "open").toLowerCase();
    if (cur.resolved === true || status === "finalized") return jsonError("Market already finalized", 409);
    const proof = await verifyAdminMarketCommit({ action: "cancel", market, signature: requestedSignature,
      storedSignature: cur.cancel_tx, reason: requestedReason });
    const txSig = proof.signature;
    const reason = proof.cancelReason;

    // ✅ CASE 1: Already cancelled - check if it's idempotent (same tx or needs update)
    if (cur.cancelled === true || status === "cancelled") {
      // If already cancelled with same tx_sig, just return success (idempotent)
      if (cur.cancel_tx === txSig) {
        return okWithPlay({
          ok: true,
          market,
          tx_sig: txSig,
          reason,
          note: "Already committed (idempotent)"
        });
      }
      
      // If cancelled but no tx recorded, update with the tx_sig
      if (!cur.cancel_tx) {
        const { data: updated, error } = await supabase
          .from("markets")
          .update({
            cancel_tx: txSig,
            cancel_reason: reason,
          })
          .eq("market_address", market).is("cancel_tx", null).eq("cancelled", true)
          .select("market_address").maybeSingle();

        if (error) return jsonError("DB update failed", 500);
        if (!updated) return jsonError("Market changed concurrently; refresh before retrying", 409);

        return okWithPlay({
          ok: true,
          market,
          tx_sig: txSig,
          reason,
          note: "Updated cancel_tx on already cancelled market"
        });
      }

      return jsonError("ADMIN_STORED_SIGNATURE_REQUIRES_REVIEW", 409);
    }

    // ✅ CASE 2: Already resolved (finalized) - cannot cancel
    if (cur.resolved === true || status === "finalized") {
      return jsonError(
        `Market already finalized/resolved - cannot cancel`,
        409,
        { status, resolved: cur.resolved }
      );
    }

    // ✅ CASE 3: Normal flow - market is open or proposed, proceed with cancel

    // Relaxed validation: allow cancel from open OR proposed state
    // On-chain tx already succeeded, so we should commit to DB
    if (status !== "open" && status !== "proposed") {
      return jsonError("Unexpected market status; review required", 409);
    }

    const { data: updated, error } = await supabase
      .from("markets")
      .update({
        resolution_status: "cancelled",
        cancelled: true,
        resolved: false,
        cancelled_at: proof.finalizedAt,
        cancel_tx: txSig,
        cancel_reason: reason,
      })
      .eq("market_address", market).eq("resolution_status", cur.resolution_status)
      .eq("resolved", false).eq("cancelled", false).select("market_address").maybeSingle();

    if (error) return jsonError("DB update failed", 500);
    if (!updated) return jsonError("Market changed concurrently; refresh before retrying", 409);

    return okWithPlay({ ok: true, market, tx_sig: txSig, reason });
  } catch (e: unknown) {
    if (e instanceof AdminMarketEvidenceError) return jsonError(e.code, e.status);
    return jsonError("Admin cancellation commit unavailable", 500);
  }
}
