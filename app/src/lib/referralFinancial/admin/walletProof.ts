import "server-only";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import nacl from "tweetnacl";
import bs58 from "bs58";
import { AttributionError, canonicalWallet, financialOrigin } from "../attribution/security";

function digest(value: string): string { return createHash("sha256").update(value).digest("hex"); }
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
}
function sessionHash(request: Request): string {
  const tokens = (request.headers.get("cookie") || "").split(";").map(value => value.trim())
    .filter(value => value.startsWith("admin_session="));
  if (tokens.length !== 1) throw new AttributionError("Admin session required", 403);
  return digest(tokens[0]);
}
function mac(value: string): Buffer {
  const secret = process.env.ADMIN_SESSION_SECRET;
  if (!secret?.trim()) throw new AttributionError("Financial admin authorization unavailable", 503);
  return createHmac("sha256", secret).update(`referral-admin-command-v1\0${value}`).digest();
}
interface Proof {
  version: 1; nonce: string; wallet: string; origin: string; session: string; command: string; action: string; target: string; expires: number;
}
function message(proof: Proof): string {
  return ["FunMarket financial administration", "Version: 1", `Origin: ${proof.origin}`,
    `Wallet: ${proof.wallet}`, `Action: ${proof.action}`, `Target: ${proof.target}`, `Command SHA256: ${proof.command}`, `Nonce: ${proof.nonce}`,
    `Expires UNIX: ${proof.expires}`, "Authorize this command only. submit_payout permits broadcasting a treasury-signed payment. This message is not a transaction."].join("\n");
}
export function issueAdminWalletProof(request: Request, wallet: string, command: unknown, now = Date.now()) {
  const cmd = command as { action: string; input: { batchId?: string; payoutId?: string } };
  const proof: Proof = { version: 1, nonce: randomBytes(32).toString("hex"), wallet: canonicalWallet(wallet),
    origin: financialOrigin(), session: sessionHash(request), command: digest(canonical(command)),
    action: cmd.action, target: cmd.input.batchId || cmd.input.payoutId || "financial dashboard/settings", expires: Math.floor(now / 1000) + 300 };
  const payload = Buffer.from(JSON.stringify(proof)).toString("base64url");
  return { token: `${payload}.${mac(payload).toString("base64url")}`, message: message(proof), expires: proof.expires };
}
/** Session/origin/command-bound proof; successful use is consumed atomically by the SQL command. */
export function verifyAdminWalletProof(request: Request, wallet: string, command: unknown,
  token: unknown, signature: unknown, now = Date.now()): { nonce: string; expires: number } {
  try {
    if (typeof token !== "string" || token.length > 4096 || typeof signature !== "string" || signature.length > 100) throw new Error();
    const parts = token.split("."); if (parts.length !== 2) throw new Error();
    const supplied = Buffer.from(parts[1], "base64url"), expected = mac(parts[0]);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new Error();
    const proof: Proof = JSON.parse(Buffer.from(parts[0], "base64url").toString());
    if (proof.version !== 1 || proof.wallet !== canonicalWallet(wallet) || proof.origin !== financialOrigin()
      || proof.session !== sessionHash(request) || proof.command !== digest(canonical(command))
      || !/^[a-f0-9]{64}$/.test(proof.nonce) || !Number.isSafeInteger(proof.expires)
      || proof.expires <= Math.floor(now / 1000) || proof.expires > Math.floor(now / 1000) + 300) throw new Error();
    const bytes = bs58.decode(signature);
    if (bytes.length !== 64 || !nacl.sign.detached.verify(new TextEncoder().encode(message(proof)), bytes, bs58.decode(wallet))) throw new Error();
    return { nonce: proof.nonce, expires: proof.expires };
  } catch { throw new AttributionError("Financial admin wallet proof rejected", 403); }
}
