"""Compare figure boxes: place names, box checks, and snapping to the drawing. No Gemini, no files.

Run: python scripts/test_official_pyq_figure_boxes.py
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import numpy as np  # noqa: E402

from official_pyq_compare import (  # noqa: E402
    figure_box_fraction,
    figure_place,
    clamp_option_figure_to_letters,
    fit_option_figure_box,
    peel_option_letter_from_figure_box,
    snap_box_to_ink,
    tighten_option_figure_box,
    tighten_stem_figure_box,
)


def check(name: str, ok: bool) -> None:
    print(f"{'ok' if ok else 'FAIL'} - {name}")
    if not ok:
        raise SystemExit(1)


check("place names", [figure_place(p) for p in ("text", "Question", "passage", "solution", "A", "(b)", "option C", "d.", "graph")]
      == ["text", "text", "passage", "solution", "A", "B", "C", "D", ""])

check("0-1000 box becomes page fractions", figure_box_fraction([100, 200, 300, 600]) == (0.2, 0.1, 0.6, 0.3))
check("swapped corners are sorted", figure_box_fraction([300, 600, 100, 200]) == (0.2, 0.1, 0.6, 0.3))
check("box off the page is clamped", figure_box_fraction([-50, 900, 200, 1200]) == (0.9, 0.0, 1.0, 0.2))
check("tiny box rejected", figure_box_fraction([100, 100, 105, 110]) is None)
check("whole-page box rejected", figure_box_fraction([0, 0, 1000, 1000]) is None)
check("bad values rejected", figure_box_fraction([1, 2, 3]) is None and figure_box_fraction(["x", 1, 2, 3]) is None)

ink = np.zeros((1000, 800), dtype=bool)
ink[300:400, 200:500] = True
ink[380:395, 130:150] = True
snapped = snap_box_to_ink(ink, (0.28, 0.32, 0.59, 0.38))
check("box cutting through a drawing grows to cover it", snapped is not None
      and snapped[0] <= 0.25 and snapped[2] >= 0.625 and snapped[1] <= 0.30 and snapped[3] >= 0.40)
loose = snap_box_to_ink(ink, (0.10, 0.20, 0.80, 0.50))
check("loose box is trimmed to the ink", loose is not None and loose[1] > 0.28 and loose[3] < 0.42)
label = (130 / 800, 0.38, 150 / 800, 0.395)
no_label = snap_box_to_ink(ink, (0.15, 0.29, 0.65, 0.41), [label])
check("option letter on the left is kept out", no_label is not None and no_label[0] > 150 / 800)
check("blank box rejected", snap_box_to_ink(ink, (0.7, 0.7, 0.9, 0.9)) is None)

# Stem crop with ask-line + diagram + option scraps → keep the drawing only (2021 P1 Q12).
stem_ink = np.zeros((1000, 800), dtype=bool)
stem_ink[340:352, 280:560] = True  # ask-line text
stem_ink[380:430, 290:550] = True  # diagram
stem_ink[470:485, 300:580] = True  # option scrap
stem_box = (0.35, 0.33, 0.72, 0.50)
stem_tight = tighten_stem_figure_box(stem_ink, stem_box)
check(
    "stem figure peels ask-line and option scraps",
    stem_tight is not None
    and stem_tight[1] >= 0.36
    and stem_tight[3] <= 0.45
    and (stem_tight[3] - stem_tight[1]) >= 0.04,
)

# Option A with stem scrap "diol is" above a Newman / structure drawing.
opt_ink = np.zeros((1000, 800), dtype=bool)
opt_ink[680:690, 180:280] = True  # stem leftover words
opt_ink[700:780, 170:290] = True  # Newman / structure
opt_box = (0.20, 0.675, 0.36, 0.79)
opt_tight = tighten_option_figure_box(opt_ink, opt_box)
check(
    "option figure peels stem scrap above the drawing",
    opt_tight is not None
    and opt_tight[1] >= 0.692
    and (opt_tight[3] - opt_tight[1]) >= 0.05,
)

# Compact substituent labels above a ring must not be peeled as stem text (Q31 C MeS).
mes_ink = np.zeros((1000, 800), dtype=bool)
mes_ink[250:262, 190:230] = True  # MeS label
mes_ink[272:340, 175:310] = True  # ring
mes_box = (0.20, 0.24, 0.42, 0.36)
mes_tight = tighten_option_figure_box(mes_ink, mes_box)
check(
    "option figure keeps compact MeS label above the ring",
    mes_tight is not None and mes_tight[1] <= 0.252,
)

# 2-column grid: option A must drop MeS from the row below; option B drops lead-line text.
grid = np.zeros((1000, 800), dtype=bool)
grid[120:132, 180:420] = True  # lead line "The correct option"
grid[160:220, 190:310] = True  # option A ring
grid[250:262, 190:230] = True  # option C MeS leaking into A's box
grid_a = fit_option_figure_box(grid, (0.20, 0.15, 0.42, 0.27))
check(
    "option A fit drops next-row MeS scrap",
    grid_a is not None and grid_a[3] <= 0.235 and grid_a[1] >= 0.15,
)
grid_b = fit_option_figure_box(grid, (0.20, 0.115, 0.55, 0.23))
check(
    "option B fit drops wide lead-line scrap",
    grid_b is not None and grid_b[1] >= 0.145,
)
letters = [
    ("A", (0.18, 0.159, 0.205, 0.172)),
    ("B", (0.545, 0.159, 0.568, 0.172)),
    ("C", (0.18, 0.249, 0.205, 0.262)),
    ("D", (0.545, 0.249, 0.568, 0.262)),
]
clamped_a = clamp_option_figure_to_letters((0.20, 0.15, 0.43, 0.26), letters, "A")
check("option A letter clamp stops before row-2 MeS", clamped_a[3] <= 0.226)
clamped_c = clamp_option_figure_to_letters((0.20, 0.20, 0.43, 0.32), letters, "C")
check("option C letter clamp starts below row-1 NO2", clamped_c[1] >= 0.216)
peeled_a = peel_option_letter_from_figure_box((0.175, 0.154, 0.430, 0.222), letters, "A")
check("option A crop starts after printed (A)", peeled_a[0] >= 0.205)
peeled_b = peel_option_letter_from_figure_box((0.535, 0.136, 0.760, 0.224), letters, "B")
check("option B crop starts after printed (B)", peeled_b[0] >= 0.568)
already = peel_option_letter_from_figure_box((0.220, 0.154, 0.430, 0.222), letters, "A")
check("tight option crop already past the letter stays put", already[0] == 0.220)

# Option A–D: tall stack rejected; wide short Fischer row kept (mirrors crop_suggested_figures).
from official_pyq_compare import (  # noqa: E402
    _OPTION_CLUBBED_H,
    _OPTION_PAGE_SLAB_H,
    _OPTION_PAGE_SLAB_W,
)


def option_clubbed(w: float, h: float) -> bool:
    return h >= _OPTION_CLUBBED_H or (w >= _OPTION_PAGE_SLAB_W and h >= _OPTION_PAGE_SLAB_H)


check("wide short Fischer option row is not clubbed", not option_clubbed(0.75, 0.11))
check("tall stacked A+B option box is clubbed", option_clubbed(0.75, 0.22))
check("near-page option slab is clubbed", option_clubbed(0.95, 0.14))

from official_pyq_compare import (  # noqa: E402
    find_reaction_scheme_box,
    find_sibling_figure_box,
    scheme_figure_looks_bad,
    text_figure_looks_clubbed,
)

check("stacked P–S reaction schemes are not clubbed", not text_figure_looks_clubbed(0.35, 0.20))
check("wide watermark band is clubbed", text_figure_looks_clubbed(0.50, 0.15))
check("near-page stem slab is clubbed", text_figure_looks_clubbed(0.60, 0.18))

from official_pyq_compare import CompareVerdict, box_prose_word_count, needs_figure_boxes  # noqa: E402

# 2025 P2 Phys Q7: two six-sheet configurations side by side (~0.63×0.18) hold no prose on the
# text layer; the same-size box snapped onto the ask line and option (A) holds a sentence.
sheet_words = [
    (0.25, 0.40, 0.33, 0.41, "permittivity"),
    (0.34, 0.40, 0.38, 0.41, "free"),
    (0.39, 0.40, 0.43, 0.41, "space"),
    (0.20, 0.50, 0.21, 0.51, "0"),
    (0.25, 0.61, 0.30, 0.62, "region"),
    (0.31, 0.61, 0.36, 0.62, "magnitude"),
    (0.37, 0.61, 0.42, 0.62, "field"),
]
check("wide figure box holds no prose words", box_prose_word_count(sheet_words, (0.172, 0.421, 0.804, 0.604)) == 0)
check("snapped slab around it holds the ask line and option", box_prose_word_count(sheet_words, (0.20, 0.39, 0.82, 0.63)) == 6)

check(
    "a missing figure without a box asks Gemini for boxes",
    needs_figure_boxes(CompareVerdict(verdict="differs", differences=[{"kind": "missing_figure", "detail": "x"}])),
)
check("a [figure] placeholder without a box asks for boxes", needs_figure_boxes(CompareVerdict(verdict="differs", suggested_text="a [figure]")))
check(
    "a text-only difference does not",
    not needs_figure_boxes(CompareVerdict(verdict="differs", differences=[{"kind": "missing_text", "detail": "x"}])),
)
check(
    "boxes already given are not asked again",
    not needs_figure_boxes(
        CompareVerdict(
            verdict="differs",
            differences=[{"kind": "missing_figure", "detail": "x"}],
            figures=[{"place": "text", "page": 1, "box_2d": [100, 100, 300, 600]}],
        )
    ),
)

# Wide short styrene / metal-halide strips are valid scheme crops (not watermark slabs).
check("wide short scheme strip is allowed", not scheme_figure_looks_bad(0.80, 0.11))
check("near-page tall scheme slab is rejected", scheme_figure_looks_bad(0.96, 0.22))

# Auto scheme crop: topmost band under the lead (not lower option-structure ink).
scheme_ink = np.zeros((1000, 800), dtype=bool)
scheme_ink[120:210, 80:720] = True  # scheme under lead (~0.12–0.21)
scheme_ink[250:310, 100:350] = True  # option structure drawings lower down
scheme_box = find_reaction_scheme_box(scheme_ink, 0.105, 0.320)
check("scheme box prefers the top band under the lead", scheme_box is not None and scheme_box[1] < 0.14 and scheme_box[3] < 0.25)
check("scheme box pads below the ink (iii reagents)", scheme_box is not None and scheme_box[3] >= 0.21)
check("blank scheme window rejected", find_reaction_scheme_box(np.zeros((1000, 800), dtype=bool), 0.10, 0.30) is None)

# Neighbor option label on the right is kept out of the crop box.
right_label_ink = np.zeros((1000, 800), dtype=bool)
right_label_ink[300:400, 150:350] = True  # option A drawing
right_label_ink[340:360, 380:405] = True  # neighbor (B) label on the right
right_label = (380 / 800, 0.34, 405 / 800, 0.36)
no_right_label = snap_box_to_ink(right_label_ink, (0.18, 0.29, 0.52, 0.41), [right_label])
check("neighbor option letter on the right is kept out", no_right_label is not None and no_right_label[2] < 380 / 800)

# 2025 P2 Phys Q7 solution: "Configuration II" printed beside the Configuration I picture.
pair_ink = np.zeros((1000, 800), dtype=bool)
for x in range(160, 340, 36):
    pair_ink[100:230, x : x + 2] = True  # Configuration I plates
for x in range(430, 610, 36):
    pair_ink[95:230, x : x + 2] = True  # Configuration II plates
pair_ink[238:250, 460:580] = True  # "Configuration II" caption just under it
pair_ink[268:280, 100:330] = True  # working text under Configuration I only
pair_ink[300:312, 100:700] = True  # full-width working line further down
sibling = (150 / 800, 0.09, 350 / 800, 0.235)
found = find_sibling_figure_box(pair_ink, sibling)
check("sibling drawing to the right is found", found is not None and found[0] > 400 / 800 and found[2] < 630 / 800)
check("sibling drawing keeps its caption", found is not None and found[3] >= 0.25)
check("sibling drawing stops before the working text", found is not None and found[3] < 0.29)
check("sibling drawing is not cut at the top", found is not None and found[1] <= 0.095)
lone = np.zeros((1000, 800), dtype=bool)
lone[100:230, 160:340] = True
lone[150:162, 420:700] = True  # a text line beside the figure is not a drawing
check("a text line beside the picture is not taken as a drawing", find_sibling_figure_box(lone, sibling) is None)

print("\nAll figure box tests passed")
