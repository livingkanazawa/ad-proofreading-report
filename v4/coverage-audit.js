'use strict';
/**
 * v4 advertiser verification coverage audit.
 * The manifest must be independently checked against the PDF. This module
 * cannot prove that every advertisement was extracted.
 */
const FIELDS = ['company_name', 'representative', 'title', 'address', 'phone'];
const TERMINAL = new Set(['verified', 'discrepancy', 'not_found', 'not_applicable']);
const STATES = new Set([...TERMINAL, 'not_started', 'searching', 'blocked']);
function auditCoverage(manifest, checks) {
  if (!Array.isArray(manifest) || !Array.isArray(checks)) {
    return { status: 'incomplete', complete: false, errors: [{ code: 'invalid_input' }], pending: [] };
  }
  const errors = [], pending = [], ids = new Set(), seen = new Set();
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
      const sources = Array.isArray(check.sources) ? check.sources : [];
      if (!sources.some(s => s && /^https?:\/\/[^\s/]+/i.test(s.url || '') && /^\d{4}-\d{2}-\d{2}$/.test(s.checked_at || '') && typeof s.claim === 'string' && s.claim.trim())) {
        errors.push({ code: 'missing_evidence', key });
      }
    }
    if (check.status === 'not_found') {
      const logs = Array.isArray(check.search_log) ? check.search_log : [];
      const distinct = new Set(logs.filter(x => x && x.query && x.checked_at && x.outcome).map(x => x.query.trim()));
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
  const complete = !errors.length && !pending.length;
  return { status: complete ? 'complete' : 'incomplete', complete, slot_count: manifest.length, check_count: seen.size, errors, pending, manifest_independently_verified: false };
}
function attachCoverageAudit(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) throw new TypeError('report must be an object');
  const manifest = report.advertiserManifest, checks = report.verificationChecks;
  if (manifest === undefined && checks === undefined) {
    return { ...report, audit_v4: { status: 'not_provided', complete: false, manifest_independently_verified: false } };
  }
  return { ...report, audit_v4: auditCoverage(manifest, checks) };
}
module.exports = { auditCoverage, attachCoverageAudit, FIELDS };
