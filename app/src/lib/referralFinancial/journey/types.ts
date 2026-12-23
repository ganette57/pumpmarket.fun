import type { FinancialCommissionRow, FinancialPayoutRow, FinancialActivityRow } from "../reporting";
export type WalletEligibilityState = "pending" | "ready" | "revoked" | "stale" | "no_referrer";
export interface FinancialWallet {
  wallet: string;
  verified: boolean;
  state: WalletEligibilityState;
  genesis: string | null;
  eligibleAfterSlot: string | null;
}
export interface FinancialSummary {
  did: string;
  enrolled: boolean;
  code: string | null;
  link: string | null;
  cluster: "devnet" | "mainnet-beta";
  commissionsEnabled: boolean;
  referredCount: string;
  pendingLamports: string;
  availableLamports: string;
  reservedLamports: string;
  confirmedPayoutLamports: string;
  wallets: FinancialWallet[];
  // Optional only during additive migration rollout; never substitute estimates.
  reportVersion?: 1;
  activeTraderDefinition?: string;
  activeTraders?: string;
  generatedLamports?: string;
  commissionHistory?: FinancialCommissionRow[];
  payoutHistory?: FinancialPayoutRow[];
  activityVersion?: 1;
  verifiedTransactionCount?: string;
  activityHistory?: FinancialActivityRow[];
}
