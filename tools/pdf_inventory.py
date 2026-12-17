#!/usr/bin/env python3
"""Extract a reviewable, page-by-page PDF text-block inventory.

Usage:
  python3 -m pip install pymupdf
  python3 tools/pdf_inventory.py input.pdf -o inventory.json

This produces candidates for HUMAN/AI advertiser-slot identification, not a
verified advertiser list. It never contacts external services.
"""
import argparse
import csv
import io
import subprocess
import json
from pathlib import Path


def vertical_words(page):
    """Force vertical segmentation, keeping this alternative separate for review."""
    import fitz
    pix = page.get_pixmap(dpi=300, colorspace=fitz.csGRAY)
    result = subprocess.run(
        ["tesseract", "stdin", "stdout", "-l", "jpn_vert", "--psm", "5", "-c", "tessedit_create_tsv=1"],
        input=pix.tobytes("png"), capture_output=True, check=True, timeout=90)
    words = []
    for row in csv.DictReader(io.StringIO(result.stdout.decode()), delimiter="\t", quoting=csv.QUOTE_NONE):
        if row["level"] != "5" or not row["text"]:
            continue
        x = (int(row["left"]) + int(row["width"]) / 2) * page.rect.width / pix.width
        y = (int(row["top"]) + int(row["height"]) / 2) * page.rect.height / pix.height
        words.append((fitz.Point(x, y) * page.derotation_matrix, row["text"]))
    return words


def regions(page, number, ocr):
    import fitz
    if not hasattr(page, "get_drawings"):
        return {}
    bounds = page.rect * page.derotation_matrix
    boxes = {}

    def add(rect, kind):
        rect = fitz.Rect(rect) & bounds
        if rect.is_empty or (kind == "frame" and min(rect.width, rect.height) < 24):
            return
        key = tuple(round(x, 2) for x in rect)
        boxes.setdefault(key, set()).add(kind)

    for path in page.get_drawings():
        for item in path["items"]:
            if item[0] == "re":
                add(item[1], "frame")
    for image in page.get_image_info():
        add(image["bbox"], "image")
    frames = list(map(fitz.Rect, boxes))
    uncovered = {}
    for word in page.get_text("words"):
        rect = fitz.Rect(word[:4])
        if not any(frame.contains(rect) for frame in frames):
            uncovered.setdefault(word[5], fitz.Rect()).include_rect(rect)
    for rect in uncovered.values():
        add(rect + (-0.1, -0.1, 0.1, 0.1), "text")
    if not boxes:
        add(bounds, "page")

    ocr_status = "disabled"
    recognized = []
    if ocr:
        try:
            layer = page.get_textpage_ocr(language=ocr, dpi=300, full=True)
            recognized = page.get_text("words", textpage=layer, sort=True)
            ocr_status = "recognized" if recognized else "empty"
        except (RuntimeError, ValueError, OSError):
            ocr_status = "failed"

    vertical = []
    vertical_status = "disabled"
    if ocr and "jpn_vert" in ocr.split("+"):
        try:
            vertical = vertical_words(page)
            vertical_status = "recognized" if vertical else "empty"
        except (OSError, subprocess.SubprocessError, ValueError, KeyError):
            vertical_status = "failed"

    candidates = []
    for index, box in enumerate(sorted(boxes, key=lambda b: (b[1], b[0])), 1):
        rect = fitz.Rect(box)
        # Clip native text independently because one PDF block can span two ads.
        lines = [line for block in page.get_text("dict", clip=rect, flags=fitz.TEXTFLAGS_DICT & ~fitz.TEXT_PRESERVE_IMAGES)["blocks"]
                 for line in block.get("lines", [])]
        candidates.append({
            "slot_id": f"P{number:03d}-S{index:04d}",
            "bbox": list(box), "kinds": sorted(boxes[box]),
            "lines": [{"text": "".join(s["text"] for s in line["spans"]),
                       "vertical": bool(line["wmode"] or abs(line["dir"][1]) > 0.7)}
                      for line in lines],
            "vertical_ocr_text": " ".join(text for point, text in vertical if point in rect),
            "ocr_text": " ".join(w[4] for w in recognized
                                 if fitz.Point((w[0]+w[2])/2, (w[1]+w[3])/2) in rect),
        })
    return {"vertical_ocr_status": vertical_status, "slot_candidates": candidates, "ocr_status": ocr_status,
            "rotation": page.rotation, "width": bounds.width, "height": bounds.height,
            "requires_visual_review": True}


def draft(inventory):
    slots = [{"slot_id": c["slot_id"], "page": p["page"], "bbox": c["bbox"],
              "advertiser": ""} for p in inventory["pages"] for c in p["slot_candidates"]]
    return {"items": [], "advertiserManifest": slots,
            "verificationChecks": [
                {"slot_id": s["slot_id"], "field": field, "status": "not_started"}
                for s in slots for field in ("company_name", "representative", "title", "address", "phone")
            ]}


def extract_inventory(pdf_path, ocr=None):
    import fitz
    doc = fitz.open(str(pdf_path))
    pages = []
    for page_index, page in enumerate(doc):
        blocks = []
        for block_index, block in enumerate(page.get_text("blocks", sort=True)):
            x0, y0, x1, y1, text, *rest = block
            if len(rest) >= 2 and rest[1] != 0:
                continue
            text = " ".join(str(text).split())
            if not text:
                continue
            blocks.append({
                "block_id": f"P{page_index + 1:03d}-B{block_index + 1:04d}",
                "bbox": [round(float(n), 2) for n in (x0, y0, x1, y1)],
                "text": text,
            })
        pages.append({
            "page": page_index + 1,
            "width": round(float(page.rect.width), 2),
            "height": round(float(page.rect.height), 2),
            "text_blocks": blocks,
            "requires_visual_review": not bool(blocks),
            **regions(page, page_index + 1, ocr),
        })
    if hasattr(doc, "close"):
        doc.close()
    return {
        "source_file": Path(pdf_path).name,
        "page_count": len(pages),
        "pages": pages,
        "advertiser_manifest_verified": False,
        "warning": "Text blocks are not advertisements. Check PDF page images, vertical text, logos, and raster-only ads before creating advertiserManifest.",
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path)
    parser.add_argument("-o", "--output", type=Path)
    parser.add_argument("--ocr", metavar="LANG", help="Local Tesseract, e.g. jpn+jpn_vert+eng")
    parser.add_argument("--draft", type=Path)
    args = parser.parse_args()
    if not args.pdf.is_file():
        parser.error(f"PDF not found: {args.pdf}")
    try:
        result = extract_inventory(args.pdf, args.ocr)
    except ImportError:
        parser.error("PyMuPDF is required: python3 -m pip install pymupdf")
    output = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
    if args.draft:
        args.draft.write_text(json.dumps(draft(result), ensure_ascii=False, indent=2), encoding="utf-8")
    if args.output:
        args.output.write_text(output, encoding="utf-8")
        print(f"Wrote {args.output} ({result['page_count']} pages)")
    else:
        print(output, end="")


if __name__ == "__main__":
    main()
