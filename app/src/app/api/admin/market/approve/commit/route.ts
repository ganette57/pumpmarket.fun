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
    const woRaw = body?.winning_outcome ?? body?.winningOutcome ?? body?.winner;
    const winningOutcome = Number(woRaw);

    if (!market) {
      return jsonError("Missing market", 400);
    }

    const supabase = supabaseAdmin();

    // Guard: only commit if still proposed (avoid double-click / race)
    const { data: cur, error: curErr } = await supabase
      .from("markets")
      .select("resolution_status, resolved, cancelled, winning_outcome, resolve_tx")
      .eq("market_address", market)
      .maybeSingle();

    if (curErr) throw curErr;
    if (!cur) return jsonError("Market not found", 404);

    const status = String(cur.resolution_status || "open").toLowerCase();

    // ── Real is ALREADY terminal: retry the Play half, and only the Play half.
    //
    // This is the repair path for "Real finalized, but PLAY SETTLEMENT NEEDS
    // ATTENTION". Real finalization is an on-chain transaction that has
    // already landed and a markets row that is already correct; asking an
    // operator to sign it a second time would be wrong, and the old 409 left
    // them no way to retry Play at all.
    //
    // So: no on-chain transaction, no write to `markets`, not one field of
    // Real touched. The winning outcome comes from the stored row, never from
    // the request — the DB is what Real finalized on, and it is what Play
    // must settle on. play_settle_market is idempotent, so an operator who
    // clicks this again after a successful repair gets a clean no-op.
    if (status === "finalized" && !cur.cancelled) {
      const storedWo =
        cur.winning_outcome === null || cur.winning_outcome === undefined
          ? null
          : Number(cur.winning_outcome);

      if (storedWo === null || !Number.isInteger(storedWo)) return jsonError("ADMIN_STORED_OUTCOME_REQUIRES_REVIEW", 409);
      const proof = await verifyAdminMarketCommit({ action: "approve", market, signature: requestedSignature,
        storedSignature: cur.resolve_tx, winningOutcome: storedWo });
      if (cur.resolve_tx && cur.resolve_tx !== proof.signature) return jsonError("ADMIN_STORED_SIGNATURE_REQUIRES_REVIEW", 409);

      const playSettlement = await settlePlayForMarket(market, {
        expectedWinningOutcome: storedWo,
      });

      return NextResponse.json({
        ok: true,
        market,
        winning_outcome: storedWo,
        tx_sig: proof.signature,
        play_only_retry: true,
        note: "Real was already finalized — nothing on-chain was re-sent; Play settlement retried.",
        play_settlement: playSettlement,
      });
    }

    if (status !== "proposed" || cur.resolved || cur.cancelled) {
      return jsonError(`Cannot commit approve (status=${status}, resolved=${!!cur.resolved}, cancelled=${!!cur.cancelled})`, 409);
    }

    // Fresh commit — a real transaction just landed, so its signature and the
    // outcome it finalized are both required.
    if (!requestedSignature || !Number.isInteger(winningOutcome)) {
      return jsonError("Missing market / winning_outcome / tx_sig", 400, {
        got: { market: !!market, tx_sig: !!requestedSignature, winning_outcome: woRaw },
      });
    }
    if (winningOutcome < 0 || winningOutcome > 255) {
      return jsonError("winning_outcome out of range (u8)", 400, { winning_outcome: winningOutcome });
    }

    const proof = await verifyAdminMarketCommit({ action: "approve", market, signature: requestedSignature, winningOutcome });
    const txSig = proof.signature;
    const { data: updated, error } = await supabase
      .from("markets")
      .update({
        resolved: true,
        cancelled: false,
        resolution_status: "finalized",
        winning_outcome: winningOutcome,
        resolved_at: proof.finalizedAt,
        resolve_tx: txSig,
      })
      .eq("market_address", market)
      .eq("resolution_status", "proposed").eq("resolved", false).eq("cancelled", false)
      .select("market_address").maybeSingle();

    if (error) return jsonError("DB update failed", 500);
    if (!updated) return jsonError("Market changed concurrently; refresh before retrying", 409);

    // Play settlement — AFTER the Real row is terminal, never before.
    // The engine re-reads the row we just wrote, so it settles on the same
    // authoritative outcome. It cannot throw and cannot change `ok`: Real
    // has already finalized on-chain and must not be reported as failed
    // because the virtual economy had a bad day. Failures come back in
    // `play_settlement` with needs_attention set, and the admin UI shows it.
    const playSettlement = await settlePlayForMarket(market, {
      expectedWinningOutcome: winningOutcome,
    });

    return NextResponse.json({
      ok: true,
      market,
      winning_outcome: winningOutcome,
      tx_sig: txSig,
      play_settlement: playSettlement,
    });
  } catch (e: unknown) {
    if (e instanceof AdminMarketEvidenceError) return jsonError(e.code, e.status);
    return jsonError("Admin approval commit unavailable", 500);
  }
}
