'use strict';
/**
 * v4 advertiser verification coverage audit.
 * The manifest must be independently checked against the PDF. This module
 * cannot prove that every advertisement was extracted.
 */
const {validDay, japanDay, resolvePublication, sameSources} = require('./publication');
const FIELDS = ['company_name', 'representative', 'title', 'address', 'phone'];
const SUPPLEMENTAL_FIELDS = ['fax', 'url'];
const ALL_FIELDS = [...FIELDS, ...SUPPLEMENTAL_FIELDS];
// These patterns are a safety net for clearly printed contact labels, not
// a complete extraction of URLs/FAX numbers from artwork or QR codes.
const FAX_LABEL = /(?:[FＦ][AＡ][XＸ]|ファックス|ファクス)/i;
const URL_LABEL = /(?:https?:\/\/|www\.|ＵＲＬ|\bURL\b)/i;
function observedFields(slot) {
  const text = typeof slot.original_text === 'string' ? slot.original_text : '';
  return [
    ...(FAX_LABEL.test(text) ? ['fax'] : []),
    ...(URL_LABEL.test(text) ? ['url'] : [])
  ];
}
function fieldsForSlot(slot, base=FIELDS) {
  return [...new Set([...base, ...observedFields(slot),
    ...(Array.isArray(slot.field_targets) ? slot.field_targets.filter(t=>SUPPLEMENTAL_FIELDS.includes(t?.field)).map(t=>t.field) : [])])];
}
const TERMINAL = new Set(['verified', 'discrepancy', 'not_found', 'not_applicable']);
const STATES = new Set([...TERMINAL, 'not_started', 'searching', 'blocked', 'insufficient_evidence', 'unverifiable']);
const nonempty = value => typeof value === 'string' && !!value.trim();
function validDate(value) {
  if (!nonempty(value) || !/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d))?$/.test(value)) return false;
  const day = value.slice(0, 10);
  return Number.isFinite(Date.parse(value)) && new Date(day).toISOString().startsWith(day);
}
function currentDate(checkedAt, reviewedAt) {
  if (!validDate(checkedAt) || !validDate(reviewedAt)) return false;
  const dateOnly=checkedAt.length===10 || reviewedAt.length===10;
  const instant=v=>Date.parse(dateOnly ? japanDay(v) : v);
  const age=instant(reviewedAt)-instant(checkedAt);
  return age>=0 && age<=30*86400000;
}
function currentSource(source, reviewedAt) {
  return validSource(source) && currentDate(source.checked_at,reviewedAt);
}
function validSource(source) {
  if (!nonempty(source?.claim) || !validDate(source.checked_at) ||
      !nonempty(source.url) || !/^https?:\/\/[^/\s]/i.test(source.url) || /\s/.test(source.url)) return false;
  try {
    const url = new URL(source.url);
    return !!url.hostname && !url.username && !url.password;
  } catch { return false; }
}
// Japanese vertical typography uses kanji digits and a vertical bar for telephone
// separators. Do not guess ambiguous OCR glyphs or strip arbitrary letters.
const jpDigits = '〇○零一二三四五六七八九';
const normalizeDigits = value => value.replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
const digitKanji = value => value.replace(/[〇○零一二三四五六七八九]/g,
  c => String(Math.max(0, jpDigits.indexOf(c) - 2)));
function phoneDigits(value,field='phone') {
  if (!nonempty(value)) return null;
  const label = field === 'fax' ? /^(?:[FＦ][AＡ][XＸ]|ファックス|ファクス)(?:番号)?\s*[：:=]?\s*/i :
    /^(?:電話番号|電話|TEL[：:]?)\s*[：:]?\s*/i;
  const digits = digitKanji(normalizeDigits(value.trim()))
    .replace(label, '').replace(/番$/, '')
    .replace(/[\s()（）‐‑－−―ー─│｜|–—-]/g, '');
  return /^0\d{9,10}$/.test(digits) ? digits : null;
}
// Require an explicitly FAX-labelled number in both the approved transcription
// and the official claim. A voice telephone number in the same ad cannot stand in for FAX.
function faxValuesIn(text) {
  if (!nonempty(text)) return [];
  const matches = text.matchAll(/(?:[FＦ][AＡ][XＸ]|ファックス|ファクス)(?:番号)?[ \t　：:=\r\n]*([0-9０-９〇○零一二三四五六七八九()（）‐‑－−―ー─│｜|–—-][0-9０-９〇○零一二三四五六七八九()（）‐‑－−―ー─│｜|–— \t　-]*)/gi);
  return [...new Set([...matches].map(m=>phoneDigits(m[1],'fax')).filter(Boolean))];
}
function faxValueIn(text,value) {
  const number=phoneDigits(value,'fax');
  return !!number && faxValuesIn(text).includes(number);
}
// Only compare clearly delimited local address numbers. Preserve the town,
// building and floor, and never treat a missing town character as formatting.
function addressParts(value) {
  const num = '[0-9〇○零一二三四五六七八九]+';
  const suffix = '(.*)$';
  const rules = [
    [new RegExp('^(.*?)('+num+')丁目('+num+')番(?:地)?('+num+')号'+suffix), ['丁目','番','号']],
    [new RegExp('^(.*?)('+num+')丁目('+num+')番(?:地|地号)?'+suffix), ['丁目','番']],
    [new RegExp('^(.*?)('+num+')番(?:地)?('+num+')号'+suffix), ['番','号']],
    [new RegExp('^(.*?)('+num+')[‐‑－−-]('+num+')[‐‑－−-]('+num+')'+suffix), ['','','']],
    [new RegExp('^(.*?)('+num+')[‐‑－−-]('+num+')'+suffix), ['','']]
  ];
  for (const [pattern, units] of rules) {
    const m = value.match(pattern);
    if (!m || !m[1] || /[0-9〇○零一二三四五六七八九]$/.test(m[1])) continue;
    const numbers = m.slice(2, -1).map(digitKanji);
    const tail = m.at(-1).trim();
    // Never accept a partially parsed sequence, e.g. an extra house number.
    if (/^[0-9〇○零一二三四五六七八九‐‑－−-]/.test(tail)) continue;
    return {prefix:m[1], numbers, units, tail};
  }
  return null;
}
// Parse a printable website address without altering path/query character case
// or guessing a different host. A bare www URL does not assert a protocol.
function websiteParts(value) {
  if (!nonempty(value)) return null;
  const raw = value.trim().replace(/^(?:URL|ＵＲＬ)[：:]?\s*/i,'');
  if (/\s|[\\<>]/.test(raw)) return null;
  const omittedScheme = /^www\./i.test(raw);
  if (!omittedScheme && !/^https?:\/\//i.test(raw)) return null;
  try {
    const parsed = new URL(omittedScheme ? 'https://' + raw : raw);
    if (!parsed.hostname.includes('.') || parsed.username || parsed.password) return null;
    // URL() normalizes dot-segments; do not silently accept them in a printable URL.
    const tail = raw.replace(/^(?:https?:\/\/)?[^/?#]+/i,'');
    if (/(?:^|\/)(?:\.|%2e){1,2}(?:\/|[?#]|$)/i.test(tail)) return null;
    return {protocol:omittedScheme ? null : parsed.protocol, host:parsed.host,
      path:parsed.pathname, search:parsed.search, hash:parsed.hash};
  } catch { return null; }
}
// Only clear, whitespace-delimited URL strings are recognized here; the
// visual transcription reviewer still has to enumerate every occurrence.
function detectedContactValues(slot,field) {
  if (field==='fax') return faxValuesIn(slot.original_text);
  if (field!=='url' || !nonempty(slot.original_text)) return [];
  return [...new Set([...slot.original_text.matchAll(/(?:https?:\/\/|www\.)[^\s<>"'「」『』（）。、，；]+/gi)]
    .map(m=>m[0]).filter(v=>websiteParts(v)))];
}
function missingContactTargets(slot,field) {
  const values=detectedContactValues(slot,field);
  if (values.length<2) return false;
  const targets=(Array.isArray(slot.field_targets)?slot.field_targets:[]).filter(t=>t?.field===field);
  return values.some(value=>!targets.some(t=>compareField(field,t.printed_value,value)==='verified'));
}
function compareField(field, printed, official) {
  if (!nonempty(printed) || !nonempty(official)) return 'unverifiable';
  const a = normalizeDigits(printed.trim()), b = normalizeDigits(official.trim());
  if (field === 'phone' || field === 'fax') {
    const x = phoneDigits(a,field), y = phoneDigits(b,field);
    if (!x || !y) return 'unverifiable';
    return x === y ? 'verified' : 'discrepancy';
  }
  if (field === 'url') {
    const x = websiteParts(printed), y = websiteParts(official);
    if (!x || !y) return 'unverifiable';
    return x.host === y.host && x.path === y.path && x.search === y.search && x.hash === y.hash &&
      (!x.protocol || !y.protocol || x.protocol === y.protocol) ? 'verified' : 'discrepancy';
  }
  if (a === b) return 'verified';
  if (field === 'address') {
    const x = addressParts(a), y = addressParts(b);
    if (x && y && x.prefix === y.prefix && x.tail === y.tail &&
        x.numbers.length === y.numbers.length &&
        x.numbers.every((n,i) => n === y.numbers[i] && (!x.units[i] || !y.units[i] || x.units[i] === y.units[i]))) return 'verified';
  }
  return 'discrepancy';
}

function explainComparison(field, printed, official) {
  const status = compareField(field, printed, official);
  let reason;
  if (status === 'unverifiable') reason = field === 'url' ? 'URLの形式や構成を確定できません' :
    '値が不足しているか、電話・FAX番号を国内10〜11桁の数字列に変換できません';
  else if (status === 'discrepancy') reason = '許容した書式差を除いても文字が異なります。異体字や略称は要確認です';
  else if (printed === official) reason = '原稿値と公式値が完全一致しました';
  else reason = field === 'url' ? 'URLのホスト・パス・クエリ・フラグメントが一致しました（省略された方式は判定外）' : (field === 'phone' || field === 'fax') ? '漢数字・全角数字と区切り記号を正規化すると一致しました' :
    field === 'address' ? '町名・建物名を保持し、明確な住所数字と書式差を正規化すると一致しました' : '前後の空白と全角数字を正規化すると一致しました';
  return {status, reason};
}

// A declared field can have several independent occurrences in a single ad
// (e.g. head office & branch, or two officers). Each receives its own key.
// Declaration is supplied by the transcription reviewer, not inferred here.
function checkKey(entry) {
  return [entry.slot_id, entry.field, entry.target_id].filter(v => v !== undefined).join(':');
}
function fieldTargets(slot, fields) {
  if (slot.field_targets === undefined) return fields.map(field => ({field}));
  if (!Array.isArray(slot.field_targets) || !slot.field_targets.length || slot.field_targets.length > 40) return null;
  const seen = new Set();
  for (const target of slot.field_targets) {
    if (!target || !fields.includes(target.field) ||
        typeof target.target_id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(target.target_id) ||
        !nonempty(target.label) || !nonempty(target.printed_value) ||
        !nonempty(slot.original_text) || !slot.original_text.includes(target.printed_value.trim()) ||
        !slot.original_text.includes(target.label.trim())) return null;
    const key = checkKey({...target,slot_id:slot.slot_id});
    if (seen.has(key)) return null;
    seen.add(key);
  }
  return fields.flatMap(field => {
    const targets = slot.field_targets.filter(t => t.field === field);
    return targets.length ? targets : [{field}];
  });
}

function auditCoverage(manifest, checks, reviewedAt, publicationDate) {
  if (!Array.isArray(manifest) || !Array.isArray(checks)) {
    return { status: 'incomplete', complete: false, errors: [{ code: 'invalid_input' }], pending: [] };
  }
  const comparisons = [];
  const errors = [], pending = [], unresolved = [], ids = new Set(), seen = new Set(), expected = new Map();
  const records = new Map(), slots = new Map(), keysBySlot = new Map();
  if (publicationDate!==undefined && (!validDay(publicationDate) || !validDate(reviewedAt))) errors.push({code:'invalid_publication_date'});
  for (const slot of manifest) {
    if (!slot || typeof slot.slot_id !== 'string' || !slot.slot_id.trim() || ids.has(slot.slot_id)) {
      errors.push({ code: 'invalid_or_duplicate_slot', slot_id: slot?.slot_id });
    } else {
      ids.add(slot.slot_id);
      slots.set(slot.slot_id,slot);
      if (typeof slot.advertiser !== 'string' || !slot.advertiser.trim()) errors.push({ code: 'missing_advertiser', slot_id: slot.slot_id });
    }
  }
  if (!manifest.length) errors.push({ code: 'empty_manifest' });
  for (const slot of manifest) {
    if (!slot || !ids.has(slot.slot_id)) continue;
    const base = slot.applicable_fields === undefined ? FIELDS : slot.applicable_fields;
    if (!Array.isArray(base) || !base.length || base.some(f => !ALL_FIELDS.includes(f)) || new Set(base).size !== base.length) {
      errors.push({ code: 'invalid_applicable_fields', slot_id: slot.slot_id }); continue;
    }
    const targets = fieldTargets(slot, fieldsForSlot(slot,base));
    if (!targets) {
      errors.push({ code: 'invalid_field_targets', slot_id: slot.slot_id }); continue;
    }
    const keys=[];
    for (const target of targets) {
      const key=checkKey({...target,slot_id:slot.slot_id});
      expected.set(key,target);
      keys.push(key);
    }
    keysBySlot.set(slot.slot_id,keys);
    for (const field of SUPPLEMENTAL_FIELDS) if (missingContactTargets(slot,field))
      errors.push({code:'multiple_contact_targets_missing',slot_id:slot.slot_id,field});
  }
  for (const check of checks) {
    const key = checkKey(check || {});
    if (!ids.has(check?.slot_id) || !ALL_FIELDS.includes(check?.field) || !STATES.has(check?.status)) {
      errors.push({ code: 'invalid_check', key }); continue;
    }
    const target = expected.get(key);
    if (!target) errors.push({code: 'check_outside_applicable_fields',key});
    if (seen.has(key)) errors.push({ code: 'duplicate_check', key });
    seen.add(key);
    records.set(key,check);
    if (!TERMINAL.has(check.status)) pending.push({ code: 'unfinished', key, status: check.status });
    if (check.status === 'verified' || check.status === 'discrepancy') {
      if (check.printed_value !== undefined || check.official_value !== undefined) {
        const comparison = explainComparison(check.field, check.printed_value, check.official_value);
        comparisons.push({key, ...comparison});
        const expected = comparison.status;
        if (expected !== check.status) errors.push({ code: 'comparison_conflict', key, expected });
      }
      const sources = Array.isArray(check.sources) ? check.sources : [];
      const time = resolvePublication(check,reviewedAt,publicationDate,currentSource);
      if (!time.ok) errors.push({code:time.code,key});
      else if (time.basis && (check.official_value !== time.official_value || !sameSources(check.sources,time.sources) ||
          (check.time_basis!==undefined && check.time_basis!==time.basis) ||
          (check.comparison_date!==undefined && check.comparison_date!==time.day) ||
          (check.effective_from!==undefined && check.effective_from!==time.effective_from))) {
        errors.push({code:'timeline_selection_mismatch',key});
      }
      if (target?.target_id && (check.printed_value !== target.printed_value ||
          !sources.some(src => validSource(src) && src.claim.includes(target.label) && nonempty(check.official_value) && src.claim.includes(check.official_value)))) {
        errors.push({code:'target_evidence_mismatch',key});
      }
      const original=slots.get(check.slot_id)?.original_text;
      // Modern transcription-backed reports may not bypass the proofread
      // evidence rules by calling the storage API directly. Legacy records
      // without original_text remain saveable but not independently verified.
      if (typeof original === 'string') {
        if (!nonempty(check.printed_value) || !original.includes(check.printed_value.trim()))
          errors.push({code:'printed_value_not_found',key});
        if (!nonempty(check.official_value) || !sources.some(src=>validSource(src) && src.claim.includes(check.official_value.trim())))
          errors.push({code:'official_claim_missing',key});
        if (reviewedAt!==undefined && (!validDate(reviewedAt) || !sources.every(src=>currentSource(src,reviewedAt))))
          errors.push({code:'source_date_outside_window',key});
      }
      if (check.field === 'fax' && (!faxValueIn(slots.get(check.slot_id)?.original_text,check.printed_value) ||
          !sources.some(src=>validSource(src) && faxValueIn(src.claim,check.official_value)))) errors.push({code:'fax_context_missing',key});
      if (!sources.some(validSource)) {
        errors.push({ code: 'missing_evidence', key });
      }
    }
    if (check.status === 'not_found') {
      unresolved.push({ key, status: check.status });
      const logs = Array.isArray(check.search_log) ? check.search_log : [];
      const distinct = new Set(logs.filter(x => nonempty(x?.query) && validDate(x.checked_at) && nonempty(x.outcome)).map(x => x.query.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()));
      if (distinct.size < 2) errors.push({ code: 'insufficient_search_log', key });
    }
    if (observedFields(slots.get(check.slot_id) || {}).includes(check.field) && check.status === 'not_applicable') errors.push({code:'printed_contact_not_applicable', key});
    if (target?.target_id && check.status === 'not_applicable') errors.push({code:'declared_target_not_applicable',key});
    if (check.status === 'not_applicable' && !(typeof check.reason === 'string' && check.reason.trim())) {
      errors.push({ code: 'missing_not_applicable_reason', key });
    }
  }
  for (const key of expected.keys()) {
    if (!seen.has(key)) pending.push({ code: 'missing_check', key });
  }
  // A documented failure to find official information is not a completed verification.
  // Keep it distinct from missing records, but never allow it to certify all fields.
  const complete = !errors.length && !pending.length && !unresolved.length;
  // Metrics describe documented evidence, never prove the web search actually
  // happened. A search attempt is not a valid paired-value comparison.
  const invalidKeys = new Set(errors.map(e=>e.key).filter(Boolean));
  const invalidSlots = new Set(errors.map(e=>e.slot_id).filter(Boolean));
  const coverage = {slots:ids.size, documented_search_slots:0, fully_compared_slots:0,
    partially_compared_slots:0, documented_unresolved_slots:0, no_documented_search_slots:0,
    expected_fields:expected.size, compared_fields:0, not_applicable_fields:0, unconfirmed_fields:0};
  for (const id of ids) {
    const entries = keysBySlot.get(id) || [];
    let documented = false, compared = 0, skipped = 0;
    for (const key of entries) {
      const check = records.get(key);
      if (!check) continue;
      const sources = Array.isArray(check.sources) ? check.sources : [];
      const logs = Array.isArray(check.search_log) ? check.search_log : [];
      const hasSource = sources.some(validSource) || (Array.isArray(check.publication_search_log) && check.publication_search_log.some(l=>validSource({url:l?.url,checked_at:l?.checked_at,claim:l?.outcome}))) || (Array.isArray(check.official_timeline) && check.official_timeline.some(e=>Array.isArray(e?.sources)&&e.sources.some(validSource)));
      if (hasSource || logs.some(x=>nonempty(x?.query) && validDate(x.checked_at) && nonempty(x.outcome))) documented = true;
      if (invalidKeys.has(key) || invalidSlots.has(id)) continue;
      if (check.status === 'not_applicable' && nonempty(check.reason)) skipped++;
      if ((check.status === 'verified' || check.status === 'discrepancy') &&
          nonempty(check.printed_value) && nonempty(check.official_value) &&
          compareField(check.field,check.printed_value,check.official_value) === check.status &&
          sources.some(x=>validSource(x) && x.claim.includes(check.official_value.trim())) &&
          (!nonempty(slots.get(id)?.original_text) || slots.get(id).original_text.includes(check.printed_value.trim()))) compared++;
    }
    coverage.compared_fields += compared;
    coverage.not_applicable_fields += skipped;
    if (documented) coverage.documented_search_slots++;
    if (compared && compared+skipped===entries.length) coverage.fully_compared_slots++;
    else if (compared) coverage.partially_compared_slots++;
    else if (documented) coverage.documented_unresolved_slots++;
    else coverage.no_documented_search_slots++;
  }
  coverage.unconfirmed_fields=coverage.expected_fields-coverage.compared_fields-coverage.not_applicable_fields;
  return { status: complete ? 'complete' : 'incomplete', complete, slot_count: manifest.length, check_count: seen.size, errors, pending, unresolved, comparisons, coverage, manifest_independently_verified: false };
}
function attachCoverageAudit(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) throw new TypeError('report must be an object');
  const manifest = report.advertiserManifest, checks = report.verificationChecks;
  const audit = manifest === undefined && checks === undefined
    ? { status: 'not_provided', complete: false, manifest_independently_verified: false }
    : auditCoverage(manifest, checks, report.reviewedAt, report.publication_date);
  if (Number.isInteger(report.page_count) && report.page_count > 0 && report.page_count <= 10000) {
    const present = new Set(), flagged = new Set();
    for (const slot of Array.isArray(manifest) ? manifest : []) {
      if (!Number.isInteger(slot?.page) || slot.page < 1 || slot.page > report.page_count || slot.review === 'rejected') continue;
      present.add(slot.page);
      if (slot.review !== 'approved' || !Number.isFinite(slot.extraction_confidence) ||
          slot.extraction_confidence < .6 || slot.flags?.length) flagged.add(slot.page);
    }
    const missing = [];
    for (let i = 1; i <= report.page_count; i++) if (!present.has(i)) missing.push(i);
    audit.pages = {expected:report.page_count, represented:present.size, missing, review:[...flagged]};
    if (missing.length || flagged.size) {
      audit.complete = false;
      audit.status = 'incomplete';
    }
  }
  // The supplied manifest is never independently compared with every PDF page.
  // Even a complete field checklist cannot certify the whole advertisement.
  if (!audit.complete || !audit.manifest_independently_verified) {
    const note = '【システム監査】PDF全枠の網羅性を独立確認できていないため、校閲未完了です。外部照合の実施状況は監査データを参照してください。';
    const summary = typeof report.summary === 'string' ? report.summary : '';
    const originalFinalVerdict = typeof report.originalFinalVerdict === 'string'
      ? report.originalFinalVerdict : (typeof report.finalVerdict === 'string' ? report.finalVerdict : '');
    return {
      ...report,
      finalVerdict: '掲載保留・校閲未完了',
      originalFinalVerdict,
      summary: summary.includes(note) ? summary : [summary, note].filter(Boolean).join('\n'),
      audit_v4: audit
    };
  }
  return { ...report, audit_v4: audit };
}
module.exports = { auditCoverage, attachCoverageAudit, compareField, explainComparison, FIELDS, ALL_FIELDS, observedFields, fieldsForSlot, missingContactTargets, validSource, validDate, currentSource, currentDate, phoneDigits, faxValueIn, checkKey, fieldTargets };
