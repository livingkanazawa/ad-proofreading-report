import unittest

from tools.layout import names
from tools.native_text import reconstruct_native_lines


def fragment(text, x, y, w=10, h=None, direction=(0, 1), wmode=1):
    return {"bbox": (x-w/2, y, x+w/2, y+(w if h is None else h)),
            "wmode": wmode, "dir": direction, "spans": [{"text": text}]}


class NativeTextTests(unittest.TestCase):
    def test_reading_order_changes_neither_characters_nor_source_fragments(self):
        raw = [fragment("𠮷", 80, 52, 15), fragment("田", 80, 65, 15),
               fragment("株", 80, 2), fragment("式", 80, 13),
               fragment("会", 80, 24), fragment("社", 80, 35),
               fragment("道", 80, 78, 15), fragment("路", 80, 91, 15)]
        lines, source, merges = reconstruct_native_lines(raw)
        self.assertEqual([line["text"] for line in lines], ["株式会社𠮷田道路"])
        self.assertEqual(names([line["text"] for line in lines]), ["株式会社𠮷田道路"])
        self.assertEqual([f["text"] for f in source], [r["spans"][0]["text"] for r in raw])
        self.assertEqual(merges, 7)

    def test_tight_kerning_does_not_skip_overlapping_glyphs(self):
        raw = [fragment(ch, 40, y, 17) for ch, y in zip("株式会社メープルハウス",
                   [0, 11, 22, 33, 54, 70, 86, 101, 116, 131, 148])]
        lines, _, _ = reconstruct_native_lines(raw)
        self.assertEqual([l["text"] for l in lines], ["株式会社メープルハウス"])
        self.assertFalse(lines[0]["ambiguous_vertical"])

    def test_adjacent_columns_and_rotated_latin_remain_distinct(self):
        raw = [fragment("電", 10, 2), fragment("金", 20, 2),
               fragment("話", 10, 13), fragment("沢", 20, 13),
               fragment("〇", 10, 24), fragment("市", 20, 24),
               fragment("ABC", 5, 1, direction=(0,-1), wmode=0),
               fragment("横書き", 40, 80, direction=(1,0), wmode=0)]
        lines, _, _ = reconstruct_native_lines(raw)
        self.assertEqual([l["text"] for l in lines], ["電話〇", "金沢市", "ABC", "横書き"])
        self.assertTrue(lines[2]["vertical"])
        self.assertFalse(lines[3]["vertical"])

    def test_large_gap_never_promotes_a_partial_native_name(self):
        raw = [fragment(ch, 40, y) for ch, y in zip("株式会社見本", [0,10,20,30,40,105])]
        lines, _, _ = reconstruct_native_lines(raw)
        self.assertEqual([l["text"] for l in lines], ["株式会社見", "本"])
        self.assertTrue(all(l["ambiguous_vertical"] for l in lines))
        self.assertEqual(names([l["text"] for l in lines if not l["ambiguous_vertical"]]), [])

    def test_competing_glyphs_do_not_disappear(self):
        raw = [fragment("甲", 40, 0), fragment("乙", 40, 0), fragment("丙", 40, 10)]
        lines, source, _ = reconstruct_native_lines(raw)
        self.assertCountEqual([f["text"] for f in source], ["甲", "乙", "丙"])
        self.assertCountEqual([f["text"] for f in lines], ["甲", "乙", "丙"])
        self.assertTrue(all(l["ambiguous_vertical"] for l in lines))


if __name__ == "__main__":
    unittest.main()


class BoundaryAndGappedNameTests(unittest.TestCase):
    def test_vertical_boundary_glyph_is_owned_once_and_horizontal_conflict_is_retained(self):
        from tools.native_text import partition_native_lines
        def raw(text,b,wmode=1,direction=(0,1)):
            return {'bbox':b,'dir':direction,'wmode':wmode,
                    'spans':[{'size':10,'chars':[{'c':text,'bbox':b,'origin':(b[0],b[3])}]}]}
        a=(0,0,60,100); b=(0,110,60,210)
        boxes={a:{'compound_frame'},b:{'compound_frame'}}
        lines,recovered,orphan,ambiguous=partition_native_lines([
            raw('建',(10,96,20,106)),raw('隣',(10,120,20,130)),
            raw('外',(80,50,90,60),0,(1,0))],boxes)
        self.assertEqual([line['spans'][0]['text'] for line in lines[a]],['建'])
        self.assertEqual([line['spans'][0]['text'] for line in lines[b]],['隣'])
        self.assertEqual(recovered[a],1)
        self.assertEqual(orphan[0][0]['spans'][0]['text'],'外')
        self.assertEqual(ambiguous,0)
        # Anchor and center in different adjoining frames: do not guess.
        b=(0,100,60,200)
        lines,_,orphans,ambiguous=partition_native_lines([raw('境',(10,96,20,108))],{a:{'frame'},b:{'frame'}})
        self.assertFalse(lines)
        self.assertEqual(ambiguous,1)
        self.assertTrue(orphans[0][1])

    def test_gapped_legal_name_candidate_preserves_unmodified_native_lines(self):
        from tools.native_text import gapped_organization_candidates
        from tools.layout import NAME, CONTACT
        def suggestions(raw):
            lines,_,_=reconstruct_native_lines(raw)
            return lines,gapped_organization_candidates(lines,NAME,CONTACT)
        lines,candidates=suggestions([fragment("株式会社見",40,5,10,50),fragment("本",40,100)])
        self.assertEqual([l['text'] for l in lines],['株式会社見','本'])
        self.assertEqual(candidates,[{'value':'株式会社見本','line_indices':[0,1],'status':'visual_review_required'}])
        _,candidates=suggestions([fragment("株式会社見",40,5,10,50),fragment("本",60,100)])
        self.assertEqual(candidates,[])
        _,candidates=suggestions([fragment("株式会社見",40,5,10,50),fragment("本",40,100),fragment("有限会社別",40,125,10,50)])
        self.assertEqual(candidates,[])

    def test_generated_vertical_pdf_recovers_last_glyph_without_extra_ad(self):
        from pathlib import Path
        import tempfile
        import fitz
        from tools.pdf_inventory import extract_inventory
        with tempfile.TemporaryDirectory() as directory, fitz.open() as doc:
            path=Path(directory)/'vertical.pdf'
            p=doc.new_page(width=150,height=310)
            p.draw_rect((10,10,120,150))
            p.draw_rect((10,165,120,300))
            p.insert_font(fontname='japan',wmode=1)
            # The last glyph metric box extends below the upper frame.
            p.insert_text((80,20),'株式会社見',fontname='japan',fontsize=14)
            p.insert_text((80,131.5),'本',fontname='japan',fontsize=14)
            p.insert_text((80,180),'株式会社別',fontname='japan',fontsize=14)
            doc.save(path)
            page=extract_inventory(path)['pages'][0]
            self.assertEqual(len(page['slot_candidates']),2)
            first,second=page['slot_candidates']
            self.assertIn('native_boundary_recovered',first['flags'])
            self.assertIn('株式会社見本',first['advertiser_candidates'])
            self.assertIn('株式会社別',second['advertiser_candidates'])
            self.assertNotIn('本',''.join(l['text'] for l in second['lines']))
