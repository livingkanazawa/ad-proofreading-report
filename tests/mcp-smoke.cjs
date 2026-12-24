'use strict';
const assert = require('node:assert/strict');
const Module = require('node:module');
const fs = require('node:fs');
const vm = require('node:vm');
const jose = require('jose');
const originalLoad = Module._load;
// Exercise the same HTTP and MCP stack in two isolated subprocesses.
const { spawnSync } = require('node:child_process');
const mode = process.argv[2];
if (!mode) {
  for (const envMode of ['staging','production']) {
    const child = spawnSync(process.execPath,[__filename,envMode],{
      stdio:'inherit', env:{PATH:process.env.PATH || '', NODE_ENV:'test'}, timeout:30000
    });
    if (child.status !== 0) process.exit(child.status || 1);
  }
  process.exit(0);
}
assert.ok(['staging','production'].includes(mode));
const stagingFixture = require('../test/fixtures/staging.cjs');
const productionFixture = require('../test/fixtures/production.cjs');
const fixture = mode === 'production' ? productionFixture : stagingFixture;
const other = mode === 'production' ? stagingFixture : productionFixture;
const {fingerprint} = require('../v4/staging');
const {productionFingerprint} = require('../v4/runtime-config');
const user = fixture.MCP_ALLOWED_USER_ID;
const base = fixture.MCP_BASE_URL;
const issuer = fixture.SUPABASE_URL + '/auth/v1';
let storageCalls = 0;
const originalFetch = global.fetch;
const records = new Map();
async function run() {
  const { publicKey, privateKey } = await jose.generateKeyPair('ES256');
  const jwk = await jose.exportJWK(publicKey); jwk.kid = 'test-key'; jwk.alg = 'ES256';
  const localJwks = jose.createLocalJWKSet({ keys: [jwk] });
  Module._load = function (name, ...args) { if (name === 'jose') return { ...jose, createRemoteJWKSet: url => {
    assert.equal(url.href, issuer+'/.well-known/jwks.json');
    return localJwks;
  } }; return originalLoad.call(this, name, ...args); };
  Object.assign(process.env,fixture,mode === 'production'
    ? {PRODUCTION_APPROVED_SHA256:productionFingerprint(fixture)}
    : {STAGING_APPROVED_SHA256:fingerprint(fixture),RENDER_EXTERNAL_URL:base});
  global.fetch = async (url, options) => {
    if (String(url) === fixture.SUPABASE_URL+'/auth/v1/user') {
      assert.equal(options.redirect,'error');
      assert.equal(options.headers.apikey,fixture.SUPABASE_PUBLISHABLE_KEY);
      const token = options.headers.Authorization;
      if (token === 'Bearer viewer.test.token') return Response.json({id:user});
      if (token === 'Bearer other.test.token') return Response.json({id:'another-user'});
      return new Response('',{status:401});
    }
    if (String(url).startsWith(fixture.SUPABASE_URL+'/rest/v1/reports')) {
      storageCalls++;
      assert.equal(options.redirect,'error');
      assert.equal(options.headers.apikey,fixture.SUPABASE_SECRET_KEY);
      if (options.method === 'POST') { const entry = JSON.parse(options.body); records.set(entry.id, entry.report); return new Response('  \n', { status: 201 }); }
      const id = new URL(url).searchParams.get('id').slice(3);
      return Response.json(records.has(id) ? [{ report: records.get(id) }] : []);
    }
    assert.equal(new URL(url).hostname,'127.0.0.1');
    return originalFetch(url, options);
  };
  const app = require('../server');
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  try {
    let r = await fetch(endpoint + '/login'); assert.equal(r.status, 200); assert.match(await r.text(), /ログイン/);
    r = await fetch(endpoint + '/oauth/consent?authorization_id=abc'); assert.equal(r.status, 200);
    r = await fetch(endpoint + '/vendor/supabase.js'); assert.equal(r.status, 200);
    const bundle = await r.text(); assert(bundle.length > 10000);
    const browser = { console, URL, URLSearchParams, Headers, Request, Response, fetch: originalFetch, TextEncoder, TextDecoder, setTimeout, clearTimeout, setInterval, clearInterval, crypto: require('node:crypto').webcrypto };
    browser.window = browser; browser.self = browser;
    vm.runInNewContext(bundle, browser, { timeout: 5000 });
    assert.equal(typeof browser.supabase?.createClient, 'function');
    r = await fetch(endpoint + '/auth-config'); const config=await r.json(); assert.deepEqual(config,{url:fixture.SUPABASE_URL,publishableKey:fixture.SUPABASE_PUBLISHABLE_KEY}); assert(!JSON.stringify(config).includes(fixture.SUPABASE_SECRET_KEY));
    r = await fetch(endpoint + '/.well-known/oauth-protected-resource'); assert.deepEqual(await r.json(), {resource:base+'/mcp', authorization_servers:[issuer], bearer_methods_supported:['header']});
    r = await fetch(endpoint + '/mcp', { method:'POST' }); assert.equal(r.status, 401); assert.match(r.headers.get('www-authenticate'), /resource_metadata/); assert.match(r.headers.get('www-authenticate'), /error_description/);
    const anonCall = body => fetch(endpoint+'/mcp',{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream'},body:JSON.stringify(body)});
    r=await anonCall({jsonrpc:'2.0',id:1,method:'tools/list'}); assert.equal(r.status,200); let anon=await r.json(); assert.equal(anon.result.tools[0]._meta.securitySchemes[0].type,'oauth2');
    r=await anonCall({jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'create_proofreading_report',arguments:{items:[]}}}); assert.equal(r.status,200); anon=await r.json(); assert.equal(anon.result.isError,true); assert.match(anon.result._meta['mcp/www_authenticate'][0],/error=\"invalid_token\"/); assert.match(anon.result._meta['mcp/www_authenticate'][0],/error_description=/); assert.equal(records.size,0);
    const token = async (opts={}) => new jose.SignJWT({ client_id: Object.hasOwn(opts,'client') ? opts.client : fixture.MCP_ALLOWED_CLIENT_ID }).setProtectedHeader({ alg:'ES256', kid:'test-key' }).setIssuer(opts.issuer || issuer).setAudience(opts.aud || base+'/mcp').setSubject(opts.sub || user).setIssuedAt().setExpirationTime(opts.exp || '5m').sign(privateKey);
    const call = (tokenValue, body) => fetch(endpoint+'/mcp',{method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream',authorization:`Bearer ${tokenValue}`},body:JSON.stringify(body)});
    r=await call(await token({aud:'bad'}),{jsonrpc:'2.0',id:1,method:'tools/list'}); assert.equal(r.status,401);
    r=await call(await token({exp:'-1s'}),{jsonrpc:'2.0',id:1,method:'tools/list'}); assert.equal(r.status,401);
    r=await call(await token({sub:'wrong'}),{jsonrpc:'2.0',id:1,method:'tools/list'}); assert.equal(r.status,401);
    const good=await token(); const parts=good.split('.'); const forged=parts[0]+'.'+parts[1]+'.'+(parts[2][0]==='A'?'B':'A')+parts[2].slice(1); r=await call(forged,{jsonrpc:'2.0',id:1,method:'tools/list'}); assert.equal(r.status,401); r=await call(good,{jsonrpc:'2.0',id:1,method:'tools/list'}); assert.equal(r.status,200); let body=await r.json(); assert.equal(body.result.tools[0].name,'create_proofreading_report'); assert.equal(body.result.tools[0]._meta.securitySchemes[0].type,'oauth2');
    const tool = body.result.tools.find(t=>t.name==='proofread_advertisement_v4');
    assert.equal(tool.annotations.readOnlyHint,true);
    const review = {jsonrpc:'2.0',id:10,method:'tools/call',params:{name:tool.name,arguments:require('../test/fixtures/review.json')}};
    const prepare = { ...review, params:{name:'prepare_ad_transcription_v4',arguments:require('../test/fixtures/transcription.json')} };
    const discover = {...prepare,params:{...prepare.params,name:'research_advertisement_v4'}};
    const badAlgorithm = await new jose.SignJWT({client_id:fixture.MCP_ALLOWED_CLIENT_ID})
      .setProtectedHeader({alg:'HS256'}).setIssuer(issuer).setAudience(base+'/mcp').setSubject(user)
      .setExpirationTime('5m').sign(new Uint8Array(32));
    const noExpiry = await new jose.SignJWT({client_id:fixture.MCP_ALLOWED_CLIENT_ID})
      .setProtectedHeader({alg:'ES256',kid:'test-key'}).setIssuer(issuer).setAudience(base+'/mcp')
      .setSubject(user).sign(privateKey);
    const badTokens = ['malformed', forged, badAlgorithm, noExpiry];
    for (const options of [{issuer:'https://wrong.invalid/auth/v1'}, {aud:'wrong'}, {sub:'wrong'},
      {client:'wrong'}, {client:undefined}, {client:''}, {exp:'-1s'}]) badTokens.push(await token(options));
    for (const invalidToken of badTokens) {
      for (const params of [review.params, prepare.params, discover.params, {name:'create_proofreading_report',arguments:{items:[]}}]) {
        const rejected = await call(invalidToken,{...review,params});
        assert.equal(rejected.status,401);
        assert.match(rejected.headers.get('www-authenticate'),/invalid_token/);
      }
    }
    // A token from the other environment is refused even with the same mock
    // signing key. Verify each claim separately as well as the combined token.
    for (const opts of [
      {issuer:other.SUPABASE_URL+'/auth/v1'},
      {aud:other.MCP_BASE_URL+'/mcp'},
      {sub:other.MCP_ALLOWED_USER_ID},
      {client:other.MCP_ALLOWED_CLIENT_ID},
      {issuer:other.SUPABASE_URL+'/auth/v1',aud:other.MCP_BASE_URL+'/mcp',
        sub:other.MCP_ALLOWED_USER_ID,client:other.MCP_ALLOWED_CLIENT_ID}
    ]) {
      const foreign=await call(await token(opts),review);
      assert.equal(foreign.status,401);
    }
    const denied = await (await anonCall(review)).json();
    assert.equal(denied.result.isError,true);
    assert.ok(denied.result._meta['mcp/www_authenticate']);
    const run = async payload => (await (await call(good,payload)).json()).result;
    assert.equal((await (await anonCall(prepare)).json()).result.isError,true);
    assert.equal((await (await anonCall(discover)).json()).result.isError,true);
    const research = (await run(discover)).structuredContent;
    assert.equal(research.discovery[0].state,'disabled');
    assert.equal(research.report.verificationChecks.length,15);
    assert.equal(research.report.audit_v4.complete,false);
    assert.equal(storageCalls,0);
    const draft = (await run(prepare)).structuredContent;
    assert.equal(draft.slots.length,3);
    assert.ok(draft.slots.every(s => s.review === 'candidate' && s.extraction_confidence === null));
    assert.ok(draft.slots[1].flags.includes('page_only_location'));
    assert.ok(draft.slots[2].flags.includes('unreadable'));
    const inspect = async args => (await run({...review,params:{name:review.params.name,arguments:args}})).structuredContent;
    const pending = await inspect(draft);
    assert.equal(pending.reviewRequired.length,3);
    assert.equal(pending.report.verificationChecks.length,15);
    draft.slots[0].review='approved';
    draft.facts.push({...review.params.arguments.facts[0],slot_id:draft.slots[0].slot_id});
    const compared = await inspect(draft);
    assert.equal(compared.report.items[0].suggestion,'髙橋');
    assert.equal(compared.manifest_verified,false);
    for (const patch of [{synthetic:false},{url:'https://example.invalid/ad.pdf'},
      {pages:[prepare.params.arguments.pages[0],prepare.params.arguments.pages[0]]}]) {
      const args = {...prepare.params.arguments,...patch};
      assert.equal((await run({...prepare,params:{...prepare.params,arguments:args}})).isError,true);
    }
    const output = await run(review);
    assert.ok(output.structuredContent,JSON.stringify(output.content));
    assert.deepEqual(await run(review),output);
    const invalid = structuredClone(review);
    invalid.params.arguments.facts[0].slot_id = 'unknown';
    assert.equal((await run(invalid)).isError,true);
    const oversized = structuredClone(review);
    oversized.params.arguments.slots = Array.from({length:40}, (_, i) => ({
      ...review.params.arguments.slots[0], slot_id:'S'+i, original_text:'x'.repeat(15000)
    }));
    oversized.params.arguments.facts = [];
    oversized.params.arguments.edits = [];
    assert.match((await run(oversized)).content[0].text,/payload_limit/);
    assert.equal(records.size,0);
    assert.equal(storageCalls,0);
    const report = output.structuredContent.report;
    const saved = await run({...review,params:{name:'create_proofreading_report',arguments:report}});
    assert.equal(saved.structuredContent.readback,'verified');
    assert.deepEqual(records.get(saved.structuredContent.id),report);
    assert.equal(records.size,1);
    assert.equal(storageCalls,2);
    r=await call(good,{jsonrpc:'2.0',id:2,method:'tools/call',params:{name:'create_proofreading_report',arguments:{items:[],projectName:'test'}}}); assert.equal(r.status,200); body=await r.json(); assert.equal(body.result.structuredContent.reportUrl,base+'/reports/'+body.result.structuredContent.id);
    assert.equal(body.result.structuredContent.readback,'verified');
    const reportPath=endpoint+'/api/reports/'+body.result.structuredContent.id;
    const callsBefore=storageCalls;
    r=await fetch(reportPath); assert.equal(r.status,401);
    r=await fetch(reportPath,{headers:{authorization:'Bearer '+fixture.REPORT_API_KEY}}); assert.equal(r.status,401);
    r=await fetch(reportPath,{headers:{authorization:'Bearer other.test.token'}}); assert.equal(r.status,403);
    r=await fetch(reportPath,{headers:{authorization:'Bearer expired.test.token'}}); assert.equal(r.status,401);
    assert.equal(storageCalls,callsBefore);
    r=await fetch(reportPath,{headers:{authorization:'Bearer viewer.test.token'}}); assert.equal(r.status,200);
    assert.equal(r.headers.get('cache-control'),'no-store');
    assert.equal((await r.json()).projectName,'test');
    r=await fetch(endpoint+'/reports/'+body.result.structuredContent.id);
    assert.match(await r.text(),/vendor\/supabase\.js/);
    r=await fetch(endpoint+'/api/reports',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+fixture.REPORT_API_KEY},body:JSON.stringify({items:[]})}); assert.equal(r.status,201);
    // Simulate an existing company report written by the old application.
    // Its legacy payload must be readable byte-for-value without a migration,
    // audit rewriting, duplicate insert or change to the report ID.
    const legacyId='22222222-3333-4444-8555-666666666666';
    const legacy={projectName:'Synthetic old report',items:[{category:'表記',problem:'確認'}],finalVerdict:'掲載可'};
    records.set(legacyId,structuredClone(legacy)); // test-only setup
    const legacyPath=endpoint+'/api/reports/'+legacyId;
    const count=records.size;
    r=await fetch(legacyPath); assert.equal(r.status,401);
    r=await fetch(legacyPath,{headers:{authorization:'Bearer viewer.test.token'}});
    assert.equal(r.status,200); assert.deepEqual(await r.json(),legacy);
    assert.deepEqual(records.get(legacyId),legacy); assert.equal(records.size,count);
    console.log('OK ('+mode+'): MCP, JWT isolation, REST save/get, legacy read, auth routes');
  } finally { server.close(); }
  const script=fs.readFileSync('public/auth.js','utf8'); const elements={}; const element=id=>elements[id] ||= {hidden:true,textContent:'',addEventListener(){}}; let redirected='';
  const ctx={document:{getElementById:element},location:{pathname:'/oauth/consent',search:'?authorization_id=sample-123',replace:x=>{redirected=x}},URLSearchParams,fetch:async()=>({ok:true,json:async()=>({url:fixture.SUPABASE_URL,publishableKey:fixture.SUPABASE_PUBLISHABLE_KEY})}),window:{supabase:{createClient:()=>({auth:{getSession:async()=>({data:{session:null}})}})}}};
  vm.runInNewContext(script,ctx); await new Promise(resolve=>setTimeout(resolve,20)); assert.equal(redirected,'/login?authorization_id=sample-123');
  console.log('OK: consent ID preserved on unauthenticated redirect');
  // The only permitted report return target is a local UUID.
  const reportId='11111111-2222-4333-8444-555555555555';
  for (const [query, expected] of [['?report='+reportId,'/reports/'+reportId],['?report=https://evil.invalid','']]) {
    const fields={}; let assigned='';
    const e=id=>fields[id] ||= {hidden:true,textContent:'',value:'',addEventListener(_,cb){this.submit=cb;}};
    const loginCtx={...ctx,document:{getElementById:e},
      location:{pathname:'/login',search:query,assign:x=>{assigned=x}},
      window:{supabase:{createClient:()=>({auth:{signInWithPassword:async()=>({error:null})}})}}};
    vm.runInNewContext(script,loginCtx); await new Promise(resolve=>setImmediate(resolve));
    if(fields['login-form']?.submit) await fields['login-form'].submit({preventDefault(){}});
    assert.equal(assigned,expected);
  }
  console.log('OK: report login return target restricted to a local UUID');
}
run().catch(e=>{console.error(e); process.exitCode=1;});
