"""Compare Official PYQ cards with the original paper page (Gemini vision).

Original files live in data/official_pyq_originals/ (not served publicly).
On attach, hatch watermarks are washed and the cleaned pages are what See original
and crops use; the raw upload is kept as ``{id}.raw.*`` for PDF text-layer locate.
Admin crops of original pages live in data/official_pyq_crops/ and are served as question pictures.
Nothing here rewrites a question. Gemini only reports differences and may
suggest a correction copied from the page; the admin decides. Drawings in a
suggestion are boxes on the page that are cut out here, never redrawn.
"""

from __future__ import annotations

import env_loader  # noqa: F401 - loads .env before genai.Client()
from gemini_client import make_gemini_client

import asyncio
import hashlib
import json
import logging
import os
import re
import threading
import time
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs

import fitz
import httpx
from google import genai
from google.genai import types
from pydantic import BaseModel, Field

from ai_generator import _parse_model_json, _response_text

logger = logging.getLogger(__name__)

COMPARE_MODEL = "gemini-3.7-flash"
_MAX_OUTPUT_TOKENS = 1500
_RENDER_DPI = 130
_MIN_MATCH_WORDS = 6
_MAX_INLINE_PDF_BYTES = 18 * 1024 * 1024
_GEMINI_TIMEOUT_MS = 90_000
_COMPARE_TIMEOUT_MS = 50_000
_PAGE_MAP_TIMEOUT_MS = 150_000
_PROJECT_ROOT = Path(__file__).resolve().parent
ORIGINALS_DIR = _PROJECT_ROOT / "data" / "official_pyq_originals"
CROPS_DIR = _PROJECT_ROOT / "data" / "official_pyq_crops"
CROP_URL_PREFIX = "/api/official-pyq/original/crops/"
# Newman / Fischer option crops need enough pixels to stay readable when scaled down in the UI.
_CROP_DPI = 280
_MIN_CROP_FRACTION = 0.01
_CROP_NAME_RE = re.compile(r"[A-Za-z0-9_.-]{1,160}\.png")
_LAYOUT_REVISION = 2
_LAYOUT_Y_TOLERANCE = 4.0
_LAYOUT_X_TOLERANCE = 6.0
_QUESTION_MARKER_RE = re.compile(r"^Q\.?(\d{1,3})$")
# FIITJEE solutions booklets print "*87." / "87." (and official papers print "Q.87").
_FIITJEE_QUESTION_START_RE = re.compile(
    r"(?m)^\s*(?P<star>\*{1,2}\s*)?(?:Q\.?\s*(?P<qnum>\d{1,3})\b|(?P<num>\d{1,3})\s*[.)])(?=\s|$)"
)
_INSTRUCTION_QUESTIONISH_RE = re.compile(
    r"(?i)^\s*\*?\d+\.\s+(?:The test|This test paper|Please read|Important Instructions|"
    r"Each subject|Maximum Marks|You are allotted|The question paper|This section contains)"
)
_OPTION_WORD_RE = re.compile(r"^\(([A-D])\)")

ORIGINAL_MISSING_MESSAGE = (
    "No original PDF attached yet (optional). Attach the official / source PDF when you have it for record and Compare"
)
GEMINI_KEY_MISSING_MESSAGE = "Gemini key missing"
GEMINI_TIMEOUT_MESSAGE = "Gemini did not answer in time. Click Compare this question again."
GEMINI_CONNECTION_MESSAGE = (
    "The internet connection to Gemini kept dropping (tried 3 times). Wait a minute, then click Compare this question again."
)

_IMAGE_SUFFIXES = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}


class OriginalMissingError(LookupError):
    pass


class GeminiKeyMissingError(RuntimeError):
    pass


class GeminiTimeoutError(TimeoutError):
    pass


class GeminiConnectionError(ConnectionError):
    pass


class CompareDifference(BaseModel):
    kind: str = Field(
        ...,
        description=(
            "One of: missing_text, wrong_number, wrong_unit, wrong_symbol, wrong_option, "
            "wrong_alignment, missing_figure, wrong_passage, extra_card, other"
        ),
    )
    detail: str = Field(..., description="Short, concrete: what the page shows vs what the card shows.")


class CompareFigure(BaseModel):
    place: str = Field(..., description="Where the drawing belongs on the card: text | passage | solution | A | B | C | D")
    page: int = Field(..., description="Page number of the image the drawing is printed on")
    box_2d: list[float] = Field(..., description="[ymin, xmin, ymax, xmax] of the drawing on that page, scaled 0-1000")


class CompareVerdict(BaseModel):
    verdict: str = Field(..., description="matches | differs | not_found")
    differences: list[CompareDifference] = Field(default_factory=list)
    suggested_text: str = Field(
        default="",
        description="Whole corrected question text copied only from the page image. Empty if unsure or matches.",
    )
    suggested_options: list[str] = Field(
        default_factory=list,
        description="Corrected options copied only from the page image. Empty if options already match.",
    )
    suggested_passage: str = Field(
        default="",
        description="Whole corrected shared passage / question stem copied only from the page image. Empty if it matches or unsure.",
    )
    figures: list[CompareFigure] = Field(
        default_factory=list,
        description="Boxes around drawings the card is missing or draws wrong. Empty if every picture is right.",
    )
    printed_answer: str = Field(
        default="",
        description=(
            "The answer key printed on the page for this question, copied as printed after 'ANSWER' / 'Ans.' "
            "(e.g. 'B', 'BD', 'A or C', '5', '2.25 to 2.30'). Empty if the page prints no answer for it."
        ),
    )
    found_on_page: int | None = None


class FigureBoxes(BaseModel):
    figures: list[CompareFigure] = Field(default_factory=list)


class PageMapEntry(BaseModel):
    page: int
    question_numbers: list[int] = Field(default_factory=list)


class PageMap(BaseModel):
    total_questions: int = 0
    pages: list[PageMapEntry] = Field(default_factory=list)


def gemini_key_present() -> bool:
    return bool((os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or "").strip())


_CONNECTION_TRIES = 3
_RETRY_PAUSE_S = (1.5, 3.0)


def _api_key() -> str:
    key = (os.getenv("GEMINI_API_KEY") or os.getenv("GOOGLE_API_KEY") or "").strip()
    if not key:
        raise GeminiKeyMissingError(GEMINI_KEY_MISSING_MESSAGE)
    return key


def _connection_dropped(exc: Exception) -> bool:
    if isinstance(exc, (httpx.TransportError, ConnectionError)):
        return True
    text = str(exc).lower()
    return any(s in text for s in ("10054", "10053", "10038", "forcibly closed", "connection reset", "connection aborted"))


def _generate(*, retry_timeout: bool = False, **kwargs: Any) -> Any:
    """Each call owns its client: a shared pool lets one dropped connection break other calls
    running at the same time ("not a socket"), and a stale pooled connection hangs later calls.
    retry_timeout: a short call that hangs is usually one slow Gemini moment; try once more."""
    key = _api_key()
    timed_out = False
    for attempt in range(_CONNECTION_TRIES):
        client = make_gemini_client(key, _GEMINI_TIMEOUT_MS)
        try:
            return client.models.generate_content(**kwargs)
        except Exception as exc:
            if isinstance(exc, httpx.TimeoutException) or "timed out" in str(exc).lower():
                if retry_timeout and not timed_out and attempt < _CONNECTION_TRIES - 1:
                    timed_out = True
                    logger.warning("Gemini did not answer in time; one retry on a fresh connection")
                    continue
                raise GeminiTimeoutError(GEMINI_TIMEOUT_MESSAGE) from exc
            if attempt < _CONNECTION_TRIES - 1 and _connection_dropped(exc):
                logger.warning("Gemini connection dropped (%s); retry %d on a fresh connection", exc, attempt + 1)
                time.sleep(_RETRY_PAUSE_S[min(attempt, len(_RETRY_PAUSE_S) - 1)])
                continue
            if _connection_dropped(exc):
                raise GeminiConnectionError(GEMINI_CONNECTION_MESSAGE) from exc
            raise
        finally:
            try:
                client.close()
            except Exception:
                pass
    raise RuntimeError("unreachable")


def _safe_id(paper_id: str) -> str:
    cleaned = re.sub(r"[^A-Za-z0-9_.-]", "_", str(paper_id or "").strip())[:120]
    if not cleaned or cleaned.startswith("."):
        raise ValueError("Invalid paper id.")
    return cleaned


def _meta_path(paper_id: str) -> Path:
    return ORIGINALS_DIR / f"{_safe_id(paper_id)}.meta.json"


def _read_meta(paper_id: str) -> dict[str, Any]:
    path = _meta_path(paper_id)
    if not path.exists():
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}


def _write_atomic(path: Path, data: bytes) -> None:
    """Swap in a whole file, so a reader never opens a half-written PDF or picture."""
    tmp = path.with_name(f"{path.name}.{os.getpid()}-{threading.get_ident()}.tmp")
    try:
        tmp.write_bytes(data)
        for attempt in range(6):
            try:
                os.replace(tmp, path)
                return
            except PermissionError:
                # Windows refuses the swap while another request has the file open.
                time.sleep(0.1 * (attempt + 1))
    except OSError:
        logger.debug("Atomic write failed for %s", path.name, exc_info=True)
    finally:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
    path.write_bytes(data)


def _write_meta(paper_id: str, meta: dict[str, Any]) -> None:
    ORIGINALS_DIR.mkdir(parents=True, exist_ok=True)
    _write_atomic(_meta_path(paper_id), json.dumps(meta).encode("utf-8"))


def _ensure_washed_original_from_raw(paper_id: str) -> Path | None:
    """If the washed view file is missing but ``.raw`` exists, rebuild it with soft wash."""
    safe = _safe_id(paper_id)
    raw = None
    for suffix in (".pdf", *_IMAGE_SUFFIXES.keys()):
        candidate = ORIGINALS_DIR / f"{safe}.raw{suffix}"
        if candidate.exists():
            raw = candidate
            break
    if raw is None:
        return None
    try:
        data = raw.read_bytes()
        is_pdf = raw.suffix.lower() == ".pdf" or data[:5] == b"%PDF-"
        washed_bytes, pages, kind = _washed_document_bytes(data, is_pdf=is_pdf)
        dest_suffix = ".pdf" if kind == "pdf" else ".png"
        dest = ORIGINALS_DIR / f"{safe}{dest_suffix}"
        _write_atomic(dest, washed_bytes)
        meta = _read_meta(paper_id)
        meta.update(
            {
                "kind": kind,
                "pages": pages,
                "watermark_washed": True,
                "file_name": meta.get("file_name") or raw.name.replace(".raw", ""),
            }
        )
        _write_meta(paper_id, meta)
        return dest
    except Exception:
        logger.exception("Could not rebuild washed original from raw for %s", safe)
        return None


def _original_file(paper_id: str) -> Path | None:
    """Washed original used for See original / crops (hatch stamps already removed when saved)."""
    safe = _safe_id(paper_id)
    for suffix in (".pdf", *_IMAGE_SUFFIXES.keys()):
        path = ORIGINALS_DIR / f"{safe}{suffix}"
        if path.exists():
            return path
    return _ensure_washed_original_from_raw(paper_id)


def _raw_original_file(paper_id: str) -> Path | None:
    """Unwashed upload kept for PDF text-layer page find. Falls back to the washed file."""
    safe = _safe_id(paper_id)
    for suffix in (".pdf", *_IMAGE_SUFFIXES.keys()):
        path = ORIGINALS_DIR / f"{safe}.raw{suffix}"
        if path.exists():
            return path
    return _original_file(paper_id)


def _clear_paper_files(paper_id: str, *, institute: bool = False) -> None:
    safe = _safe_id(paper_id)
    folder = _institute_dir() if institute else ORIGINALS_DIR
    folder.mkdir(parents=True, exist_ok=True)
    for suffix in (".pdf", *_IMAGE_SUFFIXES.keys()):
        (folder / f"{safe}{suffix}").unlink(missing_ok=True)
        (folder / f"{safe}.raw{suffix}").unlink(missing_ok=True)


def _washed_document_bytes(data: bytes, *, is_pdf: bool) -> tuple[bytes, int, str]:
    """Wash hatch watermarks from every page, then return (bytes, page_count, kind).

    PDFs stay PDFs (image pages at crop DPI, same point size). Single images stay PNG.
    Future crops cut from this file so hatch stamps never reappear.
    """
    open_kw = {"stream": data, "filetype": "pdf"} if is_pdf else {"stream": data}
    with fitz.open(**open_kw) as src:
        pages = int(src.page_count or 0)
        if pages < 1:
            raise ValueError("That file has no pages.")
        if is_pdf:
            from official_pyq_pdf_watermark import remove_tagged_watermarks

            remove_tagged_watermarks(src)
        if not is_pdf and pages == 1:
            pix = src[0].get_pixmap(alpha=False)
            if pix.n > 3:
                pix = fitz.Pixmap(fitz.csRGB, pix)
            return _pixmap_png_washed(pix), 1, "image"
        out = fitz.open()
        try:
            scale = _CROP_DPI / 72.0
            for index in range(pages):
                page = src[index]
                rect = page.rect
                pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
                if pix.n > 3:
                    pix = fitz.Pixmap(fitz.csRGB, pix)
                try:
                    _lighten_crop_watermark(pix)
                except Exception:
                    logger.debug("Page watermark wash skipped", exc_info=True)
                # Leave room for the pictures the upload is cutting right now.
                time.sleep(0.02)
                new_page = out.new_page(width=rect.width, height=rect.height)
                new_page.insert_image(new_page.rect, stream=pix.tobytes("png"))
            return out.tobytes(deflate=True, garbage=3), pages, "pdf"
        finally:
            out.close()


def save_original(
    paper_id: str,
    filename: str,
    data: bytes,
    *,
    wash: bool = True,
    parts: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Store the original paper for See original / crops.

    Writes the upload immediately so Attach does not hang on watermark wash.
    When ``wash`` is True (default, tests / sync callers), hatch stamps are removed
    before return. The API uses ``wash=False`` and finishes wash in the background.

    The raw upload is kept as ``{id}.raw.*`` so PDF text-layer page find still works;
    the view file used for cropping is washed when wash completes.
    """
    suffix = Path(filename or "").suffix.lower()
    is_pdf = suffix == ".pdf" or data[:5] == b"%PDF-"
    if is_pdf:
        suffix = ".pdf"
    elif suffix not in _IMAGE_SUFFIXES:
        raise ValueError("Use the original PDF or a page image (PNG / JPG / WEBP).")
    if not data:
        raise ValueError("The file is empty.")
    pages = 1
    if is_pdf:
        try:
            with fitz.open(stream=data, filetype="pdf") as doc:
                pages = doc.page_count
        except Exception as exc:  # noqa: BLE001 - surface a plain message
            raise ValueError("That PDF could not be opened.") from exc
    ORIGINALS_DIR.mkdir(parents=True, exist_ok=True)
    safe = _safe_id(paper_id)
    _clear_paper_files(paper_id)
    raw_dest = ORIGINALS_DIR / f"{safe}.raw{suffix}"
    _write_atomic(raw_dest, data)
    # Available immediately (as-is). Wash may replace this view file next.
    _write_atomic(ORIGINALS_DIR / f"{safe}{suffix}", data)
    kind = "pdf" if is_pdf else "image"
    _write_meta(
        paper_id,
        {
            "file_name": filename,
            "kind": kind,
            "pages": pages,
            "watermark_washed": False,
            **({"parts": parts, "source_sha256": hashlib.sha256(data).hexdigest()} if parts else {}),
        },
    )
    if wash:
        return wash_stored_original(paper_id)
    return original_status(paper_id)


def save_original_parts(
    paper_id: str, files: list[tuple[str, bytes]], picture_ids: list[list[str]] | None = None
) -> dict[str, Any]:
    """Store every subject PDF of one paper as a single original, remembering each part's pages."""
    if not 2 <= len(files) <= 6:
        raise ValueError("Choose between 2 and 6 PDF parts.")
    if picture_ids is not None and len(picture_ids) != len(files):
        raise ValueError("The picture list does not match the uploaded PDF parts.")
    parts: list[dict[str, Any]] = []
    with fitz.open() as combined:
        for index, (filename, data) in enumerate(files):
            if not data or data[:5] != b"%PDF-":
                raise ValueError(f"{filename or 'This part'} is not a PDF.")
            try:
                with fitz.open(stream=data, filetype="pdf") as doc:
                    if doc.page_count < 1:
                        raise ValueError("empty")
                    offset = combined.page_count
                    combined.insert_pdf(doc)
                    count = doc.page_count
            except Exception as exc:  # noqa: BLE001
                raise ValueError(f"{filename or 'This part'} could not be opened as a PDF.") from exc
            ids = picture_ids[index] if picture_ids is not None else []
            parts.append(
                {
                    "file_name": filename,
                    "offset": offset,
                    "pages": count,
                    "picture_ids": [str(i).lower() for i in ids if re.fullmatch(r"[A-Za-z0-9-]+", str(i))],
                }
            )
        data = combined.tobytes(deflate=True)
    if len(data) > 60 * 1024 * 1024:
        raise ValueError("The combined PDF is over 60 MB.")
    name = " + ".join(Path(filename or "part.pdf").stem for filename, _ in files)[:180] + ".pdf"
    return save_original(paper_id, name, data, wash=False, parts=parts)


def _mapped_mathpix_page(parts: list[dict[str, Any]], picture_id: str, page: int) -> int | None:
    """Page in the combined original for a Mathpix picture of one separately read subject PDF."""
    if not parts:
        return page
    for part in parts:
        if picture_id in (part.get("picture_ids") or []):
            if not 1 <= page <= int(part.get("pages") or 0):
                return None
            return int(part.get("offset") or 0) + page
    # An unknown document must not be cut from another subject's page.
    return None


_ORIGINAL_WASH_LOCK = threading.Lock()


def unwashed_original_ids() -> list[str]:
    """Paper ids whose raw upload is stored but the hatch wash never finished."""
    found: list[str] = []
    if not ORIGINALS_DIR.exists():
        return found
    for meta_path in sorted(ORIGINALS_DIR.glob("*.meta.json")):
        paper_id = meta_path.name[: -len(".meta.json")]
        try:
            meta = _read_meta(paper_id)
        except Exception:
            continue
        if meta.get("watermark_washed"):
            continue
        safe = _safe_id(paper_id)
        has_raw = any((ORIGINALS_DIR / f"{safe}.raw{suffix}").exists() for suffix in (".pdf", *_IMAGE_SUFFIXES.keys()))
        if has_raw:
            found.append(paper_id)
    return found


def wash_stored_original(paper_id: str, *, only_unfinished: bool = False) -> dict[str, Any]:
    """Replace the view file with a hatch-washed copy from the raw upload when possible."""
    with _ORIGINAL_WASH_LOCK:
        if only_unfinished and _read_meta(paper_id).get("watermark_washed"):
            return original_status(paper_id)
        return _wash_stored_original_locked(paper_id)


def _wash_stored_original_locked(paper_id: str) -> dict[str, Any]:
    """Wash one stored original. Caller holds ``_ORIGINAL_WASH_LOCK``."""
    safe = _safe_id(paper_id)
    true_raw = None
    for suffix in (".pdf", *_IMAGE_SUFFIXES.keys()):
        candidate = ORIGINALS_DIR / f"{safe}.raw{suffix}"
        if candidate.exists():
            true_raw = candidate
            break
    if true_raw is None:
        return original_status(paper_id)
    data = true_raw.read_bytes()
    is_pdf = true_raw.suffix.lower() == ".pdf" or data[:5] == b"%PDF-"
    meta = _read_meta(paper_id)
    try:
        washed_bytes, pages, kind = _washed_document_bytes(data, is_pdf=is_pdf)
        # A newer upload replaced the original while this wash was running.
        if true_raw.exists() and true_raw.read_bytes() != data:
            return original_status(paper_id)
        if not true_raw.exists():
            return original_status(paper_id)
        meta = _read_meta(paper_id)
        dest_suffix = ".pdf" if kind == "pdf" else ".png"
        for suffix in (".pdf", *_IMAGE_SUFFIXES.keys()):
            if suffix != dest_suffix:
                (ORIGINALS_DIR / f"{safe}{suffix}").unlink(missing_ok=True)
        _write_atomic(ORIGINALS_DIR / f"{safe}{dest_suffix}", washed_bytes)
        meta.update({"kind": kind, "pages": pages, "watermark_washed": True})
        _write_meta(paper_id, meta)
    except Exception:
        logger.exception("Original watermark wash failed; keeping as-is for %s", safe)
        meta["watermark_washed"] = False
        _write_meta(paper_id, meta)
    return original_status(paper_id)


def original_status(paper_id: str) -> dict[str, Any]:
    path = _original_file(paper_id)
    meta = _read_meta(paper_id)
    if path is None:
        return {"available": False, "message": ORIGINAL_MISSING_MESSAGE, "gemini_key": gemini_key_present()}
    return {
        "available": True,
        "kind": meta.get("kind") or ("pdf" if path.suffix == ".pdf" else "image"),
        "pages": int(meta.get("pages") or 1),
        "file_name": meta.get("file_name") or path.name,
        "original_count": meta.get("page_map", {}).get("total_questions"),
        "watermark_washed": bool(meta.get("watermark_washed")),
        "gemini_key": gemini_key_present(),
        "parts": meta.get("parts") or [],
    }


INSTITUTE_MISSING_MESSAGE = "Institute solutions PDF not available for this paper"


def _institute_dir() -> Path:
    return ORIGINALS_DIR / "institute"


def _institute_file(paper_id: str) -> Path | None:
    """Washed institute PDF used for figure crops."""
    path = _institute_dir() / f"{_safe_id(paper_id)}.pdf"
    return path if path.exists() else None


def _raw_institute_file(paper_id: str) -> Path | None:
    """Unwashed institute upload for text extract. Falls back to the washed file."""
    path = _institute_dir() / f"{_safe_id(paper_id)}.raw.pdf"
    if path.exists():
        return path
    return _institute_file(paper_id)


def _institute_meta_path(paper_id: str) -> Path:
    return _institute_dir() / f"{_safe_id(paper_id)}.meta.json"


def _read_institute_meta(paper_id: str) -> dict[str, Any]:
    try:
        data = json.loads(_institute_meta_path(paper_id).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _write_institute_meta(paper_id: str, meta: dict[str, Any]) -> None:
    _institute_dir().mkdir(parents=True, exist_ok=True)
    _institute_meta_path(paper_id).write_text(json.dumps(meta), encoding="utf-8")


def save_institute(paper_id: str, filename: str, institute: str, data: bytes) -> dict[str, Any]:
    """A coaching institute's solutions PDF, kept beside the original as a second reference.

    Hatch watermarks are washed on save so solution figure crops stay clean; the raw PDF is
    kept as ``{id}.raw.pdf`` for text extract / answer matching.
    """
    name = re.sub(r"\s+", " ", str(institute or "")).strip()[:80]
    if not name:
        raise ValueError("Type the institute name (for example Allen or Resonance).")
    if not data:
        raise ValueError("The file is empty.")
    if Path(filename or "").suffix.lower() != ".pdf" and data[:5] != b"%PDF-":
        raise ValueError("Use the institute's solutions PDF.")
    try:
        with fitz.open(stream=data, filetype="pdf") as doc:
            pages = doc.page_count
    except Exception as exc:  # noqa: BLE001 - surface a plain message
        raise ValueError("That PDF could not be opened.") from exc
    _institute_dir().mkdir(parents=True, exist_ok=True)
    safe = _safe_id(paper_id)
    _clear_paper_files(paper_id, institute=True)
    (_institute_dir() / f"{safe}.raw.pdf").write_bytes(data)
    washed = False
    try:
        washed_bytes, pages, _kind = _washed_document_bytes(data, is_pdf=True)
        (_institute_dir() / f"{safe}.pdf").write_bytes(washed_bytes)
        washed = True
    except Exception:
        logger.exception("Institute watermark wash failed; storing the upload as-is for %s", safe)
        (_institute_dir() / f"{safe}.pdf").write_bytes(data)
    _write_institute_meta(
        paper_id,
        {"file_name": filename, "institute": name, "pages": pages, "watermark_washed": washed},
    )
    return institute_status(paper_id)


def institute_status(paper_id: str) -> dict[str, Any]:
    if _institute_file(paper_id) is None:
        return {"available": False, "message": INSTITUTE_MISSING_MESSAGE}
    meta = _read_institute_meta(paper_id)
    return {
        "available": True,
        "institute": meta.get("institute") or "",
        "file_name": meta.get("file_name") or "",
        "pages": int(meta.get("pages") or 1),
        "watermark_washed": bool(meta.get("watermark_washed")),
    }


def original_pdf_text(paper_id: str, *, max_pages: int = 120) -> dict[str, Any]:
    """Plain text of the stored original PDF (prefer raw upload). Used to heal missed FIITJEE questions."""
    path = _raw_original_file(paper_id)
    if path is None:
        raise OriginalMissingError(ORIGINAL_MISSING_MESSAGE)
    try:
        with fitz.open(path) as doc:
            limit = min(int(doc.page_count or 0), max(1, int(max_pages or 120)))
            parts = [(doc[i].get_text("text") or "").strip() for i in range(limit)]
            pages = int(doc.page_count or 0)
    except Exception as exc:  # noqa: BLE001
        raise ValueError("That original PDF could not be read.") from exc
    text = "\n\n".join(p for p in parts if p).strip()
    meta = _read_meta(paper_id)
    return {
        "text": text,
        "pages": pages,
        "chars": len(text),
        "file_name": meta.get("file_name") or path.name,
        "watermark_washed": bool(meta.get("watermark_washed")),
    }


def institute_pdf_text(paper_id: str, *, max_pages: int = 120) -> dict[str, Any]:
    """Plain text of the stored institute solutions PDF (PyMuPDF). Browser PDF.js often misses FIITJEE pages."""
    path = _raw_institute_file(paper_id)
    if path is None:
        raise OriginalMissingError(INSTITUTE_MISSING_MESSAGE)
    try:
        with fitz.open(path) as doc:
            limit = min(int(doc.page_count or 0), max(1, int(max_pages or 120)))
            parts = [(doc[i].get_text("text") or "").strip() for i in range(limit)]
            pages = int(doc.page_count or 0)
    except Exception as exc:  # noqa: BLE001
        raise ValueError("That institute PDF could not be read.") from exc
    text = "\n\n".join(p for p in parts if p).strip()
    meta = _read_institute_meta(paper_id)
    return {
        "text": text,
        "pages": pages,
        "chars": len(text),
        "institute": meta.get("institute") or "",
        "file_name": meta.get("file_name") or "",
    }


def institute_pdf_bytes(paper_id: str) -> tuple[bytes, str]:
    """Raw stored institute PDF and a safe download name."""
    path = _institute_file(paper_id)
    if path is None:
        raise OriginalMissingError(INSTITUTE_MISSING_MESSAGE)
    meta = _read_institute_meta(paper_id)
    name = str(meta.get("file_name") or f"{_safe_id(paper_id)}-institute.pdf")
    if not name.lower().endswith(".pdf"):
        name = f"{name}.pdf"
    return path.read_bytes(), name


def original_pdf_bytes(paper_id: str) -> tuple[bytes, str]:
    """Raw stored original paper PDF (prefer unwashed upload) for a Mathpix re-read."""
    path = _raw_original_file(paper_id) or _original_file(paper_id)
    if path is None:
        raise OriginalMissingError(ORIGINAL_MISSING_MESSAGE)
    if path.suffix.lower() != ".pdf" and not path.name.lower().endswith(".pdf"):
        # Single page images are not useful for a full-paper Mathpix re-read.
        raise ValueError("The stored original is an image, not a PDF. Attach the full paper PDF first.")
    meta = _read_meta(paper_id)
    name = str(meta.get("file_name") or f"{_safe_id(paper_id)}-original.pdf")
    if not name.lower().endswith(".pdf"):
        name = f"{name}.pdf"
    return path.read_bytes(), name


def _institute_picture_ids(paper_id: str) -> set[str]:
    ids = _read_institute_meta(paper_id).get("picture_ids")
    return {str(i) for i in ids} if isinstance(ids, list) else set()


def _prose_words(text: str) -> list[str]:
    plain = re.sub(r"\\includegraphics(?:\[[^\]]*\])?\{[^}]*\}|!\[[^\]]*\]\([^)]*\)|<smiles>.*?</smiles>|https?://\S+", " ", str(text or ""), flags=re.S)
    plain = re.sub(r"\$[^$]*\$", " ", plain)
    plain = re.sub(r"\\[a-zA-Z]+", " ", plain)
    plain = re.sub(r"[^A-Za-z0-9 ]+", " ", plain)
    return [w.lower() for w in plain.split() if len(w) > 3]


def _with_next_page(page: int, page_count: int) -> list[int]:
    return [page, page + 1] if page < page_count else [page]


def _nth_start_page(starts: list[int], occurrence: int, same_number_count: int) -> int:
    """Page of the n-th question with this printed number (restart numbering: one per subject).
    0 when the paper does not show exactly as many starts as there are cards with this number."""
    if same_number_count < 1 or occurrence >= len(starts):
        return 0
    # Continuous papers (one card per number): take the occurrence-th real start even when
    # a false header match left an extra page in the list.
    if same_number_count == 1:
        return starts[occurrence] if occurrence < len(starts) else 0
    if len(starts) != same_number_count:
        return 0
    return starts[occurrence]


def _marker_pages_for_number(doc: fitz.Document, number: int) -> list[int]:
    """Pages where printed question ``number`` starts. Prefers FIITJEE ``*N.`` / ``Q.N`` over bare ``N.``;
    skips instruction lines like ``1. The test is of 3 hours``.
    """
    strong: list[int] = []
    weak: list[int] = []
    for index in range(doc.page_count):
        text = doc[index].get_text("text") or ""
        if len(text.strip()) < 40:
            continue
        for match in _FIITJEE_QUESTION_START_RE.finditer(text):
            n = int(match.group("qnum") or match.group("num") or 0)
            if n != number:
                continue
            line_end = text.find("\n", match.start())
            line = text[match.start() : line_end if line_end >= 0 else match.start() + 120]
            if _INSTRUCTION_QUESTIONISH_RE.match(line):
                continue
            page = index + 1
            if match.group("star") or match.group("qnum"):
                if page not in strong:
                    strong.append(page)
            elif page not in weak and page not in strong:
                weak.append(page)
    return strong or weak


def _text_layer_pages(
    doc: fitz.Document,
    number: int,
    card_text: str,
    occurrence: int = 0,
    same_number_count: int = 1,
    loose: bool = False,
) -> list[int]:
    """1-based pages that hold this question, from the PDF text layer. [] if unsure.
    A short card ("The value of x is ____.") matches almost any page, so word overlap
    only counts with enough words; otherwise the n-th printed number is used."""
    words = set(_prose_words(card_text)[:40])
    enough_words = len(words) >= _MIN_MATCH_WORDS
    marker_pages = _marker_pages_for_number(doc, number)
    marker_set = set(marker_pages)
    best_page, best_score = 0, 0.0
    for index in range(doc.page_count):
        text = doc[index].get_text("text") or ""
        if len(text.strip()) < 40:
            continue
        has_marker = (index + 1) in marker_set
        if not enough_words:
            continue
        page_words = set(_prose_words(text))
        overlap = len(words & page_words) / len(words)
        score = overlap * 10 + (4 if has_marker else 0)
        if score > best_score:
            best_page, best_score = index + 1, score
    if best_page and best_score >= (3 if loose else 5):
        return _with_next_page(best_page, doc.page_count)
    nth = _nth_start_page(marker_pages, occurrence, same_number_count)
    return _with_next_page(nth, doc.page_count) if nth else []


def _page_map_pages(
    mapped: dict[str, Any], number: int, occurrence: int, same_number_count: int, page_count: int
) -> list[int]:
    starts = sorted(int(p) for p in (mapped.get("by_number") or {}).get(str(number), []))
    if not starts:
        return []
    first = _nth_start_page(starts, occurrence, same_number_count)
    if not first:
        if same_number_count > 1:
            return []
        first = starts[0]
    return _with_next_page(first, page_count)


def _page_map_sync(path: Path) -> dict[str, Any]:
    data = path.read_bytes()
    if len(data) > _MAX_INLINE_PDF_BYTES:
        raise ValueError("The original PDF is too large to map pages (over 18 MB).")
    response = _generate(
        model=COMPARE_MODEL,
        contents=[
            types.Part.from_bytes(data=data, mime_type="application/pdf"),
            (
                "This is an official exam question paper. For every page, list the printed "
                "question numbers that START on that page (ignore instructions, answer keys and "
                "headers). Also give total_questions = how many numbered questions the paper has. "
                "Pages are 1-based. Return JSON only."
            ),
        ],
        config=types.GenerateContentConfig(
            max_output_tokens=_MAX_OUTPUT_TOKENS,
            response_mime_type="application/json",
            response_schema=PageMap,
            thinking_config=types.ThinkingConfig(thinking_budget=0, include_thoughts=False),
            http_options=types.HttpOptions(timeout=_PAGE_MAP_TIMEOUT_MS),
        ),
    )
    parsed = _parse_model_json(_response_text(response), PageMap)
    assert isinstance(parsed, PageMap)
    by_number: dict[str, list[int]] = {}
    for entry in parsed.pages:
        for num in entry.question_numbers:
            by_number.setdefault(str(int(num)), []).append(int(entry.page))
    return {"total_questions": int(parsed.total_questions or 0), "by_number": by_number}


async def page_map(paper_id: str) -> dict[str, Any]:
    path = _original_file(paper_id)
    if path is None:
        raise OriginalMissingError(ORIGINAL_MISSING_MESSAGE)
    meta = _read_meta(paper_id)
    cached = meta.get("page_map")
    if isinstance(cached, dict) and cached.get("by_number"):
        return cached
    if path.suffix != ".pdf":
        mapped = {"total_questions": 0, "by_number": {}}
    else:
        mapped = await asyncio.to_thread(_page_map_sync, path)
    meta["page_map"] = mapped
    _write_meta(paper_id, meta)
    return mapped


def _render_pages(path: Path, pages: list[int], *, wash: bool = True) -> list[tuple[bytes, str]]:
    """Page pictures for See original / Compare.

    Optional hatch wash for older unwashed uploads. Prefer ``wash=False`` when the stored
    file was already washed on save — a second pass used to bleach chemistry option drawings.
    """
    out: list[tuple[bytes, str]] = []
    with fitz.open(str(path)) as doc:
        scale = _RENDER_DPI / 72.0
        for page_no in pages:
            if 1 <= page_no <= doc.page_count:
                pix = doc[page_no - 1].get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
                if pix.n > 3:
                    pix = fitz.Pixmap(fitz.csRGB, pix)
                if wash:
                    try:
                        _lighten_crop_watermark(pix)
                    except Exception:
                        logger.debug("Page render watermark wash skipped", exc_info=True)
                out.append((pix.tobytes("jpeg", jpg_quality=88), "image/jpeg"))
    return out


async def _pages_for_question(
    path: Path, paper_id: str, number: int, card_text: str, occurrence: int = 0, same_number_count: int = 1
) -> list[int]:
    with fitz.open(str(path)) as doc:
        page_count = doc.page_count
        pages = _text_layer_pages(doc, number, card_text, occurrence, same_number_count)
    if pages:
        return pages
    try:
        mapped = await page_map(paper_id)
    except ValueError as exc:
        logger.warning("Page map failed (%s); using the closest text-layer page", exc)
        with fitz.open(str(path)) as doc:
            return _text_layer_pages(doc, number, card_text, occurrence, same_number_count, loose=True)
    return _page_map_pages(mapped, number, occurrence, same_number_count, page_count)


def locate_question_local(
    paper_id: str, number: int, card_text: str, occurrence: int = 0, same_number_count: int = 1
) -> dict[str, Any]:
    """Pages for "Show original page": PDF text layer, else a page map already saved. No Gemini."""
    view = _original_file(paper_id)
    if view is None:
        return {"available": False, "message": ORIGINAL_MISSING_MESSAGE, "pages": [], "page_count": 0}
    path = _raw_original_file(paper_id) or view
    if path.suffix != ".pdf":
        return {"available": True, "kind": "image", "pages": [1], "page_count": 1, "found_by": "image"}
    with fitz.open(str(path)) as doc:
        page_count = doc.page_count
        pages = _text_layer_pages(doc, number, card_text, occurrence, same_number_count) if number > 0 else []
    found_by = "text_layer" if pages else ""
    if not pages:
        cached = _read_meta(paper_id).get("page_map") or {}
        pages = _page_map_pages(cached, number, occurrence, same_number_count, page_count)
        if pages:
            found_by = "saved_page_map"
    return {
        "available": True,
        "kind": "pdf",
        "pages": pages,
        "page_count": page_count,
        "found_by": found_by or "not_found",
    }


_PAGE_RENDER_LOCK = threading.RLock()
_PAGE_RENDER_CACHE: dict[tuple, tuple[bytes, str]] = {}
_PAGE_RENDER_CACHE_BYTES = 32 * 1024 * 1024


def render_original_page(paper_id: str, page: int) -> tuple[bytes, str]:
    """One original page as a picture, drawn locally with PyMuPDF (or the stored image)."""
    path = _original_file(paper_id)
    if path is None:
        raise OriginalMissingError(ORIGINAL_MISSING_MESSAGE)
    if path.suffix != ".pdf":
        raw = path.read_bytes()
        try:
            return _picture_png(raw), "image/png"
        except Exception:
            return raw, _IMAGE_SUFFIXES[path.suffix]
    # Draw one requested page at a time and reuse recent pages; drawing is memory-heavy.
    with _PAGE_RENDER_LOCK:
        stat = path.stat()
        key = (str(path), stat.st_mtime_ns, stat.st_size, page)
        cached = _PAGE_RENDER_CACHE.pop(key, None)
        if cached is not None:
            _PAGE_RENDER_CACHE[key] = cached
            return cached
        with fitz.open(str(path)) as doc:
            if not 1 <= page <= doc.page_count:
                raise ValueError(f"Page {page} is not in the original paper (1-{doc.page_count}).")
        # Washed view files are already clean. Washing again held the page lock for ~45s.
        wash = not bool(_read_meta(paper_id).get("watermark_washed"))
        result = _render_pages(path, [page], wash=wash)[0]
        if len(result[0]) <= _PAGE_RENDER_CACHE_BYTES:
            while _PAGE_RENDER_CACHE and (
                sum(len(item[0]) for item in _PAGE_RENDER_CACHE.values()) + len(result[0])
                > _PAGE_RENDER_CACHE_BYTES
            ):
                _PAGE_RENDER_CACHE.pop(next(iter(_PAGE_RENDER_CACHE)))
            _PAGE_RENDER_CACHE[key] = result
        return result


def _reading_order_words(doc: fitz.Document) -> list[tuple[int, float, float, str]]:
    """(page, x0, y0, word) for every word, in reading order (two-column pages: left column first)."""
    out: list[tuple[int, float, float, str]] = []
    for index in range(doc.page_count):
        page = doc[index]
        width = page.rect.width or 1.0
        words = page.get_text("words") or []
        two_column = any(
            _QUESTION_MARKER_RE.match(w[4]) and 0.5 * width <= w[0] < 0.8 * width for w in words
        )
        keyed = []
        for w in words:
            column = 1 if two_column and w[0] >= 0.5 * width else 0
            keyed.append(((column, round(w[1], 1), w[0]), (index + 1, float(w[0]), float(w[1]), str(w[4]))))
        keyed.sort(key=lambda item: item[0])
        out.extend(word for _, word in keyed)
    return out


def _is_question_marker(word: tuple[int, float, float, str], page_width: float) -> int:
    text = str(word[3] or "")
    match = _QUESTION_MARKER_RE.match(text)
    if not match:
        # FIITJEE: "*87." / "87." as a single PDF word.
        alt = re.match(r"^\*{0,2}(\d{1,3})\.?$", text)
        if not alt:
            return 0
        match = alt
    x = word[1] / (page_width or 1.0)
    return int(match.group(1)) if x < 0.3 or 0.5 <= x < 0.8 else 0


def _labels_layout(labels: list[tuple[int, float, float]]) -> str:
    """'row' (A B C D across), 'grid' (A B / C D), or 'list' (one under another), from label positions."""
    a, b, c, d = labels

    def same_line(u: tuple[int, float, float], v: tuple[int, float, float]) -> bool:
        return u[0] == v[0] and abs(u[2] - v[2]) <= _LAYOUT_Y_TOLERANCE

    def same_column(u: tuple[int, float, float], v: tuple[int, float, float]) -> bool:
        return abs(u[1] - v[1]) <= _LAYOUT_X_TOLERANCE

    if same_line(a, b) and same_line(b, c) and same_line(c, d):
        return "row"
    if same_line(a, b) and same_line(c, d) and same_column(a, c) and same_column(b, d) and not same_column(a, b):
        return "grid"
    return "list"


def option_layouts(paper_id: str) -> dict[str, Any]:
    """How the original paper lays out each question's options (A)-(D). Local PDF text layer only; no Gemini.
    Questions are keyed by printed number and its n-th appearance (numbering restarts per subject)."""
    path = _raw_original_file(paper_id)
    if path is None or path.suffix != ".pdf":
        return {"available": False, "questions": [], "counts": {}}
    meta = _read_meta(paper_id)
    cached = meta.get("option_layout") or {}
    if cached.get("revision") == _LAYOUT_REVISION:
        return {"available": True, **{k: cached[k] for k in ("questions", "counts")}}
    with fitz.open(str(path)) as doc:
        widths = [doc[i].rect.width for i in range(doc.page_count)]
        words = _reading_order_words(doc)
    pages_at_spot: dict[tuple[str, int, int], set[int]] = {}
    for page, x, y, text in words:
        pages_at_spot.setdefault((text, round(x), round(y)), set()).add(page)
    page_chrome = {spot for spot, pages in pages_at_spot.items() if len(pages) >= 3}
    starts = [(i, n) for i, w in enumerate(words) if (n := _is_question_marker(w, widths[w[0] - 1]))]
    questions: list[dict[str, Any]] = []
    counts: dict[str, int] = {}
    for k, (start, number) in enumerate(starts):
        end = starts[k + 1][0] if k + 1 < len(starts) else len(words)
        first: dict[str, tuple[int, float, float]] = {}
        for page, x, y, text in words[start + 1 : end]:
            label = _OPTION_WORD_RE.match(text)
            if label and label.group(1) not in first and (text, round(x), round(y)) not in page_chrome:
                first[label.group(1)] = (page, x, y)
        found = [first[letter] for letter in "ABCD" if letter in first]
        occurrence = counts.get(str(number), 0)
        counts[str(number)] = occurrence + 1
        questions.append(
            {
                "number": number,
                "occurrence": occurrence,
                "page": words[start][0],
                "layout": _labels_layout(found) if len(found) == 4 else "",
            }
        )
    meta["option_layout"] = {"revision": _LAYOUT_REVISION, "questions": questions, "counts": counts}
    _write_meta(paper_id, meta)
    return {"available": True, "questions": questions, "counts": counts}


def _crop_box(box: dict[str, Any]) -> tuple[float, float, float, float]:
    try:
        x0, y0, x1, y1 = (float(box[k]) for k in ("x0", "y0", "x1", "y1"))
    except (KeyError, TypeError, ValueError) as exc:
        raise ValueError("Crop box needs x0, y0, x1, y1 between 0 and 1.") from exc
    x0, x1 = sorted((max(0.0, min(1.0, x0)), max(0.0, min(1.0, x1))))
    y0, y1 = sorted((max(0.0, min(1.0, y0)), max(0.0, min(1.0, y1))))
    if x1 - x0 < _MIN_CROP_FRACTION or y1 - y0 < _MIN_CROP_FRACTION:
        raise ValueError("The box is too small. Drag a bigger box around the drawing.")
    return x0, y0, x1, y1


# Auto-crop refinement: every machine box is re-fitted to the drawing's own ink.
# Ink pieces closer than _REFINE_JOIN_PT count as one piece (bond + atom label);
# neighbour text / option letters / the next question sit further away.
_REFINE_DPI = 144
_REFINE_INK_LEVEL = 200
_REFINE_SPECK_PX = 5
_REFINE_JOIN_PT = 3.0
_REFINE_PAD_PT = 4.0
_REFINE_REACH_MIN_PT = 18.0
_REFINE_REACH_MAX_PT = 72.0
_REFINE_REACH_SHARE = 0.8
_REFINE_KEEP_FRAC = 0.75
_REFINE_PART_FRAC = 0.25
_REFINE_PART_SHARE = 0.2
_REFINE_LINE_GAP_PT = 3.5
_REFINE_TEXT_LINE_PT = 13.0
_REFINE_TEXT_MIN_GLYPHS = 6
# Stem / next-question lines run across the crop; reagent lines over a scheme arrow do not.
_REFINE_TEXT_MIN_WIDTH = 0.8
# Prose lines cover most of their span (small word gaps); label rows such as (i) (ii) (iii) do not.
_REFINE_TEXT_MIN_COVER = 0.6
# Prose mixes x-height and tall letters; ground hatching and dotted rows are uniform.
_REFINE_TEXT_HEIGHT_MIX = 1.25
# Pages under a grey hatch stamp: only dark ink (and its anti-aliased rim) counts.
_REFINE_DARK_LEVEL = 160
_REFINE_MID_LEVEL = 215
_REFINE_STAMP_SHARE = 1.5
_REFINE_CORE_MIN_PT = 18.0
_REFINE_RULE_PT = 2.5


def _refine_reach(size_pt: float) -> float:
    return min(_REFINE_REACH_MAX_PT, max(_REFINE_REACH_MIN_PT, _REFINE_REACH_SHARE * size_pt))


def _label_mask(mask: Any) -> Any:
    """8-connected component labels (0 = background) of a 2-D bool array, via row runs + union-find."""
    import numpy as np

    rows, cols = mask.shape
    labels = np.zeros((rows, cols), dtype=np.int32)
    parent: list[int] = []

    def find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    runs: list[tuple[int, int, int]] = []
    prev: list[tuple[int, int, int]] = []
    for y in range(rows):
        row = mask[y]
        if not row.any():
            prev = []
            continue
        edges = np.diff(np.concatenate(([0], row.astype(np.int8), [0])))
        starts = np.flatnonzero(edges == 1).tolist()
        ends = np.flatnonzero(edges == -1).tolist()
        cur: list[tuple[int, int, int]] = []
        j = 0
        for s, e in zip(starts, ends):
            idx = len(parent)
            parent.append(idx)
            while j < len(prev) and prev[j][1] < s:
                j += 1
            k = j
            while k < len(prev) and prev[k][0] <= e:
                a, b = find(idx), find(prev[k][2])
                if a != b:
                    parent[max(a, b)] = min(a, b)
                k += 1
            cur.append((s, e, idx))
            runs.append((y, s, e))
        prev = cur
    roots: dict[int, int] = {}
    for idx, (y, s, e) in enumerate(runs):
        root = find(idx)
        lab = roots.setdefault(root, len(roots) + 1)
        labels[y, s:e] = lab
    return labels


def _dilate_mask(mask: Any, radius: int) -> Any:
    out = mask.copy()
    for d in range(1, radius + 1):
        out[:, d:] |= mask[:, :-d]
        out[:, :-d] |= mask[:, d:]
    wide = out.copy()
    for d in range(1, radius + 1):
        out[d:, :] |= wide[:-d, :]
        out[:-d, :] |= wide[d:, :]
    return out


def _ink_pieces(ink: Any, join_px: int) -> tuple[Any, Any]:
    """(piece labels, glyph labels) per ink pixel; pieces join ink closer than join_px, specks are 0."""
    import numpy as np

    raw = _label_mask(ink)
    if raw.max() == 0:
        return raw, raw
    sizes = np.bincount(raw.ravel())
    keep = sizes >= _REFINE_SPECK_PX
    keep[0] = False
    solid = keep[raw]
    if not solid.any():
        empty = np.zeros_like(raw)
        return empty, empty
    joined = _label_mask(_dilate_mask(solid, max(1, join_px // 2)))
    return np.where(solid, joined, 0).astype(np.int32), np.where(solid, raw, 0)


def _strip_rules(ink: Any, box: tuple[int, int, int, int], rule_px: float) -> Any:
    """Ink without thin straight lines that run past both opposite box edges (table borders, separators)."""
    import numpy as np

    bx0, by0, bx1, by1 = box

    def long_runs(mask: Any, lo: int, hi: int) -> Any:
        out = np.zeros_like(mask)
        for y in range(mask.shape[0]):
            row = mask[y]
            if not row[lo:hi].all():
                continue
            edges = np.diff(np.concatenate(([0], row.astype(np.int8), [0])))
            for s, e in zip(np.flatnonzero(edges == 1).tolist(), np.flatnonzero(edges == -1).tolist()):
                if s < lo and e > hi:
                    out[y, s:e] = True
        return out

    def thin(mark: Any) -> Any:
        keep = mark.copy()
        for x in np.flatnonzero(mark.any(axis=0)).tolist():
            col = mark[:, x]
            edges = np.diff(np.concatenate(([0], col.astype(np.int8), [0])))
            for s, e in zip(np.flatnonzero(edges == 1).tolist(), np.flatnonzero(edges == -1).tolist()):
                if e - s > rule_px:
                    keep[s:e, x] = False
        return keep

    horizontal = thin(long_runs(ink, bx0, bx1))
    vertical = thin(long_runs(ink.T, by0, by1)).T
    return ink & ~(horizontal | vertical)


def refine_ink_box(
    ink: Any,
    box: tuple[int, int, int, int],
    *,
    px_per_pt: float = _REFINE_DPI / 72.0,
    grow: str = "lrtb",
) -> tuple[int, int, int, int] | None:
    """Fit a crop box (pixels, end-exclusive) to the drawing it holds.

    Keeps the main ink piece and pieces that sit mostly inside the box, grows sides
    (listed in ``grow``) where those pieces run past the edge, drops slivers of
    neighbouring pieces, peels a separate printed text line glued on the top/bottom,
    then pads uniformly without touching outside ink. None when the box holds no ink.
    """
    import numpy as np

    rows, cols = ink.shape
    bx0 = max(0, min(cols - 1, int(box[0])))
    by0 = max(0, min(rows - 1, int(box[1])))
    bx1 = max(bx0 + 1, min(cols, int(box[2])))
    by1 = max(by0 + 1, min(rows, int(box[3])))
    ppt = max(float(px_per_pt), 0.1)
    rule_px = _REFINE_RULE_PT * ppt
    body = _strip_rules(ink, (bx0, by0, bx1, by1), rule_px)
    labels, glyphs = _ink_pieces(body, max(2, int(round(_REFINE_JOIN_PT * ppt))))
    ys, xs = np.nonzero(labels)
    if ys.size == 0:
        return None
    lab = labels[ys, xs]
    glyph = glyphs[ys, xs]
    n = int(lab.max()) + 1
    total = np.bincount(lab, minlength=n)
    inside_px = (xs >= bx0) & (xs < bx1) & (ys >= by0) & (ys < by1)
    inside = np.bincount(lab[inside_px], minlength=n)
    if not inside[1:].any():
        return None
    big = max(rows, cols) + 1
    min_x = np.full(n, big)
    min_y = np.full(n, big)
    max_x = np.full(n, -1)
    max_y = np.full(n, -1)
    np.minimum.at(min_x, lab, xs)
    np.minimum.at(min_y, lab, ys)
    np.maximum.at(max_x, lab, xs)
    np.maximum.at(max_y, lab, ys)
    width = max_x - min_x + 1
    height = max_y - min_y + 1
    frac = inside / np.maximum(total, 1)
    rule = ((height <= rule_px) & (width > 2 * (bx1 - bx0))) | ((width <= rule_px) & (height > 2 * (by1 - by0)))
    candidate = (inside > 0) & ~(rule & (frac < 0.5))
    candidate[0] = False
    if not candidate.any():
        return None
    core = int(np.argmax(np.where(candidate, inside, -1)))
    keep = candidate & (
        (frac >= _REFINE_KEEP_FRAC) | ((inside >= _REFINE_PART_SHARE * inside[core]) & (frac >= _REFINE_PART_FRAC))
    )
    keep[core] = True

    reach_x = int(round(_refine_reach((bx1 - bx0) / ppt) * ppt))
    reach_y = int(round(_refine_reach((by1 - by0) / ppt) * ppt))
    lim_x0 = bx0 - reach_x if "l" in grow else bx0
    lim_x1 = bx1 + reach_x if "r" in grow else bx1
    lim_y0 = by0 - reach_y if "t" in grow else by0
    lim_y1 = by1 + reach_y if "b" in grow else by1

    def extent(kept: Any) -> tuple[int, int, int, int]:
        sel = kept[lab]
        sx, sy = xs[sel], ys[sel]
        ok = (sx >= lim_x0) & (sx < lim_x1) & (sy >= lim_y0) & (sy < lim_y1)
        sx, sy = sx[ok], sy[ok]
        if sx.size == 0:
            return bx0, by0, bx1, by1
        return int(sx.min()), int(sy.min()), int(sx.max()) + 1, int(sy.max()) + 1

    gn = int(glyph.max()) + 1
    g_x0 = np.full(gn, big)
    g_y0 = np.full(gn, big)
    g_x1 = np.full(gn, -1)
    g_y1 = np.full(gn, -1)
    np.minimum.at(g_x0, glyph, xs)
    np.minimum.at(g_y0, glyph, ys)
    np.maximum.at(g_x1, glyph, xs)
    np.maximum.at(g_y1, glyph, ys)
    g_h = g_y1 - g_y0 + 1
    line_px = _REFINE_TEXT_LINE_PT * ppt

    def prose_line(ids: Any, span: int) -> bool:
        """Printed words: many glyphs, mixed letter heights, few gaps, a good share of the crop width."""
        ids = np.asarray(ids)
        if ids.size < _REFINE_TEXT_MIN_GLYPHS:
            return False
        heights = g_h[ids]
        if np.percentile(heights, 90) < _REFINE_TEXT_HEIGHT_MIX * np.percentile(heights, 10):
            return False
        lx0, lx1 = int(g_x0[ids].min()), int(g_x1[ids].max()) + 1
        if lx1 - lx0 < _REFINE_TEXT_MIN_WIDTH * span:
            return False
        covered = np.zeros(lx1 - lx0, dtype=bool)
        for i in ids.tolist():
            covered[int(g_x0[i]) - lx0 : int(g_x1[i]) + 1 - lx0] = True
        return bool(covered.mean() >= _REFINE_TEXT_MIN_COVER)

    def clamp_grown_line(kept: Any, top: bool) -> bool:
        """Stop growth before a prose line that touches the drawing just past the box edge."""
        nonlocal lim_y0, lim_y1
        ex0, ey0, ex1, ey1 = extent(kept)
        if (top and ey0 >= by0) or (not top and ey1 <= by1):
            return False
        sel = (xs >= lim_x0) & (xs < lim_x1) & (ys >= lim_y0) & (ys < lim_y1)
        ids = np.unique(glyph[sel])
        ids = ids[(ids > 0) & (g_h[ids] <= line_px)]
        if top:
            ids = ids[(g_y0[ids] < by0) & (g_y0[ids] < ey0 + line_px) & (g_y1[ids] >= ey0)]
        else:
            ids = ids[(g_y1[ids] >= by1) & (g_y1[ids] >= ey1 - line_px) & (g_y0[ids] < ey1)]
        if not prose_line(ids, ex1 - ex0):
            return False
        if top:
            lim_y0 = int(g_y1[ids].max()) + 1
        else:
            lim_y1 = int(g_y0[ids].min())
        return True

    for top in (True, False):
        for _ in range(2):
            if not clamp_grown_line(keep, top):
                break

    def peel_line(kept: Any, top: bool) -> bool:
        ex0, ey0, ex1, ey1 = extent(kept)
        sel = kept[lab] & (xs >= ex0) & (xs < ex1) & (ys >= ey0) & (ys < ey1)
        occupied = np.zeros(ey1 - ey0, dtype=bool)
        occupied[ys[sel] - ey0] = True
        gap_px = max(2, int(round(_REFINE_LINE_GAP_PT * ppt)))
        bands: list[list[int]] = []
        blank = 0
        for i, used in enumerate(occupied.tolist()):
            if used:
                if bands and blank < gap_px:
                    bands[-1][1] = i + 1
                else:
                    bands.append([i, i + 1])
                blank = 0
            else:
                blank += 1
        if len(bands) < 2:
            return False
        a, b = bands[0] if top else bands[-1]
        a, b = a + ey0, b + ey0
        if b - a > line_px:
            return False
        pieces = [i for i in np.flatnonzero(kept).tolist() if min_y[i] >= a and max_y[i] < b]
        if not pieces or core in pieces:
            return False
        if height[core] < max(_REFINE_CORE_MIN_PT * ppt, 1.6 * (b - a)):
            return False
        ids = np.unique(glyph[np.isin(lab, pieces)])
        if not prose_line(ids[ids > 0], ex1 - ex0):
            return False
        kept[pieces] = False
        return True

    for top in (True, False):
        for _ in range(2):
            if not peel_line(keep, top):
                break
    x0, y0, x1, y1 = extent(keep)

    pad = max(1, int(round(_REFINE_PAD_PT * ppt)))

    def clear_cols(c: int, r0: int, r1: int) -> bool:
        return 0 <= c < cols and not ink[max(0, r0) : max(0, r1), c].any()

    def clear_rows(r: int, c0: int, c1: int) -> bool:
        return 0 <= r < rows and not ink[r, max(0, c0) : max(0, c1)].any()

    stop_x0 = 0 if "l" in grow else bx0
    stop_x1 = cols if "r" in grow else bx1
    stop_y0 = 0 if "t" in grow else by0
    stop_y1 = rows if "b" in grow else by1
    for _ in range(pad):
        if y0 - 1 >= stop_y0 and clear_rows(y0 - 1, x0, x1):
            y0 -= 1
        if y1 + 1 <= stop_y1 and clear_rows(y1, x0, x1):
            y1 += 1
    for _ in range(pad):
        if x0 - 1 >= stop_x0 and clear_cols(x0 - 1, y0, y1):
            x0 -= 1
        if x1 + 1 <= stop_x1 and clear_cols(x1, y0, y1):
            x1 += 1
    return x0, y0, x1, y1


def _refine_ink(gray: Any) -> Any:
    dark = gray < _REFINE_DARK_LEVEL
    mid = (gray >= _REFINE_DARK_LEVEL) & (gray < _REFINE_MID_LEVEL)
    if int(mid.sum()) > _REFINE_STAMP_SHARE * max(int(dark.sum()), 1):
        return dark | ((gray < _REFINE_INK_LEVEL) & _dilate_mask(dark, 1))
    return gray < _REFINE_INK_LEVEL


def refine_crop_box(page: fitz.Page, box: Box, *, grow: str = "lrtb") -> Box:
    """Machine crop box (page fractions) fitted to the drawing's ink on ``page``; the box itself if unsure."""
    import numpy as np

    rect = page.rect
    pw, ph = rect.width or 1.0, rect.height or 1.0
    x0, y0, x1, y1 = (float(v) for v in box)
    reach_x = _refine_reach((x1 - x0) * pw) + _REFINE_PAD_PT
    reach_y = _refine_reach((y1 - y0) * ph) + _REFINE_PAD_PT
    region = fitz.Rect(
        rect.x0 + x0 * pw - reach_x,
        rect.y0 + y0 * ph - reach_y,
        rect.x0 + x1 * pw + reach_x,
        rect.y0 + y1 * ph + reach_y,
    ) & rect
    if region.is_empty or region.width < 2 or region.height < 2:
        return box
    scale = _REFINE_DPI / 72.0
    try:
        pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), clip=region, colorspace=fitz.csGRAY, alpha=False)
    except Exception:
        logger.debug("Crop refine render failed", exc_info=True)
        return box
    gray = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.stride)[:, : pix.width]
    sx = pix.width / region.width
    sy = pix.height / region.height
    px_box = (
        int(round((rect.x0 + x0 * pw - region.x0) * sx)),
        int(round((rect.y0 + y0 * ph - region.y0) * sy)),
        int(round((rect.x0 + x1 * pw - region.x0) * sx)),
        int(round((rect.y0 + y1 * ph - region.y0) * sy)),
    )
    fitted = refine_ink_box(_refine_ink(gray), px_box, px_per_pt=(sx + sy) / 2.0, grow=grow)
    if fitted is None:
        return box
    out = (
        max(0.0, (region.x0 + fitted[0] / sx - rect.x0) / pw),
        max(0.0, (region.y0 + fitted[1] / sy - rect.y0) / ph),
        min(1.0, (region.x0 + fitted[2] / sx - rect.x0) / pw),
        min(1.0, (region.y0 + fitted[3] / sy - rect.y0) / ph),
    )
    if out[2] - out[0] < _MIN_CROP_FRACTION or out[3] - out[1] < _MIN_CROP_FRACTION:
        return box
    return out


def _refined_clip(pdf_page: fitz.Page, look_page: fitz.Page | None, box: Box, grow: str) -> tuple[fitz.Rect, Box]:
    """Refine ``box`` on ``look_page`` (washed view when present) and return the clip on ``pdf_page``."""
    try:
        box = refine_crop_box(look_page or pdf_page, box, grow=grow)
    except Exception:
        logger.debug("Crop refine skipped", exc_info=True)
    rect = pdf_page.rect
    clip = fitz.Rect(
        rect.x0 + box[0] * rect.width,
        rect.y0 + box[1] * rect.height,
        rect.x0 + box[2] * rect.width,
        rect.y0 + box[3] * rect.height,
    ) & rect
    return clip, box


def _look_doc(view: Path | None, cut: Path) -> fitz.Document | None:
    """The washed view file, opened for ink analysis, when it is a different file with the same pages."""
    if view is None or view == cut or view.suffix != cut.suffix:
        return None
    try:
        return fitz.open(str(view))
    except Exception:
        return None


def _look_page(look: fitz.Document | None, page: int, pdf_page: fitz.Page) -> fitz.Page | None:
    if look is None or not 1 <= page <= look.page_count:
        return None
    candidate = look[page - 1]
    if abs(candidate.rect.width - pdf_page.rect.width) > 1 or abs(candidate.rect.height - pdf_page.rect.height) > 1:
        return None
    return candidate


def _visual_footer_limit(page: fitz.Page) -> float | None:
    """Safe bottom edge above a wide footer rule, including scanned pages without text."""
    import numpy as np

    try:
        rect = page.rect
        if rect.width <= 0 or rect.height <= 0:
            return None
        scale = 1000.0 / rect.width
        clip = fitz.Rect(rect.x0, rect.y0 + rect.height * 0.84, rect.x1, rect.y1)
        pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), clip=clip, colorspace=fitz.csGRAY, alpha=False)
        gray = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.stride)[:, : pix.width]
        ink = gray < 180
        h, w = ink.shape
        full_h = rect.height * scale
        counts = ink.sum(axis=1)
        y = 0
        while y < h:
            fraction = (pix.y + y) / full_h
            if fraction < 0.85 or fraction > 0.97 or counts[y] < w * 0.6:
                y += 1
                continue
            xs = np.flatnonzero(ink[y])
            longest = 0
            if xs.size:
                breaks = np.flatnonzero(np.diff(xs) > 3)
                starts = np.concatenate(([0], breaks + 1))
                ends = np.concatenate((breaks, [xs.size - 1]))
                longest = int(np.max(xs[ends] - xs[starts] + 1))
            end = y
            while end + 1 < h and counts[end + 1] >= w * 0.6:
                end += 1
            above = max(0, y - max(2, int(round(full_h * 0.002))))
            below = ink[end + 1 : min(h, end + 1 + int(round(full_h * 0.035)))]
            if (
                longest >= w * 0.65
                and end - y + 1 <= max(4, full_h * 0.012)
                and counts[above] <= w * 0.03
                and int(below.sum()) >= w * 0.1
            ):
                return max(0.0, fraction - max(2, round(full_h * 0.003)) / full_h)
            y = end + 1
    except Exception:
        logger.debug("Footer detection skipped", exc_info=True)
    return None


_CROP_RESULT_LOCK = threading.Lock()
_CROP_RESULTS: dict[tuple, Any] = {}
_CROP_RESULTS_MAX = 4000
# Many crops at once only fill memory and slow every other request.
_CROP_SLOTS = threading.BoundedSemaphore(3)
_MATHPIX_CROP_LOCK = threading.Lock()


def _file_stamp(path: Path | None) -> tuple:
    if path is None:
        return ()
    try:
        stat = path.stat()
    except OSError:
        return (str(path),)
    return (str(path), stat.st_mtime_ns, stat.st_size)


def _remembered_crop(key: tuple) -> Any:
    with _CROP_RESULT_LOCK:
        return _CROP_RESULTS.get(key)


def _remember_crop(key: tuple, value: Any) -> None:
    with _CROP_RESULT_LOCK:
        _CROP_RESULTS[key] = value
        while len(_CROP_RESULTS) > _CROP_RESULTS_MAX:
            _CROP_RESULTS.pop(next(iter(_CROP_RESULTS)))


def crop_original_page(
    paper_id: str, page: int, box: dict[str, Any], *, refine: bool = True, grow: str = "lrtb"
) -> dict[str, Any]:
    """Cut one box out of the original page. The same box of the same file is cut once."""
    path = _raw_original_file(paper_id) or _original_file(paper_id)
    if path is None:
        raise OriginalMissingError(ORIGINAL_MISSING_MESSAGE)
    view = _file_stamp(_original_file(paper_id)) if refine else ()
    key = ("crop", paper_id, _file_stamp(path), view, str(CROPS_DIR), page, _crop_box(box), refine, grow)
    known = _remembered_crop(key)
    if known and _local_file_exists(known["url"]):
        return dict(known)
    with _CROP_SLOTS:
        result = _crop_original_page(paper_id, page, box, refine=refine, grow=grow)
    _remember_crop(key, dict(result))
    return result


def _crop_original_page(
    paper_id: str, page: int, box: dict[str, Any], *, refine: bool = True, grow: str = "lrtb"
) -> dict[str, Any]:
    """Cut one box (page fractions) out of the original page as a PNG. Copies pixels only; nothing is redrawn.

    Prefer the unwashed ``.raw`` upload when present so crop wash sees true hatch stipple
    (already-washed view files can leave stamp residue that looks like ink).
    ``refine`` fits machine boxes to the drawing's ink (admin hand-drawn boxes pass False).
    """
    path = _raw_original_file(paper_id) or _original_file(paper_id)
    if path is None:
        raise OriginalMissingError(ORIGINAL_MISSING_MESSAGE)
    x0, y0, x1, y1 = _crop_box(box)
    with fitz.open(str(path)) as doc:
        if not 1 <= page <= doc.page_count:
            raise ValueError(f"Page {page} is not in the original paper (1-{doc.page_count}).")
        from official_pyq_pdf_watermark import remove_tagged_watermarks

        remove_tagged_watermarks(doc, page_index=page - 1)
        pdf_page = doc[page - 1]
        rect = pdf_page.rect
        clip = fitz.Rect(
            rect.x0 + x0 * rect.width,
            rect.y0 + y0 * rect.height,
            rect.x0 + x1 * rect.width,
            rect.y0 + y1 * rect.height,
        )
        if refine:
            look = _look_doc(_original_file(paper_id), path)
            try:
                look_page = _look_page(look, page, pdf_page)
                if look_page is not None:
                    remove_tagged_watermarks(look, page_index=page - 1)
                # Numbered booklet options already have their label beside the card.
                if y1 - y0 <= _OPTION_LETTER_CROP_MAX_H:
                    peeled = peel_option_letter_from_figure_box(
                        (x0, y0, x1, y1), _page_option_letters(path, page), ""
                    )
                    if peeled[0] > x0 + 0.001:
                        x0, y0, x1, y1 = peeled
                        grow = "rtb"
                clip, (x0, y0, x1, y1) = _refined_clip(pdf_page, look_page, (x0, y0, x1, y1), grow)
                if y1 >= 0.85:
                    footer = _visual_footer_limit(look_page or pdf_page)
                    if footer is not None and y0 < footer - 0.005 and y1 > footer:
                        y1 = footer
                        clip = fitz.Rect(
                            rect.x0 + x0 * rect.width,
                            rect.y0 + y0 * rect.height,
                            rect.x0 + x1 * rect.width,
                            rect.y0 + y1 * rect.height,
                        ) & rect
            finally:
                if look is not None:
                    look.close()
        scale = (_CROP_DPI / 72.0) if path.suffix == ".pdf" else 1.0
        return _save_crop(paper_id, page, pdf_page, clip, scale, (x0, y0, x1, y1))


def _lighten_crop_watermark(pix: fitz.Pixmap) -> None:
    """Wash FIITJEE hatch stamps; keep chemistry / circuit strokes.

    The stamp is a stipple of tiny disconnected gray dots (often ~120–180), while bonds and
    gate lines form large connected strokes. Gray-only thresholds either erase bonds or leave
    hatch (Q75). Drop small gray connected components, then bleach leftover pale gray.
    """
    if pix.n < 3:
        return
    try:
        from official_pyq_watermark_wash import lighten_crop_watermark

        lighten_crop_watermark(pix)
        return
    except Exception:
        logger.debug("Fast watermark wash unavailable; using the pixel wash", exc_info=True)
    w, h, n = pix.width, pix.height, pix.n
    mv = pix.samples_mv
    # Gray wipe pool (includes pale hatch ~200–230). Coloured / light-blue ink is never a candidate.
    cand = bytearray(w * h)
    # Stroke CCs only on mid/dark gray (mn < 190) so pale hatch cannot bridge stipple dots to ink.
    stroke = bytearray(w * h)
    for y in range(h):
        row = y * w
        for x in range(w):
            i = (row + x) * n
            r, g, b = mv[i], mv[i + 1], mv[i + 2]
            mx, mn = max(r, g, b), min(r, g, b)
            if mx - mn > 36:
                continue  # colour — leave alone
            if mn < 235:
                cand[row + x] = 1
            # FIITJEE scans print thin ring / double-bond lines as mid-gray (~190–205).
            # A 190 cut treated those bonds as hatch and bleached them (2021 P1 Q31/Q37).
            if mn < 208:
                stroke[row + x] = 1
    # Join 1px gaps so a broken scan line still counts as one stroke, not hatch dots.
    stroke_join = bytearray(stroke)
    for y in range(h):
        for x in range(w):
            if not stroke[y * w + x]:
                continue
            for dy in (-1, 0, 1):
                yy = y + dy
                if yy < 0 or yy >= h:
                    continue
                for dx in (-1, 0, 1):
                    xx = x + dx
                    if 0 <= xx < w:
                        stroke_join[yy * w + xx] = 1
    stroke = stroke_join
    # Connected components of stroke gray; keep only sizable ink / bond strokes.
    seen = bytearray(w * h)
    keep = bytearray(w * h)
    _min_stroke = 18
    for y0 in range(h):
        base = y0 * w
        for x0 in range(w):
            start = base + x0
            if not stroke[start] or seen[start]:
                continue
            stack = [start]
            seen[start] = 1
            comp = [start]
            while stack:
                cur = stack.pop()
                cy, cx = divmod(cur, w)
                for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0)):
                    ny, nx = cy + dy, cx + dx
                    if ny < 0 or ny >= h or nx < 0 or nx >= w:
                        continue
                    nxt = ny * w + nx
                    if stroke[nxt] and not seen[nxt]:
                        seen[nxt] = 1
                        stack.append(nxt)
                        comp.append(nxt)
            if len(comp) < _min_stroke:
                continue
            # Hatch grids connect into large mid-gray CCs (Q34 circuit crop leftovers).
            # Real ink usually has dark pixels; mid-gray-only blobs are stamp — unless the CC
            # is a long thin stroke (pale printed bonds / soft structure lines).
            dark = 0
            for p in comp:
                pi = p * n
                dark += 1 if min(mv[pi], mv[pi + 1], mv[pi + 2]) < 110 else 0
            if dark < max(6, len(comp) // 12):
                xs = [p % w for p in comp]
                ys = [p // w for p in comp]
                span_x = max(xs) - min(xs) + 1
                span_y = max(ys) - min(ys) + 1
                long, short = max(span_x, span_y), min(span_x, span_y)
                thin = long >= 16 and long >= short * 3
                # Closed ring / benzene outlines are mid-gray with a hollow centre
                # (2021 P1 Chem Q37). Hatch grids fill the box, so they stay dropped.
                hollow = False
                if span_x >= 16 and span_y >= 16:
                    cx0 = min(xs) + span_x // 4
                    cx1 = max(xs) - span_x // 4
                    cy0 = min(ys) + span_y // 4
                    cy1 = max(ys) - span_y // 4
                    inner = inner_ink = 0
                    for yy in range(cy0, cy1 + 1):
                        for xx in range(cx0, cx1 + 1):
                            inner += 1
                            inner_ink += 1 if stroke[yy * w + xx] else 0
                    hollow = inner > 0 and (inner_ink / inner) < 0.28
                if not thin and not hollow:
                    continue
            for p in comp:
                keep[p] = 1
    # Keep large compact mid-gray disks (shaded ion spheres X/Y on 2021 P1 Chem Q22).
    # Hatch is sparse stipple; spheres are filled round blobs that the stroke pass misses.
    seen_disk = bytearray(w * h)
    for y0 in range(h):
        base = y0 * w
        for x0 in range(w):
            start = base + x0
            if not cand[start] or seen_disk[start] or keep[start]:
                continue
            stack = [start]
            seen_disk[start] = 1
            comp = [start]
            while stack:
                cur = stack.pop()
                cy, cx = divmod(cur, w)
                for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0)):
                    ny, nx = cy + dy, cx + dx
                    if ny < 0 or ny >= h or nx < 0 or nx >= w:
                        continue
                    nxt = ny * w + nx
                    if cand[nxt] and not seen_disk[nxt]:
                        seen_disk[nxt] = 1
                        stack.append(nxt)
                        comp.append(nxt)
            if len(comp) < 90:
                continue
            # Page-sized pale fog / hatch fill is not a sphere.
            if len(comp) > int(0.42 * w * h):
                continue
            xs = [p % w for p in comp]
            ys = [p // w for p in comp]
            span_x = max(xs) - min(xs) + 1
            span_y = max(ys) - min(ys) + 1
            fill = len(comp) / max(span_x * span_y, 1)
            aspect = max(span_x, span_y) / max(min(span_x, span_y), 1)
            if fill < 0.32 or aspect > 2.4 or span_x < 14 or span_y < 14:
                continue
            avg = 0
            for p in comp:
                pi = p * n
                avg += min(mv[pi], mv[pi + 1], mv[pi + 2])
            avg /= max(len(comp), 1)
            # Printed spheres are mid-gray; hatch backgrounds sit near white (≥215).
            if avg >= 215:
                continue
            for p in comp:
                keep[p] = 1
            # Pale sphere highlights sit inside the disk but above the hatch cut (mn≥235).
            # Grow keep into those enclosed pixels so Q22 highlights are not bleached.
            x0d, x1d = min(xs), max(xs)
            y0d, y1d = min(ys), max(ys)
            changed = True
            while changed:
                changed = False
                for yy in range(y0d, y1d + 1):
                    for xx in range(x0d, x1d + 1):
                        idx = yy * w + xx
                        if keep[idx]:
                            continue
                        pi = idx * n
                        mn = min(mv[pi], mv[pi + 1], mv[pi + 2])
                        mx = max(mv[pi], mv[pi + 1], mv[pi + 2])
                        if mx - mn > 36 or mn >= 250:
                            continue
                        near = False
                        for dy in (-1, 0, 1):
                            for dx in (-1, 0, 1):
                                ny, nx = yy + dy, xx + dx
                                if 0 <= ny < h and 0 <= nx < w and keep[ny * w + nx]:
                                    near = True
                                    break
                            if near:
                                break
                        if near:
                            keep[idx] = 1
                            changed = True
    # Dilate kept strokes 2px so gray bond bodies / anti-aliased edges survive bleach.
    keep2 = bytearray(keep)
    for y in range(h):
        for x in range(w):
            if not keep[y * w + x]:
                continue
            for dy in (-2, -1, 0, 1, 2):
                yy = y + dy
                if yy < 0 or yy >= h:
                    continue
                for dx in (-2, -1, 0, 1, 2):
                    xx = x + dx
                    if 0 <= xx < w:
                        keep2[yy * w + xx] = 1
    for y in range(h):
        row = y * w
        for x in range(w):
            i = (row + x) * n
            r, g, b = mv[i], mv[i + 1], mv[i + 2]
            mx, mn = max(r, g, b), min(r, g, b)
            if mx - mn > 36:
                continue
            idx = row + x
            # Never bleach kept stroke/disk pixels — shaded ion spheres (2021 P1 Chem Q22)
            # have near-white highlights that looked like hatch film and got washed away.
            if keep2[idx]:
                continue
            # Pale hatch / leftover mid-gray stipple — wipe when not on a kept stroke halo.
            if cand[idx] and not keep2[idx] and mn >= 140:
                mv[i] = 255
                mv[i + 1] = 255
                mv[i + 2] = 255
                continue
            if keep2[idx] or mn < 190 or mx > 252:
                continue
            if mn >= 190:
                mv[i] = 255
                mv[i + 1] = 255
                mv[i + 2] = 255
    # Final pass: mid-gray hatch islands not near real ink (Q34 empty corner grids).
    # Skip kept disks/strokes — shaded spheres are mid-gray fills, not hatch islands.
    near_ink = bytearray(w * h)
    for y in range(h):
        row = y * w
        for x in range(w):
            i = (row + x) * n
            if min(mv[i], mv[i + 1], mv[i + 2]) < 90:
                for dy in range(-3, 4):
                    yy = y + dy
                    if yy < 0 or yy >= h:
                        continue
                    for dx in range(-3, 4):
                        xx = x + dx
                        if 0 <= xx < w:
                            near_ink[yy * w + xx] = 1
    for y in range(h):
        row = y * w
        for x in range(w):
            idx = row + x
            if near_ink[idx] or keep2[idx]:
                continue
            i = idx * n
            r, g, b = mv[i], mv[i + 1], mv[i + 2]
            mx, mn = max(r, g, b), min(r, g, b)
            if mx - mn > 36:
                continue
            if 100 <= mn <= 210:
                mv[i] = 255
                mv[i + 1] = 255
                mv[i + 2] = 255


def _pixmap_png_washed(pix: fitz.Pixmap) -> bytes:
    """PNG bytes for a crop after watermark wash (used by original cuts and Mathpix downloads)."""
    try:
        _lighten_crop_watermark(pix)
    except Exception:
        logger.debug("Crop watermark wash skipped", exc_info=True)
    return pix.tobytes("png")


def _save_crop(
    paper_id: str,
    page: int,
    pdf_page: fitz.Page,
    clip: fitz.Rect,
    scale: float,
    box: tuple[float, float, float, float],
    *,
    hide_divider: float | None = None,
) -> dict[str, Any]:
    from official_pyq_pdf_watermark import remove_tagged_watermarks

    remove_tagged_watermarks(pdf_page.parent, page_index=pdf_page.number)
    pix = pdf_page.get_pixmap(matrix=fitz.Matrix(scale, scale), clip=clip, alpha=False)
    data = _pixmap_png_washed(pix)
    if hide_divider is not None:
        from official_pyq_divided_crops import without_colored_divider

        data = without_colored_divider(data, hide_divider * scale - pix.x)
    digest = hashlib.sha1(data).hexdigest()[:16]
    name = f"{_safe_id(paper_id)}-p{page}-{digest}.png"
    CROPS_DIR.mkdir(parents=True, exist_ok=True)
    dest = CROPS_DIR / name
    if not dest.exists():
        _write_atomic(dest, data)
    x0, y0, x1, y1 = box
    place = f"page={page}&x0={x0:.4f}&y0={y0:.4f}&x1={x1:.4f}&y1={y1:.4f}"
    return {"name": name, "url": f"{CROP_URL_PREFIX}{name}?{place}", "width": pix.width, "height": pix.height}


# Mathpix draws each PDF page at 250 DPI; its cropped/<id>-<page>.jpg links name the page and a pixel box
# on that drawing, and are deleted from its server about a month after upload.
_MATHPIX_DPI = 250.0
_MATHPIX_CROP_RE = re.compile(r"^https?://cdn\.mathpix\.com/cropped/([A-Za-z0-9-]+?)-(\d{1,3})\.jpg\?(\S+)$")
_MAX_MATHPIX_URLS = 800


def _mathpix_box(url: str) -> tuple[str, int, int, int, int, int] | None:
    """(picture id, 1-based page, x, y, width, height) of a Mathpix crop link, in its 250 DPI pixels."""
    clean = str(url or "").replace("\\&", "&").replace("&amp;", "&").strip()
    match = _MATHPIX_CROP_RE.match(clean)
    if not match:
        return None
    query = parse_qs(match.group(3))
    try:
        x, y, w, h = (int(query[k][0]) for k in ("top_left_x", "top_left_y", "width", "height"))
    except (KeyError, ValueError, IndexError):
        return None
    return match.group(1).lower(), int(match.group(2)), x, y, w, h


def _mathpix_key(url: str) -> str | None:
    box = _mathpix_box(url)
    return "{}-{}:{}:{}:{}:{}".format(*box) if box else None


def crops_for_mathpix_links(paper_id: str, urls: list[str], institute: bool = False) -> dict[str, Any]:
    """Local copies of Mathpix links. One batch runs at a time, so a repeated request reuses the first."""
    with _MATHPIX_CROP_LOCK:
        return _crops_for_mathpix_links(paper_id, urls, institute)


def _crops_for_mathpix_links(paper_id: str, urls: list[str], institute: bool = False) -> dict[str, Any]:
    """The same boxes cut from the stored original PDF, so pictures survive the Mathpix links. Pixels only.

    `institute` cuts from the stored institute solutions PDF instead. Links read from that file are
    remembered, so a later cut from the original never puts its page under an institute link.
    """
    # Prefer unwashed .raw for original crops so soft wash sees true hatch (not bleached residue).
    path = (
        _institute_file(paper_id)
        if institute
        else (_raw_original_file(paper_id) or _original_file(paper_id))
    )
    if path is None or path.suffix != ".pdf":
        raise OriginalMissingError(INSTITUTE_MISSING_MESSAGE if institute else ORIGINAL_MISSING_MESSAGE)
    foreign = set() if institute else _institute_picture_ids(paper_id)
    out: dict[str, str] = {}
    keyed: dict[str, str] = {}
    skipped: list[str] = []
    seen_ids: set[str] = set()
    letter_cache: dict[int, list[tuple[str, Box]]] = {}
    from official_pyq_pdf_watermark import remove_tagged_watermarks, repeated_footer_banner

    parts = [] if institute else (_read_meta(paper_id).get("parts") or [])
    discarded: list[str] = []
    cleaned_pages: set[int] = set()
    footer_cache: dict[int, fitz.Rect | None] = {}
    divided_cache: dict[int, dict | None] = {}
    view = None if institute else _original_file(paper_id)
    stamp = ("mathpix", paper_id, institute, _file_stamp(path), _file_stamp(view), str(CROPS_DIR), repr(parts))
    look = _look_doc(view, path)
    with fitz.open(str(path)) as doc:
        for url in list(dict.fromkeys(str(u or "") for u in urls))[:_MAX_MATHPIX_URLS]:
            box = _mathpix_box(url)
            if not box or box[0] in foreign:
                skipped.append(url)
                continue
            seen_ids.add(box[0])
            picture_id, page, x, y, w, h = box
            mapped = _mapped_mathpix_page(parts, picture_id, page)
            if mapped is None:
                skipped.append(url)
                continue
            page = mapped
            if not 1 <= page <= doc.page_count or w <= 0 or h <= 0:
                skipped.append(url)
                continue
            cache_key = (*stamp, _mathpix_key(url))
            known = _remembered_crop(cache_key)
            if known == "":
                discarded.append(url)
                skipped.append(url)
                continue
            if known and _local_file_exists(known):
                out[url] = known
                keyed[str(cache_key[-1])] = known
                continue
            pdf_page = doc[page - 1]
            if page not in cleaned_pages:
                remove_tagged_watermarks(doc, page_index=page - 1)
                cleaned_pages.add(page)
            rect = pdf_page.rect
            s = 72.0 / _MATHPIX_DPI
            clip = fitz.Rect(rect.x0 + x * s, rect.y0 + y * s, rect.x0 + (x + w) * s, rect.y0 + (y + h) * s) & rect
            if clip.is_empty or clip.width < 2 or clip.height < 2:
                skipped.append(url)
                continue
            if page not in footer_cache:
                try:
                    footer_cache[page] = repeated_footer_banner(doc, page - 1)
                except Exception:
                    logger.debug("Footer banner detection skipped", exc_info=True)
                    footer_cache[page] = None
            footer_banner = footer_cache[page]
            if footer_banner is not None:
                overlap = (clip & footer_banner)
                if not overlap.is_empty and overlap.get_area() >= clip.get_area() * 0.6:
                    _remember_crop(cache_key, "")
                    discarded.append(url)
                    skipped.append(url)
                    continue
            box = (
                (clip.x0 - rect.x0) / rect.width,
                (clip.y0 - rect.y0) / rect.height,
                (clip.x1 - rect.x0) / rect.width,
                (clip.y1 - rect.y0) / rect.height,
            )
            # Option-sized Mathpix cuts often keep the printed (A). The card already shows A.
            grow = "lrtb"
            if not institute and (box[3] - box[1]) <= _OPTION_LETTER_CROP_MAX_H:
                if page not in letter_cache:
                    letter_cache[page] = _page_option_letters(path, page)
                peeled = peel_option_letter_from_figure_box(box, letter_cache[page], "")
                if peeled[0] > box[0] + 0.001:
                    box = peeled
                    grow = "rtb"
            look_page = _look_page(look, page, pdf_page)
            if look_page is not None:
                remove_tagged_watermarks(look, page_index=page - 1)
            scanned_clip = fitz.Rect(clip)
            hide_divider = None
            clip, box = _refined_clip(pdf_page, look_page, box, grow)
            if not institute:
                try:
                    from official_pyq_divided_crops import divided_page_layout, fit_divided_crop

                    if page not in divided_cache:
                        divided_cache[page] = divided_page_layout(pdf_page)
                    if divided_cache[page]:
                        clip = fit_divided_crop(pdf_page, divided_cache[page], scanned_clip, clip)
                        divider_x = divided_cache[page]["divider"].x0
                        if (
                            scanned_clip.x0 < divider_x
                            and scanned_clip.x1 < divider_x + 5
                            and (scanned_clip.x0 + scanned_clip.x1) / 2 < divider_x
                            and clip.x0 < divider_x < clip.x1
                        ):
                            hide_divider = divider_x
                        box = (
                            (clip.x0 - rect.x0) / rect.width,
                            (clip.y0 - rect.y0) / rect.height,
                            (clip.x1 - rect.x0) / rect.width,
                            (clip.y1 - rect.y0) / rect.height,
                        )
                except Exception:
                    logger.debug("Column crop adjustment skipped", exc_info=True)
            if footer_banner is not None and clip.y0 < footer_banner.y0 < clip.y1:
                # Leave out the banner and the horizontal rule directly above it.
                limit = footer_banner.y0 - 4
                if limit > clip.y0 + 2:
                    clip.y1 = limit
                    box = (box[0], box[1], box[2], (limit - rect.y0) / rect.height)
            crop_id = f"{paper_id}-institute" if institute else paper_id
            extra = {"hide_divider": hide_divider} if hide_divider is not None else {}
            try:
                out[url] = _save_crop(crop_id, page, pdf_page, clip, _CROP_DPI / 72.0, box, **extra)["url"]
            except Exception:
                # One unreadable picture must not lose the rest of the paper.
                logger.warning("Could not cut a picture on page %s of %s", page, paper_id, exc_info=True)
                skipped.append(url)
                continue
            _remember_crop(cache_key, out[url])
            keyed[str(_mathpix_key(url))] = out[url]
    if look is not None:
        look.close()
    if institute and seen_ids - _institute_picture_ids(paper_id):
        meta = _read_institute_meta(paper_id)
        meta["picture_ids"] = sorted(_institute_picture_ids(paper_id) | seen_ids)
        _write_institute_meta(paper_id, meta)
    _remember_mathpix_links(keyed)
    return {"crops": out, "skipped": skipped, "discarded": discarded}


# FIITJEE / Allen solution diagrams are often vector drawings (no Mathpix includegraphics).
# Short figure labels like (0,2), O, R, (p,q), T(...) mark those drawings on the page.
_SOL_FIG_LABEL_RE = re.compile(
    r"^(?:"
    r"\(\s*[-\d.]+(?:\s*,\s*[-\d.pq]+)+\s*\)"
    r"|\(\s*[pq]\s*,\s*[pq]\s*\)"
    r"|[A-Z]"
    r"|T\([^)]{0,60}\)"
    r"|S\([^)]{0,40}\)"
    r")$",
    re.I,
)
_SOL_FIG_Q_RE = re.compile(r"^\*?Q\.?\s*(\d{1,2})$", re.I)
_SOL_FIG_SUBJECT_RE = re.compile(r"^(Mathematics|Physics|Chemistry)\b", re.I)


def _institute_sol_label_rects(page: fitz.Page) -> list[fitz.Rect]:
    out: list[fitz.Rect] = []
    for block in page.get_text("blocks"):
        text = str(block[4] or "").strip()
        if not text or len(text) > 80:
            continue
        lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
        if not lines or len(lines) > 4:
            continue
        if all(_SOL_FIG_LABEL_RE.match(ln) or re.match(r"^\([^)]{1,30}\)$", ln) for ln in lines):
            out.append(fitz.Rect(block[:4]))
    return out


def _cluster_rects(rects: list[fitz.Rect], gap: float = 28.0) -> list[fitz.Rect]:
    if not rects:
        return []
    used = [False] * len(rects)
    clusters: list[fitz.Rect] = []
    for i, rect in enumerate(rects):
        if used[i]:
            continue
        cur = fitz.Rect(rect)
        used[i] = True
        changed = True
        while changed:
            changed = False
            for j, other in enumerate(rects):
                if used[j]:
                    continue
                grow = fitz.Rect(cur)
                grow.x0 -= gap
                grow.y0 -= gap
                grow.x1 += gap
                grow.y1 += gap
                if grow.intersects(other):
                    cur |= other
                    used[j] = True
                    changed = True
        clusters.append(cur)
    return clusters


def _expand_sol_figure_box(page: fitz.Page, seed: fitz.Rect) -> fitz.Rect | None:
    pad = 12.0
    box = fitz.Rect(seed.x0 - pad, seed.y0 - pad, seed.x1 + pad, seed.y1 + pad)
    for drawing in page.get_drawings():
        rect = drawing.get("rect")
        if not rect:
            continue
        rr = fitz.Rect(rect)
        if rr.width > page.rect.width * 0.55:
            continue
        if rr.height < 1.5 and rr.width > page.rect.width * 0.35:
            continue
        grow = fitz.Rect(box)
        grow.x0 -= 22
        grow.y0 -= 22
        grow.x1 += 22
        grow.y1 += 22
        if grow.intersects(rr):
            box |= rr
    box &= page.rect
    if box.width < 50 or box.height < 50:
        return None
    if box.width * box.height > page.rect.width * page.rect.height * 0.4:
        return None
    return box


def _institute_page_sol_owners(page: fitz.Page) -> list[dict[str, Any]]:
    """Sol. blocks on one page with their printed question number and subject."""
    words = page.get_text("words")
    subject = ""
    current_q = 0
    owners: list[dict[str, Any]] = []
    for word in words:
        token = str(word[4] or "").strip()
        subj = _SOL_FIG_SUBJECT_RE.match(token)
        if subj:
            subject = subj.group(1).lower()
            continue
        q_match = _SOL_FIG_Q_RE.match(token)
        if q_match:
            current_q = int(q_match.group(1))
            continue
        if re.fullmatch(r"Sol\.?", token, re.I) and current_q > 0:
            owners.append({"n": current_q, "subject": subject, "y0": float(word[1]), "y1": float(word[3])})
    for i, owner in enumerate(owners):
        stop = page.rect.y1
        for later in owners[i + 1 :]:
            stop = min(stop, later["y0"])
            break
        for word in words:
            token = str(word[4] or "").strip()
            if word[1] <= owner["y1"] + 8:
                continue
            if _SOL_FIG_Q_RE.match(token) or token.upper().startswith("SECTION"):
                stop = min(stop, float(word[1]))
                break
        owner["y_stop"] = stop
    return owners


def crop_institute_solution_figures(paper_id: str) -> dict[str, Any]:
    """Cut vector solution diagrams (label islands) from the stored institute PDF.

    Mathpix often OCR's FIITJEE drawings as labels only and never emits includegraphics.
    Returns one crop URL per (subject, question) that has a clear figure in its Sol. block.
    Uses the raw (unwashed) PDF so vector text/labels survive; each crop pixmap is washed.
    """
    path = _raw_institute_file(paper_id)
    if path is None or path.suffix != ".pdf":
        raise OriginalMissingError(INSTITUTE_MISSING_MESSAGE)
    figures: list[dict[str, Any]] = []
    seen: set[tuple[str, int]] = set()
    look = _look_doc(_institute_file(paper_id), path)
    with fitz.open(str(path)) as doc:
        for page_index, page in enumerate(doc):
            owners = _institute_page_sol_owners(page)
            if not owners:
                continue
            labels = _institute_sol_label_rects(page)
            if len(labels) < 3:
                continue
            # Gap a little wider so FIITJEE labels around a drawing still form one island.
            for cluster in _cluster_rects(labels, gap=42.0):
                box = _expand_sol_figure_box(page, cluster)
                if box is None:
                    continue
                # Count labels inside the expanded drawing box (not only the seed cluster).
                n_labels = sum(1 for rect in labels if (fitz.Rect(rect) & box).get_area() > 0)
                if n_labels < 3:
                    continue
                mid_y = (box.y0 + box.y1) / 2.0
                owner = next((o for o in owners if o["y0"] - 6 <= mid_y <= o["y_stop"] + 6), None)
                if owner is None:
                    continue
                key = (str(owner.get("subject") or ""), int(owner["n"]))
                if key in seen:
                    continue
                rect = page.rect
                frac = (
                    (box.x0 - rect.x0) / rect.width,
                    (box.y0 - rect.y0) / rect.height,
                    (box.x1 - rect.x0) / rect.width,
                    (box.y1 - rect.y0) / rect.height,
                )
                if frac[2] - frac[0] < _MIN_CROP_FRACTION or frac[3] - frac[1] < _MIN_CROP_FRACTION:
                    continue
                box, frac = _refined_clip(page, _look_page(look, page_index + 1, page), frac, "lrtb")
                crop = _save_crop(
                    f"{paper_id}-institute",
                    page_index + 1,
                    page,
                    box,
                    _CROP_DPI / 72.0,
                    frac,
                )
                seen.add(key)
                figures.append(
                    {
                        "page": page_index + 1,
                        "number": int(owner["n"]),
                        "subject": key[0] or None,
                        "url": crop["url"],
                        "width": crop["width"],
                        "height": crop["height"],
                    }
                )
    if look is not None:
        look.close()
    return {"figures": figures, "count": len(figures)}


MATHPIX_LINKS_FILE = CROPS_DIR / "mathpix-links.json"
_MATHPIX_LINKS_LOCK = threading.Lock()
_MAX_PICTURE_BYTES = 8 * 1024 * 1024
_PICTURE_TIMEOUT_S = 20.0


_MATHPIX_LINKS_CACHE: tuple[tuple, dict[str, str]] = ((), {})
_DEAD_LINKS: dict[str, float] = {}
_DEAD_LINK_RETRY_S = 3600.0
_MAX_NETWORK_FAILURES = 3


def _read_mathpix_links() -> dict[str, str]:
    """Caller holds _MATHPIX_LINKS_LOCK and must not change the result."""
    global _MATHPIX_LINKS_CACHE
    stamp = _file_stamp(MATHPIX_LINKS_FILE)
    if len(stamp) == 3 and _MATHPIX_LINKS_CACHE[0] == stamp:
        return _MATHPIX_LINKS_CACHE[1]
    try:
        data = json.loads(MATHPIX_LINKS_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if not isinstance(data, dict):
        return {}
    _MATHPIX_LINKS_CACHE = (stamp, data)
    return data


def _remember_mathpix_links(keyed: dict[str, str]) -> None:
    global _MATHPIX_LINKS_CACHE
    if not keyed:
        return
    with _MATHPIX_LINKS_LOCK:
        known = _read_mathpix_links()
        if all(known.get(key) == value for key, value in keyed.items()):
            return
        known = {**known, **keyed}
        MATHPIX_LINKS_FILE.parent.mkdir(parents=True, exist_ok=True)
        _write_atomic(MATHPIX_LINKS_FILE, json.dumps(known, ensure_ascii=False).encode("utf-8"))
        _MATHPIX_LINKS_CACHE = (_file_stamp(MATHPIX_LINKS_FILE), known)


def _local_file_exists(local: Any) -> bool:
    if not isinstance(local, str) or not local.startswith(CROP_URL_PREFIX):
        return False
    return (CROPS_DIR / local[len(CROP_URL_PREFIX) :].split("?", 1)[0]).is_file()


def local_crop_for_mathpix(url: str) -> str | None:
    """The local copy recorded for this Mathpix link, while its file still exists."""
    key = _mathpix_key(url)
    if not key:
        return None
    with _MATHPIX_LINKS_LOCK:
        local = _read_mathpix_links().get(key)
    return local if _local_file_exists(local) else None


def _picture_png(data: bytes) -> bytes:
    pix = fitz.Pixmap(data)
    if pix.alpha:
        pix = fitz.Pixmap(pix, 0)
    if pix.n > 3:
        pix = fitz.Pixmap(fitz.csRGB, pix)
    if pix.width < 2 or pix.height < 2:
        raise ValueError("Picture too small.")
    # Wash hatch watermarks before the local copy is used in card split / review.
    return _pixmap_png_washed(pix)


def keep_mathpix_pictures(urls: list[str], fetch: Any = None) -> dict[str, Any]:
    """Download Mathpix picture links while they still load and keep them as local copies.

    For uploads with no original PDF (Question Bank). A link that already has a local copy is left
    as it is; only https://cdn.mathpix.com/cropped/ links are fetched.
    """
    with _MATHPIX_LINKS_LOCK:
        known = _read_mathpix_links()
    kept: list[str] = []
    failed: list[str] = []
    todo: list[tuple[str, str, str]] = []
    for url in list(dict.fromkeys(str(u or "") for u in urls))[:_MAX_MATHPIX_URLS]:
        clean = url.replace("\\&", "&").replace("&amp;", "&").strip()
        key = _mathpix_key(clean)
        if not key:
            failed.append(url)
        elif _local_file_exists(known.get(key)):
            kept.append(url)
        elif not fetch and time.monotonic() - _DEAD_LINKS.get(key, -_DEAD_LINK_RETRY_S) < _DEAD_LINK_RETRY_S:
            failed.append(url)
        else:
            todo.append((url, "https://" + clean.split("://", 1)[1], key))

    saved: dict[str, str] = {}
    keyed: dict[str, str] = {}
    if not todo:
        return {"saved": saved, "kept": kept, "failed": failed}
    client = None if fetch else httpx.Client(timeout=_PICTURE_TIMEOUT_S, follow_redirects=False)
    network_failures = 0
    try:
        for url, link, key in todo:
            if network_failures >= _MAX_NETWORK_FAILURES:
                failed.append(url)
                continue
            try:
                if fetch:
                    status, body = fetch(link)
                else:
                    resp = client.get(link)
                    status, body = resp.status_code, resp.content
                    network_failures = 0
                    if status in (403, 404, 410):
                        _DEAD_LINKS[key] = time.monotonic()
                if status != 200 or not body or len(body) > _MAX_PICTURE_BYTES:
                    raise ValueError(f"HTTP {status}")
                data = _picture_png(body)
            except Exception as exc:  # noqa: BLE001 - one dead link must not stop the rest
                if isinstance(exc, httpx.TransportError):
                    network_failures += 1
                logger.info("Mathpix picture not kept (%s): %s", exc, link[:120])
                failed.append(url)
                continue
            pic_id, page = key.split(":", 1)[0].rsplit("-", 1)
            name = f"mathpix-{re.sub(r'[^A-Za-z0-9-]', '', pic_id)[:40]}-p{page}-{hashlib.sha1(data).hexdigest()[:16]}.png"
            CROPS_DIR.mkdir(parents=True, exist_ok=True)
            dest = CROPS_DIR / name
            if not dest.exists():
                _write_atomic(dest, data)
            saved[url] = keyed[key] = f"{CROP_URL_PREFIX}{name}"
    finally:
        if client is not None:
            client.close()
    _remember_mathpix_links(keyed)
    return {"saved": saved, "kept": kept, "failed": failed}


def read_crop(name: str) -> bytes:
    if not _CROP_NAME_RE.fullmatch(str(name or "")):
        raise ValueError("Invalid picture name.")
    path = CROPS_DIR / name
    if not path.is_file():
        raise OriginalMissingError("That cropped picture is not on this computer.")
    # Serve the stored PNG as-is. Crops are washed once when cut from the already-washed
    # original (or when a Mathpix CDN picture is kept). A second wash on serve bleached
    # FIITJEE mid-gray bond lines (Q75 option structures) even after soft thresholds.
    return path.read_bytes()


_MAX_FIGURE_BOXES = 20
_MIN_FIGURE_W = 0.02
_MIN_FIGURE_H = 0.015
_MAX_FIGURE_AREA = 0.6
_INK_DPI = 100
_INK_LEVEL = 200
_INK_STEP = 0.004
_INK_REACH = 0.05
# Option boxes must not grow into the stem line above (Q63/Q71/Q79 hatch + prose leak).
# Slightly more than before so Fischer CHO / CH2OH edges are not left clipped.
_INK_REACH_OPTION = 0.035
# Stem/passage pad after ink trim. Slightly taller than before so three-line
# reagent stacks under scheme arrows (2023 P1 Q37 (iii) H3O+/Δ) are not shaved.
_INK_MARGIN = 0.012
# Extra vertical pad after ink trim for option A–D (tall Fischer chains).
_INK_MARGIN_OPTION_V = 0.014
# Tall option stacks = two A–D rows in one Gemini box. Wide short Fischer rows are OK.
_OPTION_CLUBBED_H = 0.16
_OPTION_PAGE_SLAB_W = 0.92
_OPTION_PAGE_SLAB_H = 0.12
# Stem / passage: reject page-wide watermark slabs, but allow stacked reaction schemes
# (2023 P1 Q36 P–S is ~0.35×0.20 — older 0.34 / 0.16 cuts dropped Gemini's usable crop).
_TEXT_PAGE_SLAB_W = 0.55
_TEXT_PAGE_SLAB_H = 0.32
_TEXT_WIDE_BAND_W = 0.42
_TEXT_WIDE_BAND_H = 0.14
_TEXT_WIDE_ASPECT = 2.6
_LABEL_WORD_RE = re.compile(r"^(?:\([A-Ha-h1-4]\)|Q\.?\d{1,3})$")


def text_figure_looks_clubbed(sw: float, sh: float) -> bool:
    """True when a stem/passage box is a page slab or wide watermark band — not a scheme stack."""
    if sw >= _TEXT_PAGE_SLAB_W or sh >= _TEXT_PAGE_SLAB_H:
        return True
    if sw >= _TEXT_WIDE_BAND_W and sh >= _TEXT_WIDE_BAND_H and (sw / max(sh, 1e-6)) >= _TEXT_WIDE_ASPECT:
        return True
    return False

Box = tuple[float, float, float, float]


# A wide figure (two configurations side by side, 2025 P2 Phys Q7 ~0.63×0.18) is as big as a
# clubbed stem slab; the page's text layer tells them apart: the slab holds lines of prose.
_TEXT_LAYER_MIN_WORDS = 40
_WIDE_DRAWING_MAX_PROSE_WORDS = 2
_PROSE_WORD_RE = re.compile(r"^[A-Za-z]{3,}[.,:;]?$")


def box_prose_word_count(words: list[tuple[float, float, float, float, str]], box: Box) -> int:
    """Prose words (3+ letters) whose centre lies in ``box``; ``words`` are page-fraction rects."""
    x0, y0, x1, y1 = box
    count = 0
    for wx0, wy0, wx1, wy1, text in words:
        cx, cy = (wx0 + wx1) / 2, (wy0 + wy1) / 2
        if x0 <= cx <= x1 and y0 <= cy <= y1 and _PROSE_WORD_RE.match(text):
            count += 1
    return count


def wide_drawing_without_prose(path: Path | None, page: int, box: Box) -> bool:
    """A stem box too wide for the slab rule that the text layer shows is a drawing, not prose.
    Scanned pages (no text layer) and near-page boxes stay rejected."""
    _, y0, _, y1 = box
    if path is None or path.suffix != ".pdf" or box[2] - box[0] >= _OPTION_PAGE_SLAB_W or y1 - y0 >= _TEXT_PAGE_SLAB_H:
        return False
    try:
        with fitz.open(str(path)) as doc:
            if not 1 <= page <= doc.page_count:
                return False
            pdf_page = doc[page - 1]
            w, h = pdf_page.rect.width or 1.0, pdf_page.rect.height or 1.0
            words = [(x[0] / w, x[1] / h, x[2] / w, x[3] / h, str(x[4])) for x in pdf_page.get_text("words")]
    except Exception:
        return False
    if len(words) < _TEXT_LAYER_MIN_WORDS:
        return False
    return box_prose_word_count(words, box) <= _WIDE_DRAWING_MAX_PROSE_WORDS


def figure_place(raw: Any) -> str:
    """'text', 'passage', 'solution', or an option letter 'A'-'H'; '' if Gemini named something else."""
    s = re.sub(r"[\s()\[\]._:-]+", " ", str(raw or "")).strip().lower()
    s = re.sub(r"^option\s+", "", s)
    if s in ("text", "question", "question text", "stem"):
        return "text"
    if s in ("passage", "paragraph", "question stem"):
        return "passage"
    if s in ("solution", "sol", "solution text", "working"):
        return "solution"
    if re.fullmatch(r"[a-h]", s):
        return s.upper()
    return ""


def figure_box_fraction(box_2d: Any) -> Box | None:
    """Gemini's [ymin, xmin, ymax, xmax] (0-1000) as page fractions (x0, y0, x1, y1), or None if unusable."""
    try:
        values = [float(v) for v in box_2d]
    except (TypeError, ValueError):
        return None
    if len(values) != 4 or not all(v == v and abs(v) != float("inf") for v in values):
        return None
    scale = 1000.0 if max(values) > 1.5 else 1.0
    y0, x0, y1, x1 = (min(1.0, max(0.0, v / scale)) for v in values)
    x0, x1 = sorted((x0, x1))
    y0, y1 = sorted((y0, y1))
    if x1 - x0 < _MIN_FIGURE_W or y1 - y0 < _MIN_FIGURE_H or (x1 - x0) * (y1 - y0) > _MAX_FIGURE_AREA:
        return None
    return x0, y0, x1, y1


def snap_box_to_ink(
    ink: Any, box: Box, labels: list[Box] | None = None, *, place: str = ""
) -> Box | None:
    """Grow edges that cut through a drawing (a little), keep option letters / question numbers out,
    then trim white space. ink: 2-D bool array of the page. None if the box holds no drawing."""
    rows, cols = ink.shape
    x0, y0, x1, y1 = box
    reach = _INK_REACH_OPTION if re.fullmatch(r"[A-H]", str(place or "")) else _INK_REACH

    def px(v: float, n: int) -> int:
        return int(round(min(1.0, max(0.0, v)) * n))

    def edge_has_ink(side: str) -> bool:
        c0, c1, r0, r1 = px(x0, cols), max(px(x1, cols), px(x0, cols) + 1), px(y0, rows), max(px(y1, rows), px(y0, rows) + 1)
        if side == "left":
            return bool(ink[r0:r1, min(c0, cols - 1)].any())
        if side == "right":
            return bool(ink[r0:r1, min(c1 - 1, cols - 1)].any())
        if side == "top":
            return bool(ink[min(r0, rows - 1), c0:c1].any())
        return bool(ink[min(r1 - 1, rows - 1), c0:c1].any())

    start = box
    for _ in range(int(reach / _INK_STEP)):
        grew = False
        if edge_has_ink("left") and x0 > 0 and start[0] - x0 < reach:
            x0, grew = max(0.0, x0 - _INK_STEP), True
        if edge_has_ink("right") and x1 < 1 and x1 - start[2] < reach:
            x1, grew = min(1.0, x1 + _INK_STEP), True
        if edge_has_ink("top") and y0 > 0 and start[1] - y0 < reach:
            y0, grew = max(0.0, y0 - _INK_STEP), True
        if edge_has_ink("bottom") and y1 < 1 and y1 - start[3] < reach:
            y1, grew = min(1.0, y1 + _INK_STEP), True
        if not grew:
            break
    for lx0, ly0, lx1, ly1 in labels or []:
        overlaps = lx1 > x0 and lx0 < x1 and ly1 > y0 and ly0 < y1
        if not overlaps:
            continue
        mid = (lx0 + lx1) / 2
        if mid < x0 + 0.35 * (x1 - x0):
            x0 = max(x0, lx1 + 0.002)
        elif mid > x0 + 0.65 * (x1 - x0):
            x1 = min(x1, lx0 - 0.002)
    if x1 - x0 < _MIN_FIGURE_W:
        return None
    c0, c1, r0, r1 = px(x0, cols), px(x1, cols), px(y0, rows), px(y1, rows)
    region = ink[r0:r1, c0:c1]
    if region.size == 0 or not region.any():
        return None
    used_rows = region.any(axis=1).nonzero()[0]
    used_cols = region.any(axis=0).nonzero()[0]
    is_option = bool(re.fullmatch(r"[A-H]", str(place or "")))
    v_pad = _INK_MARGIN_OPTION_V if is_option else _INK_MARGIN
    snapped = (
        max(0.0, (c0 + used_cols[0]) / cols - _INK_MARGIN),
        max(0.0, (r0 + used_rows[0]) / rows - v_pad),
        min(1.0, (c0 + used_cols[-1] + 1) / cols + _INK_MARGIN),
        min(1.0, (r0 + used_rows[-1] + 1) / rows + v_pad),
    )
    for lx0, ly0, lx1, ly1 in labels or []:
        if lx1 > snapped[0] and lx0 < snapped[2] and ly1 > snapped[1] and ly0 < snapped[3]:
            mid = (lx0 + lx1) / 2
            if mid < snapped[0] + 0.35 * (snapped[2] - snapped[0]):
                snapped = (max(snapped[0], lx1 + 0.002), *snapped[1:])
            elif mid > snapped[0] + 0.65 * (snapped[2] - snapped[0]):
                snapped = (snapped[0], snapped[1], min(snapped[2], lx0 - 0.002), snapped[3])
    if snapped[2] - snapped[0] < _MIN_CROP_FRACTION or snapped[3] - snapped[1] < _MIN_CROP_FRACTION:
        return None
    return tuple(float(v) for v in snapped)


# Stem/passage Gemini boxes often include the ask line above and option scraps below
# the diagram (2021 P1 Phys Q12). Keep the central drawing band; do not grow into neighbours.
_STEM_TEXT_BAND_H = 0.016
_STEM_FIG_GAP_ALLOW = 0.012
_STEM_FIG_MIN_H = 0.020


def tighten_stem_figure_box(ink: Any, box: Box) -> Box | None:
    """Drop glued stem/option text from a stem figure box; keep the drawing core.

    Runs on Gemini's box (before a loose snap can merge ask-line + figure + options into
    equal-height bands). Picks the best mid-box ink band, then trims white only.
    """
    x0, y0, x1, y1 = (float(v) for v in box)
    if x1 - x0 < _MIN_FIGURE_W or y1 - y0 < _MIN_FIGURE_H:
        return None
    rows, cols = ink.shape
    if rows < 8 or cols < 8:
        return box

    r0 = max(0, min(rows - 1, int(round(y0 * rows))))
    r1 = max(r0 + 1, min(rows, int(round(y1 * rows))))
    c0 = max(0, min(cols - 1, int(round(x0 * cols))))
    c1 = max(c0 + 1, min(cols, int(round(x1 * cols))))
    thr = max(6, int((c1 - c0) * 0.03))
    active = [y for y in range(r0, r1) if bool(ink[y, c0:c1].sum() >= thr)]
    if not active:
        return None
    gap_px = max(2, int(round(_STEM_FIG_GAP_ALLOW * rows)))
    bands: list[tuple[float, float]] = []
    start = prev = active[0]
    for y in active[1:]:
        if y - prev <= gap_px:
            prev = y
            continue
        bands.append((start / rows, (prev + 1) / rows))
        start = prev = y
    bands.append((start / rows, (prev + 1) / rows))

    box_h = max(y1 - y0, 1e-6)
    mid = (y0 + y1) / 2
    scored: list[tuple[float, float, float]] = []
    for a, b in bands:
        h = b - a
        if h < _STEM_TEXT_BAND_H:
            continue
        center = (a + b) / 2
        # Prefer taller bands near the vertical middle — ask lines sit at the top,
        # option scraps at the bottom (2021 P1 Q12).
        edge = min(abs(center - mid) / (box_h * 0.5), 1.0)
        score = h * (1.35 - edge)
        scored.append((score, a, b))
    if not scored:
        # Only thin bands: keep the tallest raw band.
        a, b = max(bands, key=lambda t: t[1] - t[0])
        core_y0, core_y1 = a, b
    else:
        scored.sort(reverse=True)
        _score, core_y0, core_y1 = scored[0]
        # Absorb only the lower fringe of the band above (air / top interface labels),
        # not the whole ask-line when ask + labels share one ink band.
        for a, b in bands:
            if b <= core_y0 and core_y0 - b <= 0.025:
                # Keep ≤1.2% page above the band bottom — enough for "air", not the ask.
                fringe = max(a, b - 0.012)
                if b - fringe >= 0.004:
                    core_y0 = min(core_y0, fringe)
            if a >= core_y1 and a - core_y1 <= 0.025:
                fringe = min(b, a + 0.012)
                if fringe - a >= 0.004:
                    core_y1 = max(core_y1, fringe)
    if core_y1 - core_y0 < _STEM_FIG_MIN_H:
        return box

    pad_top, pad_bot = 0.004, 0.012
    seed_y0 = max(y0, core_y0 - pad_top)
    seed_y1 = min(y1, core_y1 + pad_bot)
    # Trim white inside the seed only — never grow (grow re-grabs the ask line).
    sr0 = max(0, min(rows - 1, int(round(seed_y0 * rows))))
    sr1 = max(sr0 + 1, min(rows, int(round(seed_y1 * rows))))
    sc0 = max(0, min(cols - 1, int(round(x0 * cols))))
    sc1 = max(sc0 + 1, min(cols, int(round(x1 * cols))))
    region = ink[sr0:sr1, sc0:sc1]
    if region.size == 0 or not region.any():
        return (x0, seed_y0, x1, seed_y1)
    used_rows = region.any(axis=1).nonzero()[0]
    used_cols = region.any(axis=0).nonzero()[0]
    margin = 0.005
    out_y0 = max(seed_y0, (sr0 + int(used_rows[0])) / rows - margin)
    out_y1 = min(seed_y1, (sr0 + int(used_rows[-1]) + 1) / rows + margin)
    return (
        max(0.0, (sc0 + int(used_cols[0])) / cols - margin),
        max(0.0, out_y0),
        min(1.0, (sc0 + int(used_cols[-1]) + 1) / cols + margin),
        min(1.0, out_y1),
    )


# Option A–D crops often grab the last stem words above the drawing
# (2021 P1 Chem Q21: "diol is" over Newman A). Peel thin top text bands only.
# Gap must stay small so a 1-line stem scrap does not merge into the Newman/Fischer.
_OPTION_STEM_LEAK_H = 0.014
_OPTION_FIG_GAP_ALLOW = 0.006
_OPTION_FIG_MIN_H = 0.035


def tighten_option_figure_box(ink: Any, box: Box) -> Box | None:
    """Drop a thin stem-line scrap glued on top of an option drawing; keep the structure.

    Prefer the Gemini/original box (before upward snap grow). Snap can pull more stem
    prose into the box and merge it with the drawing.
    """
    x0, y0, x1, y1 = (float(v) for v in box)
    if x1 - x0 < _MIN_FIGURE_W or y1 - y0 < _MIN_FIGURE_H:
        return None
    rows, cols = ink.shape
    if rows < 8 or cols < 8:
        return box

    r0 = max(0, min(rows - 1, int(round(y0 * rows))))
    r1 = max(r0 + 1, min(rows, int(round(y1 * rows))))
    c0 = max(0, min(cols - 1, int(round(x0 * cols))))
    c1 = max(c0 + 1, min(cols, int(round(x1 * cols))))
    thr = max(4, int((c1 - c0) * 0.025))
    active = [y for y in range(r0, r1) if bool(ink[y, c0:c1].sum() >= thr)]
    if not active:
        return None
    gap_px = max(2, int(round(_OPTION_FIG_GAP_ALLOW * rows)))
    bands: list[tuple[float, float]] = []
    start = prev = active[0]
    for y in active[1:]:
        if y - prev <= gap_px:
            prev = y
            continue
        bands.append((start / rows, (prev + 1) / rows))
        start = prev = y
    bands.append((start / rows, (prev + 1) / rows))

    core_y0, core_y1 = y0, y1
    def _band_span_frac(a: float, b: float) -> float:
        ra = max(0, min(rows - 1, int(round(a * rows))))
        rb = max(ra + 1, min(rows, int(round(b * rows))))
        region = ink[ra:rb, c0:c1]
        if region.size == 0 or not region.any():
            return 0.0
        used = region.any(axis=0).nonzero()[0]
        return float(used[-1] - used[0] + 1) / max(c1 - c0, 1)

    # Peel one or two thin top bands (stem leftovers) when a taller drawing remains.
    # Only wide text scraps — compact labels such as MeS sit above the ring and must stay
    # (2021 P1 Chem Q31 option C).
    for _ in range(2):
        if len(bands) < 2:
            break
        top_h = bands[0][1] - bands[0][0]
        rest_h = bands[-1][1] - bands[1][0]
        top_wide = _band_span_frac(*bands[0]) >= 0.42
        if top_h <= _OPTION_STEM_LEAK_H and rest_h >= _OPTION_FIG_MIN_H and top_wide:
            core_y0 = max(core_y0, bands[1][0] - 0.002)
            bands = bands[1:]
            continue
        break
    if core_y1 - core_y0 < _OPTION_FIG_MIN_H:
        return box

    seed_y0 = max(y0, core_y0)
    seed_y1 = min(y1, core_y1)
    # Never grow upward — only trim white inside the peeled seed.
    sr0 = max(0, min(rows - 1, int(round(seed_y0 * rows))))
    sr1 = max(sr0 + 1, min(rows, int(round(seed_y1 * rows))))
    region = ink[sr0:sr1, c0:c1]
    if region.size == 0 or not region.any():
        return (x0, seed_y0, x1, seed_y1)
    used_rows = region.any(axis=1).nonzero()[0]
    used_cols = region.any(axis=0).nonzero()[0]
    margin_x, margin_y = 0.006, 0.008
    out_y0 = max(seed_y0, (sr0 + int(used_rows[0])) / rows - margin_y)
    out_y1 = min(seed_y1, (sr0 + int(used_rows[-1]) + 1) / rows + margin_y)
    return (
        max(0.0, (c0 + int(used_cols[0])) / cols - margin_x),
        max(0.0, out_y0),
        min(1.0, (c0 + int(used_cols[-1]) + 1) / cols + margin_x),
        min(1.0, out_y1),
    )


def fit_option_figure_box(ink: Any, box: Box) -> Box | None:
    """Keep one option drawing: drop leftover stem text and the next-row scrap.

    2-column option grids (2021 P1 Chem Q31) sit close together, so a snap that
    grows downward grabs MeS from the option below, and a tall box keeps the lead
    line ("The correct option") above option B.
    """
    x0, y0, x1, y1 = (float(v) for v in box)
    if x1 - x0 < _MIN_FIGURE_W or y1 - y0 < _MIN_FIGURE_H:
        return None
    rows, cols = ink.shape
    if rows < 8 or cols < 8:
        return box
    r0 = max(0, min(rows - 1, int(round(y0 * rows))))
    r1 = max(r0 + 1, min(rows, int(round(y1 * rows))))
    c0 = max(0, min(cols - 1, int(round(x0 * cols))))
    c1 = max(c0 + 1, min(cols, int(round(x1 * cols))))
    thr = max(4, int((c1 - c0) * 0.025))
    active = [y for y in range(r0, r1) if bool(ink[y, c0:c1].sum() >= thr)]
    if not active:
        return None
    # Substituent labels (MeS / NO2) sit a little off the ring; keep them with the drawing.
    gap_px = max(2, int(round(0.016 * rows)))
    bands: list[tuple[int, int]] = []
    start = prev = active[0]
    for y in active[1:]:
        if y - prev <= gap_px:
            prev = y
            continue
        bands.append((start, prev))
        start = prev = y
    bands.append((start, prev))

    def band_ink(a: int, b: int) -> int:
        return int(ink[a : b + 1, c0:c1].sum())

    def band_span(a: int, b: int) -> float:
        region = ink[a : b + 1, c0:c1]
        if region.size == 0 or not region.any():
            return 0.0
        used = region.any(axis=0).nonzero()[0]
        return float(used[-1] - used[0] + 1) / max(c1 - c0, 1)

    # Drop a wide lead-line scrap glued above the structure.
    while len(bands) >= 2:
        a, b = bands[0]
        h = (b - a + 1) / rows
        rest = (bands[-1][1] - bands[1][0] + 1) / rows
        if h <= 0.030 and rest >= _OPTION_FIG_MIN_H and band_span(a, b) >= 0.42:
            bands = bands[1:]
            continue
        break

    groups: list[list[tuple[int, int]]] = [[bands[0]]]
    for band in bands[1:]:
        prev_end = groups[-1][-1][1]
        if band[0] - prev_end <= gap_px + 1:
            groups[-1].append(band)
        else:
            groups.append([band])
    best = max(groups, key=lambda g: sum(band_ink(a, b) for a, b in g))
    top = best[0][0]
    bot = best[-1][1]
    region = ink[top : bot + 1, c0:c1]
    if region.size == 0 or not region.any():
        return box
    used_rows = region.any(axis=1).nonzero()[0]
    used_cols = region.any(axis=0).nonzero()[0]
    margin_x, margin_y = 0.008, 0.010
    return (
        max(0.0, (c0 + int(used_cols[0])) / cols - margin_x),
        max(0.0, (top + int(used_rows[0])) / rows - margin_y),
        min(1.0, (c0 + int(used_cols[-1]) + 1) / cols + margin_x),
        min(1.0, (top + int(used_rows[-1]) + 1) / rows + margin_y),
    )


def _page_ink_and_labels(path: Path, page: int) -> tuple[Any, list[Box]]:
    import numpy as np

    with fitz.open(str(path)) as doc:
        pdf_page = doc[page - 1]
        rect = pdf_page.rect
        scale = (_INK_DPI / 72.0) if path.suffix == ".pdf" else min(1.0, 1000.0 / max(rect.width, 1.0))
        pix = pdf_page.get_pixmap(matrix=fitz.Matrix(scale, scale), colorspace=fitz.csGRAY, alpha=False)
        gray = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.stride)[:, : pix.width]
        labels: list[Box] = []
        if path.suffix == ".pdf":
            w, h = rect.width or 1.0, rect.height or 1.0
            for word in pdf_page.get_text("words") or []:
                if _LABEL_WORD_RE.match(str(word[4])):
                    labels.append((word[0] / w, word[1] / h, word[2] / w, word[3] / h))
    return gray < _INK_LEVEL, labels


def _page_option_letters(path: Path, page: int) -> list[tuple[str, Box]]:
    """Printed (A)–(H) letter boxes on a PDF page, used to keep 2-column option crops apart."""
    out: list[tuple[str, Box]] = []
    if path.suffix != ".pdf":
        return out
    with fitz.open(str(path)) as doc:
        if not 1 <= page <= doc.page_count:
            return out
        pdf_page = doc[page - 1]
        w, h = pdf_page.rect.width or 1.0, pdf_page.rect.height or 1.0
        for word in pdf_page.get_text("words") or []:
            token = str(word[4] or "").strip()
            m = re.fullmatch(r"\(([A-Ha-h1-4])\)", token)
            if not m:
                continue
            label = m.group(1).upper()
            if label.isdigit():
                label = chr(64 + int(label))
            out.append((label, (word[0] / w, word[1] / h, word[2] / w, word[3] / h)))
    return out


def clamp_option_figure_to_letters(box: Box, letters: list[tuple[str, Box]], place: str) -> Box:
    """Stop a 2-column option crop at the next-row letter so neighbour scraps stay out."""
    if not letters or not re.fullmatch(r"[A-H]", str(place or "")):
        return box
    x0, y0, x1, y1 = (float(v) for v in box)
    mine = [lab for let, lab in letters if let == place]
    if not mine:
        return box
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    letter = min(mine, key=lambda lab: abs((lab[0] + lab[2]) / 2 - cx) + abs((lab[1] + lab[3]) / 2 - cy))
    lx = (letter[0] + letter[2]) / 2
    ly = (letter[1] + letter[3]) / 2
    same_col = [
        lab
        for let, lab in letters
        if abs(((lab[0] + lab[2]) / 2) - lx) <= 0.08
    ]
    below = [lab for lab in same_col if (lab[1] + lab[3]) / 2 > ly + 0.03]
    above = [lab for lab in same_col if (lab[1] + lab[3]) / 2 < ly - 0.03]
    if below:
        nxt = min(below, key=lambda lab: lab[1])
        y1 = min(y1, float(nxt[1]) - 0.024)
    if above:
        prv = max(above, key=lambda lab: lab[3])
        # Keep this option's top substituent (MeS sits above the letter).
        y0 = max(y0, float(prv[3]) + 0.046)
    if y1 - y0 < _MIN_FIGURE_H or x1 - x0 < _MIN_FIGURE_W:
        return box
    return (x0, y0, x1, y1)


# Gap after the printed (A) so the letter is gone but O2N / MeS on the left stay.
_OPTION_LETTER_PEEL_PAD = 0.005
_OPTION_LETTER_CROP_MAX_H = 0.18


def peel_option_letter_from_figure_box(
    box: Box, letters: list[tuple[str, Box]], place: str = ""
) -> Box:
    """Cut the printed (A)–(H) off the left of an option drawing.

    The card already shows A./B./C./D., so the crop must start at the structure
    (2021 P1 Chem Q31).
    """
    if not letters:
        return box
    x0, y0, x1, y1 = (float(v) for v in box)
    want = str(place or "")
    hits: list[Box] = []
    for let, lab in letters:
        if want and re.fullmatch(r"[A-H]", want) and let != want:
            continue
        lx0, ly0, lx1, ly1 = (float(v) for v in lab)
        if ly1 <= y0 or ly0 >= y1:
            continue
        cx = (lx0 + lx1) / 2.0
        if cx < x0 - 0.012 or cx > x0 + 0.40 * max(x1 - x0, 1e-6):
            continue
        if lx1 <= x0 + 0.001:
            continue
        hits.append((lx0, ly0, lx1, ly1))
    if not hits and want and re.fullmatch(r"[A-H]", want):
        return peel_option_letter_from_figure_box(box, letters, "")
    if not hits:
        return box
    letter_right = max(lab[2] for lab in hits)
    new_x0 = letter_right + _OPTION_LETTER_PEEL_PAD
    if new_x0 <= x0 + 0.002 or x1 - new_x0 < _MIN_FIGURE_W:
        return box
    return (new_x0, y0, x1, y1)


# List-I / List-II rows print their label at the left of each drawing: (P), (Q), (1), (2), …
_ROW_LABEL_RE = re.compile(r"^\((?:[A-HP-T]|[1-9]|I{1,3}|IV|V)\)$")
_ROW_LABEL_PAD = 0.003


def _page_row_labels(path: Path, page: int) -> list[Box]:
    """Printed row labels ((P)–(T), (1)–(9), (A)–(H), (I)–(V)) on a PDF page's text layer."""
    out: list[Box] = []
    if path.suffix != ".pdf":
        return out
    with fitz.open(str(path)) as doc:
        if not 1 <= page <= doc.page_count:
            return out
        pdf_page = doc[page - 1]
        w, h = pdf_page.rect.width or 1.0, pdf_page.rect.height or 1.0
        for word in pdf_page.get_text("words") or []:
            if _ROW_LABEL_RE.match(str(word[4] or "").strip()):
                out.append((word[0] / w, word[1] / h, word[2] / w, word[3] / h))
    return out


def figure_row_band(seed: Box, labels: list[Box]) -> tuple[float, float] | None:
    """Top and bottom of the labelled row Gemini's box ``seed`` points at: from its own label
    to just above the next label in the same left gutter. None when the box is not in a labelled column.

    Stacked List-I pictures sit a few points apart, so snapping and refine grew (Q) down
    through (R) and (S) (2025 P1 Phys Q14).
    """
    sx0, sy0, sx1, sy1 = (float(v) for v in seed)
    gutter = sorted(
        (lab for lab in labels if sx0 - 0.10 <= (lab[0] + lab[2]) / 2 <= sx0 + 0.15 * max(sx1 - sx0, 1e-6)),
        key=lambda lab: lab[1],
    )
    if len(gutter) < 2:
        return None
    # The row's label sits level with the top of Gemini's box, or beside the middle of a short row.
    near = [lab for lab in gutter if sy0 - 0.03 <= lab[1] <= sy0 + 0.5 * min(sy1 - sy0, 0.12)]
    if not near:
        return None
    own = near[0]
    below = [lab for lab in gutter if lab[1] >= own[3]]
    above = [lab for lab in gutter if lab[3] <= own[1]]
    top = float(above[-1][3]) + _ROW_LABEL_PAD if above else 0.0
    # Labels printed level with the top of their drawing: nothing of this row sits far above its label.
    if abs(sy0 - float(own[1])) <= 0.02:
        top = max(top, float(own[1]) - 0.004)
    bottom = float(below[0][1]) - _ROW_LABEL_PAD if below else 1.0
    if not below and not above:
        return None
    if bottom - top < _MIN_FIGURE_H:
        return None
    return top, bottom


def stop_figure_at_next_row_label(box: Box, seed: Box, labels: list[Box]) -> Box:
    """``box`` cut to the labelled row of ``seed`` (see :func:`figure_row_band`); unchanged outside a labelled column."""
    band = figure_row_band(seed, labels)
    if band is None:
        return box
    x0, y0, x1, y1 = (float(v) for v in box)
    y0, y1 = max(y0, band[0]), min(y1, band[1])
    if y1 - y0 < _MIN_FIGURE_H:
        return box
    return (x0, y0, x1, y1)


def separate_sibling_figure_boxes(boxes: list[Box]) -> list[Box]:
    """Trim boxes of one place on one page so no two overlap; the upper one stops where the lower starts.

    Only boxes sharing most of their width are siblings in a column; side-by-side drawings stay as they are.
    """
    out = [tuple(float(v) for v in b) for b in boxes]
    order = sorted(range(len(out)), key=lambda i: (out[i][1], out[i][0]))
    for a_pos, i in enumerate(order):
        for j in order[a_pos + 1 :]:
            ax0, ay0, ax1, ay1 = out[i]
            bx0, by0, bx1, by1 = out[j]
            shared = min(ax1, bx1) - max(ax0, bx0)
            if shared <= 0.5 * min(ax1 - ax0, bx1 - bx0) or by0 >= ay1 or by0 <= ay0 + _MIN_FIGURE_H:
                continue
            out[i] = (ax0, ay0, ax1, by0 - _ROW_LABEL_PAD)
    return out  # type: ignore[return-value]


def crop_suggested_figures(paper_id: str, pages: list[int], figures: list[Any]) -> dict[str, Any]:
    """Cut Gemini's figure boxes out of the original page (pixels only), grouped by place.
    Boxes off the page, too small, too big, blank, or for an unknown place are skipped."""
    path = _original_file(paper_id)
    # Washed view pages are pictures; printed (A)–(D) live on the raw text layer.
    letter_path = _raw_original_file(paper_id) or path
    out: dict[str, Any] = {"text": [], "passage": [], "solution": [], "options": []}
    if path is None:
        return out
    with fitz.open(str(path)) as doc:
        page_count = doc.page_count
    allowed = [p for p in pages if 1 <= p <= page_count] or ([1] if path.suffix != ".pdf" else [])
    ink_cache: dict[int, tuple[Any, list[Box]]] = {}
    letter_cache: dict[int, list[tuple[str, Box]]] = {}
    row_label_cache: dict[int, list[Box]] = {}
    options: dict[int, list[str]] = {}
    kept: list[tuple[str, int, Box, str, bool, dict[str, Any]]] = []
    for fig in figures[:_MAX_FIGURE_BOXES]:
        data = fig.model_dump() if hasattr(fig, "model_dump") else dict(fig or {})
        place = figure_place(data.get("place"))
        box = figure_box_fraction(data.get("box_2d"))
        try:
            page = int(data.get("page") or 0)
        except (TypeError, ValueError):
            page = 0
        if page not in allowed and 1 <= page <= len(allowed):
            page = allowed[page - 1]
        if not place or box is None or page not in allowed:
            logger.info("Compare figure box skipped: %s", data)
            continue
        if page not in ink_cache:
            ink_cache[page] = _page_ink_and_labels(path, page)
            letter_cache[page] = _page_option_letters(letter_path or path, page)
            row_label_cache[page] = _page_row_labels(letter_path or path, page)
        ink, labels = ink_cache[page]
        grow = "lrtb"
        row_band = (
            figure_row_band(box, row_label_cache.get(page) or []) if place in ("text", "passage", "solution") else None
        )
        if row_band is not None:
            # A labelled row is bounded by its labels; the band tighten below would drop its thin
            # dashed axes (2025 P1 Phys Q14).
            seed = stop_figure_at_next_row_label(box, box, row_label_cache.get(page) or [])
            grow = "lr"
            try:
                import numpy as np

                masked = np.array(ink, copy=True)
                ink_rows = int(ink.shape[0])
                masked[: max(0, int(round(row_band[0] * ink_rows))), :] = False
                masked[min(ink_rows, int(round(row_band[1] * ink_rows))) :, :] = False
                snapped = snap_box_to_ink(masked, seed, labels, place=place)
            except Exception:
                snapped = seed
        # Stem/passage: tighten Gemini's box first so a loose snap cannot merge the ask
        # line + diagram + option scraps into one crop (2021 P1 Phys Q12).
        elif place == "solution":
            # A solution is several printed lines. Keeping only the tallest band
            # cuts the last reaction (2019 P2 Chem Q6). Snap the whole Sol. block.
            snapped = snap_box_to_ink(ink, box, labels, place=place)
        elif place in ("text", "passage"):
            tightened = tighten_stem_figure_box(ink, box)
            if tightened is not None:
                # Allow horizontal snap to recover clipped diagram edges without pulling back
                # peeled ask-line text above or option scraps below. A solution has no ask line,
                # and its structures' thin "=O" bonds fall under the band threshold (2025 P2 Chem Q6).
                grow = "lrtb" if place == "solution" else "lr"
                try:
                    import numpy as np

                    masked = np.array(ink, copy=True)
                    ink_rows = int(ink.shape[0])
                    r_top = max(0, min(ink_rows, int(round(tightened[1] * ink_rows)) - 1))
                    r_bot = max(r_top, min(ink_rows, int(round(tightened[3] * ink_rows)) + 1))
                    masked[:r_top, :] = False
                    masked[r_bot:, :] = False
                    snapped = snap_box_to_ink(masked, tightened, labels, place=place) or tightened
                except Exception:
                    snapped = tightened
            else:
                snapped = snap_box_to_ink(ink, box, labels, place=place)
        elif re.fullmatch(r"[A-H]", place or ""):
            # Peel stem scrap on Gemini's box first — upward snap grow merges "diol is" into the Newman.
            tightened_opt = tighten_option_figure_box(ink, box)
            seed = tightened_opt if tightened_opt is not None else box
            # Refine must not grow back into a peeled stem scrap or printed (A).
            grow = "rb"
            # Snap sides/bottom only: mask ink above the seed so stem prose cannot return.
            # Also clamp y0 — option V-margin alone can re-include the peeled stem line.
            try:
                import numpy as np

                masked = np.array(ink, copy=True)
                ink_rows = int(ink.shape[0])
                r_top = max(0, min(ink_rows, int(round(seed[1] * ink_rows)) - 1))
                masked[:r_top, :] = False
                snapped = snap_box_to_ink(masked, seed, labels, place=place)
            except Exception:
                snapped = snap_box_to_ink(ink, seed, labels, place=place)
            if snapped is None:
                snapped = seed
            else:
                snapped = (
                    snapped[0],
                    max(float(snapped[1]), float(seed[1]) - 0.003),
                    snapped[2],
                    snapped[3],
                )
            fitted = fit_option_figure_box(ink, snapped)
            if fitted is not None:
                snapped = fitted
            snapped = clamp_option_figure_to_letters(snapped, letter_cache.get(page) or [], place)
            # Ink trim / snap can put the printed (A) back inside the box. Peel last.
            peeled = peel_option_letter_from_figure_box(
                snapped, letter_cache.get(page) or [], place
            )
            if peeled[0] > snapped[0] + 0.001:
                fitted_letter = fit_option_figure_box(ink, peeled)
                if fitted_letter is not None:
                    snapped = (
                        max(float(fitted_letter[0]), float(peeled[0])),
                        float(fitted_letter[1]),
                        float(fitted_letter[2]),
                        float(fitted_letter[3]),
                    )
                else:
                    snapped = peeled
                snapped = clamp_option_figure_to_letters(
                    snapped, letter_cache.get(page) or [], place
                )
            else:
                snapped = peeled
        else:
            snapped = snap_box_to_ink(ink, box, labels, place=place)
        if snapped is None:
            logger.info("Compare figure box holds no drawing: %s", data)
            continue
        if place in ("text", "passage", "solution"):
            stopped = stop_figure_at_next_row_label(snapped, box, row_label_cache.get(page) or [])
            if stopped != snapped:
                snapped, grow = stopped, grow.replace("t", "").replace("b", "")
        # Reject boxes that ballooned into a watermark slab or two structures.
        # Option A–D: wide short Fischer / multi-structure rows are valid — only tall stacks
        # (two options in one box) or near-page slabs are dropped.
        sx0, sy0, sx1, sy1 = snapped
        sw, sh = sx1 - sx0, sy1 - sy0
        if re.fullmatch(r"[A-H]", place or ""):
            if sh >= _OPTION_CLUBBED_H or (sw >= _OPTION_PAGE_SLAB_W and sh >= _OPTION_PAGE_SLAB_H):
                logger.info("Compare option figure box looks clubbed/page slab: %s", data)
                continue
        elif place in ("text", "passage", "solution"):
            if text_figure_looks_clubbed(sw, sh) and not wide_drawing_without_prose(
                letter_path or path, page, snapped
            ):
                # The snap pulled in the ask line / option (A) around a wide figure; Gemini's own box,
                # only trimmed, keeps the drawing alone (2025 P2 Phys Q7).
                if text_figure_looks_clubbed(box[2] - box[0], box[3] - box[1]) and wide_drawing_without_prose(
                    letter_path or path, page, box
                ):
                    snapped, grow = box, ""
                else:
                    logger.info("Compare figure box looks clubbed/watermark slab (%.2f x %.2f): %s", sw, sh, data)
                    continue
        kept.append((place, page, snapped, grow, row_band is None, data))

    def sibling_group(place: str, page: int) -> tuple[str, int]:
        return ("option" if re.fullmatch(r"[A-H]", place) else place, page)

    # Sibling crops (List-I rows, stacked options) must not reach into each other.
    for group in {sibling_group(k[0], k[1]) for k in kept}:
        members = [i for i, k in enumerate(kept) if sibling_group(k[0], k[1]) == group]
        if len(members) < 2:
            continue
        separated = separate_sibling_figure_boxes([kept[i][2] for i in members])
        for i, sep in zip(members, separated):
            place, page, snapped, grow, refine, data = kept[i]
            if sep != snapped:
                kept[i] = (place, page, sep, grow.replace("b", ""), refine, data)
    for place, page, snapped, grow, refine, data in kept:
        try:
            crop = crop_original_page(
                paper_id, page, dict(zip(("x0", "y0", "x1", "y1"), snapped)), refine=refine, grow=grow
            )
        except (ValueError, OriginalMissingError) as exc:
            logger.warning("Compare figure crop failed (%s): %s", exc, data)
            continue
        if place in ("text", "passage", "solution"):
            out[place].append(crop["url"])
        else:
            options.setdefault(ord(place) - 65, []).append(crop["url"])
    if options:
        out["options"] = [options.get(i, []) for i in range(max(options) + 1)]
    return out


# Auto reaction-scheme crop (P0): printed pixels only — never invent chemistry.
# Extra bottom pad keeps (iii) reagents under arrows (2023 P1 Q37 lesson).
_SCHEME_BOTTOM_PAD = 0.018
# Keep two scheme lines together, but do not bridge the white gap before option drawings
# (2023 P1 Q37: scheme ~0.12–0.22, option structures ~0.24+).
_SCHEME_GAP_ALLOW = 0.022
_SCHEME_MIN_H = 0.040
_SCHEME_MAX_H = 0.28
_SCHEME_MIN_W = 0.32
_SCHEME_SIDE_INSET = 0.08
_SCHEME_CUE_RE = re.compile(
    r"(?i)\b(?:reaction\s+scheme|reaction\s+sequence|following\s+reaction|multistep\s+reaction)\b"
)
_SCHEME_WORD_RE = re.compile(r"(?i)^(?:scheme|sequence|scheme:)$")


def _page_words_frac(page: fitz.Page) -> list[tuple[float, float, float, float, str]]:
    """(x0, y0, x1, y1, word) as page fractions."""
    rect = page.rect
    w, h = rect.width or 1.0, rect.height or 1.0
    out: list[tuple[float, float, float, float, str]] = []
    for word in page.get_text("words") or []:
        try:
            out.append((word[0] / w, word[1] / h, word[2] / w, word[3] / h, str(word[4])))
        except (TypeError, ValueError, ZeroDivisionError, IndexError):
            continue
    return out


def _is_marking_scheme_word(
    words: list[tuple[float, float, float, float, str]], index: int
) -> bool:
    """True for the 'scheme' in 'marking scheme:' (instructions), not a reaction scheme."""
    _x0, y0, _x1, _y1, text = words[index]
    if not _SCHEME_WORD_RE.match(text):
        return False
    nearby = [
        w[4].lower()
        for w in words
        if abs(w[1] - y0) < 0.012 and w[4]
    ]
    blob = " ".join(nearby)
    if re.search(r"\bmarking\b", blob):
        return True
    if re.search(r"\bgiven\s+below\b|\breaction\b|\bfollowing\b", blob):
        return False
    return False


def _scheme_question_starts(
    words: list[tuple[float, float, float, float, str]],
) -> list[tuple[float, int, float]]:
    """(y, number, x) for printed question markers, including two-column booklets."""
    q_starts: list[tuple[float, int, float]] = []
    for x0, y0, _x1, _y1, text in words:
        if y0 > 0.92:
            continue
        n = 0
        m = _QUESTION_MARKER_RE.match(text)
        if m and (x0 < 0.3 or 0.5 <= x0 < 0.8):
            n = int(m.group(1))
        else:
            alt = re.match(r"^\*{0,2}(\d{1,3})\.?$", text)
            # Allen booklets print "62." at the left of each column, including the right column.
            if alt and (x0 < 0.22 or 0.48 <= x0 < 0.66):
                n = int(alt.group(1))
        if n > 0:
            q_starts.append((y0, n, x0))
    q_starts.sort()
    return q_starts


def _scheme_column_bounds(q_starts: list[tuple[float, int, float]], printed_number: int) -> tuple[float, float]:
    """Full width on a one-column page; the question's own column on a two-column booklet."""
    two_col = any(x >= 0.45 for _y, _n, x in q_starts) and any(x < 0.45 for _y, _n, x in q_starts)
    if not two_col:
        return 0.0, 1.0
    hit = next((x for _y, n, x in q_starts if n == printed_number), 0.0)
    if hit >= 0.45:
        return 0.50, 0.98
    return 0.02, 0.50


def _scheme_window_on_page(
    page: fitz.Page, printed_number: int = 0, card_text: str = ""
) -> tuple[float, float, float, float] | None:
    """(y_after_lead, y_before_options, x0, x1) for a reaction-scheme stem, or None if unsure."""
    words = _page_words_frac(page)
    if not words:
        return None
    q_starts = _scheme_question_starts(words)
    col_x0, col_x1 = _scheme_column_bounds(q_starts, int(printed_number or 0))

    def region_for_number(num: int) -> tuple[float, float] | None:
        hits = [i for i, (_y, n, _x) in enumerate(q_starts) if n == num]
        if not hits and num >= 10:
            # FIITJEE text layer sometimes splits Q.37 → "Q.3" (seen on 2023 P1 p29).
            prefix = num // 10
            hits = [i for i, (_y, n, _x) in enumerate(q_starts) if n == prefix]
        if not hits:
            return None
        i = hits[0]
        y0 = q_starts[i][0]
        # The next question in the other column can sit above this one. Stay in this column.
        later = [
            y
            for y, _n, x in q_starts
            if y > y0 + 0.01 and ((col_x1 - col_x0) >= 0.9 or col_x0 <= x < col_x1)
        ]
        y1 = later[0] if later else 0.95
        return y0, y1

    region = region_for_number(int(printed_number)) if printed_number > 0 else None
    # Slot numbers (37/38) often differ from subject-local print (Q.3 / Q.4). When the
    # exact marker is missing, use a real reaction-scheme cue (never "marking scheme").
    if region is None:
        cue_y = None
        for i, (_x0, y0, _x1, y1, text) in enumerate(words):
            if not _SCHEME_WORD_RE.match(text):
                continue
            if _is_marking_scheme_word(words, i):
                continue
            cue_y = y1
            break
        if cue_y is None and _SCHEME_CUE_RE.search(card_text or ""):
            for _x0, y0, _x1, y1, text in words:
                if text.lower() in ("reaction", "sequence") and y0 < 0.9:
                    cue_y = y1
                    break
        if cue_y is not None:
            above = [y for y, _n, x in q_starts if y <= cue_y + 0.01 and col_x0 <= x < col_x1]
            below = [y for y, _n, x in q_starts if y > cue_y + 0.02 and col_x0 <= x < col_x1]
            region = (above[-1] if above else max(0.02, cue_y - 0.08), below[0] if below else 0.95)

    if region is None:
        return None
    ry0, ry1 = region

    lead_y = None
    for i, (x0, y0, _x1, y1, text) in enumerate(words):
        if y0 < ry0 - 0.005 or y0 > min(ry1, ry0 + 0.22):
            continue
        if not (col_x0 <= x0 < col_x1):
            continue
        if _SCHEME_WORD_RE.match(text) and not _is_marking_scheme_word(words, i):
            lead_y = max(lead_y or 0.0, y1)
        elif text.lower() in ("reaction", "following", "consider", "given", "below"):
            lead_y = max(lead_y or 0.0, y1)
    if lead_y is None:
        # Lead line is often the first text row after the Q marker.
        first_rows = [
            y1
            for x0, y0, _x1, y1, _t in words
            if ry0 - 0.005 <= y0 <= ry0 + 0.06 and col_x0 <= x0 < col_x1
        ]
        lead_y = max(first_rows) if first_rows else ry0 + 0.02

    opt_y = None
    numbered_y = None
    letter_y = None
    for x0, y0, _x1, _y1, text in words:
        if y0 <= lead_y + 0.015 or y0 >= ry1:
            continue
        if not (col_x0 <= x0 < col_x1):
            continue
        # JEE Main booklets print (1)–(4). (A)–(D) under a drawing are structure labels,
        # not the choices (2026 Main 23 Jan Q64). Advanced still ends at (A)–(D).
        if re.match(r"^\([1-4]\)$", text):
            numbered_y = y0 if numbered_y is None else min(numbered_y, y0)
        elif _OPTION_WORD_RE.match(text):
            letter_y = y0 if letter_y is None else min(letter_y, y0)
    if numbered_y is not None:
        opt_y = numbered_y
    elif letter_y is not None:
        opt_y = letter_y
    if opt_y is None:
        opt_y = min(ry1, lead_y + 0.22)
    if opt_y - lead_y < 0.045:
        return None
    return float(lead_y), float(opt_y), float(col_x0), float(col_x1)


def _ink_row_clusters(
    ink: Any, y0: float, y1: float, *, gap_allow: float = _SCHEME_GAP_ALLOW
) -> list[tuple[float, float]]:
    """Merged vertical ink bands (page fractions) inside [y0, y1]."""
    rows, cols = ink.shape
    r0 = max(0, min(rows - 1, int(round(y0 * rows))))
    r1 = max(r0 + 1, min(rows, int(round(y1 * rows))))
    xs = int(cols * _SCHEME_SIDE_INSET)
    xe = int(cols * (1.0 - _SCHEME_SIDE_INSET))
    thr = max(18, int(cols * 0.022))
    active = [y for y in range(r0, r1) if bool(ink[y, xs:xe].sum() >= thr)]
    if not active:
        return []
    gap_px = max(2, int(round(gap_allow * rows)))
    clusters: list[tuple[float, float]] = []
    start = prev = active[0]
    for y in active[1:]:
        if y - prev <= gap_px:
            prev = y
            continue
        clusters.append((start / rows, (prev + 1) / rows))
        start = prev = y
    clusters.append((start / rows, (prev + 1) / rows))
    return clusters


def scheme_figure_looks_bad(sw: float, sh: float) -> bool:
    """True when a scheme crop is blank-sized or a near-page slab — not a printed scheme strip.

    Wide short strips (2023 P1 Q37/Q38 ~0.8×0.11) are valid; ``text_figure_looks_clubbed``
    would reject them as page-wide watermark bands.
    """
    if sw < _SCHEME_MIN_W or sh < _SCHEME_MIN_H or sh > _SCHEME_MAX_H:
        return True
    if sw >= 0.95 and sh >= 0.20:
        return True
    if sh >= _TEXT_PAGE_SLAB_H:
        return True
    return False


def find_reaction_scheme_box(
    ink: Any,
    y_lead: float,
    y_options: float,
    labels: list[Box] | None = None,
    *,
    bottom_pad: float = _SCHEME_BOTTOM_PAD,
    x0: float = 0.06,
    x1: float = 0.94,
) -> Box | None:
    """Ink-box the printed scheme between the lead sentence and the options.

    Prefers the topmost substantial band (scheme sits under the lead; option
    structure drawings sit lower). Pads the bottom so (iii) reagents are not clipped.
    """
    y0 = max(0.0, float(y_lead) + 0.002)
    y1 = min(1.0, float(y_options) - 0.006)
    if y1 - y0 < _SCHEME_MIN_H:
        return None
    col_x0 = max(0.0, min(0.9, float(x0)))
    col_x1 = max(col_x0 + 0.2, min(1.0, float(x1)))
    # A two-column booklet prints the next question beside this one. Ignore that ink.
    if col_x1 - col_x0 < 0.9:
        try:
            import numpy as np

            ink = np.array(ink, copy=True)
            cols = int(ink.shape[1])
            ink[:, : max(0, int(round(col_x0 * cols)))] = False
            ink[:, min(cols, int(round(col_x1 * cols))) :] = False
        except Exception:
            pass
    clusters = _ink_row_clusters(ink, y0, y1)
    scored: list[tuple[float, float, float, float]] = []
    for a, b in clusters:
        h = b - a
        if h < _SCHEME_MIN_H or h > _SCHEME_MAX_H:
            continue
        dist = max(0.0, a - y0)
        scored.append((dist, -h, a, b))
    if not scored:
        # Soft fallback: whole window ink trim (still refuses blank / page slabs).
        seed = (max(_SCHEME_SIDE_INSET, col_x0), y0, min(1.0 - _SCHEME_SIDE_INSET, col_x1), min(1.0, y1 + bottom_pad))
        snapped = snap_box_to_ink(ink, seed, labels, place="text")
        if snapped is None:
            return None
        sw, sh = snapped[2] - snapped[0], snapped[3] - snapped[1]
        if scheme_figure_looks_bad(sw, sh):
            return None
        return snapped
    scored.sort()
    _dist, _neg_h, a, b = scored[0]
    # Keep only the near-lead cluster when a later option-structure band also scores.
    near = [(d, nh, aa, bb) for d, nh, aa, bb in scored if d <= 0.055]
    if near:
        near.sort()
        _dist, _neg_h, a, b = near[0]
    # Hard ceiling: never grow into option drawings under the scheme (snap reach is 0.05).
    cap_y1 = min(float(y_options) - 0.010, b + max(0.0, float(bottom_pad)))
    box_y0 = max(y0, a - 0.008)
    seed = (col_x0, box_y0, col_x1, cap_y1)
    # Mask ink below the scheme so snap cannot expand into A–D structure plates.
    rows = int(getattr(ink, "shape", (0, 0))[0] or 0)
    ink_for_snap = ink
    if rows > 0:
        try:
            import numpy as np

            ink_for_snap = np.array(ink, copy=True)
            r_cap = max(0, min(rows, int(round(cap_y1 * rows)) + 1))
            ink_for_snap[r_cap:, :] = False
            r_top = max(0, min(rows, int(round(max(0.0, float(y_lead)) * rows))))
            ink_for_snap[:r_top, :] = False
        except Exception:
            ink_for_snap = ink
    # Only keep Q-number labels above the scheme — option (A) labels sit lower and
    # would shove the left edge into "Styrene" if snap first grew downward.
    scheme_labels = [lab for lab in (labels or []) if lab[3] <= float(y_lead) + 0.025]
    snapped = snap_box_to_ink(ink_for_snap, seed, scheme_labels, place="text")
    if snapped is None:
        return None
    # Keep a generous left margin for lead words / boxed schemes; clamp bottom hard.
    x0 = min(float(snapped[0]), max(col_x0, 0.12 if col_x1 - col_x0 >= 0.9 else col_x0 + 0.04))
    x1 = min(col_x1, max(float(snapped[2]), x0 + min(_SCHEME_MIN_W, col_x1 - col_x0 - 0.02)))
    y_top = max(float(y_lead) + 0.001, min(float(snapped[1]), box_y0))
    y_bot = min(cap_y1, max(float(snapped[3]), b + bottom_pad * 0.65))
    padded = (max(0.0, x0), max(0.0, y_top), min(1.0, x1), min(1.0, y_bot))
    sw, sh = padded[2] - padded[0], padded[3] - padded[1]
    if scheme_figure_looks_bad(sw, sh):
        return None
    return tuple(float(v) for v in padded)


def auto_crop_reaction_scheme(
    paper_id: str,
    *,
    page: int | None = None,
    pages: list[int] | None = None,
    printed_number: int = 0,
    card_text: str = "",
    occurrence: int = 0,
    same_number_count: int = 1,
) -> dict[str, Any]:
    """Find the printed reaction scheme on the attached PDF and crop it (pixels only).

    Tries locate pages when ``page`` / ``pages`` are omitted. Never invents chemistry.
    """
    path = _raw_original_file(paper_id) or _original_file(paper_id)
    if path is None:
        raise OriginalMissingError(ORIGINAL_MISSING_MESSAGE)
    if path.suffix != ".pdf":
        return {"ok": False, "reason": "not_pdf", "url": ""}

    try_pages: list[int] = []
    if page and int(page) > 0:
        try_pages.append(int(page))
    for p in pages or []:
        try:
            n = int(p)
        except (TypeError, ValueError):
            continue
        if n > 0 and n not in try_pages:
            try_pages.append(n)
    if not try_pages:
        located = locate_question_local(
            paper_id, int(printed_number or 0), card_text or "", occurrence, same_number_count
        )
        for p in located.get("pages") or []:
            try:
                n = int(p)
            except (TypeError, ValueError):
                continue
            if n > 0 and n not in try_pages:
                try_pages.append(n)
    if not try_pages:
        return {"ok": False, "reason": "page_not_found", "url": ""}

    last_reason = "no_scheme_ink"
    with fitz.open(str(path)) as doc:
        page_count = doc.page_count
    for pno in try_pages:
        if not 1 <= pno <= page_count:
            last_reason = "bad_page"
            continue
        # Window from the raw text layer (washed view often has no words).
        with fitz.open(str(path)) as doc:
            window = _scheme_window_on_page(doc[pno - 1], int(printed_number or 0), card_text or "")
        if window is None:
            last_reason = "no_scheme_window"
            continue
        y_lead, y_options, col_x0, col_x1 = window
        ink, labels = _page_ink_and_labels(path, pno)
        box = find_reaction_scheme_box(ink, y_lead, y_options, labels, x0=col_x0, x1=col_x1)
        if box is None:
            last_reason = "no_scheme_ink"
            continue
        try:
            # Top/bottom stay inside the lead line and the option drawings.
            # Two-column crops must not grow across the divider into the other question.
            crop = crop_original_page(
                paper_id,
                pno,
                {"x0": box[0], "y0": box[1], "x1": box[2], "y1": box[3]},
                grow="" if box[2] - box[0] < 0.7 else "lr",
            )
        except (ValueError, OriginalMissingError) as exc:
            last_reason = str(exc)[:120]
            continue
        return {
            "ok": True,
            "reason": "cropped",
            "page": pno,
            "box": {"x0": box[0], "y0": box[1], "x1": box[2], "y1": box[3]},
            "y_lead": y_lead,
            "y_options": y_options,
            **crop,
        }
    return {"ok": False, "reason": last_reason, "url": ""}


_SIBLING_COL_JOIN = 0.06
_SIBLING_ROW_JOIN = 0.014
_SIBLING_ROW_REACH = 0.04
_SIBLING_MIN_GAP = 0.015
_SIBLING_PAD = 0.008


def _runs(flags: Any, join: int) -> list[tuple[int, int]]:
    """[start, end) runs of true entries, merging runs separated by at most ``join`` false entries."""
    out: list[tuple[int, int]] = []
    start = prev = None
    for i, on in enumerate(flags):
        if not on:
            continue
        if start is None:
            start = prev = i
        elif i - prev <= join + 1:
            prev = i
        else:
            out.append((start, prev + 1))
            start = prev = i
    if start is not None:
        out.append((start, prev + 1))
    return out


def find_sibling_figure_box(ink: Any, sibling: Box, side: str = "auto") -> Box | None:
    """Box of the separate drawing printed beside ``sibling`` in the same band (Configuration I | II).

    Only a block as tall as a drawing counts; a text line beside the figure is refused. Pixels only.
    """
    rows, cols = ink.shape
    sx0, sy0, sx1, sy1 = (float(v) for v in sibling)
    r0 = max(0, int(sy0 * rows))
    r1 = min(rows, max(r0 + 1, int(round(sy1 * rows))))
    band_h = r1 - r0
    if band_h < 8:
        return None
    col_ink = ink[r0:r1].sum(axis=0) >= 2
    clusters = _runs(col_ink, max(1, int(_SIBLING_COL_JOIN * cols)))
    min_gap = int(_SIBLING_MIN_GAP * cols)
    sib_w = max(1, int((sx1 - sx0) * cols))
    right = [c for c in clusters if c[0] >= int(sx1 * cols) + min_gap]
    left = [c for c in clusters if c[1] <= int(sx0 * cols) - min_gap]
    order = {"right": [right[:1]], "left": [left[-1:]]}.get(side, [right[:1], left[-1:]])
    reach = int(_SIBLING_ROW_REACH * rows)
    for pick in order:
        if not pick:
            continue
        ca, cb = pick[0]
        if not 0.4 <= (cb - ca) / sib_w <= 2.5:
            continue
        ya, yb = max(0, r0 - reach), min(rows, r1 + reach)
        row_ink = ink[ya:yb, ca:cb].sum(axis=1) >= 1
        runs = [(a + ya, b + ya) for a, b in _runs(row_ink, max(1, int(_SIBLING_ROW_JOIN * rows)))]
        runs = [r for r in runs if min(r[1], r1) - max(r[0], r0) > 0]
        if not runs:
            continue
        top, bottom = max(runs, key=lambda r: min(r[1], r1) - max(r[0], r0))
        if bottom - top < 0.5 * band_h:
            continue
        # Trim columns to the ink of the chosen rows so a caption beside the band is not pulled in.
        used = ink[top:bottom, ca:cb].sum(axis=0) >= 1
        spans = _runs(used, max(1, int(_SIBLING_COL_JOIN * cols)))
        if not spans:
            continue
        ca, cb = ca + spans[0][0], ca + spans[-1][1]
        return (
            max(0.0, ca / cols - _SIBLING_PAD),
            max(0.0, top / rows - _SIBLING_PAD),
            min(1.0, cb / cols + _SIBLING_PAD),
            min(1.0, bottom / rows + _SIBLING_PAD),
        )
    return None


def _sibling_box_from_url(paper_id: str, url: str, doc: fitz.Document) -> tuple[int, Box] | None:
    """(page, box) of a picture already on the card: an original-page crop or a Mathpix link of this PDF."""
    clean = str(url or "").replace("\\&", "&").replace("&amp;", "&").strip()
    if CROP_URL_PREFIX in clean and "?" in clean:
        query = parse_qs(clean.split("?", 1)[1])
        try:
            page = int(query["page"][0])
            box = tuple(float(query[k][0]) for k in ("x0", "y0", "x1", "y1"))
        except (KeyError, ValueError, IndexError):
            return None
        return (page, box) if 1 <= page <= doc.page_count else None
    mp = _mathpix_box(clean)
    if not mp or mp[0] in _institute_picture_ids(paper_id):
        return None
    picture_id, page, x, y, w, h = mp
    mapped = _mapped_mathpix_page(_read_meta(paper_id).get("parts") or [], picture_id, page)
    if mapped is None:
        return None
    page = mapped
    if not 1 <= page <= doc.page_count or w <= 0 or h <= 0:
        return None
    rect = doc[page - 1].rect
    s = 72.0 / _MATHPIX_DPI
    return page, (
        max(0.0, x * s / rect.width),
        max(0.0, y * s / rect.height),
        min(1.0, (x + w) * s / rect.width),
        min(1.0, (y + h) * s / rect.height),
    )


def crop_sibling_figure(paper_id: str, sibling_url: str, side: str = "auto") -> dict[str, Any]:
    """Crop the drawing printed beside a picture the card already shows (its caption was read as text)."""
    raw = _raw_original_file(paper_id) or _original_file(paper_id)
    if raw is None:
        raise OriginalMissingError(ORIGINAL_MISSING_MESSAGE)
    if raw.suffix != ".pdf":
        return {"ok": False, "reason": "not_pdf", "url": ""}
    with fitz.open(str(raw)) as doc:
        found = _sibling_box_from_url(paper_id, sibling_url, doc)
    if not found:
        return {"ok": False, "reason": "sibling_not_on_original", "url": ""}
    page, sibling = found
    view = _original_file(paper_id)
    ink, _labels = _page_ink_and_labels(view if view is not None and view.suffix == ".pdf" else raw, page)
    box = find_sibling_figure_box(ink, sibling, side)
    if box is None:
        return {"ok": False, "reason": "no_sibling_drawing", "url": "", "page": page}
    crop = crop_original_page(
        paper_id, page, {"x0": box[0], "y0": box[1], "x1": box[2], "y1": box[3]}, refine=False
    )
    return {
        "ok": True,
        "reason": "cropped",
        "page": page,
        "box": {"x0": box[0], "y0": box[1], "x1": box[2], "y1": box[3]},
        **crop,
    }


_OPTION_LABEL_RE = re.compile(r"^\s*(?:\(\s*[A-Za-z1-9]\s*\)|[A-Da-d][.)])\s*")


def _labelled_options(raw: Any) -> str:
    """The card hides a stored "(A) " prefix, so drop it before adding our own label."""
    options = [_OPTION_LABEL_RE.sub("", str(o or ""), count=1) for o in raw or []]
    return "\n".join(f"({chr(65 + i)}) {o}" for i, o in enumerate(options) if o.strip())


def _real_suggested_options(raw: list[Any]) -> list[str]:
    """A bare "(A)" is a drawing Gemini could not write; it must not blank the card's option."""
    options = [str(o or "") for o in raw or []]
    cleaned = [o if _OPTION_LABEL_RE.sub("", o, count=1).strip() else "" for o in options]
    return cleaned if any(cleaned) else []


_SMILES_RE = re.compile(r"<smiles>.*?</smiles>", re.IGNORECASE | re.DOTALL)
_RAW_PICTURE_RE = re.compile(r"\\includegraphics|!\[[^\]]*\]\(|/api/official-pyq/original/crops/", re.IGNORECASE)
_RAW_TEX_RE = re.compile(r"\$|\\[A-Za-z]{2,}")
# Same rule as officialPyqDrawnCheck.js. Lower case only: "OR" / "AND" / "NOR" alone are logic-gate options.
_CUT_WORD_RE = re.compile(r"(?<![A-Za-z])(and|or|nor)$")
_CODE_PAIR_COMMA_RE = re.compile(r"(?:\u2192|->)\s*[A-Z0-9]{1,4}\s*,$")


def _cut_off_tail(drawn: Any, comma: bool) -> str:
    t = re.sub(r"\s+", " ", str(drawn or "")).strip()
    word = _CUT_WORD_RE.search(t)
    if word and t[: word.start()].strip():
        return word.group(1)
    if re.search(r"\S\s*&$", t):
        return "&"
    if comma and re.search(r"\S\s*,$", t) and not _CODE_PAIR_COMMA_RE.search(t):
        return ","
    return ""


def _cut_off_problems(body: dict[str, Any]) -> list[str]:
    """Drawn options / question that stop on "and", "or", "," or "&": the rest is missing (2013 P2 Q31 A, D)."""
    out = []
    for i, opt in enumerate(body.get("drawn_options") or []):
        tail = _cut_off_tail(opt, True)
        if tail:
            out.append(f"option {chr(65 + i)} stops at \u201c{tail}\u201d \u2014 the rest of the option is missing")
    tail = _cut_off_tail(body.get("drawn_text"), False)
    if tail:
        out.append(f"the question stops at \u201c{tail}\u201d \u2014 the rest of the question is missing")
    return out


def _screen_problems(body: dict[str, Any]) -> list[str]:
    """What a student would see wrong on the card: problems the app already found,
    raw code left in the drawn text (complete pictures are drawn as [picture]),
    and options cut off after "and"."""
    found = [str(p).strip() for p in body.get("screen_problems") or [] if str(p or "").strip()][:4]
    drawn = "\n".join(
        [str(body.get("drawn_passage") or ""), str(body.get("drawn_text") or ""), str(body.get("drawn_solution") or "")]
        + [str(o or "") for o in body.get("drawn_options") or []]
    )
    if _SMILES_RE.search(str(body.get("card_solution") or body.get("drawn_solution") or "")):
        found.append("the solution still draws structures from scan codes (SMILES)")
    page_blob = "\n".join(
        [
            str(body.get("card_text") or ""),
            str(body.get("passage_text") or ""),
            str(body.get("card_solution") or ""),
            *[str(o or "") for o in body.get("options") or []],
        ]
    )
    if re.search(r"\\square|□", page_blob):
        found.append("a symbol the scan could not read is still a blank box")
    if re.search(r"\\end\{(?:array|bmatrix|pmatrix)\}[\s\S]{0,48}\\frac\{[^}]+\}\{0\}", page_blob):
        found.append("a printed matrix was read as a fraction over zero")
    if re.search(r"\^\{\s*/\s*\d", page_blob):
        found.append("an exponent was read without its leading digit")
    drawn = _SMILES_RE.sub(" ", drawn)
    if not found and _RAW_PICTURE_RE.search(drawn):
        found.append("a picture line is broken, so the card shows \\includegraphics code instead of the picture")
    elif not found and _RAW_TEX_RE.search(drawn):
        found.append("raw code or a formula that does not draw shows on the card")
    found.extend(p for p in _cut_off_problems(body) if p not in found)
    return found[:6]


def _compare_prompt(body: dict[str, Any], pages: list[int]) -> str:
    opts = _labelled_options(body.get("options")) or "(no options)"
    answer = str(body.get("answer_key") or "").strip() or "(none on card)"
    figure = "yes" if body.get("has_figure") else "no"
    passage = str(body.get("passage_text") or "").strip()
    subject = str(body.get("subject") or "").strip()
    page_note = (
        f"The images are page(s) {', '.join(str(p) for p in pages)} of the original paper, in that order."
        if pages
        else "The image is the original page (page 1)."
    )
    where = f" in the {subject} part" if subject else ""
    drawn_text = str(body.get("drawn_text") or "").strip()
    drawn_passage = str(body.get("drawn_passage") or "").strip()
    drawn_opts = _labelled_options(body.get("drawn_options"))
    drawn_block = (
        "--- the same card AS DRAWN for students (math flattened to plain text) ---\n"
        + (f"passage: {drawn_passage}\n" if drawn_passage else "")
        + f"question: {drawn_text}\n"
        + (f"options:\n{drawn_opts}\n" if drawn_opts else "")
        if drawn_text or drawn_passage
        else ""
    )
    problems = _screen_problems(body)
    problem_block = (
        "--- problems the app already found on the card as drawn ---\n"
        + "".join(f"- {p}\n" for p in problems)
        if problems
        else ""
    )
    drawn_rules = (
        "- Judge the card by what students SEE (the AS DRAWN text), not only the stored LaTeX. "
        "There a complete picture shows as [picture]. Raw code left in the drawn text "
        "(\\includegraphics, a picture address, $ signs, \\frac or other backslash commands, "
        "unmatched { }), text or a formula that stops mid-way, or a figure printed on the page "
        "that the card does not draw are all differences: verdict 'differs' even if the words "
        "match (kind other, missing_text or missing_figure).\n"
        "- The AS DRAWN text is what students see. Superscripts/subscripts appear inline there "
        "(Fe2+, 10−2, KMnO4) and no spaces around + − × = is normal — not a difference. But "
        "words, numbers, units or formulas glued together there that the page separates "
        "(e.g. drawn '0.03MKMnO4', page '0.03 M KMnO4') ARE a difference: report wrong_symbol "
        "and fix the LaTeX with ~ between the parts, e.g. $0.03~\\mathrm{M}~\\mathrm{KMnO}_{4}$.\n"
        if drawn_block
        else ""
    )
    passage_block = (
        f"--- shared passage / question stem (printed once above this question) ---\n{passage}\n"
        if passage
        else "--- shared passage --- (none on card)\n"
    )
    passage_rules = (
        "- Compare the WHOLE card: the shared passage (paragraph / 'Question Stem' printed before the "
        "question), the question text, the options and the figure. Report a passage problem as "
        "wrong_passage: text missing from it, text from another passage or another question inside it, "
        "or this question's own line repeated inside it.\n"
        "- suggested_passage: the WHOLE corrected passage (not only the changed part), in the card's "
        "LaTeX style, without the question lines. Leave empty if it matches or you are unsure.\n"
        if passage
        else "- If the page prints a passage / 'Question Stem' for this question and the card has none, "
        "report wrong_passage and put the passage in suggested_passage.\n"
    )
    return (
        f"{page_note} Find printed question number {body.get('printed_number')}{where}. "
        "If no question with that number is printed there, find the question whose text matches "
        "the card. If it continues onto the next image, include that part.\n\n"
        "Compare it with this EXTRACTED CARD (LaTeX allowed):\n"
        f"{passage_block}"
        f"--- question text ---\n{body.get('card_text') or ''}\n"
        f"--- options ---\n{opts}\n"
        f"--- solution on card ---\n{str(body.get('card_solution') or '').strip() or '(none on card)'}\n"
        f"--- answer key on card ---\n{answer}\n"
        f"--- card has a figure --- {figure}\n"
        f"{drawn_block}"
        f"{problem_block}\n"
        "Rules:\n"
        f"{passage_rules}"
        f"{drawn_rules}"
        "- verdict 'matches' only if the card says the same thing as the page AND draws cleanly "
        "for students. Ignore LaTeX vs plain formatting that renders the same, line breaks, and "
        "the question-number prefix. If problems are listed above, the verdict is 'differs'.\n"
        "- Check that the question text and EVERY option are complete, word for word and formula "
        "for formula, against the page. An option that stops early - e.g. ends in 'and', 'or', ',' "
        "or '&' where the page prints a second formula or more words after it (page '[Cr(NH3)5Cl]Cl2 "
        "and [Cr(NH3)4Cl2]Cl', card '[Cr(NH3)5Cl]Cl2 and') - is missing_text: verdict 'differs', and "
        "give every option, complete and copied from the page, in suggested_options.\n"
        "- verdict 'differs' with a short list of concrete differences: missing text, wrong "
        "number/unit/symbol, wrong option, wrong alignment of reactions/tables/lists, missing "
        "figure, or extra_card if this card is not a real question on the page.\n"
        "- verdict 'not_found' if the question is not on these images.\n"
        "- suggested_text / suggested_options: the WHOLE corrected question text / every option "
        "(not only the changed part), keeping the card's LaTeX where it was right. Only text you "
        "can read on the page. Never invent. Leave a field empty if that part matches or you are "
        "unsure. Use $...$ for math. Inside math put ~ between a number and its unit and between "
        "unit words, e.g. $105~\\mathrm{kcal}~\\mathrm{mol}^{-1}$. A table is one plain "
        "\\begin{tabular} with & and \\\\ rows. Copy every \\includegraphics{...} and ![](...) line "
        "from the card into the suggested text or passage unchanged; never drop a picture "
        "(unless you give figure boxes for that part, see below).\n"
        "- If an option is a drawing (structure, graph, diagram) you cannot write as text, leave "
        "suggested_options empty and give figure boxes instead. Never return only the letters (A), (B), (C), (D).\n"
        "- figures: only when a difference is about drawings (a figure, chemical structure, graph, "
        "circuit or reaction scheme that the card is missing, draws broken or as wrong/incomplete "
        "SMILES, or splits into broken text). For each part that needs it - place 'text' (question), "
        "'passage', 'solution', or option letter 'A'-'D' - box EVERY drawing of that part; the app cuts the boxes "
        "out of the page and they replace that part's old pictures and SMILES. page = the page number "
        "of the image it is on. box_2d = [ymin, xmin, ymax, xmax] scaled 0-1000, around the whole "
        "drawing with its printed labels (e.g. Q, R, S under structures) but never the option letter "
        "(A) or the question number. Leave a small margin so CHO / CH2OH / bond tips are not clipped. "
        "A reaction scheme (arrows, reagents, structures) is ONE box. "
        "Drawings side by side in one option (Fischer projections with 'and') are ONE wide box for "
        "that option letter — never one box for A+B+C+D stacked. Order boxes as read. Leave figures "
        "empty if the card already draws every picture right.\n"
        "- If the card shows a blank box (\\square or □), a matrix read as \\frac{...}{0}, an exponent "
        "written ^{/3}, or a determinant whose rows were lost, verdict 'differs'. Copy the printed "
        "question and every option from the page into suggested_text and suggested_options. "
        "If the printed solution is unreadable on the card, box that question's own Sol. only "
        "(place 'solution', kind missing_figure): from the Sol. line through the last line of that "
        "solution, with a small margin, and do not include the next question.\n"
        "Copy every subscript and superscript exactly as printed. [Au(CN)2]- is not [Au(CN)4]-.\n"
        "- If the problems above say a structure is drawn from the scan's structure code (SMILES), "
        "verdict 'differs' (kind missing_figure) and give figure boxes for EVERY printed structure "
        "drawing of each part that has <smiles> on the card (each option on its own, place 'A'-'D'; "
        "solution structures use place 'solution'), "
        "even when the code looks right: the printed drawing (stereo, wedges, Newman / sawhorse "
        "projections, condensed formulas) is what students must see.\n"
        "- With figure boxes for the question text or passage, write [figure] in suggested_text / "
        "suggested_passage where each boxed drawing goes (in box order) and leave out the words that "
        "are inside the drawing (reagents, labels).\n"
        "- printed_answer: if the page prints an answer key for this question (often 'ANSWER : X' under "
        "it, sometimes at the very bottom of the page or the top of the next image), copy it exactly as "
        "printed; otherwise leave it empty. A card answer key that is missing or differs from the printed "
        "one is a difference (kind wrong_option, verdict 'differs'). Do not judge the answer key unless "
        "the page prints one.\n"
        "Return JSON only."
    )


_SHORT_ANSWER_NOTE = (
    "\n\nYour last answer was cut off. Answer again in under 300 words: verdict and at most 4 "
    "short differences. Leave suggested_text, suggested_options and suggested_passage empty; "
    "figures may stay."
)


def _compare_sync(parts: list[Any], prompt: str) -> CompareVerdict:
    """Long suggestions (SMILES, tables) can run past max_output_tokens; then ask once for a short answer."""
    for attempt in range(2):
        response = _generate(
            retry_timeout=True,
            model=COMPARE_MODEL,
            contents=[*parts, prompt if attempt == 0 else prompt + _SHORT_ANSWER_NOTE],
            config=types.GenerateContentConfig(
                max_output_tokens=_MAX_OUTPUT_TOKENS,
                response_mime_type="application/json",
                response_schema=CompareVerdict,
                thinking_config=types.ThinkingConfig(thinking_budget=0, include_thoughts=False),
                http_options=types.HttpOptions(timeout=_COMPARE_TIMEOUT_MS),
            ),
        )
        try:
            parsed = _parse_model_json(_response_text(response), CompareVerdict)
        except ValueError:
            if attempt == 0:
                logger.warning("Compare answer was cut off; asking again for a short answer")
                continue
            raise
        assert isinstance(parsed, CompareVerdict)
        return parsed
    raise RuntimeError("unreachable")


def needs_figure_boxes(verdict: CompareVerdict) -> bool:
    """Gemini says a drawing is missing (or writes [figure]) but gave no box to cut it from."""
    if verdict.figures:
        return False
    if any(str(d.kind).strip().lower() == "missing_figure" for d in verdict.differences):
        return True
    return "[figure]" in f"{verdict.suggested_text}\n{verdict.suggested_passage}"


def _figure_boxes_prompt(body: dict[str, Any], pages: list[int], verdict: CompareVerdict) -> str:
    page_note = (
        f"The images are page(s) {', '.join(str(p) for p in pages)} of the original paper, in that order."
        if pages
        else "The image is the original page (page 1)."
    )
    subject = str(body.get("subject") or "").strip()
    where = f" in the {subject} part" if subject else ""
    missing = "\n".join(f"- {d.detail}" for d in verdict.differences if d.detail)[:800]
    return (
        f"{page_note} Find printed question number {body.get('printed_number')}{where}; its text starts: "
        f"{str(body.get('card_text') or '')[:300]}\n\n"
        f"A check of this question found drawings that the card is missing:\n{missing}\n\n"
        "Box ONLY the printed drawings (figure, diagram, graph, circuit, structure, reaction scheme) "
        "of this question. place = 'text' for a drawing in the question, 'passage' for one in a shared "
        "paragraph, 'solution' for one in the printed solution, or option letter 'A'-'D'. page = the page "
        "number of the image it is on. box_2d = [ymin, xmin, ymax, xmax] scaled 0-1000, around the whole "
        "drawing with its printed labels, with a small margin, but never the question number, an option "
        "letter or lines of question text. Return an empty list if you cannot see such a drawing. "
        "Never invent. Return JSON only."
    )


def _figure_boxes_sync(parts: list[Any], prompt: str) -> list[CompareFigure]:
    response = _generate(
        retry_timeout=True,
        model=COMPARE_MODEL,
        contents=[*parts, prompt],
        config=types.GenerateContentConfig(
            max_output_tokens=_MAX_OUTPUT_TOKENS,
            response_mime_type="application/json",
            response_schema=FigureBoxes,
            thinking_config=types.ThinkingConfig(thinking_budget=0, include_thoughts=False),
            http_options=types.HttpOptions(timeout=_COMPARE_TIMEOUT_MS),
        ),
    )
    parsed = _parse_model_json(_response_text(response), FigureBoxes)
    assert isinstance(parsed, FigureBoxes)
    return parsed.figures


async def compare_question(body: dict[str, Any]) -> dict[str, Any]:
    paper_id = str(body.get("paper_id") or "")
    path = _original_file(paper_id)
    if path is None:
        raise OriginalMissingError(ORIGINAL_MISSING_MESSAGE)
    if not gemini_key_present():
        raise GeminiKeyMissingError(GEMINI_KEY_MISSING_MESSAGE)
    number = int(body.get("printed_number") or body.get("go_to") or 0)
    if path.suffix == ".pdf":
        find_text = f"{body.get('passage_text') or ''}\n{body.get('card_text') or ''}"
        # Text-layer locate uses the raw upload; page pictures use the washed file.
        locate_path = _raw_original_file(paper_id) or path
        pages = await _pages_for_question(
            locate_path,
            paper_id,
            number,
            find_text,
            int(body.get("occurrence") or 0),
            int(body.get("same_number_count") or 1),
        )
        # Solution structures often sit on the next page of a solutions booklet.
        if pages and re.search(r"<smiles\b", str(body.get("card_solution") or ""), re.I):
            try:
                with fitz.open(str(path)) as doc:
                    extra = int(pages[-1]) + 1
                    if 1 <= extra <= doc.page_count and extra not in pages:
                        pages = list(pages) + [extra]
            except Exception:
                pass
        if not pages:
            return {
                "verdict": "not_found",
                "differences": [
                    {"kind": "extra_card", "detail": f"Question {number} was not found in the original paper."}
                ],
                "suggested_text": "",
                "suggested_options": [],
                "pages": [],
                "model": COMPARE_MODEL,
            }
        images = await asyncio.to_thread(_render_pages, path, pages)
    else:
        pages = []
        images = [(path.read_bytes(), _IMAGE_SUFFIXES[path.suffix])]
    parts = [types.Part.from_bytes(data=data, mime_type=mime) for data, mime in images]
    verdict = await asyncio.to_thread(_compare_sync, parts, _compare_prompt(body, pages))
    kind = verdict.verdict.strip().lower()
    if kind not in ("matches", "differs", "not_found"):
        kind = "differs" if verdict.differences else "matches"
    if kind == "matches" and verdict.differences:
        kind = "differs"
    differences = [d.model_dump() for d in verdict.differences][:8]
    problems = _screen_problems(body)
    if kind == "matches" and problems:
        kind = "differs"
        differences = [
            {"kind": "card_problem", "detail": f"The words match the original, but {p}."} for p in problems
        ]
    figures: dict[str, Any] = {"text": [], "passage": [], "solution": [], "options": []}
    if kind == "differs" and needs_figure_boxes(verdict):
        try:
            verdict.figures = await asyncio.to_thread(
                _figure_boxes_sync, parts, _figure_boxes_prompt(body, pages, verdict)
            )
        except Exception as exc:  # the main verdict still stands without boxes
            logger.warning("Compare figure-box follow-up failed: %s", exc)
    if kind == "differs" and verdict.figures:
        figures = await asyncio.to_thread(crop_suggested_figures, paper_id, pages, verdict.figures)
    return {
        "verdict": kind,
        "text_matches": bool(problems) and all(d.get("kind") == "card_problem" for d in differences),
        "differences": differences,
        "suggested_text": verdict.suggested_text.strip() if kind == "differs" else "",
        "suggested_options": _real_suggested_options(verdict.suggested_options) if kind == "differs" else [],
        "suggested_passage": verdict.suggested_passage.strip() if kind == "differs" else "",
        "suggested_figures": figures,
        "printed_answer": verdict.printed_answer.strip() if kind != "not_found" else "",
        "pages": pages,
        "model": COMPARE_MODEL,
    }


async def compare_count(paper_id: str, card_numbers: list[int]) -> dict[str, Any]:
    path = _original_file(paper_id)
    if path is None:
        raise OriginalMissingError(ORIGINAL_MISSING_MESSAGE)
    if path.suffix != ".pdf":
        return {"original_count": None, "message": "A single page image cannot give the full question count."}
    if not gemini_key_present():
        raise GeminiKeyMissingError(GEMINI_KEY_MISSING_MESSAGE)
    mapped = await page_map(paper_id)
    printed = sorted({int(n) for n in mapped.get("by_number", {}).keys() if str(n).isdigit()})
    total = int(mapped.get("total_questions") or len(printed))
    cards = sorted({int(n) for n in card_numbers if int(n) > 0})
    original_set = set(printed) if printed else set(range(1, total + 1))
    return {
        "original_count": total,
        "card_count": len(card_numbers),
        "missing": sorted(original_set - set(cards)),
        "extra": sorted(set(cards) - original_set),
        "model": COMPARE_MODEL,
    }


def _printed_question_number(token: str, x: float | None = None, page_width: float = 0.0) -> int:
    """Printed question number. A bare '6.' counts only at the left margin; '2' inside a formula does not."""
    text = str(token or "").strip()
    named = re.fullmatch(r"\*?Q\.?\s*(\d{1,2})\.?", text, re.I)
    if named:
        return int(named.group(1))
    dotted = re.fullmatch(r"(\d{1,2})\.", text)
    if not dotted:
        return 0
    if x is not None and page_width > 0 and x >= page_width * 0.22:
        return 0
    return int(dotted.group(1))


def _page_footer_y(page: fitz.Page) -> float:
    """Top of the booklet footer, as a page fraction. Content stops above it."""
    height = float(page.rect.height) or 1.0
    footer = 0.90
    for word in page.get_text("words"):
        token = str(word[4] or "")
        if float(word[1]) < height * 0.82:
            continue
        if "FIITJEE" in token.upper() or token.lower().startswith("www."):
            footer = min(footer, float(word[1]) / height - 0.012)
    visual = _visual_footer_limit(page)
    if visual is not None:
        footer = min(footer, visual)
    return max(0.80, footer)


def _page_header_bottom(page: fitz.Page) -> float:
    height = float(page.rect.height) or 1.0
    bottom = 0.055
    for word in page.get_text("words"):
        if float(word[1]) > height * 0.08:
            continue
        token = str(word[4] or "")
        if "JEE" in token.upper() or "ADVANCED" in token.upper():
            bottom = max(bottom, float(word[3]) / height + 0.008)
    return min(0.09, bottom)


def printed_solution_boxes(
    path: Path, printed_number: int, pages: list[int]
) -> list[dict[str, float | int]]:
    """Boxes of one printed Sol. block, including a continuation onto the next page.

    Uses the PDF text layer only. Returns [] when that Sol. line is not on these pages.
    """
    if printed_number <= 0 or not pages:
        return []
    with fitz.open(str(path)) as doc:
        wanted = [p for p in pages if 1 <= p <= doc.page_count]
        if not wanted:
            return []
        # A solution that starts near the foot of the last located page continues below.
        last = wanted[-1]
        if last < doc.page_count and last + 1 not in wanted:
            wanted = wanted + [last + 1]
        start_page = 0
        start_y = 0.0
        current = 0
        # The Sol. line can open the next page, so keep the question number from the page before.
        first = wanted[0]
        if first > 1:
            prev = doc[first - 2]
            prev_w = float(prev.rect.width) or 1.0
            for word in sorted(prev.get_text("words"), key=lambda w: (float(w[1]), float(w[0]))):
                number = _printed_question_number(str(word[4] or ""), float(word[0]), prev_w)
                if number:
                    current = number
        for page_no in wanted:
            page = doc[page_no - 1]
            height = float(page.rect.height) or 1.0
            width = float(page.rect.width) or 1.0
            words = sorted(page.get_text("words"), key=lambda w: (float(w[1]), float(w[0])))
            for word in words:
                token = str(word[4] or "").strip()
                number = _printed_question_number(token, float(word[0]), width)
                if number:
                    current = number
                    continue
                if re.fullmatch(r"Sol\.?", token, re.I) and current == printed_number:
                    start_page = page_no
                    start_y = max(0.0, float(word[1]) / height)
                    break
            if start_page:
                break
        if not start_page:
            return []
        boxes: list[dict[str, float | int]] = []
        for page_no in range(start_page, doc.page_count + 1):
            page = doc[page_no - 1]
            height = float(page.rect.height) or 1.0
            y0 = start_y if page_no == start_page else _page_header_bottom(page)
            stop = _page_footer_y(page)
            words = sorted(page.get_text("words"), key=lambda w: (float(w[1]), float(w[0])))
            ended = False
            for word in words:
                y = float(word[1]) / height
                if y <= y0 + 0.004:
                    continue
                token = str(word[4] or "").strip()
                if token.upper().startswith("SECTION") or _printed_question_number(
                    token, float(word[0]), float(page.rect.width) or 1.0
                ):
                    stop = min(stop, y - 0.006)
                    ended = True
                    break
            if stop - y0 >= 0.02:
                boxes.append({"page": page_no, "x0": 0.08, "y0": round(y0, 4), "x1": 0.94, "y1": round(stop, 4)})
            if ended or page_no >= wanted[-1]:
                break
            # Continue only when this page ran to the footer and the next page opens with the rest of the solution.
            if stop < _page_footer_y(page) - 0.01:
                break
            if page_no >= doc.page_count or _page_starts_new_question(doc[page_no]):
                break
        return boxes


def _page_starts_new_question(page: fitz.Page) -> bool:
    """True when the next page opens a new question or section instead of continuing the Sol."""
    height = float(page.rect.height) or 1.0
    width = float(page.rect.width) or 1.0
    header = _page_header_bottom(page)
    for word in sorted(page.get_text("words"), key=lambda w: (float(w[1]), float(w[0]))):
        y = float(word[1]) / height
        if y <= header:
            continue
        if y > 0.20:
            return False
        token = str(word[4] or "").strip()
        if token.upper().startswith("SECTION"):
            return True
        if _printed_question_number(token, float(word[0]), width):
            return True
    return False


def crop_printed_solution(
    paper_id: str,
    printed_number: int,
    pages: list[int] | None = None,
    card_text: str = "",
    occurrence: int = 0,
    same_number_count: int = 1,
) -> dict[str, Any]:
    """Crop the printed Sol. block from the original PDF. Pixels only; nothing is redrawn."""
    path = _raw_original_file(paper_id) or _original_file(paper_id)
    if path is None:
        raise OriginalMissingError(ORIGINAL_MISSING_MESSAGE)
    if path.suffix != ".pdf":
        return {"ok": False, "urls": [], "boxes": []}
    located = [int(p) for p in (pages or []) if int(p) > 0]
    try:
        from official_pyq_booklet_crops import booklet_printed_solution

        # Two-column booklets continue a solution in the next column, not across the page.
        in_booklet = booklet_printed_solution(
            paper_id, int(printed_number), located, card_text, occurrence, same_number_count
        )
    except OriginalMissingError:
        raise
    except Exception:  # noqa: BLE001 - fall back to the general locator
        in_booklet = None
    if in_booklet is not None:
        return in_booklet
    if not located:
        located = locate_question_local(
            paper_id, printed_number, card_text, occurrence, same_number_count
        ).get("pages") or []
    boxes = printed_solution_boxes(path, int(printed_number), [int(p) for p in located])
    urls: list[str] = []
    for box in boxes:
        saved = crop_original_page(paper_id, int(box["page"]), box, refine=False)
        url = str(saved.get("url") or "")
        if url:
            urls.append(url)
    return {"ok": bool(urls), "urls": urls, "boxes": boxes}
