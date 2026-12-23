"use client";
import { useEffect, useState } from "react";
import type { FinancialActivityRow } from "@/lib/referralFinancial/reporting";
import { formatFinancialLamports } from "@/lib/referralFinancial/journey/client";
import { commissionPresentation } from "@/lib/referralFinancial/journey/commissionPresentation";

export function LocalActivityDate({ date }: { date: string }) {
  const [local, setLocal] = useState<string | null>(null);
  useEffect(() => { setLocal(new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(date))); }, [date]);
  return <time dateTime={date}>{local ?? "Loading local time…"}</time>;
}
export const shortFinancialId = (value: string) => value.length > 14 ? `${value.slice(0, 6)}…${value.slice(-5)}` : value;
export default function VerifiedActivityList({ rows, count }: { rows: FinancialActivityRow[]; count?: string }) {
  const [expanded, setExpanded] = useState(false);
  return <div>
    {count !== undefined && <p className="mt-1 text-xs text-white/45">{count} verified transactions · latest {rows.length} trades</p>}
    {!rows.length ? <p className="mt-3 text-sm text-white/45">No verified REAL activity recorded yet.</p> : <ul className="mt-3 space-y-3 text-sm">
      {(expanded ? rows : rows.slice(0, 3)).map(row => {
        const commission = commissionPresentation(row);
        const recorded = commission.recorded !== null && BigInt(commission.recorded) > BigInt(0);
        return <li key={row.id} className="border-t border-white/5 pt-3"><details>
        <summary className="cursor-pointer list-none"><span className="block font-medium">{row.isBuy ? "BUY" : "SELL"} · {row.marketName || (row.market ? shortFinancialId(row.market) : "Market details pending")} <span className="text-white/30">⌄</span></span>
        <span className="mt-1 block text-white/60">{row.grossLamports != null ? `${formatFinancialLamports(row.grossLamports)} SOL` : "Amount unavailable"} · <LocalActivityDate date={row.date} /></span>
        <span className="mt-1 block text-xs text-white/60">Commission: {recorded ? `${formatFinancialLamports(commission.recorded!)} SOL recorded` : commission.estimated === null ? "Not available" : `${formatFinancialLamports(commission.estimated)} SOL estimated`}</span></summary>
        <div className="mt-3 space-y-2 text-xs text-white/45">
        <p>{row.isBuy ? "BUY cost before fees" : "SELL gross proceeds before fees"}. Estimated commission is not earned and creates no retroactive credit.</p>
        <p>Status: {commission.status}</p>
        <p>Estimated commission: {commission.estimated === null ? "Not available" : `${formatFinancialLamports(commission.estimated)} SOL (not earned)`}</p>
        <p>Eligible platform fees: {row.eligiblePlatformFeeLamports != null ? `${formatFinancialLamports(row.eligiblePlatformFeeLamports)} SOL` : "Not available"}</p>
        {row.platformFeeLamports != null && row.creatorFeeLamports != null && <div>
          <p>Platform: {formatFinancialLamports(row.platformFeeLamports)} SOL · Creator escrow: {formatFinancialLamports(row.creatorFeeLamports)} SOL (not eligible without a verified official claim)</p>
          <p>Verified official creator receipt: {row.verifiedCreatorFeeLamports != null ? `${formatFinancialLamports(row.verifiedCreatorFeeLamports)} SOL` : "Not available"}</p>
          <p>Trade {row.isBuy ? "cost including" : "proceeds after"} these fees: {row.grossLamports != null ? formatFinancialLamports((BigInt(row.grossLamports) + (row.isBuy ? BigInt(1) : -BigInt(1)) * (BigInt(row.platformFeeLamports) + BigInt(row.creatorFeeLamports))).toString()) : "—"} SOL. Network fees, rent and other instructions excluded; not a wallet balance delta.</p>
        </div>}
        <p className="mt-1 text-xs">Recorded commission: {commission.recorded !== null ? `${formatFinancialLamports(commission.recorded)} SOL` : "Not available"}
          {row.pendingCommissionLamports && row.pendingCommissionLamports !== "0" ? ` · ${formatFinancialLamports(row.pendingCommissionLamports)} SOL awaiting fee verification (not earned)` : ""}</p>
        <a href={`https://explorer.solana.com/tx/${encodeURIComponent(row.signature)}?cluster=${row.cluster}`} target="_blank" rel="noreferrer" className="mt-1 inline-block text-xs text-pump-green">Verified ✓ · {shortFinancialId(row.signature)} ↗</a>
        </div></details></li>;})}</ul>}
    {rows.length > 3 && <button className="mt-3 text-xs text-pump-green" onClick={() => setExpanded(value => !value)}>{expanded ? "Show less" : "Show more"}</button>}
  </div>;
}
