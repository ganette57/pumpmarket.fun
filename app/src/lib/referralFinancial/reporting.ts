export interface FinancialCommissionRow {
  id: string; signature: string; cluster: string; feeSource: string;
  eligibleFeeLamports: string; commissionLamports: string; status: string; date: string;
  traderWallet?: string; referrerWallet?: string; blockReason?: string | null;
}
export interface FinancialPayoutRow {
  id: string; amountLamports: string; status: string; signature: string | null;
  confirmedAt: string | null; date?: string; wallet?: string;
}
export interface FinancialReferrerRow {
  did: string; wallet: string; referredCount: string; activeTraders: string; generatedLamports: string;
  pendingLamports: string; availableLamports: string; reservedLamports: string; paidLamports: string; status: string;
}
export interface FinancialBatch {
  id: string; status: string; totalLamports: string; minimumLamports: string; payoutCount: number;
  date: string; cutoff: string; scheduledDate: string; approvedBy: string | null;
  beneficiaries: FinancialPayoutRow[];
  audit: { action: string; actor: string; date: string; metadata: Record<string, unknown> }[];
}
export interface FinancialAdminReport {
  cluster: "devnet" | "mainnet-beta"; paymentExecutionEnabled: false; commissionsEnabled: boolean; minimumLamports: string;
  manualPaymentExecutionEnabled?: boolean; serverBroadcastEnabled?: boolean; externalPreparationEnabled?: boolean;
  activeTraderDefinition: string; totals: Record<"generatedLamports" | "pendingLamports" | "availableLamports" |
    "reservedLamports" | "paidLamports" | "blockedLamports" | "cancelledLamports", string>;
  referrerCount: string; referredCount: string; activeTraders: string;
  referrers: FinancialReferrerRow[]; commissions: FinancialCommissionRow[]; batches: FinancialBatch[];
  pagination: { limit: number; offset: number };
}
export interface FinancialActivityRow {
  id: string; signature: string; cluster: string; isBuy: boolean; date: string;
  market?: string; marketName?: string | null; grossLamports?: string | null;
  platformFeeLamports?: string | null; creatorFeeLamports?: string | null;
  commissionLamports?: string; pendingCommissionLamports?: string;
  eligiblePlatformFeeLamports?: string | null; verifiedCreatorFeeLamports?: string;
  estimatedCommissionLamports?: string | null; recordedCommissionLamports?: string;
  commissionStatuses?: string[]; commissionsEnabled?: boolean;
}
export interface FinancialReferrerDetails {
  cluster: string; referrerWallet: string; referredCount: string; offset: number;
  referees: { id: string; wallets: string[]; tradeCount: string; volumeLamports: string | null;
    knownVolumeLamports: string; amountCoverage: string; commissionLamports: string;
    estimatedCommissionLamports?: string | null; recordedCommissionLamports?: string;
    transactions: FinancialActivityRow[] }[];
}
export function isFinancialReferrerDetails(value: unknown, cluster: string, wallet: unknown): value is FinancialReferrerDetails {
  if (!value || typeof value !== "object") return false;
  const report = value as FinancialReferrerDetails;
  const integer = (amount: unknown) => typeof amount === "string" && /^\d+$/.test(amount);
  return report.cluster === cluster && report.referrerWallet === wallet && integer(report.referredCount)
    && Number.isInteger(report.offset) && report.offset >= 0 && report.offset <= 10000
    && Array.isArray(report.referees) && report.referees.length <= 25 && report.referees.every(row =>
      typeof row.id === "string" && /^[a-f0-9]{64}$/.test(row.id)
      && Array.isArray(row.wallets) && row.wallets.every(wallet => typeof wallet === "string" && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet))
      && [row.tradeCount,row.knownVolumeLamports,row.amountCoverage,row.commissionLamports].every(integer)
      && (row.estimatedCommissionLamports == null || integer(row.estimatedCommissionLamports))
      && (row.recordedCommissionLamports === undefined || integer(row.recordedCommissionLamports))
      && (row.volumeLamports === null || integer(row.volumeLamports))
      && Array.isArray(row.transactions) && row.transactions.length <= 100 && row.transactions.every(tx => tx && tx.cluster === cluster
        && typeof tx.id === "string" && typeof tx.signature === "string" && typeof tx.isBuy === "boolean"
        && typeof tx.date === "string" && Number.isFinite(Date.parse(tx.date))
        && (tx.marketName == null || typeof tx.marketName === "string" && tx.marketName.length <= 500)
        && [tx.grossLamports,tx.platformFeeLamports,tx.creatorFeeLamports].every(amount => amount == null || integer(amount))
        && [tx.eligiblePlatformFeeLamports,tx.estimatedCommissionLamports].every(amount => amount == null || integer(amount))
        && [tx.verifiedCreatorFeeLamports,tx.recordedCommissionLamports].every(amount => amount === undefined || integer(amount))
        && (tx.commissionsEnabled === undefined || typeof tx.commissionsEnabled === "boolean")
        && (tx.commissionStatuses === undefined || Array.isArray(tx.commissionStatuses) && tx.commissionStatuses.every(status => ["pending","available","reserved","paid"].includes(status)))
        && integer(tx.commissionLamports) && integer(tx.pendingCommissionLamports)));
}
