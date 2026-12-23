import tempfile
import unittest
from pathlib import Path

import fitz

from tools.layout import display_identity_candidates
from tools.prepare_review import prepare


def line(text, x, y, vertical=True, ambiguous=False):
    return dict(text=text, bbox=[x,y,x+10,y+60] if vertical else [x,y,x+110,y+10],
                vertical=vertical, ambiguous_vertical=ambiguous)


class DisplayIdentityTests(unittest.TestCase):
    def test_non_corporate_headings_from_distinct_columns(self):
        for name, role in [
            ('見本会計','代表税理士見本太郎'),
            ('ホテル架空の森','総支配人架空太郎'),
            ('春風アドバイザリーグループ','司法書士春風花子'),
            ('公認会計士見本太郎事務所','公認会計士見本太郎'),
            ('架空みどり法律事務所','弁護士架空花子'),
        ]:
            with self.subTest(name=name):
                # Input order is not reading order in some DTP PDFs.
                lines = [line(role,60,30),line('見本市緑町一丁目二番地',20,30),line(name,90,10)]
                found, = display_identity_candidates(lines)
                self.assertEqual(found['value'],name)
                self.assertEqual(found['line_index'],2)
                self.assertEqual(found['role_line_indices'],[0])
                self.assertEqual(found['contact_line_indices'],[1])
                self.assertEqual(found['status'],'visual_review_required')

    def test_event_location_and_unsupported_or_ambiguous_headings_are_not_promoted(self):
        name=line('ホテル架空の森',90,10)
        role=line('総支配人架空太郎',60,30)
        contact=line('電話（〇七六）一二三―四五六七',20,30)
        self.assertEqual(display_identity_candidates([name,contact]),[])
        self.assertEqual(display_identity_candidates([name,role]),[])
        self.assertEqual(display_identity_candidates([name,role,contact,line('会場はこちら',80,10)]),[])
        self.assertEqual(display_identity_candidates([{**name,'ambiguous_vertical':True},role,contact]),[])
        self.assertEqual(display_identity_candidates([name,role,line('電話番号',120,30)]),[])
        self.assertEqual(display_identity_candidates([line('地域に笑顔を',90,10),role,contact]),[])
        self.assertEqual(display_identity_candidates([line('ホテル',90,10),role,contact]),[])

    def test_pdf_heading_remains_candidate_and_exact_ink_is_preserved(self):
        with tempfile.TemporaryDirectory() as directory, fitz.open() as doc:
            pdf=Path(directory)/'example.pdf'
            page=doc.new_page(width=240,height=160)
            page.draw_rect((10,10,230,150))
            page.insert_text((20,45),'架空みどり法律事務所',fontname='japan',fontsize=15)
            page.insert_text((20,80),'弁護士見本太郎',fontname='japan',fontsize=12)
            page.insert_text((20,120),'見本市緑町一丁目二番地',fontname='japan',fontsize=10)
            doc.save(pdf)
            slot, = prepare(pdf)['slots']
            self.assertEqual(slot['advertiser'],'架空みどり法律事務所')
            self.assertIn(slot['advertiser'],slot['original_text'])
            self.assertIn('native_display_identity',slot['flags'])
            self.assertEqual(slot['review'],'candidate')

    def test_joint_association_ad_keeps_every_native_name_as_a_provisional_target(self):
        names=['架空県緑町協同組合','東部見本協同組合連合会','合同架空共済組合',
               '見本共済協同組合連合会','春風信用基金協会北支所']
        with tempfile.TemporaryDirectory() as directory, fitz.open() as doc:
            pdf=Path(directory)/'joint.pdf'
            page=doc.new_page(width=320,height=265)
            page.draw_rect((10,10,310,255))
            for i,name in enumerate(names):
                page.insert_text((20,40+40*i),name,fontname='japan',fontsize=15)
            doc.save(pdf)
            slot, = prepare(pdf)['slots']
            self.assertEqual(slot['review'],'candidate')
            self.assertIn('multiple_native_identities',slot['flags'])
            self.assertEqual([t['printed_value'] for t in slot['field_targets']],names)
            self.assertTrue(all(t['printed_value'] in slot['original_text'] for t in slot['field_targets']))
