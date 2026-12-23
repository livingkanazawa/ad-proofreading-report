"""Page-space region proposals from rules and ink. All units are PDF points."""
import re
import fitz


def frame_rectangles(path):
    """Return one boundary for a genuine compound, hollow vector rectangle.

    DTP software often prints a rule as a filled compound path composed of
    two nearly identical rectangles. Opposite winding (or even-odd filling)
    makes the inner rectangle a hole, not another advertisement. We preserve
    all unrelated rectangles and never infer that a hollow rectangle is an ad.
    """
    items = path.get('items', [])
    rectangles = [item for item in items if item[0] == 're']
    if (len(items) == len(rectangles) == 2 and 'f' in path.get('type', '')
            and path.get('fill') is not None and path.get('fill_opacity', 1) > 0):
        outer, inner = sorted(rectangles, key=lambda item: item[1].get_area(), reverse=True)
        a, b = outer[1], inner[1]
        insets = [b.x0-a.x0,b.y0-a.y0,a.x1-b.x1,a.y1-b.y1]
        hole = path.get('even_odd') or (len(outer)>2 and len(inner)>2 and outer[2]*inner[2]<0)
        if (hole and min(a.width,a.height) >= 24 and min(insets) >= .1
                and max(insets) <= 3 and max(insets)-min(insets) <= .4):
            return [(a,'compound_frame')]
    return [(item[1],'frame') for item in rectangles]


def proposals(page, boxes):
    import cv2
    import numpy as np
    bounds = page.rect * page.derotation_matrix
    scale = min(2, 4000 / max(bounds.width, bounds.height))
    pix = page.get_pixmap(matrix=page.derotation_matrix * fitz.Matrix(scale, scale),
                          colorspace=fitz.csGRAY)
    gray = np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.width)
    ink = cv2.threshold(gray, 185, 255, cv2.THRESH_BINARY_INV)[1]

    def kernel(x, y):
        return np.ones((1 if y == 1 else round(y*scale) | 1, 1 if x == 1 else round(x*scale) | 1), np.uint8)

    def rect(contour):
        x, y, w, h = cv2.boundingRect(contour)
        return fitz.Rect(x, y, x+w, y+h) / scale & bounds

    rules = np.zeros_like(ink)
    for x, y in [(45, 1), (1, 35)]:
        closed = cv2.morphologyEx(ink, cv2.MORPH_CLOSE, kernel(3 if x > 1 else 1, 3 if y > 1 else 1))
        rules |= cv2.morphologyEx(closed, cv2.MORPH_OPEN, kernel(x, y))
    rules = cv2.dilate(rules, kernel(2, 2))
    contours, tree = cv2.findContours(rules, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
    cells = []
    for i, contour in enumerate(contours):
        box = rect(contour)
        if tree[0, i, 3] < 0 or min(box.width, box.height) < 28:
            continue
        if cv2.contourArea(contour) > .85 * box.get_area() * scale**2:
            cells.append(box)

    result = {}
    warnings = []

    def put(box, kinds):
        key = tuple(round(n, 2) for n in box)
        result.setdefault(key, set()).update(kinds)

    for cell in cells:
        put(cell, {'rules'})
    for key, kinds in boxes.items():
        box = fitz.Rect(key)
        inside = [c for c in cells if (box & c).get_area() >= .9*c.get_area()]
        if len(inside) >= 2:
            warnings.append({'code': 'split_container', 'bbox': key})
            continue
        owner = next((c for c in cells if (box & c).get_area() >= .85*box.get_area()), None)
        if owner is not None:
            put(owner, kinds)
            warnings.append({'code': 'overlap_grouped', 'bbox': key})
        elif 'image' not in kinds or box.get_area() < .75*bounds.get_area():
            put(box, kinds)

    # Preserve ink outside ruled cells, including an unframed ad on a scan.
    for key in result:
        x, y, right, bottom = (round(n*scale) for n in key)
        ink[max(0,y-3):bottom+3, max(0,x-3):right+3] = 0
    ink[rules > 0] = 0
    joined = cv2.dilate(ink, kernel(20, 19))
    for contour in cv2.findContours(joined, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0]:
        box = rect(contour)
        if box.width >= 30 and box.height >= 24:
            put(box, {'whitespace'})
    return result, warnings


LEGAL = r'(?:株式会社|有限会社|合同会社|合資会社|合名会社|税理士法人|弁護士法人|司法書士法人|行政書士法人|社会福祉法人|一般社団法人|公益社団法人|医療法人|学校法人|公益財団法人|一般財団法人)'
NAME = re.compile(rf'(?:{LEGAL}[^。、！？!?,:：]{{1,32}}|[^。、！？!?,:：]{{1,32}}(?:{LEGAL}|協同組合|協会|商工会議所|信用金庫|病院|大学|財団))')
CONTACT = re.compile(r'代表|取締役|社長|理事長|院長|住所|所在地|電話|TEL|〒|丁目|番地|[0-9０-９]{3}', re.I)


def names(lines):
    result = []
    for line in lines:
        value = ''.join(line.split())
        if not CONTACT.search(value) and NAME.fullmatch(value) and value not in result:
            result.append(value)
    return result


def trade_names(lines):
    """Weaker evidence: a short trade name immediately before a contact line."""
    candidates = []
    for line, contact in zip(lines, lines[1:]):
        value = ''.join(line.split())
        if (CONTACT.search(''.join(contact.split())) and not CONTACT.search(value)
                and re.fullmatch(r'[一-龥々ぁ-んァ-ヶーA-Za-z]{1,15}(?:商店|製作所|工務店|薬局|医院|印刷|書店|旅館|ホテル|工房|建設|銀行)', value)):
            candidates.append(value)
    return candidates
