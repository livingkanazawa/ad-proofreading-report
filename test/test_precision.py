import tempfile
import unittest
from pathlib import Path
from tools.synthetic import generate
from tools.pdf_inventory import extract_inventory, draft
from tools.layout import names
from tools.evaluate import score
import json


class PrecisionTests(unittest.TestCase):
    def test_grid_gutters_and_vertical(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            generate(folder)
            truth = json.loads((folder/'truth.json').read_text(encoding='utf8'))
            inventory = extract_inventory(folder/'ads.pdf')
            result = score(truth, inventory)
            self.assertEqual((result['matched'], result['excess']), (16, 0))
            self.assertIsNone(result['cer'])
            self.assertEqual(len(draft(inventory)['verificationChecks']), 80)
            self.assertEqual(inventory['pages'][0]['confirmed_advertiser_count'], 0)
            self.assertIn('unreadable', inventory['pages'][1]['slot_candidates'][0]['flags'])

    def test_no_credit_for_duplicates_cross_page_or_bad_ocr(self):
        ad = dict(page=1, bbox=[0, 0, 50, 50], advertiser='山大学', text='山大学', official_name='山田大学')
        pred = dict(bbox=ad['bbox'], advertiser_candidates=['大大学'], selected_ocr_text='大大学')
        result = score([ad, dict(ad, page=2)], dict(ocr_language='jpn', pages=[
            dict(page=1, slot_candidates=[pred, pred])]))
        self.assertEqual((result['matched'], result['excess']), (1, 1))
        self.assertEqual(result['missed_advertisers'], 2)
        self.assertEqual(result['cer'], 4/6)
        self.assertEqual(result['error_recall'], 0)

    def test_names_do_not_promote_contacts(self):
        self.assertEqual(names(['代表取締役 山田太郎', '住所 見本市中央大学', '地域に笑顔を',
                                '株式会社 見本', '北山協会', '株式会社見本']),
                         ['株式会社見本', '北山協会'])

    def test_trade_name_needs_contact_context(self):
        from tools.layout import trade_names
        self.assertEqual(trade_names(['星の薬局', '電話 000-0000']), ['星の薬局'])
        self.assertEqual(trade_names(['星の薬局', '街を元気に']), [])
