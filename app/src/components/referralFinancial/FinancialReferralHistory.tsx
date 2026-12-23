"use client";
import Link from "next/link";
import { useFinancialReferral } from "./FinancialReferralProvider";
import { formatFinancialLamports } from "@/lib/referralFinancial/journey/client";
import VerifiedActivityList from "./VerifiedActivityList";

export default function FinancialReferralHistory() {
  const { summary, enabled, activityStatus } = useFinancialReferral();
  if (!enabled || !summary?.enrolled) return null;
  const explorer = (signature: string) => `https://explorer.solana.com/tx/${encodeURIComponent(signature)}?cluster=${summary.cluster}`;
  return <section className="mt-6 space-y-5" aria-label="Referral activity and earnings">
    <div className="rounded-xl bg-[#151515] p-4"><p className="text-xs text-white/45">Commissions paid</p>
      <p className="mt-2 font-bold tabular-nums">{formatFinancialLamports(summary.confirmedPayoutLamports)} SOL</p></div>
    {activityStatus && <p className="text-xs text-white/45" role="status">{activityStatus}</p>}
    <details className="rounded-xl bg-[#111] p-4"><summary className="cursor-pointer font-semibold">Recent activity{summary.verifiedTransactionCount !== undefined ? ` (${summary.verifiedTransactionCount})` : ""}</summary>
      <VerifiedActivityList rows={summary.activityHistory || []} />
    </details>
    <details className="rounded-xl bg-[#111] p-4"><summary className="cursor-pointer font-semibold">Commission history</summary>
      {!summary.commissionHistory?.length ? <p className="mt-3 text-sm text-white/45">No recorded commissions.</p> : <ul className="mt-3 space-y-3 text-sm">
        {summary.commissionHistory.map(row => <li key={row.id} className="border-t border-white/5 pt-3">
          <a href={explorer(row.signature)} target="_blank" rel="noreferrer" className="text-pump-green">Verified trade</a>
          <span className="ml-3">{formatFinancialLamports(row.commissionLamports)} SOL · {row.status === "pending" ? "Awaiting fee verification" : row.status === "paid" ? "Paid" : row.status === "cancelled" ? "Cancelled" : "Earned"}</span>
        </li>)}</ul>}
    </details>
    <details className="rounded-xl bg-[#111] p-4"><summary className="cursor-pointer font-semibold">Payments received</summary>
      {!summary.payoutHistory?.some(row => row.status === "confirmed" && row.confirmedAt) ? <p className="mt-3 text-sm text-white/45">No confirmed payments.</p> :
        <ul className="mt-3 space-y-3 text-sm">{summary.payoutHistory.filter(row => row.status === "confirmed" && row.confirmedAt).map(row => <li key={row.id}>{formatFinancialLamports(row.amountLamports)} SOL · {row.confirmedAt}</li>)}</ul>}
    </details>
    <Link href="/referrals/wallet-security" className="inline-block text-xs text-white/45 underline">Account security</Link>
  </section>;
}
