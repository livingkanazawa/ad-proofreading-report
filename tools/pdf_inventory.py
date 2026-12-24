#!/usr/bin/env python3
"""Extract a reviewable, page-by-page PDF text-block inventory.

Usage:
  python3 -m pip install -r tools/requirements.txt
  python3 tools/pdf_inventory.py input.pdf -o inventory.json

This produces candidates for HUMAN/AI advertiser-slot identification, not a
verified advertiser list. It never contacts external services.
"""
import argparse
import csv
import cv2
import io
import subprocess
import json
import re
from urllib.parse import urlsplit
from pathlib import Path

if __package__:
    from .layout import names, proposals, trade_names, frame_rectangles, NAME, CONTACT, display_identity_candidates
    from .native_text import reconstruct_native_lines, partition_native_lines, gapped_organization_candidates
else:
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from layout import names, proposals, trade_names, frame_rectangles, NAME, CONTACT, display_identity_candidates
    from native_text import reconstruct_native_lines, partition_native_lines, gapped_organization_candidates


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


def read_crop(page, rect, lang, vertical=False, resolution=300):
    import fitz
    if min(rect.width, rect.height) > 50:
        rect = rect + (2, 2, -2, -2)
    clip = rect * page.rotation_matrix
    dpi = min(resolution, max(72, int(4000 * 72 / max(clip.width, clip.height))))
    pix = page.get_pixmap(clip=clip, dpi=dpi, colorspace=fitz.csGRAY)
    try:
        proc = subprocess.run(
            ["tesseract", "stdin", "stdout", "-l", lang, "--psm", "5" if vertical else "6",
             "-c", "tessedit_create_tsv=1"],
            input=pix.tobytes("png"), capture_output=True, check=True, timeout=90)
        lines, words = {}, []
        for row in csv.DictReader(io.StringIO(proc.stdout.decode()), delimiter="\t", quoting=csv.QUOTE_NONE):
            if row["level"] != "5" or not row["text"]:
                continue
            key = tuple(row[k] for k in ("block_num", "par_num", "line_num"))
            lines.setdefault(key, []).append(row["text"])
            x, y, w, h = [int(row[k]) for k in ("left", "top", "width", "height")]
            box = fitz.Rect(x+pix.x, y+pix.y, x+w+pix.x, y+h+pix.y) * (72/dpi) * page.derotation_matrix
            words.append({"line": len(lines)-1, "text": row["text"], "confidence": float(row["conf"]),
                          "bbox": [round(n, 2) for n in box]})
        return {"status": "recognized" if words else "empty", "words": words,
                "lines": [" ".join(line) for line in lines.values()]}
    except (OSError, subprocess.SubprocessError, ValueError, KeyError):
        return {"status": "failed", "words": [], "lines": []}


def enrich(candidate, page, rect, ocr):
    disabled = {"status": "disabled", "words": [], "lines": []}
    normal = vertical = disabled
    langs = (ocr or "").split("+")
    horizontal = "+".join(lang for lang in langs if lang != "jpn_vert")
    if horizontal:
        normal = read_crop(page, rect, horizontal)
    if "jpn_vert" in langs:
        vertical = read_crop(page, rect, "jpn_vert", True)
    native = [line["text"] for line in candidate["lines"]]
    native_names = [line["text"] for line in candidate["lines"] if not line.get("ambiguous_vertical")]
    preferred, other = (vertical, normal) if rect.height > rect.width*1.35 else (normal, vertical)
    if not preferred["words"] or (not names(preferred["lines"]) and names(other["lines"])):
        preferred, other = other, preferred
    def heading_quality(reading):
        for i, line in enumerate(reading["lines"]):
            if names([line]):
                return min(w["confidence"] for w in reading["words"] if w["line"] == i)
        return -1

    readings = [preferred]
    if not names(native_names) and preferred["words"] and heading_quality(preferred) < 60:
        upright = preferred is vertical
        retry = read_crop(page, rect, "jpn_vert" if upright else horizontal, upright, 144)
        candidate["retry_ocr"] = retry
        readings.append(retry)
        readings.sort(key=heading_quality, reverse=True)
    native_identities = names(native_names)
    candidate["native_identity_candidates"] = native_identities
    options = names(native_names + [line for r in readings for line in r["lines"]] + other["lines"])
    flags = []
    # A deliberately tracked provisional candidate, never a replacement for
    # native text. At most one continuation is accepted for each legal name.
    repairs = gapped_organization_candidates(candidate["lines"], NAME, CONTACT)
    candidate["gapped_identity_candidates"] = repairs
    if repairs:
        flags.append("native_gapped_identity")
        options = list(dict.fromkeys(options + [r["value"] for r in repairs]))
    display = display_identity_candidates(candidate["lines"])
    candidate["display_identity_candidates"] = display
    if not options and display:
        options = list(dict.fromkeys(r["value"] for r in display))
        flags.append("native_display_identity")
    if not options:
        options = trade_names(native_names) or trade_names(preferred["lines"])
        if options:
            flags.append("weak_trade_name")
    if len(native_identities) > 1:
        flags.append("multiple_native_identities")
    if len(options) > 1 and set(options) != set(native_identities):
        flags.append("possible_merge_or_ocr_conflict")
    if not options:
        flags.append("unknown_advertiser")
    if not native and not preferred["words"]:
        flags.append("unreadable")
    if any(w["confidence"] < 60 for w in preferred["words"]):
        flags.append("low_confidence")
    candidate.update(ocr=normal, vertical_ocr=vertical, ocr_text="\n".join(normal["lines"]),
                     vertical_ocr_text="\n".join(vertical["lines"]),
                     selected_ocr_text="\n".join(preferred["lines"]),
                     advertiser_candidates=options, advertiser_status="要確認", flags=flags)



def flag_cross_region_native_urls(candidates):
    """Flag native URLs that appear only in a different region's image OCR.

    A reused or clipped DTP text object can be assigned to the wrong region.
    OCR may itself be mistaken, so this is a visual review warning only.
    Do not move text, overwrite the printed transcription, or infer ownership.
    """
    def hosts(text):
        return {urlsplit(m.group()).hostname for m in
                re.finditer(r'https?://[A-Za-z0-9]+(?:[.-][A-Za-z0-9]+)+',text,re.I)}
    native = {c['slot_id']:hosts('\n'.join(line['text'] for line in c['lines']))
              for c in candidates}
    def image_readings(c):
        return '\n'.join([c.get('ocr_text',''),c.get('vertical_ocr_text','')] +
                          [line for key in ('detail_ocr','retry_ocr')
                           for line in c.get(key,{}).get('lines',[])])
    visible = {c['slot_id']:hosts(image_readings(c)) for c in candidates}
    warnings = []
    for c in candidates:
        sid = c['slot_id']
        if not visible[sid]:
            continue  # No independent local OCR evidence.
        for host in sorted(native[sid]-visible[sid]):
            elsewhere = [other for other,values in visible.items() if other!=sid and host in values]
            if elsewhere:
                c['flags'].append('native_ocr_cross_region_url')
                warnings.append({'code':'native_ocr_cross_region_url','slot_id':sid,
                                 'ocr_slots':elsewhere,'host':host})
                break  # One flag per slot; retain all original evidence in the inventory.
    return warnings


def regions(page, number, ocr):
    import fitz
    if not hasattr(page, "get_drawings"):
        return {}
    bounds = page.rect * page.derotation_matrix
    boxes = {}

    def add(rect, kind):
        rect = fitz.Rect(rect) & bounds
        if rect.is_empty or (kind in ("frame", "compound_frame") and min(rect.width, rect.height) < 24):
            return
        key = tuple(round(x, 2) for x in rect)
        boxes.setdefault(key, set()).add(kind)

    for path in page.get_drawings():
        for rect, kind in frame_rectangles(path):
            add(rect, kind)
    for image in page.get_image_info():
        add(image["bbox"], "image")
    boxes, warnings = proposals(page, boxes)
    # Read native glyphs once. A word/clip bbox can extend outside the
    # printed frame even though its visible vertical glyph is inside it.
    raw = page.get_text("rawdict", flags=fitz.TEXTFLAGS_RAWDICT & ~fitz.TEXT_PRESERVE_IMAGES)
    raw_lines = [line for block in raw["blocks"] for line in block.get("lines", [])]
    assigned, recovered, unassigned, ambiguous = partition_native_lines(raw_lines, boxes)
    if ambiguous:
        warnings.append({"code": "ambiguous_native_boundary", "glyph_count": ambiguous})
    # Preserve genuinely unassigned fragments as review candidates instead
    # of duplicating every edge glyph or silently dropping outside ink.
    for line, conflict in unassigned:
        rect = (fitz.Rect(line["bbox"]) + (-4,-4,4,4)) & bounds
        if rect.is_empty:
            warnings.append({"code": "native_fragment_outside_page", "bbox": line["bbox"]})
            continue
        key = tuple(round(n, 2) for n in rect)
        add(rect, "uncovered_text")
        if conflict:
            boxes[key].add("ambiguous_boundary")
        assigned[key].append(line)
    if not boxes:
        add(bounds, "page")

    candidates = []
    for index, box in enumerate(sorted(boxes, key=lambda b: (b[1], b[0])), 1):
        rect = fitz.Rect(box)
        # Text has already been partitioned without clipping away the last
        # character of a vertical name or copying it into adjacent frames.
        lines = assigned.get(box, [])
        reconstructed, fragments, merges = reconstruct_native_lines(lines)
        candidates.append({
            "slot_id": f"P{number:03d}-S{index:04d}",
            "bbox": list(box), "kinds": sorted(boxes[box]),
            "lines": reconstructed,
            "native_fragments": fragments,
            "native_merge_count": merges,
        })
        candidate = candidates[-1]
        enrich(candidate, page, rect, ocr)
        if "aligned_grid" in candidate["kinds"]:
            # Vector geometry alone cannot certify that native glyph coordinates
            # correspond to the visible print (clipping/reused DTP artwork).
            candidate["flags"].append("aligned_grid_visual_review")
        if recovered.get(box):
            candidate["flags"].append("native_boundary_recovered")
            candidate["native_boundary_glyphs"] = recovered[box]
        if merges:
            candidate["flags"].append("native_vertical_reassembled")
        if any(line["ambiguous_vertical"] for line in reconstructed):
            candidate["flags"].append("native_vertical_disconnected")
        if "uncovered_text" in candidate["kinds"]:
            candidate["flags"].append("uncovered_text")
        if "page" in candidate["kinds"]:
            candidate["flags"].append("no_frame_detected")
        if any(span["size"] < 8 for line in lines for span in line["spans"]):
            candidate["flags"].append("small_print")
        if ocr and ("small_print" in candidate["flags"] or "low_confidence" in candidate["flags"]
                    or "unreadable" in candidate["flags"]):
            candidate["detail_ocr"] = read_crop(page, rect, ocr, resolution=600)
        if any(candidate[k]["status"] == "failed" for k in ("ocr", "vertical_ocr")):
            candidate["flags"].append("ocr_failed")
    warnings.extend(flag_cross_region_native_urls(candidates))
    seen = {}
    for c in candidates:
        for name in c["advertiser_candidates"]:
            if name in seen:
                warnings.append({"code": "possible_duplicate", "slots": [seen[name], c["slot_id"]]})
            seen[name] = c["slot_id"]

    def status(key):
        states = {c[key]["status"] for c in candidates}
        return next(iter(states)) if len(states) == 1 else "mixed"

    return {"vertical_ocr_status": status("vertical_ocr"), "slot_candidates": candidates,
            "ocr_status": status("ocr"), "warnings": warnings,
            "candidate_count": len(candidates), "confirmed_advertiser_count": 0,
            "rotation": page.rotation, "width": bounds.width, "height": bounds.height,
            "requires_visual_review": True}


def draft(inventory):
    slots = [{"slot_id": c["slot_id"], "page": p["page"], "bbox": c["bbox"],
              "advertiser": "", "advertiser_candidates": c["advertiser_candidates"],
              "review_flags": c["flags"]} for p in inventory["pages"] for c in p["slot_candidates"]]
    return {"items": [], "page_count": inventory["page_count"], "advertiserManifest": slots,
            "verificationChecks": [
                {"slot_id": s["slot_id"], "field": field, "status": "not_started"}
                for s in slots for field in ("company_name", "representative", "title", "address", "phone")
            ]}


def extract_inventory(pdf_path, ocr=None):
    import fitz
    doc = fitz.open(str(pdf_path))
    pages = []
    try:
        for page_index, page in enumerate(doc):
            try:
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
            except (RuntimeError, ValueError, OSError, cv2.error) as exc:
                bounds = page.rect * page.derotation_matrix
                pages.append(dict(page=page_index+1, width=bounds.width, height=bounds.height,
                                  text_blocks=[], requires_visual_review=True, candidate_count=0,
                                  warnings=[dict(code="page_analysis_failed", error=type(exc).__name__)],
                                  slot_candidates=[dict(slot_id=f"P{page_index+1:03d}-REVIEW",
                                      bbox=list(bounds), kinds=["page"], lines=[], advertiser_candidates=[],
                                      selected_ocr_text="", flags=["page_analysis_failed","unreadable"])]))
    finally:
        if hasattr(doc, "close"):
            doc.close()
    return {
        "source_file": Path(pdf_path).name,
        "ocr_language": ocr,
        "page_count": len(pages),
        "pages": pages,
        "advertiser_manifest_verified": False,
        "warning": "Text blocks are not advertisements. Check PDF page images, vertical text, logos, and raster-only ads before creating advertiserManifest.",
    }


def export_crops(path, inventory, directory):
    import fitz
    directory.mkdir(mode=0o700, parents=True, exist_ok=False)
    with fitz.open(path) as doc:
        for record in inventory["pages"]:
            page = doc[record["page"]-1]
            for candidate in record["slot_candidates"]:
                clip = fitz.Rect(candidate["bbox"]) * page.rotation_matrix
                dpi = max(1, min(600, int(5000*72/max(clip.width,clip.height))))
                target = directory / (candidate["slot_id"] + ".png")
                page.get_pixmap(clip=clip, dpi=dpi, annots=False).save(str(target))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path)
    parser.add_argument("-o", "--output", type=Path)
    parser.add_argument("--ocr", metavar="LANG", help="Local Tesseract, e.g. jpn+jpn_vert+eng")
    parser.add_argument("--draft", type=Path)
    parser.add_argument("--crops", type=Path, help="Private directory for local zoom review")
    args = parser.parse_args()
    if not args.pdf.is_file():
        parser.error(f"PDF not found: {args.pdf}")
    try:
        result = extract_inventory(args.pdf, args.ocr)
    except ImportError:
        parser.error("PyMuPDF is required: python3 -m pip install -r tools/requirements.txt")
    output = json.dumps(result, ensure_ascii=False, indent=2) + "\n"
    if args.crops:
        export_crops(args.pdf, result, args.crops)
    if args.draft:
        args.draft.write_text(json.dumps(draft(result), ensure_ascii=False, indent=2), encoding="utf-8")
    if args.output:
        args.output.write_text(output, encoding="utf-8")
        print(f"Wrote {args.output} ({result['page_count']} pages)")
    else:
        print(output, end="")


if __name__ == "__main__":
    main()
