'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const stage = require('./fixtures/staging.cjs');
const production = require('./fixtures/production.cjs');
const {startup,checkProduction,productionFingerprint} = require('../v4/runtime-config');
const {fingerprint,fields} = require('../v4/staging');
const prod = {...production, PRODUCTION_APPROVED_SHA256:productionFingerprint(production)};
const approvedStage = {...stage, STAGING_APPROVED_SHA256:fingerprint(stage)};
test('approved production starts offline, exposes only frozen active settings; staging unchanged', () => {
  assert.equal(checkProduction(prod),prod.PRODUCTION_APPROVED_SHA256);
  const copy = {...prod};
  const config = startup(copy);
  assert.deepEqual(Object.keys(config),fields);
  assert.equal(config.SUPABASE_URL,production.SUPABASE_URL);
  copy.SUPABASE_URL=stage.SUPABASE_URL;
  assert.equal(config.SUPABASE_URL,production.SUPABASE_URL);
  assert.ok(Object.isFrozen(config));
  assert.equal(startup(approvedStage).SUPABASE_URL,stage.SUPABASE_URL);
  assert.equal(startup({}).SUPABASE_URL,undefined);
});
test('production cannot boot with missing settings, a staging pin or a development branch', () => {
  for (const name of Object.keys(prod)) {
    const bad = {...prod}; delete bad[name];
    assert.throws(()=>startup(bad),Error,name);
  }
  for (const overrides of [
    {RENDER_GIT_BRANCH:'v4-development'}, {APP_ENV:'staging'},
    {STAGING_APPROVED_SHA256:approvedStage.STAGING_APPROVED_SHA256},
    {PRODUCTION_APPROVED_SHA256:approvedStage.STAGING_APPROVED_SHA256},
    {V4_SEARCH_NAMES:''},{BRAVE_SEARCH_API_KEY:'synthetic-only'}
  ]) assert.throws(()=>startup({...prod,...overrides}));
  assert.throws(()=>startup({...approvedStage,PRODUCTION_APPROVED_SHA256:prod.PRODUCTION_APPROVED_SHA256}));
  assert.throws(()=>startup({V4_STAGING_SUPABASE_URL:stage.SUPABASE_URL}));
});
test('reject accidental staging connection even when attempting to enroll a new production pin', () => {
  for (const patch of [
    {SUPABASE_URL:stage.SUPABASE_URL},
    {MCP_ALLOWED_USER_ID:stage.MCP_ALLOWED_USER_ID},
    {MCP_ALLOWED_CLIENT_ID:stage.MCP_ALLOWED_CLIENT_ID.toUpperCase()},
    {MCP_BASE_URL:stage.MCP_BASE_URL,RENDER_EXTERNAL_URL:stage.MCP_BASE_URL},
    {MCP_BASE_URL:'http://company.example.invalid'},
    {MCP_BASE_URL:production.MCP_BASE_URL+'/mcp'},
    {RENDER_EXTERNAL_URL:stage.MCP_BASE_URL},
    {V4_STAGING_MCP_BASE_URL:production.MCP_BASE_URL},
    {REPORT_API_KEY:production.SUPABASE_SECRET_KEY}
  ]) assert.throws(()=>checkProduction({...prod,...patch},true),Error,JSON.stringify(Object.keys(patch)));
});
test('any otherwise valid change requires separate approval, and errors never print credentials', () => {
  for (const patch of [
    {MCP_BASE_URL:'https://another.example.invalid',RENDER_EXTERNAL_URL:'https://another.example.invalid'},
    {SUPABASE_URL:'https://qqqqqqqqqqqqqqqqqqqq.supabase.co'},
    {SUPABASE_SECRET_KEY:'sb_secret_'+'s'.repeat(32)},
    {SUPABASE_PUBLISHABLE_KEY:'sb_publishable_'+'p'.repeat(32)},
    {MCP_ALLOWED_CLIENT_ID:'new-company-client'},
    {MCP_ALLOWED_USER_ID:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeef'},
    {REPORT_API_KEY:'w'.repeat(40)},
    {V4_STAGING_SUPABASE_URL:'https://ssssssssssssssssssss.supabase.co'}
  ]) assert.throws(()=>startup({...prod,...patch}),/PRODUCTION_APPROVED_SHA256/);
  const check=spawnSync(process.execPath,['v4/runtime-config.js'],{env:prod,encoding:'utf8'});
  assert.equal(check.status,0); assert.equal(check.stdout.trim(),'Production configuration OK (offline)');
  const fingerprintRun=spawnSync(process.execPath,['v4/runtime-config.js','--fingerprint'],{env:production,encoding:'utf8'});
  assert.equal(fingerprintRun.status,0); assert.equal(fingerprintRun.stdout.trim(),prod.PRODUCTION_APPROVED_SHA256);
  const bad=spawnSync(process.execPath,['server.js'],{env:{...prod,SUPABASE_SECRET_KEY:'sb_secret_'+'q'.repeat(30)},encoding:'utf8',timeout:3000});
  assert.equal(bad.status,1); assert.match(bad.stderr,/PRODUCTION_APPROVED_SHA256/);
  assert.ok(!bad.stderr.includes('sb_secret_'));
});
