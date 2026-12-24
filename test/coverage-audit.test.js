'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { auditCoverage, attachCoverageAudit } = require('../v4/coverage-audit');
const slot = [{ slot_id: 'A', advertiser: 'Example', applicable_fields: ['company_name'] }];
const evidence = { url: 'https://example.org/about', checked_at: '2026-12-17', claim: 'Company is Example' };
test('legacy report remains saveable and is not claimed complete', () => {
 const result = attachCoverageAudit({ items: [] });
 assert.equal(result.audit_v4.status, 'not_provided');
 assert.deepEqual(result.items, []);
});
test('missing advertiser checks remain incomplete', () => {
 const result = auditCoverage(slot, []);
 assert.equal(result.complete, false);
 assert.equal(result.pending[0].key, 'A:company_name');
});
test('verified checks require claim-level evidence', () => {
 const result = auditCoverage(slot, [{ slot_id: 'A', field: 'company_name', status: 'verified' }]);
 assert.ok(result.errors.some(x => x.code === 'missing_evidence'));
});
test('valid evidence clears submitted-manifest checks without certifying PDF coverage', () => {
 const result = auditCoverage(slot, [{ slot_id: 'A', field: 'company_name', status: 'verified', sources: [evidence] }]);
 assert.equal(result.complete, true);
 assert.equal(result.manifest_independently_verified, false);
});
test('not_found requires two distinct documented searches', () => {
 const result = auditCoverage(slot, [{ slot_id: 'A', field: 'company_name', status: 'not_found', search_log: [{ query: 'Example', checked_at: '2026-12-17', outcome: 'no result' }] }]);
 assert.ok(result.errors.some(x => x.code === 'insufficient_search_log'));
});
test('duplicate checks are rejected', () => {
 const check = { slot_id: 'A', field: 'company_name', status: 'not_started' };
 assert.ok(auditCoverage(slot, [check, check]).errors.some(x => x.code === 'duplicate_check'));
});
test('empty manifest is never complete', () => assert.equal(auditCoverage([], []).complete, false));
test('missing applicable field reason is rejected', () => {
 const result = auditCoverage(slot, [{ slot_id: 'A', field: 'company_name', status: 'not_applicable' }]);
 assert.ok(result.errors.some(x => x.code === 'missing_not_applicable_reason'));
});

test('empty applicable fields cannot silently mark an advertiser complete', () => {
 const r = auditCoverage([{slot_id:'A',advertiser:'Example',applicable_fields:[]}],[]);
 assert.equal(r.complete,false);
 assert.ok(r.errors.some(x=>x.code==='invalid_applicable_fields'));
});
test('missing advertiser identity prevents false completion', () => {
 const r = auditCoverage([{slot_id:'A',applicable_fields:['company_name']}],[{slot_id:'A',field:'company_name',status:'verified',sources:[evidence]}]);
 assert.equal(r.complete,false);
 assert.ok(r.errors.some(x=>x.code==='missing_advertiser'));
});
test('checks outside declared applicable fields are rejected', () => {
 const r = auditCoverage(slot,[{slot_id:'A',field:'company_name',status:'verified',sources:[evidence]},{slot_id:'A',field:'address',status:'verified',sources:[evidence]}]);
 assert.ok(r.errors.some(x=>x.code==='check_outside_applicable_fields'));
});

test('accept timezone timestamps and reject invalid calendar dates and URLs', () => {
  const valid = source => auditCoverage(slot, [{slot_id:'A',field:'company_name',status:'verified',sources:[source]}]).complete;
  assert.ok(valid({...evidence, checked_at:'2026-04-01T09:30:00+09:00'}));
  assert.ok(!valid({...evidence, checked_at:'2026-02-29'}));
  assert.ok(!valid({...evidence, url:'https://example.org:bad'}));
});
test('unresolved statuses stay distinct', () => {
  for (const status of ['not_started','insufficient_evidence','unverifiable']) {
    const result = auditCoverage(slot, [{slot_id:'A',field:'company_name',status}]);
    assert.equal(result.pending[0].status,status);
    assert.equal(result.complete,false);
  }
});
test('searches require usable independent logs and retain unresolved result', () => {
  const audit = queries => auditCoverage(slot, [{slot_id:'A',field:'company_name',status:'not_found',
    search_log:queries.map(query=>({query, checked_at:'2026-01-01', outcome:'none'}))}]);
  assert.equal(audit([42,' ABC','ＡＢＣ',' ']).complete,false);
  assert.equal(audit(['abc','def']).unresolved[0].key,'A:company_name');
});
test('paired values cannot conceal discrepancies, including Japanese name variants', () => {
  const {compareField} = require('../v4/coverage-audit');
  assert.equal(compareField('phone','０３（１２３４）５６７８','03-1234-5678'),'verified');
  assert.equal(compareField('phone','---','-'),'unverifiable');
  assert.equal(compareField('representative','髙橋','高橋'),'discrepancy');
  const r = auditCoverage(slot,[{slot_id:'A',field:'company_name',status:'verified',sources:[evidence],
    printed_value:'株式会社例',official_value:'例株式会社'}]);
  assert.equal(r.errors[0].code,'comparison_conflict');
});

test('two unsuccessful searches never certify an advertiser as fully verified', () => {
 const result = auditCoverage(slot, [{
   slot_id:'A', field:'company_name', status:'not_found',
   search_log:[
     {query:'Example official site',checked_at:'2026-12-17',outcome:'no reliable source'},
     {query:'Example registry',checked_at:'2026-12-17',outcome:'no reliable source'}
   ]
 }]);
 assert.equal(result.errors.length,0);
 assert.equal(result.pending.length,0);
 assert.equal(result.unresolved.length,1);
 assert.equal(result.complete,false);
 assert.equal(result.status,'incomplete');
});

test('five field comparisons retain reasons and preserve variant characters', () => {
  const {FIELDS, explainComparison} = require('../v4/coverage-audit');
  const values = ['見本株式会社', '髙橋', '代表取締役', '見本市１丁目', '000-0000-0000'];
  const references = ['見本株式会社', '高橋', '代表取締役', '見本市1丁目', '00000000000'];
  const checks = FIELDS.map((field,i) => ({
    field, slot_id:'A', printed_value:values[i], official_value:references[i],
    sources:[{...evidence, claim:references[i]}],
    ...explainComparison(field,values[i],references[i])
  }));
  const result = auditCoverage([{slot_id:'A',advertiser:values[0]}],checks);
  assert.equal(result.comparisons.length,5);
  assert.equal(result.comparisons[1].status,'discrepancy');
  assert.match(result.comparisons[1].reason,/異体字/);
  assert.ok(result.comparisons.every(c => c.reason));
});

test('vertical Japanese phone numbers compare digit by digit, not by typography', () => {
  const {compareField} = require('../v4/coverage-audit');
  assert.equal(compareField('phone','電話（〇九九）一二三│四五六七番','099-123-4567'),'verified');
  assert.equal(compareField('phone','（〇九九）一二二│四五六七番','099-123-4567'),'discrepancy');
  assert.equal(compareField('phone','（〇九九）一二三│四五六八番','099-123-4567'),'discrepancy');
  assert.equal(compareField('phone','099-1O3-4567','099-103-4567'),'unverifiable');
  assert.equal(compareField('phone','099-123-4567 内線2','099-123-4567'),'unverifiable');
  assert.equal(compareField('phone','123','123'),'unverifiable');
});

test('address comparison preserves town characters, numbered components and building details', () => {
  const {compareField} = require('../v4/coverage-audit');
  assert.equal(compareField('address','見本市中央二丁目五番二三号 見本ビル','見本市中央2-5-23見本ビル'),'verified');
  assert.equal(compareField('address','見本市中央二丁目五番二三号 見本ビル','見本市中央1-5-23見本ビル'),'discrepancy');
  assert.equal(compareField('address','見本市中央ニ173','見本市中央町ニ173'),'discrepancy');
  assert.equal(compareField('address','見本市中央二丁目五番','見本市中央2番5号'),'discrepancy');
  assert.equal(compareField('address','見本市中央二丁目五番二三号 見本ビル','見本市中央2-5-23別ビル'),'discrepancy');
  assert.equal(compareField('address','見本市中央二丁目五番二三号 見本ビル','見本市中央2-5-23見本ビル5F'),'discrepancy');
  assert.equal(compareField('address','見本市中央ニ173','見本市中央二173'),'discrepancy');
});

test('declared multiple offices are independently audited, including missing and mismatched evidence', () => {
  const entries = [{slot_id:'S',advertiser:'見本株式会社',applicable_fields:['address'],
    original_text:'本社 見本市中央1-1\n営業所 見本市北町2-5-23',
    field_targets:[
      {field:'address',target_id:'hq',label:'本社',printed_value:'見本市中央1-1'},
      {field:'address',target_id:'branch',label:'営業所',printed_value:'見本市北町2-5-23'}
    ]}];
  const check = {slot_id:'S',field:'address',target_id:'hq',status:'verified',printed_value:'見本市中央1-1',official_value:'見本市中央1-1',sources:[{...evidence,claim:'本社 見本市中央1-1'}]};
  const partial = auditCoverage(entries,[check]);
  assert.ok(!partial.complete);
  assert.equal(partial.pending[0].key,'S:address:branch');
  const branch = {...check,target_id:'branch',status:'discrepancy',printed_value:'見本市北町2-5-23',official_value:'見本市北町1-5-23',sources:[{...evidence,claim:'営業所 見本市北町1-5-23'}]};
  assert.ok(auditCoverage(entries,[check,branch]).complete);
  assert.ok(auditCoverage(entries,[check,{...branch,sources:[{...evidence,claim:'本社 見本市北町1-5-23'}]}]).errors.some(x=>x.code==='target_evidence_mismatch'));
  assert.ok(!auditCoverage(entries,[check,{...branch,target_id:undefined}]).complete);
  assert.ok(auditCoverage(entries,[check,{...branch,status:'not_applicable',reason:'対象外'}]).errors.some(x=>x.code==='declared_target_not_applicable'));
});

test('printed FAX and URL cannot disappear from the audit or be declared not applicable', () => {
  const s={slot_id:'A',advertiser:'見本',applicable_fields:['phone'],
    original_text:'電話 076-111-2222\nＦＡＸ 076-111-2223\nhttps://www.example.invalid/Event'};
  const phone={slot_id:'A',field:'phone',status:'verified',printed_value:'076-111-2222',official_value:'076-111-2222',sources:[{...evidence,claim:'電話 076-111-2222'}]};
  const r=auditCoverage([s],[phone]);
  assert.deepEqual(r.pending.map(x=>x.key),['A:fax','A:url']);
  assert.equal(r.coverage.partially_compared_slots,1);
  assert.equal(r.coverage.compared_fields,1);
  const omitted={slot_id:'A',field:'fax',status:'not_applicable',reason:'対象外'};
  assert.ok(auditCoverage([s],[phone,omitted]).errors.some(x=>x.code==='printed_contact_not_applicable'));
  const wrong={...phone,field:'fax'};
  assert.ok(auditCoverage([s],[phone,wrong]).errors.some(x=>x.code==='fax_context_missing'));
  const fax={...phone,field:'fax',status:'discrepancy',printed_value:'076-111-2223',sources:[{...evidence,claim:'FAX 076-111-2222'}]};
  const url={...phone,field:'url',printed_value:'https://www.example.invalid/Event',official_value:'https://www.example.invalid/Event',sources:[{...evidence,claim:'https://www.example.invalid/Event'}]};
  const complete=auditCoverage([s],[phone,fax,url]);
  assert.equal(complete.complete,true);
  assert.equal(complete.coverage.fully_compared_slots,1);
});

test('FAX numbers and website paths preserve genuine one-character differences', () => {
  const {compareField,faxValueIn}=require('../v4/coverage-audit');
  assert.equal(compareField('fax','ＦＡＸ（〇七六）一二三－四五六七','076-123-4567'),'verified');
  assert.equal(compareField('fax','〇七六－一二三－四五六八','076-123-4567'),'discrepancy');
  assert.equal(compareField('phone','FAX 076-123-4567','076-123-4567'),'unverifiable');
  assert.equal(faxValueIn('電話 076-123-4567／FAX 076-123-4568','076-123-4567'),false);
  assert.equal(faxValueIn('電話 076-123-4567／FAX 076-123-4568','076-123-4568'),true);
  assert.equal(compareField('url','www.example.invalid/Event','https://www.EXAMPLE.invalid/Event'),'verified');
  assert.equal(compareField('url','https://example.invalid/Event','https://example.invalid/event'),'discrepancy');
  assert.equal(compareField('url','https://example.invalid/?a=1','https://example.invalid/?a=2'),'discrepancy');
  assert.equal(compareField('url','https://example.invalid','https://example.invalid/'),'verified');
  assert.equal(compareField('url','http://example.invalid','https://example.invalid'),'discrepancy');
  assert.equal(compareField('url','https://example.invalid/../a','https://example.invalid/a'),'unverifiable');
});

test('coverage rates distinguish actual paired comparisons, documented unresolved searches and missing records', () => {
  const manifest=['A','B','C','D'].map(slot_id=>({slot_id,advertiser:'見本',applicable_fields:['company_name','phone']}));
  const match=id=>({slot_id:id,field:'company_name',status:'verified',printed_value:'見本',official_value:'見本',sources:[{...evidence,claim:'見本'}]});
  const checks=[match('A'),{slot_id:'A',field:'phone',status:'not_applicable',reason:'電話印字なし'},match('B'),
    {slot_id:'C',field:'company_name',status:'not_found',search_log:['会社概要','法人名簿'].map(query=>({query,checked_at:'2026-12-17',outcome:'情報なし'}))}];
  assert.deepEqual(auditCoverage(manifest,checks).coverage,{
    slots:4,documented_search_slots:3,fully_compared_slots:1,partially_compared_slots:1,
    documented_unresolved_slots:1,no_documented_search_slots:1,expected_fields:8,
    compared_fields:2,not_applicable_fields:1,unconfirmed_fields:5
  });
  // Old source-only records remain readable but cannot inflate paired comparison rates.
  const stale=match('D');delete stale.printed_value;delete stale.official_value;
  assert.equal(auditCoverage(manifest,[...checks,stale]).coverage.compared_fields,2);
});

test('saving a modern report rechecks source freshness and printed/official values', () => {
  const s={slot_id:'A',advertiser:'見本',original_text:'見本',applicable_fields:['company_name']};
  const c={slot_id:'A',field:'company_name',status:'verified',printed_value:'見本',official_value:'見本',sources:[{...evidence,claim:'見本'}]};
  assert.ok(auditCoverage([s],[c],'2026-12-22').complete);
  for(const [change,code] of [
    [{printed_value:'別会社',official_value:'別会社'},'printed_value_not_found'],
    [{sources:[{...evidence,claim:'無関係'}]},'official_claim_missing'],
    [{sources:[{...evidence,claim:'見本',checked_at:'2026-10-01'}]},'source_date_outside_window']
  ]) {
    const result=auditCoverage([s],[{...c,...change}],'2026-12-22');
    assert.ok(result.errors.some(x=>x.code===code));
    assert.equal(result.coverage.compared_fields,0);
  }
});

test('multiple distinct visible contacts cannot be certified using just one value', () => {
  const s={slot_id:'A',advertiser:'見本',applicable_fields:['fax','url'],
    original_text:'本社 FAX 076-111-2223\n支店 FAX 076-111-2224\n公式 https://example.invalid/\n応募 https://example.invalid/apply'};
  let result=auditCoverage([s],[]);
  assert.deepEqual(result.errors.filter(e=>e.code==='multiple_contact_targets_missing').map(e=>e.field),['fax','url']);
  s.field_targets=[
    {field:'fax',target_id:'head',label:'本社',printed_value:'076-111-2223'},
    {field:'fax',target_id:'branch',label:'支店',printed_value:'076-111-2224'},
    {field:'url',target_id:'official',label:'公式',printed_value:'https://example.invalid/'},
    {field:'url',target_id:'apply',label:'応募',printed_value:'https://example.invalid/apply'}
  ];
  result=auditCoverage([s],[]);
  assert.ok(!result.errors.some(e=>e.code==='multiple_contact_targets_missing'));
  assert.equal(result.pending.length,4);
});

test('vertical phone labels and distinct offices are detected without mistaking FAX for telephone', () => {
  const {phoneValuesIn,phoneContextMismatch,compareField} = require('../v4/coverage-audit');
  const text='本社 電話（〇九九）一二三│四五六七番\n営業所 ＴＥＬ：099.123.4568\nＦＡＸ 099-123-4569';
  assert.deepEqual(phoneValuesIn(text),['0991234567','0991234568']);
  assert.ok(phoneContextMismatch(text,'099-123-4569'));
  assert.ok(!phoneContextMismatch(text,'099-123-4568'));
  assert.ok(phoneContextMismatch('FAX 099-123-4569','099-123-4569'));
  assert.ok(!phoneContextMismatch('TEL 099-123-4569 FAX 099-123-4569','099-123-4569'));
  assert.equal(compareField('phone','ＴＥＬ：099.123.4568','099-123-4568'),'verified');
  const s={slot_id:'A',advertiser:'見本',original_text:text,applicable_fields:['company_name']};
  const result=auditCoverage([s],[]);
  assert.ok(result.errors.some(e=>e.code==='multiple_contact_targets_missing'&&e.field==='phone'));
  assert.ok(result.pending.some(e=>e.key==='A:phone'));
});

test('telephone checks cannot use a FAX number when the printed value and source are otherwise exact', () => {
  const s={slot_id:'A',advertiser:'見本',original_text:'電話 099-123-4567 FAX 099-123-4568',applicable_fields:['phone','fax']};
  const c={slot_id:'A',field:'phone',status:'verified',printed_value:'099-123-4568',official_value:'099-123-4568',
    sources:[{...evidence,claim:'TEL 099-123-4568'}]};
  assert.ok(auditCoverage([s],[c]).errors.some(e=>e.code==='phone_context_mismatch'));
  c.printed_value='099-123-4567'; c.official_value='099-123-4567';
  c.sources=[{...evidence,claim:'FAX 099-123-4567'}];
  assert.ok(auditCoverage([s],[c]).errors.some(e=>e.code==='phone_context_mismatch'));
  c.sources=[{...evidence,claim:'電話 099-123-4567'}];
  assert.equal(auditCoverage([s],[c]).coverage.compared_fields,1);
});

test('Japanese address cardinal numbers, vertical separators and optional prefecture are compared conservatively', () => {
  const {compareField}=require('../v4/coverage-audit');
  for (const [a,b,expected] of [
    ['見本市中央二〇番二十三号','石川県見本市中央20-23','verified'],
    ['見本市中央二丁目一五│一','石川県見本市中央2-15-1','verified'],
    ['見本市北町五四一番地','石川県見本市北町541','verified'],
    ['見本市中央二〇番二十三号','石川県見本市中央20-24','discrepancy'],
    ['見本市中央二丁目一五│一','石川県見本市中央1-15-1','discrepancy'],
    ['見本市中央ニ173','石川県見本市中央町ニ173','discrepancy'],
    ['石川県見本市北町541','富山県見本市北町541','discrepancy'],
    ['見本市中央二丁目一五│一 見本ビル','見本市中央2-15-1見本ビル5F','discrepancy']
  ]) assert.equal(compareField('address',a,b),expected,a+' / '+b);
});

test('Japanese internal whitespace is harmless but variants and Latin separation remain distinct', () => {
  const {compareField}=require('../v4/coverage-audit');
  assert.equal(compareField('company_name','株式会社　見本','株式会社見本'),'verified');
  assert.equal(compareField('representative','髙橋　誠','髙橋誠'),'verified');
  assert.equal(compareField('representative','髙橋 誠','高橋誠'),'discrepancy');
  assert.equal(compareField('company_name','株式会社A B','株式会社AB'),'discrepancy');
  assert.equal(compareField('company_name','株式会社ミンクス','株式会社ミングス'),'discrepancy');
});

test('joint legal-name lines require distinct targets, including five organizations',()=>{
  const {detectedIdentityValues}=require('../v4/coverage-audit');
  const names=['見本漁業協同組合','架空信用漁業協同組合連合会 見本支店','架空漁業共済組合 見本事務所','架空共済水産業協同組合連合会 見本支店','架空漁業信用基金協会 見本支所'];
  const s={slot_id:'J',advertiser:'架空漁業グループ',original_text:names.join('\n')+'\n'+names[0],applicable_fields:['company_name']};
  assert.deepEqual(detectedIdentityValues(s,'company_name'),names);
  let audit=auditCoverage([s],[]);
  assert.equal(audit.coverage.undeclared_target_candidates,5);
  s.field_targets=names.map((n,i)=>({field:'company_name',target_id:'org'+i,label:n,printed_value:n}));
  const fact=(n,i)=>({slot_id:'J',field:'company_name',target_id:'org'+i,status:'verified',printed_value:n,official_value:n,sources:[{...evidence,claim:n}]});
  assert.equal(auditCoverage([s],names.map(fact)).complete,true);
  s.field_targets.pop();
  audit=auditCoverage([s],names.slice(0,4).map(fact));
  assert.equal(audit.complete,false);
  assert.equal(audit.coverage.compared_fields,4);
  assert.equal(audit.coverage.partially_compared_slots,1);
  assert.equal(audit.coverage.undeclared_target_candidates,1);
});

test('multiple named professionals and roles are separate and do not invalidate independently checked company name',()=>{
  const s={slot_id:'P',advertiser:'架空税理士法人',original_text:'税理士法人架空\n公認会計士・税理士 青木一郎\n公認会計士・税理士 青木二郎\n代表取締役社長\n電話 099-123-4567',applicable_fields:['company_name','representative','title','phone']};
  const {detectedPeople}=require('../v4/coverage-audit');
  assert.deepEqual(detectedPeople(s),[{name:'青木一郎',role:'公認会計士・税理士'},{name:'青木二郎',role:'公認会計士・税理士'}]);
  const c={slot_id:'P',field:'company_name',status:'verified',printed_value:'税理士法人架空',official_value:'税理士法人架空',sources:[{...evidence,claim:'税理士法人架空'}]};
  const audit=auditCoverage([s],[c]);
  assert.equal(audit.coverage.compared_fields,1);
  assert.equal(audit.coverage.undeclared_target_candidates,4);
  assert.ok(audit.errors.some(e=>e.field==='representative'));
  assert.ok(audit.errors.some(e=>e.field==='title'));
  assert.equal(audit.coverage.fully_compared_slots,0);
  assert.ok(auditCoverage([s],[c,{slot_id:'P',field:'representative',status:'not_applicable',reason:'なし'}]).errors.some(e=>e.code==='printed_identity_not_applicable'));
});

test('joint organizations block an unscoped comparison even with legal names enumerated',()=>{
  const s={slot_id:'J',advertiser:'架空合同広告',original_text:'株式会社見本\n有限会社架空\n電話 099-123-4567',applicable_fields:['company_name','phone'],
    field_targets:['株式会社見本','有限会社架空'].map((n,i)=>({field:'company_name',target_id:'org'+i,label:n,printed_value:n}))};
  const phone={slot_id:'J',field:'phone',status:'verified',printed_value:'099-123-4567',official_value:'099-123-4567',sources:[{...evidence,claim:'株式会社見本 電話 099-123-4567'}]};
  assert.ok(auditCoverage([s],[phone]).errors.some(e=>e.code==='multiple_target_unscoped_check'));
  s.field_targets.push({field:'phone',target_id:'org0',label:'株式会社見本',printed_value:'099-123-4567'});
  assert.ok(!auditCoverage([s],[{...phone,target_id:'org0'}]).errors.some(e=>e.code==='multiple_target_unscoped_check'));
});

test('width of Latin letters and unambiguous building floors are formatting, not name or address errors',()=>{
  const {compareField}=require('../v4/coverage-audit');
  assert.equal(compareField('company_name','税理士法人ＡＣ','税理士法人AC'),'verified');
  assert.equal(compareField('company_name','税理士法人ＡＣ','税理士法人AD'),'discrepancy');
  assert.equal(compareField('address','架空市見本町四│一三三ＫＣビル6F','架空市見本町4丁目133番地 KCビル6階'),'verified');
  assert.equal(compareField('address','架空市見本町3-1-10見本ビル二F','架空市見本町3丁目1番10号見本ビル2階'),'verified');
  assert.equal(compareField('address','架空市見本町3-1-10見本ビル二F','架空市見本町3丁目1番10号見本ビル3階'),'discrepancy');
  assert.equal(compareField('address','架空市見本町3-1-10見本ビル二F','架空市見本町3丁目1番10号別ビル2階'),'discrepancy');
  assert.equal(compareField('address','架空市見本町1丁目18番','架空市見本町1番18号'),'discrepancy');
});

test('split vertical title lines identify multiple people as candidates without guessing missing glyphs',()=>{
  const {detectedPeople}=require('../v4/coverage-audit');
  const s={slot_id:'V',advertiser:'株式会社見本',original_text:'株式会社見本\n代表取締役\n会\n長\n青木一郎\n代表取締役\n社\n長\n青木二郎'};
  assert.deepEqual(detectedPeople(s),[{name:'青木一郎',role:'代表取締役会長'},{name:'青木二郎',role:'代表取締役社長'}]);
  assert.equal(auditCoverage([s],[]).coverage.undeclared_target_candidates,4);
});

test('a complete following professional line is not mistaken for the preceding role\'s person name',()=>{
  const {detectedPeople}=require('../v4/coverage-audit');
  assert.deepEqual(detectedPeople({original_text:'公認会計士\n青木一郎\n税理士\n税理士青木二郎'}),[
    {name:'青木一郎',role:'公認会計士'},{name:'青木二郎',role:'税理士'}
  ]);
});

test('explicit head office and branch addresses must each be declared, even at the same location',()=>{
  const {detectedAddresses}=require('../v4/coverage-audit');
  const s={slot_id:'M',advertiser:'株式会社見本',applicable_fields:['company_name','address'],
    original_text:'株式会社見本\n本社所在地：見本市中央1-1\n北町営業所\n見本市北町2-5-23\n会場 見本市中央4-1'};
  assert.deepEqual(detectedAddresses(s).map(p=>p.value),['見本市中央1-1','見本市北町2-5-23']);
  const fact={slot_id:'M',field:'address',status:'verified',printed_value:'見本市中央1-1',official_value:'見本市中央1-1',
    sources:[{...evidence,claim:'本社 見本市中央1-1'}]};
  let audit=auditCoverage([s],[fact]);
  assert.ok(audit.errors.some(e=>e.field==='address'&&e.code==='multiple_contact_targets_missing'));
  assert.ok(audit.errors.some(e=>e.code==='multiple_target_unscoped_check'));
  assert.equal(audit.coverage.compared_fields,0);
  s.field_targets=[{field:'address',target_id:'hq',label:'本社',printed_value:fact.printed_value}];
  audit=auditCoverage([s],[{...fact,target_id:'hq'}]);
  assert.equal(audit.coverage.compared_fields,1);
  assert.equal(audit.coverage.undeclared_target_candidates,1);
  assert.ok(auditCoverage([s],[{...fact,target_id:'hq',status:'not_applicable',reason:'対象外'}]).errors.some(e=>e.code==='declared_target_not_applicable'));
  s.original_text='本社 見本市中央1-1\n北町営業所 見本市中央1-1';
  assert.equal(auditCoverage([s],[{...fact,target_id:'hq'}]).coverage.undeclared_target_candidates,1);
  s.field_targets.push({field:'address',target_id:'branch',label:'北町営業所',printed_value:fact.printed_value});
  assert.ok(!auditCoverage([s],[]).errors.some(e=>e.code==='multiple_contact_targets_missing'));
});

test('single printed address aliases do not require redundant targets or disappear from coverage',()=>{
  const s={slot_id:'A',advertiser:'見本',applicable_fields:['company_name'],
    original_text:'住所 見本市中央1-1\n本社所在地 見本市中央1-1\n本社 見本市中央1-1'};
  const {detectedAddresses}=require('../v4/coverage-audit');
  assert.equal(detectedAddresses(s).length,1);
  const a=auditCoverage([s],[{slot_id:'A',field:'address',status:'not_applicable',reason:'なし'}]);
  assert.ok(a.errors.some(e=>e.code==='printed_contact_not_applicable'));
  assert.ok(!a.errors.some(e=>e.code==='multiple_contact_targets_missing'));
  assert.equal(a.coverage.expected_fields,2);
});

test('one person with multiple printed roles still needs separate title checks',()=>{
  const s={slot_id:'T',advertiser:'株式会社見本',original_text:'株式会社見本\n代表取締役社長 青木一郎\n理事長 青木一郎',applicable_fields:['representative','title']};
  const c={slot_id:'T',field:'representative',printed_value:'青木一郎',official_value:'青木一郎',status:'verified',sources:[{...evidence,claim:'青木一郎'}]};
  const title={...c,field:'title',printed_value:'代表取締役社長',official_value:'代表取締役社長',sources:[{...evidence,claim:'代表取締役社長 青木一郎'}]};
  const a=auditCoverage([s],[c,title]);
  assert.equal(a.coverage.undeclared_target_candidates,2);
  assert.equal(a.coverage.compared_fields,1);
  s.field_targets=[{field:'title',target_id:'president',label:'青木一郎',printed_value:'代表取締役社長'},
    {field:'title',target_id:'chair',label:'青木一郎',printed_value:'理事長'}];
  assert.equal(auditCoverage([s],[]).errors.length,0);
});

test('standalone unlabelled Japanese addresses are audited and cannot be skipped',()=>{
  const {detectedAddresses,observedFields}=require('../v4/coverage-audit');
  const s={slot_id:'A',advertiser:'見本株式会社',applicable_fields:['company_name'],
    original_text:'見本株式会社\n〒123-4567 見本市中央二丁目五番二三号 見本ビル5F'};
  assert.deepEqual(detectedAddresses(s).map(p=>p.value),['見本市中央二丁目五番二三号 見本ビル5F']);
  assert.ok(observedFields(s).includes('address'));
  assert.equal(auditCoverage([s],[{slot_id:'A',field:'address',status:'not_applicable',reason:'住所なし'}]).errors.some(e=>e.code==='printed_contact_not_applicable'),true);
  assert.deepEqual(detectedAddresses({original_text:'会場\n見本市緑町1-2\n見本市で12月1日開催'}),[]);
  assert.deepEqual(detectedAddresses({original_text:'本社 見本市中央1-1\n北町営業所 見本市北町2-5-23'}).map(p=>p.label),['本社','北町営業所']);
  const two={...s,original_text:'見本市中央1-1\n見本市北町2-5-23'};
  assert.equal(auditCoverage([two],[]).coverage.undeclared_target_candidates,2);
});

test('saving truncated printed or official values cannot inflate comparison coverage',()=>{
  const s={slot_id:'A',advertiser:'見本',applicable_fields:['address'],
    original_text:'見本市中央1-1 見本ビル5F'};
  const fact={slot_id:'A',field:'address',status:'verified',printed_value:'見本市中央1-1',
    official_value:'見本市中央1-1',sources:[{...evidence,claim:'住所 見本市中央1-1 見本ビル5F'}]};
  const r=auditCoverage([s],[fact]);
  assert.equal(r.complete,false);
  assert.equal(r.coverage.compared_fields,0);
  assert.ok(r.errors.some(e=>e.code==='partial_printed_value'));
  assert.ok(r.errors.some(e=>e.code==='partial_official_value'));
  const full={...fact,printed_value:s.original_text,official_value:s.original_text};
  assert.equal(auditCoverage([s],[full]).complete,true);
});

test('qualified and standalone formatted phones are checked without counting FAX or postal numbers',()=>{
  const {phoneValuesIn,phoneDigits,observedFields,phoneContextMismatch}=require('../v4/coverage-audit');
  const original='見本株式会社\n電話番号（代表）：０７６－１２３－４５６７\n（〇七六）一二三│四五六八\nFAX\n076-123-4569\n〒123-4567\n2026-12-23\n0123456789';
  assert.deepEqual(phoneValuesIn(original),['0761234567','0761234568']);
  assert.equal(phoneDigits('TEL（代表）：０７６－１２３－４５６７'),'0761234567');
  assert.equal(phoneContextMismatch(original,'076-123-4569'),true);
  assert.equal(phoneContextMismatch(original,'076-123-4568'),false);
  assert.deepEqual(phoneValuesIn('FAX\n076-123-4569'),[]);
  assert.deepEqual(phoneValuesIn('電話相談\nHOTEL\n〒123-4567\n0123456789'),[]);
  for(const text of ['電話番号（代表）: 076-12-4567','TEL: 076-123-456O','076-123-4567']){
    const slot={slot_id:'P',advertiser:'見本',original_text:text,applicable_fields:['company_name']};
    assert.ok(observedFields(slot).includes('phone'));
    assert.ok(auditCoverage([slot],[{slot_id:'P',field:'phone',status:'not_applicable',reason:'掲載なし'}]).errors.some(e=>e.code==='printed_contact_not_applicable'));
  }
  assert.ok(!observedFields({original_text:'電話相談'}).includes('phone'));
});

test('adjacent building and floor lines stay with their street address; independent offices stay separate',()=>{
  const {detectedAddresses,partialFieldValue,compareField}=require('../v4/coverage-audit');
  const hq='見本市緑町15番32号\n見本ガーデン303号';
  const branch='見本市北町2-5-23\n見本ビル\n二F';
  const s={slot_id:'S',advertiser:'見本',original_text:'本社'+hq+'\n北町営業所'+branch};
  assert.deepEqual(detectedAddresses(s).map(p=>[p.label,p.value]),[['本社',hq],['北町営業所',branch]]);
  assert.equal(compareField('address',hq,'見本市緑町十五番三二号 見本ガーデン三〇三号'),'verified');
  assert.equal(compareField('address',hq,'見本市緑町十五番三二号 見本ガーデン304号'),'discrepancy');
  assert.equal(compareField('address',branch,'見本市北町2丁目5番23号 見本ビル2階'),'verified');
  assert.equal(compareField('address',branch,'見本市北町2丁目5番23号 見本ビル3階'),'discrepancy');
  assert.equal(partialFieldValue(s,'address','見本市緑町15番32号'),true);
  assert.equal(partialFieldValue(s,'address',hq),false);
  assert.deepEqual(detectedAddresses({original_text:'見本市緑町1-2\n見本市北町123号'}).map(p=>p.value),['見本市緑町1-2','見本市北町123号']);
  assert.deepEqual(detectedAddresses({original_text:'見本市緑町1-2\n会場\n見本市北町123号'}).map(p=>p.value),['見本市緑町1-2']);
});

test('street-only comparison cannot certify a printed or sourced building continuation',()=>{
  const text='見本市中央1-1\n見本ビル五F';
  const slot={slot_id:'A',advertiser:'見本',applicable_fields:['address'],original_text:text};
  const fact={slot_id:'A',field:'address',status:'verified',printed_value:'見本市中央1-1',
    official_value:'見本市中央1-1',sources:[{...evidence,claim:'住所 '+text}]};
  const r=auditCoverage([slot],[fact]);
  assert.equal(r.complete,false);
  assert.equal(r.coverage.compared_fields,0);
  assert.ok(r.errors.some(e=>e.code==='partial_printed_value'));
  assert.ok(r.errors.some(e=>e.code==='partial_official_value'));
  assert.equal(auditCoverage([slot],[{...fact,printed_value:text,official_value:text}]).complete,true);
});

test('split vertical titles retain the chairman or president suffix and reject a partial fact',()=>{
  const {detectedPeople,detectedTitles,partialFieldValue,observedFields}=require('../v4/coverage-audit');
  for(const text of ['代表取締役\n社\n長\n見本太郎','代表取締役\n見本太郎\n社\n長']) {
    const s={original_text:text};
    assert.deepEqual(detectedPeople(s),[{name:'見本太郎',role:'代表取締役社長'}]);
    assert.deepEqual(detectedTitles(s),['代表取締役社長']);
    assert.equal(partialFieldValue(s,'title','代表取締役'),true);
  }
  assert.deepEqual(detectedPeople({original_text:'会\n長見本太郎'}),[{name:'見本太郎',role:'会長'}]);
  assert.deepEqual(detectedPeople({original_text:'代表取締役\n見本市中央町一丁目'}),[]);
  assert.ok(observedFields({original_text:'代表取締役'}).includes('title'));
});

test('a visually flagged gapped advertising name cannot certify its shortened fragment',()=>{
  const {partialFieldValue}=require('../v4/coverage-audit');
  const s={advertiser:'株式会社架空見本',original_text:'株式会社架空見\n本',
    flags:['native_gapped_identity']};
  assert.equal(partialFieldValue(s,'company_name','株式会社架空見'),true);
  assert.equal(partialFieldValue({...s,original_text:'株式会社架空見本'},'company_name','株式会社架空見本'),false);
});

test('display name is not the operating corporation and cannot be marked compared on that basis',()=>{
  const {observedFields,partialFieldValue,displayIdentityMismatch}=require('../v4/coverage-audit');
  const s={slot_id:'A',advertiser:'ホテル見本の森',original_text:'ホテル見本の森\n総支配人見本太郎',
    flags:['native_display_identity'],applicable_fields:['company_name']};
  assert.ok(observedFields(s).includes('company_name'));
  assert.equal(partialFieldValue(s,'company_name','ホテル見本'),true);
  assert.equal(displayIdentityMismatch(s,'company_name',s.advertiser,'株式会社見本観光'),true);
  assert.equal(displayIdentityMismatch({...s,flags:[]},'company_name',s.advertiser,'株式会社見本観光'),true);
  const c={slot_id:'A',field:'company_name',status:'discrepancy',printed_value:s.advertiser,
    official_value:'株式会社見本観光',sources:[{...evidence,claim:'運営法人 株式会社見本観光'}]};
  const r=auditCoverage([s],[c]);
  assert.ok(r.errors.some(e=>e.code==='display_legal_identity_mismatch'));
  assert.equal(r.coverage.compared_fields,0);
  assert.equal(auditCoverage([s],[{...c,status:'verified',official_value:s.advertiser,
    sources:[{...evidence,claim:'施設名 '+s.advertiser}]}]).coverage.compared_fields,1);
});

test('five cooperative and association headings need five independent identity checks',()=>{
  const {detectedIdentityValues}=require('../v4/coverage-audit');
  const names=['架空県緑町協同組合','東部見本協同組合連合会','合同架空共済組合',
    '見本共済協同組合連合会','春風信用基金協会北支所'];
  const s={slot_id:'A',advertiser:names[0],original_text:names.join('\n'),applicable_fields:['company_name']};
  assert.deepEqual(detectedIdentityValues(s,'company_name'),names);
  const check={slot_id:'A',field:'company_name',status:'verified',printed_value:names[0],official_value:names[0],
    sources:[{...evidence,claim:names[0]}]};
  const unscoped=auditCoverage([s],[check]);
  assert.ok(unscoped.errors.some(e=>e.code==='multiple_identity_targets_missing'&&e.missing_count===5));
  assert.equal(unscoped.coverage.compared_fields,0);
  const slots=[{...s,field_targets:names.map((name,i)=>({field:'company_name',target_id:'org-'+i,label:name,printed_value:name}))}];
  const partial=auditCoverage(slots,[{...check,target_id:'org-0'}]);
  assert.equal(partial.coverage.compared_fields,1);
  assert.equal(partial.coverage.expected_fields,5);
  assert.equal(partial.complete,false);
});

test('qualified headquarters and office names are separate address scopes',()=>{
  const {detectedAddresses,officeScopes,officeContextMismatch}=require('../v4/coverage-audit');
  const original_text='本社 見本市中央1-1\n東京本社 見本市北町2-2\n名古屋オフィス 見本市南町3-3';
  assert.deepEqual(detectedAddresses({original_text}).map(p=>p.label),['本社','東京本社','名古屋オフィス']);
  assert.deepEqual(officeScopes('本社\n電話番号\n099-123-4567','phone','099-123-4567'),['本社']);
  assert.equal(officeContextMismatch({original_text},'address','見本市中央1-1','見本市北町2-2',[{...evidence,claim:'東京本社 見本市北町2-2'}]),true);
});

test('official profile headings, bilingual aliases and complete compound executive roles do not obscure the legal name or person',()=>{
  const {detectedIdentityValues,detectedPeople,partialFieldValue}=require('../v4/coverage-audit');
  for(const label of ['会社名','商号','正式社名']){
    const s={original_text:label+' 株式会社見本（Sample Co., Ltd.）'};
    assert.deepEqual(detectedIdentityValues(s,'company_name'),['株式会社見本']);
    assert.equal(partialFieldValue(s,'company_name','株式会社見本'),false);
    assert.equal(partialFieldValue(s,'company_name','見本'),true);
  }
  for(const role of ['代表取締役 社長執行役員','代表取締役 会長 兼 取締役会議長','代表取締役会長 CEO','代表取締役 フェロー']){
    const s={original_text:role+' 青木 一郎'};
    assert.deepEqual(detectedPeople(s),[{role,name:'青木 一郎'}]);
    assert.equal(partialFieldValue(s,'representative','青木 一郎'),false);
    assert.equal(partialFieldValue(s,'title','代表取締役'),true);
  }
});

test('free-dial labels retain all printed full voice numbers',()=>{
  const {phoneValuesIn,observedFields,compareField}=require('../v4/coverage-audit');
  assert.deepEqual(phoneValuesIn('TEL.099-123-4567\nﾌﾘｰﾀﾞｲﾔﾙ0120-123-456'),['0991234567','0120123456']);
  assert.deepEqual(phoneValuesIn('フリーダイヤル0120-123-456'),['0120123456']);
  assert.ok(observedFields({original_text:'☎22-3348'}).includes('phone'));
  assert.equal(compareField('phone','22-3348','099-22-3348'),'unverifiable');
});
