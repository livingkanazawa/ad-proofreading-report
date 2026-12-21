'use strict';
const { createHash } = require('node:crypto');

// Only an independently approved set of endpoints, identities and keys may start.
const fields = [
  'MCP_BASE_URL', 'SUPABASE_URL', 'MCP_ALLOWED_USER_ID', 'MCP_ALLOWED_CLIENT_ID',
  'SUPABASE_SECRET_KEY', 'SUPABASE_PUBLISHABLE_KEY', 'REPORT_API_KEY'
];

function requireSetting(ok, name) {
  if (!ok) throw new Error('Invalid staging configuration: ' + name);
}

function settings(env) {
  if (env.V4_SEARCH_NAMES === undefined && env.BRAVE_SEARCH_API_KEY === undefined) return fields;
  return [...fields,'V4_SEARCH_NAMES','BRAVE_SEARCH_API_KEY'];
}

function fingerprint(env) {
  const values = settings(env).map(name => [name, env[name]]);
  return createHash('sha256').update(JSON.stringify(['v4-development', ...values])).digest('hex');
}

function checkStaging(env, enrol = false) {
  requireSetting(env.APP_ENV === 'staging', 'APP_ENV');
  requireSetting(env.RENDER_GIT_BRANCH === 'v4-development', 'RENDER_GIT_BRANCH');
  for (const name of fields) {
    requireSetting(typeof env[name] === 'string' && /^\S+$/.test(env[name]), name);
  }
  const base = env.MCP_BASE_URL;
  requireSetting(/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(base) &&
    /(?:^|[-.])staging(?:[-.]|$)/.test(base.slice(8)) &&
    new URL(base).origin === base, 'MCP_BASE_URL');
  if (env.RENDER_EXTERNAL_URL !== undefined) {
    requireSetting(env.RENDER_EXTERNAL_URL === base, 'RENDER_EXTERNAL_URL');
  }
  requireSetting(/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(env.SUPABASE_URL), 'SUPABASE_URL');
  requireSetting(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(env.MCP_ALLOWED_USER_ID), 'MCP_ALLOWED_USER_ID');
  requireSetting(/^[a-zA-Z0-9_-]{1,128}$/.test(env.MCP_ALLOWED_CLIENT_ID), 'MCP_ALLOWED_CLIENT_ID');
  requireSetting(/^sb_secret_[A-Za-z0-9_-]{20,}$/.test(env.SUPABASE_SECRET_KEY), 'SUPABASE_SECRET_KEY');
  requireSetting(/^sb_publishable_[A-Za-z0-9_-]{20,}$/.test(env.SUPABASE_PUBLISHABLE_KEY), 'SUPABASE_PUBLISHABLE_KEY');
  requireSetting(env.REPORT_API_KEY.length >= 32 && !env.REPORT_API_KEY.startsWith('sb_') &&
    fields.slice(0,-1).every(k => env[k] !== env.REPORT_API_KEY), 'REPORT_API_KEY');
  if (settings(env) !== fields) {
    requireSetting(typeof env.BRAVE_SEARCH_API_KEY === 'string' && /^\S{16,256}$/.test(env.BRAVE_SEARCH_API_KEY)
      && !fields.some(k=>env[k]===env.BRAVE_SEARCH_API_KEY), 'BRAVE_SEARCH_API_KEY');
    requireSetting(typeof env.V4_SEARCH_NAMES === 'string' && !!env.V4_SEARCH_NAMES.trim()
      && env.V4_SEARCH_NAMES.length <= 10000, 'V4_SEARCH_NAMES');
  }
  const pin = fingerprint(env);
  if (!enrol) {
    // One-time migration of the staging publishable key. Preserve the existing
    // approved fingerprint for every other environment value, including secrets.
    const previousKey = 'sb_publishable_eP4POlPWsWWS6TteVzc7Rw_fjLqt8vi';
    const correctedKey = 'sb_publishable_FPO9qTSFsAGWMJ5s67EN3A_mUFQu_X3';
    const previousPin = env.SUPABASE_PUBLISHABLE_KEY === correctedKey
      ? fingerprint({ ...env, SUPABASE_PUBLISHABLE_KEY: previousKey }) : null;
    requireSetting(pin === env.STAGING_APPROVED_SHA256 ||
      (previousPin !== null && previousPin === env.STAGING_APPROVED_SHA256),
      'STAGING_APPROVED_SHA256');
  }
  return pin;
}

function startup(env) {
  const configured = settings(env).some(k => env[k] !== undefined) || env.APP_ENV !== undefined ||
    env.STAGING_APPROVED_SHA256 !== undefined || env.RENDER || env.RENDER_GIT_BRANCH ||
    env.NODE_ENV === 'production';
  if (configured) checkStaging(env);
  return Object.freeze(Object.fromEntries(settings(env).map(name => [name, env[name]])));
}

if (require.main === module) {
  try {
    const enrol = process.argv[2] === '--fingerprint';
    const digest = checkStaging(process.env, enrol);
    console.log(enrol ? digest : 'Staging configuration OK (offline)');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
module.exports = { startup, checkStaging, fingerprint };
