'use strict';
/**
 * v4 advertiser verification coverage audit.
 * The manifest must be independently checked against the PDF. This module
 * cannot prove that every advertisement was extracted.
 */
const FIELDS = ['company_name', 'representative', 'title', 'address', 'phone'];
const TERMINAL = new Set(['verified', 'discrepancy', 'not_found', 'not_applicable']);
const STATES = new Set([...TERMINAL, 'not_started', 'searching', 'blocked', 'insufficient_evidence', 'unverifiable']);
const nonempty = value => typeof value === 'string' && !!value.trim();
function validDate(value) {
  if (!nonempty(value) || !/^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d))?$/.test(value)) return false;
  const day = value.slice(0, 10);
  return Number.isFinite(Date.parse(value)) && new Date(day).toISOString().startsWith(day);
}
function validSource(source) {
  if (!nonempty(source?.claim) || !validDate(source.checked_at) ||
      !nonempty(source.url) || !/^https?:\/\/[^/\s]/i.test(source.url) || /\s/.test(source.url)) return false;
  try {
    const url = new URL(source.url);
    return !!url.hostname && !url.username && !url.password;
  } catch { return false; }
}
function compareField(field, printed, official) {
  if (!nonempty(printed) || !nonempty(official)) return 'unverifiable';
  const normalize = value => value.trim().replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  let a = normalize(printed), b = normalize(official);
  if (field === 'phone') {
    const digits = value => value.replace(/[\s()（）‐‑－-]/g, '');
    a = digits(a);
    b = digits(b);
    if (!/^\d+$/.test(a) || !/^\d+$/.test(b)) return 'unverifiable';
  }
  return a === b ? 'verified' : 'discrepancy';
}

function explainComparison(field, printed, official) {
  const status = compareField(field, printed, official);
  let reason;
  if (status === 'unverifiable') reason = '値が不足しているか、電話番号を数字列に変換できません';
  else if (status === 'discrepancy') reason = '許容した書式差を除いても文字が異なります。異体字や略称は要確認です';
  else if (printed === official) reason = '原稿値と公式値が完全一致しました';
  else reason = field === 'phone' ? '全角数字と区切り記号を正規化すると一致しました' : '前後の空白と全角数字を正規化すると一致しました';
  return {status, reason};
}

function auditCoverage(manifest, checks) {
  if (!Array.isArray(manifest) || !Array.isArray(checks)) {
    return { status: 'incomplete', complete: false, errors: [{ code: 'invalid_input' }], pending: [] };
  }
  const comparisons = [];
  const errors = [], pending = [], unresolved = [], ids = new Set(), seen = new Set();
  for (const slot of manifest) {
    if (!slot || typeof slot.slot_id !== 'string' || !slot.slot_id.trim() || ids.has(slot.slot_id)) {
      errors.push({ code: 'invalid_or_duplicate_slot', slot_id: slot?.slot_id });
    } else {
      ids.add(slot.slot_id);
      if (typeof slot.advertiser !== 'string' || !slot.advertiser.trim()) errors.push({ code: 'missing_advertiser', slot_id: slot.slot_id });
    }
  }
  if (!manifest.length) errors.push({ code: 'empty_manifest' });
  for (const check of checks) {
    const key = `${check?.slot_id}:${check?.field}`;
    if (!ids.has(check?.slot_id) || !FIELDS.includes(check?.field) || !STATES.has(check?.status)) {
      errors.push({ code: 'invalid_check', key }); continue;
    }
    if (seen.has(key)) errors.push({ code: 'duplicate_check', key });
    seen.add(key);
    if (!TERMINAL.has(check.status)) pending.push({ code: 'unfinished', key, status: check.status });
    if (check.status === 'verified' || check.status === 'discrepancy') {
      if (check.printed_value !== undefined || check.official_value !== undefined) {
        const comparison = explainComparison(check.field, check.printed_value, check.official_value);
        comparisons.push({key, ...comparison});
        const expected = comparison.status;
        if (expected !== check.status) errors.push({ code: 'comparison_conflict', key, expected });
      }
      const sources = Array.isArray(check.sources) ? check.sources : [];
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
    if (check.status === 'not_applicable' && !(typeof check.reason === 'string' && check.reason.trim())) {
      errors.push({ code: 'missing_not_applicable_reason', key });
    }
  }
  for (const slot of manifest) {
    if (!slot || !ids.has(slot.slot_id)) continue;
    const fields = slot.applicable_fields === undefined ? FIELDS : slot.applicable_fields;
    if (!Array.isArray(fields) || !fields.length || fields.some(f => !FIELDS.includes(f)) || new Set(fields).size !== fields.length) {
      errors.push({ code: 'invalid_applicable_fields', slot_id: slot.slot_id }); continue;
    }
    for (const check of checks) {
      if (check?.slot_id === slot.slot_id && FIELDS.includes(check.field) && !fields.includes(check.field)) errors.push({ code: 'check_outside_applicable_fields', key: `${slot.slot_id}:${check.field}` });
    }
    for (const field of fields) {
      const key = `${slot.slot_id}:${field}`;
      if (!seen.has(key)) pending.push({ code: 'missing_check', key });
    }
  }
  // A documented failure to find official information is not a completed verification.
  // Keep it distinct from missing records, but never allow it to certify all fields.
  const complete = !errors.length && !pending.length && !unresolved.length;
  return { status: complete ? 'complete' : 'incomplete', complete, slot_count: manifest.length, check_count: seen.size, errors, pending, unresolved, comparisons, manifest_independently_verified: false };
}
function attachCoverageAudit(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) throw new TypeError('report must be an object');
  const manifest = report.advertiserManifest, checks = report.verificationChecks;
  const audit = manifest === undefined && checks === undefined
    ? { status: 'not_provided', complete: false, manifest_independently_verified: false }
    : auditCoverage(manifest, checks);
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
module.exports = { auditCoverage, attachCoverageAudit, compareField, explainComparison, FIELDS, validSource, validDate };
