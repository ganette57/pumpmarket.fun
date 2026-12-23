import "server-only";
import { referralIndexerMode } from "./config";
import type { ReferralCluster, ReferralIndexerMode } from "./core";

export interface ManualDevnetExecution { kind: "manual-devnet"; write: boolean }

/** CLI-only invocation. HTTP ingestion never supplies this option. No global
 * ENABLED override: the normal worker/webhook mode must remain DISABLED. */
export function manualDevnetMode(cluster: ReferralCluster, write: boolean): ReferralIndexerMode {
  if (cluster !== "devnet" || referralIndexerMode() !== "DISABLED"
    || process.env.REFERRAL_INDEXER_MODE !== "DISABLED"
    || process.env.SUPABASE_URL !== "https://gvdgsulnogkmtdbwftcs.supabase.co"
    || process.env.NEXT_PUBLIC_SUPABASE_URL !== "https://gvdgsulnogkmtdbwftcs.supabase.co"
    || process.env.REFERRAL_PG_PROJECT_REF !== "gvdgsulnogkmtdbwftcs"
    || process.env.REFERRAL_DEVNET_MANUAL_ACK !== "signature-only-no-payout-v1") {
    throw new Error("Manual DEVNET processing is not authorized");
  }
  return write ? "ENABLED" : "DRY_RUN";
}

export function validateManualSignature(signature: string): void {
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature)) throw new Error("Invalid Solana signature");
}
