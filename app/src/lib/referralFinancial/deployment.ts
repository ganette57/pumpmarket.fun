import "server-only";
export const FINANCIAL_DEV_PROJECT = "gvdgsulnogkmtdbwftcs";
export const FINANCIAL_PROD_PROJECT = "lrzxrciozsujfpxbazmq";
type Env = Readonly<Record<string, string | undefined>>;
/** Explicit reviewed project pins; never infer Production from a hostname alone. */
export function financialProject(env: Env = process.env): string {
  if (env.REFERRAL_PG_PROJECT_REF !== FINANCIAL_PROD_PROJECT) {
    if (env.REFERRAL_ATTRIBUTION_CLUSTER === "mainnet-beta"
      || env.SUPABASE_URL === `https://${FINANCIAL_PROD_PROJECT}.supabase.co`
      || env.NEXT_PUBLIC_SUPABASE_URL === `https://${FINANCIAL_PROD_PROJECT}.supabase.co`) throw new Error("Mixed financial deployment");
    return FINANCIAL_DEV_PROJECT;
  }
  if (env.NODE_ENV !== "production" || env.REFERRAL_PRODUCTION_ACK !== "mainnet-prod-configured-v1"
    || env.REFERRAL_ATTRIBUTION_CLUSTER !== "mainnet-beta" || env.NEXT_PUBLIC_SOLANA_CLUSTER !== "mainnet-beta"
    || env.REFERRAL_ATTRIBUTION_ENVIRONMENT !== "production"
    || env.REFERRAL_ATTRIBUTION_ORIGIN !== "https://funmarket.app"
    || env.SUPABASE_URL !== `https://${FINANCIAL_PROD_PROJECT}.supabase.co`
    || env.NEXT_PUBLIC_SUPABASE_URL !== env.SUPABASE_URL
    || env.REFERRAL_SOLANA_GENESIS_MAINNET !== "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d"
    || env.REFERRAL_ATTRIBUTION_LOCALHOST_ENABLED === "true") throw new Error("Financial Production configuration is not approved");
  return FINANCIAL_PROD_PROJECT;
}
