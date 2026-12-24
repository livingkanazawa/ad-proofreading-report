'use strict';
const { z } = require('zod');
const { ALL_FIELDS, fieldsForSlot, observedFields, unscopedMultiTarget, faxValueIn, phoneContextMismatch, explainComparison, attachCoverageAudit, validSource, validDate, currentSource, checkKey, fieldTargets, partialFieldValue, displayIdentityMismatch, officeContextMismatch, representativeRoleMismatch } = require('./coverage-audit');

const {validDay, japanDay, resolvePublication} = require('./publication');
const text = z.string().max(2048);
const required = z.string().trim().min(1).max(2048);
const id = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const probability = z.number().min(0).max(1);
const source = z.object({ url: required, checked_at: required, claim: required }).strict();
const timelineEntry = z.object({value:required,effective_from:required.nullable(),
  announced_on:required.optional(),sources:z.array(source).min(1).max(8)}).strict();
const officialTimeline = z.array(timelineEntry).min(1).max(12);
const publicationSearchLog=z.array(z.object({url:required,checked_at:required,query:required,outcome:required,
  scope:z.enum(['official_announcements','official_profile_or_offices','other_official_sources']),
  result:z.enum(['no_announced_change','change_found','unresolved'])}).strict()).min(1).max(10);
const evidence = {
  sources: z.array(source).max(8).default([]),
  verification_confidence: probability.nullable().default(null)
};
const target = z.object({field:z.enum(ALL_FIELDS),target_id:id,label:required,printed_value:required}).strict();
const slot = z.object({
  slot_id: id, page: z.number().int().positive(),
  bbox: z.array(z.number().finite().nonnegative()).length(4),
  advertiser: text, review: z.enum(['candidate', 'approved', 'rejected']),
  extraction_confidence: probability.nullable(), flags: z.array(text).max(32).default([]),
  ocr_text: z.string().max(16000).nullable().default(null),
  original_text: z.string().max(16000).default(''),
  field_targets: z.array(target).min(1).max(40).optional()
}).strict();
const fact = z.object({
  slot_id: id, field: z.enum(ALL_FIELDS), target_id:id.optional(), printed_value: text.optional(), official_value: text.optional(),
  unavailable: z.enum(['not_found','unverifiable','not_started','not_applicable']).optional(),
  reason: text.optional(), ...evidence,
  official_timeline:officialTimeline.optional(), publication_basis:z.literal('no_announced_change').optional(), publication_search_log:publicationSearchLog.optional(),
  search_log: z.array(z.object({ query: required, checked_at: required, outcome: required })).max(10).optional()
}).strict();
const edit = z.object({
  slot_id: id, field: z.enum(['typo','omission']), original: text, suggestion: required,
  reason: required, reviewer: z.enum(['ai','human']), ...evidence
}).strict();
const input = {
  page_count: z.number().int().min(1).max(10000).optional(),
  document_id: id, reviewedAt: required, publication_date:required.optional(), slots: z.array(slot).min(1).max(200),
  facts: z.array(fact).max(1000).default([]), edits: z.array(edit).max(500).default([])
};

function proofread(raw) {
  if (Buffer.byteLength(JSON.stringify(raw)) > 512 * 1024) throw Error('payload_limit');
  const data = z.object(input).strict().parse(raw);
  if (!validDate(data.reviewedAt)) throw Error('invalid_review_time');
  if (data.publication_date!==undefined && !validDay(data.publication_date)) throw Error('invalid_publication_date');
  const slots = new Map(), facts = new Map(), expected = new Map(), items = [], verificationChecks = [];
  const reviewRequired = [];
  for (const s of data.slots) {
    const [x,y,r,b] = s.bbox;
    if (s.page > data.page_count || slots.has(s.slot_id) || x >= r || y >= b) throw Error('invalid_slot');
    if (s.review === 'approved' && !s.advertiser.trim()) throw Error('missing_identity');
    slots.set(s.slot_id, s);
    const targets = fieldTargets(s, fieldsForSlot(s));
    if (!targets) throw Error('invalid_field_targets');
    for (const t of targets) expected.set(checkKey({...t,slot_id:s.slot_id}),t);
    if (s.review === 'candidate' || (s.review === 'approved' &&
        (s.extraction_confidence === null || s.extraction_confidence < .6 || s.flags.length))) {
      reviewRequired.push(s.slot_id);
    }
  }
  const manifest = data.slots.filter(s => s.review !== 'rejected');
  for (const entry of [...data.facts, ...data.edits]) {
    if (slots.get(entry.slot_id)?.review !== 'approved') throw Error('unapproved_reference');
    if (!entry.sources.every(validSource)) throw Error('invalid_source');
  }
  for (const f of data.facts) {
    const key = checkKey(f);
    if (!expected.has(key)) throw Error('unknown_target');
    if (facts.has(key) || (f.unavailable && (f.official_value?.trim() || f.official_timeline || f.publication_basis)) ||
        (f.official_timeline && (f.official_value!==undefined || f.sources.length || f.publication_basis || f.publication_search_log))) throw Error('conflicting_fact');
    facts.set(key, f);
  }

  function finding(s, entry, original, suggestion, reason, origin) {
    items.push({
      slot_id: s.slot_id, page: s.page, bbox: s.bbox, location: `p.${s.page} ${s.slot_id} ${s.advertiser}${entry.target_id ? "／" + expected.get(checkKey(entry)).label : ""}`,
      ...(entry.target_id ? {target_id:entry.target_id} : {}),
      category: entry.field, severity: '要確認', status: '要確認', original, suggestion, reason,
      problem: origin === 'comparison' ? '原稿と提示された公式値に相違があります' : reason,
      origin, extraction_confidence: s.extraction_confidence,
      verification_confidence: entry.verification_confidence, sources: entry.sources,
      reviewed_at: data.reviewedAt
    });
  }
  for (const s of manifest) {
    for (const target of fieldTargets(s, fieldsForSlot(s))) {
      const {field,target_id,label} = target;
      const check = { slot_id: s.slot_id, field, ...(target_id ? {target_id,target_label:label} : {}), status: 'not_started' };
      let f = facts.get(checkKey(check));
      if (f) {
        const { unavailable, ...record } = f;
        Object.assign(check, record);
        const time = f.unavailable ? {ok:true} : resolvePublication(f,data.reviewedAt,data.publication_date,currentSource);
        if (time.ok && time.basis) {
          f={...f,official_value:time.official_value,sources:time.sources};
          Object.assign(check,{official_value:time.official_value,sources:time.sources,
            time_basis:time.basis,comparison_date:time.day,
            ...(time.effective_from!==undefined?{effective_from:time.effective_from}:{})});
        }
        if (!time.ok) {
          check.status='insufficient_evidence';
          check.reason=time.reason;
          // Surface a current mismatch even when publication timing is
          // unresolved, but label it explicitly as a preliminary finding.
          // Never create a proposed correction for a historical publication.
          if (time.code==='publication_date_unconfirmed' && data.publication_date>japanDay(data.reviewedAt) &&
              f.official_timeline===undefined && f.printed_value?.trim() && f.official_value?.trim() &&
              s.original_text.includes(f.printed_value.trim()) && f.sources.length &&
              f.sources.every(src=>currentSource(src,data.reviewedAt)) &&
              f.sources.some(src=>src.claim.includes(f.official_value.trim()) &&
                (!target_id || (f.printed_value===target.printed_value && src.claim.includes(label)))) &&
              !unscopedMultiTarget(s,field,target_id) &&
              !partialFieldValue(s,field,f.printed_value) &&
              !displayIdentityMismatch(s,field,f.printed_value,f.official_value) &&
              !officeContextMismatch(s,field,f.printed_value,f.official_value,f.sources,label) &&
              !representativeRoleMismatch(s,field,f.printed_value,f.official_value,f.sources) &&
              f.sources.some(src=>src.claim.includes(f.official_value.trim()) &&
                !partialFieldValue({original_text:src.claim},field,f.official_value)) &&
              (field!=='fax' || (faxValueIn(s.original_text,f.printed_value) && f.sources.some(src=>faxValueIn(src.claim,f.official_value)))) &&
              (field!=='phone' || (!phoneContextMismatch(s.original_text,f.printed_value) && f.sources.some(src=>src.claim.includes(f.official_value.trim()) && !phoneContextMismatch(src.claim,f.official_value)))) &&
              explainComparison(field,f.printed_value,f.official_value).status==='discrepancy') {
            check.reason='校閲日現在の公式値との相違がありますが、掲載予定日時点の情報は未確認です。 '+time.reason;
            finding(s,f,f.printed_value,f.official_value,check.reason,'current_snapshot');
          }
          reviewRequired.push(s.slot_id);
        }
        else if (unscopedMultiTarget(s,field,target_id) && !unavailable) {
          check.status = 'insufficient_evidence';
          check.reason = '共同広告または複数の印字項目は field_targets で法人・人物・事業所ごとに個別列挙してください';
          reviewRequired.push(s.slot_id);
        }
        else if ((target_id || observedFields(s).includes(field)) && unavailable === 'not_applicable') {
          check.status = 'insufficient_evidence';
          check.reason = '原稿に記載された照合対象を対象外にはできません';
          reviewRequired.push(s.slot_id);
        } else if (unavailable) check.status = unavailable;
        else if (!f.sources.length) check.status = 'insufficient_evidence';
        else if (!f.sources.every(src => currentSource(src, data.reviewedAt))) {
          check.status = 'insufficient_evidence';
          check.reason = '校閲日時より後、または30日を超えて古い出典があります。再取得してください';
          reviewRequired.push(s.slot_id);
        }
        else if (!f.official_value?.trim() || !f.sources.some(src => src.claim.includes(f.official_value.trim()))) {
          check.status = 'insufficient_evidence';
          check.reason = '出典の記録に公式値が見つかりません';
          reviewRequired.push(s.slot_id);
        }
        // A supplied printed value must be traceable to the approved ad transcription.
        // Do not certify a field when the purported ad text is absent or mismatched.
        else if (!f.printed_value?.trim() || !s.original_text?.trim() ||
                 !s.original_text.includes(f.printed_value.trim())) {
          check.status = 'insufficient_evidence';
          check.reason = '原稿転記に照合対象の印字値が見つかりません。PDF画像と転記内容を再確認してください';
          reviewRequired.push(s.slot_id);
        }
        else if (officeContextMismatch(s,field,f.printed_value,f.official_value,f.sources,label)) {
          check.status='insufficient_evidence';
          check.reason='原稿の拠点と同じ拠点の公式住所・電話・FAXであることを確認できません。別拠点の情報で訂正しないでください';
          reviewRequired.push(s.slot_id);
        }
        else if (representativeRoleMismatch(s,field,f.printed_value,f.official_value,f.sources)) {
          check.status='insufficient_evidence';
          check.reason='異なる役職の人物を照合しています。同じ役職の公式情報、兼務または人事異動の根拠を確認してください';
          reviewRequired.push(s.slot_id);
        }
        else if (displayIdentityMismatch(s,field,f.printed_value,f.official_value)) {
          check.status = 'insufficient_evidence';
          check.reason = '掲載屋号・施設名と運営法人の正式商号は別項目です。同じ名称種別の公式記載を確認してください';
          reviewRequired.push(s.slot_id);
        }
        else if (partialFieldValue(s,field,f.printed_value) ||
                 !f.sources.some(src=>src.claim.includes(f.official_value.trim()) &&
                   !partialFieldValue({original_text:src.claim},field,f.official_value))) {
          check.status = 'insufficient_evidence';
          check.reason = '原稿または根拠により長い照合候補があります。住所・氏名・役職・URL等を途中で切らずに確認してください';
          reviewRequired.push(s.slot_id);
        }
        else if (field === 'fax' && (!faxValueIn(s.original_text,f.printed_value) ||
                 !f.sources.some(src=>faxValueIn(src.claim,f.official_value)))) {
          check.status = 'insufficient_evidence';
          check.reason = 'FAXとして記載された原稿値・公式値を確認できません（電話番号と区別してください）';
          reviewRequired.push(s.slot_id);
        }
        else if (field==='phone' && (phoneContextMismatch(s.original_text,f.printed_value) ||
                 !f.sources.some(src=>src.claim.includes(f.official_value.trim()) && !phoneContextMismatch(src.claim,f.official_value)))) {
          check.status='insufficient_evidence';
          check.reason='電話とFAX、または複数番号の対応を確認できません';
          reviewRequired.push(s.slot_id);
        }
        else if (target_id && (f.printed_value !== target.printed_value || !f.sources.some(src => src.claim.includes(label) && src.claim.includes(f.official_value)))) {
          check.status = 'insufficient_evidence';
          check.reason = '照合対象の拠点・役職と原稿値または出典記載が一致しません';
          reviewRequired.push(s.slot_id);
        } else {
          Object.assign(check, explainComparison(field, f.printed_value, f.official_value));
          if (time.basis==='official_timeline') check.reason += ' 掲載基準日 '+time.day+'、'+(time.effective_from ? '発効日 '+time.effective_from : '発効日前の現時点情報')+'。';
          if (time.basis==='no_announced_change') check.reason += ' 掲載予定日 '+time.day+' までの公表済み変更なしとの調査記録に基づく比較です（将来の変更は保証しません）。';
          if (check.status === 'discrepancy') finding(s, f, f.printed_value, f.official_value, check.reason, 'comparison');
        }
      }
      verificationChecks.push(check);
    }
  }
  for (const e of data.edits) {
    if (e.original === e.suggestion || (e.field === 'typo' && !e.original.trim())) throw Error('invalid_edit');
    finding(slots.get(e.slot_id), e, e.original, e.suggestion, e.reason, e.reviewer);
  }
  const report = attachCoverageAudit({
    ...(data.page_count ? {page_count:data.page_count} : {}),
    projectName: data.document_id, reviewedAt: data.reviewedAt, ...(data.publication_date?{publication_date:data.publication_date}:{}), advertiserManifest: manifest,
    verificationChecks, items, finalVerdict: '要確認（原稿全枠の網羅性と指摘内容は人が確認してください）'
  });
  for (const error of report.audit_v4.errors || []) {
    if (['multiple_identity_targets_missing','multiple_contact_targets_missing'].includes(error.code)) reviewRequired.push(error.slot_id);
  }
  return { document_id: data.document_id, report, reviewRequired: [...new Set(reviewRequired)],
    rejected: data.slots.filter(s => s.review === 'rejected'), manifest_verified: false };
}

module.exports = { input, proofread, officialTimeline, publicationSearchLog };
