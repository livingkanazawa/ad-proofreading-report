"""Regression tests for the PDF block inventory without external dependencies."""
import importlib.util
import sys
import tempfile
import types
import unittest
from pathlib import Path

MODULE = Path(__file__).resolve().parents[1] / "tools" / "pdf_inventory.py"
spec = importlib.util.spec_from_file_location("pdf_inventory", MODULE)
inventory = importlib.util.module_from_spec(spec)
spec.loader.exec_module(inventory)


class FakePage:
    rect = types.SimpleNamespace(width=612, height=792)

    def get_text(self, kind, sort=False):
        assert kind == "blocks" and sort
        return [
            (1, 2, 100, 20, "  株式会社サンプル\n 代表者 ", 0, 0),
            (1, 30, 100, 50, "  ", 0, 0),
        ]


class FakeDocument:
    def __iter__(self):
        return iter([FakePage()])


class InventoryTests(unittest.TestCase):
    def test_text_blocks_have_stable_page_ids_and_coordinates(self):
        original = sys.modules.get("fitz")
        sys.modules["fitz"] = types.SimpleNamespace(open=lambda _: FakeDocument())
        try:
            with tempfile.TemporaryDirectory() as folder:
                file = Path(folder) / "広告.pdf"
                result = inventory.extract_inventory(file)
            self.assertEqual(result["page_count"], 1)
            self.assertEqual(result["pages"][0]["text_blocks"][0]["block_id"], "P001-B0001")
            self.assertEqual(result["pages"][0]["text_blocks"][0]["text"], "株式会社サンプル 代表者")
            self.assertEqual(len(result["pages"][0]["text_blocks"]), 1)
            self.assertFalse(result["advertiser_manifest_verified"])
        finally:
            if original is None:
                sys.modules.pop("fitz", None)
            else:
                sys.modules["fitz"] = original




class LayoutTests(unittest.TestCase):
    def test_vertical_tsv_position(self):
        import fitz
        from unittest.mock import patch
        tsv = "level\tleft\ttop\twidth\theight\ttext\n5\t100\t50\t50\t100\t株\n"
        with fitz.open() as doc, patch.object(inventory.subprocess, "run") as run:
            run.return_value.stdout = tsv.encode()
            page = doc.new_page(width=72, height=72)
            point, text = inventory.vertical_words(page)[0]
            self.assertEqual(text, "株")
            self.assertEqual(point, fitz.Point(30, 24))

    def test_mixed_layout(self):
        import fitz
        with tempfile.TemporaryDirectory() as folder, fitz.open() as doc:
            page = doc.new_page()
            for x, name in [(10, "LEFT"), (230, "RIGHT")]:
                page.draw_rect((x, 10, x+200, 200))
                page.insert_text((x+10, 50), name)
            page.insert_text((100, 170), "VERTICAL", rotate=90)
            pix = fitz.Pixmap(fitz.csRGB, (0, 0, 80, 80), False)
            pix.clear_with(100)
            page.insert_image((20, 300, 100, 380), pixmap=pix)
            doc.new_page()
            path = Path(folder) / "layout.pdf"
            doc.save(path)
            result = inventory.extract_inventory(path)
            first, blank = result["pages"]
            left, right, logo = first["slot_candidates"]
            self.assertTrue(first["requires_visual_review"])
            self.assertTrue(any(line["vertical"] for line in left["lines"]))
            self.assertEqual([line["text"] for line in right["lines"]], ["RIGHT"])
            self.assertEqual(logo["kinds"], ["image"])
            self.assertEqual(blank["slot_candidates"][0]["kinds"], ["page"])
            self.assertEqual(len(inventory.draft(result)["verificationChecks"]), 20)

if __name__ == "__main__":
    unittest.main()
