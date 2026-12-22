'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createReportReadGuard } = require('../v4/report-access');
const fixture = require('./fixtures/staging.cjs');

async function request(authorization, userResponse, config = fixture) {
  const calls = [];
  const headers = {};
  const res = {
    statusCode: 200,
    set(name, value) { headers[name] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
  let nextCalls = 0;
  await createReportReadGuard(config, async (url, options) => {
    calls.push({url, options});
    if (userResponse instanceof Error) throw userResponse;
    return userResponse;
  })({get: () => authorization}, res, () => { nextCalls++; });
  return {res, calls, nextCalls, headers};
}
test('anonymous, report API key and malformed JWT are denied before storage or Auth', async () => {
  for (const value of ['', 'Bearer ' + fixture.REPORT_API_KEY,
    'Bearer ' + fixture.SUPABASE_SECRET_KEY, 'Bearer invalid', 'Bearer x.y.z\n', 'Bearer x.y.' + 'z'.repeat(17000)]) {
    const r = await request(value);
    assert.equal(r.res.statusCode,401); assert.equal(r.nextCalls,0); assert.equal(r.calls.length,0);
    assert.equal(r.headers['Cache-Control'],'no-store');
  }
});
test('only Auth-verified configured user can access report data', async () => {
  const r = await request('Bearer jwt.payload.signature',Response.json({id:fixture.MCP_ALLOWED_USER_ID}));
  assert.equal(r.nextCalls,1); assert.equal(r.calls.length,1);
  const {url,options} = r.calls[0];
  assert.equal(url,fixture.SUPABASE_URL+'/auth/v1/user');
  assert.equal(options.headers.apikey,fixture.SUPABASE_PUBLISHABLE_KEY);
  assert.equal(options.headers.Authorization,'Bearer jwt.payload.signature');
  assert.equal(options.redirect,'error');
  assert.equal(options.cache,'no-store');
  assert(!JSON.stringify(options).includes(fixture.SUPABASE_SECRET_KEY));
  for (const user of [{id:'other'}, {id:fixture.MCP_ALLOWED_USER_ID,is_anonymous:true},
    {user_metadata:{id:fixture.MCP_ALLOWED_USER_ID}},null]) {
    const reject = await request('Bearer jwt.payload.signature',Response.json(user));
    assert.equal(reject.res.statusCode,403); assert.equal(reject.nextCalls,0);
  }
});
test('expired tokens, unavailable Auth, or missing configuration fail closed', async () => {
  for (const status of [400,401,403,429,500]) {
    const r=await request('Bearer jwt.payload.signature',new Response('',{status}));
    assert.equal(r.res.statusCode,status < 429 ? 401 : 503); assert.equal(r.nextCalls,0);
  }
  for (const response of [new Error('network'),new Response('not JSON')]) {
    const r=await request('Bearer jwt.payload.signature',response);
    assert.equal(r.res.statusCode,503); assert.equal(r.nextCalls,0);
  }
  const r=await request('Bearer jwt.payload.signature',null,{});
  assert.equal(r.res.statusCode,503); assert.equal(r.calls.length,0); assert.equal(r.nextCalls,0);
});
