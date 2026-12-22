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
