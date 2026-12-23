import "server-only";

import { calculateReferralCommissionLamports } from "../accounting";

export type ReferralIndexerMode = "DISABLED" | "DRY_RUN" | "ENABLED";
export type ReferralCluster = "devnet" | "mainnet-beta";

export const REFERRAL_CLAIM_CREATOR_FEES_DISCRIMINATOR_HEX = "00177dea9c768659";
const COMPUTE_BUDGET_PROGRAM_ID = "ComputeBudget111111111111111111111111111111";

export type ChainEvent =
  | { kind: "trade"; market: string; trader: string; isBuy: boolean; amountLamports: bigint; platformFeeLamports: bigint; creatorFeeLamports: bigint }
  | { kind: "creator_fees_claimed"; market: string; creator: string; amountLamports: bigint }
  | { kind: "cancelled"; market: string };

export interface VerifiedTransaction {
  genesisHash: string;
  signature: string;
  slot: bigint;
  finalizedAt: Date;
  commitment: "finalized" | "confirmed" | "processed";
  error: unknown | null;
  invokedProgramIds: readonly string[];
  signers: ReadonlySet<string>;
  lamportDeltas: ReadonlyMap<string, bigint>;
  feePayer: string;
  feeLamports: bigint;
  topLevelInstructions: readonly VerifiedInstruction[];
  events: readonly ChainEvent[];
}

export interface VerifiedInstruction {
  programId: string;
  accounts: readonly string[];
  dataHex: string;
}

export interface MarketSnapshot {
  genesisHash: string;
  address: string;
  ownerProgramId: string;
  creator: string;
  status: "open" | "proposed" | "finalized" | "cancelled";
  resolved: boolean;
  cancelled: boolean;
}

export interface VerifiedAttribution {
  genesisHash: string;
  cluster: ReferralCluster;
  referredIdentity: string;
  referrerIdentity: string;
  eligibilityId: string;
  referredWallet: string;
  referrerWallet: string;
  verifiedAt: Date;
  verifiedSlot: bigint;
  revokedAt: Date | null;
}

export interface FinancialSettings {
  commissionsEnabled: boolean;
  activationAt: Date | null;
  activationSlot: bigint | null;
  commissionBps: number;
}

export interface IndexerDependencies {
  loadMarket(address: string, minimumSlot: bigint): Promise<MarketSnapshot | null>;
  loadVerifiedAttribution(wallet: string): Promise<VerifiedAttribution | null>;
  insertCommission(input: CommissionWrite): Promise<void>;
  settleCreatorFees(input: CreatorSettlementWrite): Promise<void>;
  cancelCreatorFees(input: CreatorCancellationWrite): Promise<void>;
}

export interface CommissionWrite {
  cluster: ReferralCluster;
  programId: string;
  signature: string;
  eventIndex: number;
  feeSource: "platform" | "official_creator";
  referrerWallet: string;
  referredWallet: string;
  market: string;
  marketCreator: string;
  isBuy: boolean;
  eligibleFeeLamports: bigint;
  commissionLamports: bigint;
  slot: bigint;
  finalizedAt: Date;
}

export interface CreatorSettlementWrite {
  cluster: ReferralCluster;
  programId: string;
  market: string;
  signature: string;
  claimedFeeLamports: bigint;
  settledAt: Date;
}

export interface CreatorCancellationWrite {
  cluster: ReferralCluster;
  programId: string;
  market: string;
}

export interface ProcessResult {
  status: "disabled" | "processed" | "rejected";
  writes: readonly (CommissionWrite | CreatorSettlementWrite | CreatorCancellationWrite)[];
  reasons: readonly string[];
}

// Financial activation is deliberately irrelevant to verified REAL activity.
// Every other transaction/ownership/fee rejection still fails closed.
export function verifiedActivityWrites(result: ProcessResult): CommissionWrite[] {
  if (result.reasons.some(reason => reason !== "activation_disabled_or_trade_too_early")) return [];
  return result.writes.filter((write): write is CommissionWrite => "feeSource" in write && write.feeSource === "platform");
}

export interface ProcessContext {
  expectedGenesis: string;
  mode: ReferralIndexerMode;
  cluster: ReferralCluster;
  programId: string;
  platformWallet: string;
  officialCreatorWallets: ReadonlySet<string>;
  settings: FinancialSettings;
}

function activated(settings: FinancialSettings, tx: VerifiedTransaction): boolean {
  if (!settings.commissionsEnabled) return false;
  if (settings.activationAt === null || settings.activationSlot === null) return false;
  if (settings.activationAt && tx.finalizedAt < settings.activationAt) return false;
  if (tx.slot <= settings.activationSlot) return false;
  return true;
}

function creatorClaimTransferIsExact(
  context: ProcessContext,
  tx: VerifiedTransaction,
  event: Extract<ChainEvent, { kind: "creator_fees_claimed" }>,
): boolean {
  const programInstructions = tx.topLevelInstructions.filter((instruction) => instruction.programId === context.programId);
  if (programInstructions.length !== 1) return false;
  if (tx.topLevelInstructions.some((instruction) =>
    instruction.programId !== context.programId && instruction.programId !== COMPUTE_BUDGET_PROGRAM_ID)) return false;

  const claimInstruction = programInstructions[0];
  if (claimInstruction.dataHex !== REFERRAL_CLAIM_CREATOR_FEES_DISCRIMINATOR_HEX) return false;
  if (claimInstruction.accounts.length !== 2
    || claimInstruction.accounts[0] !== event.market
    || claimInstruction.accounts[1] !== event.creator) return false;
  if (!tx.feePayer || !tx.signers.has(tx.feePayer) || tx.feePayer === event.market || tx.feeLamports < BigInt(0)) return false;

  if ((tx.lamportDeltas.get(event.market) ?? BigInt(0)) !== -event.amountLamports) return false;
  const expectedCreatorDelta = event.amountLamports
    - (tx.feePayer === event.creator ? tx.feeLamports : BigInt(0));
  if ((tx.lamportDeltas.get(event.creator) ?? BigInt(0)) !== expectedCreatorDelta) return false;
  if (tx.feePayer !== event.creator
    && (tx.lamportDeltas.get(tx.feePayer) ?? BigInt(0)) !== -tx.feeLamports) return false;

  let hasUnexpectedBalanceMovement = false;
  tx.lamportDeltas.forEach((delta, address) => {
    if (address !== event.market && address !== event.creator && address !== tx.feePayer && delta !== BigInt(0)) {
      hasUnexpectedBalanceMovement = true;
    }
  });
  return !hasUnexpectedBalanceMovement;
}

export async function processVerifiedTransaction(
  context: ProcessContext,
  tx: VerifiedTransaction,
  dependencies: IndexerDependencies,
): Promise<ProcessResult> {
  if (context.mode === "DISABLED") return { status: "disabled", writes: [], reasons: [] };
  const reasons: string[] = [];
  if (!context.expectedGenesis || tx.genesisHash !== context.expectedGenesis) {
    return { status: "rejected", writes: [], reasons: ["invalid_transaction_genesis"] };
  }
  if (tx.commitment !== "finalized") reasons.push("transaction_not_finalized");
  if (tx.error !== null) reasons.push("transaction_failed");
  if (!tx.invokedProgramIds.includes(context.programId)) reasons.push("invalid_program_id");
  const activationEligible = activated(context.settings, tx);
  if (!activationEligible) reasons.push("activation_disabled_or_trade_too_early");

  const trades = tx.events.filter((event): event is Extract<ChainEvent, { kind: "trade" }> => event.kind === "trade");
  const creatorClaims = tx.events.filter((event) => event.kind === "creator_fees_claimed");
  if (creatorClaims.length > 1) reasons.push("duplicate_creator_claim_event");
  const platformFees = trades.reduce((sum, event) => sum + event.platformFeeLamports, BigInt(0));
  if ((tx.lamportDeltas.get(context.platformWallet) ?? BigInt(0)) !== platformFees) reasons.push("platform_fee_transfer_mismatch");
  if (reasons.some((reason) => reason !== "activation_disabled_or_trade_too_early")) {
    return { status: "rejected", writes: [], reasons };
  }

  const writes: (CommissionWrite | CreatorSettlementWrite | CreatorCancellationWrite)[] = [];
  for (let eventIndex = 0; eventIndex < tx.events.length; eventIndex += 1) {
    const event = tx.events[eventIndex];
    const market = await dependencies.loadMarket(event.market, tx.slot);
    if (!market || market.genesisHash !== context.expectedGenesis || market.address !== event.market || market.ownerProgramId !== context.programId) {
      reasons.push(`event_${eventIndex}:invalid_market_account`);
      continue;
    }

    if (event.kind === "trade") {
      if (!tx.signers.has(event.trader)) { reasons.push(`event_${eventIndex}:invalid_trader_signer`); continue; }
      const expectedPlatform = event.amountLamports * BigInt(100) / BigInt(10_000);
      const expectedCreator = event.amountLamports * BigInt(200) / BigInt(10_000);
      if (event.platformFeeLamports !== expectedPlatform || event.creatorFeeLamports !== expectedCreator) {
        reasons.push(`event_${eventIndex}:forged_fee_values`); continue;
      }
      const attribution = await dependencies.loadVerifiedAttribution(event.trader);
      if (!attribution) { reasons.push(`event_${eventIndex}:missing_verified_attribution`); continue; }
      if (attribution.referredWallet !== event.trader || attribution.referrerWallet === event.trader
        || !attribution.referredIdentity || !attribution.referrerIdentity
        || attribution.referredIdentity === attribution.referrerIdentity) {
        reasons.push(`event_${eventIndex}:invalid_or_self_referral`); continue;
      }
      if (attribution.genesisHash !== context.expectedGenesis || attribution.cluster !== context.cluster || !attribution.eligibilityId
        || attribution.revokedAt || !Number.isFinite(attribution.verifiedAt.getTime())
        || attribution.verifiedAt > tx.finalizedAt || attribution.verifiedSlot >= tx.slot) {
        reasons.push(`event_${eventIndex}:attribution_not_verified_at_trade`); continue;
      }
      const base = {
        cluster: context.cluster, programId: context.programId, signature: tx.signature, eventIndex,
        referrerWallet: attribution.referrerWallet, referredWallet: event.trader,
        market: event.market, marketCreator: market.creator, isBuy: event.isBuy,
        slot: tx.slot, finalizedAt: tx.finalizedAt,
      };
      writes.push({ ...base, feeSource: "platform", eligibleFeeLamports: event.platformFeeLamports,
        commissionLamports: calculateReferralCommissionLamports(event.platformFeeLamports, context.settings.commissionBps) });
      if (context.officialCreatorWallets.has(market.creator)) {
        writes.push({ ...base, feeSource: "official_creator", eligibleFeeLamports: event.creatorFeeLamports,
          commissionLamports: calculateReferralCommissionLamports(event.creatorFeeLamports, context.settings.commissionBps) });
      }
    } else if (event.kind === "creator_fees_claimed") {
      if (!tx.signers.has(event.creator) || event.creator !== market.creator || !context.officialCreatorWallets.has(market.creator)) {
        reasons.push(`event_${eventIndex}:invalid_creator_claim`); continue;
      }
      if (market.status !== "finalized" || !market.resolved || market.cancelled
        || creatorClaims.length !== 1 || !creatorClaimTransferIsExact(context, tx, event)) {
        reasons.push(`event_${eventIndex}:unverified_creator_claim`); continue;
      }
      writes.push({ cluster: context.cluster, programId: context.programId, market: event.market,
        signature: tx.signature, claimedFeeLamports: event.amountLamports, settledAt: tx.finalizedAt });
    } else {
      if (market.status !== "cancelled" || !market.cancelled) { reasons.push(`event_${eventIndex}:unverified_cancellation`); continue; }
      writes.push({ cluster: context.cluster, programId: context.programId, market: event.market });
    }
  }

  if (context.mode === "ENABLED" && activationEligible && reasons.length === 0) {
    for (const write of writes) {
      if ("feeSource" in write) await dependencies.insertCommission(write);
      else if ("claimedFeeLamports" in write) await dependencies.settleCreatorFees(write);
      else await dependencies.cancelCreatorFees(write);
    }
  }
  return { status: reasons.length ? "rejected" : "processed", writes, reasons };
}
