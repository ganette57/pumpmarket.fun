import { financialPost } from "@/lib/referralFinancial/attribution/http";
import { financialAdminCommand } from "@/lib/referralFinancial/admin/service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  return financialPost(request, body => financialAdminCommand(request, body, true), 8192);
}
