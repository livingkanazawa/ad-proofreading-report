'use strict';
const { createHash, timingSafeEqual } = require('node:crypto');
const staging = require('./staging');
// Non-secret staging identifiers from the verified staging inventory, not its
// keys. Production must be disjoint; the operator independently verifies origin.
const isolation = Object.freeze([
  'V4_STAGING_MCP_BASE_URL', 'V4_STAGING_SUPABASE_URL',
  'V4_STAGING_USER_ID', 'V4_STAGING_CLIENT_ID'
]);
const productionOnly = [...isolation, 'PRODUCTION_APPROVED_SHA256'];
const fields = [...staging.fields, ...isolation];

function requireSetting(ok, name) {
  if (!ok) throw new Error('Invalid production configuration: ' + name);
}
function origin(value) {
  return typeof value === 'string' &&
    /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(value) &&
    new URL(value).origin === value;
}
function stagingHost(value) {
  return /(?:^|[-.])staging(?:[-.]|$)/.test(value.slice(8));
}
function productionFingerprint(env) {
  return createHash('sha256')
    .update(JSON.stringify(['v4-production-v1', 'production', 'main',
      ['RENDER_EXTERNAL_URL', env.RENDER_EXTERNAL_URL],
      ...fields.map(name => [name, env[name]])]))
    .digest('hex');
}

function checkProduction(env, enrol = false) {
  requireSetting(env.APP_ENV === 'production', 'APP_ENV');
  requireSetting(env.RENDER_GIT_BRANCH === 'main', 'RENDER_GIT_BRANCH');
  requireSetting(env.STAGING_APPROVED_SHA256 === undefined, 'STAGING_APPROVED_SHA256');
  // External search must remain disabled until separately reviewed and approved.
  for (const name of ['BRAVE_SEARCH_API_KEY','V4_SEARCH_NAMES']) {
    requireSetting(env[name] === undefined, name);
  }
  staging.validateShared(env, requireSetting);
  const base = env.MCP_BASE_URL;
  requireSetting(origin(base) && !stagingHost(base), 'MCP_BASE_URL');
  requireSetting(env.RENDER_EXTERNAL_URL === base, 'RENDER_EXTERNAL_URL');
  requireSetting(origin(env.V4_STAGING_MCP_BASE_URL) &&
    stagingHost(env.V4_STAGING_MCP_BASE_URL) &&
    env.V4_STAGING_MCP_BASE_URL !== base, 'V4_STAGING_MCP_BASE_URL');
  requireSetting(/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(env.V4_STAGING_SUPABASE_URL || '') &&
    env.V4_STAGING_SUPABASE_URL !== env.SUPABASE_URL, 'V4_STAGING_SUPABASE_URL');
  requireSetting(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(env.V4_STAGING_USER_ID || '') &&
    env.V4_STAGING_USER_ID !== env.MCP_ALLOWED_USER_ID, 'V4_STAGING_USER_ID');
  requireSetting(/^[a-zA-Z0-9_-]{1,128}$/.test(env.V4_STAGING_CLIENT_ID || '') &&
    env.V4_STAGING_CLIENT_ID.toLowerCase() !== env.MCP_ALLOWED_CLIENT_ID.toLowerCase(), 'V4_STAGING_CLIENT_ID');
  const digest = productionFingerprint(env);
  if (!enrol) {
    const pin = env.PRODUCTION_APPROVED_SHA256;
    requireSetting(typeof pin === 'string' && /^[0-9a-f]{64}$/.test(pin) &&
      timingSafeEqual(Buffer.from(digest, 'hex'), Buffer.from(pin, 'hex')), 'PRODUCTION_APPROVED_SHA256');
  }
  return digest;
}
function startup(env) {
  if (env.APP_ENV === 'production') {
    checkProduction(env);
    // The application never receives approval metadata or any staging identifiers.
    return Object.freeze(Object.fromEntries(staging.fields.map(name => [name, env[name]])));
  }
  for (const name of productionOnly) {
    if (env[name] !== undefined) throw new Error('Production setting not allowed outside production: ' + name);
  }
  return staging.startup(env);
}
if (require.main === module) {
  try {
    const enrol = process.argv[2] === '--fingerprint';
    if (process.argv.length > 3 || (process.argv.length === 3 && !enrol)) throw new Error('Usage: node v4/runtime-config.js [--fingerprint]');
    const digest = checkProduction(process.env, enrol);
    console.log(enrol ? digest : 'Production configuration OK (offline)');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
module.exports = { startup, checkProduction, productionFingerprint };
