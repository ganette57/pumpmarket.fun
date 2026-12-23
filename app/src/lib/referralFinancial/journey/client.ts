import type { FinancialSummary } from "./types";

export class FinancialClientError extends Error {
  constructor(message: string, public readonly status: number) { super(message); }
}
export type FinancialRequest = <T>(route: string, body?: Record<string, unknown>) => Promise<T>;
export function formatFinancialLamports(value: string): string {
  if (!/^\d+$/.test(value)) return "—";
  const amount = BigInt(value);
  const whole = amount / BigInt(1_000_000_000);
  const fraction = (amount % BigInt(1_000_000_000)).toString().padStart(9, "0").replace(/0+$/, "");
  return `${whole}${fraction ? `.${fraction}` : ""}`;
}
export function financialDelay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); reject(new DOMException("Cancelled", "AbortError")); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, ms);
    if (signal.aborted) abort(); else signal.addEventListener("abort", abort, { once: true });
  });
}
function retryable(error: unknown): boolean {
  return error instanceof FinancialClientError && (error.status === 401 || error.status === 429 || error.status >= 500
    || error.message === "Embedded wallet creation is pending; retry enrollment");
}
export async function enrollWithBoundedRetries(
  request: FinancialRequest, signal: AbortSignal, wait = financialDelay,
): Promise<{ did: string; wallet: string; code: string; hasReferrer: boolean }> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try { return await request("enroll"); }
    catch (error) {
      signal.throwIfAborted();
      if (attempt >= 4 || !retryable(error)) throw error;
      await wait(Math.min(2000 * 2 ** attempt, 16000), signal);
    }
  }
}
export async function verifyWalletEligibility(
  request: FinancialRequest, wallet: string, signal: AbortSignal, wait = financialDelay,
): Promise<string> {
  for (let attempt = 0; attempt < 8; attempt++) {
    signal.throwIfAborted();
    try {
      const result = await request<{ state: string }>("eligibility", { wallet, cluster: process.env.NEXT_PUBLIC_SOLANA_CLUSTER === "mainnet-beta" ? "mainnet-beta" : "devnet" });
      if (result.state === "ready" || result.state === "no_referrer") return result.state;
    } catch (error) {
      signal.throwIfAborted();
      if (!retryable(error) || attempt === 7) throw error;
    }
    if (attempt < 7) await wait(4000, signal);
  }
  return "pending"; // No unbounded polling or background worker.
}
export function assertFinancialSummary(value: FinancialSummary, did: string): FinancialSummary {
  const cluster = process.env.NEXT_PUBLIC_SOLANA_CLUSTER === "mainnet-beta" ? "mainnet-beta" : "devnet";
  if (!value || value.did !== did || value.cluster !== cluster || !Array.isArray(value.wallets)
    || [value.referredCount, value.pendingLamports, value.availableLamports, value.reservedLamports, value.confirmedPayoutLamports]
      .some(amount => typeof amount !== "string" || !/^\d+$/.test(amount))) {
    throw new FinancialClientError("Invalid financial response", 503);
  }
  if (value.reportVersion !== undefined && (value.reportVersion !== 1
    || typeof value.activeTraderDefinition !== "string"
    || [value.activeTraders, value.generatedLamports].some(amount => typeof amount !== "string" || !/^\d+$/.test(amount))
    || !Array.isArray(value.commissionHistory) || !Array.isArray(value.payoutHistory)
    || value.commissionHistory.some(row => row.cluster !== value.cluster || !/^\d+$/.test(row.commissionLamports) || !/^\d+$/.test(row.eligibleFeeLamports))
    || value.payoutHistory.some(row => !/^\d+$/.test(row.amountLamports)))) {
    throw new FinancialClientError("Invalid financial report", 503);
  }
  if (value.activityVersion !== undefined && (value.activityVersion !== 1 || !Array.isArray(value.activityHistory)
    || value.activityHistory.some(row => !row || row.cluster !== value.cluster || typeof row.id !== "string"
      || typeof row.signature !== "string" || typeof row.isBuy !== "boolean" || !Number.isFinite(Date.parse(row.date))))) {
    throw new FinancialClientError("Invalid financial activity", 503);
  }
  if ((value.verifiedTransactionCount !== undefined && !/^\d+$/.test(value.verifiedTransactionCount))
    || value.activityHistory?.some(row => [row.grossLamports,row.platformFeeLamports,row.creatorFeeLamports,row.commissionLamports,row.pendingCommissionLamports,
      row.eligiblePlatformFeeLamports,row.verifiedCreatorFeeLamports,row.estimatedCommissionLamports,row.recordedCommissionLamports]
      .some(amount => amount != null && (typeof amount !== "string" || !/^\d+$/.test(amount)))
      || (row.marketName != null && (typeof row.marketName !== "string" || row.marketName.length > 500)))) {
    throw new FinancialClientError("Invalid verified activity details", 503);
  }
  if (value.activityHistory?.some(row => row.commissionsEnabled !== undefined && typeof row.commissionsEnabled !== "boolean"
    || row.commissionStatuses !== undefined && (!Array.isArray(row.commissionStatuses) || row.commissionStatuses.some(status => !["pending","available","reserved","paid"].includes(status))))) {
    throw new FinancialClientError("Invalid commission presentation",503);
  }
  return value;
}
