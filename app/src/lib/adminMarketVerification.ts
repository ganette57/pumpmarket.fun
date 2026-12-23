import "server-only";
import { BorshCoder, EventParser, type Idl } from "@coral-xyz/anchor";
import { Connection, PublicKey, type VersionedTransactionResponse } from "@solana/web3.js";
import bs58 from "bs58";
import idl from "@/idl/funmarket_pump.json";
import { getAdminWallet } from "./admin";

export class AdminMarketEvidenceError extends Error {
  constructor(public readonly code: string, public readonly status = 409) { super(code); }
}
type Rpc = Pick<Connection, "getGenesisHash" | "getTransaction" | "getAccountInfoAndContext" | "getSignaturesForAddress">;
type Input = { action: "approve" | "cancel"; market: string; signature?: string | null; storedSignature?: string | null;
  winningOutcome?: number | null; reason?: string };
const coder = new BorshCoder(idl as Idl);
const COMPUTE = "ComputeBudget111111111111111111111111111111";
let cached: { endpoint: string; rpc: Connection } | undefined;
const genesisCache = new WeakMap<Rpc, { expected: string; expires: number }>();
const fail = (code = "ADMIN_TRANSACTION_EVIDENCE_MISMATCH", status = 409): never => { throw new AdminMarketEvidenceError(code, status); };
function address(value: string): string {
  try { const canonical = new PublicKey(value).toBase58(); if (canonical !== value) throw Error(); return canonical; }
  catch { return fail("ADMIN_INVALID_PUBLIC_IDENTIFIER", 400); }
}
function validSignature(value: string | null | undefined): value is string {
  try { return !!value && bs58.decode(value).length === 64 && bs58.encode(bs58.decode(value)) === value; } catch { return false; }
}
function configuration() {
  const cluster = process.env.ADMIN_SOLANA_CLUSTER;
  const pin = process.env.ADMIN_SOLANA_GENESIS_HASH;
  const program = process.env.ADMIN_SOLANA_PROGRAM_ID;
  const endpoint = process.env.ADMIN_SOLANA_RPC_URL;
  try {
    if (!["devnet", "mainnet-beta"].includes(cluster || "") || !pin || !program || !endpoint) throw Error();
    const url = new URL(endpoint);
    if (url.protocol !== "https:" || url.username || url.password || url.hash || pin !== pin.trim()) throw Error();
    address(pin); address(program);
    const visibleCluster = process.env.NEXT_PUBLIC_SOLANA_CLUSTER?.replace(/^mainnet$/, "mainnet-beta");
    const visibleProgram = process.env[cluster === "devnet" ? "NEXT_PUBLIC_PROGRAM_ID_DEVNET" : "NEXT_PUBLIC_PROGRAM_ID_MAINNET"] || process.env.NEXT_PUBLIC_PROGRAM_ID;
    if (visibleCluster !== cluster || visibleProgram !== program) throw Error();
    const authority = idl.instructions.find(item => item.name === "admin_finalize")?.accounts.find(item => item.name === "admin");
    if (!authority || !("address" in authority) || address(getAdminWallet()) !== authority.address) throw Error();
    return { pin, program, endpoint, admin: getAdminWallet() };
  } catch { return fail("ADMIN_CHAIN_CONFIGURATION_INVALID", 503); }
}
async function network(rpc: Rpc, expected: string) {
  const prior = genesisCache.get(rpc);
  if (prior?.expected === expected && prior.expires > performance.now()) return;
  let actual: string;
  try { actual = await rpc.getGenesisHash(); } catch { return fail("ADMIN_RPC_UNAVAILABLE", 503); }
  if (actual !== expected) return fail("ADMIN_RPC_GENESIS_MISMATCH", 503);
  genesisCache.set(rpc, { expected, expires: performance.now() + 15_000 });
}
function rpcFor(endpoint: string): Rpc {
  if (cached?.endpoint === endpoint) return cached.rpc;
  const rpc = new Connection(endpoint, { commitment: "finalized", disableRetryOnRateLimit: true,
    fetch: (async (input, init) => fetch(input as Parameters<typeof fetch>[0], {
      ...init, signal: AbortSignal.timeout(5000), redirect: "error",
    } as RequestInit)) as import("@solana/web3.js").FetchFn });
  cached = { endpoint, rpc }; return rpc;
}

/** Only reads RPC evidence. No transaction construction, signing or submission. */
export async function verifyAdminMarketCommit(input: Input, injectedRpc?: Rpc) {
  const config = configuration(), market = address(input.market);
  const rpc = injectedRpc ?? rpcFor(config.endpoint);
  await network(rpc, config.pin);
  async function verify(signature: string) {
    let tx: VersionedTransactionResponse | null;
    try { tx = await rpc.getTransaction(signature, { commitment: "finalized", maxSupportedTransactionVersion: 0 }); }
    catch { return fail("ADMIN_RPC_TRANSACTION_UNAVAILABLE", 503); }
    if (!tx) return fail("ADMIN_TRANSACTION_NOT_FINALIZED_OR_UNAVAILABLE");
    if (tx.meta?.err !== null || !Number.isSafeInteger(tx.slot) || tx.slot < 0 || !tx.blockTime
      || !Number.isSafeInteger(tx.blockTime) || !Number.isFinite(new Date(tx.blockTime * 1000).getTime()) || tx.transaction.signatures[0] !== signature
      || (tx.version !== undefined && tx.version !== "legacy" && tx.version !== 0)) return fail();
    const message = tx.transaction.message as unknown as {
      staticAccountKeys?: PublicKey[]; accountKeys?: PublicKey[]; header: { numRequiredSignatures: number };
      compiledInstructions?: { programIdIndex: number; accountKeyIndexes: number[]; data: Uint8Array }[];
      instructions?: { programIdIndex: number; accounts: number[]; data: string }[];
    };
    const keys = [...(message.staticAccountKeys ?? message.accountKeys ?? []), ...(tx.meta?.loadedAddresses?.writable ?? []), ...(tx.meta?.loadedAddresses?.readonly ?? [])];
    if (!Number.isInteger(message.header.numRequiredSignatures) || message.header.numRequiredSignatures < 1
      || message.header.numRequiredSignatures > (message.staticAccountKeys ?? message.accountKeys ?? []).length) return fail();
    if (!keys.slice(0, message.header.numRequiredSignatures).some(key => key.toBase58() === config.admin)) return fail();
    const instructions = message.compiledInstructions ?? message.instructions ?? [];
    if (instructions.some(ix => ![config.program, COMPUTE].includes(keys[ix.programIdIndex]?.toBase58()))) return fail();
    const programInstructions = instructions.filter(ix => keys[ix.programIdIndex]?.toBase58() === config.program);
    if (programInstructions.length !== 1) return fail();
    const instruction = programInstructions[0];
    const indexes = "accountKeyIndexes" in instruction ? instruction.accountKeyIndexes : instruction.accounts;
    if (indexes.length !== 2 || keys[indexes[0]]?.toBase58() !== market || keys[indexes[1]]?.toBase58() !== config.admin) return fail();
    let decoded, instructionBytes: Buffer;
    try {
      instructionBytes = Buffer.from(typeof instruction.data === "string" ? bs58.decode(instruction.data) : instruction.data);
      decoded = coder.instruction.decode(instructionBytes);
    }
    catch { return fail(); }
    const allowed = input.action === "approve" ? ["admin_finalize", "admin_finalize_no_disputes"]
      : input.reason === "no_proposal_24h" || input.reason === "no_proposal_48h" ? ["admin_cancel_no_proposal"] : ["admin_cancel"];
    if (!decoded || !allowed.includes(decoded.name)) return fail();
    if (instructionBytes.length !== (decoded.name === "admin_finalize" ? 9 : 8)) return fail();
    let events;
    try {
      events = [];
      const iterator = new EventParser(new PublicKey(config.program), coder).parseLogs(tx.meta?.logMessages ?? []);
      for (let step = iterator.next(); !step.done; step = iterator.next()) events.push(step.value);
    }
    catch { return fail(); }
    const terminal = events.filter(event => ["Finalized", "Cancelled"].includes(event.name));
    if (terminal.length !== 1 || terminal[0].name !== (input.action === "approve" ? "Finalized" : "Cancelled")) return fail();
    const event = terminal[0].data as Record<string, unknown>;
    if (String(event.market) !== market || String(event.by) !== config.admin) return fail();
    const outcome = event.winning_outcome ?? event.winningOutcome;
    if (input.action === "approve") {
      const instructionOutcome = (decoded.data as Record<string, unknown>).winning_outcome ?? (decoded.data as Record<string, unknown>).winningOutcome;
      if (!Number.isInteger(outcome) || Number(outcome) < 0 || Number(outcome) > 255
        || (input.winningOutcome != null && outcome !== input.winningOutcome)
        || (decoded.name === "admin_finalize" && instructionOutcome !== outcome)) return fail();
    } else {
      const reason = Object.keys(event.reason as object ?? {})[0]?.replace(/_/g, "").toLowerCase();
      if (reason !== (decoded.name === "admin_cancel_no_proposal" ? "noproposal24h" : "admin")) return fail();
    }
    let response;
    try { response = await rpc.getAccountInfoAndContext(new PublicKey(market), { commitment: "finalized", minContextSlot: tx.slot }); }
    catch { return fail("ADMIN_RPC_MARKET_UNAVAILABLE", 503); }
    if (!response.value || response.value.owner.toBase58() !== config.program
      || !Number.isSafeInteger(response.context.slot) || response.context.slot < tx.slot) return fail();
    let state: Record<string, unknown>;
    try { state = coder.accounts.decode("Market", response.value.data) as Record<string, unknown>; } catch { return fail(); }
    const status = Object.keys(state.status as object ?? {})[0]?.toLowerCase();
    if (input.action === "approve") {
      if (status !== "finalized" || state.resolved !== true || state.cancelled !== false
        || (state.winning_outcome ?? state.winningOutcome) !== outcome || Number(outcome) >= Number(state.outcome_count ?? state.outcomeCount)) return fail();
    } else if (status !== "cancelled" || state.cancelled !== true || state.resolved !== false) return fail();
    await network(rpc, config.pin);
    return { signature, slot: tx.slot, finalizedAt: new Date(tx.blockTime * 1000).toISOString(),
      winningOutcome: input.action === "approve" ? Number(outcome) : null,
      cancelReason: input.action === "cancel" ? decoded.name === "admin_cancel_no_proposal" ? "no_proposal_24h" : "admin" : null };
  }
  if (validSignature(input.signature)) return verify(input.signature);
  // Preserve legitimate terminal-state repair without trusting magic browser
  // strings. Prefer stored evidence; otherwise bounded on-chain discovery.
  if (input.signature && input.signature !== "already_cancelled_onchain" && input.signature !== "already_finalized_onchain") {
    return fail("ADMIN_INVALID_TRANSACTION_SIGNATURE", 400);
  }
  if (validSignature(input.storedSignature)) return verify(input.storedSignature);
  let candidates;
  try { candidates = await rpc.getSignaturesForAddress(new PublicKey(market), { limit: 5 }, "finalized"); }
  catch { return fail("ADMIN_RPC_HISTORY_UNAVAILABLE", 503); }
  for (const candidate of candidates) {
    if (candidate.err || !validSignature(candidate.signature) || (candidate.confirmationStatus && candidate.confirmationStatus !== "finalized")) continue;
    try { return await verify(candidate.signature); }
    catch (error) { if (!(error instanceof AdminMarketEvidenceError) || error.status !== 409) throw error; }
  }
  return fail("ADMIN_FINALIZED_RESOLUTION_NOT_FOUND");
}
