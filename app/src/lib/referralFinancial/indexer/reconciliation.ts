import "server-only";

export interface ReconciliationCandidate { signature: string; slot: bigint; }
export interface ReconciliationOutcome { signature: string; slot: bigint; state: "processed" | "ignored" | "retry" | "failed"; error?: string; }

/** Processes oldest-first and never advances beyond the first unresolved item. */
export async function reconcileBoundedBatch(
  candidates: readonly ReconciliationCandidate[],
  maximum: number,
  process: (candidate: ReconciliationCandidate) => Promise<ReconciliationOutcome>,
): Promise<{ outcomes: ReconciliationOutcome[]; checkpointSlot: bigint | null }> {
  if (!Number.isInteger(maximum) || maximum < 1 || maximum > 100) throw new RangeError("reconciliation batch must be between 1 and 100");
  const ordered = [...candidates].sort((a, b) => a.slot < b.slot ? -1 : a.slot > b.slot ? 1 : a.signature.localeCompare(b.signature)).slice(0, maximum);
  const outcomes: ReconciliationOutcome[] = [];
  let checkpointSlot: bigint | null = null;
  for (const candidate of ordered) {
    let outcome: ReconciliationOutcome;
    try { outcome = await process(candidate); }
    catch (error) { outcome = { ...candidate, state: "retry", error: error instanceof Error ? error.message : "unknown error" }; }
    outcomes.push(outcome);
    if (outcome.state === "retry") break;
    checkpointSlot = candidate.slot;
  }
  return { outcomes, checkpointSlot };
}
