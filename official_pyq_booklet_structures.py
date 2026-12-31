"""Cut printed chemical structures from two-column solution booklets using their own text layer."""
from __future__ import annotations

import re
from typing import Any

import fitz
import numpy as np

from official_pyq_pdf_watermark import remove_tagged_watermarks, repeated_footer_banner

SMILES = re.compile(r"<smiles>.*?</smiles>", re.I | re.S)
GROUP = re.compile(r"<smiles>.*?</smiles>(?:\s*<smiles>.*?</smiles>)*", re.I | re.S)
PICTURE = re.compile(r"\\includegraphics|!\[[^\]]*\]\(")


def _norm(text: str) -> str:
    s = str(text or "")
    s = re.sub(r"\\(?:begin|end)\s*\{[^}]*\}", "", s)
    s = re.sub(r"\\[A-Za-z]+", " ", s)
    return re.sub(r"[^a-z0-9]", "", s.lower())


def _words(text: str) -> list[str]:
    s = SMILES.sub(" ", str(text or ""))
    s = re.sub(r"\\includegraphics(?:\[[^\]]*\])?\{[^}]*\}|!\[[^\]]*\]\([^)]*\)", " ", s)
    s = re.sub(r"\\(?:begin|end)\s*\{[^}]*\}(?:\{[^}]*\})?", " ", s)
    s = re.sub(r"\\[A-Za-z]+", " ", s)
    return re.findall(r"[a-z]{3,}", s.lower())


def _cy(w) -> float:
    return (w[1] + w[3]) / 2


def _lines(words: list) -> list[list]:
    lines: list[list] = []
    for w in sorted(words, key=lambda w: (_cy(w), w[0])):
        best = None
        for line in lines[-4:]:
            if abs(_cy(line[0]) - _cy(w)) <= 5.5:
                best = line
                break
        if best is None:
            lines.append([w])
        else:
            best.append(w)
    for line in lines:
        line.sort(key=lambda w: w[0])
    return lines


def _union(words) -> fitz.Rect:
    r = fitz.Rect(words[0][:4])
    for w in words[1:]:
        r |= fitz.Rect(w[:4])
    return r


class _Booklet:
    def __init__(self, doc: fitz.Document):
        self.doc = doc
        self.cols: list[dict[str, Any]] = []
        self.renders: dict[int, Any] = {}
        side_margin: dict[int, float] = {}
        for pi in range(doc.page_count):
            page = doc[pi]
            remove_tagged_watermarks(doc, pi)
            words = [w for w in page.get_text("words") if w[3] - w[1] < 60]
            if not any(str(w[4]).lower() in ("ans.", "sol.") for w in words):
                # Keep a separator so a question never runs into an unrelated page.
                self.cols.append({"page": pi, "empty": True, "words": [], "rect": page.rect, "left": 0})
                continue
            rect = page.rect
            divider = None
            drawings = page.get_drawings()
            for dr in drawings:
                r = fitz.Rect(dr["rect"])
                if (
                    r.width < 3
                    and r.height > rect.height * 0.45
                    and rect.x0 + rect.width * 0.4 < r.x0 < rect.x0 + rect.width * 0.6
                ):
                    divider = r
                    break
            if divider is None:
                self.cols.append({"page": pi, "empty": True, "words": [], "rect": rect, "left": 0})
                continue
            top, bottom = divider.y0, divider.y1
            # The running header ends with a horizontal rule just below or at the divider's top.
            for dr in drawings:
                r = fitz.Rect(dr["rect"])
                if r.width > rect.width * 0.6 and r.height < 3:
                    if top - 4 <= r.y0 <= top + 6:
                        top = max(top, r.y1 + 0.6)
                    elif bottom - 6 <= r.y0 <= bottom + 4:
                        bottom = min(bottom, r.y0 - 1)
            footer = repeated_footer_banner(doc, pi)
            if footer is not None:
                bottom = min(bottom, footer.y0 - 4)
            for side in (0, 1):
                x0 = rect.x0 + rect.width * 0.035 if side == 0 else divider.x1 + 1.5
                x1 = divider.x0 - 1.5 if side == 0 else rect.x1 - rect.width * 0.02
                area = fitz.Rect(x0, top, x1, bottom)
                ws = [
                    w for w in words
                    if x0 <= (w[0] + w[2]) / 2 < x1 and top - 1 <= _cy(w) < bottom
                ]
                margins = [
                    w[0] for w in ws
                    if str(w[4]).lower() in ("ans.", "sol.") and w[0] < x0 + 35
                ]
                if margins:
                    side_margin[side] = min(margins)
                # A column without its own Ans./Sol. label uses the booklet's usual margin.
                left = side_margin.get(side, x0)
                self.cols.append(
                    {"page": pi, "empty": False, "words": ws, "rect": area, "left": left, "side": side, "divider": divider}
                )

        self.markers = []
        for ci, col in enumerate(self.cols):
            for w in col["words"]:
                m = re.fullmatch(r"(?:Q\.?)?(\d{1,3})\.", str(w[4]))
                if m and abs(w[0] - col["left"]) <= 12:
                    self.markers.append({"n": int(m.group(1)), "pos": (ci, float(w[1])), "word": w})
        self.markers.sort(key=lambda m: m["pos"])

    def pos(self, ci: int, w) -> tuple[int, float]:
        return ci, float(_cy(w))

    def words_between(self, start, end) -> list[tuple[int, Any]]:
        out = []
        for ci in range(start[0], min(end[0], len(self.cols) - 1) + 1):
            for w in self.cols[ci]["words"]:
                p = (ci, _cy(w))
                if start <= p < end:
                    out.append((ci, w))
        return out

    def locate(self, card: dict[str, Any]):
        try:
            n = int(card.get("printedNumber") or card.get("questionNumber") or 0)
        except (TypeError, ValueError):
            return None
        wanted = _words(card.get("text") or "")[:15]
        best = None
        best_score = 0.0
        for mi, m in enumerate(self.markers):
            if m["n"] != n:
                continue
            ci, y = m["pos"]
            end = None
            for later in self.markers[mi + 1:]:
                if later["n"] == n + 1:
                    end = later["pos"]
                    break
            limit = min(len(self.cols) - 1, ci + 3)
            stop = limit
            for c in range(ci + 1, limit + 1):
                if self.cols[c]["empty"]:
                    stop = c - 1
                    break
            fallback = (stop, float(self.cols[stop]["rect"].y1))
            if end is None or end > fallback:
                end = fallback
            ws = self.words_between((ci, y - 1), end)
            head = " ".join(str(w[4]) for _, w in ws[:200])
            have = set(_words(head))
            if wanted:
                score = sum(1 for w in wanted if w in have) / len(wanted)
            else:
                score = 0.0
            if score > best_score:
                best_score = score
                best = ((ci, y - 1), end)
        return best if best_score >= 0.7 else None

    def locate_by_page(self, n: int, pages: list[int]):
        """The only question with this number that is printed on one of these pages."""
        hits = []
        for mi, m in enumerate(self.markers):
            if m["n"] != n:
                continue
            span = self.span(mi)
            covered = {self.cols[c]["page"] + 1 for c in range(span[0][0], span[1][0] + 1)}
            if not pages or covered & set(pages):
                hits.append(span)
        return hits[0] if len(hits) == 1 else None

    def span(self, mi: int):
        m = self.markers[mi]
        ci, y = m["pos"]
        stop = min(len(self.cols) - 1, ci + 3)
        for c in range(ci + 1, stop + 1):
            if self.cols[c]["empty"]:
                stop = c - 1
                break
        end = (stop, float(self.cols[stop]["rect"].y1))
        for later in self.markers[mi + 1:]:
            if later["pos"] > end:
                break
            if later["n"] == m["n"] + 1:
                end = later["pos"]
                break
        return (ci, y - 1), end

    def marker(self, name: str, start, end):
        hits = [
            ((ci, float(w[1])), w)
            for ci, w in self.words_between(start, end)
            if str(w[4]).lower() == name and abs(w[0] - self.cols[ci]["left"]) <= 15
        ]
        hits.sort(key=lambda t: t[0])
        return hits[0] if hits else None

    def ink(self, pi: int, clip: fitz.Rect, scale: float = 3.0):
        page = self.doc[pi]
        clip = fitz.Rect(clip) & page.rect
        if clip.is_empty or clip.width < 1 or clip.height < 1:
            return np.zeros((0, 0), dtype=bool), clip
        pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), clip=clip, colorspace=fitz.csGRAY, alpha=False)
        arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width)
        actual = fitz.Rect(pix.x / scale, pix.y / scale, (pix.x + pix.width) / scale, (pix.y + pix.height) / scale)
        return arr < 160, actual

    def trim(self, ci: int, clip: fitz.Rect, erase: list[fitz.Rect] | None = None):
        col = self.cols[ci]
        clip = fitz.Rect(clip) & col["rect"]
        arr, actual = self.ink(col["page"], clip)
        if arr.size == 0:
            return None
        arr = arr.copy()
        h, w = arr.shape
        sx, sy = w / actual.width, h / actual.height
        for e in erase or []:
            a = max(0, int(np.floor((e.x0 - actual.x0) * sx)))
            b = min(w, int(np.ceil((e.x1 - actual.x0) * sx)))
            c = max(0, int(np.floor((e.y0 - actual.y0) * sy)))
            d = min(h, int(np.ceil((e.y1 - actual.y0) * sy)))
            if b > a and d > c:
                arr[c:d, a:b] = False
        ys, xs = np.where(arr)
        if len(xs) < 20:
            return None
        box = fitz.Rect(
            actual.x0 + xs.min() / sx,
            actual.y0 + ys.min() / sy,
            actual.x0 + (xs.max() + 1) / sx,
            actual.y0 + (ys.max() + 1) / sy,
        )
        if box.width < 8 or box.height < 8 or box.height > 300:
            return None
        padded = fitz.Rect(box.x0 - 2, box.y0 - 2, box.x1 + 2, box.y1 + 2) & clip
        return ci, padded

    def gaps(self, ci: int, x0: float, x1: float, y0: float, y1: float):
        """Horizontal white bands in a column region."""
        col = self.cols[ci]
        arr, actual = self.ink(col["page"], fitz.Rect(x0, y0, x1, y1))
        if arr.size == 0:
            return []
        rows = arr.any(axis=1)
        scale = actual.height / len(rows)
        out = []
        start = None
        for i, filled in enumerate(list(rows) + [True]):
            if not filled and start is None:
                start = i
            elif filled and start is not None:
                out.append((actual.y0 + start * scale, actual.y0 + i * scale))
                start = None
        return out


def _segments(text: str):
    return [s.strip() for s in re.split(r"\n|\\\\", str(text or "")) if _norm(s)]


def _find(book: _Booklet, anchor: str, start, end, *, last: bool = False):
    """Find a printed line matching an anchor; return (column, rect)."""
    target = _norm(anchor)
    if not target:
        return None
    matches = []
    for ci in range(start[0], end[0] + 1):
        ws = [w for c, w in book.words_between(start, end) if c == ci]
        for line in _lines(ws):
            for i in range(len(line)):
                acc = ""
                for j in range(i, len(line)):
                    acc += _norm(line[j][4])
                    if acc == target:
                        matches.append((ci, _union(line[i:j + 1])))
                        break
                    if not target.startswith(acc):
                        break
    if not matches:
        return None
    matches.sort(key=lambda m: (m[0], m[1].y0, m[1].x0))
    return matches[-1] if last else matches[0]


def _anchor(text: str, *, before: bool):
    segs = _segments(text)
    if not segs:
        return None
    return segs[-1] if before else segs[0]


def _find_anchor(book, text, start, end, *, before=False):
    anchor = _anchor(text, before=before)
    if not anchor or PICTURE.search(anchor):
        return None
    hit = _find(book, anchor, start, end, last=False)
    if hit:
        return hit
    # A long printed sentence may wrap across several lines. Match its nearest line part.
    tokens = re.sub(r"\\[A-Za-z]+", " ", anchor).split()
    if len(tokens) >= 4:
        for count in range(min(len(tokens) - 1, 8), 2, -1):
            part = " ".join(tokens[-count:] if before else tokens[:count])
            hit = _find(book, part, start, end)
            if hit:
                return hit
    return None


def _row_border(col, a, b, lo, hi, gaps) -> float:
    """Where one row of choices ends and the next begins."""
    widest = max(g[1] - g[0] for g in gaps)
    middle = (lo + hi) / 2
    # Two-line options have equal gaps inside and between them; the border is nearest the middle.
    gap = min((g for g in gaps if g[1] - g[0] >= widest * 0.7), key=lambda g: abs(sum(g) / 2 - middle))
    if len(a) == 1 and len(b) == 1:
        # "P=..., Q=..." then "R=..., S=...": the next choice starts where the first name returns.
        def lead(w):
            m = re.match(r"\(?([A-Z])\)?\s*[=:]", str(w[4]))
            return m.group(1) if m else None

        x = a[0][2]
        near = [w for w in col["words"] if w[0] >= x and lo - 14 <= _cy(w) <= hi + 14 and lead(w)]
        near.sort(key=lambda w: (round(_cy(w) / 6), w[0]))
        if near and abs(_cy(near[0]) - lo) < 14:
            name = lead(near[0])
            again = [w for w in near[1:] if lead(w) == name and _cy(w) > lo + 8]
            if len(again) == 1:
                before = [w for w in near if _cy(w) < _cy(again[0]) - 6]
                if before:
                    y0, y1 = _cy(before[-1]), _cy(again[0])
                    inside = [g for g in gaps if y0 < sum(g) / 2 < y1]
                    if inside:
                        gap = max(inside, key=lambda g: g[1] - g[0])
    return sum(gap) / 2


def _option_crops(book: _Booklet, card, start, end, answer, *, refit: bool = False):
    options = card.get("options") or []
    if not refit:
        if len(options) != 4 or not all(SMILES.search(str(o or "")) for o in options):
            return None
        if any(PICTURE.search(str(o or "")) for o in options):
            return None
    if answer is None:
        return None
    ws = book.words_between(start, answer[0])
    labels = []
    for ci, w in ws:
        if re.fullmatch(r"\((?:[1-4]|[A-D])\)", str(w[4])):
            labels.append((ci, w))
    if len(labels) > 4:
        # "(1) to (4)" inside the question text comes before the four choices.
        labels = sorted(labels, key=lambda t: (t[0], _cy(t[1])))[-4:]
    labels.sort(key=lambda t: (t[0], round(_cy(t[1]) / 8), t[1][0]))
    # Sort by rows more carefully below.
    if len(labels) != 4 or len({ci for ci, _ in labels}) != 1:
        return None
    ci = labels[0][0]
    rows: list[list] = []
    for _, w in sorted(labels, key=lambda t: _cy(t[1])):
        if rows and abs(_cy(rows[-1][0]) - _cy(w)) < 8:
            rows[-1].append(w)
        else:
            rows.append([w])
    for row in rows:
        row.sort(key=lambda w: w[0])
    flat = [w for row in rows for w in row]
    names = [str(w[4])[1] for w in flat]
    if names[0] not in ("1", "A"):
        return None
    expected = list("1234") if names[0] == "1" else list("ABCD")
    if sum(a != b for a, b in zip(names, expected)) > 1:
        return None

    col = book.cols[ci]
    area = col["rect"]
    first = rows[0]
    first_top = min(w[1] for w in first)
    top = None
    stem_anchor = _find_anchor(book, card.get("text") or "", start, (ci, _cy(first[0])), before=True)
    if stem_anchor and stem_anchor[0] == ci:
        top = stem_anchor[1].y1
        # Descenders of the other words on that line can reach a little lower.
        for w in col["words"]:
            if abs(_cy(w) - (stem_anchor[1].y0 + stem_anchor[1].y1) / 2) < 5 and w[3] < first_top:
                top = max(top, float(w[3]))
        # Only the beginning of a wrapped sentence was found; skip the rest of that sentence.
        tail = _norm(card.get("text") or "")
        while True:
            below = [
                line for line in _lines([w for c, w in ws if c == ci])
                if top - 1 <= line[0][1] < first_top - 2 and line[0][1] - top < 8
            ]
            if not below:
                break
            key = _norm(" ".join(str(w[4]) for w in below[0]))
            if not key or key not in tail:
                break
            top = _union(below[0]).y1
    elif refit:
        if start[0] != ci and first_top - area.y0 < 80:
            top = area.y0
    if top is None:
        gaps = book.gaps(ci, area.x0, area.x1, max(area.y0, first_top - 100), _cy(first[0]))
        gaps = [g for g in gaps if g[1] - g[0] >= 1.5]
        if not gaps:
            return None
        top = sum(gaps[-1]) / 2

    if answer[0][0] == ci:
        bottom = answer[1][1]
    else:
        bottom = area.y1

    splits = [top]
    for a, b in zip(rows, rows[1:]):
        lo = min(_cy(w) for w in a)
        hi = max(_cy(w) for w in b)
        gaps = book.gaps(ci, area.x0, area.x1, lo, hi)
        if not gaps:
            return None
        splits.append(_row_border(col, a, b, lo, hi, gaps))
    splits.append(bottom)

    out = []
    for ri, row in enumerate(rows):
        for li, label in enumerate(row):
            right = row[li + 1][0] - 1 if li + 1 < len(row) else area.x1
            clip = fitz.Rect(label[2] + 0.8, splits[ri], right, splits[ri + 1])
            crop = book.trim(ci, clip)
            if crop is None:
                return None
            out.append(crop)
    return out


def _field_crops(book: _Booklet, text: str, start, end, *, solution: bool, sol=None, answer=None):
    groups = list(GROUP.finditer(text or ""))
    if not groups:
        return []
    out = []
    cursor = start
    for gi, group in enumerate(groups):
        before_text = text[groups[gi - 1].end() if gi else 0:group.start()]
        after_text = text[group.end():groups[gi + 1].start() if gi + 1 < len(groups) else len(text)]
        prev = None
        prev_is_sol = False
        if _norm(before_text):
            prev = _find_anchor(book, before_text, cursor, end, before=True)
            if prev is None:
                return None
        elif gi == 0 and solution and sol is not None:
            prev = (sol[0][0], fitz.Rect(sol[1][:4]))
            prev_is_sol = True
        else:
            return None

        nxt = None
        if _norm(after_text):
            search_from = (prev[0], prev[1].y0 - 1)
            nxt = _find_anchor(book, after_text, search_from, end, before=False)
            if nxt is None:
                return None
        elif gi + 1 < len(groups):
            return None

        candidates = []
        pc = prev[0]
        pr = prev[1]
        if nxt is not None:
            nc, nr = nxt
        elif end is not None:
            nc = end[0]
            nr = fitz.Rect(book.cols[nc]["rect"].x0, end[1], book.cols[nc]["rect"].x1, end[1])
        else:
            return None
        if nc < pc or nc > pc + 1:
            return None

        for ci in range(pc, nc + 1):
            col = book.cols[ci]
            area = col["rect"]
            left, right = area.x0, area.x1
            top = pr.y1 if ci == pc else area.y0
            bottom = nr.y0 if ci == nc else area.y1
            erase = []

            if prev_is_sol and ci == pc:
                # The solution label is often printed beside the first structure.
                beside = fitz.Rect(pr.x1 + 1, pr.y0, area.x1, pr.y1)
                ink, _ = book.ink(col["page"], beside)
                if ink.size and ink.any():
                    left = pr.x1 + 1
                    lower = area.y0
                    if answer is not None and answer[0][0] == ci and answer[1][3] <= pr.y1:
                        lower = max(lower, answer[1][3])
                    top = max(lower, pr.y0 - 35)
                    erase.append(fitz.Rect(pr.x0 - 0.5, pr.y0, pr.x1 + 0.5, pr.y1))

            if not prev_is_sol and ci == pc and pr.x1 < area.x1 - 40 and not any(
                w[0] >= pr.x1 - 0.5 and abs(_cy(w) - (pr.y0 + pr.y1) / 2) < 5 and len(_norm(w[4])) > 5
                for w in col["words"]
            ):
                # A structure printed to the right of the sentence that introduces it.
                beside, _ = book.ink(col["page"], fitz.Rect(pr.x1 + 2, pr.y0 + 2, area.x1, pr.y1 - 2))
                if beside.size and beside.sum() > 15:
                    above = [
                        w[3] for w in col["words"]
                        if w[3] <= pr.y0 + 3 and w[0] < pr.x1 - 5 and (ci, _cy(w)) >= start
                        and (len(_norm(w[4])) > 3 or w[0] < pr.x0 + 20)
                    ]
                    rise = max(above) if above else max(area.y0, start[1] if ci == start[0] else area.y0)
                    rise = max(rise, pr.y0 - 60)
                    if rise < top:
                        left, top = pr.x1 + 1.5, rise

            side = False
            if nxt is not None and ci == nc and nr.x0 > left + 25:
                # A caption printed to the right of the structure.
                probe_left = left
                probe = fitz.Rect(probe_left, nr.y0, nr.x0 - 1, nr.y1)
                ink, _ = book.ink(col["page"], probe)
                if ink.size and ink.sum() > 10 and (nr.x0 > area.x0 + area.width * 0.35 or not any(
                    left - 2 <= w[0] < nr.x0 - 1 and abs(_cy(w) - (nr.y0 + nr.y1) / 2) < 5 and len(_norm(w[4])) > 3
                    for w in col["words"]
                )):
                    side = True
                    right = nr.x0 - 1.5
                    below = [
                        w[1] for w in col["words"]
                        if w[1] >= nr.y1 - 1 and (ci, _cy(w)) < end
                    ]
                    bottom = min(below) if below else area.y1
                    bottom = min(bottom, nr.y1 + 45)
                    if ci == end[0]:
                        bottom = min(bottom, end[1])

            if bottom - top < 5 or right - left < 5:
                continue
            crop = book.trim(ci, fitz.Rect(left, top, right, bottom), erase)
            if crop is not None:
                candidates.append(crop)
        if len(candidates) != 1:
            return None
        out.append(candidates[0])
        ci, box = candidates[0]
        if nxt is not None:
            cursor = (nxt[0], nxt[1].y0 - 0.5)
        else:
            cursor = (ci, box.y1)
    return out


_PIC_FULL = re.compile(r"\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}|!\[[^\]]*\]\(([^)]+)\)")


def _duplicate_picture_tail(doc: fitz.Document, paper_id: str, text: str) -> str | None:
    """Remove a final line that only repeats labels already printed inside the preceding picture."""
    import official_pyq_compare as opc
    from urllib.parse import parse_qs

    pics = list(_PIC_FULL.finditer(text or ""))
    if not pics:
        return None
    last = pics[-1]
    tail = text[last.end():].strip()
    if not tail or "\n" in tail or len(tail) > 120 or "$" in tail or "\\" in tail:
        return None
    tokens = re.findall(r"[a-z0-9]+", tail.lower())
    if len(tokens) < 3:
        return None
    url = (last.group(1) or last.group(2) or "").replace("\\&", "&")
    clip = None
    page_no = None
    mp = opc._mathpix_box(url)
    if mp:
        # The saved crop is fitted to the drawing. The raw Mathpix box can stop
        # before a label that the picture itself prints (Q61 "Iodoform test").
        local = opc.local_crop_for_mathpix(url)
        local_box = None
        if local and "?" in local:
            q = parse_qs(local.split("?", 1)[1])
            try:
                local_box = (
                    int(q["page"][0]),
                    float(q["x0"][0]),
                    float(q["y0"][0]),
                    float(q["x1"][0]),
                    float(q["y1"][0]),
                )
            except (KeyError, ValueError, IndexError):
                local_box = None
        if local_box and 1 <= local_box[0] <= doc.page_count:
            page_no = local_box[0]
            r = doc[page_no - 1].rect
            clip = fitz.Rect(
                r.x0 + local_box[1] * r.width,
                r.y0 + local_box[2] * r.height,
                r.x0 + local_box[3] * r.width,
                r.y0 + local_box[4] * r.height,
            )
        else:
            parts = opc._read_meta(paper_id).get("parts") or []
            page_no = opc._mapped_mathpix_page(parts, mp[0], mp[1])
            if page_no and 1 <= page_no <= doc.page_count:
                r = doc[page_no - 1].rect
                s = 72.0 / 250.0
                clip = fitz.Rect(r.x0 + mp[2] * s, r.y0 + mp[3] * s, r.x0 + (mp[2] + mp[4]) * s, r.y0 + (mp[3] + mp[5]) * s)
    elif url.startswith(opc.CROP_URL_PREFIX) and "?" in url:
        q = parse_qs(url.split("?", 1)[1])
        try:
            page_no = int(q["page"][0])
            if 1 <= page_no <= doc.page_count:
                r = doc[page_no - 1].rect
                clip = fitz.Rect(
                    r.x0 + float(q["x0"][0]) * r.width,
                    r.y0 + float(q["y0"][0]) * r.height,
                    r.x0 + float(q["x1"][0]) * r.width,
                    r.y0 + float(q["y1"][0]) * r.height,
                )
        except (KeyError, ValueError, IndexError):
            return None
    if clip is None or not page_no:
        return None

    # The scan box may stop slightly before the end of a label; use the same column.
    page = doc[page_no - 1]
    words = page.get_text("words")
    inside = [
        w for w in words
        if clip.x0 - 2 <= w[0] <= clip.x1 and clip.y0 - 2 <= _cy(w) <= clip.y1 + 2
    ]
    have = set(re.findall(r"[a-z0-9]+", " ".join(str(w[4]) for w in inside).lower()))
    if not all(t in have for t in tokens):
        return None
    # Only remove it when the same words are not also printed directly below the picture.
    below = [
        w for w in words
        if clip.x0 - 30 <= w[0] <= clip.x1 + 10 and clip.y1 + 2 < _cy(w) <= clip.y1 + 35
    ]
    below_tokens = set(re.findall(r"[a-z0-9]+", " ".join(str(w[4]) for w in below).lower()))
    if all(t in below_tokens for t in tokens):
        return None
    return text[:last.end()].rstrip()


def booklet_structure_crops(paper_id: str, cards: list[dict[str, Any]]) -> dict[str, Any]:
    import official_pyq_compare as opc

    path = opc._raw_original_file(paper_id) or opc._original_file(paper_id)
    if path is None or path.suffix.lower() != ".pdf":
        raise opc.OriginalMissingError(opc.ORIGINAL_MISSING_MESSAGE)
    results = []
    with fitz.open(str(path)) as doc:
        book = _Booklet(doc)

        def save(crop):
            ci, clip = crop
            pi = book.cols[ci]["page"]
            page = doc[pi]
            r = page.rect
            box = (
                (clip.x0 - r.x0) / r.width,
                (clip.y0 - r.y0) / r.height,
                (clip.x1 - r.x0) / r.width,
                (clip.y1 - r.y0) / r.height,
            )
            return opc._save_crop(paper_id, pi + 1, page, clip, opc._CROP_DPI / 72.0, box)["url"]

        for card in cards[:100]:
            if not isinstance(card, dict):
                continue
            duplicate_free = _duplicate_picture_tail(doc, paper_id, str(card.get("solution") or ""))
            has_smiles = SMILES.search(
                "\n".join(
                    [str(card.get("text") or ""), str(card.get("solution") or "")]
                    + [str(o or "") for o in (card.get("options") or [])]
                )
            )
            if not has_smiles:
                if duplicate_free is not None:
                    results.append({
                        "id": str(card.get("id") or ""),
                        "printedNumber": card.get("printedNumber"),
                        "duplicateSolution": {"before": str(card.get("solution") or ""), "after": duplicate_free},
                    })
                continue
            found = book.locate(card)
            if not found:
                if duplicate_free is not None:
                    results.append({
                        "id": str(card.get("id") or ""),
                        "printedNumber": card.get("printedNumber"),
                        "duplicateSolution": {"before": str(card.get("solution") or ""), "after": duplicate_free},
                    })
                continue
            start, end = found
            ws = book.words_between(start, end)

            def marker(name, after=start):
                hits = [
                    ((ci, float(w[1])), w)
                    for ci, w in ws
                    if str(w[4]).lower() == name
                    and abs(w[0] - book.cols[ci]["left"]) <= 15
                    and (ci, _cy(w)) >= after
                ]
                hits.sort(key=lambda t: t[0])
                return hits[0] if hits else None

            answer = marker("ans.")
            sol = marker("sol.", answer[0] if answer else start)
            result: dict[str, Any] = {"id": str(card.get("id") or ""), "printedNumber": card.get("printedNumber")}
            options = _option_crops(book, card, start, end, answer)
            if options:
                result["options"] = [save(c) for c in options]
            for field in ("text", "solution"):
                text = str(card.get(field) or "")
                if not SMILES.search(text):
                    continue
                if field == "solution":
                    if sol is None:
                        continue
                    fs, fe = (sol[0][0], sol[1][1] - 1), end
                else:
                    fs = start
                    fe = answer[0] if answer else end
                crops = _field_crops(
                    book, text, fs, fe,
                    solution=field == "solution",
                    sol=sol,
                    answer=answer,
                )
                if crops:
                    result[field] = {
                        "groups": [m.group(0) for m in GROUP.finditer(text)],
                        "urls": [save(c) for c in crops],
                    }
            if duplicate_free is not None and "solution" not in result:
                result["duplicateSolution"] = {"before": str(card.get("solution") or ""), "after": duplicate_free}
            if len(result) > 2:
                results.append(result)
    return {"cards": results}
