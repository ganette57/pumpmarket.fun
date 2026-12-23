"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useWallet } from "@solana/wallet-adapter-react";
import bs58 from "bs58";
import { formatFinancialLamports } from "@/lib/referralFinancial/journey/client";
import type { FinancialAdminReport, FinancialReferrerDetails } from "@/lib/referralFinancial/reporting";
import { isFinancialReferrerDetails } from "@/lib/referralFinancial/reporting";
import VerifiedActivityList, { shortFinancialId } from "@/components/referralFinancial/VerifiedActivityList";
import type { ProcessingStatus } from "@/lib/referralFinancial/indexer/automatic";

const sol = (amount: string) => `${formatFinancialLamports(amount)} SOL`;
const control = "rounded-lg border border-white/15 bg-black/30 px-3 py-2 text-xs text-white disabled:opacity-40";

export default function AdminReferralsPanel() {
  const externalWallet = useWallet();
  const owner = externalWallet.connected ? externalWallet.publicKey?.toBase58() || null : null;
  const walletRef = useRef(externalWallet); walletRef.current = externalWallet;
  const ownerRef = useRef(owner); ownerRef.current = owner;
  const controller = useRef<AbortController | null>(null);
  const [snapshot, setSnapshot] = useState<{ owner: string; data: FinancialAdminReport } | null>(null);
  const report = snapshot?.owner === owner ? snapshot.data : null;
  const [busy, setBusy] = useState(false);
  const [processing, setProcessing] = useState<ProcessingStatus | null>(null);
  const [calculating, setCalculating] = useState(false);
  const stopCalculation = useRef(false);
  const [notice, setNotice] = useState<{ owner: string | null; text: string } | null>(null);
  const [wallet, setWallet] = useState("");
  const [status, setStatus] = useState("");
  const [offset, setOffset] = useState(0);
  const [minimum, setMinimum] = useState("");
  const [reason, setReason] = useState("");
  const [exported, setExported] = useState<{ owner: string; value: string } | null>(null);
  const [signedInput, setSignedInput] = useState("");
  const [detailSnapshot, setDetailSnapshot] = useState<{ owner: string; data: FinancialReferrerDetails } | null>(null);
  const detail = detailSnapshot?.owner === owner ? detailSnapshot.data : null;

  const request = useCallback(async (body: Record<string, unknown>) => {
    const expected = ownerRef.current;
    if (!expected) return;
    // Synchronous guard as well as disabled buttons: double clicks must not
    // abort/reissue a mutation before React has committed its busy render.
    if (controller.current && body.action !== "overview") return;
    controller.current?.abort();
    const abort = new AbortController(); controller.current = abort;
    setBusy(true); setNotice(null);
    const perform = async (input: Record<string, unknown>) => {
      const sign = walletRef.current.signMessage;
      abort.signal.throwIfAborted();
      if (!sign || ownerRef.current !== expected) throw new Error("External admin wallet signature required");
      const challengeResponse = await fetch("/api/admin/referrals/challenge", { method: "POST", credentials: "same-origin", cache: "no-store",
        signal: abort.signal, headers: { "content-type": "application/json" }, body: JSON.stringify(input) });
      const challenge = await challengeResponse.json();
      abort.signal.throwIfAborted();
      if (!challengeResponse.ok || typeof challenge.message !== "string" || typeof challenge.token !== "string") throw new Error("Financial admin challenge unavailable");
      if (ownerRef.current !== expected) throw new Error("Financial admin session changed");
      const signature = await sign(new TextEncoder().encode(challenge.message));
      abort.signal.throwIfAborted();
      if (ownerRef.current !== expected || walletRef.current.publicKey?.toBase58() !== expected) throw new Error("Financial admin session changed");
      const started = Date.now();
      let data;
      do {
      const response = await fetch("/api/admin/referrals", { method: "POST", credentials: "same-origin", cache: "no-store",
        signal: abort.signal, headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...input, proofToken: challenge.token, proofSignature: bs58.encode(signature) }) });
      data = await response.json(); abort.signal.throwIfAborted();
      if (ownerRef.current !== expected) throw new Error("Financial admin session changed");
      if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : "Financial admin unavailable");
      if (input.action !== "calculate_commissions") break;
      if (data.progress) setProcessing(data.progress);
      if (data.paymentExecuted !== false) throw new Error("Invalid calculation acknowledgement");
      if (data.done || data.status !== "processed" || stopCalculation.current || Date.now() - started > 240000) break;
      // One user-initiated run, short independent requests, no polling worker.
      // Its signed proof expires in five minutes. A later click signs a fresh run.
      await new Promise(resolve => setTimeout(resolve, 250));
      } while (!abort.signal.aborted && ownerRef.current === expected);
      return data;
    };
    try {
      let data = await perform(body);
      if (body.action === "calculate_commissions") {
        setNotice({ owner: expected, text: data.done ? "Calculation complete. Refresh financial data to see amounts due. No payment sent."
          : `Calculation paused (${data.code || data.status || "resume required"}). Cursor saved; click Calculate to resume. No payment sent.` });
        return;
      }
      if (body.action === "referrer_details") {
        if (!isFinancialReferrerDetails(data, process.env.NEXT_PUBLIC_SOLANA_CLUSTER === "mainnet-beta" ? "mainnet-beta" : "devnet", body.referrerWallet)) throw new Error("Invalid financial referrer details");
        setDetailSnapshot({ owner: expected, data }); return;
      }
      if (body.action === "export_payout") {
        if (data?.ok !== true || !data.package?.packageToken) throw new Error("Invalid payout export");
        setExported({ owner: expected, value: JSON.stringify(data.package) });
        setNotice({ owner: expected, text: "Unsigned package ready. Give it to the separate treasury signer; no SOL sent." });
        return;
      }
      if (body.action === "submit_payout" || body.action === "reconcile_payout") {
        if (data?.ok !== true) throw new Error("Payment acknowledgement unavailable; reconcile before retrying");
        setNotice({ owner: expected, text: body.action === "submit_payout"
          ? `Submission status: ${data.status}. Not marked paid until independently finalized. Refresh, then reconcile this payout.`
          : "Finalized receipt recorded. Refresh financial data." });
        setSignedInput(""); return;
      }
      if (body.action !== "overview") {
        if (data?.ok !== true || data?.paymentExecuted !== false) throw new Error("Unexpected administrative acknowledgement; refresh before retrying");
        setNotice({ owner: expected, text: "Decision recorded. No payment was executed." });
        data = await perform({ action: "overview", wallet, status, offset, limit: 50 });
      }
      if (data?.cluster !== (process.env.NEXT_PUBLIC_SOLANA_CLUSTER === "mainnet-beta" ? "mainnet-beta" : "devnet") || data?.paymentExecutionEnabled !== false || !Array.isArray(data.commissions)
        || !Array.isArray(data.referrers) || !Array.isArray(data.batches)) throw new Error("Invalid financial admin response");
      setSnapshot({ owner: expected, data: data as FinancialAdminReport });
      setProcessing(data.processing || null);
    } catch (error) {
      if (!abort.signal.aborted && ownerRef.current === expected) setNotice({ owner: expected,
        text: error instanceof Error && !error.message.includes("fetch") ? error.message : "Financial admin unavailable; refresh before retrying" });
    } finally { if (controller.current === abort) { controller.current = null; setBusy(false); setCalculating(false); } }
  }, [wallet, status, offset]);
  const requestRef = useRef(request); requestRef.current = request;
  useEffect(() => {
    setSnapshot(null); setNotice(null); setWallet(""); setStatus(""); setOffset(0); setMinimum(""); setReason("");
    setExported(null); setSignedInput(""); setDetailSnapshot(null); setProcessing(null); stopCalculation.current = true;
    if (owner) void requestRef.current({ action: "overview", limit: 50, offset: 0 });
    return () => controller.current?.abort();
  }, [owner]);
  const decide = (action: string, fields: Record<string, unknown>) => {
    if (busy || !window.confirm(`${action}: record financial preparation only? No SOL will be sent.`)) return;
    void request({ action, ...fields, confirm: process.env.NEXT_PUBLIC_SOLANA_CLUSTER === "mainnet-beta" ? "FINANCIAL_DECISION_NO_TRANSFER" : "DEV_PREPARATION_NO_TRANSFER" });
  };
  const submitSigned = () => {
    if (busy) return;
    try {
      if (signedInput.length > 8192) throw new Error();
      const signed = JSON.parse(signedInput);
      if (signed.version !== 1 || typeof signed.payoutId !== "string" || typeof signed.packageToken !== "string"
        || typeof signed.signedTransaction !== "string") throw new Error();
      if (!window.confirm("BROADCAST this treasury-signed SOL payment? This can move funds when execution is enabled. Approval and signature are not a dry-run.")) return;
      void request({ action: "submit_payout", payoutId: signed.payoutId, packageToken: signed.packageToken,
        signedTransaction: signed.signedTransaction, confirm: "BROADCAST_APPROVED_REFERRAL_PAYMENT" });
    } catch { setNotice({ owner, text: "Invalid signed payout file" }); }
  };
  if (!owner) return <section className="card-pump p-5 text-sm text-gray-400">Connect your external Admin wallet. Your verified Admin session and an Ed25519 command signature are required; no Privy account is needed.</section>;
  return <section className="space-y-5" aria-label="Admin financial referrals">
    <div className="card-pump p-5"><h2 className="text-xl font-bold text-white">Referrals · {process.env.NEXT_PUBLIC_SOLANA_CLUSTER === "mainnet-beta" ? "MAINNET" : "DEVNET"}</h2>
      <p className="mt-2 text-sm text-gray-400">Real financial ledger only. Preparation and approval never send SOL. Automatic payment execution is unavailable. Manual external signing is separate.</p>
      <button className={`${control} mt-3`} disabled={busy} onClick={() => void request({ action: "overview", wallet, status, offset, limit: 50 })}>Refresh financial data</button>
      {process.env.NEXT_PUBLIC_SOLANA_CLUSTER === "mainnet-beta" && <div className="mt-4 space-y-2 text-xs text-gray-400">
        <button className={control} disabled={busy || !processing?.enabled} onClick={() => {
          if (!window.confirm("Calculate verified Mainnet commissions in short batches? No SOL payment will be made.")) return;
          stopCalculation.current = false; setCalculating(true);
          void request({ action: "calculate_commissions", confirm: "CALCULATE_VERIFIED_MAINNET_NO_PAYOUT" });
        }}>Calculer les commissions</button>
        {calculating && <button className={`${control} ml-2`} onClick={() => { stopCalculation.current = true; }}>Pause after current batch</button>}
        <p>Manual weekly processing · no Referral cron · no automatic payment.</p>
        {processing && <><p>Last batch: {processing.lastFinishedAt || "Never"} · {processing.running ? "Running" : processing.interrupted ? "Interrupted — resume" : "Stopped"} · {processing.discovering ? "Discovering history" : "Queue"}</p>
          <p>Processed {processing.processed} · Ignored {processing.ignored} · Pending {processing.pending} · Retry {processing.retry} · Review {processing.failed}</p>
          {processing.lastError && <p className="text-amber-300">{processing.lastError} — cursor preserved.</p>}
          {!processing.enabled && <p>Commissions disabled in SQL. Calculation remains blocked.</p>}</>}
      </div>}
      {busy && <p role="status" className="mt-2 text-sm text-gray-400">Loading financial records…</p>}
      {notice?.owner === owner && <p role="status" className="mt-3 text-sm text-amber-300">{notice.text}</p>}
    </div>
    {report && <>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">{[["Referrers",report.referrerCount],["Referred users",report.referredCount],["Active traders",report.activeTraders],["Commissions generated",sol(report.totals.generatedLamports)],["Commissions paid",sol(report.totals.paidLamports)]].map(([label,value]) => <div className="card-pump p-4" key={label}><p className="text-xs text-gray-400">{label}</p><p className="mt-2 font-bold text-white">{value}</p></div>)}</div>
      <p className="text-xs text-gray-500">Generated = recorded, settled commissions. Conditional creator fees remain separate in Payments / Advanced until their claim is verified.</p>
      <div className="card-pump overflow-x-auto p-4"><h3 className="mb-3 font-bold">Referrers</h3>
        <table className="w-full text-left text-xs text-gray-300"><thead><tr>{["Referrer", "Referred users", "Active traders", "Generated", "Due · verified", "Details"].map(label => <th className="p-2" key={label}>{label}</th>)}</tr></thead>
          <tbody>{report.referrers.map(row => <tr className="border-t border-white/10" key={row.did}><td className="p-2">{shortFinancialId(row.wallet)}</td><td>{row.referredCount}</td><td>{row.activeTraders}</td><td>{sol(row.generatedLamports)}</td><td>{sol((BigInt(row.availableLamports) + BigInt(row.reservedLamports)).toString())}</td><td><button className={control} disabled={busy} onClick={() => { setDetailSnapshot(null); void request({ action: "referrer_details", referrerWallet: row.wallet, offset: 0 }); }}>View details</button></td></tr>)}</tbody></table>
        <p className="mt-2 text-gray-500">Due = available + reserved, excluding paid and conditional creator fees.</p>
        {!report.referrers.length && <p className="text-sm text-gray-500">No matching referrers.</p>}
      </div>
      {detail && <div className="card-pump space-y-3 p-4"><h3 className="font-bold">Referrer {shortFinancialId(detail.referrerWallet)} → {detail.referredCount} referred users</h3>
        {detail.referees.map(referee => <div key={referee.id} className="rounded-lg border border-white/10 p-3 text-xs">
          <p className="font-semibold">Referred user {shortFinancialId(referee.id)}</p>
          <p className="mt-1 text-gray-400">Wallets: {referee.wallets.map(shortFinancialId).join(", ") || "None"}</p>
          <p className="mt-1">{referee.tradeCount} verified BUY/SELL transactions · Gross REAL volume: {referee.volumeLamports === null ? "incomplete — amount verification pending" : sol(referee.volumeLamports)} · Generated: {sol(referee.commissionLamports)}</p>
          <p className="mt-1 text-gray-400">Estimated commissions: {referee.estimatedCommissionLamports == null ? "Not available" : sol(referee.estimatedCommissionLamports)} (not earned) · Recorded: {referee.recordedCommissionLamports === undefined ? "Not available" : sol(referee.recordedCommissionLamports)}</p>
          <details className="mt-3"><summary className="cursor-pointer text-pump-green">Transactions</summary><p className="mt-2 text-gray-400">Latest 100 verified trades. Gross volume is not net wallet cash flow.</p><VerifiedActivityList rows={referee.transactions} count={referee.tradeCount} /></details>
        </div>)}
        <div className="flex gap-2"><button className={control} disabled={busy || detail.offset === 0} onClick={() => void request({ action: "referrer_details", referrerWallet: detail.referrerWallet, offset: Math.max(0,detail.offset-25) })}>Previous users</button><button className={control} disabled={busy || detail.referees.length < 25 || detail.offset >= 10000} onClick={() => void request({ action: "referrer_details", referrerWallet: detail.referrerWallet, offset: detail.offset+25 })}>Next users</button></div>
      </div>}
      <details className="card-pump space-y-4 p-4"><summary className="cursor-pointer font-bold">Payments / Advanced</summary>
      <p className="text-xs text-gray-400">{report.activeTraderDefinition} Blocked means an explicit review flag or missing payout ownership/evidence. Preparation is not a transfer.</p>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">{Object.entries(report.totals).map(([name, amount]) => <div className="card-pump p-4" key={name}><p className="text-xs text-gray-400">{name.replace("Lamports", "")}</p><p className="mt-2 font-bold">{sol(amount)}</p></div>)}</div>
      <div className="card-pump space-y-3 p-4"><h3 className="font-bold text-white">Ledger filters</h3><div className="flex flex-wrap gap-2">
        <input className={control} aria-label="Referrer wallet filter" placeholder="Exact referrer wallet" value={wallet} onChange={event => { setWallet(event.target.value); setOffset(0); }} />
        <select className={control} aria-label="Commission status" value={status} onChange={event => { setStatus(event.target.value); setOffset(0); }}><option value="">All statuses</option>{["pending", "available", "reserved", "paid", "cancelled"].map(value => <option key={value}>{value}</option>)}</select>
        <button className={control} disabled={busy} onClick={() => { setOffset(0); void request({ action: "overview", wallet, status, offset: 0, limit: 50 }); }}>Apply</button>
        <button className={control} disabled={busy || offset === 0} onClick={() => { const next = Math.max(0, offset - 50); setOffset(next); void request({ action: "overview", wallet, status, offset: next, limit: 50 }); }}>Previous 50</button>
        <button className={control} disabled={busy || offset >= 10000 || (report.commissions.length < 50 && report.referrers.length < 50)} onClick={() => { const next = offset + 50; setOffset(next); void request({ action: "overview", wallet, status, offset: next, limit: 50 }); }}>Next 50</button>
      </div></div>
      <div className="card-pump overflow-x-auto p-4"><h3 className="mb-3 font-bold text-white">Referrers — paginated, lifetime amounts</h3><table className="w-full text-left text-xs text-gray-300"><thead><tr>{["Wallet / status", "Referrals / traders", "Generated", "Pending", "Available", "Reserved", "Paid", "Details"].map(label => <th key={label} className="p-2">{label}</th>)}</tr></thead><tbody>{report.referrers.map(row => <tr key={row.did} className="border-t border-white/10"><td className="max-w-48 break-all p-2">{row.wallet}<br />{row.status}</td><td>{row.referredCount} / {row.activeTraders}</td>{[row.generatedLamports, row.pendingLamports, row.availableLamports, row.reservedLamports, row.paidLamports].map((amount, index) => <td key={index} className="p-2">{sol(amount)}</td>)}<td><button className={control} disabled={busy} onClick={() => { setWallet(row.wallet); setOffset(0); void request({ action: "overview", wallet: row.wallet, status, offset: 0, limit: 50 }); }}>Commissions</button></td></tr>)}</tbody></table>{!report.referrers.length && <p className="text-sm text-gray-500">No matching referrers.</p>}</div>
      <div className="card-pump overflow-x-auto p-4"><h3 className="mb-3 font-bold text-white">Commission ledger — latest matching records</h3><table className="w-full text-left text-xs text-gray-300"><thead><tr>{["Transaction / cluster", "Trader / referrer", "Eligible fee", "Commission", "Source / status", "Date / block reason"].map(label => <th key={label} className="p-2">{label}</th>)}</tr></thead><tbody>{report.commissions.map(row => <tr key={row.id} className="border-t border-white/10"><td className="max-w-40 break-all p-2"><a className="text-pump-green" href={`https://explorer.solana.com/tx/${encodeURIComponent(row.signature)}?cluster=${row.cluster}`} target="_blank" rel="noreferrer">{row.signature}</a><br />{row.cluster}</td><td className="max-w-40 break-all p-2">{row.traderWallet}<br />→ {row.referrerWallet}</td><td className="p-2">{sol(row.eligibleFeeLamports)}</td><td className="p-2">{sol(row.commissionLamports)}</td><td className="p-2">{row.feeSource}<br />{row.status}</td><td className="p-2">{row.date}<br /><span className="text-amber-300">{row.blockReason}</span></td></tr>)}</tbody></table>{!report.commissions.length && <p className="text-sm text-gray-500">No matching commissions. No simulated records are substituted.</p>}</div>
      <div className="card-pump space-y-3 p-4"><h3 className="font-bold text-white">Weekly SOL preparation — no execution</h3>
        <p className="text-xs text-gray-400">Weekly UTC snapshot of recorded available balances, including older carry-forward amounts. Production uses the latest Monday; DEV prepares next Monday. Below-threshold balances carry forward. Later fees remain available for another batch. Current minimum: {sol(report.minimumLamports)}. Approval is not a transfer. An exported payment cannot be automatically cancelled.</p>
        <div className="flex flex-wrap gap-2"><input className={control} aria-label="Minimum payout lamports" inputMode="numeric" value={minimum} placeholder={report.minimumLamports} onChange={event => setMinimum(event.target.value)} /><button className={control} disabled={busy || (process.env.NEXT_PUBLIC_SOLANA_CLUSTER !== "mainnet-beta" && report.commissionsEnabled) || !/^[1-9][0-9]*$/.test(minimum)} onClick={() => decide("set_minimum", { minimumLamports: minimum })}>Set minimum (lamports)</button><button className={control} disabled={busy || (process.env.NEXT_PUBLIC_SOLANA_CLUSTER !== "mainnet-beta" && report.commissionsEnabled)} onClick={() => decide("prepare", { cutoff: new Date().toISOString() })}>Prepare batch at current cutoff</button></div>
        <input className={`${control} w-full`} aria-label="Batch rejection reason" value={reason} maxLength={500} placeholder="Required reason before rejecting a batch" onChange={event => setReason(event.target.value)} />
        {report.batches.map(batch => <details key={batch.id} className="rounded-xl border border-white/10 p-3"><summary className="cursor-pointer text-sm text-white">{batch.status} · {sol(batch.totalLamports)} · {batch.payoutCount} beneficiaries · {batch.id}</summary><p className="mt-3 text-xs text-gray-400">Cutoff {batch.cutoff} · Scheduled {batch.scheduledDate} · Approved by {batch.approvedBy || "—"}. Approval does not mean paid.</p>
          <ul className="mt-3 space-y-2 text-xs text-gray-300">{batch.beneficiaries.map(row => <li className="break-all" key={row.id}>{row.wallet} · {sol(row.amountLamports)} · {row.status} {row.confirmedAt ? `· confirmed ${row.confirmedAt}` : "· not confirmed paid"}{row.signature && <span className="block">{row.signature}</span>}</li>)}</ul>
          <div className="mt-3 flex gap-2"><button className={control} disabled={busy || (process.env.NEXT_PUBLIC_SOLANA_CLUSTER !== "mainnet-beta" && report.commissionsEnabled) || batch.status !== "draft"} onClick={() => decide("approve", { batchId: batch.id })}>Approve preparation only</button><button className={control} disabled={busy || (process.env.NEXT_PUBLIC_SOLANA_CLUSTER !== "mainnet-beta" && report.commissionsEnabled) || !["draft", "approved"].includes(batch.status) || !reason.trim()} onClick={() => decide("reject", { batchId: batch.id, reason })}>Reject & release reservations</button></div>
          <ul className="mt-3 space-y-1 text-xs text-gray-500">{batch.audit.map((event, index) => <li key={index}>{event.date} · {event.action} · {event.actor}{typeof event.metadata.reason === "string" ? ` · ${event.metadata.reason}` : ""}</li>)}</ul>
        </details>)}
        {!report.batches.length && <p className="text-sm text-gray-500">No recorded batches.</p>}
      </div>
      <div className="card-pump space-y-3 p-4"><h3 className="font-bold text-white">External treasury · manual payments</h3>
        <p className="text-xs text-gray-400">Admin authorizes; the distinct treasury signs at /referrals/treasury-sign in a separate browser profile. Signing does not send. Broadcast needs separate explicit confirmation and both server/SQL execution gates.</p>
        {report.batches.flatMap(batch => batch.beneficiaries.map(payout => <div key={payout.id} className="break-all border-t border-white/10 pt-2 text-xs">
          {payout.id} · {payout.wallet} · {sol(payout.amountLamports)} · {payout.status}
          <div className="mt-2 flex gap-2">
            <button className={control} disabled={busy || !report.externalPreparationEnabled || payout.status !== "approved" || !["approved", "processing"].includes(batch.status)} onClick={() => void request({ action: "export_payout", payoutId: payout.id })}>Export unsigned payment</button>
            <button className={control} disabled={busy || !payout.signature} onClick={() => void request({ action: "reconcile_payout", payoutId: payout.id })}>Reconcile finalized receipt</button>
          </div>
        </div>))}
        {exported?.owner === owner && <textarea aria-label="Unsigned payout package for treasury" readOnly value={exported.value} className="h-28 w-full rounded bg-black/30 p-3 text-xs" />}
        <textarea aria-label="Treasury-signed payment file" value={signedInput} onChange={e => setSignedInput(e.target.value)} className="h-28 w-full rounded bg-black/30 p-3 text-xs" />
        {!report.externalPreparationEnabled && <p className="text-xs text-gray-400">Payment export disabled: a dedicated treasury and explicit preparation configuration are required. Attribution and reporting remain available.</p>}
        <p className="text-xs text-gray-400">Server broadcast: {report.serverBroadcastEnabled ? "enabled" : "disabled"} · SQL broadcast: {report.manualPaymentExecutionEnabled ? "enabled" : "disabled"}</p>
        <button className={control} disabled={busy || !signedInput || !report.serverBroadcastEnabled || !report.manualPaymentExecutionEnabled} onClick={submitSigned}>Explicitly submit signed payment</button>
      </div>
      </details>
    </>}
  </section>;
}
