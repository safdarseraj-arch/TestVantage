"""Keep figure crops inside their column and preserve the labels printed beside the drawing."""
from __future__ import annotations

import re

import fitz
import numpy as np


def divided_page_layout(page: fitz.Page) -> dict | None:
    if not getattr(page.parent, "is_pdf", False):
        return None
    words = page.get_text("words")
    if not any(str(w[4]).lower() in ("ans.", "sol.") for w in words):
        return None
    rect = page.rect
    drawings = [fitz.Rect(d["rect"]) for d in page.get_drawings()]
    divider = next(
        (
            r for r in drawings
            if r.width < 3
            and r.height > rect.height * 0.45
            and rect.x0 + rect.width * 0.4 < r.x0 < rect.x0 + rect.width * 0.6
        ),
        None,
    )
    if divider is None:
        return None
    top, bottom = rect.y0, rect.y1
    for r in drawings:
        if r.width > rect.width * 0.6 and r.height < 3:
            if r.y0 < rect.y0 + rect.height * 0.12 and abs(r.y0 - divider.y0) < 8:
                top = max(top, r.y1 + 0.6)
            if r.y0 > rect.y0 + rect.height * 0.8 and abs(r.y0 - divider.y1) < 8:
                bottom = min(bottom, r.y0 - 0.6)
    if top > rect.y0:
        # Publisher logos can extend slightly below the header rule.
        for w in words:
            if w[1] < top - 4 and top < w[3] < top + 5:
                top = float(w[3]) + 0.3
    return {"divider": divider, "top": top, "bottom": bottom, "words": words}


def _ink(page: fitz.Page, clip: fitz.Rect):
    clip = fitz.Rect(clip) & page.rect
    if clip.is_empty or clip.width <= 0 or clip.height <= 0:
        return np.zeros((0, 0), dtype=bool), clip
    scale = 3.0
    pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), clip=clip, colorspace=fitz.csGRAY, alpha=False)
    arr = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.stride)[:, :pix.width]
    actual = fitz.Rect(pix.x / scale, pix.y / scale, (pix.x + pix.width) / scale, (pix.y + pix.height) / scale)
    return arr < 160, actual


def _bands(values):
    out = []
    start = None
    for i, v in enumerate(list(values) + [False]):
        if v and start is None:
            start = i
        elif not v and start is not None:
            out.append((start, i))
            start = None
    return out


def fit_divided_crop(page: fitz.Page, layout: dict | None, original: fitz.Rect, refined: fitz.Rect) -> fitz.Rect:
    if not layout:
        return refined
    div = layout["divider"]
    rect = page.rect
    center = (original.x0 + original.x1) / 2
    # A figure that genuinely spans both columns keeps its width.
    spans = original.x0 < div.x0 - 25 and original.x1 > div.x1 + 25
    left, right = rect.x0, rect.x1
    if not spans:
        if center < div.x0:
            right = div.x0 - 0.8
        else:
            left = div.x1 + 0.8
    top, bottom = layout["top"], layout["bottom"]
    if original.y1 <= top or original.y0 >= bottom:
        return refined

    out = fitz.Rect(refined)
    out.x0 = max(out.x0, left)
    out.x1 = min(out.x1, right)
    out.y0 = max(out.y0, top)
    out.y1 = min(out.y1, bottom)
    if out.is_empty:
        return refined

    words = layout["words"]

    # Refinement must not cut off a label that the scan included in the drawing.
    for side in ("left", "right"):
        if side == "left" and out.x0 > original.x0 + 1:
            strip = fitz.Rect(max(original.x0, left), max(out.y0, original.y0), out.x0, min(out.y1, original.y1))
        elif side == "right" and out.x1 < original.x1 - 1:
            strip = fitz.Rect(out.x1, max(out.y0, original.y0), min(original.x1, right), min(out.y1, original.y1))
        else:
            continue
        ink, actual = _ink(page, strip)
        if not ink.size:
            continue
        ink = ink.copy()
        # Option letters intentionally removed from the left edge stay removed.
        for w in words:
            token = str(w[4]).strip()
            if re.fullmatch(r"\((?:[A-H]|[1-9]|[ivx]+)\)|Sol\.|Ans\.", token):
                a = max(0, int((w[0] - 1 - actual.x0) * 3))
                b = min(ink.shape[1], int((w[2] + 1 - actual.x0) * 3) + 1)
                c = max(0, int((w[1] - 1 - actual.y0) * 3))
                d = min(ink.shape[0], int((w[3] + 1 - actual.y0) * 3) + 1)
                if b > a and d > c:
                    ink[c:d, a:b] = False
        cols = np.flatnonzero(ink.any(axis=0))
        if len(cols) and int(ink.sum()) >= 12:
            if side == "left":
                out.x0 = max(left, actual.x0 + cols[0] / 3 - 1.5)
            else:
                out.x1 = min(right, actual.x0 + (cols[-1] + 1) / 3 + 1.5)

    # Include the whole of a word cut by either vertical edge.
    for w in words:
        wr = fitz.Rect(w[:4])
        cy = (wr.y0 + wr.y1) / 2
        if not (out.y0 <= cy <= out.y1):
            continue
        if wr.width > 120 or wr.height > 30:
            continue
        if not re.search(r"[A-Za-z]{2,}", str(w[4])):
            continue
        if wr.x0 < out.x1 - 1 and wr.x1 > out.x1 + 0.5 and wr.x0 >= out.x0:
            if wr.x1 <= right + 3:
                # The booklet itself may print the last letter across its column divider.
                out.x1 = wr.x1 + 1 if wr.x1 > right and not spans else min(right, wr.x1 + 1)
        if wr.x0 < out.x0 - 0.5 and wr.x1 > out.x0 + 1 and wr.x1 <= out.x1:
            if wr.x0 >= left - 1:
                out.x0 = max(left, wr.x0 - 1)

    # Do not grow into separate lines of text above or below the scanned drawing.
    if out.y1 > original.y1 + 4:
        region = fitz.Rect(out.x0, max(top, original.y1 - 6), out.x1, out.y1)
        ink, actual = _ink(page, region)
        if ink.size:
            rows = ink.any(axis=1)
            for a, b in _bands(~rows):
                if b - a < 9:
                    continue
                gap_start = actual.y0 + a / 3
                gap_end = actual.y0 + b / 3
                if gap_start <= original.y1 + 3 and rows[b:].any():
                    out.y1 = min(out.y1, max(original.y1, gap_start + 1.5) if original.y1 < gap_end else gap_start + 1.5)
                    break

    if out.x0 < out.x1 and out.y0 < out.y1:
        return out
    return refined


def without_colored_divider(data: bytes, x: float) -> bytes:
    """Remove a colored column divider while keeping black letters that overlap it."""
    import io
    from PIL import Image

    im = Image.open(io.BytesIO(data)).convert("RGB")
    arr = np.array(im)
    a = max(0, int(np.floor(x - 5)))
    b = min(arr.shape[1], int(np.ceil(x + 6)))
    strip = arr[:, a:b].astype(int)
    colored = (strip.max(axis=2) - strip.min(axis=2)) > 12
    strip[colored] = 255
    arr[:, a:b] = strip.astype(np.uint8)
    out = io.BytesIO()
    Image.fromarray(arr).save(out, format="PNG")
    return out.getvalue()
