import { financialPost } from "@/lib/referralFinancial/attribution/http";
import { financialSummary } from "@/lib/referralFinancial/attribution/service";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// POST deliberately requires the same-origin/Privy protections as enrollment.
export async function POST(request: Request) { return financialPost(request, () => financialSummary(request)); }
