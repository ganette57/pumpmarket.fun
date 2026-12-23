import "server-only";

export const REFERRAL_COMMISSION_BPS = 3_000;
export const REFERRAL_BPS_DENOMINATOR = BigInt(10_000);
export const REFERRAL_MINIMUM_PAYOUT_LAMPORTS = BigInt(10_000_000);

export const REFERRAL_FEE_SOURCES = ["platform", "official_creator"] as const;
export type ReferralFeeSource = (typeof REFERRAL_FEE_SOURCES)[number];

export const REFERRAL_COMMISSION_STATUSES = [
  "pending",
  "available",
  "reserved",
  "paid",
  "cancelled",
] as const;
export type ReferralCommissionStatus = (typeof REFERRAL_COMMISSION_STATUSES)[number];

export const REFERRAL_PAYOUT_STATUSES = [
  "pending",
  "approved",
  "processing",
  "confirmed",
  "failed",
  "uncertain",
] as const;
export type ReferralPayoutStatus = (typeof REFERRAL_PAYOUT_STATUSES)[number];

const COMMISSION_TRANSITIONS: Readonly<Record<ReferralCommissionStatus, readonly ReferralCommissionStatus[]>> = {
  pending: ["available", "cancelled"],
  available: ["reserved", "cancelled"],
  reserved: ["available", "paid"],
  paid: [],
  cancelled: [],
};

const PAYOUT_TRANSITIONS: Readonly<Record<ReferralPayoutStatus, readonly ReferralPayoutStatus[]>> = {
  pending: ["approved", "failed"],
  approved: ["processing", "failed"],
  processing: ["confirmed", "failed", "uncertain"],
  uncertain: ["processing", "confirmed", "failed"],
  confirmed: [],
  failed: [],
};

function assertBasisPoints(bps: number): void {
  if (!Number.isInteger(bps) || bps <= 0 || bps > 10_000) {
    throw new RangeError("commission basis points must be an integer from 1 to 10000");
  }
}

/** Exact floor(fee * bps / 10_000), with no floating-point conversion. */
export function calculateReferralCommissionLamports(
  eligibleFeeLamports: bigint,
  commissionBps = REFERRAL_COMMISSION_BPS,
): bigint {
  if (eligibleFeeLamports < BigInt(0)) {
    throw new RangeError("eligible fee lamports cannot be negative");
  }
  assertBasisPoints(commissionBps);
  return (eligibleFeeLamports * BigInt(commissionBps)) / REFERRAL_BPS_DENOMINATOR;
}

/** PostgreSQL bigint values should cross the JSON boundary as decimal strings. */
export function lamportsToDatabaseString(lamports: bigint): string {
  if (lamports < BigInt(0)) throw new RangeError("lamports cannot be negative");
  return lamports.toString(10);
}

export function databaseBigintToLamports(value: string | bigint): bigint {
  if (typeof value === "bigint") {
    if (value < BigInt(0)) throw new RangeError("lamports cannot be negative");
    return value;
  }
  if (!/^(0|[1-9][0-9]*)$/.test(value)) {
    throw new TypeError("database bigint must be a non-negative base-10 integer string");
  }
  return BigInt(value);
}

export function isCommissionTransitionAllowed(
  from: ReferralCommissionStatus,
  to: ReferralCommissionStatus,
): boolean {
  return COMMISSION_TRANSITIONS[from].includes(to);
}

export function isPayoutTransitionAllowed(
  from: ReferralPayoutStatus,
  to: ReferralPayoutStatus,
): boolean {
  return PAYOUT_TRANSITIONS[from].includes(to);
}

export function meetsReferralMinimumPayout(
  availableLamports: bigint,
  minimumLamports = REFERRAL_MINIMUM_PAYOUT_LAMPORTS,
): boolean {
  if (availableLamports < BigInt(0) || minimumLamports <= BigInt(0)) {
    throw new RangeError("payout balances must be non-negative and the minimum must be positive");
  }
  return availableLamports >= minimumLamports;
}

/** Returns the next Monday at 00:00:00 UTC; a Monday instant advances one week. */
export function nextReferralPayoutMondayUtc(after: Date): Date {
  const time = after.getTime();
  if (!Number.isFinite(time)) throw new RangeError("invalid date");
  const utcDay = after.getUTCDay();
  const daysUntilMonday = ((8 - utcDay) % 7) || 7;
  return new Date(Date.UTC(
    after.getUTCFullYear(),
    after.getUTCMonth(),
    after.getUTCDate() + daysUntilMonday,
  ));
}
