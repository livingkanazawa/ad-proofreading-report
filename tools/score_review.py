"""Blind scoring of frozen proofreading output. Never import the prediction pipeline."""
import hashlib
import json
import re
import sys
from collections import Counter
from pathlib import Path
from jsonschema import Draft202012Validator, FormatChecker
if __package__:
    from .evaluate import match, edits, compact
else:
    from evaluate import match, edits, compact

FIELDS = ('company_name', 'representative', 'title', 'address', 'phone', 'fax', 'url')
SCHEMA = Path(__file__).resolve().parents[1]/'v4'/'ground-truth.schema.json'


def rate(n, d):
    return n/d if d else None


def score(prediction, truth):
    validator = Draft202012Validator(json.loads(SCHEMA.read_text()), format_checker=FormatChecker())
    validator.validate(truth)
    if prediction['document_id'] != truth['document_id']:
        raise ValueError('document mismatch')
    if truth['dataset'] == 'real' and not re.fullmatch('[0-9a-f]{64}', truth['document_id']):
        raise ValueError('real annotations require a PDF SHA-256')
    report = prediction['report']
    ads = truth['ads']
    if truth['dataset'] == 'real' and 'annotation_scope' not in truth:
        raise ValueError('real keys must explicitly declare annotation_scope')
    scope = truth.get('annotation_scope', 'complete')
    if scope == 'marked_only' and any(not ad['errors'] for ad in ads):
        raise ValueError('marked-only keys must contain marked errors for every listed ad')
    slots = report['advertiserManifest']
    pairs = match(ads, slots)
    found = chars = distance = 0
    expected, hits = Counter(), Counter()
    misses, name_misses = [], []
    output = list(report['items'])
    consumed = set()
    preliminary_hits = []
    unresolved_marks = []
    has_ocr = any(s.get('ocr_text') is not None for s in slots)
    for i, ad in enumerate(ads):
        slot = pairs.get(i, {})
        if compact(slot.get('advertiser', '')) == compact(ad['advertiser']):
            found += 1
        else:
            name_misses.append(dict(page=ad['page'], bbox=ad['bbox'], slot=slot.get('slot_id'),
                                    cause='wrong_or_unknown_name' if slot else 'missing_slot'))
        if has_ocr and ad.get('text'):
            original = compact(ad['text'])
            chars += len(original)
            distance += edits(original, compact(slot.get('ocr_text') or ''))
        for error in ad['errors']:
            field = error['field']
            expected[field] += 1
            originals = {error['original'], *error.get('alternate_originals', [])}
            suggestions = {error['suggestion'], *error.get('alternate_suggestions', [])}
            found_items = [j for j, item in enumerate(output) if j not in consumed
                           and item['slot_id'] == slot.get('slot_id') and item['category'] == field
                           and item['original'] in originals and item['suggestion'] in suggestions]
            confirmed = next((j for j in found_items if output[j].get('origin') != 'current_snapshot'), None)
            mark = dict(page=ad['page'], bbox=ad['bbox'], slot=slot.get('slot_id'), **error)
            if confirmed is not None:
                hits[field] += 1
                consumed.add(confirmed)
            else:
                misses.append(mark)
                if found_items:
                    consumed.add(found_items[0])
                    preliminary_hits.append(mark)
                check_states = [c['status'] for c in report['verificationChecks']
                                if c['slot_id'] == slot.get('slot_id') and c['field'] == field]
                if not check_states or any(state not in ('verified','discrepancy') for state in check_states):
                    unresolved_marks.append(dict(mark, check_states=check_states))
    checks = report['verificationChecks']
    applicable = [c for c in checks if c['status'] != 'not_applicable' or not c.get('reason','').strip()]
    uncertain = sum(c['status'] not in ('verified','discrepancy') for c in applicable)
    unmatched = [dict(slot=item['slot_id'],field=item['category'],original=item['original'],
                      suggestion=item['suggestion']) for j,item in enumerate(output) if j not in consumed]
    exhaustive = scope == 'complete'
    return dict(dataset=truth['dataset'], annotation_scope=scope, ads=len(ads), matched=len(pairs),
                frame_recall=rate(len(pairs),len(ads)), name_misses=name_misses,
                missed_errors=misses, error_recall=rate(sum(hits.values()),sum(expected.values())),
                preliminary_hits=preliminary_hits, unresolved_marks=unresolved_marks,
                false_alarm_details=unmatched if exhaustive else None,
                unscored_findings=unmatched if not exhaustive else [],
                advertiser_recall=rate(found,len(ads)), extra_slots=len(slots)-len(pairs) if exhaustive else None,
                false_positive_advertisers=sum(bool(compact(s['advertiser'])) for s in slots)-found if exhaustive else None,
                factual_recall={f:rate(hits[f],expected[f]) for f in FIELDS},
                typo_recall=rate(hits['typo']+hits['omission'],expected['typo']+expected['omission']),
                expected=dict(expected), hits=dict(hits), false_alarms=len(unmatched) if exhaustive else None,
                ocr_cer=rate(distance,chars), ocr_chars=chars,
                unknown_advertiser_rate=rate(sum(s['review']!='approved' for s in slots),len(slots)),
                unresolved_rate=rate(uncertain,len(applicable)),
                unverifiable_rate=rate(sum(c['status']=='unverifiable' for c in applicable),len(applicable)))


def evaluate(filename, digest, key):
    content = filename.read_bytes()
    if hashlib.sha256(content).hexdigest() != digest:
        raise ValueError('prediction changed')
    return score(json.loads(content), json.loads(key.read_text(encoding='utf8')))


if __name__ == '__main__':
    print(json.dumps(evaluate(Path(sys.argv[1]), sys.argv[2], Path(sys.argv[3])), indent=2))
