'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const fixture = require('./fixtures/staging.cjs');
const {startup, checkStaging, fingerprint} = require('../v4/staging');
const env = {...fixture, STAGING_APPROVED_SHA256:fingerprint(fixture)};

test('offline configuration check and immutable startup settings', () => {
  const copy = {...env};
  const config = startup(copy);
  copy.SUPABASE_URL = 'https://unexpected.invalid';
  assert.equal(config.SUPABASE_URL,env.SUPABASE_URL);
  assert.ok(Object.isFrozen(config));
  const check = spawnSync(process.execPath,['v4/staging.js'],{env,encoding:'utf8'});
  assert.equal(check.status,0);
  assert.equal(check.stdout.trim(),'Staging configuration OK (offline)');
  assert.equal(startup({}).SUPABASE_URL,undefined);
});

test('refuse any missing setting or individual replacement including valid-looking project/keys', () => {
  for (const name of Object.keys(env)) {
    const bad = {...env};
    delete bad[name];
    assert.throws(()=>startup(bad));
  }
  for (const [name,value] of Object.entries({
    SUPABASE_URL:'https://yyyyyyyyyyyyyyyyyyyy.supabase.co',
    SUPABASE_SECRET_KEY:'sb_secret_'+'a'.repeat(32),
    SUPABASE_PUBLISHABLE_KEY:'sb_publishable_'+'b'.repeat(32),
    REPORT_API_KEY:'c'.repeat(40),
    MCP_ALLOWED_CLIENT_ID:'unexpected',
    MCP_ALLOWED_USER_ID:'00000000-0000-4000-8000-000000000001',
    MCP_BASE_URL:'https://another-staging.example.invalid'
  })) assert.throws(()=>startup({...env,[name]:value}),/STAGING_APPROVED_SHA256/);
});

test('unsafe settings cannot be enrolled or boot the HTTP server', () => {
  for (const override of [
    {RENDER_GIT_BRANCH:'main'}, {APP_ENV:'production'}, {RENDER_EXTERNAL_URL:'https://wrong.invalid'},
    {SUPABASE_URL:env.SUPABASE_URL+'/auth/v1'}, {SUPABASE_URL:env.SUPABASE_URL+'.invalid'},
    {REPORT_API_KEY:env.SUPABASE_SECRET_KEY}, {SUPABASE_SECRET_KEY:'legacy'},
    ...['https://ad-proofreading-report.onrender.com','https://staging.invalid/mcp',
      'https://staging.invalid@prod.invalid','http://staging.invalid'].map(MCP_BASE_URL=>({MCP_BASE_URL}))
  ]) assert.throws(()=>checkStaging({...env,...override},true));
  const result = spawnSync(process.execPath,['server.js'],{
    env:{...env, SUPABASE_SECRET_KEY:'sb_secret_'+'q'.repeat(30)}, timeout:3000, encoding:'utf8'
  });
  assert.equal(result.status,1);
  assert.match(result.stderr,/STAGING_APPROVED_SHA256/);
  assert.ok(!result.stderr.includes('sb_secret_'));
});

test('staging hook only binds reviewed client, user and audience without secrets', () => {
  const {render} = require('../tools/staging-hook.cjs');
  const sql = render(env);
  for (const value of [env.MCP_BASE_URL+'/mcp',env.MCP_ALLOWED_USER_ID,env.MCP_ALLOWED_CLIENT_ID])
    assert.ok(sql.includes(value));
  for (const value of ['onrender.com',env.SUPABASE_SECRET_KEY,env.SUPABASE_PUBLISHABLE_KEY,env.REPORT_API_KEY])
    assert.ok(!sql.includes(value));
  assert.throws(()=>render({...env, MCP_BASE_URL:'https://staging.other.invalid'}));
});
