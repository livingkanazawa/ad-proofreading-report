#!/usr/bin/env python3
"""Extract a reviewable, page-by-page PDF text-block inventory.

Usage:
  python3 -m pip install pymupdf
  python3 tools/pdf_inventory.py input.pdf -o inventory.json

This produces candidates for HUMAN/AI advertiser-slot identification, not a
verified advertiser list. It never contacts external services.
"""
import argparse
import json
from pathlib import Path


def extract_inventory(pdf_path):
    import fitz
    doc = fitz.open(str(pdf_path))
    pages = []
    for page_index, page in enumerate(doc):
        blocks = []
        for block_index, block in enumerate(page.get_text("blocks", sort=True)):
            x0, y0, x1, y1, text, *rest = block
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
        })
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
    args = parser.parse_args()
    if not args.pdf.is_file():
        parser.error(f"PDF not found: {args.pdf}")
    try:
        result = extract_inventory(args.pdf)
    except ImportError:
        parser.error("PyMuPDF is required: python3 -m pip install pymupdf")
    output = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
    if args.output:
        args.output.write_text(output, encoding="utf-8")
        print(f"Wrote {args.output} ({result['page_count']} pages)")
    else:
        print(output, end="")


if __name__ == "__main__":
    main()
