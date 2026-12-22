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
