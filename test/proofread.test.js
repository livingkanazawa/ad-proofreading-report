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

test('one advertisement can flag a branch address without flagging the head office', () => {
  const data = structuredClone(fixture);
  const s = data.slots[0];
  s.original_text += '\n本社 見本市中央一丁目一番地\n北町営業所 見本市北町二丁目五番二三号';
  s.field_targets = [
    {field:'address',target_id:'head',label:'本社',printed_value:'見本市中央一丁目一番地'},
    {field:'address',target_id:'branch',label:'北町営業所',printed_value:'見本市北町二丁目五番二三号'}
  ];
  data.facts = data.facts.filter(f=>f.slot_id!=='A'||f.field!=='address');
  const make = (target,official_value,label=target.label) => ({
    slot_id:'A',field:'address',target_id:target.target_id,printed_value:target.printed_value,official_value,
    sources:[{url:'https://example.invalid/offices',checked_at:data.reviewedAt,claim:label+' '+official_value}]
  });
  data.facts.push(make(s.field_targets[0],'見本市中央1-1'));
  const partial = proofread(data).report;
  assert.ok(partial.audit_v4.pending.some(x=>x.key==='A:address:branch'));
  data.facts.push(make(s.field_targets[1],'見本市北町1-5-23'));
  const {report} = proofread(data);
  assert.equal(report.verificationChecks.find(c=>c.target_id==='head').status,'verified');
  assert.equal(report.verificationChecks.find(c=>c.target_id==='branch').status,'discrepancy');
  assert.equal(report.items.filter(i=>i.target_id==='branch').length,1);
  assert.match(report.items.find(i=>i.target_id==='branch').location,/北町営業所/);
  assert.ok(!report.items.some(i=>i.target_id==='head'));
  data.facts.at(-1).sources[0].claim='本社 見本市北町1-5-23';
  assert.equal(proofread(data).report.verificationChecks.find(c=>c.target_id==='branch').status,'insufficient_evidence');
  data.facts.at(-1).target_id='unknown';
  assert.throws(()=>proofread(data),/unknown_target/);
});

test('FAX and printed URL get distinct checks and telephone evidence cannot verify FAX', () => {
  const data=structuredClone(fixture);
  const s=data.slots[0];
  s.original_text+='\n電話 076-111-2222\nFAX 076-111-2223\nhttps://example.invalid/Event';
  const {report:before}=proofread(data);
  assert.ok(before.audit_v4.pending.some(x=>x.key==='A:fax'));
  assert.ok(before.audit_v4.pending.some(x=>x.key==='A:url'));
  const source=claim=>[{url:'https://example.invalid/contact',checked_at:data.reviewedAt,claim}];
  data.facts.push({slot_id:'A',field:'fax',printed_value:'076-111-2223',official_value:'076-111-2224',sources:source('電話 076-111-2224')});
  data.facts.push({slot_id:'A',field:'url',printed_value:'https://example.invalid/Event',official_value:'https://example.invalid/event',sources:source('https://example.invalid/event')});
  let result=proofread(data).report;
  assert.equal(result.verificationChecks.find(x=>x.field==='fax').status,'insufficient_evidence');
  assert.equal(result.verificationChecks.find(x=>x.field==='url').status,'discrepancy');
  data.facts.at(-2).sources=source('FAX 076-111-2224');
  result=proofread(data).report;
  assert.equal(result.verificationChecks.find(x=>x.field==='fax').status,'discrepancy');
  assert.ok(result.items.some(x=>x.category==='fax'));
});
