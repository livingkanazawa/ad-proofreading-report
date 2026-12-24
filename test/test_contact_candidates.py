"""Conservative supplemental contact candidates, with no site requests."""
import unittest
from tools.official import profile, printed_values, enrich


class ContactCandidates(unittest.TestCase):
    def test_explicit_numbers_and_case_preserving_url(self):
        data = profile('<dl><dt>電話番号</dt><dd>099-123-4567</dd>'
                       '<dt>ＦＡＸ番号</dt><dd>099-123-4568</dd>'
                       '<dt>Webサイト</dt><dd>https://example.invalid/Home?a=1&amp;b=2</dd></dl>')
        self.assertEqual(data['phone'], {'099-123-4567'})
        self.assertEqual(data['fax'], {'099-123-4568'})
        self.assertEqual(data['url'], {'https://example.invalid/Home?a=1&b=2'})
        data = printed_values('電話 099-123-4567 FAX 099-123-4568\nURL https://example.invalid/Home')
        self.assertEqual(data, dict(phone='099-123-4567', fax='099-123-4568', url='https://example.invalid/Home'))

    def test_bad_or_ambiguous_printed_contacts_do_not_become_candidates(self):
        for value in ['FAX 099-123-4567X', 'FAX 099-123-45678X',
                      'FAX 099-123-4567\nFAX 099-123-4568',
                      '電話 099-123-4567']:
            self.assertNotIn('fax', printed_values(value))
        for value in ['URL https://example.invalid/Home 続き',
                      'URL https://example.invalid\nURL www.other.invalid',
                      'URL https://user@example.invalid', 'URL https://example.invalid:99999']:
            self.assertNotIn('url', printed_values(value))
        parsed = profile('<dl><dt>FAX</dt><dd>電話 099-123-4567</dd>'
                         '<dt>URL</dt><dd>https://example.invalid 詳細</dd></dl>')
        self.assertEqual(parsed['fax'], set())
        self.assertEqual(parsed['url'], set())

    def test_approved_legacy_enrich_keeps_five_fields(self):
        name = '株式会社見本'
        doc = '<dl><dt>会社名</dt><dd>株式会社見本</dd><dt>FAX</dt><dd>099-123-4567</dd><dt>URL</dt><dd>https://example.invalid/</dd></dl>'
        review = dict(slots=[dict(slot_id='A', advertiser=name, review='approved', original_text=name)])
        facts = enrich(review, {'A':dict(advertiser=name, urls=['https://example.invalid/'])}, lambda _:doc)['facts']
        self.assertEqual(len(facts),5)
        self.assertNotIn('fax', [f['field'] for f in facts])
