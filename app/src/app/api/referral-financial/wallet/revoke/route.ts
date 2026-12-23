import { financialPost } from "@/lib/referralFinancial/attribution/http";
import { revokeFinancialWallet } from "@/lib/referralFinancial/attribution/service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) { return financialPost(request, (body) => revokeFinancialWallet(request, body.wallet)); }
