import { NextResponse } from "next/server";
import { attributionCommand } from "@/lib/referralFinancial/attribution/database";
import { AttributionError, financialInviteCookieOptions, financialOrigin, financialEnvironment, requireFinancialHost, INVITE_TTL_SECONDS,
  inviteCookie, randomToken, tokenHash, validFinancialCode } from "@/lib/referralFinancial/attribution/security";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request, { params }: { params: Promise<{ code: string }> }) {
  try {
    requireFinancialHost(request);
    const { code } = await params;
    if (!validFinancialCode(code)) throw new AttributionError("Unknown financial invite", 404);
    const previous = inviteCookie(request);
    const token = randomToken();
    const capture = await attributionCommand<{ reused: boolean; expires_at: string }>("capture", {
      code, existing_hash: previous ? tokenHash(previous) : null, token_hash: tokenHash(token),
      environment: financialEnvironment(), origin: financialOrigin(),
    });
    const response = NextResponse.redirect(`${financialOrigin()}/referrals`, 303);
    response.headers.set("Cache-Control", "no-store");
    if (!capture.reused) response.cookies.set(financialInviteCookieOptions().name, token, {
      ...financialInviteCookieOptions(),
      maxAge: INVITE_TTL_SECONDS, expires: new Date(capture.expires_at),
    });
    return response;
  } catch (error) {
    return NextResponse.json({ error: error instanceof AttributionError ? error.message : "Financial invites temporarily unavailable" },
      { status: error instanceof AttributionError ? error.status : 503, headers: { "Cache-Control": "no-store" } });
  }
}
