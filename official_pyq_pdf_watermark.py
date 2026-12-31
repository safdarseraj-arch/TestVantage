"""Remove explicitly marked PDF watermark artifacts without changing the printed content."""
from __future__ import annotations

import re

import fitz

_START = re.compile(rb"/Artifact\s*<<(?:(?!>>).)*?/Subtype\s*/Watermark(?:(?!>>).)*?>>\s*BDC", re.S)
_TOKEN = re.compile(rb"\b(?:BDC|BMC|EMC)\b")


def remove_tagged_watermarks(doc: fitz.Document, page_index: int | None = None) -> int:
    """Remove /Artifact /Subtype /Watermark sections from page content streams."""
    removed = 0
    seen: set[int] = set()
    if not getattr(doc, "is_pdf", False):
        return 0
    for page in (doc if page_index is None else [doc[page_index]]):
        for xref in page.get_contents():
            if xref in seen:
                continue
            seen.add(xref)
            data = doc.xref_stream(xref)
            if b"/Watermark" not in data:
                continue
            out = bytearray()
            pos = 0
            count = 0
            while True:
                start = _START.search(data, pos)
                if not start:
                    break
                depth = 1
                end = None
                for token in _TOKEN.finditer(data, start.end()):
                    if token.group() == b"EMC":
                        depth -= 1
                        if depth == 0:
                            end = token.end()
                            break
                    else:
                        depth += 1
                if end is None:
                    break
                body = data[start.end() : end - 3]
                # Only remove a self-contained graphics block; never disturb surrounding state.
                if len(re.findall(rb"(?<!\S)q(?!\S)", body)) != len(re.findall(rb"(?<!\S)Q(?!\S)", body)):
                    out.extend(data[pos:end])
                    pos = end
                    continue
                out.extend(data[pos : start.start()])
                out.extend(b"\n")
                pos = end
                count += 1
            if count:
                out.extend(data[pos:])
                doc.update_stream(xref, bytes(out))
                removed += count
    return removed


def remove_tagged_watermarks_from_page_copy(page: fitz.Page) -> fitz.Document | None:
    """A one-page copy without tagged watermarks, or None when the page has none."""
    doc = page.parent
    if not any(b"/Watermark" in doc.xref_stream(x) for x in page.get_contents()):
        return None
    copy = fitz.open()
    copy.insert_pdf(doc, from_page=page.number, to_page=page.number)
    if remove_tagged_watermarks(copy):
        return copy
    copy.close()
    return None


def repeated_footer_banner(doc: fitz.Document, page_index: int) -> fitz.Rect | None:
    """A wide image banner repeated at the bottom of several pages, such as a publisher advertisement."""
    if not getattr(doc, "is_pdf", False) or doc.page_count < 2:
        return None
    page = doc[page_index]
    rect = page.rect

    def candidates(pg):
        out = []
        r = pg.rect
        for im in pg.get_image_info(xrefs=True):
            b = fitz.Rect(im["bbox"])
            if (
                im.get("xref")
                and b.width >= r.width * 0.6
                and b.height <= r.height * 0.15
                and b.y0 >= r.y0 + r.height * 0.84
                and b.y1 <= r.y1 + 2
            ):
                out.append((im["xref"], b))
        return out

    for xref, box in candidates(page):
        linked = any(
            link.get("uri") and (fitz.Rect(link["from"]) & box).get_area() > box.get_area() * 0.5
            for link in page.get_links()
        )
        if linked:
            return fitz.Rect(rect.x0, box.y0, rect.x1, rect.y1)
        for other in (page_index - 1, page_index + 1, page_index - 2, page_index + 2):
            if not 0 <= other < doc.page_count:
                continue
            for other_xref, other_box in candidates(doc[other]):
                if other_xref == xref and abs(other_box.y0 - box.y0) < 3:
                    return fitz.Rect(rect.x0, box.y0, rect.x1, rect.y1)
    return None
