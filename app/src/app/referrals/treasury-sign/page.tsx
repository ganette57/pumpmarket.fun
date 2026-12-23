"use client";
import { useRef, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import { Transaction } from "@solana/web3.js";
import { Buffer } from "buffer";
import type { ExternalPayoutPackage } from "@/lib/referralFinancial/payouts/external";
import { formatFinancialLamports } from "@/lib/referralFinancial/journey/client";
export default function TreasurySigningPage() {
  const wallet = useWallet();
  const ref = useRef(wallet); ref.current = wallet;
  const generation = useRef(0);
  const previousWallet = useRef(wallet.publicKey?.toBase58());
  if (previousWallet.current !== wallet.publicKey?.toBase58()) { generation.current++; previousWallet.current = wallet.publicKey?.toBase58(); }
  const [source, setSource] = useState("");
  const [verified, setVerified] = useState<{ packageToken: string; pack: ExternalPayoutPackage } | null>(null);
  const [signed, setSigned] = useState<string | null>(null);
  const [busy, setBusy] = useState(false), [notice, setNotice] = useState("");
  async function verify() {
    const operation = ++generation.current;
    setBusy(true); setVerified(null); setSigned(null); setNotice("");
    try {
      if (source.length > 8192) throw new Error();
      const file = JSON.parse(source);
      const response = await fetch("/api/referral-financial/payout-package", { method: "POST", credentials: "omit", cache: "no-store",
        headers: { "content-type": "application/json" }, body: JSON.stringify({ packageToken: file.packageToken }) });
      if (!response.ok) throw new Error();
      const pack = await response.json();
      if (generation.current !== operation) return;
      setVerified({ packageToken: file.packageToken, pack });
    } catch { setNotice("Package invalid, expired, unavailable or no longer approved. Request a fresh export."); }
    finally { setBusy(false); }
  }
  async function sign() {
    if (!verified || busy) return;
    setBusy(true); setSigned(null); setNotice("");
    const address = ref.current.publicKey?.toBase58();
    const operation = generation.current;
    try {
      if (address !== verified.pack.intent.source || !ref.current.signTransaction) throw new Error();
      const response = await fetch("/api/referral-financial/payout-package", { method: "POST", credentials: "omit", cache: "no-store",
        headers: { "content-type": "application/json" }, body: JSON.stringify({ packageToken: verified.packageToken }) });
      if (!response.ok || generation.current !== operation || ref.current.publicKey?.toBase58() !== address || !ref.current.signTransaction) throw new Error();
      const fresh: ExternalPayoutPackage = await response.json();
      if (fresh.intent.source !== address || fresh.unsignedTransaction !== verified.pack.unsignedTransaction) throw new Error();
      const tx = Transaction.from(Buffer.from(fresh.unsignedTransaction, "base64"));
      const before = tx.serializeMessage();
      const result = await ref.current.signTransaction(tx);
      if (generation.current !== operation || ref.current.publicKey?.toBase58() !== address || !result.serializeMessage().equals(before) || !result.verifySignatures()) throw new Error();
      setSigned(JSON.stringify({ version: 1, payoutId: verified.pack.intent.id, packageToken: verified.packageToken, signedTransaction: result.serialize().toString("base64") }));
      setNotice("Signed only. Nothing has been broadcast. Return the signed file to the Admin.");
    } catch { setNotice("Signing refused, wallet changed, or transaction altered. No broadcast was attempted."); }
    finally { setBusy(false); }
  }
  return <section className="card-pump mx-auto max-w-2xl space-y-4 p-6">
    <h1 className="text-xl font-bold">Referral treasury · external signing</h1>
    <p className="text-sm text-gray-400">Use a separate browser profile from Admin. Only the dedicated treasury wallet signs here. No Admin password or Privy account is required. This page never broadcasts.</p>
    <WalletMultiButton />
    <textarea aria-label="Approved payout package" value={source} onChange={e => { generation.current++; setSource(e.target.value); setVerified(null); setSigned(null); }} className="h-28 w-full rounded bg-black/30 p-3 text-xs" />
    <button disabled={busy} onClick={() => void verify()} className="rounded border border-white/20 px-4 py-2">Verify approved package</button>
    {verified && <div className="break-all space-y-2 text-sm">
      <p>Network: {verified.pack.intent.cluster}</p><p>Treasury: {verified.pack.intent.source}</p>
      <p>Recipient: {verified.pack.intent.recipient}</p><p>Amount: {formatFinancialLamports(verified.pack.intent.amountLamports)} SOL + network fee</p>
      <p>Payout: {verified.pack.intent.id}</p><p>Approved by: {verified.pack.intent.approvedBy}</p>
      <button disabled={busy || wallet.publicKey?.toBase58() !== verified.pack.intent.source} onClick={() => void sign()} className="rounded border border-white/20 px-4 py-2">Sign transaction only — do not send</button>
    </div>}
    {signed && <textarea aria-label="Signed payout for Admin" readOnly value={signed} className="h-28 w-full rounded bg-black/30 p-3 text-xs" />}
    {notice && <p role="status" className="text-sm text-amber-300">{notice}</p>}
  </section>;
}
