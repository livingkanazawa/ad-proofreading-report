'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {proofread} = require('../v4/proofread');
const fixture = require('./fixtures/review.json');

test('display identity is not corrected to legal operator name, but comparable display names can differ',()=>{
  const reviewedAt='2026-12-23T00:00:00Z';
  const s={slot_id:'A',page:1,bbox:[0,0,100,100],review:'approved',advertiser:'ホテル見本の森',
    original_text:'ホテル見本の森\n総支配人見本太郎',extraction_confidence:1,flags:['native_display_identity']};
  const make=official_value=>({document_id:'synthetic-display-name',reviewedAt,slots:[s],facts:[{
    slot_id:'A',field:'company_name',printed_value:s.advertiser,official_value,
    sources:[{url:'https://example.invalid/about',checked_at:reviewedAt,claim:'公式名称 '+official_value}]}]});
  const unconfirmed=proofread(make('株式会社見本観光')).report;
  assert.equal(unconfirmed.verificationChecks.find(x=>x.field==='company_name').status,'insufficient_evidence');
  assert.equal(unconfirmed.items.length,0);
  const incorrect=proofread(make('ホテル見本の丘')).report;
  assert.equal(incorrect.verificationChecks.find(x=>x.field==='company_name').status,'discrepancy');
  assert.equal(incorrect.items[0].suggestion,'ホテル見本の丘');
});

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

test('publication date controls representative and title findings, including a future appointment',()=>{
  const date='2026-12-22T14:00:00+09:00';
  const evidence=claim=>[{url:'https://example.invalid/news',checked_at:date,claim}];
  const slots=[{slot_id:'A',page:1,bbox:[10,10,120,120],advertiser:'見本社',review:'approved',extraction_confidence:1,
    original_text:'見本社 代表取締役社長 青木一郎'}];
  const facts=[
    {slot_id:'A',field:'representative',printed_value:'青木一郎',official_timeline:[
      {effective_from:null,value:'青木一郎',sources:evidence('代表取締役社長 青木一郎')},
      {effective_from:'2027-01-01',value:'青木二郎',sources:evidence('令和9年1月1日付 代表取締役会長 青木二郎')}]},
    {slot_id:'A',field:'title',printed_value:'代表取締役社長',official_timeline:[
      {effective_from:null,value:'代表取締役社長',sources:evidence('代表取締役社長 青木一郎')},
      {effective_from:'2027-01-01',value:'代表取締役会長',sources:evidence('令和9年1月1日付 代表取締役会長 青木二郎')}]}
  ];
  const data={document_id:'synthetic-publication',page_count:1,reviewedAt:date,slots,facts};
  const before=proofread({...data,publication_date:'2026-12-31'}).report;
  assert.equal(before.items.length,0);
  const result=proofread({...data,publication_date:'2027-01-01'}).report;
  assert.deepEqual(result.items.map(i=>i.category),['representative','title']);
  assert.equal(result.publication_date,'2027-01-01');
  assert.ok(result.items.every(i=>i.reason.includes('発効日 2027-01-01')));
  assert.equal(result.audit_v4.coverage.compared_fields,2);
  assert.ok(!result.audit_v4.errors.length);
  const {attachCoverageAudit}=require('../v4/coverage-audit');
  assert.deepEqual(attachCoverageAudit(result),result);
  const bad=structuredClone(data);
  bad.facts[0].official_timeline[1].sources=evidence('令和9年1月10日付 青木二郎');
  assert.equal(proofread({...bad,publication_date:'2027-01-01'}).report.verificationChecks[1].status,'insufficient_evidence');
  const snapshot={slot_id:'A',field:'representative',printed_value:'青木一郎',official_value:'青木一郎',sources:evidence('青木一郎')};
  const noDates=proofread({...data,publication_date:'2027-01-01',facts:[snapshot]}).report;
  assert.equal(noDates.verificationChecks[1].status,'insufficient_evidence');
  const tentative=proofread({...data,publication_date:'2027-01-01',facts:[{...snapshot,official_value:'青木二郎',sources:evidence('青木二郎')}] }).report;
  assert.equal(tentative.verificationChecks[1].status,'insufficient_evidence');
  assert.equal(tentative.items[0].origin,'current_snapshot');
  assert.match(tentative.items[0].reason,/掲載予定日時点の情報は未確認/);
});

test('vertical phones require correct context and multiple printed telephone targets', () => {
  const data=structuredClone(fixture);
  data.slots[0].original_text+='\n電話（〇九九）一二三│四五六七番\nFAX 099-123-4568';
  data.facts=data.facts.filter(f=>f.slot_id!=='A'||f.field!=='phone');
  const f={slot_id:'A',field:'phone',printed_value:'（〇九九）一二三│四五六七',official_value:'099-123-4568',
    sources:[{url:'https://example.invalid/contact',checked_at:data.reviewedAt,claim:'FAX 099-123-4568'}]};
  data.facts.push(f);
  let report=proofread(data).report;
  const phone=()=>report.verificationChecks.find(x=>x.slot_id==='A'&&x.field==='phone');
  assert.equal(phone().status,'insufficient_evidence');
  f.sources[0].claim='電話 099-123-4568';
  report=proofread(data).report;
  assert.equal(phone().status,'discrepancy');
  data.slots[0].original_text+='\n電話 099-123-4569';
  report=proofread(data).report;
  assert.equal(phone().status,'insufficient_evidence');
  assert.ok(report.audit_v4.errors.some(e=>e.code==='multiple_contact_targets_missing'&&e.field==='phone'));
});

test('joint advertising blocks single unscoped facts and preserves independent explicit checks',()=>{
  const reviewedAt='2026-12-22';
  const slot={slot_id:'J',page:1,bbox:[0,0,100,100],advertiser:'架空共同広告',review:'approved',extraction_confidence:1,
    original_text:'株式会社見本\n有限会社架空\n電話 099-123-4567'};
  const fact={slot_id:'J',field:'company_name',printed_value:'株式会社見本',official_value:'株式会社見本',sources:[{url:'https://example.invalid/',checked_at:reviewedAt,claim:'株式会社見本'}]};
  const input={document_id:'synthetic-joint',reviewedAt,slots:[slot],facts:[fact]};
  let r=proofread(input);
  assert.equal(r.report.verificationChecks[0].status,'insufficient_evidence');
  assert.ok(r.reviewRequired.includes('J'));
  assert.equal(r.report.audit_v4.coverage.undeclared_target_candidates,2);
  slot.field_targets=[{field:'company_name',target_id:'org0',label:'株式会社見本',printed_value:'株式会社見本'}];
  fact.target_id='org0';
  r=proofread(input);
  assert.equal(r.report.verificationChecks[0].status,'verified');
  assert.equal(r.report.audit_v4.coverage.compared_fields,1);
  assert.equal(r.report.audit_v4.coverage.undeclared_target_candidates,1);
  assert.equal(r.report.audit_v4.coverage.fully_compared_slots,0);
});

test('proofread refuses an unscoped head office address while preserving other fields',()=>{
  const reviewedAt='2026-12-23';
  const slot={slot_id:'A',page:1,bbox:[0,0,100,100],advertiser:'株式会社見本',review:'approved',extraction_confidence:1,
    original_text:'株式会社見本\n本社 見本市中央1-1\n北町営業所 見本市北町2-5-23'};
  const fact={slot_id:'A',field:'address',printed_value:'見本市中央1-1',official_value:'見本市中央1-1',sources:[{url:'https://example.invalid/',checked_at:reviewedAt,claim:'本社 見本市中央1-1'}]};
  const input={document_id:'synthetic-offices',reviewedAt,slots:[slot],facts:[fact]};
  let result=proofread(input);
  assert.equal(result.report.verificationChecks.find(c=>c.field==='address').status,'insufficient_evidence');
  assert.ok(result.reviewRequired.includes('A'));
  slot.field_targets=[{field:'address',target_id:'hq',label:'本社',printed_value:fact.printed_value}];
  fact.target_id='hq';
  result=proofread(input);
  assert.equal(result.report.verificationChecks.find(c=>c.field==='address').status,'verified');
  assert.equal(result.report.audit_v4.coverage.undeclared_target_candidates,1);
  assert.ok(result.reviewRequired.includes('A'));
});

test('proofread rejects partial strings that conceal a full building address, title or URL',()=>{
  const reviewedAt='2026-12-23';
  const slot={slot_id:'A',page:1,bbox:[0,0,100,100],advertiser:'株式会社見本',review:'approved',
    extraction_confidence:1,original_text:'株式会社見本\n見本市中央1-1 見本ビル5F\n代表取締役社長 青木一郎\nhttps://example.invalid/Event'};
  const base={document_id:'synthetic-partial',reviewedAt,slots:[slot]};
  const fact=(field,printed_value,official_value,claim)=>({slot_id:'A',field,printed_value,official_value,
    sources:[{url:'https://example.invalid/profile',checked_at:reviewedAt,claim}]});
  const partial=[
    fact('address','見本市中央1-1','見本市中央1-1','住所 見本市中央1-1 見本ビル6F'),
    fact('title','代表取締役','代表取締役','代表取締役社長 青木一郎'),
    fact('url','https://example.invalid','https://example.invalid','https://example.invalid/Event')
  ];
  const r=proofread({...base,facts:partial});
  assert.equal(r.report.items.length,0);
  for (const field of ['address','title','url']) assert.equal(r.report.verificationChecks.find(x=>x.field===field).status,'insufficient_evidence');
  assert.deepEqual(r.reviewRequired,['A']);
  const full=fact('address','見本市中央1-1 見本ビル5F','見本市中央1-1 見本ビル6F','住所 見本市中央1-1 見本ビル6F');
  const good=proofread({...base,facts:[full]});
  assert.equal(good.report.items[0].category,'address');
  assert.equal(good.report.verificationChecks.find(x=>x.field==='address').status,'discrepancy');
});

test('office-specific contacts cannot be compared using a different office or an unlabeled source',()=>{
  const reviewedAt='2026-12-23', src=claim=>[{url:'https://example.invalid/offices',checked_at:reviewedAt,claim}];
  const original_text='株式会社見本\n本社 見本市中央1-1\n本社 電話 099-123-4567\n本社 FAX 099-123-4568';
  const slots=[{slot_id:'A',page:1,bbox:[0,0,100,100],advertiser:'株式会社見本',review:'approved',extraction_confidence:1,original_text}];
  const fact=(field,printed_value,official_value,claim)=>({slot_id:'A',field,printed_value,official_value,sources:src(claim)});
  const cases=[
    fact('phone','099-123-4567','099-123-4569','中央工場 電話 099-123-4569'),
    fact('fax','099-123-4568','099-123-4570','中央工場 FAX 099-123-4570'),
    fact('address','見本市中央1-1','見本市南町2-1','東京本社 見本市南町2-1')
  ];
  const data={document_id:'synthetic-office-context',reviewedAt,slots,facts:cases};
  const {auditCoverage}=require('../v4/coverage-audit');
  for (const f of cases) {
    const r=proofread({...data,facts:[f]});
    assert.equal(r.report.verificationChecks.find(x=>x.field===f.field).status,'insufficient_evidence');
    assert.equal(r.report.items.length,0);
    const forced=auditCoverage([{...slots[0],applicable_fields:[f.field]}],[{...f,status:'discrepancy'}]);
    assert.ok(forced.errors.some(e=>e.code==='office_context_mismatch'));
  }
  let report=proofread({...data,publication_date:'2027-01-01'}).report;
  assert.equal(report.items.length,0);
  for (const f of cases) {
    f.sources=src(f.sources[0].claim.replace(/中央工場|東京本社/,'本社'));
  }
  report=proofread(data).report;
  assert.equal(report.items.length,3);
  assert.equal(report.audit_v4.coverage.compared_fields,3);
  cases[0].sources=src('電話 099-123-4569');
  report=proofread(data).report;
  assert.equal(report.verificationChecks.find(x=>x.field==='phone').status,'insufficient_evidence');
  cases[0].sources=src('本社\n電話番号\n099-123-4569');
  report=proofread(data).report;
  assert.equal(report.verificationChecks.find(x=>x.field==='phone').status,'discrepancy');
});

test('scoped official address may follow a separate address label and postal code without hiding the building',()=>{
  const reviewedAt='2026-12-24T10:00:00+09:00';
  const printed='見本市北町二丁目五番二三号\n見本第一ビル';
  const value='見本市北町1-5-23見本第一ビル5F';
  const slots=[{slot_id:'A',advertiser:'架空見本株式会社',page:1,bbox:[0,0,120,120],review:'approved',extraction_confidence:1,
    original_text:'架空見本株式会社\n北町営業所\n'+printed,
    field_targets:[{field:'address',label:'北町営業所',target_id:'office',printed_value:printed}]}];
  const source=(claim)=>[{url:'https://example.invalid/offices',checked_at:reviewedAt,claim}];
  const base={document_id:'postal-address-scope',reviewedAt,page_count:1,slots,facts:[{slot_id:'A',field:'address',target_id:'office',printed_value:printed,official_value:value,
    sources:source('北町営業所\n住所 〒123-4567 '+value)}]};
  const result=proofread(base).report;
  assert.equal(result.verificationChecks.find(c=>c.target_id==='office').status,'discrepancy');
  assert.equal(result.items.filter(i=>i.target_id==='office').length,1);
  assert.equal(result.audit_v4.coverage.compared_fields,1);
  const partial=structuredClone(base);
  partial.facts[0].official_value='見本市北町1-5-23見本第一ビル';
  assert.equal(proofread(partial).report.verificationChecks.find(c=>c.target_id==='office').status,'insufficient_evidence');
  const other=structuredClone(base);
  other.facts[0].sources=source('南町営業所\n住所 〒123-4567 '+value);
  assert.equal(proofread(other).report.verificationChecks.find(c=>c.target_id==='office').status,'insufficient_evidence');
});

test('a president cannot silently replace a separately printed chair',()=>{
  const reviewedAt='2026-12-24';
  const slot={slot_id:'A',page:1,bbox:[0,0,100,100],review:'approved',advertiser:'株式会社見本',
    original_text:'株式会社見本\n会\n長\n青木一郎',extraction_confidence:1,flags:[]};
  // Use the printed vertical role fragments as a typeset case.
  const fact={slot_id:'A',field:'representative',printed_value:'青木一郎',official_value:'青木二郎',
    sources:[{url:'https://example.invalid/company',checked_at:reviewedAt,claim:'代表取締役社長 青木二郎'}]};
  const data={document_id:'synthetic-role-context',page_count:1,reviewedAt,slots:[slot],facts:[fact]};
  let result=proofread(data);
  assert.equal(result.report.verificationChecks.find(c=>c.field==='representative').status,'insufficient_evidence');
  assert.equal(result.report.items.length,0);
  assert.ok(result.reviewRequired.includes('A'));
  const {attachCoverageAudit}=require('../v4/coverage-audit');
  const forged=structuredClone(result.report);
  forged.verificationChecks.find(c=>c.field==='representative').status='discrepancy';
  assert.ok(attachCoverageAudit(forged).audit_v4.errors.some(x=>x.code==='representative_role_context_mismatch'));
  fact.sources[0].claim='代表取締役会長 青木二郎';
  result=proofread(data);
  assert.equal(result.report.verificationChecks.find(c=>c.field==='representative').status,'discrepancy');
  assert.equal(result.report.items.length,1);
  fact.sources[0].claim='代表取締役 青木二郎';
  assert.equal(proofread(data).report.verificationChecks.find(c=>c.field==='representative').status,'discrepancy');
  // Name equality is independent of a title discrepancy.
  fact.official_value='青木一郎';
  fact.sources[0].claim='代表取締役社長 青木一郎';
  assert.equal(proofread(data).report.verificationChecks.find(c=>c.field==='representative').status,'verified');
});
