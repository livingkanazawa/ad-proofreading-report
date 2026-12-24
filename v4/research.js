'use strict';
const {execFile} = require('node:child_process');
const path = require('node:path');
const {proofread} = require('./proofread');
const {FIELDS, ALL_FIELDS, faxValueIn, compareField, attachCoverageAudit, phoneDigits, unscopedMultiTarget, partialFieldValue, displayIdentityMismatch, officeContextMismatch} = require('./coverage-audit');

function worker(slots, allowed, key) {
  return new Promise((resolve,reject) => {
    const child = execFile('python3',[path.join(__dirname,'../tools/discovery.py')],{
      env:{PATH:process.env.PATH, PYTHONUTF8:'1', BRAVE_SEARCH_API_KEY:key},
      timeout:55000, maxBuffer:2*1024*1024, killSignal:'SIGKILL'
    },(error,stdout)=>{
      if (error) return reject(new Error('discovery_failed'));
      try { resolve(JSON.parse(stdout)); } catch { reject(new Error('invalid_response')); }
    });
    child.stdin.on('error',()=>reject(new Error('worker_unavailable')));
    child.stdin.end(JSON.stringify({slots,allowed}));
  });
}

function oneCharacterApart(a,b) {
  if (typeof a!=='string'||typeof b!=='string') return false;
  let x=Array.from(a.replace(/\s/g,'')), y=Array.from(b.replace(/\s/g,''));
  if (x.length>y.length) [x,y]=[y,x];
  if (x.length<5 || y.length-x.length>1) return false;
  if (x.length===y.length) return x.filter((c,i)=>c!==y[i]).length===1;
  const i=x.findIndex((c,j)=>c!==y[j]), n=i<0?x.length:i;
  return x.slice(n).join('')===y.slice(n+1).join('');
}

// A name match alone is not identity evidence. Reject competing hosts and conflicting values.
function assess(entry) {
  if (entry.state !== 'searched') return {state:entry.state};
  const profiles = entry.profiles;
  if (!profiles.length) return {state:'identity_unconfirmed'};
  const hosts = new Set(profiles.map(p=>new URL(p.url).hostname));
  if (hosts.size !== 1) return {state:'ambiguous_domain'};
  const values = {}, matched = [];
  for (const field of ALL_FIELDS) {
    const variants = new Set(profiles.flatMap(p=>p.fields[field] || []));
    if (variants.size > 1) {
      if (FIELDS.includes(field)) return {state:'conflicting_profiles'};
      continue; // Ambiguous supplemental contact is never selected.
    }
    if (variants.size) values[field] = [...variants][0];
  }
  for (const field of ['phone','address','representative']) {
    const value = values[field];
    if (compareField(field,entry.printed[field],value) !== 'verified') continue;
    if (field==='phone' && !phoneDigits(value)) continue;
    if (field==='address' && value.length<6) continue;
    matched.push(field);
  }
  const near=profiles.some(p=>p.match_kind==='near') ||
    (entry.printed.company_name && values.company_name && compareField('company_name',entry.printed.company_name,values.company_name)==='discrepancy');
  if (near) {
    // A near-spelling is only a research lead. Both independent contacts
    // must match; never copy other fields from a differently named entity.
    if (!oneCharacterApart(entry.printed.company_name,values.company_name) || !matched.includes('address') || !matched.includes('phone'))
      return {state:'near_name_unconfirmed',matched};
    return {state:'possible_name_error',matched,values:{company_name:values.company_name}};
  }
  if (!matched.some(f=>f==='address'||f==='phone')) return {state:'weak_identity',matched};
  return {state:'candidate', matched, values};
}

const reasons = {
  disabled:'外部検索は無効です', not_authorized:'検索対象の許可なし', identity_unconfirmed:'法人名の一致を確認できません',
  fetch_failed:'候補ページの取得失敗', search_failed:'検索サービスへの照会失敗', budget_exhausted:'調査上限に到達',
  no_candidates:'検索候補なし', ambiguous_domain:'同名の候補サイトが複数あります',
  conflicting_profiles:'候補サイトの記述に矛盾があります', weak_identity:'住所・電話の一致を確認できません。移転・番号変更または同名企業の可能性があります',
  near_name_unconfirmed:'類似社名が見つかりましたが住所・電話の双方の一致を確認できません。同名別法人や移転も追加調査してください',
  possible_name_error:'社名が1文字異なり、明示された住所・電話が両方一致するサイト候補です。正式商号と法人の同一性を確認してください',
  candidate:'公式サイト候補。運営主体と掲載内容を確認してください', skipped:'調査未実施'
};

function draft(review, entries) {
  const result = proofread(review);
  const report = result.report;
  const bySlot = new Map(entries.map(e=>[e.slot_id,e]));
  result.discovery = [];
  for (const slot of report.advertiserManifest) {
    const entry = bySlot.get(slot.slot_id) || {state:'skipped'};
    const assessment = assess(entry);
    const reason = reasons[assessment.state];
    if (assessment.state==='weak_identity' || assessment.state==='ambiguous_domain' || assessment.state==='conflicting_profiles' || assessment.state==='near_name_unconfirmed') {
      report.items.push({slot_id:slot.slot_id,page:slot.page,bbox:slot.bbox,category:'広告主の特定',
        location:`p.${slot.page} ${slot.slot_id}`,original:slot.advertiser,suggestion:'登記情報等との突き合わせが必要です',
        severity:'要確認',status:'要確認',origin:'discovery',problem:reason,reason,reviewed_at:entry.checked_at,
        extraction_confidence:slot.extraction_confidence,verification_confidence:null,
        sources:entry.profiles.map(p=>({url:p.url,checked_at:p.checked_at,claim:'同名・類似名の未承認候補'}))});
    }
    result.discovery.push({slot_id:slot.slot_id, state:assessment.state, reason,
      checked_at:entry.checked_at, matched:assessment.matched || [],
      candidates:(entry.profiles || []).map(p=>p.url)});
    for (const check of report.verificationChecks) {
      if (check.slot_id !== slot.slot_id || check.status !== 'not_started' || check.target_id) continue;
      check.reason = reason;
      if (entry.observations?.length) check.search_log = entry.observations;
      else if (entry.checked_at) check.search_log = [{query:slot.advertiser,checked_at:entry.checked_at,outcome:reason}];
      if (['disabled','skipped','not_authorized','budget_exhausted'].includes(assessment.state)) continue;
      check.status = 'unverifiable';
      const field = check.field;
      const value = assessment.values?.[field];
      if (!value) continue;
      const printed = entry.printed[field];
      const sources = entry.profiles.filter(p=>(p.fields[field] || []).includes(value)).map(p=>({
        url:p.url, checked_at:p.checked_at, claim:`未承認候補 ${slot.advertiser} / ${field==='fax'?'FAX':field==='url'?'URL':field} = ${value}`
      }));
      if (assessment.state==='possible_name_error') {
        for (const contact of ['address','phone']) for (const p of entry.profiles) {
          for (const v of (p.fields[contact]||[])) if (compareField(contact,entry.printed[contact],v)==='verified')
            sources.push({url:p.url,checked_at:p.checked_at,claim:'未承認候補 '+contact+' = '+v});
        }
      }
      Object.assign(check,{status:'insufficient_evidence',sources});
      if (!printed || (field==='fax' && !faxValueIn(slot.original_text,printed)) || !slot.original_text.includes(printed) || unscopedMultiTarget(slot,field,check.target_id) || partialFieldValue(slot,field,printed) || displayIdentityMismatch(slot,field,printed,value) || officeContextMismatch(slot,field,printed,value,sources)) continue;
      check.printed_value = printed;
      if (compareField(field,printed,value) !== 'discrepancy') continue;
      report.items.push({category:field,slot_id:slot.slot_id,page:slot.page,bbox:slot.bbox,
        location:`p.${slot.page} ${slot.slot_id} ${slot.advertiser}`,original:printed,suggestion:value,
        problem:'未承認のサイト候補と原稿に相違があります',reason,status:'要確認',severity:'要確認',
        origin:'discovery',sources,reviewed_at:entry.checked_at,
        extraction_confidence:slot.extraction_confidence,verification_confidence:null});
    }
  }
  result.report = attachCoverageAudit(report);
  return result;
}

async function research(review, config={}, run=worker) {
  proofread(review); // Validate all limits and slot IDs before any outbound request.
  review = structuredClone(review);
  const key = config.BRAVE_SEARCH_API_KEY;
  const allowed = [...new Set((config.V4_SEARCH_NAMES || '').split('\n').map(n=>n.trim()).filter(Boolean))];
  const slots = review.slots.filter(s=>s.review!=='rejected').map(s=>{
    // Only a unique full-line match may fill an empty, unapproved transcription.
    if (!s.advertiser && s.review==='candidate') {
      const lines = (s.original_text || '').split(/\r?\n/).map(line=>line.trim());
      const matches = allowed.filter(n=>lines.includes(n));
      if (matches.length===1) s.advertiser=matches[0];
    }
    return {slot_id:s.slot_id,advertiser:s.advertiser,original_text:s.original_text || ''};
  });
  const state = key && allowed.length ? 'not_authorized' : 'disabled';
  const candidates = slots.filter(s=>allowed.includes(s.advertiser.trim()));
  const entries = slots.map(s=>({slot_id:s.slot_id,state}));
  if (key && candidates.length) {
    try { entries.push(...await run(candidates,allowed,key)); }
    catch { entries.push(...candidates.map(s=>({slot_id:s.slot_id,state:'search_failed'}))); }
  }
  return draft(review,entries);
}

module.exports = {research,draft,assess};
