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


if __name__ == "__main__":
    unittest.main()
