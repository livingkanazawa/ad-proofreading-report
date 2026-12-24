"""Import human-marked PDF squares into a review key. No embedded actions are executed."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path

import fitz
from jsonschema import Draft202012Validator, FormatChecker


def import_key(original, marked, reviewer, dataset, annotation_scope=None):
    if dataset == 'real' and annotation_scope is None:
        raise ValueError('real keys must explicitly declare annotation_scope')
    ads = []
    with fitz.open(original) as pdf, fitz.open(marked) as answers:
        if len(pdf) != len(answers):
            raise ValueError('Answer PDF page count mismatch')
        for page in answers:
            source = pdf[page.number]
            if source.rect != page.rect or source.rotation != page.rotation:
                raise ValueError('Answer PDF page geometry mismatch')
            count = 0
            for note in page.annots():
                if note.type[0] != fitz.PDF_ANNOT_SQUARE:
                    continue
                payload = json.loads(note.info['content'])
                if not isinstance(payload, dict) or set(payload) - {'advertiser','errors','text'}:
                    raise ValueError('Invalid answer annotation')
                box = note.rect & (source.rect * source.derotation_matrix)
                if box.is_empty:
                    raise ValueError('Empty annotation')
                ads.append(dict(page=page.number+1, bbox=list(box), **payload))
                count += 1
            if count == 0:
                raise ValueError(f'No square annotations on page {page.number+1}. Review manually.')
    key = dict(document_id=hashlib.sha256(original.read_bytes()).hexdigest(),
               reviewed_at=datetime.now(timezone.utc).isoformat(timespec='seconds'),
               reviewer=reviewer, dataset=dataset, ads=ads)
    if annotation_scope is not None:
        key['annotation_scope'] = annotation_scope
    schema = Path(__file__).resolve().parents[1]/'v4'/'ground-truth.schema.json'
    Draft202012Validator(json.loads(schema.read_text()), format_checker=FormatChecker()).validate(key)
    return key


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('original', type=Path)
    parser.add_argument('marked', type=Path)
    parser.add_argument('--reviewer', required=True)
    parser.add_argument('--dataset', choices=['real','synthetic'], required=True)
    parser.add_argument('--annotation-scope', choices=['complete','marked_only'],
                        help='required for real keys: complete review or marked errors only')
    print(json.dumps(import_key(**vars(parser.parse_args())), ensure_ascii=False, indent=2))
