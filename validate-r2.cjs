'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const app = path.join(__dirname, 'app');
const env = {
  PATH: path.dirname(process.execPath) + ':/usr/bin:/bin:/usr/local/bin',
  TMPDIR: process.env.TMPDIR || '/tmp', NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1',
  NODE_OPTIONS: '--require=' + path.join(__dirname, 'build-network.cjs'),
  NEXT_PUBLIC_SUPABASE_URL: 'https://build.invalid', SUPABASE_URL: 'https://build.invalid',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'synthetic-build-placeholder', SUPABASE_SERVICE_ROLE_KEY: 'synthetic-build-placeholder',
  NEXT_PUBLIC_PROGRAM_ID: 'DADaDENa6gPZjy92BjctBDKGqNBHhqPokpr5uY2UY3uJ',
  NEXT_PUBLIC_SOLANA_RPC_URL: 'https://build.invalid', NEXT_PUBLIC_SOLANA_CLUSTER: 'mainnet-beta',
  NEXT_PUBLIC_PLATFORM_WALLET: '11111111111111111111111111111111', NEXT_PUBLIC_PRIVY_APP_ID: '',
  REFERRAL_ATTRIBUTION_UI_ENABLED: 'false', REFERRAL_ATTRIBUTION_LOCALHOST_ENABLED: 'false',
  REFERRAL_ADMIN_DEV_ENABLED: 'false', REFERRAL_INDEXER_MODE: 'DISABLED',
  ENABLE_LIVE_MICRO_MARKETS: 'false', LIVE_MICRO_OPERATOR_ENABLED: 'false', LIVE_MICRO_AUTO_TICK_ENABLED: 'false',
};
const mode = process.argv[2];
const args = mode === 'build' ? ['node_modules/next/dist/bin/next', 'build']
  : mode === 'types' ? ['node_modules/typescript/bin/tsc', '--noEmit', '--incremental', 'false'] : null;
if (!args) throw new Error('Choose build or types');
const child = spawn(process.execPath, args, { cwd: app, env, stdio: 'inherit' });
child.on('exit', code => { process.exitCode = code || 0; });
