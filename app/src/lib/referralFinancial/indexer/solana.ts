import "server-only";

import { BorshCoder, EventParser, type Idl } from "@coral-xyz/anchor";
import { Connection, PublicKey, type VersionedTransactionResponse } from "@solana/web3.js";
import bs58 from "bs58";
import idl from "@/idl/funmarket_pump.json";
import type { ChainEvent, MarketSnapshot, VerifiedTransaction, ReferralCluster } from "./core";
import { assertFinancialNetwork, financialRpcCandidates, isFinancialGenesisMismatch } from "../network";

const coder = new BorshCoder(idl as Idl);
const transactionRpcs = new WeakMap<VerifiedTransaction, Connection>();
export function transactionEvidenceRpc(transaction: VerifiedTransaction): Connection | null {
  return transactionRpcs.get(transaction) ?? null;
}

function bigintValue(value: unknown): bigint {
  if (value && typeof value === "object" && "toString" in value) return BigInt(String(value));
  return BigInt(value as string | number | bigint);
}

function field(record: Record<string, unknown>, camel: string, snake: string): unknown {
  return record[camel] ?? record[snake];
}

function pubkey(value: unknown): string { return new PublicKey(String(value)).toBase58(); }

export function decodeReferralEvents(programId: string, logs: readonly string[]): ChainEvent[] {
  const parser = new EventParser(new PublicKey(programId), coder);
  const events: ChainEvent[] = [];
  const iterator = parser.parseLogs([...logs]);
  for (let step = iterator.next(); !step.done; step = iterator.next()) {
    const decoded = step.value;
    const data = decoded.data as Record<string, unknown>;
    if (decoded.name === "TradeExecuted") {
      events.push({ kind: "trade", market: pubkey(data.market), trader: pubkey(data.user),
        isBuy: Boolean(field(data, "isBuy", "is_buy")), amountLamports: bigintValue(field(data, "amountLamports", "amount_lamports")),
        platformFeeLamports: bigintValue(field(data, "platformFeeLamports", "platform_fee_lamports")),
        creatorFeeLamports: bigintValue(field(data, "creatorFeeLamports", "creator_fee_lamports")) });
    } else if (decoded.name === "CreatorFeesClaimed") {
      events.push({ kind: "creator_fees_claimed", market: pubkey(data.market), creator: pubkey(data.creator),
        amountLamports: bigintValue(field(data, "amountLamports", "amount_lamports")) });
    } else if (decoded.name === "Cancelled") {
      events.push({ kind: "cancelled", market: pubkey(data.market) });
    }
  }
  return events;
}

function transactionKeys(tx: VersionedTransactionResponse): PublicKey[] {
  const message = tx.transaction.message as unknown as {
    staticAccountKeys?: PublicKey[]; accountKeys?: PublicKey[];
  };
  return [
    ...(message.staticAccountKeys ?? message.accountKeys ?? []),
    ...(tx.meta?.loadedAddresses?.writable ?? []),
    ...(tx.meta?.loadedAddresses?.readonly ?? []),
  ];
}

function instructionDataHex(value: Uint8Array | string): string {
  return Buffer.from(typeof value === "string" ? bs58.decode(value) : value).toString("hex");
}

export function normalizeFinalizedTransaction(
  signature: string,
  programId: string,
  tx: VersionedTransactionResponse,
  genesisHash: string,
): VerifiedTransaction {
  if (!tx.meta || !tx.blockTime) throw new Error("finalized transaction metadata is unavailable");
  const keys = transactionKeys(tx);
  if (!Number.isSafeInteger(tx.slot) || tx.slot < 0 || !Number.isSafeInteger(tx.blockTime)
    || !Number.isSafeInteger(tx.meta.fee) || tx.meta.fee < 0
    || tx.meta.preBalances.length !== keys.length || tx.meta.postBalances.length !== keys.length
    || [...tx.meta.preBalances, ...tx.meta.postBalances].some(value => !Number.isSafeInteger(value) || value < 0)) {
    throw new Error("Unsafe or incomplete finalized integer metadata");
  }
  const message = tx.transaction.message as unknown as {
    header: { numRequiredSignatures: number };
    compiledInstructions?: { programIdIndex: number; accountKeyIndexes: number[]; data: Uint8Array }[];
    instructions?: { programIdIndex: number; accounts: number[]; data: string }[];
  };
  const signers = new Set(keys.slice(0, message.header.numRequiredSignatures).map((key) => key.toBase58()));
  const compiledInstructions = message.compiledInstructions ?? message.instructions ?? [];
  const topLevelInstructions = compiledInstructions.map((instruction) => {
    const accountIndexes = "accountKeyIndexes" in instruction ? instruction.accountKeyIndexes : instruction.accounts;
    return {
      programId: keys[instruction.programIdIndex]?.toBase58() ?? "",
      accounts: accountIndexes.map((index) => keys[index]?.toBase58() ?? ""),
      dataHex: instructionDataHex(instruction.data),
    };
  });
  const invokedProgramIds = topLevelInstructions.map((instruction) => instruction.programId).filter(Boolean);
  const lamportDeltas = new Map<string, bigint>();
  keys.forEach((key, index) => lamportDeltas.set(key.toBase58(), BigInt(tx.meta!.postBalances[index] ?? 0) - BigInt(tx.meta!.preBalances[index] ?? 0)));
  return {
    signature, genesisHash, slot: BigInt(tx.slot), finalizedAt: new Date(tx.blockTime * 1000), commitment: "finalized",
    error: tx.meta.err, invokedProgramIds, signers, lamportDeltas,
    feePayer: keys[0]?.toBase58() ?? "", feeLamports: BigInt(tx.meta.fee), topLevelInstructions,
    events: decodeReferralEvents(programId, tx.meta.logMessages ?? []),
  };
}

export async function fetchFinalizedTransaction(connection: Connection, signature: string, programId: string, cluster: ReferralCluster): Promise<VerifiedTransaction> {
  let unavailable: unknown = new Error("finalized transaction is temporarily unavailable");
  for (const rpc of financialRpcCandidates(cluster, connection)) {
    let genesisHash: string;
    try { genesisHash = await assertFinancialNetwork(rpc, cluster); }
    catch (error) {
      if (isFinancialGenesisMismatch(error)) throw error;
      // SDK transport messages may contain a provider URL/API key. Preserve only
      // the operator CLI's fixed diagnostic errors, never raw network details.
      unavailable = (error as { diagnosticCode?: string })?.diagnosticCode ? error : new Error("Financial RPC genesis read failed");
      continue;
    }
    let tx: VersionedTransactionResponse | null;
    try { tx = await rpc.getTransaction(signature, { commitment: "finalized", maxSupportedTransactionVersion: 0 }); }
    catch (error) {
      const failure = error as { code?: number; diagnosticCode?: string };
      if (failure.code === -32015) throw new Error("Unsupported financial transaction version");
      if (failure.diagnosticCode === "TRANSACTION_VERSION_UNSUPPORTED"
        || failure.diagnosticCode === "TRANSACTION_FAILED_ON_CHAIN") throw error;
      unavailable = failure.diagnosticCode ? error : new Error("finalized transaction RPC read failed"); continue;
    }
    if (!tx) { unavailable = new Error("finalized transaction is temporarily unavailable"); continue; }
    // Once evidence is present, NEVER try another provider to bypass invalid
    // metadata/decoding/signature/financial checks. No confirmed downgrade.
    await assertFinancialNetwork(rpc, cluster);
    if (tx.transaction.signatures[0] !== signature) throw new Error("Financial transaction signature mismatch");
    if (tx.version !== undefined && tx.version !== "legacy" && tx.version !== 0) throw new Error("Unsupported financial transaction version");
    const normalized = normalizeFinalizedTransaction(signature, programId, tx, genesisHash);
    transactionRpcs.set(normalized, rpc);
    return normalized;
  }
  throw unavailable;
}

export async function fetchMarketSnapshot(
  connection: Connection,
  address: string,
  programId: string,
  minimumSlot: bigint,
  cluster: ReferralCluster,
): Promise<MarketSnapshot | null> {
  const genesisHash = await assertFinancialNetwork(connection, cluster);
  if (minimumSlot > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("slot exceeds safe RPC integer range");
  const response = await connection.getAccountInfoAndContext(new PublicKey(address), {
    commitment: "finalized", minContextSlot: Number(minimumSlot),
  });
  if (!response.value) return null;
  await assertFinancialNetwork(connection, cluster);
  const decoded = coder.accounts.decode("Market", response.value.data) as Record<string, unknown>;
  const statusValue = decoded.status as Record<string, unknown>;
  const status = Object.keys(statusValue)[0]?.toLowerCase() as MarketSnapshot["status"];
  return { address, genesisHash, ownerProgramId: response.value.owner.toBase58(), creator: pubkey(decoded.creator), status,
    resolved: Boolean(decoded.resolved), cancelled: Boolean(decoded.cancelled) };
}
