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
