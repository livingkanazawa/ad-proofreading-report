"""Score inventory against independent annotations without sending any data."""
import json
import sys
import subprocess
from pathlib import Path
import fitz


def compact(text):
    return ''.join(text.split())


def edits(a, b):
    row = list(range(len(b)+1))
    for i, x in enumerate(a, 1):
        nxt = [i]
        for j, y in enumerate(b, 1):
            nxt.append(min(row[j]+1, nxt[-1]+1, row[j-1]+(x != y)))
        row = nxt
    return row[-1]


def match(truth, predictions):
    # Maximum cardinality one-to-one assignment. Names never affect matching.
    edges = []
    for ad in truth:
        a = fitz.Rect(ad['bbox'])
        if a.is_empty or not compact(ad['advertiser']):
            raise ValueError('Each annotation needs a valid bbox and advertiser')
        scores = []
        for j, pred in enumerate(predictions):
            if pred['page'] != ad['page']:
                continue
            b = fitz.Rect(pred['bbox'])
            area = (a & b).get_area()
            iou = area / (a.get_area()+b.get_area()-area)
            if iou >= .5:
                scores.append((iou, j))
        edges.append(sorted(scores, reverse=True))
    owners = {}

    def assign(i, visited):
        for _, j in edges[i]:
            if j in visited:
                continue
            visited.add(j)
            if j not in owners or assign(owners[j], visited):
                owners[j] = i
                return True
        return False

    for i in range(len(truth)):
        assign(i, set())
    return {i: predictions[j] for j, i in owners.items()}


def score(truth, inventory):
    candidates = [dict(c, page=p['page']) for p in inventory['pages'] for c in p['slot_candidates']]
    matches = match(truth, candidates)
    correct = chars = errors = detected = injected = false_alarms = 0
    checks = [dict(field='company_name', printed_value=(matches.get(i, {}).get('advertiser_candidates') or [''])[0],
                   official_value=ad.get('official_name')) for i, ad in enumerate(truth)]
    process = subprocess.run(['node', str(Path(__file__).with_name('compare.cjs'))],
                             input=json.dumps(checks), capture_output=True, text=True, check=True)
    comparisons = json.loads(process.stdout)
    misses = []
    for i, ad in enumerate(truth):
        pred = matches.get(i, {})
        options = pred.get('advertiser_candidates', [])
        name = compact(options[0]) if options else ''
        actual = compact(ad['advertiser'])
        if name == actual:
            correct += 1
        else:
            misses.append({'index': i, 'page': ad['page'], 'slot': pred.get('slot_id'), 'prediction': name})
        if ad.get('text') and inventory.get('ocr_language'):
            text = compact(ad['text'])
            chars += len(text)
            errors += edits(text, compact(pred.get('selected_ocr_text', '')))
        if ad.get('official_name'):
            official = compact(ad['official_name'])
            flagged = comparisons[i]['status'] == 'discrepancy'
            if actual != official:
                injected += 1
                # A coincidental disagreement caused by bad OCR is not a true hit.
                detected += int(name == actual and flagged)
            elif flagged:
                false_alarms += 1
    return dict(total=len(truth), matched=len(matches), excess=len(candidates)-len(matches),
                recall=len(matches)/len(truth) if truth else None,
                name_correct=correct, accuracy=correct/len(truth) if truth else None,
                missed_advertisers=len(misses), misses=misses,
                char_errors=errors if chars else None, chars=chars, cer=errors/chars if chars else None,
                seeded=injected, found=detected, false_alarms=false_alarms,
                error_recall=detected/injected if injected else None)


if __name__ == '__main__':
    print(json.dumps(score(*(json.loads(Path(p).read_text(encoding='utf8')) for p in sys.argv[1:])),
                     indent=2, ensure_ascii=False))
