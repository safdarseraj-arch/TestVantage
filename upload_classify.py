"""Fast PyMuPDF pre-OCR classifier for uploaded PDFs (PYQ, institute booklet, solutions, books)."""

from __future__ import annotations

import re
from typing import Any

import fitz

_ANS_RE = re.compile(r"\bAns\.?\b", re.IGNORECASE)
_SOL_RE = re.compile(r"\bSol(?:ution)?\.?\b", re.IGNORECASE)
_Q_RE = re.compile(r"(?:^|\n)[ \t]*(?:Q\s*\.?\s*\d{1,3}\b|\d{1,3}\s*\.[ \t]+[^\n]{18,})")
_KEY_ROW_RE = re.compile(
    r"(?:^|\n)[ \t]*(?:Q\.?\s*)?\d{1,3}\s*[.):\-]\s*(?:\([A-D]\)|[A-D](?:\s*,\s*[A-D])*|-?\d+(?:\.\d+)?)[ \t]*(?=\n|$)",
    re.IGNORECASE,
)
_ANSWER_KEY_HEAD_RE = re.compile(
    r"\b(?:ANSWER\s*KEYS?|HINTS?\s*(?:&|AND)\s*SOLUTIONS?|SOLUTIONS?\s*BOOKLET)\b",
    re.IGNORECASE,
)
_BOOK_HEAD_RE = re.compile(
    r"\b(?:EXERCISE\s*[-–]?\s*(?:\d|[IVX]+)|SOLVED\s+EXAMPLES|CHAPTER\s+\d+)\b",
    re.IGNORECASE,
)
_INSTITUTE_RE = re.compile(r"\b(FIITJEE|ALLEN|RESONANCE|AAKASH|MOTION|RELIABLE)\b", re.IGNORECASE)
_DEVANAGARI_RE = re.compile(r"[\u0900-\u097F]")
_LATIN_RE = re.compile(r"[A-Za-z]")


def infer_subject_part_from_name(name: str) -> str:
    s = re.sub(r"[_\-]+", " ", str(name or "").lower())
    if re.search(r"\b(?:phy|physics|phys)\b", s):
        return "physics"
    if re.search(r"\b(?:chem|chemistry|chm)\b", s):
        return "chemistry"
    if re.search(r"\b(?:math|maths|mathematics|mat)\b", s):
        return "mathematics"
    return ""


def _sample_page_indices(total: int) -> list[int]:
    if total <= 12:
        return list(range(total))
    head = list(range(8))
    tail = list(range(max(8, total - 4), total))
    return sorted(set(head + tail))


def classify_pdf_bytes(data: bytes, filename: str = "") -> dict[str, Any]:
    """Inspect a PDF in memory (first + last pages) and classify its upload role."""
    subject_part = infer_subject_part_from_name(filename)
    try:
        with fitz.open(stream=data, filetype="pdf") as doc:
            pages = len(doc)
            sample_idx = _sample_page_indices(pages)
            chunks = [doc[i].get_text("text") or "" for i in sample_idx]
    except Exception as exc:
        return {
            "ok": False,
            "error": f"Could not read PDF: {exc}",
            "pages": 0,
            "has_text_layer": False,
            "likely_scanned": True,
            "hindi_only": False,
            "role": "combined",
            "institute_hint": "",
            "subject_part": subject_part,
            "ans_markers": 0,
            "sol_markers": 0,
            "question_markers": 0,
        }

    text = "\n".join(chunks)
    chars = len(text.strip())
    has_text_layer = chars >= max(80, len(sample_idx) * 35)
    likely_scanned = not has_text_layer

    deva = len(_DEVANAGARI_RE.findall(text))
    latin = len(_LATIN_RE.findall(text))
    hindi_only = deva >= 80 and deva > latin * 2.5

    ans_markers = len(_ANS_RE.findall(text))
    sol_markers = len(_SOL_RE.findall(text))
    question_markers = len(_Q_RE.findall(text))
    answer_key_lines = len(_KEY_ROW_RE.findall(text))
    inst_m = _INSTITUTE_RE.search(text) or _INSTITUTE_RE.search(str(filename or ""))
    institute_hint = inst_m.group(1).upper() if inst_m else ""
    if institute_hint == "ALLEN":
        institute_hint = "Allen"
    elif institute_hint == "RESONANCE":
        institute_hint = "Resonance"
    elif institute_hint == "AAKASH":
        institute_hint = "Aakash"

    name_lower = re.sub(r"[_\-.]+", " ", str(filename or "").lower())
    name_is_sol = bool(
        re.search(
            r"(?:^|[_\-.\s])(?:sol(?:ution)?s?|answer|hints?|key|booklet|institute|fiitjee|allen|resonance)\b",
            name_lower,
        )
    )

    is_institute_booklet = (
        (ans_markers >= 12 and sol_markers >= 10)
        or (bool(institute_hint) and ans_markers >= 6 and sol_markers >= 6)
    )
    has_answer_heading = bool(_ANSWER_KEY_HEAD_RE.search(text))
    has_book_heading = bool(_BOOK_HEAD_RE.search(text))

    if is_institute_booklet:
        role = "institute_combined"
    elif (has_answer_heading and question_markers < 10) or (answer_key_lines >= 8 and question_markers < 6) or (name_is_sol and question_markers < 8):
        role = "solutions"
    elif has_book_heading and pages >= 25:
        role = "book"
    elif question_markers >= 8 and ans_markers <= 4 and sol_markers <= 3:
        role = "question"
    elif name_is_sol:
        role = "solutions"
    else:
        role = "combined"

    return {
        "ok": True,
        "pages": pages,
        "has_text_layer": has_text_layer,
        "likely_scanned": likely_scanned,
        "hindi_only": hindi_only,
        "role": role,
        "institute_hint": institute_hint,
        "subject_part": subject_part,
        "ans_markers": ans_markers,
        "sol_markers": sol_markers,
        "question_markers": question_markers,
    }
