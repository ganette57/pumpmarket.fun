const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const cache = new Map();
function loadTs(file) {
  const resolved = path.resolve(file);
  if (cache.has(resolved)) return cache.get(resolved);
  const exports = {};
  cache.set(resolved, exports);
  const source = fs.readFileSync(resolved, "utf8");
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText;
  const localRequire = (name) => {
    if (name === "server-only") return {};
    if (name.startsWith(".")) {
      const target = path.resolve(path.dirname(resolved), name);
      return loadTs(fs.existsSync(target) ? target : `${target}.ts`);
    }
    return require(name);
  };
  new Function("exports", "require", "module", "__filename", "__dirname", compiled)(exports, localRequire, { exports }, resolved, path.dirname(resolved));
  return exports;
}

const { processVerifiedTransaction, REFERRAL_CLAIM_CREATOR_FEES_DISCRIMINATOR_HEX } = loadTs(path.join(__dirname, "../src/lib/referralFinancial/indexer/core.ts"));
const { reconcileBoundedBatch } = loadTs(path.join(__dirname, "../src/lib/referralFinancial/indexer/reconciliation.ts"));
const { referralIndexerMode } = loadTs(path.join(__dirname, "../src/lib/referralFinancial/indexer/config.ts"));

const PROGRAM = "program";
const PLATFORM = "platform";
const OFFICIAL = "official";
const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";
const activeSettings = { commissionsEnabled: true, activationAt: new Date("2026-01-01T00:00:00Z"), activationSlot: 100n, commissionBps: 3000 };
const context = { mode: "DRY_RUN", cluster: "devnet", expectedGenesis: "test-devnet", programId: PROGRAM, platformWallet: PLATFORM,
  officialCreatorWallets: new Set([OFFICIAL]), settings: activeSettings };

function trade(overrides = {}) {
  return { kind: "trade", market: "market", trader: "trader", isBuy: true, amountLamports: 10_000n,
    platformFeeLamports: 100n, creatorFeeLamports: 200n, ...overrides };
}
function tx(events = [trade()], overrides = {}) {
  const platformFees = events.filter((e) => e.kind === "trade").reduce((sum, e) => sum + e.platformFeeLamports, 0n);
  return { signature: "signature", genesisHash: "test-devnet", slot: 200n, finalizedAt: new Date("2026-10-17T00:00:00Z"), commitment: "finalized",
    error: null, invokedProgramIds: [PROGRAM], signers: new Set(["trader", OFFICIAL]),
    lamportDeltas: new Map([[PLATFORM, platformFees], [OFFICIAL, 10_000n]]), feePayer: "trader", feeLamports: 0n,
    topLevelInstructions: [], events, ...overrides };
}
function creatorClaim(overrides = {}) {
  return { kind: "creator_fees_claimed", market: "market", creator: OFFICIAL, amountLamports: 10_000n, ...overrides };
}
function creatorClaimTx(options = {}) {
  const claim = options.claim || creatorClaim();
  const feePayer = options.feePayer || OFFICIAL;
  const feeLamports = options.feeLamports === undefined ? 80n : options.feeLamports;
  const creatorDelta = claim.amountLamports - (feePayer === claim.creator ? feeLamports : 0n);
  const deltas = new Map([[claim.market, -claim.amountLamports], [claim.creator, creatorDelta]]);
  if (feePayer !== claim.creator) deltas.set(feePayer, -feeLamports);
  return tx(options.events || [claim], {
    feePayer,
    feeLamports,
    signers: options.signers || new Set([claim.creator, feePayer]),
    lamportDeltas: options.lamportDeltas || deltas,
    topLevelInstructions: options.topLevelInstructions || [
      { programId: COMPUTE_BUDGET, accounts: [], dataHex: "02" },
      { programId: PROGRAM, accounts: [claim.market, claim.creator], dataHex: REFERRAL_CLAIM_CREATOR_FEES_DISCRIMINATOR_HEX },
    ],
    ...(options.txOverrides || {}),
  });
}
function deps(options = {}) {
  const writes = [];
  const keys = new Set();
  return { writes, keys,
    loadMarket: async (address) => options.marketMissing ? null : ({ address, genesisHash: options.marketGenesis || "test-devnet", ownerProgramId: PROGRAM,
      creator: options.creator || "user-creator", status: options.status || "open", resolved: options.resolved || false,
      cancelled: options.cancelled || false }),
    loadVerifiedAttribution: async () => options.attribution === null ? null : ({ referredWallet: "trader",
      cluster: options.cluster || "devnet", referredIdentity: "did:privy:trader", referrerIdentity: options.referrerIdentity || "did:privy:referrer",
      eligibilityId: "test-financial-eligibility",
      genesisHash: options.genesisHash || "test-devnet",
      referrerWallet: options.referrer || "referrer", verifiedAt: options.verifiedAt || new Date("2026-01-02T00:00:00Z"),
      verifiedSlot: options.verifiedSlot || 101n, revokedAt: options.revokedAt || null }),
    insertCommission: async (write) => { const key = `${write.signature}:${write.eventIndex}:${write.feeSource}`; keys.add(key); writes.push(write); },
    settleCreatorFees: async (write) => writes.push(write), cancelCreatorFees: async (write) => writes.push(write),
  };
}

(async () => {
  for (const transaction of [tx(),tx([trade({ isBuy:false })]),creatorClaimTx(),tx([{kind:'cancelled',market:'market'}])]) {
    const ledger = deps();
    for (const genesisHash of [undefined, '', 'wrong-network']) {
      const rejected = await processVerifiedTransaction(context, { ...transaction, genesisHash }, ledger);
      assert.deepEqual(rejected.reasons, ['invalid_transaction_genesis']);
      assert.equal(ledger.writes.length,0);
    }
    assert.equal((await processVerifiedTransaction({ ...context, expectedGenesis:'' },transaction,ledger)).status,'rejected');
  }
  assert.equal((await processVerifiedTransaction(context,tx(),deps({ genesisHash:'stale-genesis' }))).writes.length,0);
  assert.equal((await processVerifiedTransaction(context,tx(),deps({ marketGenesis:'wrong-genesis' }))).writes.length,0);
  const mainnet = await processVerifiedTransaction({ ...context, cluster:'mainnet-beta', expectedGenesis:'test-mainnet' },
    tx(undefined,{genesisHash:'test-mainnet'}),deps({cluster:'mainnet-beta',genesisHash:'test-mainnet',marketGenesis:'test-mainnet'}));
  assert.equal(mainnet.status,'processed');
  assert.equal(referralIndexerMode({}), "DISABLED");
  assert.equal(referralIndexerMode({ REFERRAL_INDEXER_MODE: "dry_run" }), "DRY_RUN");
  assert.throws(() => referralIndexerMode({ REFERRAL_INDEXER_MODE: "ENABLED" }), /blocked/);
  assert.equal(referralIndexerMode({ REFERRAL_INDEXER_MODE: "ENABLED", REFERRAL_FINANCIAL_ENABLE_ACK: "verified-attribution-v1" }), "ENABLED");

  let result = await processVerifiedTransaction({ ...context, mode: "DISABLED" }, tx(), {
    loadMarket: async () => { throw new Error("disabled mode must not read chain state"); },
  });
  assert.equal(result.status, "disabled");

  result = await processVerifiedTransaction(context, tx(), deps());
  assert.equal(result.status, "processed");
  assert.equal(result.writes.length, 1); // user market excludes creator component
  assert.equal(result.writes[0].commissionLamports, 30n);
  assert.equal(result.writes[0].isBuy, true);

  result = await processVerifiedTransaction(context, tx([trade({ isBuy: false })]), deps());
  assert.equal(result.writes[0].isBuy, false);

  result = await processVerifiedTransaction(context, tx(), deps({ creator: OFFICIAL }));
  assert.deepEqual(result.writes.map((w) => [w.feeSource, w.commissionLamports]), [["platform", 30n], ["official_creator", 60n]]);

  result = await processVerifiedTransaction(context, tx([trade({ amountLamports: 99n, platformFeeLamports: 0n, creatorFeeLamports: 1n })]), deps({ creator: OFFICIAL }));
  assert.deepEqual(result.writes.map((w) => w.commissionLamports), [0n, 0n]);

  for (const [overrides, reason] of [
    [{ invokedProgramIds: ["wrong"] }, "invalid_program_id"], [{ error: { custom: 1 } }, "transaction_failed"],
    [{ commitment: "confirmed" }, "transaction_not_finalized"], [{ signers: new Set() }, "invalid_trader_signer"],
  ]) {
    result = await processVerifiedTransaction(context, tx([trade()], overrides), deps());
    assert.ok(result.reasons.some((value) => value.includes(reason)), reason);
  }
  result = await processVerifiedTransaction(context, tx([trade({ platformFeeLamports: 99n })], { lamportDeltas: new Map([[PLATFORM, 99n]]) }), deps());
  assert.ok(result.reasons.some((value) => value.includes("forged_fee_values")));
  result = await processVerifiedTransaction(context, tx(), deps({ attribution: null }));
  assert.ok(result.reasons.some((value) => value.includes("missing_verified_attribution")));
  result = await processVerifiedTransaction(context, tx(), deps({ referrer: "trader" }));
  assert.ok(result.reasons.some((value) => value.includes("self_referral")));
  result = await processVerifiedTransaction(context, tx(), deps({ verifiedSlot: 300n }));
  assert.ok(result.reasons.some((value) => value.includes("attribution_not_verified")));
  for (const options of [ { cluster: "mainnet-beta" }, { verifiedSlot: 200n },
    { revokedAt: new Date("2026-10-16T00:00:00Z") }, { verifiedAt: new Date("2026-10-18T00:00:00Z") } ]) {
    result = await processVerifiedTransaction(context, tx(), deps(options));
    assert.equal(result.writes.length, 0);
    assert.equal(result.status, "rejected");
  }
  result = await processVerifiedTransaction(context, tx(), deps({ referrerIdentity: "did:privy:trader" }));
  assert.equal(result.writes.length, 0);
  assert.ok(result.reasons.some((value) => value.includes("self_referral")));
  result = await processVerifiedTransaction({ ...context, settings: { ...activeSettings, activationSlot: 300n } }, tx(), deps());
  assert.ok(result.reasons.includes("activation_disabled_or_trade_too_early"));
  assert.equal(result.writes.length, 1); // dry-run still reports the estimate, but cannot accrue it

  const multiple = tx([trade(), trade({ market: "market2", isBuy: false, amountLamports: 20_000n, platformFeeLamports: 200n, creatorFeeLamports: 400n })]);
  result = await processVerifiedTransaction(context, multiple, deps());
  assert.deepEqual(result.writes.map((w) => w.eventIndex), [0, 1]);

  const claimMarket = { creator: OFFICIAL, status: "finalized", resolved: true };
  let claimDeps = deps(claimMarket);
  result = await processVerifiedTransaction(context, creatorClaimTx(), claimDeps);
  assert.equal(result.writes.length, 1); // delayed creator claim settlement action
  assert.equal(result.writes[0].claimedFeeLamports, 10_000n);
  assert.equal(claimDeps.writes.length, 0); // DRY_RUN cannot settle creator fees

  // The creator may pay the transaction fee: its net delta is gross claim minus the exact RPC fee.
  assert.equal(result.status, "processed");

  // A distinct signed fee payer is accepted only when its exact fee debit and the creator's exact gross receipt are visible.
  result = await processVerifiedTransaction(context, creatorClaimTx({ feePayer: "fee-payer" }), deps(claimMarket));
  assert.equal(result.status, "processed");
  assert.equal(result.writes[0].claimedFeeLamports, 10_000n);

  const exactClaimInstruction = (market = "market", creator = OFFICIAL, programId = PROGRAM) => ({
    programId, accounts: [market, creator], dataHex: REFERRAL_CLAIM_CREATOR_FEES_DISCRIMINATOR_HEX,
  });
  const rejectedClaims = [
    [creatorClaimTx({ topLevelInstructions: [exactClaimInstruction("market", "wrong-recipient")] }), claimMarket, "incorrect recipient"],
    [creatorClaimTx({ topLevelInstructions: [exactClaimInstruction("wrong-market", OFFICIAL)] }), claimMarket, "incorrect market account"],
    [creatorClaimTx({ signers: new Set(["fee-payer"]), feePayer: "fee-payer" }), claimMarket, "incorrect creator signer"],
    [creatorClaimTx({ txOverrides: { invokedProgramIds: ["wrong-program"] }, topLevelInstructions: [exactClaimInstruction("market", OFFICIAL, "wrong-program")] }), claimMarket, "wrong program ID"],
    [creatorClaimTx({ claim: creatorClaim({ amountLamports: 10_001n }), lamportDeltas: new Map([["market", -10_000n], [OFFICIAL, 9_920n]]) }), claimMarket, "wrong claim amount"],
    [creatorClaimTx({ lamportDeltas: new Map([["market", -9_999n], [OFFICIAL, 9_920n]]) }), claimMarket, "incorrect market debit"],
    [creatorClaimTx({
      lamportDeltas: new Map([["market", -9_000n], [OFFICIAL, 9_920n], ["unrelated", -1_000n]]),
      topLevelInstructions: [exactClaimInstruction(), { programId: "11111111111111111111111111111111", accounts: ["unrelated", OFFICIAL], dataHex: "02" }],
    }), claimMarket, "unrelated transfer masking a missing receipt"],
  ];
  for (const [claimTransaction, marketOptions, label] of rejectedClaims) {
    result = await processVerifiedTransaction(context, claimTransaction, deps(marketOptions));
    assert.equal(result.status, "rejected", label);
    assert.equal(result.writes.length, 0, label);
  }

  const duplicateClaim = creatorClaim();
  result = await processVerifiedTransaction(context, creatorClaimTx({ events: [duplicateClaim, duplicateClaim] }), deps(claimMarket));
  assert.ok(result.reasons.includes("duplicate_creator_claim_event"));
  assert.equal(result.writes.length, 0);

  for (const invalidMarketState of [
    { creator: OFFICIAL, status: "cancelled", resolved: true, cancelled: true },
    { creator: OFFICIAL, status: "proposed", resolved: false },
  ]) {
    result = await processVerifiedTransaction(context, creatorClaimTx(), deps(invalidMarketState));
    assert.equal(result.status, "rejected");
    assert.equal(result.writes.length, 0);
  }

  const outsiderClaim = creatorClaim({ creator: "outsider" });
  result = await processVerifiedTransaction(context, creatorClaimTx({ claim: outsiderClaim }),
    deps({ creator: "outsider", status: "finalized", resolved: true }));
  assert.ok(result.reasons.some((value) => value.includes("invalid_creator_claim")));
  assert.equal(result.writes.length, 0);

  const cancelled = { kind: "cancelled", market: "market" };
  result = await processVerifiedTransaction(context, tx([cancelled]), deps({ status: "cancelled", cancelled: true }));
  assert.equal(result.writes.length, 1);

  const ledger = deps();
  const enabled = { ...context, mode: "ENABLED" };
  await processVerifiedTransaction(enabled, tx(), ledger);
  await processVerifiedTransaction(enabled, tx(), ledger); // duplicate delivery
  assert.equal(ledger.keys.size, 1); // Phase A source key is stable/idempotent

  let first = true;
  let reconciliation = await reconcileBoundedBatch([{ signature: "a", slot: 1n }, { signature: "b", slot: 2n }], 10, async (candidate) => {
    if (candidate.signature === "b" && first) { first = false; throw new Error("temporary RPC failure"); }
    return { ...candidate, state: "processed" };
  });
  assert.equal(reconciliation.checkpointSlot, 1n);
  assert.equal(reconciliation.outcomes[1].state, "retry"); // RPC/webhook outage is explicit and bounded
  reconciliation = await reconcileBoundedBatch([{ signature: "b", slot: 2n }], 10, async (candidate) => ({ ...candidate, state: "processed" }));
  assert.equal(reconciliation.checkpointSlot, 2n); // restart resumes unresolved candidate
  await assert.rejects(() => reconcileBoundedBatch([], 101, async () => null), /between 1 and 100/);

  console.log("PASS: referral indexer verification, eligibility, delayed settlement, cancellation, idempotency and reconciliation");
})().catch((error) => { console.error(error); process.exitCode = 1; });
