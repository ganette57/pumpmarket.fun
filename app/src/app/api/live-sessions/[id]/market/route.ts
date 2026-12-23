import { NextResponse } from "next/server";
import nacl from "tweetnacl";
import bs58 from "bs58";
import { supabaseServer } from "@/lib/supabaseServer";

// Host-only update of `live_sessions.market_address`. Mirrors the signed-
// message verification used by the status route so RLS-protected updates stay
// gated behind a wallet signature.

const MAX_DRIFT_MS = 2 * 60_000; // 2 minutes replay window

export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const sessionId = (await params).id;
    if (!sessionId) {
      return NextResponse.json({ error: "Missing session id" }, { status: 400 });
    }

    const body = await req.json();
    const { wallet, signature, market_address, ts } = body as {
      wallet?: string;
      signature?: string;
      market_address?: string;
      ts?: number;
    };

    if (!wallet || !signature || !market_address || typeof ts !== "number") {
      return NextResponse.json(
        { error: "Missing required fields: wallet, signature, market_address, ts" },
        { status: 400 },
      );
    }

    const newMarketAddress = String(market_address).trim();
    if (!newMarketAddress) {
      return NextResponse.json({ error: "market_address is required" }, { status: 400 });
    }

    if (Math.abs(Date.now() - ts) > MAX_DRIFT_MS) {
      return NextResponse.json(
        { error: "Timestamp too far from server time (replay protection)" },
        { status: 400 },
      );
    }

    // Verify ed25519 signature over a domain-separated message.
    const message = `FUNMARKET_LIVE_MARKET|${sessionId}|${newMarketAddress}|${ts}`;
    const messageBytes = new TextEncoder().encode(message);

    let pubKeyBytes: Uint8Array;
    let sigBytes: Uint8Array;
    try {
      pubKeyBytes = bs58.decode(wallet);
      sigBytes = bs58.decode(signature);
    } catch {
      return NextResponse.json(
        { error: "Invalid base58 in wallet or signature" },
        { status: 400 },
      );
    }

    const verified = nacl.sign.detached.verify(messageBytes, sigBytes, pubKeyBytes);
    if (!verified) {
      return NextResponse.json({ error: "Signature verification failed" }, { status: 403 });
    }

    const supabase = supabaseServer();

    const { data: session, error: fetchErr } = await supabase
      .from("live_sessions")
      .select("*")
      .eq("id", sessionId)
      .maybeSingle();

    if (fetchErr) {
      return NextResponse.json({ error: fetchErr.message }, { status: 500 });
    }
    if (!session) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }
    if (session.host_wallet !== wallet) {
      return NextResponse.json(
        { error: "Only the host can change the linked market" },
        { status: 403 },
      );
    }

    // Swapping the active market consumes any queued slot — try to clear
    // both the config + legacy address columns AND append the OLD active
    // market_address to past_market_addresses in the same write. If any of
    // those columns don't exist yet, fall back to a market-only update so
    // the swap never regresses.
    const previousMarketAddress = String(
      (session as any).market_address || "",
    ).trim();
    const previousHistory = Array.isArray(
      (session as any).past_market_addresses,
    )
      ? ((session as any).past_market_addresses as unknown[])
          .map((x) => String(x || "").trim())
          .filter(Boolean)
      : [];
    const nextHistory: string[] = [];
    const seen = new Set<string>();
    for (const a of previousHistory) {
      if (!seen.has(a)) {
        seen.add(a);
        nextHistory.push(a);
      }
    }
    if (
      previousMarketAddress &&
      previousMarketAddress !== newMarketAddress &&
      !seen.has(previousMarketAddress)
    ) {
      nextHistory.push(previousMarketAddress);
    }

    // A chained market gets its OWN clock. The session row mirrors the new
    // market's timestamps so every live surface reads one consistent window
    // instead of inheriting the market that just resolved. `markets` is the
    // authoritative owner of these values — they are only copied here.
    const { data: marketRow } = await supabase
      .from("markets")
      .select("trading_lock_at,end_date,created_at")
      .eq("market_address", newMarketAddress)
      .maybeSingle();

    const sessionWindow = {
      // The new market went live now; created_at is a tighter T0 when the
      // row is already indexed (it always is — createLiveFlashMarket awaits
      // indexMarket before calling this route).
      started_at:
        (marketRow as any)?.created_at ?? new Date().toISOString(),
      lock_at: (marketRow as any)?.trading_lock_at ?? null,
      end_at: (marketRow as any)?.end_date ?? null,
    };

    let updated: any;
    let updErr: any;
    {
      const attempt = await supabase
        .from("live_sessions")
        .update({
          market_address: newMarketAddress,
          queued_market_config: null,
          queued_market_address: null,
          past_market_addresses: nextHistory,
          ...sessionWindow,
        })
        .eq("id", sessionId)
        .select("*")
        .single();
      updated = attempt.data;
      updErr = attempt.error;
    }
    if (updErr) {
      // Some optional columns missing — retry with the market swap plus the
      // timing mirror only (both predate the queue/history columns).
      const fallback = await supabase
        .from("live_sessions")
        .update({ market_address: newMarketAddress, ...sessionWindow })
        .eq("id", sessionId)
        .select("*")
        .single();
      updated = fallback.data;
      updErr = fallback.error;
    }
    if (updErr) {
      // Last resort — never let the timing mirror block the actual swap.
      const bare = await supabase
        .from("live_sessions")
        .update({ market_address: newMarketAddress })
        .eq("id", sessionId)
        .select("*")
        .single();
      updated = bare.data;
      updErr = bare.error;
    }

    if (updErr) {
      return NextResponse.json({ error: updErr.message }, { status: 500 });
    }

    return NextResponse.json({ session: updated });
  } catch (e: any) {
    return NextResponse.json(
      { error: String(e?.message || "Unknown error") },
      { status: 500 },
    );
  }
}
