"""Printed Sol. boxes follow the booklet text layer, including a page continuation."""
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import official_pyq_compare as opc

pdf = ROOT / "data" / "official_pyq_originals" / "opyq-1798269515125-b6c052x.raw.pdf"
if not pdf.is_file():
    print("printed solution crop test skipped: 2019 P2 original is not on this machine")
    raise SystemExit(0)

gold = opc.printed_solution_boxes(pdf, 6, [18, 19])
assert len(gold) == 1 and gold[0]["page"] == 18, gold
assert 0.44 < gold[0]["y0"] < 0.47, gold
assert 0.53 < gold[0]["y1"] < 0.56, gold

math = opc.printed_solution_boxes(pdf, 3, [29, 30])
assert [b["page"] for b in math] == [29, 30], math
assert math[1]["y1"] < 0.46, math

chem = opc.printed_solution_boxes(pdf, 8, [18, 19])
assert [b["page"] for b in chem] == [19], chem

# A bare formula digit is not the next question, and section 2 Q.3 is printed as 3.
mn = opc.printed_solution_boxes(pdf, 3, [20, 21])
assert len(mn) == 1 and mn[0]["page"] == 20, mn
assert mn[0]["y0"] > 0.69, mn

print("printed solution crop tests passed")
