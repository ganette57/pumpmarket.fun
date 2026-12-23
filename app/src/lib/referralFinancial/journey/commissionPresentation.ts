import type { FinancialActivityRow } from "../reporting";
// Presentation only. No ledger mutation or volume-based estimate fallback.
export function commissionPresentation(row: FinancialActivityRow) {
  const amount = (value: unknown): string | null => typeof value === "string" && /^\d+$/.test(value) ? value : null;
  const platform = amount(row.eligiblePlatformFeeLamports);
  const creator = amount(row.verifiedCreatorFeeLamports);
  const advertised = amount(row.estimatedCommissionLamports);
  const calculated = platform !== null && creator !== null
    ? ((BigInt(platform)*BigInt(3000))/BigInt(10000)+(BigInt(creator)*BigInt(3000))/BigInt(10000)).toString() : null;
  // A malformed response cannot turn unverified creator escrow or gross volume into an estimate.
  const estimated = advertised !== null && advertised === calculated ? advertised : null;
  const recorded = amount(row.recordedCommissionLamports) ?? null;
  const statuses = row.commissionStatuses?.filter(value => ["pending","available","reserved","paid"].includes(value)) ?? [];
  const status = statuses.length ? statuses.map(value => ({pending:"Recorded · awaiting fee verification",available:"Available",reserved:"Recorded · reserved",paid:"Paid"}[value])).join(" / ")
    : row.cluster === "devnet" && row.commissionsEnabled === false ? "DEV test — commissions disabled"
    : row.commissionsEnabled === false ? "Commissions disabled — no credit" : "Estimated — not recorded";
  return { estimated, recorded, status };
}
