"use client";
import Link from "next/link";
import FinancialReferralPanel from "@/components/referralFinancial/FinancialReferralPanel";
export default function ReferralWalletSecurity() {
  return <main className="mx-auto max-w-3xl px-4 py-12"><Link href="/referrals" className="mb-6 inline-block text-sm text-white/50">← Referrals</Link>
    <FinancialReferralPanel compact /></main>;
}
