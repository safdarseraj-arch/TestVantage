"""Fit every picture of a two-column solutions booklet to its printed drawing.

The PDF's own text layer says where each question, its choices and its solution are.
A picture never crosses the column divider and never takes in lines that the card
already shows as text. The same input always gives the same box. Pixels only.
"""
from __future__ import annotations

import json
import logging
import re
import threading
from typing import Any
from urllib.parse import parse_qs

import fitz
import numpy as np

import official_pyq_booklet_structures as bs

logger = logging.getLogger(__name__)

_SCALE = 3.0
_PAD = 1.8
_LOCK = threading.Lock()
_PIC = re.compile(r"\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}|!\[[^\]]*\]\(([^)]+)\)")
_LABEL = re.compile(r"\([1-4]\)")
_CAPTION = r"\(?\s*(?:[IVX]{1,4}|[A-Za-z]|[1-6])\s*\)?[.:]?"
_CAPTIONED = re.compile(
    rf"<smiles>.*?</smiles>\s*{_CAPTION}(?:\s*<smiles>.*?</smiles>\s*{_CAPTION})+", re.I | re.S
)
_CAPTIONED_BEFORE = re.compile(
    rf"(?:^|(?<=\n))[ \t]*{_CAPTION}\s*<smiles>.*?</smiles>(?:\s*{_CAPTION}\s*<smiles>.*?</smiles>)+", re.I | re.S
)


# "P \rightarrow \square" right under a drawing: the scan read a box drawn in the figure as text.
_BOX_LABEL = re.compile(
    r"(\\(?:includegraphics)(?:\[[^\]]*\])?\{([^}]+)\}|!\[[^\]]*\]\(([^)]+)\))(\s*\$\$\s*\\begin\{aligned\}\s*)"
    r"&?\s*((?:(?!\\\\)[^\n]){1,60}?\\square(?:(?!\\\\)[^\n]){0,30}?)\s*\\\\\s*"
)
_COORD = re.compile(r"^[A-Za-z]?\s*\(\s*[-−–]?\s*[\d.]+\s*(?:,\s*[-−–]?\s*[\d.]+\s*){1,2}\)$")


def _inter(a: fitz.Rect, b: fitz.Rect) -> float:
    w = min(a.x1, b.x1) - max(a.x0, b.x0)
    h = min(a.y1, b.y1) - max(a.y0, b.y0)
    return w * h if w > 0 and h > 0 else 0.0


def _area(r: fitz.Rect) -> float:
    return max(0.0, r.x1 - r.x0) * max(0.0, r.y1 - r.y0)


def _grow(r: fitz.Rect, dx: float, dy: float | None = None) -> fitz.Rect:
    dy = dx if dy is None else dy
    return fitz.Rect(r.x0 - dx, r.y0 - dy, r.x1 + dx, r.y1 + dy)


def _clip(r: fitz.Rect, lim: fitz.Rect) -> fitz.Rect:
    return fitz.Rect(max(r.x0, lim.x0), max(r.y0, lim.y0), min(r.x1, lim.x1), min(r.y1, lim.y1))


def _join(a: fitz.Rect, b: fitz.Rect) -> fitz.Rect:
    return fitz.Rect(min(a.x0, b.x0), min(a.y0, b.y0), max(a.x1, b.x1), max(a.y1, b.y1))


def _plain(text: str) -> str:
    s = _PIC.sub(" ", str(text or ""))
    s = bs.SMILES.sub(" ", s)
    s = re.sub(r"\\(?:begin|end)\s*\{[^}]*\}", " ", s)
    return re.sub(r"\\[A-Za-z]+", " ", s)


def _tokens(text: str) -> list[str]:
    return re.findall(r"[a-z]{2,}", str(text).lower())


def _alnum(text: str) -> str:
    return re.sub(r"[^a-z0-9]", "", str(text).lower())


class _Ink:
    """Ink of one column, rendered once."""

    def __init__(self, page: fitz.Page, area: fitz.Rect):
        pix = page.get_pixmap(matrix=fitz.Matrix(_SCALE, _SCALE), clip=area, colorspace=fitz.csGRAY, alpha=False)
        arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.stride)[:, : pix.width]
        self.arr = arr < 170
        self.ox, self.oy = pix.x / _SCALE, pix.y / _SCALE
        self.h, self.w = self.arr.shape

    def px(self, r: fitz.Rect) -> tuple[int, int, int, int]:
        x0 = min(self.w, max(0, int(round((r.x0 - self.ox) * _SCALE))))
        x1 = min(self.w, max(0, int(round((r.x1 - self.ox) * _SCALE))))
        y0 = min(self.h, max(0, int(round((r.y0 - self.oy) * _SCALE))))
        y1 = min(self.h, max(0, int(round((r.y1 - self.oy) * _SCALE))))
        return x0, y0, max(x0, x1), max(y0, y1)

    def rect(self, x0, y0, x1, y1) -> fitz.Rect:
        return fitz.Rect(self.ox + x0 / _SCALE, self.oy + y0 / _SCALE, self.ox + x1 / _SCALE, self.oy + y1 / _SCALE)

    def sub(self, r: fitz.Rect, erase=()):
        x0, y0, x1, y1 = self.px(r)
        a = self.arr[y0:y1, x0:x1].copy()
        for e in erase:
            ex0, ey0, ex1, ey1 = self.px(e)
            a[max(0, ey0 - y0): max(0, ey1 - y0), max(0, ex0 - x0): max(0, ex1 - x0)] = False
        return a, x0, y0

    def bbox(self, r: fitz.Rect, erase=()) -> fitz.Rect | None:
        a, x0, y0 = self.sub(r, erase)
        if not a.size or a.sum() < 12:
            return None
        ys = np.flatnonzero(a.any(axis=1))
        xs = np.flatnonzero(a.any(axis=0))
        return self.rect(x0 + xs[0], y0 + ys[0], x0 + xs[-1] + 1, y0 + ys[-1] + 1)

    def rows(self, r: fitz.Rect, erase=()):
        a, _, y0 = self.sub(r, erase)
        return (a.any(axis=1) if a.size else np.zeros(0, bool)), self.oy + y0 / _SCALE

    def cols(self, r: fitz.Rect, erase=()):
        a, x0, _ = self.sub(r, erase)
        return (a.any(axis=0) if a.size else np.zeros(0, bool)), self.ox + x0 / _SCALE


def _runs(values, origin: float) -> list[tuple[float, float]]:
    out, start = [], None
    for i, v in enumerate(list(values) + [False]):
        if v and start is None:
            start = i
        elif not v and start is not None:
            out.append((origin + start / _SCALE, origin + i / _SCALE))
            start = None
    return out


def _merge(runs, gap: float):
    out: list[list[float]] = []
    for a, b in runs:
        if out and a - out[-1][1] < gap:
            out[-1][1] = b
        else:
            out.append([a, b])
    return [(a, b) for a, b in out]


class _Fitter:
    def __init__(self, doc: fitz.Document):
        self.doc = doc
        self.book = bs._Booklet(doc)
        self.inks: dict[int, _Ink] = {}
        # Drawings that took back labels the scan had split off; later passes keep that size.
        self.grown: dict[str, list[float]] = {}
        self.grown_changed = False
        self.by_page: dict[int, list[int]] = {}
        for ci, col in enumerate(self.book.cols):
            if not col["empty"]:
                self.by_page.setdefault(col["page"], []).append(ci)

    @property
    def usable(self) -> bool:
        return len(self.book.markers) >= 5

    def ink(self, ci: int) -> _Ink:
        if ci not in self.inks:
            col = self.book.cols[ci]
            if len(self.inks) > 6:
                self.inks.pop(next(iter(self.inks)))
            self.inks[ci] = _Ink(self.doc[col["page"]], col["rect"])
        return self.inks[ci]

    # ---- coordinates
    def to_rect(self, pi: int, box) -> fitz.Rect:
        r = self.doc[pi].rect
        return fitz.Rect(r.x0 + box[0] * r.width, r.y0 + box[1] * r.height, r.x0 + box[2] * r.width, r.y0 + box[3] * r.height)

    def to_frac(self, pi: int, c: fitz.Rect):
        r = self.doc[pi].rect
        return ((c.x0 - r.x0) / r.width, (c.y0 - r.y0) / r.height, (c.x1 - r.x0) / r.width, (c.y1 - r.y0) / r.height)

    def column_of(self, pi: int, r: fitz.Rect, allowed=None) -> int | None:
        cols = self.by_page.get(pi) or []
        if allowed is not None:
            cols = [c for c in cols if c in allowed] or cols
        if not cols:
            return None
        best = max(cols, key=lambda c: _inter(self.book.cols[c]["rect"], r))
        return best if _inter(self.book.cols[best]["rect"], r) > 0 else None

    # ---- question layout
    def question(self, card: dict[str, Any], pages: list[int]):
        try:
            n = int(card.get("printedNumber") or card.get("questionNumber") or 0)
        except (TypeError, ValueError):
            return None
        span = self.book.locate(card) or (self.book.locate_by_page(n, pages) if pages else None)
        return self.layout(span) if span else None

    def layout(self, span):
        (c0, y0), (c1, y1) = span
        book = self.book
        top = self._start_y(c0, y0 + 1)
        bottom = y1
        nxt = next((m for m in book.markers if m["pos"] == (c1, y1)), None)
        if nxt is not None:
            bottom = self._start_y(c1, y1)
        # A section heading ends the last question of a section.
        for ci, w in sorted(book.words_between((c0, y0), (c1, y1)), key=lambda t: (t[0], t[1][1])):
            if re.match(r"SECTION", str(w[4]), re.I) and (ci, w[1]) > (c0, y0 + 20):
                c1, bottom = ci, float(w[1]) - 1
                break
        start, end = (c0, top), (c1, bottom)
        answer = book.marker("ans.", start, end)
        sol = book.marker("sol.", answer[0] if answer else start, end)
        return {"start": start, "end": end, "answer": answer, "sol": sol}

    def _start_y(self, ci: int, y: float) -> float:
        """Top of a question. A drawing printed beside the number can rise above it."""
        col = self.book.cols[ci]
        area = col["rect"]
        ink = self.ink(ci)
        lo = max(area.y0, y - 70)
        rows, origin = ink.rows(fitz.Rect(area.x0, lo, area.x1, y + 8))
        bands = _merge(_runs(rows, origin), 2.0)
        top = y - 1.5
        for a, b in bands:
            if a < y + 4 and b > y + 2:
                top = min(top, a - 1)
                break
        # Detached labels of that drawing ("NO2") sit just above it.
        for a, b in reversed(bands):
            if b <= top + 1.5 and top - b < 5:
                inside = [w for w in col["words"] if a - 2 <= bs._cy(w) <= b + 2]
                if inside and all(len(_alnum(w[4])) <= 5 for w in inside) and not any(
                    re.fullmatch(r"(?i)ans\.|sol\.|\d{1,3}\.", str(w[4])) for w in inside
                ) and b - a < 16 and top < y - 6:
                    top = a - 1
                else:
                    break
        return max(area.y0, top)

    def region(self, ci: int, start, end) -> fitz.Rect | None:
        if not start[0] <= ci <= end[0]:
            return None
        a = self.book.cols[ci]["rect"]
        y0 = start[1] if ci == start[0] else a.y0
        y1 = end[1] if ci == end[0] else a.y1
        return fitz.Rect(a.x0, y0, a.x1, y1) if y1 - y0 > 4 else None

    def solution_span(self, q):
        if q["sol"] is not None:
            (ci, _), w = q["sol"]
        elif q["answer"] is not None:
            (ci, _), w = q["answer"]
            return (ci, float(w[3]) + 0.5), q["end"]
        else:
            return None
        col = self.book.cols[ci]
        top = col["rect"].y0
        if q["answer"] is not None and q["answer"][0][0] == ci:
            top = max(top, float(q["answer"][1][3]) + 0.5)
        elif ci == q["start"][0]:
            top = max(top, q["start"][1])
        if top < w[1] - 1:
            # Keep only ink that belongs with the Sol. line.
            ink = self.ink(ci)
            rows, origin = ink.rows(fitz.Rect(col["rect"].x0, top, col["rect"].x1, w[3]))
            bands = _runs(rows, origin)
            if bands:
                top = max(top, bands[0][0] - 1.5)
        return (ci, top), q["end"]

    def stem_span(self, q):
        end = q["answer"][0] if q["answer"] is not None else (q["sol"][0] if q["sol"] is not None else q["end"])
        return q["start"], end

    # ---- text lines
    def lines(self, ci: int, region: fitz.Rect):
        ws = [w for w in self.book.cols[ci]["words"] if region.y0 - 1 <= bs._cy(w) <= region.y1 + 1]
        return bs._lines(ws)

    def margin_labels(self, ci: int):
        col = self.book.cols[ci]
        return [
            fitz.Rect(w[:4]) for w in col["words"]
            if abs(w[0] - col["left"]) <= 12 and re.fullmatch(r"(?i)ans\.|sol\.|(?:Q\.?)?\d{1,3}\.", str(w[4]))
        ]

    @staticmethod
    def is_card_text(line, text_key: str, text_tokens: set[str]) -> bool:
        """This printed line is already shown as text on the card."""
        words = [str(w[4]) for w in line if not re.fullmatch(r"(?i)ans\.|sol\.", str(w[4]))]
        if not words:
            return False
        joined = " ".join(words)
        toks = _tokens(joined)
        key = _alnum(joined)
        if len(key) >= 8 and key in text_key:
            return True
        if len(toks) >= 3:
            hit = sum(t in text_tokens for t in toks)
            return hit / len(toks) >= 0.75
        return False

    # ---- fitting
    def pad(self, ci: int, r: fitz.Rect, lim: fitz.Rect, erase=()) -> fitz.Rect:
        ink = self.ink(ci)
        out = fitz.Rect(r)
        for side in ("x0", "x1", "y0", "y1"):
            d = 0.0
            while d < _PAD:
                step = d + 0.34
                strip = {
                    "x0": fitz.Rect(r.x0 - step, r.y0, r.x0, r.y1),
                    "x1": fitz.Rect(r.x1, r.y0, r.x1 + step, r.y1),
                    "y0": fitz.Rect(r.x0, r.y0 - step, r.x1, r.y0),
                    "y1": fitz.Rect(r.x0, r.y1, r.x1, r.y1 + step),
                }[side]
                a, _, _ = ink.sub(strip, erase)
                if a.size and a.any():
                    break
                d = step
            setattr(out, side, getattr(r, side) + (-d if side.endswith("0") else d))
        return _clip(out, lim)

    def complete(self, ci: int, r: fitz.Rect, lim: fitz.Rect, erase, reach_x=40.0, reach_y=14.0) -> fitz.Rect:
        """Follow ink that crosses an edge until it ends."""
        ink = self.ink(ci)
        out = fitz.Rect(r)
        start = fitz.Rect(r)
        words = [fitz.Rect(w[:4]) for w in self.book.cols[ci]["words"]]
        words = [w for w in words if _inter(w, lim) > 0 and not any(_inter(w, e) > _area(w) * 0.5 for e in erase)]
        for _ in range(4):
            before = tuple(out)
            # Whole words that the edge cuts through.
            for w in words:
                core = fitz.Rect(w.x0 + 0.3, w.y0 + w.height * 0.25, w.x1 - 0.3, w.y1 - w.height * 0.25)
                part = _inter(core, out)
                if 0 < part < _area(core) * 0.98:
                    g = ink.bbox(_clip(_grow(w, 0.3, 0), lim), erase)
                    if g is None:
                        continue
                    if (g.x1 <= start.x1 + reach_x and g.x0 >= start.x0 - reach_x
                            and g.y1 <= start.y1 + reach_y and g.y0 >= start.y0 - reach_y):
                        out = _join(out, g)
            for side in ("x0", "x1", "y0", "y1"):
                horiz = side[0] == "x"
                fwd = side.endswith("1")
                edge = getattr(out, side)
                reach = (getattr(start, side) + (reach_x if horiz else reach_y) * (1 if fwd else -1))
                reach = min(reach, getattr(lim, side)) if fwd else max(reach, getattr(lim, side))
                if (reach - edge if fwd else edge - reach) < 0.5:
                    continue
                lo, hi = (edge - 0.7, reach) if fwd else (reach, edge + 0.7)
                strip = fitz.Rect(lo, out.y0, hi, out.y1) if horiz else fitz.Rect(out.x0, lo, out.x1, hi)
                vals, origin = ink.cols(strip, erase) if horiz else ink.rows(strip, erase)
                runs = _merge(_runs(vals, origin), 1.6 if horiz else 0.7)
                if not runs:
                    continue
                a, b = runs[0] if fwd else runs[-1]
                if fwd and a <= edge + 0.4 and b > edge + 0.3:
                    if b < reach - 0.4 or reach >= getattr(lim, side) - 0.01:
                        setattr(out, side, min(b, reach))
                elif not fwd and b >= edge - 0.4 and a < edge - 0.3:
                    if a > reach + 0.4 or reach <= getattr(lim, side) + 0.01:
                        setattr(out, side, max(a, reach))
            if tuple(out) == before:
                break
        return _clip(out, lim)

    def extend_phrase(self, ci: int, r: fitz.Rect, lim: fitz.Rect, erase, reach=110.0, text="", option=False) -> fitz.Rect:
        """Finish a label whose words continue past the right edge ("+ve Iodoform test")."""
        out = fitz.Rect(r)
        col = self.book.cols[ci]
        plain = _plain(text)
        key, toks = _alnum(plain), set(_tokens(plain))
        ws = [w for w in col["words"]
              if r.y0 <= bs._cy(w) <= r.y1 and not any(_inter(fitz.Rect(w[:4]), e) > 0 for e in erase)]
        # The booklet itself may print the last letters of a label across its divider.
        far = lim.x1 + (8 if col.get("side") == 0 and lim.x1 >= col["rect"].x1 - 0.5 else 0)
        for line in bs._lines(ws):
            inside = [w for w in line if r.x0 <= (w[0] + w[2]) / 2 <= r.x1]
            if not inside or self.is_card_text(line, key, toks):
                continue
            if option and len(inside) < 2:
                continue
            end = max(w[2] for w in inside)
            # The same on the left: "A (16, 16)" cut by the edge.
            begin = min(w[0] for w in inside)
            head = [inside[0]]
            for w in inside[1:]:
                if w[0] - head[-1][2] >= 6:
                    break
                head.append(w)
            left = []
            for w in reversed(line):
                if w[2] <= begin + 0.5 and begin - w[2] < 6:
                    left.insert(0, w)
                    begin = w[0]
            if left and not option and begin >= max(lim.x0, r.x0 - 60) and len(left) + len(head) <= 4:
                joined = "".join(str(w[4]) for w in left + head)
                if not any(_LABEL.fullmatch(str(w[4])) for w in left) and re.search(r"\d|\)", joined):
                    out.x0 = min(out.x0, begin)
            phrase = [inside[-1]]
            for w in reversed(inside[:-1]):
                if phrase[0][0] - w[2] >= 6:
                    break
                phrase.insert(0, w)
            more = []
            for w in line:
                if w[0] >= end - 0.5 and w[0] - end < 6:
                    more.append(w)
                    end = w[2]
            if not more or end > min(far, r.x1 + reach):
                continue
            words = phrase + more
            if len(words) > 5 or not any(len(_alnum(w[4])) >= 3 for w in words):
                continue
            if any(_LABEL.fullmatch(str(w[4])) for w in more):
                continue
            out.x1 = max(out.x1, end)
        return out

    def take_split_labels(self, ci: int, r: fitz.Rect, lim: fitz.Rect, value: str, url: str, erase):
        """Labels of a drawing that the scan wrote as loose text beside it. Returns (box, edits)."""
        m = next((m for m in _PIC.finditer(value) if url in m.group(0).replace("\\&", "&")), None)
        if m is None:
            return r, []
        ink = self.ink(ci)
        out, edits = fitz.Rect(r), []
        box = _BOX_LABEL.match(value, m.start())
        if box and "\\square" not in value[box.end():]:
            probe = _clip(fitz.Rect(r.x0 - 10, r.y1, r.x1 + 30, r.y1 + 24), lim)
            rows, origin = ink.rows(probe, erase)
            runs = _merge(_runs(rows, origin), 1.5)
            if runs and runs[0][0] - r.y1 < 8 and runs[0][1] - runs[0][0] < 18 and runs[0][1] < probe.y1 - 0.5:
                a, b = runs[0]
                band = ink.bbox(fitz.Rect(probe.x0, a, probe.x1, b), erase)
                if band is not None and band.x0 > r.x0 - 8:
                    return _join(out, band), [(value[m.end():box.end()], box.group(4))]
        # A bare coordinate such as "(-3,5,2)" on its own line next to the drawing.
        before = re.search(r"(?:^|\n)[ \t]*([^\n]+?)[ \t]*\n+\s*$", value[:m.start()])
        after = re.match(r"[ \t]*\n+\s*([^\n]+?)[ \t]*(?=\n|$)", value[m.end():])
        for hit, below in ((before, False), (after, True)):
            if not hit:
                continue
            label = re.sub(r"\\mathrm|[{}$]", "", hit.group(1)).strip()
            if not _COORD.match(label):
                continue
            digits = re.sub(r"\D", "", label)
            taken = False
            for line in self.lines(ci, _clip(_grow(r, 50, 18), lim)):
                parts, cur = [], [line[0]]
                for w in line[1:]:
                    if w[0] - cur[-1][2] > 10:
                        parts.append(cur)
                        cur = [w]
                    else:
                        cur.append(w)
                parts.append(cur)
                for part in parts:
                    s = "".join(str(w[4]) for w in part)
                    if taken or "(" not in s or re.sub(r"\D", "", s) != digits:
                        continue
                    if s.count(",") != label.count(",") or s[0].isalpha() != label[0].isalpha():
                        continue
                    pr = bs._union(part)
                    cy = (pr.y0 + pr.y1) / 2
                    if not (r.y0 <= cy <= r.y1 or (below and r.y1 < cy < r.y1 + 10)):
                        continue
                    if _inter(pr, r) > 0.9 * _area(pr):
                        continue
                    g = ink.bbox(_clip(pr, lim), erase)
                    if g is None:
                        continue
                    out = _join(out, g)
                    taken = True
                    if below:
                        edits.append((value[m.start():m.end() + hit.end()], m.group(0)))
                    else:
                        lead = "\n" if value[hit.start()] == "\n" else ""
                        edits.append((value[hit.start():m.end()], lead + m.group(0)))
                    break
        return out, edits

    def fit(self, ci: int, seed: fitz.Rect, lim: fitz.Rect, *, anchored: bool, text: str = "",
            option: bool = False, others=(), url: str = "", edits=None) -> fitz.Rect | None:
        ink = self.ink(ci)
        col = self.book.cols[ci]
        lim = fitz.Rect(lim)
        r = _clip(seed, lim)
        if _area(r) < 30:
            return None
        erase = [_grow(m, 1.0, 0.5) for m in self.margin_labels(ci)]
        plain = _plain(text)
        key, toks = _alnum(plain), set(_tokens(plain))

        # "Sol." and the question number stay outside the picture.
        for m in self.margin_labels(ci):
            if m.y1 > r.y0 and m.y0 < r.y1 and r.x0 < m.x1 + 30 and r.x1 > m.x1 + 20:
                under = fitz.Rect(lim.x0, r.y0, m.x1 + 0.5, r.y1)
                rest = ink.bbox(under, erase)
                if rest is None or _area(rest) < 400:
                    lim.x0 = max(lim.x0, m.x1 + 0.8)
                    r = _clip(r, lim)

        if option:
            for w in col["words"]:
                if _LABEL.fullmatch(str(w[4])) and r.y0 - 4 <= bs._cy(w) <= r.y1 + 4 and w[0] - 6 <= r.x0 <= w[2] + 2:
                    lim.x0 = max(lim.x0, w[2] + 0.8)
                    r = _clip(r, lim)

        for o in others:
            if _inter(o, r) > 0.6 * min(_area(o), _area(r)):
                continue
            erase.append(fitz.Rect(o))

        if anchored and url and edits is not None:
            mark = f"{ci}:" + ",".join(f"{v:.1f}" for v in seed)
            grown, found = self.take_split_labels(ci, r, lim, text, url, erase)
            if found:
                r = grown
                edits.extend(found)
                self.grown[mark] = [round(v, 2) for v in grown]
                self.grown_changed = True
            elif mark in self.grown:
                r = _clip(fitz.Rect(self.grown[mark]), lim)
        if anchored:
            # Growth never takes in a sentence that the card shows as text.
            for line in self.lines(ci, _clip(_grow(r, 60, 20), lim)):
                box = bs._union(line)
                cy = (box.y0 + box.y1) / 2
                if r.y0 + 3 < cy < r.y1 - 3:
                    continue
                if self.is_card_text(line, key, toks) or (option and len(line) >= 4):
                    erase.append(_grow(box, 1.0, 0.0))
                    if cy <= r.y0 + 3:
                        lim.y0 = max(lim.y0, min(box.y1, r.y0 + 3))
                    else:
                        lim.y1 = min(lim.y1, max(box.y0, r.y1 - 3))
            r = _clip(r, lim)
            if _area(r) < 30:
                return None

        if not anchored and not option:
            for line in self.lines(ci, _grow(lim, 0, 0)):
                body = [w for w in line if not re.fullmatch(r"(?i)ans\.|sol\.", str(w[4]))]
                if not body:
                    continue
                # Split a row at a wide gap: a sentence and a drawing can share one row.
                parts, cur = [], [body[0]]
                for w in body[1:]:
                    if w[0] - cur[-1][2] > 10:
                        parts.append(cur)
                        cur = [w]
                    else:
                        cur.append(w)
                parts.append(cur)
                for part in parts:
                    box = bs._union(part)
                    if self.is_card_text(part, key, toks):
                        erase.append(_grow(box, 1.2, 0.8))
                        # Text beside the drawing bounds it on that side.
                        cy = (box.y0 + box.y1) / 2
                        if r.y0 <= cy <= r.y1:
                            if box.x1 < r.x1 - 15 and box.x0 <= r.x0 + 8 and box.x1 > r.x0 - 30:
                                lim.x0 = max(lim.x0, box.x1 + 1.0)
                            elif box.x0 > r.x0 + 15 and box.x1 >= r.x1 - 8 and box.x0 < r.x1 + 30:
                                lim.x1 = min(lim.x1, box.x0 - 1.0)
            r = _clip(r, lim)
            if _area(r) < 30:
                return None
            # Keep the main block of ink; drop slivers of neighbouring lines.
            rows, origin = ink.rows(r, erase)
            bands = _merge(_runs(rows, origin), 7.0)
            if len(bands) > 1:
                main = max(bands, key=lambda b: b[1] - b[0])
                keep = [b for b in bands if b == main or b[1] - b[0] > 5]
                r = fitz.Rect(r.x0, keep[0][0], r.x1, keep[-1][1])
            cols, origin = ink.cols(r, erase)
            groups = _merge(_runs(cols, origin), 14.0)
            if len(groups) > 1:
                main = max(groups, key=lambda g: g[1] - g[0])
                keep = [g for g in groups if g == main or g[1] - g[0] > 6]
                r = fitz.Rect(keep[0][0], r.y0, keep[-1][1], r.y1)

        tight = ink.bbox(r, erase)
        if tight is None:
            return None
        if anchored:
            done = self.complete(ci, r, lim, erase)
            wide = self.extend_phrase(ci, done, lim, erase, text=text, option=option)
            done = self.complete(ci, fitz.Rect(wide.x0, wide.y0, min(wide.x1, lim.x1), wide.y1), lim, erase)
            if wide.x1 > lim.x1:
                tight = ink.bbox(done, erase)
                if tight is None:
                    return None
                out = self.pad(ci, tight, lim, erase)
                out.x1 = wide.x1 + 1
                return out
            if option:
                done = self.gather(ci, done, lim, erase)
        else:
            done = self.complete(ci, tight, lim, erase, reach_x=30, reach_y=24)
            done = self.gather(ci, done, lim, erase)
        tight = ink.bbox(done, erase)
        if tight is None or tight.width < 6 or tight.height < 5:
            return None
        # Ink can stop short of a printed atom label (Br, OH, O). Keep the whole word.
        if option:
            tight = self.include_labels(ci, tight, lim, erase)
        return self.pad(ci, tight, lim, erase)

    def include_labels(self, ci: int, r: fitz.Rect, lim: fitz.Rect, erase) -> fitz.Rect:
        """Grow an option box to the printed atom-label words that belong to the drawing."""
        out = fitz.Rect(r)
        label = re.compile(r"^(?:[A-Z][a-z]?\d*|[A-Z][a-z]?[A-Z][a-z]?\d*|OH|NH\d?|COOH|CHO|OMe|OEt)$")
        for w in self.book.cols[ci]["words"]:
            text = str(w[4])
            if not label.fullmatch(text):
                continue
            word = fitz.Rect(w[:4])
            if any(_inter(word, e) > _area(word) * 0.5 for e in erase):
                continue
            if word.x1 < out.x0 - 1 or word.x0 > out.x1 + 1:
                continue
            if word.y1 < out.y0 - 3.5 or word.y0 > out.y1 + 3.5:
                continue
            if _inter(word, lim) < _area(word) * 0.8:
                continue
            out = _join(out, word)
        return _clip(out, lim)

    def gather(self, ci: int, r: fitz.Rect, lim: fitz.Rect, erase) -> fitz.Rect:
        """Add atom labels printed just above or below a structure."""
        ink = self.ink(ci)
        out = fitz.Rect(r)
        for _ in range(3):
            moved = False
            for up in (True, False):
                probe = (fitz.Rect(out.x0 - 4, max(lim.y0, out.y0 - 20), out.x1 + 4, out.y0) if up
                         else fitz.Rect(out.x0 - 4, out.y1, out.x1 + 4, min(lim.y1, out.y1 + 20)))
                probe = _clip(probe, lim)
                if probe.height < 2:
                    continue
                rows, origin = ink.rows(probe, erase)
                runs = _merge(_runs(rows, origin), 1.0)
                if not runs:
                    continue
                a, b = runs[-1] if up else runs[0]
                gap = out.y0 - b if up else a - out.y1
                if gap > 4.5 or b - a > 14:
                    continue
                if (up and a <= probe.y0 + 0.4 and probe.y0 > lim.y0 + 0.5) or (
                        not up and b >= probe.y1 - 0.4 and probe.y1 < lim.y1 - 0.5):
                    continue
                band = ink.bbox(fitz.Rect(max(lim.x0, out.x0 - 30), a, min(lim.x1, out.x1 + 30), b), erase)
                if band is None or band.x0 < out.x0 - 15 or band.x1 > out.x1 + 15:
                    continue
                # A sentence above the drawing is not an atom label (O, OH, Br, NH2).
                if band.width > max(26.0, out.width * 0.55):
                    continue
                out = _join(out, band)
                moved = True
            if not moved:
                break
        return self.complete(ci, out, lim, erase, reach_x=15, reach_y=6)

    # ---- whole parts
    def printed_solution(self, q) -> list[tuple[int, fitz.Rect]]:
        span = self.solution_span(q)
        if span is None:
            return []
        out = []
        for ci in range(span[0][0], span[1][0] + 1):
            reg = self.region(ci, *span)
            if reg is None:
                continue
            erase = [_grow(m, 1.0, 0.5) for m in self.margin_labels(ci)]
            tight = self.ink(ci).bbox(reg, erase)
            if tight is None or tight.height < 6:
                continue
            out.append((ci, self.pad(ci, tight, reg, erase)))
        return out

    def option_top(self, q) -> tuple[int, float] | None:
        """Where the four printed choices begin."""
        start, end = self.stem_span(q)
        labels = sorted(
            ((ci, bs._cy(w), w) for ci, w in self.book.words_between(start, end) if _LABEL.fullmatch(str(w[4]))),
            key=lambda t: (t[0], round(t[1] / 6), t[2][0]),
        )
        if len(labels) < 4:
            return None
        labels = labels[-4:]
        if "".join(str(w[4])[1] for _, _, w in labels) != "1234":
            return None
        ci, _, w = labels[0]
        return ci, float(w[1]) - 1


def _parse(url: str, prefix: str):
    if not url.startswith(prefix) or "?" not in url:
        return None
    q = parse_qs(url.split("?", 1)[1])
    try:
        return int(q["page"][0]) - 1, tuple(float(q[k][0]) for k in ("x0", "y0", "x1", "y1"))
    except (KeyError, ValueError, IndexError):
        return None


def _urls(text: str) -> list[str]:
    return [str(m.group(1) or m.group(2)).replace("\\&", "&").replace("&amp;", "&") for m in _PIC.finditer(text or "")]


def _only_pictures(text: str) -> bool:
    return bool(_urls(text)) and not _PIC.sub("", text or "").strip()


def _saver(fitter: _Fitter, paper_id: str):
    import official_pyq_compare as opc

    def save(ci: int, r: fitz.Rect) -> str:
        pi = fitter.book.cols[ci]["page"]
        box = tuple(round(v, 4) for v in fitter.to_frac(pi, r))
        clip = fitter.to_rect(pi, box)
        col = fitter.book.cols[ci]
        extra = {}
        if col.get("side") == 0 and clip.x1 > col["divider"].x0:
            extra["hide_divider"] = col["divider"].x0
        return opc._save_crop(paper_id, pi + 1, fitter.doc[pi], clip, opc._CROP_DPI / 72.0, box, **extra)["url"]

    return save


def _open(paper_id: str):
    import official_pyq_compare as opc

    path = opc._raw_original_file(paper_id) or opc._original_file(paper_id)
    if path is None:
        raise opc.OriginalMissingError(opc.ORIGINAL_MISSING_MESSAGE)
    return path


_IS_BOOKLET: dict[tuple, bool] = {}


def _looks_like_booklet(path, doc) -> bool:
    """Cheap check, remembered per file, so ordinary papers skip the full reading."""
    from official_pyq_divided_crops import divided_page_layout

    st = path.stat()
    key = (str(path), st.st_mtime_ns, st.st_size)
    if key not in _IS_BOOKLET:
        n = doc.page_count
        probe = sorted({min(n - 1, i) for i in (0, 1, 2, 3, 5, n // 4, n // 2, (3 * n) // 4)}) if n else []
        if len(_IS_BOOKLET) > 50:
            _IS_BOOKLET.clear()
        _IS_BOOKLET[key] = sum(1 for i in probe if divided_page_layout(doc[i])) >= min(2, len(probe)) and n > 0
    return _IS_BOOKLET[key]


def booklet_printed_solution(paper_id: str, number: int, pages: list[int], card_text: str,
                             occurrence: int = 0, same_number_count: int = 1) -> dict[str, Any] | None:
    """The printed solution, column by column. None when this is not a two-column booklet."""
    path = _open(paper_id)
    if path.suffix.lower() != ".pdf":
        return None
    with _LOCK, fitz.open(str(path)) as doc:
        if not _looks_like_booklet(path, doc):
            return None
        fitter = _Fitter(doc)
        if not fitter.usable:
            return None
        q = fitter.question({"printedNumber": number, "text": card_text}, pages)
        if q is None:
            span = fitter.book.locate_by_page(number, [])
            if span is None:
                same = [i for i, m in enumerate(fitter.book.markers) if m["n"] == number]
                if len(same) == same_number_count and 0 <= occurrence < len(same):
                    span = fitter.book.span(same[occurrence])
            q = fitter.layout(span) if span else None
        if q is None:
            return {"ok": False, "urls": [], "boxes": []}
        save = _saver(fitter, paper_id)
        parts = fitter.printed_solution(q)
        urls = [save(ci, r) for ci, r in parts]
        boxes = []
        for ci, r in parts:
            pi = fitter.book.cols[ci]["page"]
            x0, y0, x1, y1 = (round(v, 4) for v in fitter.to_frac(pi, r))
            boxes.append({"page": pi + 1, "x0": x0, "y0": y0, "x1": x1, "y1": y1})
        return {"ok": bool(urls), "urls": urls, "boxes": boxes}


def _captioned_block(fitter: _Fitter, q, text: str, span):
    """Several structures, each with a short caption, cut as one picture with their captions."""
    m = _CAPTIONED.search(text) or _CAPTIONED_BEFORE.search(text)
    if not m:
        return None
    block = m.group(0).strip()
    if len(bs.SMILES.findall(block)) != len(bs.SMILES.findall(text)) or _urls(text):
        return None
    marked = text.replace(block, "<smiles>X</smiles>", 1)
    crops = bs._field_crops(fitter.book, marked, span[0], span[1], solution=False)
    if not crops or len(crops) != 1:
        return None
    return block, crops[0]


def fit_booklet_crops(paper_id: str, cards: list[dict[str, Any]], scan: list[str]) -> dict[str, Any]:
    import official_pyq_compare as opc

    path = _open(paper_id)
    if path.suffix.lower() != ".pdf":
        return {"booklet": False, "cards": []}
    parts = opc._read_meta(paper_id).get("parts") or []
    foreign = opc._institute_picture_ids(paper_id)
    results = []
    with _LOCK, fitz.open(str(path)) as doc:
        if not _looks_like_booklet(path, doc):
            return {"booklet": False, "cards": []}
        fitter = _Fitter(doc)
        if not fitter.usable:
            return {"booklet": False, "cards": []}
        save = _saver(fitter, paper_id)
        memory = opc.CROPS_DIR / f"{opc._safe_id(paper_id)}.labels.json"
        try:
            fitter.grown = json.loads(memory.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            fitter.grown = {}
        anchors: dict[int, list[fitz.Rect]] = {}
        s = 72.0 / opc._MATHPIX_DPI
        for link in dict.fromkeys(str(u) for u in scan[:800]):
            mp = opc._mathpix_box(link)
            if not mp or mp[0] in foreign:
                continue
            page = opc._mapped_mathpix_page(parts, mp[0], mp[1])
            if not page or not 1 <= page <= doc.page_count or (page - 1) not in fitter.by_page:
                continue
            _, _, x, y, w, h = mp
            r = fitz.Rect(x * s, y * s, (x + w) * s, (y + h) * s)
            ci = fitter.column_of(page - 1, r)
            if ci is None or _inter(r, fitter.book.cols[ci]["rect"]) < 0.6 * _area(r):
                continue
            known = anchors.setdefault(page - 1, [])
            if not any(tuple(k) == tuple(r) for k in known):
                known.append(r)

        for card in cards[:150]:
            if not isinstance(card, dict):
                continue
            try:
                res = _fit_card(fitter, card, anchors, save, opc.CROP_URL_PREFIX)
            except Exception:  # noqa: BLE001 - one card must not stop the paper
                logger.warning("Booklet picture fitting skipped for one card", exc_info=True)
                continue
            if res:
                results.append(res)
        if fitter.grown_changed:
            try:
                opc.CROPS_DIR.mkdir(parents=True, exist_ok=True)
                opc._write_atomic(memory, json.dumps(fitter.grown).encode("utf-8"))
            except OSError:
                logger.warning("Could not remember extended booklet pictures", exc_info=True)
    return {"booklet": True, "cards": results}


def _anchor_for(r: fitz.Rect, candidates: list[fitz.Rect]) -> fitz.Rect | None:
    hits = [a for a in candidates if _inter(a, r) >= 0.6 * _area(a)]
    if len(hits) == 1:
        return hits[0]
    if len(hits) > 1:
        best = max(hits, key=lambda a: _inter(a, r) / (_area(a) + _area(r) - _inter(a, r)))
        if _inter(best, r) / (_area(best) + _area(r) - _inter(best, r)) > 0.6:
            return best
    return None


def _same(a, b) -> bool:
    return all(abs(x - y) < 0.0012 for x, y in zip(a, b))


def _fit_card(fitter: _Fitter, card, anchors, save, prefix):
    text = str(card.get("text") or "")
    solution = str(card.get("solution") or "")
    options = [str(o or "") for o in (card.get("options") or [])]
    printed = set(card.get("printed") or [])

    def parsed(value):
        out = []
        for u in _urls(value):
            p = _parse(u, prefix)
            if p and 0 <= p[0] < fitter.doc.page_count and "-institute-" not in u:
                out.append((u, p[0], p[1], fitter.to_rect(p[0], p[1])))
        return out

    fields = {"text": parsed(text), "solution": parsed(solution)}
    opts = [parsed(o) for o in options]
    every = fields["text"] + fields["solution"] + [c for o in opts for c in o]
    if not every and not bs.SMILES.search(text + solution):
        return None
    q = fitter.question(card, sorted({c[1] + 1 for c in every}))
    res: dict[str, Any] = {"id": str(card.get("id") or ""), "crops": {}, "handled": []}

    def put(c, ci, r):
        url, pi, frac, _ = c
        res["handled"].append(url)
        if r is None:
            return
        npi = fitter.book.cols[ci]["page"]
        if npi == pi and _same(frac, fitter.to_frac(npi, r)):
            return
        res["crops"][url] = save(ci, r)

    def region_for(ci, field):
        area = fitz.Rect(fitter.book.cols[ci]["rect"])
        if q is None:
            return area
        span = fitter.solution_span(q) if field == "solution" else fitter.stem_span(q)
        if span is None:
            span = (q["start"], q["end"])
        return fitter.region(ci, *span)

    allowed = set(range(q["start"][0], q["end"][0] + 1)) if q else None

    # ---- choices
    if len(options) == 4 and all(len(o) == 1 and _only_pictures(options[i]) for i, o in enumerate(opts)):
        crops = [o[0] for o in opts]
        found = [_anchor_for(c[3], anchors.get(c[1], [])) for c in crops]
        refit = None
        if q is not None and all(a is None for a in found):
            refit = bs._option_crops(fitter.book, card, q["start"], q["end"], q["answer"], refit=True)
            if refit and not all(
                fitter.book.cols[ci]["page"] == c[1] and _inter(r, c[3]) > 0.2 * min(_area(r), _area(c[3]))
                for (ci, r), c in zip(refit, crops)
            ):
                refit = None
        for i, c in enumerate(crops):
            if refit:
                ci, seed = refit[i]
                lim = region_for(ci, "text") or fitz.Rect(fitter.book.cols[ci]["rect"])
                others = [refit[j][1] for j in range(len(refit)) if j != i]
                # The row trim can stop under an atom label printed above the drawing.
                put(c, ci, fitter.fit(ci, seed, lim, anchored=False, text=text, option=True, others=others))
                continue
            seed = found[i] or c[3]
            ci = fitter.column_of(c[1], seed, allowed)
            if ci is None:
                continue
            lim = region_for(ci, "text") or fitz.Rect(fitter.book.cols[ci]["rect"])
            others = [found[j] or o[3] for j, o in enumerate(crops) if j != i and o[1] == c[1]]
            put(c, ci, fitter.fit(ci, seed, lim, anchored=found[i] is not None, text=text, option=True, others=others))

    # ---- stem and solution
    for field, value in (("text", text), ("solution", solution)):
        crops = fields[field]
        if field == "solution" and crops and q is not None and _only_pictures(value):
            whole = any(c[0] in printed for c in crops)
            if whole:
                parts_ = fitter.printed_solution(q)
                if parts_:
                    same = len(parts_) == len(crops) and all(
                        fitter.book.cols[ci]["page"] == c[1] and _same(c[2], fitter.to_frac(c[1], r))
                        for (ci, r), c in zip(parts_, crops)
                    )
                    res["handled"] += [c[0] for c in crops]
                    if not same:
                        res["printedSolution"] = [save(ci, r) for ci, r in parts_]
                    continue
        if field == "solution" and q is not None and bs.SMILES.search(value) and card.get("allowPrinted"):
            parts_ = fitter.printed_solution(q)
            if parts_:
                res["printedSolution"] = [save(ci, r) for ci, r in parts_]
                res["handled"] += [c[0] for c in crops]
                continue
        if field == "text" and q is not None and bs.SMILES.search(value):
            start, end = fitter.stem_span(q)
            top = fitter.option_top(q)
            got = _captioned_block(fitter, q, value, (start, top or end))
            if got:
                ci, r = got[1]
                lim = fitter.region(ci, start, top or end)
                fitted = _settled(fitter, ci, r, lim, value.replace(got[0], " ")) if lim else None
                if fitted is not None:
                    res["block"] = {"before": got[0], "url": save(ci, fitted)}
            continue
        found = [_anchor_for(c[3], anchors.get(c[1], [])) for c in crops]
        for i, c in enumerate(crops):
            if c[0] in printed:
                continue
            anchor = found[i]
            seed = anchor or c[3]
            ci = fitter.column_of(c[1], seed, allowed)
            if ci is None:
                continue
            lim = region_for(ci, field)
            if anchor is not None:
                area = fitz.Rect(fitter.book.cols[ci]["rect"])
                # The scan's own box is trusted; the question bounds only limit growth.
                lim = _join(lim, _clip(anchor, area)) if lim is not None and _inter(lim, anchor) > 0 else area
            elif lim is None:
                put(c, ci, None)
                continue
            elif field == "text" and q is not None and options:
                top = fitter.option_top(q)
                if top and top[0] == ci and lim.y0 < top[1] < lim.y1 and seed.y0 < top[1] - 10:
                    lim = fitz.Rect(lim.x0, lim.y0, lim.x1, top[1])
            others = [found[j] or o[3] for j, o in enumerate(crops) if j != i and o[1] == c[1]]
            if anchor is None and not others and q is not None and len(crops) == 1:
                seed = _seed_between_text(fitter, q, ci, value, c[0], field, lim) or seed
            if anchor is not None:
                edits: list = []
                r = fitter.fit(ci, seed, lim, anchored=True, text=value, others=others, url=c[0], edits=edits)
                if r is not None:
                    for a, b in edits:
                        if value.count(a) == 1:
                            res.setdefault("edits", []).append({"field": field, "before": a, "after": b})
            else:
                r = _settled(fitter, ci, seed, lim, value, others)
            put(c, ci, r)
    if not res["handled"] and len(res) == 3:
        return None
    return res


def _settled(fitter: _Fitter, ci, seed, lim, text, others=()):
    """Settle on the box a later pass would also choose."""
    r = fitter.fit(ci, seed, lim, anchored=False, text=text, others=others)
    for _ in range(3):
        if r is None:
            break
        again = fitter.fit(ci, r, lim, anchored=False, text=text, others=others)
        if again is None or all(abs(a - b) < 0.5 for a, b in zip(again, r)):
            break
        r = again
    return r


def _seed_between_text(fitter: _Fitter, q, ci, value, url, field, lim):
    """Find the drawing again between the lines printed before and after it."""
    m = next((m for m in _PIC.finditer(value) if url in m.group(0).replace("\\&", "&")), None)
    if m is None:
        return None
    marked = value[: m.start()] + "<smiles>X</smiles>" + value[m.end():]
    if len(bs.SMILES.findall(marked)) != 1:
        return None
    if field == "solution":
        if q["sol"] is None:
            return None
        start, end = (q["sol"][0][0], q["sol"][1][1] - 1), q["end"]
    else:
        start, end = fitter.stem_span(q)
        end = fitter.option_top(q) or end
    try:
        crops = bs._field_crops(fitter.book, marked, start, end, solution=field == "solution",
                                sol=q["sol"], answer=q["answer"])
    except Exception:  # noqa: BLE001
        return None
    if not crops or crops[0][0] != ci:
        return None
    r = crops[0][1]
    return r if r.height < 260 else None


_WORK_MARK = ("=", "∫", "", "")


def _solution_lead_graph(fitter: _Fitter, q) -> tuple[int, fitz.Rect] | None:
    """A graph printed under Sol. and above the working, or None when the solution starts with maths."""
    span = fitter.solution_span(q)
    if span is None or q.get("sol") is None:
        return None
    ci = span[0][0]
    reg = fitter.region(ci, *span)
    if reg is None:
        return None
    page = fitter.doc[fitter.book.cols[ci]["page"]]
    sol_y = float(q["sol"][1][1])
    col_w = reg.width
    drawings: list[fitz.Rect] = []
    for drawing in page.get_drawings():
        rect = drawing.get("rect")
        if not rect:
            continue
        rr = fitz.Rect(rect)
        if rr.y1 < sol_y - 18 or rr.y0 > reg.y1:
            continue
        if rr.x1 < reg.x0 or rr.x0 > reg.x1:
            continue
        if rr.width > col_w * 0.9:
            continue
        if rr.width < 1 and rr.height < 1:
            continue
        drawings.append(rr)
    if len(drawings) < 8:
        return None
    rows: dict[int, list] = {}
    for word in page.get_text("words"):
        if word[1] < sol_y + 4 or word[0] < reg.x0 - 2 or word[2] > reg.x1 + 2:
            continue
        rows.setdefault(round(word[1] / 4), []).append(word)
    work_y = None
    for key in sorted(rows):
        words = rows[key]
        text = " ".join(str(w[4]) for w in words)
        if any(mark in text for mark in _WORK_MARK):
            work_y = min(float(w[1]) for w in words)
            break
        if all(len(str(w[4])) <= 6 for w in words):
            continue
        if len(text) >= 12:
            work_y = min(float(w[1]) for w in words)
            break
    band = [r for r in drawings if work_y is None or r.y0 < work_y - 2]
    if len(band) < 8:
        return None
    axis = any(r.width >= 80 and r.height <= 2.5 for r in band)
    upright = any(r.height >= 28 and r.width <= 2.5 for r in band)
    if not axis or not upright:
        return None
    box = fitz.Rect(band[0])
    for rect in band[1:]:
        box |= rect
    if box.height < 32 or box.width < 70:
        return None
    for word in page.get_text("words"):
        wr = fitz.Rect(word[:4])
        if work_y is not None and wr.y0 >= work_y - 4:
            continue
        if wr.y1 < box.y0 - 8 or wr.y0 > box.y1 + 8:
            continue
        if wr.x1 < box.x0 - 12 or wr.x0 > box.x1 + 16:
            continue
        if len(str(word[4])) <= 8:
            box |= wr
    box.x0 = max(reg.x0, box.x0 - 4)
    box.x1 = min(reg.x1, box.x1 + 4)
    box.y0 = max(reg.y0, box.y0 - 3)
    if work_y is not None:
        box.y1 = min(box.y1 + 2, work_y - 6)
    else:
        box.y1 = min(reg.y1, box.y1 + 2)
    if box.height < 32 or box.width < 70 or box.y1 <= box.y0:
        return None
    return ci, box


def crop_booklet_solution_lead_figures(paper_id: str, cards: list[dict[str, Any]]) -> dict[str, Any]:
    """Cut a solution graph that the scan read as maths and then dropped. Pixels only."""
    path = _open(paper_id)
    if path.suffix.lower() != ".pdf":
        return {"booklet": False, "figures": []}
    figures: list[dict[str, Any]] = []
    with _LOCK, fitz.open(str(path)) as doc:
        if not _looks_like_booklet(path, doc):
            return {"booklet": False, "figures": []}
        fitter = _Fitter(doc)
        if not fitter.usable:
            return {"booklet": False, "figures": []}
        save = _saver(fitter, paper_id)
        for card in cards[:100]:
            sol = str(card.get("solution") or "")
            if _PIC.search(sol) or "cdn.mathpix.com" in sol:
                continue
            q = fitter.question(card, [])
            if q is None:
                try:
                    n = int(card.get("printedNumber") or 0)
                except (TypeError, ValueError):
                    n = 0
                span = fitter.book.locate_by_page(n, []) if n > 0 else None
                q = fitter.layout(span) if span else None
            if q is None:
                continue
            found = _solution_lead_graph(fitter, q)
            if not found:
                continue
            ci, box = found
            url = save(ci, box)
            if url:
                figures.append(
                    {
                        "id": str(card.get("id") or ""),
                        "printedNumber": int(card.get("printedNumber") or 0),
                        "url": url,
                        "page": fitter.book.cols[ci]["page"] + 1,
                    }
                )
    return {"booklet": True, "figures": figures}
