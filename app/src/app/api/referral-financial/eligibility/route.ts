import { financialPost } from "@/lib/referralFinancial/attribution/http";
import { establishEligibility } from "@/lib/referralFinancial/attribution/service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) { return financialPost(request, (body) => establishEligibility(request, body.wallet, body.cluster)); }
