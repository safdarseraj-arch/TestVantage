"""Auto crops fit the drawing exactly: clipped drawings grow, neighbour text stays out, white is trimmed.

Synthetic ink pages (2 px per pt, like the 144 DPI refine pass) plus one temp PDF through crop_original_page.
No Gemini, no network; temp files only.

Run: python scripts/test_official_pyq_crop_refine.py
"""

from __future__ import annotations

import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import fitz  # noqa: E402
import numpy as np  # noqa: E402

import official_pyq_compare as opc  # noqa: E402
from official_pyq_compare import refine_ink_box  # noqa: E402

PAD = int(round(opc._REFINE_PAD_PT * 2))


def check(name: str, ok: bool, detail: object = "") -> None:
    print(f"{'ok' if ok else 'FAIL'} - {name}{'' if ok else f'  -> {detail}'}")
    if not ok:
        raise SystemExit(1)


def page() -> np.ndarray:
    return np.zeros((600, 500), dtype=bool)


def drawing(ink: np.ndarray, x0: int = 100, y0: int = 100, x1: int = 300, y1: int = 250) -> None:
    """A ring-and-bonds style drawing: outline, a diagonal bond and a cross bar (one connected piece)."""
    ink[y0 : y0 + 3, x0:x1] = True
    ink[y1 - 3 : y1, x0:x1] = True
    ink[y0:y1, x0 : x0 + 3] = True
    ink[y0:y1, x1 - 3 : x1] = True
    for i in range(min(x1 - x0, y1 - y0)):
        ink[y0 + i, x0 + i : x0 + i + 3] = True
    ink[(y0 + y1) // 2 : (y0 + y1) // 2 + 3, x0:x1] = True


def text_line(ink: np.ndarray, y0: int, y1: int, x0: int, x1: int, word: int = 29, gap: int = 8) -> None:
    """Printed words: letters 1 px apart (tall and x-height mixed), 4 pt word spaces."""
    x = x0
    while x + word <= x1:
        for n, lx in enumerate(range(x, x + word - 4, 6)):
            top = y0 if n % 3 == 0 else y0 + (y1 - y0) // 3
            ink[top:y1, lx : lx + 5] = True
        x += word + gap


def hatch_row(ink: np.ndarray, y0: int, y1: int, x0: int, x1: int, step: int = 10) -> None:
    """Ground hatching: identical short strokes evenly spaced."""
    for lx in range(x0, x1 - 3, step):
        ink[y0:y1, lx : lx + 3] = True


def inside(box: tuple[int, int, int, int], x0: int, y0: int, x1: int, y1: int) -> bool:
    return box[0] <= x0 and box[1] <= y0 and box[2] >= x1 and box[3] >= y1


# 1. A box that stops part-way through the drawing grows until the drawing is whole.
ink = page()
drawing(ink)
got = refine_ink_box(ink, (100, 100, 220, 250))
check("clipped drawing (right side cut) grows to the whole drawing", got is not None and inside(got, 100, 100, 300, 250), got)
got = refine_ink_box(ink, (150, 160, 300, 250))
check("clipped drawing (top-left cut) grows to the whole drawing", got is not None and inside(got, 100, 100, 300, 250), got)

# 2. Box edges slicing through the line above and the next question below: those slivers stay out.
ink = page()
drawing(ink)
text_line(ink, 80, 93, 100, 320)  # last stem line, 7 pt above the drawing
text_line(ink, 275, 288, 100, 320)  # next question line
got = refine_ink_box(ink, (90, 87, 330, 280))
check("sliced stem line above is excluded", got is not None and 93 <= got[1] <= 100, got)
check("sliced next-question line below is excluded", got is not None and 250 <= got[3] < 275, got)
check("drawing stays whole when slivers are dropped", got is not None and inside(got, 100, 100, 300, 250), got)

# 3. A whole printed text line glued on top / bottom of the drawing is peeled off.
got = refine_ink_box(ink, (90, 70, 330, 300))
check("whole stem line inside the box is peeled", got is not None and 93 <= got[1] <= 100, got)
check("whole next-question line inside the box is peeled", got is not None and 250 <= got[3] < 275, got)

# 4. Loose box: white margins are trimmed to the drawing plus a small even pad.
ink = page()
drawing(ink)
got = refine_ink_box(ink, (20, 20, 480, 480))
check(
    "white margins trimmed to drawing + uniform pad",
    got == (100 - PAD, 100 - PAD, 300 + PAD, 250 + PAD),
    got,
)

# 5. Growing toward a cut edge stops at the white gap before an option letter.
ink = page()
drawing(ink)
ink[165:185, 66:88] = True  # printed (A), 6 pt left of the drawing
got = refine_ink_box(ink, (130, 95, 305, 255))
check("cut left edge grows back to the drawing", got is not None and got[0] <= 100, got)
check("growth stops before the option letter", got is not None and got[0] >= 88, got)
check("pad never reaches the option letter", got is not None and not ink[got[1] : got[3], got[0] : got[2]][:, : max(0, 100 - got[0])].any(), got)

# 6. An atom label just past the cut edge (gap under the join distance) belongs to the drawing.
ink = page()
drawing(ink)
ink[170:184, 304:330] = True  # "OH" 2 pt right of the bond end
got = refine_ink_box(ink, (95, 95, 302, 255))
check("label a hair past the edge is kept with its drawing", got is not None and got[2] >= 330, got)

# 7. Compact substituent label above the ring is not peeled as a text line.
ink = page()
drawing(ink)
ink[78:92, 150:190] = True  # "MeS" over the ring, 4 pt gap
got = refine_ink_box(ink, (90, 70, 310, 260))
check("single label above the ring is kept", got is not None and got[1] <= 78, got)

# 7b. A sparse label row under a scheme, e.g. (i) (ii) (iii), is part of the figure, not prose.
ink = page()
drawing(ink)
for lx in (110, 190, 270):
    ink[262:274, lx : lx + 16] = True
got = refine_ink_box(ink, (90, 90, 310, 290))
check("sparse (i) (ii) (iii) label row under the drawing is kept", got is not None and got[3] >= 274, got)

# 7c. Ground hatching under a drawing (uniform strokes) is not prose: it stays.
ink = page()
drawing(ink)
hatch_row(ink, 258, 268, 100, 300)
got = refine_ink_box(ink, (90, 90, 310, 280))
check("uniform ground hatching under the drawing is kept", got is not None and got[3] >= 268, got)

# 7d. Growth toward a cut top edge stops at a prose line that touches the drawing.
ink = page()
drawing(ink)
ink[86:100, 160:163] = True  # a stroke of the drawing reaching up into the line above
text_line(ink, 74, 87, 100, 320)
got = refine_ink_box(ink, (90, 120, 310, 260))
check("clipped drawing grows back up to its top", got is not None and got[1] <= 100, got)
check("growth stops below a touching prose line", got is not None and got[1] >= 86, got)

# 8. Refining an already refined box changes nothing (re-crops are stable).
ink = page()
drawing(ink)
text_line(ink, 80, 93, 100, 320)
text_line(ink, 275, 288, 100, 320)
first = refine_ink_box(ink, (90, 87, 330, 280))
again = refine_ink_box(ink, first) if first else None
check("refine is stable on its own output", first is not None and again == first, (first, again))

# 9. Specks (scan dust / stipple) neither grow nor stretch the box.
ink = page()
drawing(ink)
rng = np.random.default_rng(7)
for _ in range(60):
    ink[int(rng.integers(0, 600)), int(rng.integers(0, 500))] = True
got = refine_ink_box(ink, (60, 60, 340, 290))
check("isolated specks are ignored", got == (100 - PAD, 100 - PAD, 300 + PAD, 250 + PAD), got)

# 10. Sides the caller locked (after peeling a printed (A)) never grow.
ink = page()
drawing(ink)
got = refine_ink_box(ink, (130, 95, 305, 255), grow="rtb")
check("locked left side does not grow", got is not None and got[0] >= 130, got)

# 11. Blank box: nothing to fit.
check("blank box returns None", refine_ink_box(page(), (10, 10, 60, 60)) is None)

# 12. A page rule crossing the box is not taken for the drawing.
ink = page()
drawing(ink)
ink[300:303, 0:500] = True  # separator line under the question
got = refine_ink_box(ink, (90, 90, 310, 306))
check("separator rule under the drawing is left out", got is not None and got[3] <= 300, got)

# End to end: a real PDF page through crop_original_page.
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    opc.ORIGINALS_DIR = root / "originals"
    opc.CROPS_DIR = root / "crops"
    opc.MATHPIX_LINKS_FILE = opc.CROPS_DIR / "mathpix-links.json"
    opc.ORIGINALS_DIR.mkdir()
    doc = fitz.open()
    pdf = doc.new_page(width=595, height=842)
    pdf.insert_text((72, 190), "Consider the following structure of the compound X shown below:", fontsize=11)
    pdf.draw_rect(fitz.Rect(150, 205, 300, 300), color=(0, 0, 0), width=1.5)
    pdf.draw_line((150, 205), (300, 300), color=(0, 0, 0), width=1.5)
    pdf.insert_text((301.5, 256), "OH", fontsize=11)
    pdf.insert_text((72, 330), "Q.28 The number of chiral centres in X is", fontsize=11)
    doc.save(str(opc.ORIGINALS_DIR / "opyq-refine.pdf"))
    doc.close()
    pw, ph = 595.0, 842.0

    def place(url: str) -> tuple[float, float, float, float]:
        q = dict(part.split("=") for part in url.split("?", 1)[1].split("&"))
        return float(q["x0"]) * pw, float(q["y0"]) * ph, float(q["x1"]) * pw, float(q["y1"]) * ph

    # Machine box: clips the drawing's right side and the OH, slices the stem line above.
    cut = opc.crop_original_page("opyq-refine", 1, {"x0": 140 / pw, "y0": 186 / ph, "x1": 250 / pw, "y1": 305 / ph})
    x0, y0, x1, y1 = place(cut["url"])
    check("PDF: clipped drawing and its OH label are whole", x0 <= 149 and x1 >= 318 and y1 >= 301, (x0, y0, x1, y1))
    check("PDF: stem line above stays out", y0 >= 192, (x0, y0, x1, y1))
    check("PDF: next question stays out", y1 < 320, (x0, y0, x1, y1))
    pix = fitz.Pixmap(opc.read_crop(cut["name"]))
    check("PDF: crop file matches the refined box", abs(pix.width - (x1 - x0) * opc._CROP_DPI / 72) <= 3, (pix.width, x1 - x0))

    # Loose machine box: white trimmed.
    loose = opc.crop_original_page("opyq-refine", 1, {"x0": 0.2, "y0": 230 / ph, "x1": 0.8, "y1": 312 / ph})
    lx0, ly0, lx1, ly1 = place(loose["url"])
    check("PDF: loose box trimmed to the drawing", 140 <= lx0 <= 149 and 318 <= lx1 <= 330, (lx0, ly0, lx1, ly1))

    # Admin hand-drawn box is cut exactly as drawn.
    hand = {"x0": 0.2, "y0": 0.2, "x1": 0.6, "y1": 0.4}
    exact = opc.crop_original_page("opyq-refine", 1, hand, refine=False)
    ex = place(exact["url"])
    check("PDF: hand-drawn box is not refined", all(abs(a - b) < 0.5 for a, b in zip(ex, (0.2 * pw, 0.2 * ph, 0.6 * pw, 0.4 * ph))), ex)

print("\nAll crop refine tests passed")
