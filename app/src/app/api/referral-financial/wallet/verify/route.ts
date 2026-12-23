import { financialPost } from "@/lib/referralFinancial/attribution/http";
import { verifyFinancialChallenge } from "@/lib/referralFinancial/attribution/service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) { return financialPost(request, (body) => verifyFinancialChallenge(request, body.challengeId, body.signature)); }
