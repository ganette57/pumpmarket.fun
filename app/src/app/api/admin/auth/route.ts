import { NextResponse } from "next/server";
import { adminAuthConfigured, validAdminOrigin, validAdminPassword, getAdminWallet, makeSessionToken } from "@/lib/admin";
import { limitAdminLogin } from "@/lib/adminRateLimit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function POST(req: Request) {
  try {
    if (!adminAuthConfigured()) return NextResponse.json({ error: "Admin authentication unavailable" }, { status: 503, headers });
    if (!validAdminOrigin(req)) return NextResponse.json({ error: "Forbidden origin" }, { status: 403, headers });
    const limit = await limitAdminLogin(req);
    if (!limit.allowed) return NextResponse.json({ error: "Too many login attempts" }, { status: 429, headers: { ...headers, "Retry-After": String(limit.retryAfter) } });
    const reader = req.body?.getReader();
    let size = 0, source = "";
    const decoder = new TextDecoder();
    if (reader) try {
      for (;;) {
        const part = await reader.read(); if (part.done) break;
        size += part.value.byteLength;
        if (size > 4096) { await reader.cancel(); return NextResponse.json({ error: "Invalid login request" }, { status: 413, headers }); }
        source += decoder.decode(part.value, { stream: true });
      }
      source += decoder.decode();
    } finally { reader.releaseLock(); }
    let body;
    try { body = JSON.parse(source); } catch { return NextResponse.json({ error: "Invalid login request" }, { status: 400, headers }); }
    if (!body || typeof body.wallet !== "string" || typeof body.password !== "string") {
      return NextResponse.json({ error: "Invalid credentials" }, { status: 401, headers });
    }
    const wallet = String(body?.wallet || "").trim();
    const password = String(body?.password || "").trim();

    const adminWallet = getAdminWallet();
    if (!validAdminPassword(password) || !wallet || wallet !== adminWallet) {
      return NextResponse.json({ error: "Invalid credentials" }, { status: 401, headers });
    }

    const token = makeSessionToken(wallet);

    const res = NextResponse.json({ ok: true }, { headers });
    res.cookies.set("admin_session", token, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 24 * 7, // 7 days
    });

    return res;
  } catch {
    return NextResponse.json({ error: "Admin authentication unavailable" }, { status: 503, headers });
  }
}
