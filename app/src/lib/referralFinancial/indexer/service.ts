import "server-only";

import { supabaseServer } from "@/lib/supabaseServer";
import { lamportsToDatabaseString } from "../accounting";
import { REFERRAL_OFFICIAL_CREATORS, REFERRAL_PLATFORM_WALLETS, REFERRAL_PROGRAM_IDS, referralIndexerMode } from "./config";
import { processVerifiedTransaction, verifiedActivityWrites, type FinancialSettings, type IndexerDependencies, type ReferralCluster } from "./core";
import { fetchFinalizedTransaction, fetchMarketSnapshot, transactionEvidenceRpc } from "./solana";
import { assertFinancialNetwork, expectedFinancialGenesis, financialRpc, verifiedFinancialRpc } from "../network";
import { manualDevnetMode, validateManualSignature, type ManualDevnetExecution } from "./manual";

export async function processReferralSignature(cluster: ReferralCluster, signature: string, manual?: ManualDevnetExecution, recordActivity = false, detailsOnly = false) {
  const mode = detailsOnly ? "DRY_RUN" : manual ? manualDevnetMode(cluster, manual.write) : referralIndexerMode();
  if (detailsOnly && (!recordActivity || manual)) throw new Error("Metadata replay must be activity-only");
  if (mode === "DISABLED" && !recordActivity) return { status: "disabled", writes: [], reasons: [] } as const;
  if (manual) validateManualSignature(signature);
  const programId = REFERRAL_PROGRAM_IDS[cluster];
  const initialConnection = await verifiedFinancialRpc(cluster);
  const expectedGenesis = expectedFinancialGenesis(cluster);
  const supabase = supabaseServer();
  const [{ data: settingsRow, error: settingsError }, transaction] = await Promise.all([
    supabase.from("referral_financial_settings").select("commissions_enabled,activation_at,activation_slot,commission_bps").eq("cluster", cluster).single(),
    fetchFinalizedTransaction(initialConnection, signature, programId, cluster),
  ]);
  const connection = transactionEvidenceRpc(transaction) ?? initialConnection;
  if (settingsError || !settingsRow) throw new Error(`Unable to load referral settings: ${settingsError?.message ?? "missing row"}`);
  if (manual && (Number(settingsRow.commission_bps) !== 3000
    || transaction.events.length !== 1 || transaction.events[0].kind !== "trade" || !transaction.events[0].isBuy)) {
    throw new Error("Manual DEVNET test requires exactly one BUY event at 3000 bps");
  }
  if (typeof settingsRow.activation_slot === "number" && !Number.isSafeInteger(settingsRow.activation_slot)) {
    throw new Error("Unsafe activation slot");
  }
  const persistedCommissionIds: string[] = [];
  const settings: FinancialSettings = {
    commissionsEnabled: Boolean(settingsRow.commissions_enabled),
    activationAt: settingsRow.activation_at ? new Date(settingsRow.activation_at) : null,
    activationSlot: settingsRow.activation_slot === null ? null : BigInt(settingsRow.activation_slot),
    commissionBps: Number(settingsRow.commission_bps),
  };
  const dependencies: IndexerDependencies = {
    loadMarket: (address, slot) => fetchMarketSnapshot(connection, address, programId, slot, cluster),
    async loadVerifiedAttribution(wallet) {
      await assertFinancialNetwork(connection, cluster);
      const { data, error } = await supabase.rpc("referral_resolve_financial_attribution", {
        cluster_in: cluster, wallet_in: wallet,
      }).maybeSingle<{ referred_did: string; referrer_did: string; eligibility_id: string;
        referred_wallet: string; referrer_wallet: string; verified_at: string; verified_slot: string; eligibility_genesis: string }>();
      if (error) throw new Error(`Unable to load verified attribution: ${error.message}`);
      if (data && data.eligibility_genesis !== expectedFinancialGenesis(cluster)) {
        throw new Error("Stored financial eligibility genesis mismatch");
      }
      return data ? { cluster, referredIdentity: data.referred_did, referrerIdentity: data.referrer_did,
        genesisHash: data.eligibility_genesis,
        eligibilityId: data.eligibility_id, referredWallet: data.referred_wallet, referrerWallet: data.referrer_wallet,
        verifiedAt: new Date(data.verified_at), verifiedSlot: BigInt(data.verified_slot),
        revokedAt: null } : null;
    },
    async insertCommission(input) {
      await assertFinancialNetwork(connection, cluster);
      if (expectedFinancialGenesis(cluster) !== expectedGenesis) throw new Error("Financial genesis pin changed during ingestion");
      const { data, error } = await supabase.rpc("referral_insert_verified_commission", {
        cluster_in: input.cluster, program_id_in: input.programId, trade_signature_in: input.signature,
        event_index_in: input.eventIndex, fee_source_in: input.feeSource, referrer_wallet_in: input.referrerWallet,
        referred_wallet_in: input.referredWallet, market_address_in: input.market, market_creator_in: input.marketCreator,
        is_buy_in: input.isBuy, eligible_fee_lamports_in: lamportsToDatabaseString(input.eligibleFeeLamports),
        trade_slot_in: input.slot.toString(), trade_finalized_at_in: input.finalizedAt.toISOString(),
      });
      if (error) throw new Error(`Commission ledger write failed: ${error.message}`);
      if (manual) {
        if (typeof data !== "string") throw new Error("Commission acknowledgement missing; verify ledger before replay");
        persistedCommissionIds.push(data);
      }
    },
    async settleCreatorFees(input) {
      await assertFinancialNetwork(connection, cluster);
      if (expectedFinancialGenesis(cluster) !== expectedGenesis) throw new Error("Financial genesis pin changed during ingestion");
      const { error } = await supabase.rpc("referral_settle_official_creator_commissions", {
        cluster_in: input.cluster, program_id_in: input.programId, market_address_in: input.market,
        settlement_signature_in: input.signature, claimed_fee_lamports_in: lamportsToDatabaseString(input.claimedFeeLamports),
        settled_at_in: input.settledAt.toISOString(),
      });
      if (error) throw new Error(`Creator settlement failed: ${error.message}`);
    },
    async cancelCreatorFees(input) {
      await assertFinancialNetwork(connection, cluster);
      if (expectedFinancialGenesis(cluster) !== expectedGenesis) throw new Error("Financial genesis pin changed during ingestion");
      const { error } = await supabase.rpc("referral_cancel_official_creator_commissions", {
        cluster_in: input.cluster, program_id_in: input.programId, market_address_in: input.market,
      });
      if (error) throw new Error(`Creator cancellation failed: ${error.message}`);
    },
  };
  let result = await processVerifiedTransaction({ mode: recordActivity || mode === "DISABLED" ? "DRY_RUN" : mode, cluster, expectedGenesis, programId, platformWallet: REFERRAL_PLATFORM_WALLETS[cluster],
    officialCreatorWallets: REFERRAL_OFFICIAL_CREATORS, settings }, transaction, dependencies);
  if (recordActivity) {
    const titles = new Map<string, string | null>();
    for (const write of verifiedActivityWrites(result)) {
      await assertFinancialNetwork(connection, cluster);
      if (expectedFinancialGenesis(cluster) !== expectedGenesis) throw new Error("Activity genesis pin changed");
      const event = transaction.events[write.eventIndex];
      if (event.kind !== "trade" || event.market !== write.market || event.trader !== write.referredWallet || event.isBuy !== write.isBuy) throw new Error("Activity event mismatch");
      // The on-chain Market has no question/title field. Read display metadata
      // by the independently verified address only; never use it as evidence.
      if (!titles.has(write.market)) {
        let title: string | null = null;
        try {
          const found = await supabase.from("markets").select("question").eq("market_address", write.market).maybeSingle();
          if (!found.error && typeof found.data?.question === "string") title = found.data.question.slice(0, 500);
        } catch { /* Optional label only; all financial evidence remains on-chain. */ }
        titles.set(write.market, title);
      }
      const { error } = await supabase.rpc("referral_record_real_activity", { input_in: {
        cluster, programId, signature: write.signature, eventIndex: write.eventIndex, wallet: write.referredWallet,
        market: write.market, isBuy: write.isBuy, slot: write.slot.toString(), finalizedAt: write.finalizedAt.toISOString(), genesis: expectedGenesis,
        grossLamports: event.amountLamports.toString(), platformFeeLamports: event.platformFeeLamports.toString(),
        creatorFeeLamports: event.creatorFeeLamports.toString(), marketName: titles.get(write.market) ?? null,
      } });
      if (error) throw new Error("Verified activity ledger unavailable");
    }
  }
  if (recordActivity && mode === "ENABLED") result = await processVerifiedTransaction({ mode, cluster, expectedGenesis, programId,
    platformWallet: REFERRAL_PLATFORM_WALLETS[cluster], officialCreatorWallets: REFERRAL_OFFICIAL_CREATORS, settings }, transaction, dependencies);
  return { ...result, verifiedSlot: transaction.slot, verifiedSignature: transaction.signature,
    ...(manual ? { persistedCommissionIds, execution: manual.write ? "MANUAL_DEVNET_WRITE" : "MANUAL_DEVNET_DRY_RUN" } : {}) };
}

/** Read-only preparation: exact existing resolver, never browser-provided identity. */
export async function inspectManualDevnetWallet(wallet: string) {
  manualDevnetMode("devnet", false);
  const connection = financialRpc("devnet");
  const genesis = await assertFinancialNetwork(connection, "devnet");
  const slot = await connection.getSlot("finalized");
  if (!Number.isSafeInteger(slot) || slot < 0) throw new Error("Unsafe finalized slot");
  const { data, error } = await supabaseServer().rpc("referral_resolve_financial_attribution", {
    cluster_in: "devnet", wallet_in: wallet,
  }).maybeSingle<{ referred_wallet: string; referrer_wallet: string; eligibility_genesis: string; verified_slot: string; verified_at: string }>();
  if (error || !data || data.referred_wallet !== wallet || data.eligibility_genesis !== genesis
    || BigInt(data.verified_slot) >= BigInt(slot)) throw new Error("Wallet has no matching ready financial attribution");
  return { cluster: "devnet", genesis, finalizedSlot: String(slot), buyerWallet: data.referred_wallet,
    referrerWallet: data.referrer_wallet, eligibilitySlot: data.verified_slot, eligibleAt: data.verified_at };
}
