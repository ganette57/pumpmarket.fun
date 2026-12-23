'use strict';
// Proposal only. No env loading, network, process spawning or operational activation.
const proposal=Object.freeze({
  NEXT_PUBLIC_SOLANA_CLUSTER:'devnet',LIVE_MICRO_ALLOWED_CLUSTER:'devnet',LIVE_MICRO_MARKETS_DEV_ONLY:'true',
  ENABLE_LIVE_MICRO_MARKETS:'true',LIVE_MICRO_OPERATOR_ENABLED:'true',
  LIVE_MICRO_AUTO_TICK_ENABLED:'false',LIVE_MICRO_AUTO_TICK_RUN_ON_START:'false',
  // Reference values already present as fallbacks in liveMicro/config.ts.
  // Explicit confirmation avoids empty-string parsing/clamping changing them.
  LIVE_MICRO_WINDOW_MINUTES:'5',LIVE_MICRO_SOCCER_FIRST_HALF_MAX_MARKETS:'9',LIVE_MICRO_SOCCER_SECOND_HALF_MAX_MARKETS:'9',
  LIVE_MICRO_SOCCER_HALFTIME_PAUSE_MINUTES:'20',LIVE_MICRO_SOCCER_HARD_STOP_MINUTE:'118',
  LIVE_MICRO_SOCCER_HARD_STOP_MAX_MATCH_MINUTES:'130',LIVE_MICRO_MAX_ACTIVE_MATCH_LOOPS:'3',
  REFERRAL_INDEXER_MODE:'DISABLED',REFERRAL_PAYOUT_EXECUTION_ENABLED:'false',REFERRAL_PAYOUT_PREPARATION_ENABLED:'false',REFERRAL_PAYOUT_TREASURY:''
});
module.exports={proposal};
if(require.main===module)console.log(JSON.stringify({status:'AWAITING_EXPLICIT_GO',applied:false,proposal,
  requiredPrivateConfiguration:['LIVE_MICRO_OPERATOR_PRIVATE_KEY (DEV operator only; never printed)',
    'existing verified DEV RPC and fixture-provider credentials; no PROD reuse'],
  note:'Operator=true permits explicit create/resolve actions. No action/worker/cron is started by this file. Review before changing the launcher.'},null,2));
