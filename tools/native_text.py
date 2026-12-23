"""Provisional reconstruction of native vertical text within one PDF region.

Never normalizes glyphs or combines text across region boundaries. Keep source
fragments so a reviewer can distinguish a geometric reading from printed text.
"""
from math import isfinite


def reconstruct_native_lines(raw_lines):
    fragments = []
    for line in raw_lines:
        fragments.append({
            "text": "".join(span["text"] for span in line["spans"]),
            "bbox": list(line["bbox"]),
            "vertical": bool(line["wmode"] or abs(line["dir"][1]) > .7),
            "wmode": line["wmode"],
            "direction": list(line["dir"]),
        })

    def eligible(f):
        x0, y0, x1, y1 = f["bbox"]
        return (f["wmode"] == 1 and f["direction"][1] > .7
                and abs(f["direction"][0]) < .3 and f["text"].strip()
                and all(isfinite(n) for n in f["bbox"]) and x1 > x0 and y1 > y0)

    ids = [i for i, f in enumerate(fragments) if eligible(f)]

    def same_column(a, b):
        ax, _, ar, _ = a["bbox"]
        bx, _, br, _ = b["bbox"]
        return abs((ax + ar - bx - br) / 2) <= max(.6, .23 * min(ar-ax, br-bx))

    def adjacent(a, b):
        ax, ay, ar, ab = a["bbox"]
        bx, by, br, bb = b["bbox"]
        w, v = ar - ax, br - bx
        # Tight Japanese kerning can overlap font bounding boxes considerably.
        # Use the nearest start in the column, not the first non-overlapping
        # box (which would silently skip characters).
        gap = by - ab
        return by - ay >= .15 * min(w, v) and -.65*min(w, v) <= gap <= 2.5*max(w, v)

    # Only join mutual nearest neighbors, even when the closest fragment is
    # ineligible for a merge. Never skip a glyph to connect farther letters.
    after, before = {}, {}
    def nearest(i, downstream):
        a = fragments[i]
        y = a["bbox"][1]
        choices = sorted((j for j in ids if j != i and same_column(a, fragments[j])
                          and (fragments[j]["bbox"][1] - y) * downstream > 0),
                         key=lambda j: abs(fragments[j]["bbox"][1]-y))
        if not choices:
            return None
        b = fragments[choices[0]]
        if len(choices) > 1 and abs(fragments[choices[1]]["bbox"][1]-b["bbox"][1]) <= .15*(b["bbox"][2]-b["bbox"][0]):
            return None
        # Same-height competing glyphs may be overprint or different columns.
        if any(j != i and same_column(a, fragments[j]) and
               abs(fragments[j]["bbox"][1]-y) < .15*(a["bbox"][2]-a["bbox"][0])
               for j in ids):
            return None
        return choices[0] if (adjacent(a,b) if downstream == 1 else adjacent(b,a)) else None

    for i in ids:
        after[i] = nearest(i, 1)
        before[i] = nearest(i, -1)
    edges = {i: j for i, j in after.items() if j is not None and before.get(j) == i}
    incoming = set(edges.values())
    groups = []
    for i in range(len(fragments)):
        if i in incoming:
            continue
        group = [i]
        while group[-1] in edges:
            group.append(edges[group[-1]])
        groups.append(group)

    def combine(group):
        fs = [fragments[i] for i in group]
        boxes = [f["bbox"] for f in fs]
        return {"text": "".join(f["text"] for f in fs),
                "vertical": fs[0]["vertical"],
                "bbox": [min(b[0] for b in boxes), min(b[1] for b in boxes),
                         max(b[2] for b in boxes), max(b[3] for b in boxes)],
                "fragment_indices": group}

    lines = [combine(group) for group in groups]
    # A disconnected run on the same center may be another word, or an
    # incomplete company name. Never promote such a run as a native name.
    # Both remain available for manual/AI visual verification.
    for line in lines:
        indices = set(line["fragment_indices"])
        line["ambiguous_vertical"] = any(
            i in ids and any(j not in indices and same_column(fragments[i], fragments[j]) for j in ids)
            for i in indices)
    if fragments and len(ids) == len(fragments):
        lines.sort(key=lambda f: (-(f["bbox"][0] + f["bbox"][2])/2, f["bbox"][1]))
    else:
        lines.sort(key=lambda f: min(f["fragment_indices"]))
    return lines, fragments, len(edges)


def partition_native_lines(raw_lines, boxes):
    """Assign glyphs once, by their page geometry rather than PDF clip bounds.

    Vertical DTP glyph boxes often extend below the visible ink. Use an
    upstream quarter-height anchor only for actual upright vertical writing.
    Preserve any ambiguous/unassigned ink separately; never copy a glyph into
    both ad frames or claim a boundary assignment is visually verified.
    """
    from collections import defaultdict
    from itertools import groupby

    framed = {'frame', 'compound_frame', 'rules'}
    rects = list(boxes)
    assigned = defaultdict(list)
    recovered = defaultdict(int)
    unassigned = []
    ambiguous_count = 0

    def contains(rect, x, y):
        return rect[0] <= x <= rect[2] and rect[1] <= y <= rect[3]

    def ratio(a, b):
        area = (a[2]-a[0]) * (a[3]-a[1])
        if area <= 0:
            return 0
        return (max(0, min(a[2],b[2])-max(a[0],b[0])) *
                max(0, min(a[3],b[3])-max(a[1],b[1]))) / area

    def owner(char, vertical):
        b = char['bbox']
        x0,y0,x1,y1 = b
        x, cy = (x0+x1)/2, (y0+y1)/2
        y = y0+.25*(y1-y0) if vertical else cy
        minimum = .25 if vertical else .4
        anchored = [r for r in rects if contains(r,x,y) and ratio(b,r) >= minimum]
        strong = [r for r in anchored if framed.intersection(boxes[r])]
        choices = strong or anchored
        if len(choices) != 1:
            return None, bool(choices)
        r, = choices
        # If the glyph is centered in another genuine frame, retain it as
        # ambiguous rather than deciding between two advertisers.
        other_frames = [q for q in rects if q != r and framed.intersection(boxes[q])
                        and contains(q,x,cy) and ratio(b,q) >= .25]
        if other_frames:
            return None, True
        if ratio(b,r) < .8:
            recovered[r] += 1
        return r, False

    def build(line, glyphs):
        bounds = [g[1]['bbox'] for g in glyphs]
        spans = []
        for _, chunk in groupby(glyphs,key=lambda g:g[0]):
            group = list(chunk)
            spans.append({'text': ''.join(g[1]['c'] for g in group), 'size': group[0][2]})
        return {'bbox': [min(b[0] for b in bounds), min(b[1] for b in bounds),
                         max(b[2] for b in bounds), max(b[3] for b in bounds)],
                'wmode':line['wmode'], 'dir':line['dir'], 'spans':spans}

    for line in raw_lines:
        upright = (line['wmode'] == 1 and line['dir'][1] > .7 and abs(line['dir'][0]) < .3)
        glyphs = []
        for si, span in enumerate(line['spans']):
            for char in span.get('chars', []):
                r, ambiguous = owner(char, upright)
                ambiguous_count += int(ambiguous and not char['c'].isspace())
                glyphs.append((r, (si, char, span['size']), ambiguous))
        # Split only at real region boundaries, preserving consecutive glyphs
        # in each raw line and every original code point.
        for (r, ambiguous), chunk in groupby(glyphs, key=lambda g:(g[0],g[2])):
            group = [g[1] for g in chunk]
            if r is not None:
                assigned[r].append(build(line,group))
            elif any(not g[1]['c'].isspace() for g in group):
                unassigned.append((build(line,group),ambiguous))

    return assigned, recovered, unassigned, ambiguous_count


def gapped_organization_candidates(lines, name_pattern, contact_pattern):
    """Suggest a separated vertical organization name without rewriting ink.

    Only one geometrically aligned, unambiguous run with an explicit legal
    form is eligible. A gap must remain flagged for paper verification.
    """
    import re
    legal = re.compile(r'株式会社|有限会社|合同会社|合資会社|合名会社|税理士法人|弁護士法人|司法書士法人|行政書士法人|社会福祉法人|一般社団法人|公益社団法人|医療法人|学校法人|公益財団法人|一般財団法人')
    alphabet = re.compile(r'^[\u3400-\u9fff\U00020000-\U000323af\u3040-\u30ff々ヶーA-Za-zＡ-Ｚａ-ｚ0-9０-９・＆&（）() \t　]+$')
    eligible = [(i,l) for i,l in enumerate(lines)
                if l.get('vertical') and l.get('ambiguous_vertical') and l['text'].strip()
                and alphabet.fullmatch(l['text']) and not contact_pattern.search(l['text'])]
    out = []
    for i, lead in eligible:
        # Include the legal form only once; never combine two legal entities.
        if len(legal.findall(lead['text'])) != 1:
            continue
        x0,y0,x1,y1 = lead['bbox']
        w = x1-x0
        if w <= 0:
            continue
        related = []
        competing_legal_form = False
        for j, other in eligible:
            if i == j:
                continue
            a,b,c,d = other['bbox']; v=c-a
            if v<=0 or not .6 <= v/w <= 1.65:
                continue
            if max(0,min(x1,c)-max(x0,a)) < .8*min(w,v):
                continue
            if (abs(x0-a) > .18*min(w,v) and
                abs((x0+x1-a-c)/2) > .28*min(w,v)):
                continue
            gap = max(b-y1,y0-d)
            if -.45*min(w,v) <= gap <= 6*max(w,v):
                if legal.search(other['text']):
                    competing_legal_form = True
                    continue
                if (re.fullmatch(r'[0-9０-９〇○零一二三四五六七八九十百千]+', other['text'].strip()) or
                    re.search(r'(?:支店|営業所|支社|事務所|本社|本店|会長|社長|支店長|代表取締役)$',other['text'])):
                    continue
                if (lead['text'].strip().startswith(legal.search(lead['text'])[0]) and b>y0 or
                    lead['text'].strip().endswith(legal.search(lead['text'])[0]) and b<y0):
                    related.append((j,other))
        # An ambiguous group of three or more fragments remains unassembled.
        if competing_legal_form or len(related)!=1:
            continue
        j,other=related[0]
        order=sorted([(i,lead),(j,other)],key=lambda p:p[1]['bbox'][1])
        value=''.join(''.join(l['text'].split()) for _,l in order)
        if name_pattern.fullmatch(value) and not contact_pattern.search(value):
            out.append({'value':value,'line_indices':[k for k,_ in order],
                        'status':'visual_review_required'})
    return out
