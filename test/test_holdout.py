"""End-to-end randomized synthetic gate; predictions do not receive the key."""
import json
import tempfile
import unittest
from pathlib import Path

from tools.holdout import generate, predict
from tools.score_review import evaluate


class HoldoutTests(unittest.TestCase):
    def test_fresh_mock_search_and_comparison_without_answer_file(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)/'trial'
            generate(root)
            # Remove the key from the prediction directory until after the digest.
            key = Path(directory)/'held-back.json'
            (root/'key.json').rename(key)
            frozen = root/'frozen.json'
            digest = predict(root/'materials',frozen)
            result = evaluate(frozen,digest,key)
            self.assertEqual((result['matched'],result['ads'],result['extra_slots']),(30,30,0))
            self.assertEqual(result['expected'],{f:3 for f in ('company_name','representative','title','address','phone','fax','url')})
            self.assertEqual(result['hits'],result['expected'])
            self.assertEqual(result['false_alarms'],0)
            self.assertEqual(result['unknown_advertiser_rate'],1)  # No identity was approved.
            # A perfect detection score is not a completed proofreading audit.
            report = json.loads(frozen.read_text())['report']
            print('Fresh synthetic holdout:', json.dumps(result, ensure_ascii=False))
            self.assertFalse(report['audit_v4']['complete'])
            self.assertTrue(all(c['status']!='verified' for c in report['verificationChecks']))
