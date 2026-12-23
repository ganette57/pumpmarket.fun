import "server-only";

import type { ReferralCluster, ReferralIndexerMode } from "./core";

export const REFERRAL_PROGRAM_IDS: Readonly<Record<ReferralCluster, string>> = {
  devnet: "A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ",
  "mainnet-beta": "DADaDENa6gPZjy92BjctBDKGqNBHhqPokpr5uY2UY3uJ",
};
export const REFERRAL_PLATFORM_WALLETS: Readonly<Record<ReferralCluster, string>> = {
  devnet: "6szhvTU23WtiKXqPs8vuX5G7JXu2TcUdVJNByNwVGYMV",
  "mainnet-beta": "xBaRohQaEKaYm57K6yB6pGBVMPiD4jdJkykx5knU3xr",
};
export const REFERRAL_OFFICIAL_CREATORS = new Set(["2FuGyidfE3N1tAf6vWFFystFcEVRp4WydHTmFr71pA9Y"]);

export function referralIndexerMode(env: NodeJS.ProcessEnv = process.env): ReferralIndexerMode {
  const mode = (env.REFERRAL_INDEXER_MODE || "DISABLED").toUpperCase();
  if (mode !== "DISABLED" && mode !== "DRY_RUN" && mode !== "ENABLED") throw new Error("Invalid REFERRAL_INDEXER_MODE");
  if (mode === "ENABLED" && env.REFERRAL_FINANCIAL_ENABLE_ACK !== "verified-attribution-v1") {
    throw new Error("ENABLED is blocked until verified attribution is deployed and explicitly acknowledged");
  }
  return mode;
}
