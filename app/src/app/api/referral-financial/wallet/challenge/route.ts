import { financialPost } from "@/lib/referralFinancial/attribution/http";
import { issueFinancialChallenge } from "@/lib/referralFinancial/attribution/service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) { return financialPost(request, (body) => issueFinancialChallenge(request, body.wallet)); }
