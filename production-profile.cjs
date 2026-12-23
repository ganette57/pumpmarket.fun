'use strict';
// Pure source transformation. Writes and execution are intentionally not provided.
const PROJECT = 'lrzxrciozsujfpxbazmq';
const files = ['20261015_referral_financial_foundation.sql','20261017_referral_payout_audit_append_only.sql',
  '20261017_referral_indexer_foundation.sql','20261018_referral_identity_attribution.sql',
  '20261031_referral_user_journey.sql','20261103_referral_reporting_admin.sql',
  '20261104_referral_admin_wallet_authorization.sql','20261104_referral_payout_execution.sql',
  '20261105_referral_external_signing.sql','20261105_referral_atomic_reservation.sql','20261106_referral_real_activity.sql'];
function once(source, before, after) {
  if (source.split(before).length !== 2) throw Error('Unexpected financial source baseline');
  return source.replace(before, after);
}
function profile(name, source) {
  if (!files.includes(name)) throw Error('Unapproved production source');
  if (name === files[0]) {
    const match = source.match(/  \(\s*'devnet',[\s\S]*?false\s*\),\s*(?=\()/);
    if (!match) throw Error('Expected DEV configuration seed');
    source = once(source, match[0], '  ');
  }
  if (name === '20261017_referral_indexer_foundation.sql') source = once(source,
    "  ('devnet', 'A2EqnLDYW1WAi8mhR12ncGVvt92G3jisJqCe46YoV7SJ'),\n", '');
  if (name === '20261018_referral_identity_attribution.sql') {
    source = once(source, "values ('devnet'), ('mainnet-beta')", "values ('mainnet-beta')");
    source = once(source, 'grant referral_attribution_verifier to authenticator;', "-- No JWT capability: dedicated financial PostgreSQL LOGIN only.\ndo $no_jwt$ begin\n  if pg_has_role('authenticator','referral_attribution_verifier','MEMBER') then raise exception 'unexpected existing JWT verifier membership'; end if;\nend $no_jwt$;");
  }
  if (name === '20261031_referral_user_journey.sql') {
    source = once(source, "input_in->>'cluster' is distinct from 'devnet'", "input_in->>'cluster' is distinct from 'mainnet-beta'");
  }
  if (name === '20261103_referral_reporting_admin.sql') {
    source = once(source, 'declare approved_project text:=null;', `declare approved_project text:='${PROJECT}';`);
    source = once(source, "approved_project is distinct from 'gvdgsulnogkmtdbwftcs'", `approved_project is distinct from '${PROJECT}'`);
    source = once(source, "    if exists(select 1 from public.referral_financial_settings where commissions_enabled)\n      then raise exception 'DEV preparation requires all commissions disabled'; end if;", '    -- Mainnet weekly reservation remains available while verified accrual continues.');
    source = source.replaceAll("'devnet'", "'mainnet-beta'").replaceAll('referral-payout:devnet','referral-payout:mainnet-beta');
    source = once(source, "cutoff:=(date_trunc('week',cutoff at time zone 'UTC') at time zone 'UTC')+interval '7 days';", "cutoff:=(date_trunc('week',cutoff at time zone 'UTC') at time zone 'UTC');");
    source = once(source, "minimum_value:=(input_in->>'minimumLamports')::bigint;", "minimum_value:=(input_in->>'minimumLamports')::bigint;\n      if minimum_value<10000000 then raise exception 'minimum must be at least 0.01 SOL'; end if;");
  }
  if (name === '20261104_referral_payout_execution.sql') source = once(source, "values('devnet'),('mainnet-beta')", "values('mainnet-beta')");
  return source.replace(/^begin;\s*$/gmi,'').replace(/^commit;\s*$/gmi,'');
}
function assemble(sources) {
  return `-- MAINNET PROFILE; manual operator approval required. NO activation or DEV data.\nbegin;\nset local lock_timeout='5s';\ndo $approval$\ndeclare approved_project text := null;\nbegin\n  if approved_project is distinct from '${PROJECT}' then raise exception 'explicit PROD project approval required'; end if;\n  if current_user<>'postgres' or to_regclass('public.referral_financial_settings') is not null then raise exception 'fresh financial schema and postgres owner required'; end if;\nend $approval$;\n`
    +files.map(name=>`\n-- SOURCE: ${name}\n`+profile(name,sources[name])).join('\n')
    +`\ninsert into public.referral_financial_origins(environment,origin) values('production','https://funmarket.app');\nupdate public.referral_attribution_clusters set expected_genesis='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' where cluster='mainnet-beta';\ncommit;\n`;
}
module.exports={PROJECT,files,profile,assemble};
