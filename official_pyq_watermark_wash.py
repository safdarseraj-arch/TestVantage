"""Fast hatch-watermark wash for original-page pictures and crops.

Same rules as the earlier pixel loops: drop tiny gray stipple, keep bonds,
rings, and shaded spheres, then bleach leftover pale gray.
"""

from __future__ import annotations

import numpy as np


def _dilate(mask: np.ndarray, radius: int) -> np.ndarray:
    if radius <= 0:
        return mask
    height, width = mask.shape
    padded = np.pad(mask, radius, constant_values=False)
    out = np.zeros_like(mask)
    span = radius * 2 + 1
    for dy in range(span):
        for dx in range(span):
            out |= padded[dy : dy + height, dx : dx + width]
    return out


def _components(mask: np.ndarray) -> list[np.ndarray]:
    """4-connected components. Uses SciPy when it is installed, else a run labeler."""
    try:
        from scipy import ndimage
    except Exception:
        return _components_runs(mask)
    labeled, count = ndimage.label(mask, structure=np.array([[0, 1, 0], [1, 1, 1], [0, 1, 0]], dtype=bool))
    if count < 1:
        return []
    width = mask.shape[1]
    found: list[np.ndarray] = []
    for index, area in enumerate(ndimage.find_objects(labeled), start=1):
        if area is None:
            continue
        local = labeled[area] == index
        ys, xs = np.nonzero(local)
        ys = ys + area[0].start
        xs = xs + area[1].start
        found.append((ys * width + xs).astype(np.int32, copy=False))
    return found


def _components_runs(mask: np.ndarray) -> list[np.ndarray]:
    """4-connected components, labelled by horizontal runs so a full page stays quick."""
    height, width = mask.shape
    parent: list[int] = []

    def find(index: int) -> int:
        while parent[index] != index:
            parent[index] = parent[parent[index]]
            index = parent[index]
        return index

    def union(left: int, right: int) -> None:
        root_left, root_right = find(left), find(right)
        if root_left != root_right:
            parent[root_right] = root_left

    runs: list[tuple[int, int, int, int]] = []
    previous: list[tuple[int, int, int]] = []
    for y in range(height):
        row = mask[y]
        padded = np.empty(width + 2, dtype=bool)
        padded[0] = False
        padded[-1] = False
        padded[1:-1] = row
        changes = np.diff(padded.astype(np.int8))
        starts = np.flatnonzero(changes == 1)
        ends = np.flatnonzero(changes == -1)
        current: list[tuple[int, int, int]] = []
        cursor = 0
        for x0, x1 in zip(starts.tolist(), ends.tolist()):
            label = len(parent)
            parent.append(label)
            while cursor < len(previous) and previous[cursor][1] <= x0:
                cursor += 1
            look = cursor
            while look < len(previous) and previous[look][0] < x1:
                if previous[look][1] > x0:
                    union(label, previous[look][2])
                look += 1
            current.append((x0, x1, label))
            runs.append((y, x0, x1, label))
        previous = current

    groups: dict[int, list[tuple[int, int, int]]] = {}
    for y, x0, x1, label in runs:
        groups.setdefault(find(label), []).append((y, x0, x1))
    found: list[np.ndarray] = []
    for spans in groups.values():
        chunks = [np.arange(y * width + x0, y * width + x1, dtype=np.int32) for y, x0, x1 in spans]
        found.append(np.concatenate(chunks) if len(chunks) > 1 else chunks[0])
    return found


def lighten_crop_watermark(pix) -> None:
    """Wash FIITJEE hatch stamps in place. Colour ink is left alone."""
    if pix.n < 3:
        return
    height, width, channels = pix.height, pix.width, pix.n
    pixels = np.frombuffer(pix.samples_mv, dtype=np.uint8).reshape(height, width, channels)
    rgb = pixels[:, :, :3]
    mn = rgb.min(axis=2)
    mx = rgb.max(axis=2)
    gray = (mx - mn) <= 36
    cand = gray & (mn < 235)
    stroke = gray & (mn < 208)
    stroke = _dilate(stroke, 1)

    keep = np.zeros((height, width), dtype=bool)
    for comp in _components(stroke):
        if comp.size < 18:
            continue
        ys = comp // width
        xs = comp % width
        dark = int(np.count_nonzero(mn[ys, xs] < 110))
        if dark < max(6, comp.size // 12):
            span_x = int(xs.max() - xs.min() + 1)
            span_y = int(ys.max() - ys.min() + 1)
            long, short = max(span_x, span_y), min(span_x, span_y)
            thin = long >= 16 and long >= short * 3
            hollow = False
            if span_x >= 16 and span_y >= 16:
                cx0 = int(xs.min()) + span_x // 4
                cx1 = int(xs.max()) - span_x // 4
                cy0 = int(ys.min()) + span_y // 4
                cy1 = int(ys.max()) - span_y // 4
                inner = stroke[cy0 : cy1 + 1, cx0 : cx1 + 1]
                hollow = inner.size > 0 and (float(np.count_nonzero(inner)) / inner.size) < 0.28
            if not thin and not hollow:
                continue
        keep[ys, xs] = True

    claimed = cand & ~keep
    for comp in _components(claimed):
        if comp.size < 90 or comp.size > int(0.42 * width * height):
            continue
        ys = comp // width
        xs = comp % width
        span_x = int(xs.max() - xs.min() + 1)
        span_y = int(ys.max() - ys.min() + 1)
        fill = comp.size / max(span_x * span_y, 1)
        aspect = max(span_x, span_y) / max(min(span_x, span_y), 1)
        if fill < 0.32 or aspect > 2.4 or span_x < 14 or span_y < 14:
            continue
        if float(mn[ys, xs].mean()) >= 215:
            continue
        keep[ys, xs] = True
        x0, x1 = int(xs.min()), int(xs.max())
        y0, y1 = int(ys.min()), int(ys.max())
        pale = gray & (mn < 250)
        grown = keep[y0 : y1 + 1, x0 : x1 + 1].copy()
        region = pale[y0 : y1 + 1, x0 : x1 + 1]
        while True:
            nxt = _dilate(grown, 1) & region
            if np.array_equal(nxt, grown):
                break
            grown = nxt
        keep[y0 : y1 + 1, x0 : x1 + 1] = grown

    keep2 = _dilate(keep, 2)
    # Hatch candidates bleach from mid-gray up. Other pale gray bleaches only from 190.
    bleach = gray & ~keep2 & (((cand) & (mn >= 140)) | ((mn >= 190) & (mx <= 252)))
    rgb[bleach] = 255

    near_ink = _dilate(mn < 90, 3)
    islands = gray & ~near_ink & ~keep2 & (mn >= 100) & (mn <= 210)
    rgb[islands] = 255
