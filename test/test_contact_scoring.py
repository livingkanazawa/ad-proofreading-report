"""Supplemental contact fields must be evaluated independently."""
import unittest
from tools.score_review import score

class ContactScoringTests(unittest.TestCase):
    def test_fax_and_url_recall_are_separate(self):
        truth=dict(document_id='contact-demo',dataset='synthetic',reviewer='tester',
                   reviewed_at='2026-12-22T08:00:00Z',ads=[
                     dict(page=1,bbox=[10,10,200,100],advertiser='見本社',errors=[
                       dict(field='fax',original='076-111-2223',suggestion='076-111-2224'),
                       dict(field='url',original='https://example.invalid/Event',suggestion='https://example.invalid/event')])])
        prediction=dict(document_id='contact-demo',report=dict(
            advertiserManifest=[dict(slot_id='A',page=1,bbox=[10,10,200,100],advertiser='見本社',review='approved')],
            verificationChecks=[],items=[dict(slot_id='A',category='fax',original='076-111-2223',suggestion='076-111-2224')]))
        result=score(prediction,truth)
        self.assertEqual(result['factual_recall']['fax'],1)
        self.assertEqual(result['factual_recall']['url'],0)
        self.assertEqual(result['error_recall'],.5)
        self.assertEqual(result['missed_errors'][0]['field'],'url')
