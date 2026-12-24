"""Page-space region proposals from rules and ink. All units are PDF points."""
import re
from statistics import median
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



def aligned_frame_grids(boxes):
    """Find repeated, complete, separated vector-frame grids.

    Only actual rectangles are returned; never synthesize a missing cell.
    This suggests review areas, not an advertiser count or classification.
    Require at least six cells in a complete regular grid, and ignore smaller
    grids inside already selected frames.
    """
    groups = []
    for key, kinds in sorted(boxes.items()):
        r = fitz.Rect(key)
        if not kinds.intersection({'frame', 'compound_frame'}) or r.width < 80 or r.height < 40:
            continue
        group = next((g for g in groups if abs(fitz.Rect(g[0]).width-r.width) <= 2
                      and abs(fitz.Rect(g[0]).height-r.height) <= 2), None)
        if group is None:
            groups.append([key])
        else:
            group.append(key)

    def positions(values):
        clusters = []
        for v in sorted(values):
            if clusters and v - clusters[-1][0] <= 2:
                clusters[-1].append(v)
            else:
                clusters.append([v])
        return [median(c) for c in clusters]

    def regular(values, size):
        if len(values) < 2:
            return False
        gaps = [b-a for a,b in zip(values, values[1:])]
        return min(gaps) >= size + 3 and max(gaps)-min(gaps) <= 3

    selected = []
    for group in sorted(groups, key=lambda g: -fitz.Rect(g[0]).get_area()):
        if len(group) < 6:
            continue
        xs, ys = positions([k[0] for k in group]), positions([k[1] for k in group])
        w = median([k[2]-k[0] for k in group])
        h = median([k[3]-k[1] for k in group])
        if len(xs)*len(ys) < 6 or not regular(xs,w) or not regular(ys,h):
            continue
        cells = {}
        for key in group:
            x = min(xs,key=lambda v:abs(v-key[0]))
            y = min(ys,key=lambda v:abs(v-key[1]))
            if abs(x-key[0]) <= 2 and abs(y-key[1]) <= 2:
                # Prefer the larger actual border when there are near-duplicates.
                old = cells.get((x,y))
                if old is None or fitz.Rect(key).get_area() > fitz.Rect(old).get_area():
                    cells[x,y] = key
        if len(cells) != len(xs)*len(ys):
            continue
        rects = sorted(cells.values(), key=lambda k:(k[1],k[0]))
        if any((fitz.Rect(k)&fitz.Rect(old)).get_area() > 0 for k in rects for old in selected):
            continue
        selected.extend(rects)
    return selected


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

    grid = aligned_frame_grids(boxes)
    for key in grid:
        put(fitz.Rect(key), boxes[key] | {'aligned_grid'})

    def grid_owner(box):
        # Only collapse fully contained regions, with a narrow border allowance.
        # Crossing/adjacent advertisements and editorial ink stay reviewable.
        for key in grid:
            if (fitz.Rect(key) + (-2,-2,2,2)).contains(box):
                return key
        return None

    for cell in cells:
        owner = grid_owner(cell)
        if owner is not None:
            warnings.append({'code': 'grid_nested_region', 'bbox': tuple(cell),
                             'owner_bbox': owner, 'kinds': ['rules']})
        else:
            put(cell, {'rules'})
    for key, kinds in boxes.items():
        box = fitz.Rect(key)
        owner = grid_owner(box)
        if owner is not None:
            if key != owner:
                warnings.append({'code': 'grid_nested_region', 'bbox': key,
                                 'owner_bbox': owner, 'kinds': sorted(kinds)})
            continue
        inside = [c for c in cells if (box & c).get_area() >= .9*c.get_area()]
        if len(inside) >= 2:
            warnings.append({'code': 'split_container', 'bbox': key})
            continue
        owner = next((c for c in cells if grid_owner(c) is None and (box & c).get_area() >= .85*box.get_area()), None)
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
_ASSOCIATION = r'(?:協同組合(?:連合会)?|共済組合(?:連合会)?|信用基金協会|協会|商工会議所|信用金庫|病院|大学|財団)'
_BRANCH = r'(?:[^。、！？!?,:：]{1,20}(?:支店|支所|事務所|事業本部))?'
NAME = re.compile(rf'(?:{LEGAL}[^。、！？!?,:：]{{1,32}}|[^。、！？!?,:：]{{1,32}}{LEGAL}|[^。、！？!?,:：]{{1,32}}{_ASSOCIATION}{_BRANCH})')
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


# Printed display identities are not necessarily registered corporate names.
# Require an independently printed contact and role, plus heading geometry.
# This fallback is deliberately limited to identifiable business-name shapes.
_DISPLAY_CHARS = re.compile(r'^[\u3400-\u9fff\U00020000-\U000323af\u3040-\u30ff々ヶーA-Za-zＡ-Ｚａ-ｚ・＆&（）() \t　]{3,55}$')
_PROFESSIONAL = r'(?:公認会計士|税理士|弁護士|司法書士|行政書士)'
_OFFICE_NAME = re.compile(rf'(?:.+(?:法律事務所|会計事務所|税理士事務所|司法書士事務所|行政書士事務所|弁護士事務所|会計士事務所)|{_PROFESSIONAL}.+事務所|.+会計|.+(?:アドバイザリー|経営|会計|税務|法務|コンサルティング)グループ)')
_HOTEL_NAME = re.compile(r'(?:ホテル.{2,40}|.{2,40}ホテル)')
_PRO_ROLE = re.compile(rf'^(?:代表)?{_PROFESSIONAL}')
_HOTEL_ROLE = re.compile(r'^(?:総支配人|支配人|代表取締役|社長)')
_EVENT_CUE = re.compile(r'会場|開催|受付|申込|募集|アクセス|徒歩|料金|宿泊プラン|宴会|につ[いき]て|のご案内|を募集|で開催')
_CONTACT_LINE = re.compile(r'^(?:電話(?:番号)?|TEL|〒|住所|所在地|FAX|ファックス)|^[\u3400-\u9fff\u3040-\u30ff々ヶー]{1,26}[市区町村郡][\u3400-\u9fff\u3040-\u30ff々ヶー].*[0-9０-９〇○零一二三四五六七八九十百千]+(?:丁目|番|号|[‐‑－−―ー─│｜|–—-]|$)',re.I)


def display_identity_candidates(lines):
    """Retain exact native heading text and evidence, never infer a legal name.

    A non-corporate name may be a facility, office or shared group brand.
    Preserve its candidate status and avoid converting an event venue to an
    advertiser solely because it contains a business-name word.
    """
    records = [(i, line, ''.join(line['text'].split())) for i, line in enumerate(lines)
               if line['text'].strip() and not line.get('ambiguous_vertical')]
    if any(_EVENT_CUE.search(value) for _, _, value in records):
        return []
    contacts = [(i, line) for i, line, value in records if _CONTACT_LINE.search(value)]
    if not contacts:
        return []
    out = []
    for i, heading, value in records:
        if not _DISPLAY_CHARS.fullmatch(value) or CONTACT.search(value) or NAME.fullmatch(value):
            continue
        if _OFFICE_NAME.fullmatch(value):
            kind, role_pattern = 'professional_office_or_group', _PRO_ROLE
        elif _HOTEL_NAME.fullmatch(value):
            kind, role_pattern = 'hotel', _HOTEL_ROLE
        else:
            continue
        # No claim that a person mentioned in an article owns the venue.
        # Vertical headings are to the right of contact lines, horizontal
        # headings are above. The role may occupy a different column.
        x0,y0,x1,y1 = heading['bbox']
        vertical = heading.get('vertical',False)
        def follows(line):
            a,b,c,d = line['bbox']
            return ((a+c)/2 < (x0+x1)/2 if vertical else (b+d)/2 > (y0+y1)/2)
        roles = [j for j,line,text in records if j!=i and role_pattern.search(text) and follows(line)]
        located = [j for j,line in contacts if j!=i and follows(line)]
        if roles and located:
            out.append({'value':heading['text'].strip(), 'line_index':i,
                        'role_line_indices':roles, 'contact_line_indices':located,
                        'kind':kind, 'status':'visual_review_required'})
    return out
