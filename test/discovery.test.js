'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {research,assess} = require('../v4/research');
const {prepare} = require('../v4/transcription');
const {startup,fingerprint} = require('../v4/staging');
const fixture = require('./fixtures/transcription.json');
const staging = require('./fixtures/staging.cjs');
const settings = {V4_SEARCH_NAMES:'見本株式会社', BRAVE_SEARCH_API_KEY:'x'.repeat(20)};
const makeProfile = (host,phone) => ({url:'https://'+host+'/about',checked_at:fixture.reviewedAt,
  fields:{company_name:['見本株式会社'],representative:['新田'],title:['代表取締役'],address:[],phone:[phone]}});
const phone = '000-1234-5678';

test('search disabled by default, and no unlisted names leave the service', async () => {
  const fail = async ()=>assert.fail('unexpected call');
  const review = prepare(fixture);
  assert.equal((await research(review,{},fail)).discovery[0].state,'disabled');
  const config = {...settings,V4_SEARCH_NAMES:'別の会社'};
  assert.equal((await research(review,config,fail)).discovery[0].state,'not_authorized');
  const failed = await research(review,settings,async()=>{ throw Error('sensitive details'); });
  assert.equal(failed.discovery[0].state,'search_failed');
  assert.ok(!JSON.stringify(failed).includes('sensitive details'));
});

test('ambiguous hosts, conflicting values and weak contact evidence remain unresolved', () => {
  const first = makeProfile('one.invalid',phone);
  const entry = {state:'searched',printed:{phone},profiles:[first]};
  assert.equal(assess(entry).state,'candidate');
  assert.equal(assess({...entry,printed:{phone:'000'}}).state,'weak_identity');
  assert.equal(assess({...entry,profiles:[first,makeProfile('two.invalid',phone)]}).state,'ambiguous_domain');
  assert.equal(assess({...entry,profiles:[first,makeProfile('one.invalid','123')]}).state,'conflicting_profiles');
});

test('one matched contact can flag a stale representative but cannot approve or certify',async()=>{
  const review = prepare(fixture);
  review.slots[0].original_text='見本株式会社\n代表取締役 高橋\n電話 '+phone;
  review.slots[0].advertiser='';
  let sent;
  const result = await research(review,settings,async slots=>{
    sent = slots;
    return [{slot_id:slots[0].slot_id,state:'searched',printed:{phone,representative:'高橋'},
      checked_at:fixture.reviewedAt,profiles:[makeProfile('example.invalid',phone)]}];
  });
  assert.equal(sent.length,1);
  assert.equal(sent[0].advertiser,'見本株式会社');
  assert.equal(result.report.items.length,1);
  assert.equal(result.report.items[0].suggestion,'新田');
  assert.equal(result.report.items[0].sources[0].url,'https://example.invalid/about');
  assert.ok(result.report.verificationChecks.every(c=>c.status!=='verified'));
  assert.equal(result.report.advertiserManifest[0].review,'candidate');
  assert.equal(result.report.audit_v4.complete,false);
  assert.equal(result.manifest_verified,false);
});

test('adding or changing optional search credentials requires re-approval',()=>{
  const config = {...staging,...settings};
  assert.throws(()=>startup({...config,STAGING_APPROVED_SHA256:fingerprint(staging)}));
  const approved = {...config,STAGING_APPROVED_SHA256:fingerprint(config)};
  assert.equal(startup(approved).V4_SEARCH_NAMES,settings.V4_SEARCH_NAMES);
  assert.throws(()=>startup({...approved,V4_SEARCH_NAMES:'他社'}));
  assert.throws(()=>startup({...staging,V4_SEARCH_NAMES:'他社',STAGING_APPROVED_SHA256:fingerprint(staging)}));
});

test('possible relocation is surfaced for review without copying another company’s details',async()=>{
  const result = await research(prepare(fixture),settings,async slots=>[{
    slot_id:slots[0].slot_id,state:'searched',printed:{phone:'000-5555-5555'},
    checked_at:fixture.reviewedAt,profiles:[makeProfile('example.invalid',phone)]
  }]);
  assert.equal(result.discovery[0].state,'weak_identity');
  assert.match(result.report.items[0].reason,/移転/);
  assert.ok(!JSON.stringify(result.report).includes(phone));
  assert.equal(result.report.audit_v4.complete,false);
});

test('single-character name differences need both address and telephone, never approve or copy other corporate fields',()=>{
  const {draft}=require('../v4/research');
  const review={document_id:'synthetic-near',reviewedAt:'2026-12-23',page_count:1,slots:[{slot_id:'A',page:1,bbox:[0,0,100,100],review:'candidate',
    advertiser:'株式会社架空ミナト',extraction_confidence:1,original_text:'株式会社架空ミナト\n住所 架空市中央1-2-3\n電話 099-123-4567\n代表取締役 旧田'}]};
  const printed={company_name:'株式会社架空ミナト',address:'架空市中央1-2-3',phone:'099-123-4567',representative:'旧田'};
  const entry={slot_id:'A',state:'searched',checked_at:review.reviewedAt,printed,profiles:[{url:'https://example.invalid/company',
    checked_at:review.reviewedAt,match_kind:'near',fields:{company_name:['株式会社架空ミナド'],address:['架空市中央1丁目2番3号'],phone:['099-123-4567'],representative:['新田'],title:['代表取締役']}}]};
  let r=draft(review,[entry]);
  assert.equal(r.discovery[0].state,'possible_name_error');
  assert.equal(r.report.items.length,1);
  assert.equal(r.report.items[0].suggestion,'株式会社架空ミナド');
  assert.equal(r.report.items[0].sources.length,3);
  assert.ok(r.report.verificationChecks.every(c=>c.status!=='verified'));
  assert.equal(r.report.advertiserManifest[0].review,'candidate');
  entry.profiles[0].fields.phone=['099-123-4568'];
  r=draft(review,[entry]);
  assert.equal(r.discovery[0].state,'near_name_unconfirmed');
  assert.ok(!r.report.items.some(i=>i.category==='company_name'));
  entry.profiles[0].fields.phone=['099-123-4567'];
  entry.profiles.push({...entry.profiles[0],url:'https://other.invalid/'});
  assert.equal(draft(review,[entry]).discovery[0].state,'ambiguous_domain');
});

test('supplemental candidate mismatches do not approve identity or confuse phone and fax',()=>{
  const {draft}=require('../v4/research');
  const review={document_id:'synthetic-contact',reviewedAt:'2026-12-24',page_count:1,slots:[{
    slot_id:'A',page:1,bbox:[0,0,100,100],review:'candidate',advertiser:'見本株式会社',
    extraction_confidence:1,original_text:'見本株式会社\n電話 099-123-4567\nFAX 099-123-4568\nURL https://example.invalid/home'}]};
  const entry={slot_id:'A',state:'searched',checked_at:review.reviewedAt,
    printed:{company_name:'見本株式会社',phone:'099-123-4567',fax:'099-123-4568',url:'https://example.invalid/home'},
    profiles:[{url:'https://example.invalid/company',checked_at:review.reviewedAt,fields:{
      company_name:['見本株式会社'],phone:['099-123-4567'],fax:['099-123-4569'],url:['https://example.invalid/Home']}}]};
  let result=draft(review,[entry]);
  assert.equal(result.discovery[0].state,'candidate');
  assert.deepEqual(result.report.items.map(i=>i.category).sort(),['fax','url']);
  assert.ok(result.report.items.every(i=>i.severity==='要確認'));
  assert.ok(result.report.verificationChecks.every(c=>c.status!=='verified'));
  assert.equal(result.report.audit_v4.complete,false);
  entry.profiles[0].fields.fax.push('099-123-4570');
  result=draft(review,[entry]);
  assert.deepEqual(result.report.items.map(i=>i.category),['url']);
  entry.profiles[0].fields.fax=['099-123-4569'];
  entry.printed.fax=entry.printed.phone;
  result=draft(review,[entry]);
  assert.deepEqual(result.report.items.map(i=>i.category),['url']);
  entry.printed.phone='099-123-9999';
  assert.equal(draft(review,[entry]).discovery[0].state,'weak_identity');
});
