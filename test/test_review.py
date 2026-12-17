import json
import subprocess
import tempfile
import unittest
from pathlib import Path

import fitz
from jsonschema import ValidationError
from tools.prepare_review import prepare
from tools.score_review import evaluate, score

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = ROOT/'test'/'fixtures'


def freeze(source, output):
    return subprocess.run(['node', str(ROOT/'tools'/'freeze.cjs'), str(source), str(output)],
                          check=True, capture_output=True, text=True).stdout.strip()


class ReviewTests(unittest.TestCase):
    def test_frozen_fixture_and_independent_key(self):
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp)/'frozen.json'
            digest = freeze(FIXTURES/'review.json', output)
            with self.assertRaises(subprocess.CalledProcessError):
                freeze(FIXTURES/'review.json', output)
            result = evaluate(output, digest, FIXTURES/'key.json')
            self.assertEqual(result['advertiser_recall'], 1/3)
            self.assertEqual(result['extra_slots'], 1)
            self.assertEqual(result['factual_recall']['representative'], 1)
            self.assertEqual(result['factual_recall']['address'], 0)
            self.assertIsNone(result['factual_recall']['phone'])
            self.assertEqual(result['typo_recall'], 1)
            self.assertEqual(result['false_alarms'], 1)
            self.assertEqual(result['ocr_cer'], .4)
            self.assertEqual(result['unverifiable_rate'], 1/15)
            with self.assertRaises(ValidationError):
                score({}, {'dataset':'real'})
            output.write_text('{}')
            with self.assertRaisesRegex(ValueError, 'prediction changed'):
                evaluate(output, digest, Path(tmp)/'does-not-exist')

    def test_pdf_to_approved_comparison(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            pdf = folder/'test.pdf'
            with fitz.open() as doc:
                page = doc.new_page()
                page.draw_rect((10, 10, 250, 160))
                page.insert_text((20, 55), '株式会社見本', fontname='japan', fontsize=20)
                page.insert_text((20, 95), '000-1111-2222')
                doc.save(pdf)
            data = prepare(pdf)
            slot, = data['slots']
            self.assertEqual(slot['advertiser'], '株式会社見本')
            self.assertEqual(slot['review'], 'candidate')
            self.assertIn('000-1111-2222', slot['original_text'])
            slot['review'] = 'approved'
            data['facts'].append(dict(slot_id=slot['slot_id'], field='phone',
                                      printed_value='000-1111-2222', official_value='000-1111-2223',
                                      sources=[dict(url='https://example.invalid/contact',
                                                    checked_at=data['reviewedAt'], claim='000-1111-2223')]))
            source = folder/'input.json'
            source.write_text(json.dumps(data))
            output = folder/'result.json'
            freeze(source, output)
            result = json.loads(output.read_text())
            item, = result['report']['items']
            self.assertEqual(item['suggestion'], '000-1111-2223')
            self.assertEqual(item['bbox'], slot['bbox'])
            self.assertFalse(result['report']['audit_v4']['complete'])
