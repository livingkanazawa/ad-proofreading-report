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
