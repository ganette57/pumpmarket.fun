import "server-only";

import { NextResponse } from "next/server";
import { PrivyAuthError } from "../../privyServer";
import { AttributionError, requireSameOrigin } from "./security";

export async function financialPost(request: Request, run: (body: Record<string, unknown>) => Promise<unknown>, maximumBytes = 4096) {
  try {
    requireSameOrigin(request);
    // Only small enrollment/proof requests are accepted. No chain transaction payloads.
    const reader = request.body?.getReader();
    const decoder = new TextDecoder();
    let source = "";
    let bytes = 0;
    if (reader) {
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          bytes += chunk.value.byteLength;
          if (bytes > maximumBytes) {
            await reader.cancel();
            throw new AttributionError("Financial request is too large", 413);
          }
          source += decoder.decode(chunk.value, { stream: true });
        }
        source += decoder.decode();
      } finally { reader.releaseLock(); }
    }
    let body: Record<string, unknown>;
    try {
      body = source ? JSON.parse(source) : {};
      if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("invalid body");
    } catch { throw new AttributionError("Invalid financial request", 400); }
    return NextResponse.json(await run(body), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const known = error instanceof AttributionError || error instanceof PrivyAuthError;
    return NextResponse.json({ error: known ? error.message : "Financial attribution temporarily unavailable" },
      { status: known ? error.status : 503, headers: { "Cache-Control": "no-store" } });
  }
}
