/**
 * Heavy official-PYQ upload path. Loaded only when the founder picks a file.
 * Keep this out of the Official PYQ first paint so the paper list can appear.
 */

import { getOfficialPyqExamLabel } from '../data/officialPyqSources.js'
import { parsePyqJson, parsePyqCsv } from './pyqImport.js'
import { enrichParsedWithAnswerProvenance } from './answerProvenance.js'
import { importQuestionsToOfficialPyqPending } from './officialPyqApproval.js'
import {
  combinePyqPreparedOcrText,
  extractPyqFileWithGemini,
  formatOfficialPyqExtractSummary,
  formatOfficialPyqStoredNotes,
  localPyqTextLooksGarbled,
  officialPyqStemsLookGarbled,
  pyqExtractLowCountThreshold,
  questionsFromOfficialPyqExtract,
  repairGeminiPyqBankItem,
} from './pyqGeminiExtract.js'
import { ocrIsHindiOnly } from './stripHindiOcr.js'

/** Max PDFs for one paper or one 3-part subject-wise solutions set. */
export const OFFICIAL_PYQ_MULTI_UPLOAD_MAX = 6

/**
 * Name the next browser-side step and let the page repaint and its timers run before it starts.
 * Splitting, booklet merge and quality check are long synchronous work; without a step name the
 * upload looked frozen at "Done 100%" and the stall watchdog stopped it.
 * @param {{ onProgress?: (pct: number, label?: string) => void } | undefined} io
 * @param {string} label
 */
async function reportStep(io, label) {
  io?.onProgress?.(100, label)
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function isSupportedOfficialPyqUpload(file) {
  const name = String(file?.name || '').toLowerCase()
  const type = String(file?.type || '').toLowerCase()
  return (
    name.endsWith('.pdf') ||
    name.endsWith('.doc') ||
    name.endsWith('.docx') ||
    name.endsWith('.png') ||
    name.endsWith('.jpg') ||
    name.endsWith('.jpeg') ||
    name.endsWith('.webp') ||
    name.endsWith('.gif') ||
    type.includes('pdf') ||
    type.includes('word') ||
    type.startsWith('image/')
  )
}

/**
 * @param {File} file
 * @param {{
 *   exam: 'jee-main' | 'jee-advanced' | 'neet'
 *   year: number
 *   session: string
 *   pyqDate?: string
 *   pyqShift?: number
 *   sourceUrl: string
 *   sourceLabel: string
 *   paperLabel: string
 *   paperKind?: 'other' | 'book'
 *   paperName?: string
 *   expectedQuestionCount?: number
 *   uploadConfirmedExpected?: number
 * }} meta paperKind 'other': a named paper from "Upload any paper"; 'book': one exercise of a book range.
 * Confirm expectedQuestionCount / uploadConfirmedExpected before OCR so trim uses that target.
 * @param {{
 *   onProgress?: (pct: number, label?: string) => void
 *   signal?: AbortSignal
 *   timeoutMs?: number
 * }} [io]
 */
export async function importFileToPending(file, meta, io = {}) {
  return importFilesToPending([file], meta, io)
}

/**
 * Upload one paper PDF, or up to 3 subject-wise parts (Physics / Chemistry / Maths).
 * Parts are OCR’d separately then merged before the usual split + solutions-booklet rebuild.
 * @param {File[] | FileList} files
 * @param {Parameters<typeof importFileToPending>[1]} meta
 * @param {Parameters<typeof importFileToPending>[2]} [io]
 */
export async function importFilesToPending(files, meta, io = {}) {
  const list = [...(files || [])].filter(Boolean).slice(0, OFFICIAL_PYQ_MULTI_UPLOAD_MAX)
  if (!list.length) throw new Error('Choose a PDF, Word, JSON, or CSV file.')
  if (list.length === 1) {
    const file = list[0]
    const name = file.name.toLowerCase()
    const { other, label } = pendingPaperLabel(meta)

    if (name.endsWith('.json') || name.endsWith('.csv')) {
      const text = await file.text()
      const questions = (name.endsWith('.json') ? parsePyqJson(text) : parsePyqCsv(text)).map(repairGeminiPyqBankItem)
      const paper = savePendingPaper(meta, {
        questions,
        preparedText: '',
        notes: formatOfficialPyqStoredNotes({ fileName: file.name }),
      })
      return finalizePendingImport({ paper, summary: null, preparedText: '', cloudNote: '' }, meta, io)
    }
    if (!isSupportedOfficialPyqUpload(file)) {
      throw new Error('Use an official PDF, Word, JSON, or CSV file.')
    }
    const extracted = await extractPyqFileWithGemini(file, io.onProgress, {
      signal: io.signal,
      // Advanced PDFs are often 36–42 pages; Mathpix under-count triggers Gemini page rescue.
      timeoutMs: io.timeoutMs ?? (meta.exam === 'jee-advanced' ? 720_000 : 400_000),
      exam: meta.exam,
      year: meta.year,
      session: meta.session,
      paperLabel: other ? label : meta.paperLabel,
      expectedQuestionCount: meta.expectedQuestionCount,
      uploadConfirmedExpected: meta.uploadConfirmedExpected,
    })
    const { buildOfficialPyqUploadManifest } = await import('./uploadPipelineManifest.js')
    const uploadManifest = buildOfficialPyqUploadManifest([file], [extracted], meta.uploadServerHints || [])
    await reportStep(io, 'Splitting questions…')
    const finalized = await finalizePendingImport(
      pendingPaperFromExtract(extracted, meta, file.name),
      { ...meta, uploadManifest },
      io,
    )
    return { ...finalized, manifest: uploadManifest }
  }

  const { other, label } = pendingPaperLabel(meta)
  /** @type {any[]} */
  const extracts = []
  for (let i = 0; i < list.length; i += 1) {
    const file = list[i]
    if (!isSupportedOfficialPyqUpload(file)) {
      throw new Error(`Part ${i + 1} (“${file.name}”) must be a PDF, Word, or image.`)
    }
    if (io.signal?.aborted) {
      const err = new Error('Upload cancelled.')
      err.name = 'AbortError'
      throw err
    }
    const base = io.onProgress
    const extracted = await extractPyqFileWithGemini(
      file,
      (pct, lbl) => {
        if (!base) return
        const slice = 100 / list.length
        base(Math.round(i * slice + (Number(pct) || 0) * (slice / 100)), lbl || `Reading part ${i + 1} of ${list.length}…`)
      },
      {
        signal: io.signal,
        timeoutMs: io.timeoutMs ?? (meta.exam === 'jee-advanced' ? 720_000 : 400_000),
        exam: meta.exam,
        year: meta.year,
        session: meta.session,
        paperLabel: other ? label : meta.paperLabel,
        expectedQuestionCount: meta.expectedQuestionCount,
        uploadConfirmedExpected: meta.uploadConfirmedExpected,
      },
    )
    extracts.push(extracted)
  }
  const {
    buildOfficialPyqUploadManifest,
    mergeExtractsForUpload,
  } = await import('./uploadPipelineManifest.js')
  const draftManifest = buildOfficialPyqUploadManifest(list, extracts, meta.uploadServerHints || [])
  const { extract: combined, manifest: uploadManifest } = mergeExtractsForUpload(extracts, draftManifest)
  const names = list.map((f) => f.name).join(' + ')
  await reportStep(io, 'Splitting questions…')
  const finalized = await finalizePendingImport(
    pendingPaperFromExtract(combined, meta, names),
    { ...meta, uploadManifest },
    io,
  )
  const originalParts = list.map((f, i) => {
    const ex = extracts[i] || {}
    const text = [ex.visionText, ex.text, ex.pdfText, ex.localOcrText].map((v) => String(v ?? '')).join('\n')
    const ids = new Set()
    for (const m of text.matchAll(/cdn\.mathpix\.com\/cropped\/([A-Za-z0-9-]+?)-\d{1,3}\.jpg\?/g)) {
      ids.add(m[1].toLowerCase())
    }
    return { index: i, fileName: String(f.name || ''), pictureIds: [...ids] }
  })
  return { ...finalized, manifest: { ...uploadManifest, originalParts } }
}

/**
 * After a normal split, if OCR is really an institute solutions booklet and card count is low,
 * rebuild from Ans./Sol. so JEE Main / Advanced booklet uploads do not stay broken.
 * @param {{ paper: any, summary: any, preparedText: string, cloudNote: string }} result
 * @param {Parameters<typeof importFileToPending>[1]} meta
 * @param {Parameters<typeof importFileToPending>[2]} [io]
 */
async function finalizePendingImport(result, meta, io = {}) {
  const paper = result?.paper
  if (!paper?.id) return result
  let current = paper
  try {
    const { maybeRebuildPendingFromSolutionsOcr, repairOfficialPyqBookletFromMathpixNotes } = await import(
      './officialPyqInstituteSolutions.js'
    )
    await reportStep(io, 'Checking for an institute solutions booklet…')
    repairOfficialPyqBookletFromMathpixNotes(paper.id, {
      institute: meta?.sourceLabel || paper.instituteSolutions?.institute || 'Institute',
    })
    const rebuilt = maybeRebuildPendingFromSolutionsOcr(paper.id, {
      institute: meta?.sourceLabel || paper.instituteSolutions?.institute || 'Institute',
    })
    if (rebuilt.ok && rebuilt.rebuilt && rebuilt.paper) {
      const { keepBookletSolutionPicturesLocal } = await import('./officialPyqInstituteSolutions.js')
      const { getOfficialPyqPendingPaper } = await import('./officialPyqPendingStore.js')
      const pictures = await keepBookletSolutionPicturesLocal(paper.id).catch(() => null)
      const picNote =
        pictures?.ok && pictures.saved
          ? ` Kept ${pictures.saved} solution picture(s) from the booklet PDF.`
          : ''
      current = getOfficialPyqPendingPaper(paper.id) || rebuilt.paper
      result = {
        ...result,
        paper: current,
        cloudNote: [
          String(result.cloudNote || '').trim(),
          `Detected institute solutions booklet — rebuilt ${rebuilt.built} question(s) with ${rebuilt.withAns} answers and ${rebuilt.withSol} solutions.${picNote}`,
        ]
          .filter(Boolean)
          .join(' '),
      }
    }
  } catch {
    /* keep the normal split */
  }
  if (meta?.uploadManifest?.solutionsText) {
    try {
      const { applyUploadManifestSidecars } = await import('./uploadPipelineManifest.js')
      const { getOfficialPyqPendingPaper } = await import('./officialPyqPendingStore.js')
      await reportStep(io, 'Merging the solutions PDF…')
      const side = applyUploadManifestSidecars(paper.id, meta.uploadManifest, {
        institute: meta?.sourceLabel,
      })
      if (side.ok && side.applied) {
        current = getOfficialPyqPendingPaper(paper.id) || current
        result = {
          ...result,
          paper: current,
          cloudNote: [
            String(result.cloudNote || '').trim(),
            side.kind === 'institute_attached'
              ? `Attached institute answers (${side.answers || 0}) and solutions (${side.solutions || 0}) from the uploaded solutions PDF.`
              : side.kind === 'institute'
                ? 'Merged solutions PDF from upload and applied institute booklet rebuild.'
                : 'Merged separate answer/solutions PDF from upload onto the cards.',
          ]
            .filter(Boolean)
            .join(' '),
        }
      }
    } catch {
      /* sidecar optional */
    }
  }
  // Same Quality check + Auto-fix as Official PYQ — runs for PYQ, any paper, and book ranges.
  try {
    const { persistOfficialPyqQualityRun } = await import('./officialPyqLocalQuality.js')
    const { getOfficialPyqPendingPaper } = await import('./officialPyqPendingStore.js')
    const fresh = getOfficialPyqPendingPaper(paper.id) || current
    if (fresh && String(fresh.status || '') === 'pending_review') {
      await reportStep(io, 'Checking quality…')
      const checked = persistOfficialPyqQualityRun(fresh)
      if (checked) {
        result = { ...result, paper: checked }
      }
    }
  } catch {
    /* quality runs again from the Pending list if this fails */
  }
  return result
}

/** @param {Parameters<typeof importFileToPending>[1]} meta */
function pendingPaperLabel(meta) {
  const other = meta.paperKind === 'other' || meta.paperKind === 'book'
  if (other && !String(meta.paperName ?? '').trim()) {
    throw new Error('Type the name of this paper. It cannot be empty.')
  }
  const label = other
    ? String(meta.paperName).replace(/\s+/g, ' ').trim()
    : meta.paperLabel || `${getOfficialPyqExamLabel(meta.exam)} ${meta.year}`
  return { other, label }
}

/**
 * The second half of an upload: split one scan (Mathpix text) into cards and save the pending
 * paper. Every upload kind (official, any paper, each book exercise) goes through here, so the
 * split, printed answers / solutions, Hindi and garbled-text checks and the stored OCR that
 * Quality check, Auto-fix, Compare and Re-parse read are the same everywhere.
 * @param {any} extracted what {@link extractPyqFileWithGemini} returned (or a part of it)
 * @param {Parameters<typeof importFileToPending>[1] & Record<string, unknown>} meta
 * @param {string} fileName
 */
export function pendingPaperFromExtract(extracted, meta, fileName) {
  const { other, label } = pendingPaperLabel(meta)
  const built = questionsFromOfficialPyqExtract(extracted, {
    exam: meta.exam,
    year: meta.year,
    session: meta.session,
    pyqDate: meta.pyqDate,
    pyqShift: meta.pyqShift,
    paperLabel: label,
    sourceLabel: meta.sourceLabel || (other ? label : undefined),
    expectedQuestionCount: meta.expectedQuestionCount,
    uploadConfirmedExpected: meta.uploadConfirmedExpected,
  })
  const visionText = String(extracted?.visionText ?? '')
  const pdfText = String(extracted?.pdfText ?? extracted?.localOcrText ?? '')
  const preparedText = String(built.preparedText || visionText || extracted?.text || pdfText)
  const cloudNote = String(extracted?.cloudNote ?? '')
  /** @type {import('./pyqGeminiExtract.js').OfficialPyqExtractSummary | null} */
  const summary = built.summary ?? null
  const extractSummaryLine = built.summary ? formatOfficialPyqExtractSummary(built.summary) : ''
  const questions = built.questions.map((q) => {
    const enriched = enrichParsedWithAnswerProvenance(q, q.text, { paperOnly: true })
    return {
      ...enriched,
      answerSource: enriched.answerSource || 'unknown',
      solutionSource: enriched.solutionSource,
    }
  })
  const min = pyqExtractLowCountThreshold(meta.exam)
  if (ocrIsHindiOnly(visionText || preparedText || pdfText)) {
    throw new Error('This PDF is in Hindi only. Nothing was saved. Upload the English (or English + Hindi) paper.')
  }
  if (!questions.length && preparedText.length < 80) {
    throw new Error(
      built.rejected[0]
        ? `Extract rejected: ${built.rejected[0]}`
        : 'No questions found in the PDF/Word file. Check it is an official paper, or use JSON/CSV.',
    )
  }
  if (
    !other &&
    meta.exam === 'jee-advanced' &&
    questions.length > 0 &&
    questions.length < min &&
    preparedText.length < 80 &&
    (officialPyqStemsLookGarbled(questions) ||
      (localPyqTextLooksGarbled(preparedText) && visionText.length < 80))
  ) {
    throw new Error(
      `Only ${questions.length} garbled row(s) from a broken PDF text layer. Nothing was saved. Official JEE Advanced papers are often scanned ? we need Gemini page reading (API on port 3001 + GEMINI_API_KEY). Do not approve if under ${min}.`,
    )
  }

  const paper = savePendingPaper(meta, {
    questions,
    preparedText,
    notes: formatOfficialPyqStoredNotes({
      fileName,
      summaryLine: extractSummaryLine,
      pdfText,
      visionText,
    }),
  })
  return { paper, summary, preparedText, cloudNote }
}

/**
 * @param {Parameters<typeof pendingPaperFromExtract>[1]} meta
 * @param {{ questions: any[], preparedText: string, notes: string }} found
 */
function savePendingPaper(meta, { questions, preparedText, notes }) {
  const { other, label } = pendingPaperLabel(meta)
  const book = meta.paperKind === 'book'
  const uploadConfirmed = Math.floor(Number(meta.uploadConfirmedExpected ?? meta.expectedQuestionCount) || 0)
  return importQuestionsToOfficialPyqPending({
    ...(other ? { paperKind: book ? 'book' : 'other', paperName: label } : {}),
    ...(book
      ? {
          bookId: meta.bookId,
          bookName: meta.bookName,
          bookChapter: meta.bookChapter,
          bookExercise: meta.bookExercise,
          bookExerciseKey: meta.bookExerciseKey,
          bookPartKind: meta.bookPartKind,
          bookPageStart: meta.bookPageStart,
          bookPageEnd: meta.bookPageEnd,
          bookNumberOffset: meta.bookNumberOffset,
        }
      : {}),
    exam: meta.exam,
    year: meta.year,
    session: other ? undefined : meta.session || undefined,
    pyqDate: other ? undefined : meta.pyqDate,
    pyqShift: other ? undefined : meta.pyqShift,
    paperLabel: label,
    sourceUrl: meta.sourceUrl || undefined,
    sourceLabel: meta.sourceLabel || (other ? label : 'Official source (uploaded)'),
    preparedText,
    notes,
    ...(uploadConfirmed >= 8
      ? { expectedQuestionCount: uploadConfirmed, uploadConfirmedExpected: uploadConfirmed }
      : {}),
    questions: questions.map((q) => ({
      ...(book && meta.bookNoOptions ? openAnswerCard(q) : q),
      answerSource: q.answerSource || (q.correctIndex != null ? 'from_paper' : 'unknown'),
      solutionSource: q.solutionSource || (q.solution ? 'from_paper' : undefined),
    })),
  })
}

/**
 * A worked example or a question of an exercise printed with no options: answered with a value,
 * not A–D (there is no free-text type, so a value question it is).
 * @param {any} q
 */
function openAnswerCard(q) {
  const hasOptions = (Array.isArray(q?.options) ? q.options : []).some((o) => String(o ?? '').trim())
  if (hasOptions || !['single_correct', 'multiple_correct', undefined, ''].includes(q?.questionType)) return q
  return { ...q, questionType: q.correctInteger != null ? 'integer' : 'numerical' }
}
