"""Pictures of a two-column booklet stay inside their column and question, and fit the same way twice."""
from pathlib import Path
import sys
import tempfile
from urllib.parse import parse_qs

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import fitz

import official_pyq_booklet_crops as fit
import official_pyq_compare as opc

WORDS = ["alpha", "bravo", "charlie", "delta", "echo", "foxtrot"]


def stem(i):
    return f"Consider the {WORDS[i]} circuit shown below"


def build(path):
    doc = fitz.open()
    for p in range(2):
        page = doc.new_page(width=595, height=842)
        page.draw_line((297, 60), (297, 780))
        for side in range(2):
            x = 35 + side * 270
            for row in range(2 if side == 0 else 1):
                i = p * 3 + side * 2 + row
                y = 90 + row * 340
                page.insert_text((x, y), f"{i + 1}.", fontsize=10)
                page.insert_text((x + 25, y), stem(i), fontsize=10)
                page.draw_rect(fitz.Rect(x + 60, y + 20, x + 160, y + 100), width=1.5)
                page.draw_line((x + 60, y + 20), (x + 160, y + 100), width=1.5)
                page.insert_text((x, y + 130), "Ans.", fontsize=10)
                page.insert_text((x + 28, y + 130), "(2)", fontsize=10)
                page.insert_text((x, y + 150), "Sol.", fontsize=10)
                page.insert_text((x + 25, y + 150), f"The {WORDS[i]} answer follows from Ohm", fontsize=10)
                page.insert_text((x + 25, y + 165), "and is equal to four units", fontsize=10)
    doc.save(str(path))


def url(page, box):
    return f"{opc.CROP_URL_PREFIX}t-p{page}-x.png?page={page}&x0={box[0]:.4f}&y0={box[1]:.4f}&x1={box[2]:.4f}&y1={box[3]:.4f}"


def box_of(u):
    q = parse_qs(u.split("?")[1])
    return [float(q[k][0]) for k in ("x0", "y0", "x1", "y1")]


with tempfile.TemporaryDirectory() as tmp:
    pdf = Path(tmp) / "booklet.pdf"
    build(pdf)
    opc._raw_original_file = lambda _pid: pdf
    opc._read_meta = lambda _pid: {}
    opc._institute_picture_ids = lambda _pid: set()
    opc._save_crop = lambda _pid, page, _pg, _clip, _scale, box, **_k: {"url": url(page, box)}
    opc.CROPS_DIR = Path(tmp) / "crops"

    # A crop that an older pass grew into the next column and over the solution.
    grown = url(1, (0.08, 0.12, 0.75, 0.33))
    card = {"id": "0", "printedNumber": 1, "text": f"{stem(0)}\n\\includegraphics{{{grown}}}", "options": [], "solution": ""}
    out = fit.fit_booklet_crops("t", [card], [])
    assert out["booklet"], out
    fixed = out["cards"][0]["crops"][grown]
    x0, y0, x1, y1 = box_of(fixed)
    assert abs(x0 * 595 - 95) < 5 and abs(x1 * 595 - 195) < 5, (x0 * 595, x1 * 595)
    assert abs(y0 * 842 - 110) < 5 and abs(y1 * 842 - 190) < 5, (y0 * 842, y1 * 842)

    again = fit.fit_booklet_crops("t", [{**card, "text": card["text"].replace(grown, fixed)}], [])
    assert not again["cards"][0]["crops"], again

    sol = opc.crop_printed_solution("t", 3, card_text=stem(2))
    assert sol["ok"] and len(sol["boxes"]) == 1, sol
    b = sol["boxes"][0]
    assert b["page"] == 1 and b["x0"] > 0.5 and b["y0"] * 842 > 225 and b["y1"] * 842 < 265, b

    # An atom label printed above a choice drawing stays inside that choice.
    opt_pdf = Path(tmp) / "options.pdf"
    doc = fitz.open()
    for p in range(2):
        page = doc.new_page(width=595, height=842)
        page.draw_line((297, 60), (297, 780))
        for side in range(2):
            x = 35 + side * 270
            for row in range(2 if side == 0 else 1):
                i = p * 3 + side * 2 + row
                y = 90 + row * 340
                page.insert_text((x, y), f"{i + 1}.", fontsize=10)
                page.insert_text((x + 25, y), stem(i), fontsize=10)
                page.insert_text((x + 25, y + 28), "The final product is :", fontsize=10)
                for k, lab in enumerate(("(1)", "(2)", "(3)", "(4)")):
                    oy = y + 58 + k * 42
                    page.insert_text((x, oy), lab, fontsize=10)
                    page.insert_text((x + 78, oy - 8), "O", fontsize=11)
                    page.draw_rect(fitz.Rect(x + 48, oy - 2, x + 120, oy + 22), width=1.4)
                page.insert_text((x, y + 230), "Ans.", fontsize=10)
                page.insert_text((x + 28, y + 230), "(2)", fontsize=10)
    doc.save(str(opt_pdf))
    opc._raw_original_file = lambda _pid: opt_pdf
    tight = url(1, (0.14, 0.16, 0.28, 0.20))
    opt_card = {
        "id": "9",
        "printedNumber": 1,
        "text": f"{stem(0)}\nThe final product is :",
        "options": [f"\\includegraphics{{{tight}}}" for _ in range(4)],
        "solution": "",
    }
    fitted_opts = fit.fit_booklet_crops("t", [opt_card], [])
    assert fitted_opts["booklet"], fitted_opts
    grown_opts = fitted_opts["cards"][0]["crops"]
    assert grown_opts, fitted_opts
    first = box_of(next(iter(grown_opts.values())))
    # The printed O sits above the rectangle; the sentence above must stay out.
    assert first[1] * 842 < 90 + 58 - 8, first
    assert first[1] * 842 > 90 + 28, first
    # The whole O word stays inside, not only the bond under it.
    opened = fitz.open(str(opt_pdf))
    oxygen = next(w for w in opened[0].get_text("words") if w[4] == "O" and w[0] < 200)
    opened.close()
    assert first[1] * 842 <= oxygen[1] + 0.4, (first, oxygen)
    assert first[3] * 842 >= oxygen[3] - 0.4, (first, oxygen)

print("booklet crop tests passed")
