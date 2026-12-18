"""Local PDF -> compact review input. No external calls."""
import argparse
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
if __package__:
    from .pdf_inventory import extract_inventory
else:
    from pdf_inventory import extract_inventory


def prepare(path, ocr=None):
    inventory = extract_inventory(path, ocr)
    slots = []
    for page in inventory['pages']:
        for c in page['slot_candidates']:
            text = c['selected_ocr_text']
            native = '\n'.join(line['text'] for line in c['lines'])
            scores = [w['confidence'] for key in ('ocr', 'vertical_ocr', 'retry_ocr')
                      for w in c.get(key, {}).get('words', [])]
            flags = list(c['flags'])
            if page['warnings']:
                flags.append('check_layout')
            slots.append(dict(slot_id=c['slot_id'], page=page['page'], bbox=c['bbox'],
                              original_text=native or text, ocr_text=text if ocr else None,
                              advertiser=next(iter(c['advertiser_candidates']), ''),
                              extraction_confidence=max(0, min(scores))/100 if scores else None,
                              review='candidate', flags=flags))
    return dict(page_count=inventory['page_count'], document_id=hashlib.sha256(path.read_bytes()).hexdigest(), slots=slots,
                reviewedAt=datetime.now(timezone.utc).isoformat(timespec='seconds'), facts=[], edits=[])


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('pdf', type=Path)
    parser.add_argument('--ocr')
    args = parser.parse_args()
    print(json.dumps(prepare(args.pdf, args.ocr), ensure_ascii=False, indent=2))
