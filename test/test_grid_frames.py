"""Repeated printed frames are review areas, not certified advertisements."""
import unittest
import fitz
from tools.layout import aligned_frame_grids, proposals

def frame_grid():
    return {(20+x*130,30+y*75,140+x*130,95+y*75):{'frame'}
            for x in range(2) for y in range(3)}

class RepeatedGridTests(unittest.TestCase):
    def test_complete_separated_grid_and_near_duplicate(self):
        frames = frame_grid()
        duplicate = (20.3,30.3,139.7,94.7)
        boxes = {**frames,duplicate:{'frame'},(310,30,450,90):{'frame'}}
        self.assertEqual(set(aligned_frame_grids(boxes)),set(frames))
        del boxes[(150,180,270,245)]
        self.assertEqual(aligned_frame_grids(boxes),[])

    def test_nested_decorations_and_outside_frame_preserved(self):
        frames = frame_grid()
        inner = (30,42,105,80)
        outside = (310,30,440,110)
        with fitz.open() as doc:
            page = doc.new_page(width=500,height=300)
            boxes = {**frames,inner:{'frame'},outside:{'frame'}}
            for rect in boxes:
                page.draw_rect(rect)
            page.insert_text((325,60),'Outside')
            result, warnings = proposals(page,boxes)
        self.assertEqual({key for key,kinds in result.items() if 'aligned_grid' in kinds},set(frames))
        self.assertNotIn(inner,result)
        self.assertTrue(any(w['code']=='grid_nested_region' and w['bbox']==inner for w in warnings))
        self.assertTrue(any(fitz.Rect(k).intersects(fitz.Rect(outside)) for k in result))
        # No missing grid cell is invented, and all selected areas remain candidates.

    def test_touching_table_cells_not_grouped(self):
        boxes = {(x*120,y*65,(x+1)*120,(y+1)*65):{'frame'}
                 for x in range(2) for y in range(3)}
        self.assertEqual(aligned_frame_grids(boxes),[])

class NativeImageConflictTests(unittest.TestCase):
    def test_cross_region_url_flag_and_unchanged_native_text(self):
        from tools.pdf_inventory import flag_cross_region_native_urls
        a = {'slot_id':'A','lines':[{'text':'https://one.invalid\nhttps://two.invalid'}],
             'ocr_text':'原稿 https://one.invalid 詳細', 'flags':[]}
        b = {'slot_id':'B','lines':[], 'ocr_text':'https://two.invalid 詳細', 'flags':[]}
        warnings = flag_cross_region_native_urls([a,b])
        self.assertEqual(warnings,[{'code':'native_ocr_cross_region_url','slot_id':'A',
                                   'ocr_slots':['B'],'host':'two.invalid'}])
        self.assertEqual(a['flags'],['native_ocr_cross_region_url'])
        self.assertEqual(a['lines'][0]['text'],'https://one.invalid\nhttps://two.invalid')
        self.assertEqual(b['flags'],[])

    def test_shared_or_unreadable_ocr_is_not_a_conflict(self):
        from tools.pdf_inventory import flag_cross_region_native_urls
        for own_ocr in ('','https://one.invalid'):
            a = {'slot_id':'A','lines':[{'text':'https://one.invalid'}],
                 'ocr_text':own_ocr,'flags':[]}
            b = {'slot_id':'B','lines':[],'ocr_text':'https://one.invalid','flags':[]}
            self.assertEqual(flag_cross_region_native_urls([a,b]),[])

    def test_high_resolution_retry_is_checked_independently(self):
        from tools.pdf_inventory import flag_cross_region_native_urls
        a = {'slot_id':'A','lines':[{'text':'https://one.invalid https://two.invalid'}],
             'ocr_text':'http 8:7//one.invalid','detail_ocr':{'lines':['https://one.invalid']},'flags':[]}
        b = {'slot_id':'B','lines':[],'ocr_text':'https:/two.invalid',
             'retry_ocr':{'lines':['https://two.invalid']},'flags':[]}
        self.assertEqual(flag_cross_region_native_urls([a,b])[0]['host'],'two.invalid')
