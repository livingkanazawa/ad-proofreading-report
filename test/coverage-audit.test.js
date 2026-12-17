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
