'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {validDay,japanDay,claimMentionsDay,resolvePublication}=require('../v4/publication');
const {currentSource,auditCoverage}=require('../v4/coverage-audit');
const reviewedAt='2026-12-22T14:00:00+09:00';
const source=(claim,checked_at=reviewedAt,url='https://example.invalid/news')=>({claim,checked_at,url});
const old={value:'青木一郎',effective_from:null,sources:[source('代表取締役 青木一郎',reviewedAt,'https://example.invalid/profile')]};
const next={value:'青木二郎',effective_from:'2027-01-01',announced_on:'2026-12-20',
  sources:[source('2026年12月20日発表　令和9年1月1日付 代表取締役 青木二郎')]};
const pick=(date,entries=[old,next])=>resolvePublication({official_timeline:entries},reviewedAt,date,currentSource);
const logs=[
  {query:'見本社 人事異動 2027年',scope:'official_announcements',url:'https://example.invalid/news',checked_at:reviewedAt,result:'no_announced_change',outcome:'人事異動の公表なし'},
  {query:'見本社 会社概要 代表者',scope:'official_profile_or_offices',url:'https://example.invalid/company',checked_at:reviewedAt,result:'no_announced_change',outcome:'代表者変更予定の記載なし'}
];

test('publication day is Japan local calendar day and exact dates are not confused',()=>{
  assert.equal(japanDay('2026-12-31T15:00:00Z'),'2027-01-01');
  assert.equal(validDay('2027-02-29'),false);
  assert.equal(validDay('2028-02-29'),true);
  assert.equal(claimMentionsDay('令和９年１月１日付','2027-01-01'),true);
  assert.equal(claimMentionsDay('令和9年1月10日付','2027-01-01'),false);
  assert.equal(claimMentionsDay('2027/01/01 就任','2027-01-01'),true);
  assert.equal(claimMentionsDay('2027-01-10','2027-01-01'),false);
});
test('select incumbent before publication date transition and successor from effective day',()=>{
  assert.equal(pick('2026-12-31').official_value,old.value);
  assert.equal(pick('2027-01-01').official_value,next.value);
  assert.equal(pick('2027-01-02',[next,old]).official_value,next.value);
  assert.equal(pick('2027-01-01').effective_from,'2027-01-01');
  assert.equal(pick('2026-12-31',[next]).code,'timeline_no_active_value');
  assert.equal(pick('2026-12-21').code,'timeline_no_active_value');
});
test('mismatched effective dates, stale citations and contradictory profiles are incomplete',()=>{
  const wrong={...next,sources:[source('2026年12月20日発表 2027年1月10日付 青木二郎')]};
  assert.equal(pick('2027-01-01',[old,wrong]).code,'timeline_evidence_missing');
  assert.equal(pick('2027-01-01',[old,{...next,announced_on:'2026-12-23',sources:[source('2026年12月23日発表 2027年1月1日 青木二郎')]}]).code,'timeline_evidence_missing');
  assert.equal(pick('2027-01-01',[old,{...next,sources:[source(next.sources[0].claim,'2026-10-01')]}]).code,'timeline_evidence_missing');
  assert.equal(pick('2027-01-01',[next,{...next,value:'青木三郎',sources:[source('2026年12月20日 2027年1月1日 青木三郎')]}]).code,'timeline_conflict');
  const older={value:'青木二郎',effective_from:'2025-04-01',sources:[source('2025年4月1日 青木二郎 就任')]};
  assert.equal(pick('2027-01-01',[old,older,next]).code,'timeline_conflict');
});
test('future snapshot comparison needs independent documented change searches; historical comparisons need dates',()=>{
  const v={official_value:old.value,sources:old.sources};
  const plan=record=>resolvePublication(record,reviewedAt,'2027-01-01',currentSource);
  assert.equal(plan(v).code,'publication_date_unconfirmed');
  const basis={...v,publication_basis:'no_announced_change',publication_search_log:logs};
  assert.equal(plan(basis).basis,'no_announced_change');
  for(const log of [[logs[0]], [logs[0],{...logs[1],url:logs[0].url}], [logs[0],{...logs[1],scope:'official_announcements'}], [logs[0],{...logs[1],result:'change_found'}], [logs[0],{...logs[1],checked_at:'2026-10-01'}]]) {
    assert.equal(plan({...basis,publication_search_log:log}).code,'publication_date_unconfirmed');
  }
  assert.equal(resolvePublication(basis,reviewedAt,'2026-12-21',currentSource).code,'publication_date_unconfirmed');
});
test('report saving independently checks timeline and chosen sources against publication date',()=>{
  const s={slot_id:'A',advertiser:'見本',original_text:'代表取締役 青木一郎',applicable_fields:['representative']};
  const c={slot_id:'A',field:'representative',status:'discrepancy',printed_value:old.value,official_value:next.value,
    official_timeline:[old,next],sources:next.sources,time_basis:'official_timeline',comparison_date:'2027-01-01',effective_from:'2027-01-01'};
  const audit=auditCoverage([s],[c],reviewedAt,'2027-01-01');
  // The printed title is independently applicable even in a name-only manifest.
  assert.equal(audit.complete,false);
  assert.ok(audit.pending.some(x=>x.key==='A:title'));
  assert.equal(audit.coverage.compared_fields,1);
  const title={...c,field:'title',status:'verified',printed_value:'代表取締役',official_value:'代表取締役',
    official_timeline:[{...old,value:'代表取締役'},{...next,value:'代表取締役'}]};
  const full=auditCoverage([s],[c,title],reviewedAt,'2027-01-01');
  assert.equal(full.complete,true);
  assert.equal(full.coverage.compared_fields,2);
  for(const change of [
    {official_value:old.value,status:'verified',sources:old.sources},
    {sources:old.sources},
    {effective_from:'2026-12-31'},
    {comparison_date:'2026-12-31'},
  ]) {
    const result=auditCoverage([s],[{...c,...change}],reviewedAt,'2027-01-01');
    assert.ok(result.errors.some(x=>x.code==='timeline_selection_mismatch'));
    assert.equal(result.coverage.compared_fields,0);
  }
  const {official_timeline,...omitted}=c;
  assert.ok(auditCoverage([s],[omitted],reviewedAt,'2027-01-01').errors.some(x=>x.code==='publication_date_unconfirmed'));
  assert.ok(auditCoverage([s],[c],reviewedAt,'2027-02-29').errors.some(x=>x.code==='invalid_publication_date'));
});
