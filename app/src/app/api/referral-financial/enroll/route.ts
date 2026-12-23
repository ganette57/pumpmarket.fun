import { financialPost } from "@/lib/referralFinancial/attribution/http";
import { enrollFinancialIdentity } from "@/lib/referralFinancial/attribution/service";
import { financialInviteCookieOptions } from "@/lib/referralFinancial/attribution/security";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  const response = await financialPost(request, () => enrollFinancialIdentity(request));
  const error = response.status === 409 ? (await response.clone().json()).error : null;
  if (response.ok || ["invalid or expired financial capture", "same-identity self-referral", "same-wallet self-referral"].includes(error)) {
    response.cookies.set(financialInviteCookieOptions().name, "", { ...financialInviteCookieOptions(), maxAge: 0 });
  }
  return response;
}
