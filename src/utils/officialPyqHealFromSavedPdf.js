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
import { notesAfterSavedPdfReread } from './officialPyqNotesCompact.js'

const FIGURE_MARKUP =
  /\\includegraphics(?:\[[^\]]*])?\{[^}]+\}|!\[[^\]]*]\([^)]+\)|cdn\.mathpix\.com|\/api\/official-pyq\/original\/crops\//i
const MENTIONS_FIGURE =
  /\b(?:figure|diagram|shown in the|as shown|see (?:the )?fig|following reaction|reaction sequence(?: given below)?|consider the following reaction|following reaction scheme)\b/i

/** In-flight auto-heals — one Mathpix pass per paper at a time. */
const autoHealInFlight = new Set()

/** @param {unknown} q */
function cardText(q) {
  return String(q?.text ?? q?.stem ?? '').trim()
}

/** @param {unknown} q */
function cardBlob(q) {
  return [
    cardText(q),
    String(q?.passageText ?? ''),
    ...(Array.isArray(q?.options) ? q.options.map((o) => String(o ?? '')) : []),
  ].join('\n')
}

/** @param {unknown} q */
function cardHasFigure(q) {
  return FIGURE_MARKUP.test(cardBlob(q))
}

/**
 * Empty / placeholder stems, or cards that talk about a figure/reaction but have no picture.
 * Used for the button and for the safe auto-run (never invents).
 * @param {unknown[] | null | undefined} questions
 */
export function listOfficialPyqSavedPdfHealGaps(questions) {
  /** @type {{ slot: number, kind: 'empty_stem' | 'missing_figure' }[]} */
  const gaps = []
  ;(Array.isArray(questions) ? questions : []).forEach((q, i) => {
    const slot = officialPyqSlotNumber(q, i)
    if (!(slot > 0)) return
    if (isOfficialPyqPlaceholder(q) || !cardText(q)) {
      gaps.push({ slot, kind: 'empty_stem' })
      return
    }
    const blob = cardBlob(q)
    if (cardHasFigure(q)) return
    if (!MENTIONS_FIGURE.test(blob) && !/\[figure\]/i.test(blob)) return
    gaps.push({ slot, kind: 'missing_figure' })
  })
  gaps.sort((a, b) => a.slot - b.slot || String(a.kind).localeCompare(String(b.kind)))
  return gaps
}

/**
 * Stable fingerprint of current gaps so we do not Mathpix the same holes again.
 * @param {unknown[] | null | undefined} questions
 */
export function officialPyqSavedPdfHealFingerprint(questions) {
  const gaps = listOfficialPyqSavedPdfHealGaps(questions)
  if (!gaps.length) return ''
  return gaps.map((g) => `${g.kind}:${g.slot}`).join('|')
}

/**
 * Sync guards only (no network). True when a pending paper still has fillable gaps
 * that we have not already attempted for this same gap set.
 * @param {object | null | undefined} paper
 * @param {{ force?: boolean }} [opts]
 */
export function shouldAttemptOfficialPyqSavedPdfAutoHeal(paper, opts = {}) {
  if (!paper?.id) return false
  if (String(paper.status || '') !== 'pending_review') return false
  if (opts.force) return listOfficialPyqSavedPdfHealGaps(paper.questions).length > 0
  const fingerprint = officialPyqSavedPdfHealFingerprint(paper.questions)
  if (!fingerprint) return false
  const last = paper.savedPdfGapHeal || rememberedAttempt(paper.id)
  const attached = Number(paper.originalAttachedAt) || 0
  if (last && last.attachedAt != null && attached && Number(last.attachedAt) !== attached) return true
  if (last && String(last.fingerprint || '') === fingerprint) return false
  if (last && Array.isArray(last.tried)) {
    // Reading the same PDF again finds the same text. Only a gap never tried before is worth it.
    const tried = new Set(last.tried)
    return fingerprint.split('|').every((gap) => tried.has(gap)) === false && (Number(last.attempts) || 1) < MAX_AUTO_REREADS
  }
  // Papers re-read before attempts were remembered carry the result in their notes.
  if (!last && /Saved-PDF Mathpix re-read: filled 0 empty stem\(s\), 0 missing figure\(s\)/.test(String(paper.notes || ''))) {
    return false
  }
  return true
}

const ATTEMPT_KEY = 'testvantage-official-pyq-pdf-reread'
const MAX_AUTO_REREADS = 2

function readAttempts() {
  try {
    const all = JSON.parse(globalThis.localStorage?.getItem(ATTEMPT_KEY) || '{}')
    return all && typeof all === 'object' ? all : {}
  } catch {
    return {}
  }
}

function rememberedAttempt(id) {
  return readAttempts()[id] || null
}

/** Kept apart from the paper too, so an interrupted run or a rebuilt paper does not scan again. */
function rememberAttempt(id, meta) {
  try {
    const all = readAttempts()
    delete all[id]
    all[id] = meta
    const ids = Object.keys(all)
    for (const old of ids.slice(0, Math.max(0, ids.length - 60))) delete all[old]
    globalThis.localStorage?.setItem(ATTEMPT_KEY, JSON.stringify(all))
  } catch {
    /* the stamp on the paper still holds */
  }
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
    const prevBlob = cardBlob(prev)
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
 * Record that we already tried this gap set (stops Mathpix spam on every quality click).
 * @param {string} paperId
 * @param {{ fingerprint: string, stemsFilled?: number, figuresFilled?: number, stillEmpty?: number, auto?: boolean }} meta
 */
function stampSavedPdfGapHeal(paperId, meta) {
  const fingerprint = String(meta.fingerprint || '').trim()
  if (!fingerprint) return getOfficialPyqPendingPaper(paperId)
  const paper = getOfficialPyqPendingPaper(paperId)
  const attachedAt = Number(paper?.originalAttachedAt) || 0
  const prior = paper?.savedPdfGapHeal || rememberedAttempt(paperId)
  const sameFile = prior && (Number(prior.attachedAt) || 0) === attachedAt
  const tried = new Set(sameFile && Array.isArray(prior.tried) ? prior.tried : [])
  for (const gap of `${meta.before || ''}|${fingerprint.replace(/^cleared:/, '')}`.split('|')) {
    if (gap && gap !== 'none') tried.add(gap)
  }
  const attempts = (sameFile ? Number(prior.attempts) || 1 : 0) + (meta.counted ? 0 : 1)
  const savedPdfGapHeal = {
      fingerprint,
      tried: [...tried].slice(-200),
      attempts: Math.max(1, attempts),
      attachedAt,
      attemptedAt: new Date().toISOString(),
      stemsFilled: Math.max(0, Math.floor(Number(meta.stemsFilled) || 0)),
      figuresFilled: Math.max(0, Math.floor(Number(meta.figuresFilled) || 0)),
      stillEmpty: Math.max(0, Math.floor(Number(meta.stillEmpty) || 0)),
      auto: Boolean(meta.auto),
  }
  rememberAttempt(paperId, savedPdfGapHeal)
  return updateOfficialPyqPendingPaper(paperId, { savedPdfGapHeal })
}

/** Fill empty slots from the scan text already saved with the paper. @param {any} paper */
function fillGapsFromStoredOcr(paper) {
  const ocr = getOfficialPyqPendingOcrText(paper?.id) || String(paper?.preparedText ?? '')
  if (String(ocr).trim().length < 400) return { paper, stemsFilled: 0, figuresFilled: 0 }
  let incoming = []
  try {
    incoming = paperItemsFromMathpixOcr(ocr)
  } catch {
    incoming = []
  }
  if (!incoming.length) return { paper, stemsFilled: 0, figuresFilled: 0 }
  const filled = fillOfficialPyqGapsFromIncoming(paper.questions, incoming)
  if (!filled.stemsFilled && !filled.figuresFilled) return { paper, stemsFilled: 0, figuresFilled: 0 }
  const saved = updateOfficialPyqPendingPaper(paper.id, { questions: filled.questions })
  return {
    paper: saved || { ...paper, questions: filled.questions },
    stemsFilled: filled.stemsFilled,
    figuresFilled: filled.figuresFilled,
  }
}

/**
 * Mathpix the saved original PDF and fill only gaps that OCR actually returned.
 * @param {string} paperId
 * @param {{ onProgress?: (pct: number, label?: string) => void, signal?: AbortSignal, auto?: boolean }} [opts]
 */
export async function healOfficialPyqGapsFromSavedPdf(paperId, opts = {}) {
  const onProgress = opts.onProgress
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper) return { ok: false, error: 'Paper not found.' }
  if (paper.status === 'published') {
    return { ok: false, error: 'Unpublish first, then fix gaps from the saved PDF.' }
  }

  const gapFingerprintBefore = officialPyqSavedPdfHealFingerprint(paper.questions)

  // The saved scan already holds a dropped question. Fill that before a slow PDF re-read.
  const fromScan = fillGapsFromStoredOcr(paper)
  if (fromScan.stemsFilled || fromScan.figuresFilled) {
    onProgress?.(8, 'Filling empty questions from the saved scan…')
  }
  const afterScan = getOfficialPyqPendingPaper(paperId) || fromScan.paper || paper
  if (!listOfficialPyqSavedPdfHealGaps(afterScan.questions).length) {
    return {
      ok: true,
      paper: afterScan,
      stemsFilled: fromScan.stemsFilled,
      figuresFilled: fromScan.figuresFilled,
      stillEmpty: 0,
      skipped: false,
      note: fromScan.stemsFilled ? `Filled ${fromScan.stemsFilled} empty question(s) from the saved scan.` : '',
    }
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
  // The re-read takes minutes. Fill gaps in the paper as it is now, keeping edits made meanwhile.
  const live = getOfficialPyqPendingPaper(paperId) || afterScan
  if (live.status === 'published') return { ok: false, error: 'This paper was published while the PDF was being read.' }
  const { questions, stemsFilled, figuresFilled } = fillOfficialPyqGapsFromIncoming(
    live.questions,
    incoming,
  )

  const oldOcr = getOfficialPyqPendingOcrText(paper.id) || String(paper.preparedText || '')
  const oldMarkers = countMathpixQuestionMarkers(oldOcr)
  const newMarkers = countMathpixQuestionMarkers(visionText)
  const preferNewOcr = newMarkers > oldMarkers || visionText.length > oldOcr.length + 400
  const nextPrepared = preferNewOcr ? visionText : oldOcr.length >= 80 ? oldOcr : visionText

  const summaryLine = `Saved-PDF Mathpix re-read: filled ${stemsFilled} empty stem(s), ${figuresFilled} missing figure(s); markers ${oldMarkers} → ${newMarkers}.`
  const freshNotes =
    nextPrepared === visionText && visionText !== oldOcr.trim()
      ? formatOfficialPyqStoredNotes({ fileName: fetched.fileName || status.file_name, summaryLine, pdfText: '', visionText })
      : ''
  const notes = notesAfterSavedPdfReread(live.notes || paper.notes, summaryLine, freshNotes)
  // Remember the finished scan now, in case the page closes during the later steps.
  stampSavedPdfGapHeal(paperId, {
    fingerprint: gapFingerprintBefore || 'none',
    before: gapFingerprintBefore,
    stemsFilled,
    figuresFilled,
    auto: Boolean(opts.auto),
  })

  onProgress?.(88, 'Saving filled gaps…')
  let saved = updateOfficialPyqPendingPaper(paperId, {
    ...(stemsFilled || figuresFilled ? { questions } : {}),
    preparedText: nextPrepared,
    notes,
    replaceNotes: true,
    ...(freshNotes ? { replacePreparedText: true } : {}),
    expectedQuestionCount: officialPyqExpectedTotal({ ...paper, preparedText: nextPrepared }) || paper.expectedQuestionCount,
  })
  if (!saved) return { ok: false, error: 'Could not save the healed paper.' }

  onProgress?.(90, 'Keeping Mathpix pictures local…')
  try {
    const { keepPaperPicturesLocal } = await import('./officialPyqOriginalCompare.js')
    await keepPaperPicturesLocal(paperId)
  } catch {
    /* local picture keep is best-effort */
  }

  // P0: reaction-scheme page crops from the attached PDF (pixels only). Runs after
  // Mathpix gap fill so missing-scheme / orphan-(iii) stems get a real figure.
  let schemesFixed = 0
  try {
    onProgress?.(93, 'Cropping reaction schemes from the original PDF…')
    const { autoCropReactionSchemesOnPaper } = await import('./officialPyqAutoSchemeCrop.js')
    const schemeOut = await autoCropReactionSchemesOnPaper(paperId, {
      signal: opts.signal,
      max: 12,
    })
    schemesFixed = Array.isArray(schemeOut?.fixed) ? schemeOut.fixed.length : 0
  } catch {
    schemesFixed = 0
  }

  let quality = null
  try {
    const { persistOfficialPyqQualityRun } = await import('./officialPyqLocalQuality.js')
    quality = persistOfficialPyqQualityRun(getOfficialPyqPendingPaper(paperId) || saved)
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
  // Stamp leftover gaps. Same leftovers → no Mathpix spam. If everything cleared,
  // mark `cleared:…` so a later reopened hole can auto-run again.
  const remainingFp = officialPyqSavedPdfHealFingerprint(saved.questions)
  const stamped = stampSavedPdfGapHeal(paperId, {
    fingerprint: remainingFp || `cleared:${gapFingerprintBefore || 'none'}`,
    before: gapFingerprintBefore,
    counted: true,
    stemsFilled: stemsFilledFinal,
    figuresFilled: figuresFilledFinal,
    stillEmpty,
    auto: Boolean(opts.auto),
  })
  if (stamped) saved = stamped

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
  if (schemesFixed) {
    noteParts.push(
      `Placed ${schemesFixed} reaction-scheme crop(s) from the original PDF page (lead sentence kept).`,
    )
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
    schemesFixed,
    stillEmpty,
    markersBefore: oldMarkers,
    markersAfter: newMarkers,
    quality,
    note: noteParts.join(' '),
    auto: Boolean(opts.auto),
  }
}

/**
 * Safe auto path: only when pending + real gaps + stored PDF + not already tried
 * for this gap fingerprint. Never invents. Manual button still works (force).
 * @param {string} paperId
 * @param {{ force?: boolean, onProgress?: (pct: number, label?: string) => void, signal?: AbortSignal, reason?: string }} [opts]
 */
export async function maybeAutoHealOfficialPyqGapsFromSavedPdf(paperId, opts = {}) {
  const id = String(paperId || '').trim()
  if (!id) return { ok: false, skipped: true, reason: 'no_paper' }

  const paper = getOfficialPyqPendingPaper(id)
  if (!shouldAttemptOfficialPyqSavedPdfAutoHeal(paper, { force: opts.force })) {
    const gaps = listOfficialPyqSavedPdfHealGaps(paper?.questions)
    return {
      ok: true,
      skipped: true,
      reason: !paper
        ? 'no_paper'
        : String(paper.status || '') !== 'pending_review'
          ? 'not_pending'
          : !gaps.length
            ? 'no_gaps'
            : 'already_attempted',
      gaps: gaps.length,
    }
  }

  if (autoHealInFlight.has(id)) {
    return { ok: true, skipped: true, reason: 'in_flight', gaps: listOfficialPyqSavedPdfHealGaps(paper.questions).length }
  }

  autoHealInFlight.add(id)
  try {
    const scanned = fillGapsFromStoredOcr(paper)
    const live = getOfficialPyqPendingPaper(id) || scanned.paper || paper
    if (!listOfficialPyqSavedPdfHealGaps(live.questions).length) {
      return {
        ok: true,
        skipped: false,
        reason: opts.reason || 'saved-scan',
        stemsFilled: scanned.stemsFilled,
        figuresFilled: scanned.figuresFilled,
        gaps: 0,
      }
    }
    const status = await getOfficialPyqOriginalStatus(id).catch(() => null)
    if (!status?.available) {
      return { ok: true, skipped: true, reason: 'no_stored_pdf', gaps: listOfficialPyqSavedPdfHealGaps(live.questions).length }
    }
    if (status.kind && status.kind !== 'pdf') {
      return { ok: true, skipped: true, reason: 'not_pdf', gaps: listOfficialPyqSavedPdfHealGaps(paper.questions).length }
    }

    // In-flight lock covers overlapping clicks; stamp only after a finished Mathpix pass.
    const result = await healOfficialPyqGapsFromSavedPdf(id, {
      onProgress: opts.onProgress,
      signal: opts.signal,
      auto: true,
    })
    return {
      ...result,
      skipped: false,
      reason: opts.reason || 'auto',
      auto: true,
    }
  } finally {
    autoHealInFlight.delete(id)
  }
}
