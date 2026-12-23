const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ts = require("typescript");

const accounting = {};
const source = fs.readFileSync(
  path.join(__dirname, "../src/lib/referralFinancial/accounting.ts"),
  "utf8",
);
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
new Function("exports", "require", compiled)(accounting, (name) => {
  if (name === "server-only") return {};
  return require(name);
});

const {
  calculateReferralCommissionLamports,
  databaseBigintToLamports,
  isCommissionTransitionAllowed,
  isPayoutTransitionAllowed,
  lamportsToDatabaseString,
  meetsReferralMinimumPayout,
  nextReferralPayoutMondayUtc,
} = accounting;

assert.equal(calculateReferralCommissionLamports(0n), 0n);
assert.equal(calculateReferralCommissionLamports(1n), 0n);
assert.equal(calculateReferralCommissionLamports(3n), 0n);
assert.equal(calculateReferralCommissionLamports(4n), 1n);
assert.equal(calculateReferralCommissionLamports(10_000_000n), 3_000_000n);
assert.equal(calculateReferralCommissionLamports(20_000_000n), 6_000_000n);
assert.equal(
  calculateReferralCommissionLamports(9_223_372_036_854_775_807n),
  2_767_011_611_056_432_742n,
);
assert.throws(() => calculateReferralCommissionLamports(-1n), /negative/);
assert.throws(() => calculateReferralCommissionLamports(1n, 0), /basis points/);
assert.throws(() => calculateReferralCommissionLamports(1n, 10_001), /basis points/);

assert.equal(lamportsToDatabaseString(9_223_372_036_854_775_807n), "9223372036854775807");
assert.equal(databaseBigintToLamports("9223372036854775807"), 9_223_372_036_854_775_807n);
assert.throws(() => databaseBigintToLamports("1.1"), /integer string/);
assert.throws(() => databaseBigintToLamports("-1"), /integer string/);

assert.equal(isCommissionTransitionAllowed("pending", "available"), true);
assert.equal(isCommissionTransitionAllowed("available", "reserved"), true);
assert.equal(isCommissionTransitionAllowed("reserved", "paid"), true);
assert.equal(isCommissionTransitionAllowed("reserved", "cancelled"), false);
assert.equal(isCommissionTransitionAllowed("paid", "available"), false);
assert.equal(isCommissionTransitionAllowed("cancelled", "pending"), false);

assert.equal(isPayoutTransitionAllowed("pending", "approved"), true);
assert.equal(isPayoutTransitionAllowed("approved", "processing"), true);
assert.equal(isPayoutTransitionAllowed("processing", "uncertain"), true);
assert.equal(isPayoutTransitionAllowed("uncertain", "confirmed"), true);
assert.equal(isPayoutTransitionAllowed("confirmed", "processing"), false);

assert.equal(meetsReferralMinimumPayout(9_999_999n), false);
assert.equal(meetsReferralMinimumPayout(10_000_000n), true);
assert.equal(meetsReferralMinimumPayout(10_000_001n), true);

assert.equal(
  nextReferralPayoutMondayUtc(new Date("2026-10-15T12:00:00+02:00")).toISOString(),
  "2026-10-19T00:00:00.000Z",
);
assert.equal(
  nextReferralPayoutMondayUtc(new Date("2026-10-19T00:00:00Z")).toISOString(),
  "2026-10-26T00:00:00.000Z",
);

console.log("PASS: referral financial BigInt arithmetic, transitions, threshold and Monday UTC schedule");
