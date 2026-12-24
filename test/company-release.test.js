'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {config,preflight,classifyTools}=require('../tools/check-company-release.cjs');
const prod='https://company.onrender.com', stage='https://company-staging.onrender.com';
const prodDb='https://pppppppppppppppppppp.supabase.co', stageDb='https://ssssssssssssssssssss.supabase.co';
const spec=config(prod,prodDb,stage,stageDb,'before');
const v4list = () => ({id:1,result:{tools:[
  ['create_proofreading_report',{publication_date:{},advertiserManifest:{},verificationChecks:{}}],
  ['prepare_ad_transcription_v4',{}],['research_advertisement_v4',{}],
  ['proofread_advertisement_v4',{publication_date:{},slots:{items:{properties:{field_targets:{}}}},
    facts:{items:{properties:{field:{enum:['phone','fax','url']},target_id:{},official_timeline:{},publication_search_log:{}}}}}]
].map(([name,properties])=>({name,inputSchema:{properties},annotations:{readOnlyHint:name!=='create_proofreading_report'},_meta:{securitySchemes:[{type:'oauth2'}]}}))}});
const legacy=()=>({id:1,result:{tools:[{name:'create_proofreading_report'}]}});
function mock({sameDb=false,wrongDb=false,oldStaging=false,newProduction=false,metadataWrong=false,extraAuth=false}={}) {
 const calls=[];
 return {calls,fetcher:async(url,opt)=>{
   const u=new URL(url); calls.push({url,opt});
   assert.equal(opt.redirect,'error'); assert.ok(!opt.headers.Authorization);
   assert.ok([prod,stage].includes(u.origin));
   const isStage=u.origin===stage;
   const db=isStage?stageDb:sameDb?stageDb:wrongDb?'https://qqqqqqqqqqqqqqqqqqqq.supabase.co':prodDb;
   if(u.pathname==='/auth-config') return Response.json({url:db,publishableKey:'sb_publishable_'+'x'.repeat(32),...(extraAuth?{bad:'never-output-this'}:{})});
   if(u.pathname==='/.well-known/oauth-protected-resource/mcp') return Response.json({resource:u.origin+'/mcp',authorization_servers:[metadataWrong?stageDb+'/auth/v1':db+'/auth/v1'],bearer_methods_supported:['header']});
   assert.equal(u.pathname,'/mcp'); assert.equal(opt.method,'POST'); assert.deepEqual(JSON.parse(opt.body),{jsonrpc:'2.0',id:1,method:'tools/list'});
   const result=isStage?(oldStaging?legacy():v4list()):(newProduction?v4list():legacy());
   return Response.json(result);
 }};
}
test('preflight confirms distinct live public metadata and expected tools only; never authorizes release',async()=>{
 const m=mock(); const r=await preflight(spec,m.fetcher);
 assert.equal(r.public_checks_pass,true); assert.equal(r.production.tools.state,'legacy');
 assert.equal(r.staging.tools.state,'v4_current'); assert.equal(m.calls.length,6);
 assert.equal(r.release_authorized,false); assert.equal(r.management_review_required,true);
 assert.ok(!JSON.stringify(r).includes('sb_publishable_'));
});
test('wrong actual project, shared project, stale schema, unexpected auth data or issuer prevent public preflight pass',async()=>{
 for(const patch of [{sameDb:true},{wrongDb:true},{oldStaging:true},{metadataWrong:true},{extraAuth:true}]){
   const m=mock(patch); const r=await preflight(spec,m.fetcher);
   assert.equal(r.public_checks_pass,false,JSON.stringify(patch));
   assert.ok(!JSON.stringify(r).includes('never-output-this'));
 }
 const old=await preflight({...spec,phase:'after'},mock().fetcher);assert.equal(old.public_checks_pass,false);
 const updated=await preflight({...spec,phase:'after'},mock({newProduction:true}).fetcher);assert.equal(updated.public_checks_pass,true);
});
test('tool schema must expose publication date, target, contact and timeline plus OAuth and annotations',()=>{
 for(const change of [
  t=>delete t.inputSchema.properties.publication_date,
  t=>delete t.inputSchema.properties.facts.items.properties.official_timeline,
  t=>t.inputSchema.properties.facts.items.properties.field.enum=['phone'],
  t=>delete t.inputSchema.properties.slots.items.properties.field_targets,
  t=>delete t._meta,
  t=>t.annotations.readOnlyHint=false]){
    const data=v4list(); change(data.result.tools.find(t=>t.name==='proofread_advertisement_v4'));
    assert.equal(classifyTools(data).state,'v4_incomplete_schema');
 }
 const paginated=v4list();paginated.result.nextCursor='next';assert.equal(classifyTools(paginated).state,'invalid_tool_list');
});
test('nonapproved host formats, malformed URL, staging host confusion or shared expected DB never initiate requests',async()=>{
 for(const patch of [{prod:'https://example.org'},{prod:prod+'/mcp'},{prod:stage},{stage:prod},{stageDb:prodDb},{phase:'unknown'}]){
   let calls=0;await assert.rejects(preflight({...spec,...patch},async()=>{calls++;throw Error('bad');}));assert.equal(calls,0);
 }
 const r=await preflight(spec,async()=>{throw Error('sensitive error');});
 assert.equal(r.public_checks_pass,false);assert.ok(!JSON.stringify(r).includes('sensitive error'));
});
