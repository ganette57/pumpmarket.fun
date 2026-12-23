import { financialPost } from "@/lib/referralFinancial/attribution/http";
import { financialAdminCommand } from "@/lib/referralFinancial/admin/service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export async function POST(request: Request) {
  return financialPost(request, body => financialAdminCommand(request, body), 8192);
}
