'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const nacl = require('tweetnacl');
const bs58mod = require('bs58'); const bs58 = bs58mod.default || bs58mod;
const { Keypair, PublicKey } = require('@solana/web3.js');
const load = require('./helpers/adminSecurityLoader.cjs');
const genesis = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const keys = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(7));
const wallet = bs58.encode(keys.publicKey);
const req = cookie => new Request('https://financial.example.test/api/admin/referrals', {
  method: 'POST', headers: { cookie: cookie || 'admin_session=mock-signed-session', origin: 'https://financial.example.test' },
});
const auth = load({ env: { ADMIN_SESSION_SECRET: 'fixture-only-not-a-real-secret' }, mocks: {
  '../attribution/security': {
    AttributionError: class extends Error {}, canonicalWallet: value => { new PublicKey(value); return value; },
    financialOrigin: () => 'https://financial.example.test',
  },
} })('lib/referralFinancial/admin/walletProof.ts');
test('calculation proof permits bounded continuation only, never payout/another session/expired continuation', () => {
  const command = { action: 'calculate_commissions', input: { cluster: 'mainnet-beta', confirm: 'CALCULATE_VERIFIED_MAINNET_NO_PAYOUT' } };
  const proof = auth.issueAdminWalletProof(req(), wallet, command, 1000000);
  const signature = bs58.encode(nacl.sign.detached(new TextEncoder().encode(proof.message), keys.secretKey));
  const first = auth.verifyAdminWalletProof(req(), wallet, command, proof.token, signature, 1001000);
  assert.equal(auth.verifyAdminWalletProof(req(), wallet, command, proof.token, signature, 1200000).nonce, first.nonce);
  assert.throws(() => auth.verifyAdminWalletProof(req(), wallet, { action: 'submit_payout', input: command.input }, proof.token, signature, 1001000), /rejected/);
  assert.throws(() => auth.verifyAdminWalletProof(req('admin_session=changed'), wallet, command, proof.token, signature, 1001000), /rejected/);
  assert.throws(() => auth.verifyAdminWalletProof(req(), wallet, command, proof.token, signature, 1300000), /rejected/);
});
test('external-wallet command proof verifies without Privy and binds session, command, origin, wallet and expiry', () => {
  const command = { action: 'approve', input: { batchId: '00000000-0000-4000-8000-000000000001', cluster: 'devnet' } };
  const proof = auth.issueAdminWalletProof(req(), wallet, command, 1000000);
  const signature = bs58.encode(nacl.sign.detached(new TextEncoder().encode(proof.message), keys.secretKey));
  const accepted = auth.verifyAdminWalletProof(req(), wallet, command, proof.token, signature, 1001000);
  assert.match(accepted.nonce, /^[a-f0-9]{64}$/);
  for (const args of [
    [req('admin_session=other'), wallet, command, proof.token, signature, 1001000],
    [req(), wallet, { ...command, action: 'reject' }, proof.token, signature, 1001000],
    [req(), wallet, command, proof.token+'x', signature, 1001000],
    [req(), wallet, command, proof.token, bs58.encode(new Uint8Array(64)), 1001000],
    [req(), wallet, command, proof.token, signature, 1300000],
  ]) assert.throws(() => auth.verifyAdminWalletProof(...args), /rejected/);
});
const verification = load({ mocks: {
  '../network': { expectedFinancialGenesis: () => genesis, assertFinancialNetwork: async rpc => {
    if (await rpc.getGenesisHash() !== genesis) throw Error('Wrong genesis');
  } },
} })('lib/referralFinancial/payouts/verification.ts');
const intent = { id: '00000000-0000-4000-8000-000000000001', cluster: 'devnet', source: wallet,
  recipient: Keypair.fromSeed(new Uint8Array(32).fill(9)).publicKey.toBase58(), amountLamports: '10000000',
  batchStatus: 'approved', payoutStatus: 'approved', approvedBy: 'wallet:'+wallet };
function fixture(change = {}) {
  const tx = verification.buildUnsignedPayout({ ...intent, ...change }, '11111111111111111111111111111111', 100);
  tx.sign(Keypair.fromSeed(new Uint8Array(32).fill(7)));
  const signature = bs58.encode(tx.signature);
  const evidence = { slot: 80, blockTime: 1700000000, transaction: { signatures: [signature], message: tx.compileMessage() },
    meta: { err: null, innerInstructions: [], fee: 5000, preBalances: [1000000000, 100, 1, 1],
      postBalances: [1000000000-Number(intent.amountLamports)-5000, 100+Number(intent.amountLamports), 1, 1] } };
  const rpc = { getGenesisHash: async () => genesis,
    getSignatureStatuses: async () => ({ value: [{ confirmationStatus: 'finalized', err: null, slot: 80 }] }),
    getTransaction: async (sig, options) => { assert.equal(sig, signature); assert.equal(options.commitment, 'finalized'); return evidence; } };
  return { signature, rpc, evidence };
}
test('unsigned payout uses exact lamports and a payout-ID memo; no RPC or signer is invoked', () => {
  const tx = verification.buildUnsignedPayout(intent, '11111111111111111111111111111111', 100);
  assert.equal(tx.signatures.length, 0); assert.equal(tx.instructions.length, 2);
  assert.equal(tx.instructions[0].data.readBigUInt64LE(4), 10000000n);
  assert.match(tx.instructions[1].data.toString(), /00000000-0000-4000-8000-000000000001/);
  for (const changes of [{ amountLamports: '9999999' }, { amountLamports: '0.01' }, { batchStatus: 'draft' },
    { payoutStatus: 'pending' }, { approvedBy: '' }, { recipient: wallet }]) {
    assert.throws(() => verification.buildUnsignedPayout({ ...intent, ...changes }, '11111111111111111111111111111111', 100));
  }
});
test('finalized transfer verification requires exact receipt/debit including fee and the matching payout-ID memo', async () => {
  const f = fixture();
  const receipt = await verification.verifyFinalizedPayout(f.rpc, intent, f.signature);
  assert.equal(receipt.amountLamports, '10000000'); assert.equal(receipt.feeLamports, '5000');
  for (const change of [
    f => { f.evidence.meta.postBalances[1]--; },
    f => { f.evidence.meta.postBalances[0]++; },
    f => { f.evidence.meta.err = { InstructionError: [0, 'failed'] }; },
    f => { f.rpc.getGenesisHash = async () => 'wrong-network'; },
    f => { f.rpc.getSignatureStatuses = async () => ({ value: [{ confirmationStatus: 'confirmed', slot: 80, err: null }] }); },
    f => { f.evidence.transaction.message.instructions[1].data = bs58.encode(Buffer.from('wrong-payout-id')); },
    f => { f.evidence.meta.innerInstructions = [{ index: 0, instructions: [{}] }]; },
    f => { f.evidence.meta.postBalances[2]++; },
  ]) { const bad = fixture(); change(bad); await assert.rejects(verification.verifyFinalizedPayout(bad.rpc, intent, bad.signature)); }
  const bad = fixture();
  await assert.rejects(verification.verifyFinalizedPayout(bad.rpc, { ...intent, amountLamports: '10000001' }, bad.signature));
  await assert.rejects(verification.verifyFinalizedPayout(bad.rpc, { ...intent, recipient: Keypair.fromSeed(new Uint8Array(32).fill(11)).publicKey.toBase58() }, bad.signature));
});
test('execution is opt-in, reserves before broadcast, only reuses identical signed bytes, and never marks submission paid', async () => {
  const env = { REFERRAL_PAYOUT_EXECUTION_ENABLED: 'true', REFERRAL_PAYOUT_ENABLE_ACK: 'approved-weekly-payout-v1',
    REFERRAL_PAYOUT_CLUSTER: 'devnet', REFERRAL_PAYOUT_TREASURY: wallet, REFERRAL_PAYOUT_PROJECT_REF: 'gvdgsulnogkmtdbwftcs',
    SUPABASE_URL: 'https://gvdgsulnogkmtdbwftcs.supabase.co', NEXT_PUBLIC_SUPABASE_URL: 'https://gvdgsulnogkmtdbwftcs.supabase.co' };
  const module = values => load({ env: values, mocks: {
    '../network': { expectedFinancialGenesis: () => genesis, assertFinancialNetwork: async rpc => {
      if (await rpc.getGenesisHash() !== genesis) throw Error('Wrong genesis');
    } },
    '@/lib/supabaseServer': { supabaseServer: () => { throw Error('No hosted service allowed'); } },
  } })('lib/referralFinancial/payouts/execution.ts');
  const tx = verification.buildUnsignedPayout(intent, '11111111111111111111111111111111', 100);
  tx.sign(Keypair.fromSeed(new Uint8Array(32).fill(7)));
  const raw = tx.serialize().toString('base64'), signature = bs58.encode(tx.signature);
  const events = [];
  const rpc = { getGenesisHash: async () => genesis, getBalanceAndContext: async () => ({ value: 1000000000, context: { slot: 80 } }),
    getFeeForMessage: async () => ({ value: 5000 }), getBlockHeight: async () => 90, isBlockhashValid: async () => ({ value: true }),
    sendRawTransaction: async bytes => { events.push('broadcast'); assert.equal(Buffer.from(bytes).toString('base64'), raw); return signature; } };
  const store = { claim: async input => { events.push('claim'); assert.equal(input.signature, signature); return { status: 'processing', signature }; },
    record: async () => assert.fail('Submission is not finalization') };
  await assert.rejects(module({}).executeSignedPayout(intent, raw, 100, store, rpc), /disabled/);
  assert.deepEqual(events, []);
  assert.equal((await module(env).executeSignedPayout(intent, raw, 100, store, rpc)).status, 'submitted');
  assert.deepEqual(events, ['claim', 'broadcast']);
  events.length = 0;
  await assert.rejects(module(env).executeSignedPayout(intent, raw, 100, { ...store, claim: async () => { throw Error('CAS failed'); } }, rpc));
  assert.deepEqual(events, []);
  assert.equal((await module(env).executeSignedPayout(intent, raw, 100, store,
    { ...rpc, sendRawTransaction: async () => { throw Error('Uncertain network reply'); } })).status, 'uncertain');
  events.length = 0;
  assert.equal((await module(env).executeSignedPayout(intent, raw, 100,
    { ...store, claim: async () => ({ status: 'confirmed', signature }) }, rpc)).status, 'confirmed');
  assert.deepEqual(events, []);
});
