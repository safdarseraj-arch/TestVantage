"""Compare figure crops of stacked List-I rows stop at the next row label and never overlap. No Gemini, no files.

2025 P1 Phys Q14 (paper card 30): the (P), (Q), (R), (S) pictures sit a few points apart, and
the crop fitting stretched each box down into the next drawing.

Run: python scripts/test_official_pyq_row_label_crops.py
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from official_pyq_compare import (  # noqa: E402
    figure_row_band,
    separate_sibling_figure_boxes,
    stop_figure_at_next_row_label,
)


def check(name: str, ok: bool) -> None:
    print(f"{'ok' if ok else 'FAIL'} - {name}")
    if not ok:
        raise SystemExit(1)


# Page 23 of the 2025 P1 FIITJEE paper: List-I labels on the left, List-II labels at x 0.52.
labels = [
    (0.182, 0.107, 0.204, 0.120),  # (P)
    (0.524, 0.107, 0.545, 0.120),  # (1)
    (0.182, 0.197, 0.206, 0.210),  # (Q)
    (0.524, 0.197, 0.545, 0.210),  # (2)
    (0.182, 0.300, 0.205, 0.313),  # (R)
    (0.524, 0.300, 0.545, 0.313),  # (3)
    (0.182, 0.396, 0.204, 0.409),  # (S)
    (0.524, 0.396, 0.545, 0.409),  # (4)
    (0.524, 0.481, 0.545, 0.494),  # (5)
    (0.182, 0.521, 0.204, 0.534),  # (A)
]

# Gemini's (Q) box reached down through (R) and (S).
q_seed = (0.215, 0.190, 0.440, 0.460)
band = figure_row_band(q_seed, labels)
check("(Q) row band found", band is not None)
check("(Q) row ends above (R)", band is not None and band[1] < 0.300)
check("(Q) row starts at (Q), below (P)'s drawing", band is not None and 0.190 <= band[0] <= 0.197)
q_box = stop_figure_at_next_row_label((0.220, 0.185, 0.430, 0.455), q_seed, labels)
check("grown (Q) crop is cut at the (R) label", q_box[3] < 0.300 and q_box[1] >= 0.190)

check("(S) row stops at the option (A) label", (figure_row_band((0.215, 0.385, 0.440, 0.560), labels) or (0, 1))[1] < 0.521)
check("(P) row keeps the List-I heading out", (figure_row_band((0.215, 0.095, 0.440, 0.215), labels) or (0, 1))[0] > 0.1027)

# List-II picture column uses its own labels, not List-I's.
two = figure_row_band((0.560, 0.195, 0.800, 0.330), labels)
check("List-II (2) row ends above (3)", two is not None and two[1] < 0.300)

# A stem figure outside any labelled column is left alone.
plain = (0.300, 0.600, 0.700, 0.750)
check("unlabelled figure has no row band", figure_row_band(plain, labels) is None)
check("unlabelled figure box unchanged", stop_figure_at_next_row_label(plain, plain, labels) == plain)

# Snapped P–S boxes that grew into each other come out stacked without overlap.
grown = [
    (0.222, 0.103, 0.400, 0.215),
    (0.224, 0.193, 0.401, 0.330),
    (0.220, 0.296, 0.427, 0.420),
    (0.222, 0.392, 0.433, 0.487),
]
sep = separate_sibling_figure_boxes(grown)
ordered = sorted(sep, key=lambda b: b[1])
check("sibling crops do not overlap", all(a[3] <= b[1] for a, b in zip(ordered, ordered[1:])))
check("sibling tops are kept", [round(b[1], 3) for b in sep] == [0.103, 0.193, 0.296, 0.392])
check("last sibling keeps its bottom", sep[3][3] == 0.487)

# Side-by-side drawings are not siblings in a column.
side = [(0.10, 0.30, 0.40, 0.50), (0.55, 0.35, 0.90, 0.55)]
check("side-by-side boxes stay as they are", separate_sibling_figure_boxes(side) == side)

print("\nAll row-label crop tests passed")
