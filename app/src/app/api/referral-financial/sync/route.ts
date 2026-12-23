import { financialPost } from "@/lib/referralFinancial/attribution/http";
import { financialIdentity } from "@/lib/referralFinancial/attribution/service";
import { financialCluster, financialEnvironment } from "@/lib/referralFinancial/attribution/security";
import { syncReferralActivity } from "@/lib/referralFinancial/indexer/activity";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;
export async function POST(request: Request) { return financialPost(request, async () => {
  const identity = await financialIdentity(request);
  return syncReferralActivity(identity.userId, financialEnvironment(), financialCluster());
}); }
