"""Hatch dots wash away, a printed line and a colour mark stay, and a page wash stays quick."""

from __future__ import annotations

import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import fitz  # noqa: E402
import numpy as np  # noqa: E402

from official_pyq_watermark_wash import lighten_crop_watermark  # noqa: E402


def pixmap_from(rgb: np.ndarray) -> fitz.Pixmap:
    height, width = rgb.shape[:2]
    pix = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, width, height), 0)
    pix.samples_mv[:] = rgb.tobytes()
    return pix


def main() -> None:
    rgb = np.full((80, 120, 3), 255, dtype=np.uint8)
    rgb[10, 8] = (160, 160, 160)
    rgb[12, 20] = (170, 170, 170)
    rgb[40, 10:90] = (20, 20, 20)
    rgb[60, 30] = (200, 30, 30)
    pix = pixmap_from(rgb)
    lighten_crop_watermark(pix)
    out = np.frombuffer(pix.samples, dtype=np.uint8).reshape(80, 120, 3)
    assert tuple(out[10, 8]) == (255, 255, 255), out[10, 8]
    assert tuple(out[12, 20]) == (255, 255, 255), out[12, 20]
    assert tuple(out[40, 40]) == (20, 20, 20), out[40, 40]
    assert tuple(out[60, 30]) == (200, 30, 30), out[60, 30]

    page = np.full((1520, 1075, 3), 255, dtype=np.uint8)
    page[200:210, 80:900] = (30, 30, 30)
    page[100:1400:17, 40:1000:19] = (165, 165, 165)
    big = pixmap_from(page)
    started = time.perf_counter()
    lighten_crop_watermark(big)
    elapsed = time.perf_counter() - started
    washed = np.frombuffer(big.samples, dtype=np.uint8).reshape(1520, 1075, 3)
    assert tuple(washed[205, 400]) == (30, 30, 30)
    assert elapsed < 8, elapsed
    print(f"ok - hatch wash keeps printed ink and finishes a page in {elapsed:.2f}s")


if __name__ == "__main__":
    main()
