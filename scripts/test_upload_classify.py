"""Unit tests for upload_classify.py (PyMuPDF pre-OCR PDF classification)."""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

import fitz  # noqa: E402
from upload_classify import classify_pdf_bytes, infer_subject_part_from_name  # noqa: E402


def _make_pdf(pages_text: list[str]) -> bytes:
    doc = fitz.open()
    for txt in pages_text:
        page = doc.new_page()
        page.insert_text((50, 50), txt, fontsize=10)
    return doc.tobytes()


def main() -> None:
    # 1. Subject filename helper
    assert infer_subject_part_from_name("JA2024_Physics.pdf") == "physics"
    assert infer_subject_part_from_name("chem_part2.pdf") == "chemistry"
    assert infer_subject_part_from_name("JEE_Maths_P1.pdf") == "mathematics"
    assert infer_subject_part_from_name("JA2023P2.pdf") == ""

    # 2. Bare question paper PDF
    q_text = "\n".join(f"Q.{i} Find the value of x + {i} for real x.\n(A) 1  (B) 2  (C) 3  (D) 4" for i in range(1, 15))
    q_res = classify_pdf_bytes(_make_pdf([q_text]), filename="JEE_2024_P1.pdf")
    assert q_res["ok"] is True
    assert q_res["role"] == "question", q_res
    assert q_res["has_text_layer"] is True
    assert q_res["hindi_only"] is False

    # 3. FIITJEE solutions booklet
    b_text = "FIITJEE JEE Advanced Solutions\n" + "\n".join(
        f"Q.{i} Sample stem {i}\nAns. (A)\nSol. Explanation for question {i}." for i in range(1, 12)
    )
    b_res = classify_pdf_bytes(_make_pdf([b_text]), filename="JA2023P2.pdf")
    assert b_res["ok"] is True
    assert b_res["role"] == "institute_combined", b_res
    assert b_res["institute_hint"] == "FIITJEE", b_res

    # 4. Separate Answer Key PDF
    a_text = "ANSWER KEY\n" + "\n".join(f"{i}. (B)" for i in range(1, 20))
    a_res = classify_pdf_bytes(_make_pdf([a_text]), filename="2024_key.pdf")
    assert a_res["ok"] is True
    assert a_res["role"] == "solutions", a_res

    # 5. Invalid bytes handled gracefully
    bad = classify_pdf_bytes(b"not a pdf", filename="broken.pdf")
    assert bad["ok"] is False

    print("test_upload_classify: ok")


if __name__ == "__main__":
    main()
