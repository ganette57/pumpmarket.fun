"use client";

import { useEffect, useRef, useState } from "react";
import bs58 from "bs58";
import { usePrivyIdentity } from "@/components/privy/PrivyIdentityProvider";
import { useFunMarketWallet } from "@/components/wallet/FunMarketWalletProvider";
import { formatFinancialLamports, verifyWalletEligibility } from "@/lib/referralFinancial/journey/client";
import { useFinancialReferral } from "./FinancialReferralProvider";

export default function FinancialReferralPanel({ compact = false }: { compact?: boolean } = {}) {
  const identity = usePrivyIdentity();
  const financial = useFinancialReferral();
  const wallet = useFunMarketWallet();
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const owner = useRef(identity.userId); owner.current = identity.userId;
  const noticeOwner = useRef<string | null>(null);
  const operation = useRef<AbortController | null>(null);
  useEffect(() => {
    setWorking(false);
    return () => { operation.current?.abort(); operation.current = null; };
  }, [identity.userId]);
  if (!financial.enabled) return null;
  const summary = financial.summary;
  const displayedNotice = noticeOwner.current === identity.userId ? notice : null;
  const message = (value: string) => { noticeOwner.current = identity.userId; setNotice(value); };
  async function proveSelectedWallet() {
    if (!wallet.address || !wallet.signMessage || working || operation.current) return;
    const did = identity.userId, address = wallet.address, sign = wallet.signMessage;
    const abort = new AbortController(); operation.current = abort;
    setWorking(true); message("Requesting an ownership message — no transaction or SOL transfer.");
    try {
      const challenge = await financial.perform<{ challengeId: string; message: string }>("wallet/challenge", { wallet: address });
      if (owner.current !== did || abort.signal.aborted) return;
      const signature = await sign(new TextEncoder().encode(challenge.message));
      if (owner.current !== did || abort.signal.aborted) return;
      await financial.perform("wallet/verify", { challengeId: challenge.challengeId, signature: bs58.encode(signature) });
      await verifyWalletEligibility(async <T,>(route: string, body?: Record<string, unknown>) => {
        abort.signal.throwIfAborted();
        if (owner.current !== did) throw new Error("Financial account changed");
        return financial.perform<T>(route, body);
      }, address, abort.signal);
      if (owner.current === did) { message("Ownership verified. Eligibility is checked separately."); financial.refresh(); }
    } catch { if (owner.current === did) message("Wallet proof or eligibility could not complete. No funds were moved."); }
    finally { if (operation.current === abort) { operation.current = null; setWorking(false); } }
  }
  async function revoke(address: string) {
    if (working || operation.current) return;
    const did = identity.userId;
    const abort = new AbortController(); operation.current = abort;
    setWorking(true);
    try { await financial.perform("wallet/revoke", { wallet: address }); if (owner.current === did) financial.refresh(); }
    catch { if (owner.current === did) message("Revocation could not be confirmed. Please retry."); }
    finally { if (operation.current === abort) { operation.current = null; setWorking(false); } }
  }
  return <section className="mb-10 rounded-2xl border border-pump-green/25 bg-[#111] p-5" aria-label="Financial referrals SOL">
    <h2 className="text-xl font-bold">{compact ? "Financial wallets & eligibility" : `Financial referrals — SOL · ${summary?.cluster === "mainnet-beta" ? "MAINNET" : "DEVNET"}`}</h2>
    <p className="mt-2 text-sm text-white/60">Separate from legacy Fun Points. No retroactive rewards. {summary?.commissionsEnabled === false ? "Commissions are disabled." : "Availability follows financial settings."}</p>
    {!identity.authenticated ? <button className="mt-4 rounded-lg bg-pump-green px-4 py-2 font-bold text-black" onClick={identity.login}>Sign in with Google or a wallet</button> : <>
      {financial.busy && <p className="mt-3 text-sm" role="status">Verifying financial identity and wallet eligibility…</p>}
      {financial.error && <p className="mt-3 text-sm text-amber-300" role="status">{financial.error}</p>}
      <button className="mt-3 text-sm underline disabled:opacity-40" disabled={financial.busy || working} onClick={financial.refresh}>Retry / refresh financial setup</button>
      {summary?.enrolled && <>
        {!compact && <>
        <p className="mt-5 text-xs uppercase text-white/50">Your financial link</p>
        <p className="mt-2 break-all font-mono text-sm">{summary.link}</p>
        <button className="mt-2 text-sm underline" onClick={() => {
          const did = identity.userId;
          if (summary.link) void navigator.clipboard.writeText(summary.link).then(() => {
            if (owner.current === did) message("Financial link copied.");
          }).catch(() => { if (owner.current === did) message("Copy failed. You can select the link manually."); });
        }}>Copy financial link</button>
        <dl className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-3">
          <div><dt className="text-xs text-white/50">Distinct referred identities</dt><dd>{summary.referredCount}</dd></div>
          {([
            ["Pending", summary.pendingLamports], ["Available", summary.availableLamports],
            ["Reserved", summary.reservedLamports], ["Confirmed payments", summary.confirmedPayoutLamports],
          ] as const).map(([label, amount]) => <div key={label}><dt className="text-xs text-white/50">{label}</dt><dd className="break-all">{formatFinancialLamports(amount)} SOL</dd></div>)}
        </dl>
        </>}
        <h3 className="mt-6 font-semibold">Verified financial wallets</h3>
        <p className="mt-1 text-xs text-white/50">Connecting a wallet alone does not verify financial ownership. A signature below signs a message only. Revocation stops future financial eligibility, not trading.</p>
        <ul className="mt-3 space-y-3">{summary.wallets.map(item => <li key={item.wallet} className="text-xs">
          <span className="break-all font-mono">{item.wallet}</span><span className="ml-2">{item.state}</span>
          {item.eligibleAfterSlot && <span className="block text-white/50">Only trades after slot {item.eligibleAfterSlot}, subject to activation.</span>}
          {item.verified && <button className="ml-2 underline" disabled={working || financial.busy} onClick={() => void revoke(item.wallet)}>Revoke financial eligibility</button>}
        </li>)}</ul>
        {wallet.address && wallet.signMessage && <button className="mt-4 rounded-lg border border-white/20 px-3 py-2 text-sm disabled:opacity-40" disabled={working || financial.busy} onClick={() => void proveSelectedWallet()}>Verify selected wallet by message signature</button>}
      </>}
    </>}
    {displayedNotice && <p className="mt-3 text-sm text-white/60" role="status">{displayedNotice}</p>}
  </section>;
}
