/**
 * Re-read the stored original paper PDF with Mathpix and fill only real gaps
 * (empty / placeholder stems, missing figures). Never invents text or drawings.
 */

import { extractWithMathpixClient } from './mathpixClient.js'
import { paperItemsFromMathpixOcr, countMathpixQuestionMarkers } from './mathpixQuestionSplit.js'
import { splitOcrInWorker } from './officialPyqSplitWorker.js'
import {
  getOfficialPyqPendingPaper,
  getOfficialPyqPendingOcrText,
  updateOfficialPyqPendingPaper,
} from './officialPyqPendingStore.js'
import {
  isOfficialPyqPlaceholder,
  officialPyqSlotNumber,
  officialPyqExpectedTotal,
} from './officialPyqMissingSlots.js'
import { formatOfficialPyqStoredNotes } from './pyqGeminiExtract.js'
import { getOfficialPyqOriginalStatus } from './officialPyqOriginalCompare.js'

const FIGURE_MARKUP =
  /\\includegraphics(?:\[[^\]]*])?\{[^}]+\}|!\[[^\]]*]\([^)]+\)|cdn\.mathpix\.com|\/api\/official-pyq\/original\/crops\//i
const MENTIONS_FIGURE =
  /\b(?:figure|diagram|shown in the|as shown|see (?:the )?fig|following reaction|reaction sequence(?: given below)?|consider the following reaction|following reaction scheme)\b/i

/** @param {unknown} q */
function cardText(q) {
  return String(q?.text ?? q?.stem ?? '').trim()
}

/** @param {unknown} q */
function cardHasFigure(q) {
  const blob = [
    cardText(q),
    String(q?.passageText ?? ''),
    ...(Array.isArray(q?.options) ? q.options.map((o) => String(o ?? '')) : []),
  ].join('\n')
  return FIGURE_MARKUP.test(blob)
}

/** @param {string} text */
function extractFigureMarkup(text) {
  const s = String(text ?? '')
  const out = []
  const re =
    /\\includegraphics(?:\[[^\]]*])?\{[^}]+\}|!\[[^\]]*]\([^)]+\)/gi
  let m
  while ((m = re.exec(s))) out.push(m[0])
  return out
}

/**
 * Fill only empty/placeholder cards, or inject figures into cards that mention a
 * figure but have none. Leaves filled stems alone.
 * @param {unknown[]} existing
 * @param {unknown[]} incoming
 */
export function fillOfficialPyqGapsFromIncoming(existing, incoming) {
  const bySlot = new Map()
  /** @type {unknown[]} */
  const orphanFilled = []
  ;(Array.isArray(existing) ? existing : []).forEach((q, i) => {
    const slot = officialPyqSlotNumber(q, i)
    if (!(slot > 0)) return
    const prev = bySlot.get(slot)
    if (!prev) {
      bySlot.set(slot, q)
      return
    }
    const prevEmpty = isOfficialPyqPlaceholder(prev) || !cardText(prev)
    const nextEmpty = isOfficialPyqPlaceholder(q) || !cardText(q)
    // Prefer a real stem over a placeholder when two cards share a slot
    // (align/pack corruption). Never silently drop a filled stem.
    if (prevEmpty && !nextEmpty) {
      bySlot.set(slot, q)
      return
    }
    if (!prevEmpty && nextEmpty) return
    if (!prevEmpty && !nextEmpty) orphanFilled.push(q)
  })

  let stemsFilled = 0
  let figuresFilled = 0

  ;(Array.isArray(incoming) ? incoming : []).forEach((q, i) => {
    const slot = officialPyqSlotNumber(q, i)
    if (!(slot > 0)) return
    const nextText = cardText(q)
    if (!nextText) return
    const prev = bySlot.get(slot)
    const next = {
      ...q,
      pyqSlot: slot,
      questionNumber: slot,
      printedNumber: Number(q?.printedNumber ?? q?.questionNumber ?? slot) || slot,
      placeholder: false,
      id: prev?.id || q?.id,
    }

    if (!prev || isOfficialPyqPlaceholder(prev) || !cardText(prev)) {
      bySlot.set(slot, { ...(prev || {}), ...next })
      stemsFilled += 1
      return
    }

    if (cardHasFigure(prev) || !cardHasFigure(next)) return
    const prevBlob = [
      cardText(prev),
      String(prev?.passageText ?? ''),
      ...(Array.isArray(prev?.options) ? prev.options.map((o) => String(o ?? '')) : []),
    ].join('\n')
    if (!MENTIONS_FIGURE.test(prevBlob) && !/\[figure\]/i.test(prevBlob)) return

    const figs = extractFigureMarkup(
      [nextText, String(q?.passageText ?? ''), ...(Array.isArray(q?.options) ? q.options : [])].join(
        '\n',
      ),
    )
    if (!figs.length) return
    const stem = cardText(prev)
    const withFigs = /\[figure\]/i.test(stem)
      ? stem.replace(/\[figure\]/gi, figs.join('\n'))
      : `${stem}\n${figs.join('\n')}`
    bySlot.set(slot, {
      ...prev,
      text: withFigs,
      placeholder: false,
      figureSource: 'saved_pdf_mathpix',
    })
    figuresFilled += 1
  })

  // Park colliding filled stems into still-empty slots (do not invent text).
  for (const orphan of orphanFilled) {
    if (!cardText(orphan)) continue
    let parked = false
    const maxSlot = Math.max(0, ...bySlot.keys(), orphanFilled.length + bySlot.size)
    for (let slot = 1; slot <= Math.max(maxSlot, bySlot.size + orphanFilled.length); slot += 1) {
      const prev = bySlot.get(slot)
      if (prev && !isOfficialPyqPlaceholder(prev) && cardText(prev)) continue
      bySlot.set(slot, {
        ...orphan,
        pyqSlot: slot,
        questionNumber: slot,
        placeholder: false,
      })
      parked = true
      break
    }
    if (!parked) {
      const slot = Math.max(0, ...bySlot.keys()) + 1
      bySlot.set(slot, {
        ...orphan,
        pyqSlot: slot,
        questionNumber: slot,
        placeholder: false,
      })
    }
  }

  const questions = Array.from(bySlot.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, q]) => q)
  return { questions, stemsFilled, figuresFilled }
}

/**
 * Download the original PDF already stored for Compare / Auto-fix.
 * @param {string} paperId
 */
export async function fetchStoredOriginalPdfFile(paperId) {
  let res
  try {
    res = await fetch(`/api/official-pyq/original/${encodeURIComponent(paperId)}/file`)
  } catch {
    return { ok: false, error: 'Hybrid AI (port 8000) is not running. Press F5, then try again.' }
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null)
    const detail = data?.detail
    const message =
      String(detail?.message || (typeof detail === 'string' ? detail : '') || '').trim() ||
      'No original PDF is stored for this paper. Attach the source / official PDF first.'
    if (res.status === 404 && /not found/i.test(message) && !detail?.code) {
      return {
        ok: false,
        error:
          'Hybrid AI needs a restart for “Fix gaps from saved PDF”. Press F5, keep the bottom panel open, then try again.',
      }
    }
    return { ok: false, error: message }
  }
  const blob = await res.blob()
  const status = await getOfficialPyqOriginalStatus(paperId).catch(() => null)
  const fileName = String(status?.file_name || 'original.pdf')
  const file = new File([blob], fileName, { type: 'application/pdf' })
  return { ok: true, file, fileName }
}

/**
 * Mathpix the saved original PDF and fill only gaps that OCR actually returned.
 * @param {string} paperId
 * @param {{ onProgress?: (pct: number, label?: string) => void, signal?: AbortSignal }} [opts]
 */
export async function healOfficialPyqGapsFromSavedPdf(paperId, opts = {}) {
  const onProgress = opts.onProgress
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper) return { ok: false, error: 'Paper not found.' }
  if (paper.status === 'published') {
    return { ok: false, error: 'Unpublish first, then fix gaps from the saved PDF.' }
  }

  onProgress?.(4, 'Checking saved PDF…')
  const status = await getOfficialPyqOriginalStatus(paperId).catch(() => null)
  if (!status?.available) {
    return {
      ok: false,
      error:
        'No original PDF on file yet. Attach the source / official PDF under Compare, then try again.',
    }
  }
  if (status.kind && status.kind !== 'pdf') {
    return {
      ok: false,
      error: 'The stored original is a page image, not a full PDF. Attach the full paper PDF first.',
    }
  }

  onProgress?.(10, 'Loading saved PDF…')
  const fetched = await fetchStoredOriginalPdfFile(paperId)
  if (!fetched.ok) return fetched

  onProgress?.(18, 'Mathpix re-reading saved PDF…')
  let ocr
  try {
    ocr = await extractWithMathpixClient(fetched.file, {
      signal: opts.signal,
      onProgress: (pct) => onProgress?.(18 + Math.round(Number(pct || 0) * 0.45), 'Mathpix re-reading saved PDF…'),
    })
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Mathpix re-read of the saved PDF failed.',
    }
  }
  const visionText = String(ocr?.text || '').trim()
  if (visionText.length < 80) {
    return { ok: false, error: 'Mathpix returned almost no text from the saved PDF.' }
  }

  onProgress?.(68, 'Splitting new OCR for gaps only…')
  const paperMeta = {
    exam: paper.exam,
    year: paper.year,
    session: paper.session,
    paperLabel: paper.paperLabel,
    sourceLabel: paper.sourceLabel,
  }
  /** @type {unknown[]} */
  let incoming = []
  try {
    incoming = await splitOcrInWorker(visionText, paperMeta, { signal: opts.signal })
  } catch (workerErr) {
    if (workerErr instanceof DOMException && workerErr.name === 'AbortError') throw workerErr
    incoming = paperItemsFromMathpixOcr(visionText, { paperMeta })
  }

  const beforeGaps = (Array.isArray(paper.questions) ? paper.questions : []).filter((q) =>
    isOfficialPyqPlaceholder(q),
  ).length
  const { questions, stemsFilled, figuresFilled } = fillOfficialPyqGapsFromIncoming(
    paper.questions,
    incoming,
  )

  const oldOcr = getOfficialPyqPendingOcrText(paper.id) || String(paper.preparedText || '')
  const oldMarkers = countMathpixQuestionMarkers(oldOcr)
  const newMarkers = countMathpixQuestionMarkers(visionText)
  const preferNewOcr = newMarkers > oldMarkers || visionText.length > oldOcr.length + 400
  const nextPrepared = preferNewOcr ? visionText : oldOcr.length >= 80 ? oldOcr : visionText

  const notes = formatOfficialPyqStoredNotes({
    fileName: fetched.fileName || status.file_name,
    summaryLine: `Saved-PDF Mathpix re-read: filled ${stemsFilled} empty stem(s), ${figuresFilled} missing figure(s); markers ${oldMarkers} → ${newMarkers}.`,
    pdfText: '',
    visionText: preferNewOcr ? visionText : oldOcr.length >= 80 ? oldOcr : visionText,
  })

  onProgress?.(88, 'Saving filled gaps…')
  let saved = updateOfficialPyqPendingPaper(paperId, {
    questions,
    preparedText: nextPrepared,
    notes: [String(paper.notes || '').trim(), notes].filter(Boolean).join('\n\n'),
    expectedQuestionCount: officialPyqExpectedTotal({ ...paper, preparedText: nextPrepared }) || paper.expectedQuestionCount,
  })
  if (!saved) return { ok: false, error: 'Could not save the healed paper.' }

  onProgress?.(94, 'Keeping Mathpix pictures local…')
  try {
    const { keepPaperPicturesLocal } = await import('./officialPyqOriginalCompare.js')
    await keepPaperPicturesLocal(paperId)
  } catch {
    /* local picture keep is best-effort */
  }

  let quality = null
  try {
    const { persistOfficialPyqQualityRun } = await import('./officialPyqLocalQuality.js')
    quality = persistOfficialPyqQualityRun(paperId)
  } catch {
    quality = null
  }

  // Quality / admin-facts align can reopen a hole; re-apply gap-only fill from the
  // OCR we just split so a previously filled stem is not left empty.
  const afterQuality = getOfficialPyqPendingPaper(paperId) || saved
  const repairedGaps = fillOfficialPyqGapsFromIncoming(afterQuality.questions, incoming)
  let stemsFilledFinal = stemsFilled + repairedGaps.stemsFilled
  let figuresFilledFinal = figuresFilled + repairedGaps.figuresFilled
  if (repairedGaps.stemsFilled || repairedGaps.figuresFilled) {
    const rescued = updateOfficialPyqPendingPaper(paperId, { questions: repairedGaps.questions })
    if (rescued) saved = rescued
  } else {
    saved = afterQuality
  }

  const stillEmpty = (Array.isArray(saved.questions) ? saved.questions : []).filter((q) =>
    isOfficialPyqPlaceholder(q),
  ).length
  onProgress?.(100, 'Done')

  const noteParts = []
  if (stemsFilledFinal || figuresFilledFinal) {
    noteParts.push(
      `Filled ${stemsFilledFinal} empty stem(s) and ${figuresFilledFinal} missing figure(s) from the saved PDF (Mathpix).`,
    )
  } else if (stillEmpty) {
    noteParts.push(
      'Mathpix re-read the saved PDF, but it still had no text for the empty slots — those pages/figures were not in the OCR.',
    )
  } else {
    noteParts.push('Saved-PDF Mathpix re-read finished. No empty stems were left to fill.')
  }
  if (stillEmpty) {
    noteParts.push(
      `${stillEmpty} empty slot(s) remain. A clearer Mathpix scan (or a different PDF that actually contains those pages) is still needed.`,
    )
  }
  if (beforeGaps && stemsFilledFinal) {
    noteParts.push(`Empty slots before: ${beforeGaps}.`)
  }

  return {
    ok: true,
    paper: saved,
    stemsFilled: stemsFilledFinal,
    figuresFilled: figuresFilledFinal,
    stillEmpty,
    markersBefore: oldMarkers,
    markersAfter: newMarkers,
    quality,
    note: noteParts.join(' '),
  }
}
