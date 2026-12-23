import "server-only";

import { expectedFinancialGenesis, financialRpc, verifyRpcGenesis } from "../network";
import type { ReferralCluster } from "../indexer/core";
import { AttributionError } from "./security";

export interface BoundaryObservation { head: bigint; finalized: bigint; genesisHash: string }
export interface BoundaryRpc {
  getGenesisHash(): Promise<string>;
  getSlot(commitment: "processed" | "finalized"): Promise<number>;
  getBlockTime(slot: number): Promise<number | null>;
}
export async function observeBoundary(rpc: BoundaryRpc, expectedGenesis: string, now = Date.now()): Promise<BoundaryObservation> {
  if (!expectedGenesis) throw new AttributionError("Expected cluster genesis hash is required", 503);
  const genesisHash = await verifyRpcGenesis(rpc, expectedGenesis, "eligibility-boundary");
  const head = await rpc.getSlot("processed");
  const finalized = await rpc.getSlot("finalized");
  if (![head, finalized].every((slot) => Number.isSafeInteger(slot) && slot >= 0)) {
    throw new AttributionError("Unsafe financial RPC slot", 503);
  }
  const blockTime = await rpc.getBlockTime(finalized);
  if (blockTime === null || !Number.isSafeInteger(blockTime)
    || now - blockTime * 1000 > 120_000 || blockTime * 1000 - now > 10_000) {
    throw new AttributionError("Financial RPC boundary is stale or server clock is unsafe", 503);
  }
  return { head: BigInt(head), finalized: BigInt(finalized), genesisHash };
}
export function clusterBoundaryRpc(cluster: ReferralCluster): { rpc: BoundaryRpc; genesis: string } {
  return { rpc: financialRpc(cluster), genesis: expectedFinancialGenesis(cluster) };
}

// The pending row MUST be committed before this observation. First store its processed head.
// On a subsequent request, require a finalized slot STRICTLY beyond that recorded head.
// This prevents a historical finalized tip from making already-executed trades eligible.
export function boundaryCanOpen(recordedHead: bigint | null, observation: BoundaryObservation): boolean {
  return recordedHead !== null && observation.finalized > recordedHead;
}
