'use strict';
// Read-only deployment preflight: never logs secrets, opens report data,
// sends credentials, calls a tool, or changes infrastructure.
const EXPECTED_TOOLS = [
  'create_proofreading_report','prepare_ad_transcription_v4',
  'proofread_advertisement_v4','research_advertisement_v4'
];
const limit = 1024 * 1024;
function validHost(value) {
  return typeof value === 'string' && /^https:\/\/[a-z0-9-]+\.onrender\.com$/.test(value);
}
function validProject(value) {
  return typeof value === 'string' && /^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(value);
}
function config(prod, prodDb, stage, stageDb, phase) {
  if (!validHost(prod) || !validHost(stage) || !validProject(prodDb) || !validProject(stageDb)
    || !/(?:^|-)staging(?:-|\.)/.test(stage.slice(8)) || /(?:^|-)staging(?:-|\.)/.test(prod.slice(8))
    || prod === stage || prodDb === stageDb || !['before','after'].includes(phase))
    throw Error('invalid_or_unseparated_endpoints');
  return {prod,prodDb,stage,stageDb,phase};
}
async function boundedJson(fetcher, url, options={}) {
  let response;
  try {
    response = await fetcher(url, {
      ...options, redirect:'error', signal:AbortSignal.timeout(20000),
      headers:{Accept:'application/json, text/event-stream', ...(options.headers || {})}
    });
  } catch { return {error:'request_failed'}; }
  if (!response.ok) return {error:'http_'+response.status};
  if (!(response.headers.get('content-type') || '').toLowerCase().includes('application/json'))
    return {error:'unexpected_content_type'};
  if (!response.body) return {error:'empty_body'};
  const reader=response.body.getReader(), chunks=[];
  let size=0;
  try {
    while (true) {
      const {done,value}=await reader.read();
      if(done) break;
      size+=value.length;
      if(size>limit) { await reader.cancel(); return {error:'response_too_large'}; }
      chunks.push(Buffer.from(value));
    }
    return {value:JSON.parse(Buffer.concat(chunks).toString('utf8'))};
  } catch {return {error:'invalid_response'};}
}
function classifyTools(data) {
  const tools=data?.result?.tools;
  // Only tool names and presence of known schema fields are exposed.
  if(data?.id!==1 || !Array.isArray(tools) || data.result.nextCursor ||
    tools.some(t=>!t || typeof t.name!=='string') ||
    new Set(tools.map(t=>t.name)).size!==tools.length) return {state:'invalid_tool_list'};
  const names=tools.map(t=>t.name);
  if(names.length===1 && names[0]==='create_proofreading_report') return {state:'legacy',names:EXPECTED_TOOLS.filter(n=>names.includes(n))};
  if(names.length!==EXPECTED_TOOLS.length || EXPECTED_TOOLS.some(n=>!names.includes(n)))
    return {state:'unexpected_tool_set',names:EXPECTED_TOOLS.filter(n=>names.includes(n))};
  const proof=tools.find(t=>t.name==='proofread_advertisement_v4')?.inputSchema?.properties;
  const store=tools.find(t=>t.name==='create_proofreading_report')?.inputSchema?.properties;
  const facts=proof?.facts?.items?.properties;
  const fields=facts?.field?.enum;
  const schema={
    publication_date:!!proof?.publication_date && !!store?.publication_date,
    contact_fields:Array.isArray(fields) && ['fax','url','phone'].every(v=>fields.includes(v)),
    role_and_office_targets:!!proof?.slots?.items?.properties?.field_targets && !!facts?.target_id,
    official_timeline:!!facts?.official_timeline && !!facts?.publication_search_log,
    save_audit:!!store?.advertiserManifest && !!store?.verificationChecks
  };
  const auth=tools.every(t=>Array.isArray(t._meta?.securitySchemes) &&
    t._meta.securitySchemes.some(x=>x?.type==='oauth2') &&
    t.annotations?.readOnlyHint === (t.name!=='create_proofreading_report'));
  return {state:auth && Object.values(schema).every(Boolean)?'v4_current':'v4_incomplete_schema',names:EXPECTED_TOOLS,schema,auth};
}
async function inspect(fetcher, base, expectedDb) {
  const responses=await Promise.all([
    boundedJson(fetcher,base+'/auth-config'),
    boundedJson(fetcher,base+'/.well-known/oauth-protected-resource/mcp'),
    boundedJson(fetcher,base+'/mcp',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})
    })
  ]);
  const [auth,meta,tools]=responses;
  const authOk = !auth.error && validProject(auth.value?.url) && auth.value.url===expectedDb &&
    typeof auth.value.publishableKey==='string' && /^sb_publishable_[A-Za-z0-9_-]{20,}$/.test(auth.value.publishableKey) &&
    Object.keys(auth.value).every(k=>['url','publishableKey'].includes(k));
  const metaOk = !meta.error && meta.value?.resource===base+'/mcp' &&
    Array.isArray(meta.value.authorization_servers) && meta.value.authorization_servers.length===1 &&
    meta.value.authorization_servers[0]===expectedDb+'/auth/v1' &&
    Array.isArray(meta.value.bearer_methods_supported) && meta.value.bearer_methods_supported.includes('header');
  return {base,expectedDb,
    observedDb:validProject(auth.value?.url)?auth.value.url:null,
    auth:auth.error || (authOk?'match':'mismatch'),
    metadata:meta.error || (metaOk?'match':'mismatch'),
    tools:tools.error?{state:tools.error}:classifyTools(tools.value)};
}
async function preflight(settings, fetcher=fetch) {
  // Revalidate for callers using this module directly.
  const {prod,prodDb,stage,stageDb,phase}=config(settings.prod,settings.prodDb,settings.stage,settings.stageDb,settings.phase);
  const [production,staging]=await Promise.all([inspect(fetcher,prod,prodDb),inspect(fetcher,stage,stageDb)]);
  const baseOk = x => x.auth==='match' && x.metadata==='match';
  const expectedProdTools=phase==='before' ? ['legacy','v4_current'] : ['v4_current'];
  const checks={
    production_endpoint:baseOk(production),
    staging_endpoint:baseOk(staging),
    different_projects:!!production.observedDb && !!staging.observedDb && production.observedDb!==staging.observedDb,
    production_tool_schema:expectedProdTools.includes(production.tools.state),
    staging_tool_schema:staging.tools.state==='v4_current'
  };
  return {phase,public_checks_pass:Object.values(checks).every(Boolean),checks,production,staging,
    // Public metadata cannot prove DB ownership, backups, auth validity,
    // permissions, or connector schema refresh. Never authorize a deploy.
    release_authorized:false,management_review_required:true};
}
if(require.main===module) {
  (async()=>{
    try {
      if(process.argv.length!==7) throw Error('usage');
      const result=await preflight(config(...process.argv.slice(2)));
      console.log(JSON.stringify(result,null,2));
      process.exitCode=result.public_checks_pass?0:1;
    } catch {
      console.error('Usage: node tools/check-company-release.cjs PROD_ORIGIN PROD_DB_URL STAGE_ORIGIN STAGE_DB_URL before|after (approved public URLs only)');
      process.exitCode=2;
    }
  })();
}
module.exports={config,preflight,classifyTools};
