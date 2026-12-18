'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {proofread} = require('../v4/proofread');
const fixture = require('./fixtures/review.json');

test('machine discrepancies and editorial proposals remain distinguishable', () => {
  const result = proofread(fixture);
  assert.deepEqual(result, proofread(fixture));
  assert.deepEqual(result.reviewRequired, ['B','C']);
  assert.equal(result.manifest_verified,false);
  const {items, audit_v4, verificationChecks} = result.report;
  assert.equal(audit_v4.complete,false);
  assert.equal(verificationChecks.length,15);
  assert.equal(verificationChecks[4].status,'unverifiable');
  assert.deepEqual(items.map(i=>i.origin),['comparison','ai','ai']);
  assert.equal(items[0].suggestion,'髙橋');
  assert.equal(items[0].extraction_confidence,.93);
  assert.equal(items[0].verification_confidence,.95);
  assert.deepEqual(items[0].sources,fixture.facts[0].sources);
  assert.deepEqual(items[0].bbox,fixture.slots[0].bbox);
});

test('unknown regions, low confidence, missing evidence and rejected decorations', () => {
  const data = structuredClone(fixture);
  data.facts[0].sources = [];
  data.slots[0].extraction_confidence = .1;
  data.slots[2].review = 'rejected';
  const result = proofread(data);
  assert.equal(result.report.verificationChecks[1].status,'insufficient_evidence');
  assert.equal(result.report.items.length,2);
  assert.deepEqual(result.reviewRequired,['A','B']);
  assert.equal(result.rejected.length,1);
});

test('reject dangling, duplicated or ambiguous input and oversized batches', () => {
  for (const change of [
    d=>d.facts.push(d.facts[0]), d=>d.slots.push(d.slots[0]),
    d=>d.edits[0].slot_id='B', d=>d.facts[0].slot_id='missing',
    d=>d.slots[0].bbox=[0,10,0,2], d=>d.facts[0].sources[0].url='file:///dev/null',
    d=>d.slots[0].original_text='x'.repeat(524289)
  ]) {
    const data = structuredClone(fixture);
    change(data);
    assert.throws(()=>proofread(data));
  }
});

test('missing and low confidence pages survive report re-audit without certifying coverage', () => {
  const {attachCoverageAudit} = require('../v4/coverage-audit');
  const data = structuredClone(fixture);
  data.page_count = 3;
  data.slots[1].page = 3;
  data.slots[2].review = 'rejected';
  const {report} = proofread(data);
  assert.deepEqual(report.audit_v4.pages,{expected:3,represented:2,missing:[2],review:[3]});
  assert.equal(report.finalVerdict,'掲載保留・校閲未完了');
  assert.deepEqual(attachCoverageAudit(report),report);
  data.page_count = 2;
  assert.throws(()=>proofread(data),/invalid_slot/);
});

test('untraceable printed values cannot create findings or duplicate review requests', () => {
  const data = structuredClone(fixture);
  data.slots[0].original_text = '別の原稿';
  data.slots[0].extraction_confidence = .2;
  const result = proofread(data);
  assert.equal(result.report.verificationChecks[1].status,'insufficient_evidence');
  assert.equal(result.reviewRequired.filter(id=>id==='A').length,1);
  assert.ok(!result.report.items.some(item=>item.origin==='comparison'));
});

test('reused, future and unrelated source claims do not verify a field', () => {
  for (const change of [{checked_at:'2025-10-01'}, {checked_at:'2026-01-03'}, {claim:'別の氏名'}]) {
    const data = structuredClone(fixture);
    Object.assign(data.facts[0].sources[0], change);
    const result = proofread(data);
    assert.equal(result.report.verificationChecks[1].status,'insufficient_evidence');
    assert.ok(result.reviewRequired.includes('A'));
  }
});
