"""Compound vector rules should not create a second advertisement candidate."""
import unittest
import fitz
from tools.layout import frame_rectangles

class CompoundFrameTests(unittest.TestCase):
    def test_even_odd_pdf_rule_keeps_outer_boundary(self):
        with fitz.open() as pdf:
            page=pdf.new_page()
            shape=page.new_shape()
            shape.draw_rect((20,20,220,160))
            shape.draw_rect((20.5,20.5,219.5,159.5))
            shape.finish(color=None,fill=(0,0,0),even_odd=True)
            shape.commit()
            path,=page.get_drawings()
            found=frame_rectangles(path)
            self.assertEqual(found,[(fitz.Rect(20,20,220,160),'compound_frame')])

    def test_opposite_winding_and_non_holes(self):
        a,b=fitz.Rect(20,20,220,160),fitz.Rect(20.5,20.5,219.5,159.5)
        path=dict(type='f',fill=(0,0,0),items=[('re',a,-1),('re',b,1)])
        self.assertEqual(frame_rectangles(path),[(a,'compound_frame')])
        path['items']=[('re',a,1),('re',b,1)]
        self.assertEqual(len(frame_rectangles(path)),2)
        path.update(even_odd=True,items=[('re',a,-1),('re',fitz.Rect(30,30,200,150),1)])
        self.assertEqual(len(frame_rectangles(path)),2)
        path.update(type='s',items=[('re',a,-1),('re',b,1)])
        self.assertEqual(len(frame_rectangles(path)),2)
