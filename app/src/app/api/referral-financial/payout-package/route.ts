import { financialPost } from "@/lib/referralFinancial/attribution/http";
import { verifyPayoutPackage } from "@/lib/referralFinancial/payouts/external";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  // No Admin/Privy authentication here: the MAC-sealed, expiring package grants
  // only a read of its one approved plan. No list, mutation or broadcast action.
  return financialPost(request, body => verifyPayoutPackage(body.packageToken, true), 8192);
}
