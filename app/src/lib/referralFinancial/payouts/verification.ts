import "server-only";
import { PublicKey, SystemProgram, Transaction, TransactionInstruction, type Connection } from "@solana/web3.js";
import type { ReferralCluster } from "../indexer/core";
import { assertFinancialNetwork, expectedFinancialGenesis } from "../network";
import { canonicalWallet } from "../attribution/security";

const MEMO = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
export const MINIMUM_PAYOUT_LAMPORTS = BigInt(10_000_000);
export interface PayoutIntent {
  id: string; cluster: ReferralCluster; source: string; recipient: string; amountLamports: string;
  batchStatus: "approved" | "processing" | "completed" | "partial"; payoutStatus: "approved" | "processing" | "uncertain" | "confirmed";
  approvedBy: string;
}
export function validatePayoutIntent(intent: PayoutIntent): bigint {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(intent.id)
    || !["devnet", "mainnet-beta"].includes(intent.cluster)
    || !["approved", "processing", "completed", "partial"].includes(intent.batchStatus)
    || !["approved", "processing", "uncertain", "confirmed"].includes(intent.payoutStatus)
    || !intent.approvedBy?.trim() || !/^[1-9][0-9]{0,18}$/.test(intent.amountLamports)) throw new Error("Invalid approved payout intent");
  canonicalWallet(intent.source); canonicalWallet(intent.recipient);
  const amount = BigInt(intent.amountLamports);
  if (intent.source === intent.recipient || amount < MINIMUM_PAYOUT_LAMPORTS || amount > BigInt("9223372036854775807")) throw new Error("Invalid payout amount or destination");
  return amount;
}
const memo = (intent: PayoutIntent) => Buffer.from(`FunMarket referral payout v1:${intent.id}`, "utf8");

/** Offline envelope only. No signer, private key, RPC write, timer or worker. */
export function buildUnsignedPayout(intent: PayoutIntent, blockhash: string, lastValidBlockHeight: number): Transaction {
  const amount = validatePayoutIntent(intent);
  if (new PublicKey(blockhash).toBase58() !== blockhash || !Number.isSafeInteger(lastValidBlockHeight)
    || lastValidBlockHeight < 0 || !["approved", "processing"].includes(intent.batchStatus) || intent.payoutStatus !== "approved") throw new Error("Payout cannot be prepared");
  return new Transaction({ feePayer: new PublicKey(intent.source), blockhash, lastValidBlockHeight })
    .add(SystemProgram.transfer({ fromPubkey: new PublicKey(intent.source), toPubkey: new PublicKey(intent.recipient), lamports: amount }))
    .add(new TransactionInstruction({ programId: MEMO, keys: [], data: memo(intent) }));
}

export async function verifyFinalizedPayout(rpc: Connection, intent: PayoutIntent, signature: string) {
  const amount = validatePayoutIntent(intent);
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature)) throw new Error("Invalid payout signature");
  const pin = expectedFinancialGenesis(intent.cluster);
  await assertFinancialNetwork(rpc, intent.cluster);
  const [statuses, tx] = await Promise.all([
    rpc.getSignatureStatuses([signature], { searchTransactionHistory: true }),
    rpc.getTransaction(signature, { commitment: "finalized", maxSupportedTransactionVersion: 0 }),
  ]);
  const status = statuses.value[0];
  if (!status || status.err || status.confirmationStatus !== "finalized" || !tx?.meta || tx.meta.err
    || tx.slot !== status.slot || !Number.isSafeInteger(tx.slot) || tx.slot < 0
    || !tx.blockTime || !Number.isSafeInteger(tx.blockTime)
    || tx.transaction.signatures[0] !== signature || tx.transaction.signatures.length !== 1) throw new Error("Payout is not independently finalized");
  // Only an exact, simple transfer + payout-ID memo is supported. Reject opaque,
  // multi-party and versioned transactions rather than infer net receipt loosely.
  const msg = tx.transaction.message;
  if (msg.version !== "legacy" || msg.header.numRequiredSignatures !== 1
    || msg.header.numReadonlySignedAccounts !== 0 || msg.header.numReadonlyUnsignedAccounts !== 2
    || (tx.meta.innerInstructions || []).some(group => group.instructions.length)) throw new Error("Complex payout transaction rejected");
  const keys = msg.staticAccountKeys;
  if (keys.length !== 4 || keys[0].toBase58() !== intent.source || keys[1].toBase58() !== intent.recipient) throw new Error("Payout signer or recipient mismatch");
  const instructions = msg.compiledInstructions;
  const transfer = instructions[0], note = instructions[1];
  if (instructions.length !== 2 || !transfer || !note
    || !keys[transfer.programIdIndex]?.equals(SystemProgram.programId)
    || transfer.accountKeyIndexes.length !== 2 || transfer.accountKeyIndexes[0] !== 0 || transfer.accountKeyIndexes[1] !== 1
    || transfer.data.length !== 12 || Buffer.from(transfer.data).readUInt32LE(0) !== 2
    || Buffer.from(transfer.data).readBigUInt64LE(4) !== amount
    || !keys[note.programIdIndex]?.equals(MEMO) || note.accountKeyIndexes.length !== 0
    || !Buffer.from(note.data).equals(memo(intent))) throw new Error("Payout instruction or amount mismatch");
  const { preBalances, postBalances, fee } = tx.meta;
  if (preBalances.length !== 4 || postBalances.length !== 4 || ![fee, ...preBalances, ...postBalances]
    .every(value => Number.isSafeInteger(value) && value >= 0)) throw new Error("Unsafe payout integer evidence");
  for (let i = 0; i < 4; i++) {
    const delta = BigInt(postBalances[i]) - BigInt(preBalances[i]);
    const expected = i === 0 ? -amount - BigInt(fee) : i === 1 ? amount : BigInt(0);
    if (delta !== expected) throw new Error("Payout exact balance evidence mismatch");
  }
  await assertFinancialNetwork(rpc, intent.cluster);
  if (expectedFinancialGenesis(intent.cluster) !== pin) throw new Error("Payout genesis configuration changed");
  return { payoutId: intent.id, signature, slot: BigInt(tx.slot).toString(),
    amountLamports: amount.toString(), feeLamports: BigInt(fee).toString(),
    finalizedAt: new Date(tx.blockTime * 1000).toISOString(), cluster: intent.cluster };
}
