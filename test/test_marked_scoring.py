import json
import unittest
from pathlib import Path
from tools.score_review import score

FIXTURES = Path(__file__).resolve().parent/'fixtures'


class MarkedScoringTests(unittest.TestCase):
    def test_marked_only_key_preserves_unscored_and_preliminary_findings(self):
        truth=json.loads((FIXTURES/'key.json').read_text())
        truth['annotation_scope']='marked_only'
        truth['ads']=truth['ads'][:1]
        truth['ads'][0]['errors'][0]['alternate_suggestions']=['髙 橋']
        slot=dict(slot_id='A',page=1,bbox=[0,0,200,100],advertiser='見本株式会社',review='approved')
        other=dict(slot_id='B',page=1,bbox=[200,0,400,100],advertiser='別の広告',review='approved')
        prediction=dict(document_id=truth['document_id'],report=dict(advertiserManifest=[slot,other],
            verificationChecks=[dict(slot_id='A',field='representative',status='insufficient_evidence')],
            items=[
                dict(slot_id='A',category='representative',original='高橋',suggestion='髙 橋',origin='current_snapshot'),
                dict(slot_id='A',category='typo',original='売売',suggestion='売出',origin='ai'),
                dict(slot_id='B',category='address',original='南町',suggestion='北町',origin='comparison')
            ]))
        result=score(prediction,truth)
        self.assertEqual(result['error_recall'],.5)
        self.assertEqual(len(result['preliminary_hits']),1)
        self.assertEqual(len(result['unresolved_marks']),1)
        self.assertEqual(len(result['unscored_findings']),1)
        self.assertIsNone(result['false_alarms'])
        self.assertIsNone(result['extra_slots'])
        prediction['report']['items'][0]['origin']='comparison'
        prediction['report']['verificationChecks'][0]['status']='discrepancy'
        result=score(prediction,truth)
        self.assertEqual(result['error_recall'],1)
        self.assertEqual(len(result['preliminary_hits']),0)
