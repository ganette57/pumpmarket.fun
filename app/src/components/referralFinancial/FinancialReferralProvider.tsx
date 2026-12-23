"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { usePrivyIdentity } from "@/components/privy/PrivyIdentityProvider";
import { assertFinancialSummary, enrollWithBoundedRetries, FinancialClientError, verifyWalletEligibility, type FinancialRequest } from "@/lib/referralFinancial/journey/client";
import type { FinancialSummary } from "@/lib/referralFinancial/journey/types";

type Snapshot = { owner: string | null; busy: boolean; summary: FinancialSummary | null; error: string | null };
type Context = Snapshot & {
  enabled: boolean; refresh(): void; refreshReport(): Promise<void>; activityStatus: string | null;
  perform<T>(route: string, body?: Record<string, unknown>): Promise<T>;
};
const FinancialContext = createContext<Context | null>(null);
const empty: Snapshot = { owner: null, busy: false, summary: null, error: null };

export function FinancialReferralProvider({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const identity = usePrivyIdentity();
  const owner = identity.ready && identity.authenticated ? identity.userId : null;
  const identityRef = useRef(identity); identityRef.current = identity;
  const ownerRef = useRef(owner); ownerRef.current = owner;
  const controller = useRef<AbortController | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot>(empty);
  const [revision, setRevision] = useState(0);
  const [activityStatus, setActivityStatus] = useState<{ owner: string; message: string } | null>(null);

  const perform = useCallback(async <T,>(route: string, body: Record<string, unknown> = {}): Promise<T> => {
    const expected = ownerRef.current;
    const signal = controller.current?.signal;
    if (!enabled || !expected || !signal || signal.aborted) throw new FinancialClientError("Sign in to use financial referrals", 401);
    const token = await identityRef.current.getAccessToken();
    signal.throwIfAborted();
    if (!token || ownerRef.current !== expected) throw new FinancialClientError("Financial session changed", 401);
    let response: Response;
    try {
      response = await fetch(`/api/referral-financial/${route}`, {
        method: "POST", credentials: "same-origin", cache: "no-store", signal,
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body),
      });
    } catch (error) {
      signal.throwIfAborted();
      throw new FinancialClientError("Financial service temporarily unavailable", 503);
    }
    signal.throwIfAborted();
    if (ownerRef.current !== expected) throw new FinancialClientError("Financial session changed", 401);
    const data = await response.json();
    signal.throwIfAborted();
    if (ownerRef.current !== expected) throw new FinancialClientError("Financial session changed", 401);
    if (!response.ok) throw new FinancialClientError(typeof data?.error === "string" ? data.error : "Financial request failed", response.status);
    return data as T;
  }, [enabled]);

  const refreshReport = useCallback(async () => {
    const expected = ownerRef.current;
    if (!expected) return;
    const summary = assertFinancialSummary(await perform<FinancialSummary>("summary"), expected);
    if (ownerRef.current === expected) setSnapshot(previous => previous.owner === expected ? { ...previous, summary } : previous);
  }, [perform]);

  useEffect(() => {
    const abort = new AbortController(); controller.current = abort;
    if (!enabled || !owner) { setSnapshot(empty); return () => abort.abort(); }
    const current = () => !abort.signal.aborted && ownerRef.current === owner;
    const summary = async () => assertFinancialSummary(await perform<FinancialSummary>("summary"), owner);
    setSnapshot({ owner, busy: true, summary: null, error: null });
    void (async () => {
      try {
        const enrollment = await enrollWithBoundedRetries(perform as FinancialRequest, abort.signal);
        if (!current()) return;
        if (enrollment.did !== owner) throw new FinancialClientError("Invalid financial identity", 503);
        const first = await summary();
        if (!current()) return;
        setSnapshot({ owner, busy: true, summary: first, error: null });
        let eligibilityError = false;
        for (const wallet of first.wallets.filter(wallet => wallet.verified)) {
          try { await verifyWalletEligibility(perform as FinancialRequest, wallet.wallet, abort.signal); }
          catch { if (!current()) return; eligibilityError = true; }
        }
        const last = await summary();
        if (current()) setSnapshot({ owner, busy: false, summary: last,
          error: eligibilityError ? "Some wallets are not eligible yet. Check configuration or retry." : null });
      } catch (error) {
        if (!current()) return;
        // A revoked embedded proof must not make existing financial history disappear.
        let existing: FinancialSummary | null = null;
        try { existing = await summary(); } catch { /* financial UI only, no auth/trading side effects */ }
        if (current()) setSnapshot({ owner, busy: false, summary: existing,
          error: error instanceof FinancialClientError ? error.message : "Financial setup unavailable. Please retry." });
      }
    })();
    return () => abort.abort();
  }, [enabled, owner, revision, perform]);

  // Independent financial work while the authenticated app is visible; never
  // block trading, request a transaction signature, or mutate trading state.
  useEffect(() => {
    if (!enabled || !owner || snapshot.owner !== owner || !snapshot.summary?.enrolled || typeof document === "undefined") return;
    let stopped = false, failures = 0, timer: ReturnType<typeof setTimeout>;
    async function tick() {
      if (stopped) return;
      if (document.visibilityState !== "visible") { timer = setTimeout(tick, 30000); return; }
      try {
        const result = await perform<{ status: string }>("sync");
        if (stopped) return;
        await refreshReport();
        if (stopped) return;
        failures = 0;
        setActivityStatus({ owner: owner!, message: result.status === "disabled" ? "Activity detection is not enabled yet." : "Activity checked. Only verified REAL trades are counted." });
        if (result.status === "disabled") return;
      } catch {
        if (stopped) return;
        failures++;
        setActivityStatus({ owner: owner!, message: "Activity verification is temporarily unavailable. Recorded balances are unchanged." });
      }
      if (!stopped && failures < 3) timer = setTimeout(tick, 30000);
    }
    void tick();
    return () => { stopped = true; clearTimeout(timer); };
  }, [enabled, owner, snapshot.owner, snapshot.summary?.enrolled, perform, refreshReport]);

  // Mask the previous account synchronously, before effect cleanup runs.
  const visible = snapshot.owner === owner ? snapshot : { ...empty, owner };
  const value = useMemo<Context>(() => ({ ...visible, enabled, perform, refreshReport,
    activityStatus: activityStatus && activityStatus.owner === owner ? activityStatus.message : null,
    refresh: () => setRevision(value => value + 1) }), [visible, enabled, perform, refreshReport, activityStatus, owner]);
  return <FinancialContext.Provider value={value}>{children}</FinancialContext.Provider>;
}
export function useFinancialReferral() {
  const context = useContext(FinancialContext);
  if (!context) throw new Error("Financial provider is unavailable");
  return context;
}
