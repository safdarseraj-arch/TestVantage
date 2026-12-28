/**
 * Gemini PYQ generate + official-paper extract helpers.
 * Isolated from Question Bank UI. Never wipes the bank.
 *
 * Generate: PYQ-style (AI) with paper identity + actual toughness (not 40/30/30).
 * Extract: keep Gemini structured stems/options; do not re-polish as local OCR.
 */

import { polishVisionStemSafe } from './cloudVisionParse.js'
import {
  endsWithDanglingMathOpen,
  latexExtractionIncomplete,
  spaceLatexCommandsAfterWords,
} from './healTruncatedLatex.js'
import { repairSmashedProseVmatrixOcr } from './repairSmashedProseVmatrixOcr.js'
import { wrapBareLatexRuns } from './wrapBareLatexRuns.js'
import {
  extendStemFromSource,
  healOfficialPyqPaperQuestions,
  looksLikeMatchInstructionOnly,
  mergeOrphanStemContinuations,
  ocrQuestionBodyForCard,
} from './extendTruncatedStem.js'
import { findOptionsBlockStart } from './mcqOptionMarkers.js'
import { looksLikeVerbalGraphOptionDescription } from './graphOptionOcr.js'
import { mcqLaterOptionsLookTruncated } from './mcqOptionCompleteness.js'
import { parsedBulkToPyqItems } from './pyqImport.js'
import { buildPyqPaperIds } from './pyqPaperDefaults.js'
import { splitStemAndGarbledOptions } from './splitStemAndGarbledOptions.js'
import { padShortWideOptionFigureCrops, peelWideStackedOptionPanels } from './peelFigureMcqOptions.js'
import { unlabeledFigureOptions } from './instituteSolutionsMatch.js'
import {
  flattenPaperQuestionMap,
  parsePyqPaperContent,
} from './pyqPaperParse.js'
import { parsePaperSectionMap, stampSubjectsFromPaper } from './parsePaperSectionMap.js'
import {
  geminiPyqJobIsReady,
  normalizePyqExamId,
  normalizePyqYearValue,
} from './pyqSlotMeta.js'
import { looksLikeUnusableOcrSoup } from './stemDiagramDetect.js'
import { clampToughnessLevel } from './bankToughnessMix.js'
import {
  inferBulkQuestionType,
  instructionLikeOptions,
  isGarbageInstructionOption,
  looksLikeAnswerKeyMappingBlob,
  looksLikePyqSectionInstructionStem,
  looksLikeQuestionBlock,
  stripPageBreakAndSectionGlue,
} from './bulkExtractClean.js'
import { looksLikeMatchingListStem } from './parseMatchingListDisplay.js'
import {
  countMathpixQuestionMarkers,
  geminiStructureFailedSplit,
  healPaperItemCards,
  looksLikeMathpixLatexPaper,
  paperItemsFromMathpixOcr,
  recoverOptionsFromStem,
  sanitizeMathpixOcrText,
  shouldRebuildFromMathpixOcr,
  splitMathpixQuestionBlocks,
  stripMathpixQuestionMarker,
  extractMathpixQuestionNumber,
} from './mathpixQuestionSplit.js'
import { textIsMostlyHindi } from './stripHindiOcr.js'
import { parseQuestionText } from './parseQuestionText.js'
import { hasMathpixMedia } from './mathpixMedia.js'
import { diagnoseLocalUploadSplit } from './uploadLocalFirstPipeline.js'
import { getQuestionType } from '../data/questionTypes.js'
import {
  applyPrintedAnswerKey,
  formatStoredPrintedAnswerKey,
  readPrintedAnswerKey,
  stripPrintedAnswerBoxes,
} from './printedAnswerKey.js'
import {
  applyEndAnswerSection,
  insertMissingEndKeyPlaceholders,
  readEndAnswerSection,
} from './printedEndSolutions.js'
import { readInstituteSolutions } from './instituteSolutionsParse.js'
import { assignUniqueOfficialPyqNumbers } from './officialPyqMissingSlots.js'

export const PYQ_GEMINI_JSON_SCHEMA_HINT = `Return ONLY this JSON (no markdown fences, no extra commentary):
{
  "questions": [
    {
      "stem": "complete question including all lines and display math before (A), LaTeX in $...$ or $$...$",
      "options": ["opt A", "opt B", "opt C", "opt D"],
      "correctIndex": 0,
      "solution": "short working with LaTeX in $...$",
      "toughness": 5,
      "topic": "exact allowed topic name"
    }
  ]
}
Each question MUST have a non-empty COMPLETE stem (every line, including displayed math after Then / is equal to / therefore — never stop at the first \\frac), exactly 4 distinct non-empty options, a real solution, and toughness 1-10. LaTeX in $...$ or $$...$$. Double-escape backslashes in JSON (\\\\frac).
Never leave C or D blank. Never use placeholders like "Option A". Never truncate JSON.`

/**
 * Max PDF pages sent to Gemini per official PYQ upload (cost + timeout).
 * JEE Advanced sittings are often 36–42 page PDFs (JA2023P1 is 40); 24 truncated Math/Physics.
 */
export const PYQ_GEMINI_PDF_MAX_PAGES = 48

/** Fast path when the PDF text layer is already a clean full paper. */
export const PYQ_EXTRACT_TIMEOUT_MS = 90_000

/** Scanned / garbled official papers — page vision with progress (not a silent hang). */
export const PYQ_VISION_TIMEOUT_MS = 270_000

/** Per-page Gemini budget. A slow page is skipped; later pages still run. */
export const PYQ_GEMINI_PAGE_TIMEOUT_MS = 35_000

/**
 * Parallel page jobs when Mathpix under-counted a full sitting.
 * Keep this low — 4 concurrent Gemini calls often trip HTTP 502 and stretch a 40-page
 * Advanced paper past 15 minutes.
 */
export const PYQ_GEMINI_PAGE_CONCURRENCY = 2

/**
 * Backoff waits between per-page Gemini attempts on HTTP 502 / network / timeout.
 * Length = extra attempts after the first try (so 2 waits ⇒ up to 3 tries per page).
 */
export const PYQ_GEMINI_PAGE_RETRY_WAITS_MS = [2_000, 5_000]

/** Pause before the final single-file sweep of pages that still failed. */
export const PYQ_GEMINI_PAGE_FINAL_RETRY_WAIT_MS = 3_000

/** Cap how many failed pages get a last serial retry (rest stay skipped). */
export const PYQ_GEMINI_PAGE_FINAL_RETRY_MAX = 8

/** Thin-but-readable text: a few Gemini pages only. Garbled scans use PYQ_GEMINI_PDF_MAX_PAGES. */
export const PYQ_GEMINI_GAP_MAX_PAGES = 4

/** Extra wall time when Gemini must read every page after a thin Mathpix split. */
export const PYQ_GEMINI_PAGE_RESCUE_TIMEOUT_MS = 900_000

/** Quick PDF text peek only — never block Gemini. */
export const PYQ_TEXT_LAYER_TIMEOUT_MS = 5_000

export const PYQ_PREPARED_OCR_MARKER = '--- prepared-ocr ---'
export const PYQ_PDF_TEXT_MARKER = '--- pdf-text ---'
export const PYQ_VISION_TEXT_MARKER = '--- vision-ocr ---'

export const PYQ_GEMINI_PAGE_HINT =
  'JEE Main / JEE Advanced / NEET paper page. Extract ONLY numbered exam questions — skip SECTION headers, Maximum Marks blocks, "This section contains", marking-scheme bullets, and instruction pages. Split every real question. Keep the COMPLETE stem: every line including displayed math after Then / is equal to / therefore. Never stop at the first \\frac or at Then. Stem is everything before (A). Exactly 4 options A-D when printed. LaTeX in $...$ or $$...$$. Double-escape backslashes in JSON (\\\\frac). Do not invent answers or [Graph A] captions. Do not invent year/date/shift. Return ALL questions on the page — never truncate JSON.'

const PLACEHOLDER_OPTION = /^(?:option\s*[a-d]|opt\s*[a-d]|opt[a-d])$/i

/**
 * Light LaTeX heal for Gemini PYQ stems/options/solutions (cases, π, primes).
 * @param {unknown} text
 */
export function repairGeminiPyqLatex(text) {
  return spaceLatexCommandsAfterWords(
    polishVisionStemSafe(
      wrapBareLatexRuns(repairSmashedProseVmatrixOcr(String(text ?? '').trim())),
    ),
  )
}

/**
 * Pull A-D out of a stem when Gemini glued options onto the question text.
 * @param {string} stem
 * @returns {{ stem: string, options: string[] } | null}
 */
export function recoverLabeledOptionsFromStem(stem) {
  const s = String(stem ?? '').trim()
  let idx = findOptionsBlockStart(s)
  if (idx < 12) idx = s.search(/\(\s*A\s*\)/i)
  if (idx < 12) return null
  if ((s.match(/\(\s*[A-D]\s*\)/gi) ?? []).length < 4) return null
  const head = s.slice(0, idx).trim()
  const band = s.slice(idx).trim()
  if (!head || band.length < 8) return null
  const options = ['A', 'B', 'C', 'D'].map((letter) => {
    const re = new RegExp(
      `\\(\\s*${letter}\\s*\\)\\s*([\\s\\S]*?)(?=\\(\\s*[A-D]\\s*\\)|$)`,
      'i',
    )
    const m = band.match(re)
    return repairGeminiPyqLatex(m?.[1] ?? '')
  })
  if (options.filter(Boolean).length < 4) return null
  return { stem: repairGeminiPyqLatex(head), options }
}

/**
 * Repair stem + options from a Gemini PYQ object (generate or extract).
 * @param {any} item
 * @param {{ keepEmpty?: boolean }} [opts]
 */
export function recoverGeminiPyqStemOptions(item, opts = {}) {
  const keepEmpty = Boolean(opts.keepEmpty)
  const rawStem = String(item?.stem ?? item?.text ?? item?.question ?? '')
  let options = optionListFromGemini(item?.options ?? item?.choices, { keepEmpty: true })
  while (options.length < 4) options.push('')
  options = options.slice(0, 4)
  const filled = options.filter((o) => String(o).trim()).length
  if (filled < 4) {
    const labeled = recoverLabeledOptionsFromStem(rawStem)
    if (labeled) {
      return { stem: labeled.stem, options: labeled.options }
    }
    const split = splitStemAndGarbledOptions(rawStem)
    if (split?.options?.filter(Boolean).length >= 2) {
      const recovered = optionListFromGemini(split.options, { keepEmpty: true })
      const next = options.slice()
      for (let i = 0; i < 4; i += 1) {
        if (!String(next[i] ?? '').trim() && recovered[i]) next[i] = recovered[i]
      }
      return { stem: repairGeminiPyqLatex(split.stem), options: next }
    }
  }
  return {
    stem: repairGeminiPyqLatex(rawStem),
    options: keepEmpty ? options : options.filter((s) => s.length > 0),
  }
}

/**
 * @param {unknown} raw
 * @param {{ keepEmpty?: boolean }} [opts]
 * @returns {string[]}
 */
export function optionListFromGemini(raw, opts = {}) {
  const keepEmpty = Boolean(opts.keepEmpty)
  const clean = (x) => repairGeminiPyqLatex(x)
  if (Array.isArray(raw)) {
    const list = raw.slice(0, 4).map(clean)
    return keepEmpty ? list : list.filter((s) => s.length > 0)
  }
  if (raw && typeof raw === 'object') {
    const o = /** @type {Record<string, unknown>} */ (raw)
    const fromLetters = ['A', 'B', 'C', 'D'].map((k) =>
      clean(o[k] ?? o[k.toLowerCase()] ?? o[`option${k}`] ?? o[`Option${k}`] ?? ''),
    )
    if (keepEmpty || fromLetters.filter(Boolean).length >= 4) {
      return keepEmpty ? fromLetters : fromLetters.filter(Boolean).slice(0, 4)
    }
    const numbered = [1, 2, 3, 4].map((n) => clean(o[n] ?? o[`option${n}`] ?? ''))
    if (keepEmpty || numbered.filter(Boolean).length >= 4) {
      return keepEmpty ? numbered : numbered.filter(Boolean).slice(0, 4)
    }
  }
  return []
}

function isPlaceholderOption(text) {
  const s = String(text ?? '').trim()
  if (!s) return true
  if (PLACEHOLDER_OPTION.test(s)) return true
  if (looksLikeVerbalGraphOptionDescription(s) && !/\bdoes\s+not\s+exist\b/i.test(s)) return true
  return false
}

export function parseGeminiCorrectIndex(raw, optionCount = 4) {
  if (raw == null || raw === '') return null
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const n = Math.trunc(raw)
    if (n >= 0 && n < optionCount) return n
    if (n >= 1 && n <= optionCount) return n - 1
    return null
  }
  const s = String(raw).trim()
  if (/^[A-Da-d]$/.test(s)) return s.toUpperCase().charCodeAt(0) - 65
  if (/^[A-Da-d][).:-]/.test(s)) return s[0].toUpperCase().charCodeAt(0) - 65
  const n = Number(s)
  if (Number.isFinite(n)) return parseGeminiCorrectIndex(n, optionCount)
  return null
}

function looksGarbledAfterRepair(stem, options) {
  const blob = `${stem}\n${(options ?? []).join('\n')}`
  if (looksLikeUnusableOcrSoup(stem, options)) return true
  if (looksLikePyqSectionInstructionStem(stem)) return true
  if (/\bUsxst\b|\basgn\s*\(/i.test(blob)) return true
  if (/\\operatorname\s*\\\{\s*Tr/i.test(blob)) return true
  return false
}

/**
 * Validate + repair one Gemini PYQ-style generate item (stem, 4 options, solution).
 * Does not force 40/30/30 toughness.
 * @param {any} item
 * @param {{ chapter?: string, topics?: string[], pyqStyle?: boolean }} [job]
 * @returns {{ ok: true, item: object } | { ok: false, error: string }}
 */
export function validateGeminiPyqGenerateItem(item, job = {}) {
  if (!item || typeof item !== 'object') {
    return { ok: false, error: 'Item is not an object' }
  }
  const recovered = recoverGeminiPyqStemOptions(item, { keepEmpty: false })
  const stem = recovered.stem
  if (!stem) return { ok: false, error: 'Empty stem' }
  const options = recovered.options
  if (options.length !== 4) {
    return { ok: false, error: `Need exactly 4 options, got ${options.length}` }
  }
  if (options.some(isPlaceholderOption)) {
    return { ok: false, error: 'Placeholder or empty options' }
  }
  if (new Set(options.map((o) => o.toLowerCase())).size < 2) {
    return { ok: false, error: 'Options are not distinct' }
  }
  if (mcqLaterOptionsLookTruncated(options, `${stem}\n${options.join('\n')}`)) {
    return { ok: false, error: 'Truncated options C/D' }
  }
  if (looksGarbledAfterRepair(stem, options)) {
    return { ok: false, error: 'Garbled LaTeX' }
  }
  const correctIndex = parseGeminiCorrectIndex(
    item.correctIndex ?? item.correct ?? item.answer ?? item.answerIndex ?? item.correctOption,
    4,
  )
  if (correctIndex == null) {
    return { ok: false, error: 'correctIndex must be 0-3 (or A-D)' }
  }
  const solution = repairGeminiPyqLatex(item.solution ?? item.explanation ?? item.working)
  if (solution.length < 12) {
    return { ok: false, error: 'Missing solution' }
  }
  const topics = job.topics ?? []
  const want = String(item.topic ?? '').trim()
  const topic =
    (want && topics.includes(want) ? want : topics.find((t) => t.toLowerCase() === want.toLowerCase())) ||
    topics[0] ||
    job.chapter ||
    want
  return {
    ok: true,
    item: {
      stem,
      options,
      correctIndex,
      solution,
      toughness: clampToughnessLevel(item.toughness ?? item.difficulty ?? item.toughnessLevel, 5),
      topic,
    },
  }
}

/**
 * Official-paper extract: stem required; 4 options preferred; solution optional.
 * Never invent an answer key. Never apply 40/30/30.
 * @param {any} item
 */
export function validateGeminiPyqExtractItem(item) {
  if (!item || typeof item !== 'object') {
    return { ok: false, error: 'Item is not an object' }
  }
  const recovered = recoverGeminiPyqStemOptions(item, { keepEmpty: true })
  const stem = recovered.stem
  if (!stem) return { ok: false, error: 'Empty stem' }
  // Recovery drops a trailing "$$", so judge the raw extract for that marker
  // too — otherwise a stem whose math was cut off reads as complete.
  const rawStem = String(item.stem ?? item.text ?? item.question ?? '')
  if (latexExtractionIncomplete(stem) || endsWithDanglingMathOpen(rawStem)) {
    return { ok: false, error: 'Extraction incomplete — do not approve' }
  }
  if (looksLikePyqSectionInstructionStem(stem)) {
    return { ok: false, error: 'Section instruction block' }
  }
  const regionTypes = Array.isArray(item.regionTypes) ? item.regionTypes.map(String) : []
  // Empty options are only OK when Gemini marked optionGraph (client crops).
  // Treating filled===0 as figureLike shipped blank A–D on ordinary text MCQs.
  const graphOpts = regionTypes.includes('optionGraph')
  let options = recovered.options
  while (options.length < 4) options.push('')
  options = options.slice(0, 4)
  const filled = options.filter((o) => String(o ?? '').trim() && !PLACEHOLDER_OPTION.test(String(o).trim())).length
  const placeholderCount = options.filter((o) => PLACEHOLDER_OPTION.test(String(o ?? '').trim())).length
  if (instructionLikeOptions(options)) {
    const cleanedStem = stripPageBreakAndSectionGlue(stem)
    if (!looksLikeQuestionBlock(cleanedStem) || looksLikePyqSectionInstructionStem(cleanedStem)) {
      return { ok: false, error: 'Instruction marking options' }
    }
  }
  if (placeholderCount >= 2) {
    return { ok: false, error: 'Placeholder options' }
  }
  const integerLike =
    item.correctInteger != null ||
    item.correctNumerical != null ||
    /integer|numerical/i.test(String(item.questionType ?? ''))
  const matchListLike =
    looksLikeMatchingListStem(stem) || /matrix_match|matching.?list/i.test(String(item.questionType ?? ''))
  const figureLike = graphOpts
  if (!figureLike && !integerLike && !matchListLike) {
    if (filled !== 4) {
      return { ok: false, error: `Need exactly 4 options, got ${filled}` }
    }
    if (mcqLaterOptionsLookTruncated(options, `${stem}\n${options.join('\n')}`)) {
      return { ok: false, error: 'Truncated options C/D' }
    }
  }
  if (looksGarbledAfterRepair(stem, options.filter(Boolean))) {
    return { ok: false, error: 'Garbled LaTeX' }
  }
  const printedKey =
    item.answerKeyVisible === true ||
    item.answer_key_visible === true ||
    regionTypes.includes('answerKey')
  const correctIndex = printedKey
    ? parseGeminiCorrectIndex(item.correctIndex ?? item.correct ?? item.answer, 4)
    : item.correctIndex != null
      ? parseGeminiCorrectIndex(item.correctIndex, 4)
      : null
  const solution = repairGeminiPyqLatex(item.solution ?? item.explanation ?? '')
  return {
    ok: true,
    item: {
      stem,
      options,
      answerKeyVisible: printedKey,
      correctIndex: correctIndex == null ? undefined : correctIndex,
      solution: solution || undefined,
      toughness: item.toughnessLevel != null || item.toughness != null
        ? clampToughnessLevel(item.toughnessLevel ?? item.toughness, 5)
        : undefined,
      subject: item.subject ? String(item.subject).trim().toLowerCase() : undefined,
      chapter: item.chapter ? String(item.chapter).trim() : undefined,
      topic: item.topic ? String(item.topic).trim() : undefined,
      questionType: item.questionType
        ? String(item.questionType)
        : matchListLike && filled < 4
          ? 'matrix_match'
          : 'single_correct',
      number: Number(item.number) > 0 ? Number(item.number) : undefined,
      regionTypes,
      correctInteger:
        item.correctInteger != null && Number.isFinite(Number(item.correctInteger))
          ? Number(item.correctInteger)
          : undefined,
      correctNumerical:
        item.correctNumerical != null && Number.isFinite(Number(item.correctNumerical))
          ? Number(item.correctNumerical)
          : undefined,
    },
  }
}

/**
 * @param {unknown} raw
 * @returns {{ text: string, questions: any[], engine: string }}
 */
export function coercePyqExtractPayload(raw) {
  if (typeof raw === 'string') {
    return { text: raw.trim(), questions: [], engine: 'builtin' }
  }
  if (!raw || typeof raw !== 'object') {
    return { text: '', questions: [], engine: 'builtin' }
  }
  const obj = /** @type {Record<string, any>} */ (raw)
  const questions = Array.isArray(obj.questions)
    ? obj.questions
    : Array.isArray(obj.items)
      ? obj.items
      : []
  const engine = String(obj.engine ?? (questions.length ? 'cloud-vision' : 'builtin'))
  const text = String(obj.text ?? obj.raw ?? '').trim()
  return {
    text,
    questions,
    engine,
    ...(obj.geminiPageRescue === true ? { geminiPageRescue: true } : {}),
  }
}

function polishEngineForPyq(engine) {
  const e = String(engine ?? 'builtin')
  if (e === 'cloud-vision' || e === 'pix2text' || e === 'mathpix' || e === 'word') return e
  return 'builtin'
}

/** @param {string} exam @param {string} [session] @param {string} [ocrText] */
/** Fixed full-sitting size for an exam (used when OCR markers are thin or Gemini over-counts). */
export function pyqExamCatalogQuestionTarget(exam) {
  if (exam === 'jee-advanced') return 51
  if (exam === 'jee-main') return 90
  if (exam === 'neet') return 180
  return 0
}

/**
 * Default paper size shown on the upload “confirm count” step (exam + session).
 * Advanced Paper 1/2 → 51; Main sitting → 90; NEET → 180.
 * @param {string} exam
 * @param {string} [session]
 */
export function defaultUploadExpectedQuestionCount(exam, session, year) {
  void session
  if (exam === 'jee-main' && Number(year) >= 2025) return 75
  return pyqExamCatalogQuestionTarget(exam) || 0
}

/** Short hint under the upload confirm field. */
export function uploadExpectedCountHint(exam, year) {
  if (exam === 'jee-advanced') return 'Usual for JEE Advanced Paper 1 or Paper 2: 51 questions.'
  if (exam === 'jee-main' && Number(year) >= 2025) return 'Usual for one JEE Main sitting from 2025: 75 questions.'
  if (exam === 'jee-main') return 'Usual for one JEE Main sitting: 90 questions.'
  if (exam === 'neet') return 'Usual for NEET: 180 questions.'
  return 'Enter how many questions the printed paper has.'
}

/**
 * @param {string} exam
 * @param {string} [session]
 * @param {string} [ocrText]
 * @param {number|string|null|undefined} [confirmedExpected] admin-confirmed / upload-confirmed count
 */
export function expectedPyqPaperQuestionTarget(exam, session, ocrText, confirmedExpected) {
  void session
  const confirmed = Math.floor(Number(confirmedExpected) || 0)
  // Upload / Paper facts confirmation always wins over OCR-inflated marker counts.
  if (confirmed >= 8) return confirmed
  // JEE Main sittings are 90 questions (30×3). Old catalog 30 under-counted FIITJEE booklets.
  const catalog = pyqExamCatalogQuestionTarget(exam) || 10
  const fromOcr = inferOcrQuestionCount(ocrText)
  const raw = String(ocrText ?? '')
  if (fromOcr >= 8) {
    // Keep real short OCR counts (e.g. Advanced partial 18). Sparse markers on a long
    // full-paper OCR must not report "~8" against a 90-card Main split.
    if (catalog >= 40 && fromOcr < Math.floor(catalog * 0.35) && raw.length > 20000) {
      return catalog
    }
    // FIITJEE-style Advanced booklet: Mathpix often keeps ~31 of 51 — still a full sitting.
    // Sol. lines after each Q are a stronger signal than raw.length (short fixtures / cropped OCR).
    const sols = (raw.match(/(?:^|\n)\s*(?:\\item\s*\[\s*\])?\s*Sol(?:ution)?\s*[.:=]/gi) || []).length
    if (exam === 'jee-advanced' && fromOcr < 40 && (raw.length > 8000 || sols >= 8)) {
      return catalog
    }
    // Over-count (JA2023P1 lived at 70–72): Sol. leftovers / Gemini fragments.
    // Historical Advanced sittings were often 54 — only clamp severe inflation (>60),
    // not real 54-card papers down to catalog 51.
    if (exam === 'jee-advanced' && catalog >= 40 && fromOcr > 60) {
      return catalog
    }
    return fromOcr
  }
  if (fromOcr >= 4 && !exam) return fromOcr
  return catalog
}

/** Read a confirmed expected count from upload meta / paper / extract opts. */
export function confirmedExpectedFromMeta(meta) {
  const n = Math.floor(
    Number(
      meta?.uploadConfirmedExpected ??
        meta?.expectedQuestionCount ??
        meta?.confirmedExpected ??
        0,
    ) || 0,
  )
  return n >= 8 ? n : 0
}

/**
 * Gemini often turns Sol. / “Hence …” worked text into extra “questions”.
 * @param {unknown} stem
 */
export function looksLikeWorkedSolutionStem(stem) {
  const t = String(stem ?? '').trim()
  if (!t) return false
  if (/^(?:\\item\s*\[\s*\])?\s*Sol(?:ution)?\s*[.:=]/i.test(t)) return true
  if (/^Ans(?:wer)?\s*[.:=]\s*/i.test(t) && t.length < 220) return true
  if (
    /^(?:Hence|Therefore|Thus|So,?\s+the\s+correct|Option\s*\([A-D]\)\s+is\s+correct)/i.test(t) &&
    !/\?/.test(t) &&
    !/\b(?:which of the following|consider the|let\s+[A-Z]\b|match (?:the|each)|paragraph)/i.test(t)
  ) {
    return true
  }
  // FIITJEE Sol. prose peeled mid-working ("If 0<y<3 then given equation…", "For the given equation of EMW…").
  if (
    /^(?:If\s+\$?0\s*[<≤]|If\s+-\d|For the given equation of|can be written as|magnetic field can be expressed)/i.test(
      t,
    ) &&
    !/\b(?:which of the following|consider the following|match (?:the|each)|paragraph)\b/i.test(t)
  ) {
    return true
  }
  return false
}

/**
 * When Gemini page rescue over-counts (71 vs Advanced 51), keep the strongest real cards.
 * @param {any[]} questions
 * @param {number} expected
 */
function pyqStemDedupeKey(text) {
  // Unwrap inline math ($d$ → d) and drop institute page headers so OCR drift
  // reprints collapse, while distinct stems ($x_1$ vs $x_2$) stay unique.
  return String(text ?? '')
    .replace(/\\includegraphics(?:\[[^\]]*\])?\{[^}]*\}/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\bjee\s*\(?\s*advanced\s*\)?[\w.\-–()]{0,48}/gi, ' ')
    .replace(/\$\$([\s\S]*?)\$\$/g, ' $1 ')
    .replace(/\$([^$\n]*)\$/g, ' $1 ')
    .replace(/\\[A-Za-z]+/g, ' ')
    .replace(/[{}_^]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100)
    .toLowerCase()
}

/**
 * True when two normalized stems are the same card.
 * Exact key always matches. Soft prefix only collapses cross-subject institute
 * reprints (OCR latex drift); same-subject near-twins need a longer agreement
 * so legitimate siblings are not wiped down to ~37.
 */
function pyqCardMediaFingerprint(q) {
  const s = String(q?.text ?? q?.stem ?? '')
  const urls = []
  for (const m of s.matchAll(/\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}|!\[[^\]]*\]\(([^)\s]+)\)/gi)) {
    const u = String(m[1] || m[2] || '').trim()
    if (u) urls.push(u)
  }
  return urls.join('|')
}

function pyqCardOptionsFingerprint(q) {
  const opts = Array.isArray(q?.options) ? q.options.map((o) => String(o ?? '').replace(/\s+/g, ' ').trim().toLowerCase()).filter(Boolean) : []
  return opts.length >= 2 ? opts.join(' || ') : ''
}

function pyqCardsDifferByMediaOrOptions(qA, qB, subA = '', subB = '') {
  if (!qA || !qB) return false
  const mA = pyqCardMediaFingerprint(qA)
  const mB = pyqCardMediaFingerprint(qB)
  if (mA && mB && mA !== mB) return true
  const sa = String(subA || '').trim().toLowerCase()
  const sb = String(subB || '').trim().toLowerCase()
  const sameOrUnknown = !sa || !sb || sa === sb
  if (sameOrUnknown) {
    const oA = pyqCardOptionsFingerprint(qA)
    const oB = pyqCardOptionsFingerprint(qB)
    if (oA && oB && oA !== oB) return true
  }
  return false
}

function pyqStemKeysMatch(a, b, subA = '', subB = '', qA = null, qB = null) {
  if (!a || !b) return false
  if (pyqCardsDifferByMediaOrOptions(qA, qB, subA, subB)) return false
  if (a === b) {
    if (a.length < 20) return false
    // Short blank stems often repeat with different printed numbers:
    // Chem Q5/Q9 both "The value of x is ____.", and Phys Q6 can share that
    // wording too (2021 P1). Only collapse exact reprints that keep the same
    // printed number across subjects (FIITJEE booklet padding).
    const pa = Number(qA?.printedNumber ?? qA?.questionNumber ?? 0)
    const pb = Number(qB?.printedNumber ?? qB?.questionNumber ?? 0)
    if (pa > 0 && pb > 0 && pa !== pb) return false
    return true
  }
  if (a.length < 28 || b.length < 28) return false
  // Short Match/List template openings may legitimately repeat — only exact key collapses those.
  if (/^match (?:the|each)|list i\b|column i\b/.test(a) || /^match (?:the|each)|list i\b|column i\b/.test(b)) {
    return a === b
  }
  const sa = String(subA || '').trim().toLowerCase()
  const sb = String(subB || '').trim().toLowerCase()
  const known = (s) => s && s !== 'unknown'
  // Soft prefix only for clear cross-subject institute reprints. Same-subject /
  // untagged near-twins must match exactly — soft 60 was wiping real 54-card
  // Advanced papers (2016/2017) down to catalog 51.
  const crossSubject = known(sa) && known(sb) && sa !== sb
  if (!crossSubject) return false
  const n = Math.min(60, a.length, b.length)
  return a.slice(0, n) === b.slice(0, n)
}

function pyqStemAlreadySeen(seen, key, subject = '', q = null) {
  if (!key || key.length < 20) return false
  for (const prev of seen) {
    if (pyqStemKeysMatch(prev.key, key, prev.subject, subject, prev.q, q)) return true
  }
  return false
}

/**
 * True when the same question stem was split twice under different subjects
 * (typical FIITJEE booklet “paper” upload padded to 51).
 * @param {unknown[]} questions
 */
export function officialPyqQuestionsHaveCrossSubjectReprints(questions) {
  const list = Array.isArray(questions) ? questions : []
  const rows = list.map((q) => ({
    q,
    key: pyqStemDedupeKey(String(q?.text ?? q?.stem ?? '')),
    subject: pyqTrimSubjectHint(q),
  }))
  let reprints = 0
  for (let i = 0; i < rows.length; i += 1) {
    const a = rows[i]
    if (a.key.length < 20) continue
    for (let j = i + 1; j < rows.length; j += 1) {
      const b = rows[j]
      const cross = (a.subject && b.subject && a.subject !== b.subject) || j - i >= 8
      if (cross && pyqStemKeysMatch(a.key, b.key, a.subject, b.subject, a.q, b.q)) {
        reprints += 1
        break
      }
    }
  }
  return reprints >= 2
}

function pyqTrimSubjectHint(q) {
  const tagged = String(q?.subject || '').trim().toLowerCase()
  // Trust subject tags including admin_facts stamps. Ignoring facts made short
  // blank stems ("The value of x is ____.") in Physics and Chemistry look
  // untagged and collapse together during trim (2021 P1 Q5/Q9 wiped).
  if (tagged && tagged !== 'unknown') return tagged
  const stem = String(q?.text ?? q?.stem ?? '')
  if (
    /\\ce\{|smiles|colloids|hybridisation|organic|reagent|molecul|isomer|urea|complex(?:es)?\b|reaction of \d/i.test(
      stem,
    )
  ) {
    return 'chemistry'
  }
  if (
    /electric field|electromagnetic|capacitor|radioactive|thermodynamic|newton|velocity|magnetic|monochromatic light|glass slab|refractive|thin rod|free to rotate|hollow spherical|black bod(?:y|ies)|evacuated hollow|angular momentum|moment of inertia/i.test(
      stem,
    )
  ) {
    return 'physics'
  }
  if (
    /differentiable|\\mathbb\{R\}|matrix|eigen|probability|triangle|integral|polynomial|five digit|tan\s*\^?\{?-?1\}|arctan|position vectors?/i.test(
      stem,
    )
  ) {
    return 'mathematics'
  }
  return ''
}

export function trimOverCountPyqQuestions(questions, expected) {
  const list = Array.isArray(questions) ? questions : []
  const target = Math.max(0, Math.floor(Number(expected) || 0))
  if (!target) return list
  const stemKeys = list.map((q) => pyqStemDedupeKey(String(q?.text ?? q?.stem ?? '')))
  const subjects = list.map((q) => pyqTrimSubjectHint(q))
  const hasDupStems = stemKeys.some(
    (key, i) =>
      key.length >= 20 &&
      stemKeys.some((other, j) => i !== j && pyqStemKeysMatch(key, other, subjects[i], subjects[j], list[i], list[j])),
  )
  // Institute booklets often land exactly at 51 with reprinted Physics/Chem stems.
  // Still collapse duplicates even when the count already matches the target.
  if (list.length <= target + 2 && !hasDupStems) return list

  const scored = list.map((q, i) => {
    const stem = String(q?.text ?? q?.stem ?? '').trim()
    const opts = Array.isArray(q?.options) ? q.options.map((o) => String(o ?? '').trim()).filter(Boolean) : []
    let score = Math.min(stem.length, 400)
    // Honest end-key / OCR-gap placeholders must survive trim — empty stems otherwise lose to Sol. junk.
    if (q?.placeholder === true) score += 5000
    if (opts.length >= 3) score += 100
    else if (opts.length === 0 && q?.placeholder !== true) score -= 50
    if (looksLikeWorkedSolutionStem(stem)) score -= 600
    if (/\?|which of the following|consider the|let\s+|match (?:the|each)|paragraph/i.test(stem)) {
      score += 50
    }
    if (opts.length >= 2 && new Set(opts.map((o) => o.toLowerCase())).size < opts.length) score -= 80
    return { q, i, score, key: stemKeys[i], subject: subjects[i] }
  })
  scored.sort((a, b) => b.score - a.score || a.i - b.i)
  // Prefer unique stems so Chemistry/Math slots are not filled with Physics reprints.
  // Still skip Sol./Hence junk (negative score) until a last-resort fill.
  const keep = []
  /** @type {Array<{ key: string, subject: string }>} */
  const seen = []
  for (const row of scored) {
    if (keep.length >= target) break
    if (row.score < 0) continue
    if (pyqStemAlreadySeen(seen, row.key, row.subject, row.q)) continue
    if (row.key.length >= 20) seen.push({ key: row.key, subject: row.subject, q: row.q })
    keep.push(row.i)
  }
  // Fill remaining with next-best unique cards (still skip Sol. when possible).
  if (keep.length < target) {
    for (const row of scored) {
      if (keep.length >= target) break
      if (keep.includes(row.i)) continue
      if (row.score < 0) continue
      if (pyqStemAlreadySeen(seen, row.key, row.subject, row.q)) continue
      if (row.key.length >= 20) seen.push({ key: row.key, subject: row.subject, q: row.q })
      keep.push(row.i)
    }
  }
  // Last resort: allow Sol./weak cards if still short — but never re-add a stem we already kept.
  // Padding with reprints hides missing questions behind a fake 51 on institute booklets.
  if (keep.length < target) {
    for (const row of scored) {
      if (keep.length >= target) break
      if (keep.includes(row.i)) continue
      if (pyqStemAlreadySeen(seen, row.key, row.subject, row.q)) continue
      if (row.key.length >= 20) seen.push({ key: row.key, subject: row.subject, q: row.q })
      keep.push(row.i)
    }
  }
  const keepSet = new Set(keep)
  return list.filter((_, i) => keepSet.has(i))
}

/** Count real question markers in OCR (not fixed catalog 51). Marker/regex only — never full split on UI thread. */
export function inferOcrQuestionCount(ocrText) {
  const raw = String(ocrText ?? '').trim()
  if (!raw) return 0
  const markers = countMathpixQuestionMarkers(raw)
  const likely = countLikelyPyqQuestionsInText(raw)
  return Math.max(markers, likely)
}

/** Warn / distrust structured Gemini JSON below this count. */
export function pyqExtractLowCountThreshold(exam) {
  if (exam === 'jee-advanced') return 40
  if (exam === 'jee-main') return 20
  if (exam === 'neet') return 30
  return 8
}

/** @param {unknown} text */
function draftShowsRawCodeLeak(text) {
  const t = String(text ?? '')
  return (
    /\\begin\{tabular\}/i.test(t) ||
    /<smiles[\s>]/i.test(t) ||
    /\\end\{document\}/i.test(t) ||
    /\\documentclass/i.test(t)
  )
}

/** @param {unknown} q */
function draftCardLooksClean(q) {
  const stem = String(q?.text ?? q?.stem ?? '').trim()
  if (!stem || stem.length < 10) return false
  if (draftShowsRawCodeLeak(stem)) return false
  const opts = Array.isArray(q?.options) ? q.options : []
  const filled = opts.filter((o) => String(o ?? '').trim()).length
  if (opts.some((o) => draftShowsRawCodeLeak(o))) return false
  if (filled >= 2) return true
  if (looksLikeMatchingListStem(stem) || /List-I|List-II|Match each entry/i.test(stem)) return true
  const qt = String(q?.questionType ?? '')
  if ((qt === 'integer' || qt === 'numerical') && stem.length >= 20) return true
  return false
}

/**
 * True when Mathpix marker split (+ heal) is good enough to skip Gemini structure OCR.
 * @param {unknown[]} questions
 * @param {string} rawText
 * @param {{ exam?: string, examPatternId?: string, session?: string }} [paperMeta]
 */
export function localMathpixSplitGoodEnough(questions, rawText, paperMeta = {}) {
  const list = Array.isArray(questions) ? questions : []
  const raw = String(rawText ?? '')
  if (!list.length || localPyqTextLooksGarbled(raw)) return false
  if (geminiStructureFailedSplit(list.length, raw)) return false
  if (!looksLikeMathpixLatexPaper(raw) && countMathpixQuestionMarkers(raw) < 8) return false

  const exam = String(paperMeta.exam ?? paperMeta.examPatternId ?? '')
  const confirmed = confirmedExpectedFromMeta(paperMeta)
  const expected = expectedPyqPaperQuestionTarget(exam, paperMeta.session, raw, confirmed)
  const ocrCount = inferOcrQuestionCount(raw)
  // Confirmed upload / Paper facts count beats inflated OCR marker counts for “good enough”.
  const target = confirmed >= 8 ? confirmed : ocrCount >= 8 ? ocrCount : expected
  const minKeep = pyqExtractLowCountThreshold(exam)
  const count = list.length

  const nearExpected =
    target > 0
      ? count >= Math.max(minKeep, target - 2) && count <= target + 2
      : count >= minKeep
  if (!nearExpected) return false

  let bad = 0
  for (const q of list) {
    if (!draftCardLooksClean(q)) bad += 1
  }
  const maxBad = Math.max(1, Math.floor(count * 0.06))
  if (bad > maxBad) return false
  const extra = diagnoseLocalUploadSplit(list, raw, paperMeta)
  return extra.reasons.every((r) => r !== 'incomplete-stem' && r !== 'missing-list-i' && r !== 'missing-figures' && r !== 'raw-aligned-code')
}

/** @param {import('./bulkExtractClean.js').OfficialPyqExtractSummary} summary */
export function formatOfficialPyqExtractSummary(summary) {
  if (!summary) return ''
  const bits = [`Found ${summary.found} questions (detected ~${summary.expected} in OCR)`]
  if (summary.instructionFiltered > 0) {
    bits.push(`${summary.instructionFiltered} instruction block(s) skipped`)
  }
  if (summary.rejectedCount > 0) {
    bits.push(`${summary.rejectedCount} Gemini row(s) rejected`)
  }
  bits.push(`source: ${summary.source}`)
  if (summary.lowCountWarning) {
    bits.push(
      `DO NOT APPROVE if under ${summary.minApprove ?? 40} — re-upload or Re-parse stored OCR`,
    )
  }
  return `Extract summary: ${bits.join(' · ')}`
}

/** Numbered stems or (A) blocks — used to skip Gemini when the PDF text layer is already a full paper. */
export function countLikelyPyqQuestionsInText(text) {
  const t = String(text ?? '')
  if (!t.trim()) return 0
  const markers = countMathpixQuestionMarkers(t)
  const numbered = (t.match(/(?:^|\n)\s*(?:Q\s*\.?\s*)?\d{1,2}[\.\)]\s+\S/g) || []).length
  const mcq = (t.match(/\(\s*A\s*\)/g) || []).length
  // FIITJEE-style booklets print Sol. after each item; worked solutions also use (A)–(D),
  // so a raw (A) count can read ~55 while Mathpix only labelled ~31 real questions.
  const sols = (t.match(/(?:^|\n)\s*(?:\\item\s*\[\s*\])?\s*Sol(?:ution)?\s*[.:=]/gi) || []).length
  if (sols >= 8 && markers >= 8 && mcq > markers + 5) {
    return Math.max(numbered, markers)
  }
  return Math.max(numbered, mcq, markers)
}

/**
 * Mathpix OCR / local split is too thin for this exam sitting — Gemini must read the PDF pages.
 * Typical case: solutions booklet where Mathpix kept ~32 of 51 Advanced questions.
 * @param {string} exam
 * @param {unknown} ocrText
 * @param {number} [questionCount]
 */
export function mathpixOcrNeedsGeminiPageRescue(exam, ocrText, questionCount = 0) {
  const minKeep = pyqExtractLowCountThreshold(exam)
  if (minKeep < 20) return false
  const raw = String(ocrText ?? '')
  const markers = countMathpixQuestionMarkers(raw)
  let n = Math.max(Number(questionCount) || 0, markers)
  if (n >= minKeep) return false
  // Rich FIITJEE/Allen inline solutions booklet already covers the sitting — do not run slow Gemini page rescue.
  const solMarks = (raw.match(/(?:^|\n)[ \t]*(?:\\item\s*\[\s*\])?\s*Sol(?:ution)?\s*[.:=]/gi) || []).length
  if (solMarks >= 12) {
    const instCount = readInstituteSolutions(raw)?.entries?.size || 0
    n = Math.max(n, instCount)
    if (n >= minKeep) return false
  }
  if (raw.length < 2500 && n >= Math.max(8, Math.floor(minKeep * 0.55))) return false
  return true
}

/**
 * Broken official-PDF text layer / Tesseract soup — not a readable JEE paper.
 * Examples: "f () x", smashed limits, options like "11 31 x - 11 9 x 10".
 * @param {string} text
 */
export function localPyqTextLooksGarbled(text) {
  const t = String(text ?? '').trim()
  if (!t) return true
  if (t.length < 80) return true
  if (looksLikeMathpixLatexPaper(t)) return false
  if (/[a-z]\s*\(\s*\)\s*[a-z]/i.test(t) && (/f\s*\(\s*\)\s*x/i.test(t) || (t.match(/[a-z]\s*\(\s*\)\s*[a-z]/gi) || []).length >= 3)) {
    return true
  }
  if (/\blim\s+[a-z]\s+\d{1,3}\b/i.test(t) && !/\\lim\s*_/.test(t) && /1t\s*→|xt\s*[⁹9]|t\s*→\s*xt/i.test(t)) {
    return true
  }
  if ((t.match(/\b11\s+\d{1,2}\s+x\b/g) || []).length >= 2) return true
  const latexBits = (t.match(/\$[^$]{2,}\$/g) || []).length + (t.match(/\\frac|\\int|\\lim/g) || []).length
  const mathWords = (t.match(/\b(?:lim|integral|differentiable|continuously|then,? for all)\b/gi) || []).length
  if (t.length >= 800 && mathWords >= 6 && latexBits < 3) return true
  const pages = Math.max(1, (t.match(/--- page ---/g) || []).length + 1)
  if (t.length / pages < 220 && countLikelyPyqQuestionsInText(t) < 12) return true
  return false
}

export function officialPyqStemsLookGarbled(questions) {
  const blob = (questions ?? []).map((q) => String(q?.text ?? '')).join('\n')
  return localPyqTextLooksGarbled(blob)
}

export function localPyqTextLooksComplete(text, exam = '') {
  const t = String(text ?? '')
  if (localPyqTextLooksGarbled(t)) return false
  const likely = countLikelyPyqQuestionsInText(t)
  const min = exam ? pyqExtractLowCountThreshold(exam) : 18
  const need = min >= 40 ? min : Math.min(18, min)
  return t.length >= 2500 && likely >= need
}

/**
 * @typedef {{
 *   expected: number
 *   found: number
 *   structuredCount: number
 *   textParseCount: number
 *   rejectedCount: number
 *   instructionFiltered: number
 *   source: string
 *   lowCountWarning: boolean
 *   minApprove?: number
 *   preparedTextLength: number
 * }} OfficialPyqExtractSummary
 */
function hasMathpixStructure(text) {
  const s = String(text ?? '')
  return /cdn\.mathpix\.com|\\includegraphics|\\item\s*\[\s*(?:\*?\s*Q|\]\s*\*?\s*Q)|\\begin\{tabular\}|\\section\*?\{\s*(?:ANSWER\s*KEY|HINTS)/i.test(s)
}

/** Soft normalize so latex drift ($f:[1$ vs $f : [1$) still matches across OCR engines. */
function ocrCombineNormalize(text) {
  return String(text ?? '')
    .replace(/\\[A-Za-z]+/g, ' ')
    .replace(/[{}$^_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

export function combinePyqPreparedOcrText(...parts) {
  const chunks = parts.map((p) => String(p ?? '').trim()).filter(Boolean)
  if (!chunks.length) return ''
  if (chunks.length === 1) return chunks[0]
  // Keep Mathpix LaTeX/figures primary so a longer Gemini-only chunk never drops Mathpix crops or keys.
  const sorted = [...chunks].sort((a, b) => {
    const ma = hasMathpixStructure(a) ? 1 : 0
    const mb = hasMathpixStructure(b) ? 1 : 0
    if (ma !== mb) return mb - ma
    return b.length - a.length
  })
  let out = sorted[0]
  for (let i = 1; i < sorted.length; i += 1) {
    const extra = sorted[i]
    if (extra.length < 80) continue
    const outNorm = ocrCombineNormalize(out)
    const headProbe = ocrCombineNormalize(extra.slice(0, 120)).slice(0, 36)
    const mid = Math.floor(extra.length / 2)
    const midProbe = ocrCombineNormalize(extra.slice(mid, mid + 120)).slice(0, 36)
    const duplicate =
      headProbe.length >= 24 &&
      outNorm.includes(headProbe) &&
      (midProbe.length < 24 || outNorm.includes(midProbe))
    // Primary already a full Sol.-dense paper + extra looks like another full sitting → skip
    // (Mathpix + PDF text layer used to append "--- ocr supplement ---" and double 51→102).
    const solPrimary = (out.match(/\bSol(?:ution)?\.?\b/gi) || []).length
    const qPrimary = countMathpixQuestionMarkers(out)
    const qExtra = countMathpixQuestionMarkers(extra)
    const fullSittingDup =
      solPrimary >= 12 && qPrimary >= 30 && qExtra >= Math.max(20, Math.floor(qPrimary * 0.55))
    if (!duplicate && !fullSittingDup) {
      out += `\n\n--- ocr supplement ---\n\n${extra}`
    }
  }
  return out
}

/** @param {any[]} questions @param {string[]} rejected */
function filterInstructionQuestionsFromRows(questions, rejected) {
  /** @type {any[]} */
  const kept = []
  let instructionFiltered = 0
  for (const q of questions ?? []) {
    // Honest OCR/end-key gap cards have empty stems — never drop them as "instructions".
    if (q?.placeholder === true) {
      kept.push(q)
      continue
    }
    const stem = String(q?.text ?? '').trim()
    if (!stem) continue
    const cleaned = stripPageBreakAndSectionGlue(stem)
    if (looksLikeAnswerKeyMappingBlob(stem) || looksLikeAnswerKeyMappingBlob(cleaned)) {
      instructionFiltered += 1
      rejected.push(`Filtered answer-key blob: ${stem.slice(0, 72)}`)
      continue
    }
    if (looksLikeWorkedSolutionStem(stem) || looksLikeWorkedSolutionStem(cleaned)) {
      instructionFiltered += 1
      rejected.push(`Filtered worked solution as question: ${stem.slice(0, 72)}`)
      continue
    }
    if (looksLikePyqSectionInstructionStem(stem) || looksLikePyqSectionInstructionStem(cleaned)) {
      instructionFiltered += 1
      rejected.push(`Filtered instruction: ${stem.slice(0, 72)}`)
      continue
    }
    if (/^(?:is equal to|then)\s*[:.]?\s*$/i.test(cleaned)) {
      instructionFiltered += 1
      rejected.push(`Filtered orphan closer: ${stem.slice(0, 72)}`)
      continue
    }
    if (looksLikeMatchInstructionOnly(cleaned)) {
      instructionFiltered += 1
      rejected.push(`Filtered match instruction: ${stem.slice(0, 72)}`)
      continue
    }
    if (instructionLikeOptions(q?.options)) {
      instructionFiltered += 1
      rejected.push(`Filtered marking options: ${stem.slice(0, 72)}`)
      continue
    }
    kept.push(q)
  }
  return { questions: kept, instructionFiltered }
}

/** @param {string} exam */
function expectedMinQuestionCount(exam) {
  return pyqExtractLowCountThreshold(exam)
}

/** @param {any[]} lists */
function mergeUniquePyqQuestions(lists) {
  /** @type {any[]} */
  const out = []
  const indexByKey = new Map()
  for (const list of lists) {
    for (const q of list ?? []) {
      const stem = String(q?.text ?? q?.stem ?? '').trim()
      if (!stem || looksLikePyqSectionInstructionStem(stem) || looksLikeAnswerKeyMappingBlob(stem)) continue
      if (looksLikeWorkedSolutionStem(stem)) continue
      if (/^(?:is equal to|then)\s*[:.]?\s*$/i.test(stem)) continue
      const folded = stem
        .replace(/^(?:Q(?:uestion)?\s*\.?\s*\d{1,2}|\d{1,2})[\.\):\s]\s*/i, '')
        .replace(/\$[^$]*\$/g, ' ')
        .replace(/\s+/g, ' ')
      // Slightly longer key + latex stripped → fewer near-duplicate Gemini stems kept.
      const key = folded.slice(0, 96).toLowerCase()
      const existingAt = indexByKey.get(key)
      const row = q?.text ? q : { ...q, text: stem }
      if (existingAt != null) {
        if (stem.length > String(out[existingAt].text ?? out[existingAt].stem ?? '').length) {
          out[existingAt] = row
        }
        continue
      }
      indexByKey.set(key, out.length)
      out.push(row)
    }
  }
  return out
}

/**
 * Pull OCR blob saved during import (notes field: "Imported from …" then prepared text).
 * @param {string} notes
 */
function sliceNotesAfterMarker(raw, marker) {
  const re = new RegExp(`\\n${marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n`, 'i')
  const m = raw.search(re)
  if (m < 0) return ''
  let body = raw.slice(m + `\n${marker}\n`.length)
  const next = body.search(/\n--- (?:prepared-ocr|pdf-text|vision-ocr) ---\n/i)
  if (next >= 0) body = body.slice(0, next)
  return body.trim()
}

export function extractPreparedTextFromPaperNotes(notes) {
  const raw = String(notes ?? '').trim()
  if (!raw) return ''
  const vision = sliceNotesAfterMarker(raw, PYQ_VISION_TEXT_MARKER)
  if (vision.length >= 80) return vision
  const prepared = sliceNotesAfterMarker(raw, PYQ_PREPARED_OCR_MARKER)
  if (prepared.length >= 80) return prepared
  // Lean saves often keep only --- pdf-text --- (no prepared-ocr / vision block).
  const pdfText = sliceNotesAfterMarker(raw, PYQ_PDF_TEXT_MARKER)
  if (pdfText.length >= 80) return pdfText
  const ocrMark = raw.search(new RegExp(`\\n${PYQ_PREPARED_OCR_MARKER}\\n`, 'i'))
  if (ocrMark >= 0) {
    return raw.slice(ocrMark + `\n${PYQ_PREPARED_OCR_MARKER}\n`.length).trim()
  }
  const marker = /^Imported from [^\n]+\n\n/im
  const m = raw.match(marker)
  let body = m ? raw.slice(m.index + m[0].length).trim() : raw
  body = body.replace(/^Extract summary:[^\n]+\s*/im, '').trim()
  if (body.length > 400 && !/^Imported from /i.test(body.slice(0, 80))) return body
  return body
}

/** Persist raw PDF text + vision text so Re-parse is not stuck on garbled text-layer soup. */
export function formatOfficialPyqStoredNotes({ fileName, summaryLine, pdfText, visionText }) {
  const pdf = String(pdfText ?? '').trim()
  const vision = String(visionText ?? '').trim()
  const best = vision.length >= 80 ? vision : pdf
  return [
    fileName ? `Imported from ${fileName}` : '',
    summaryLine,
    pdf ? `${PYQ_PDF_TEXT_MARKER}\n\n${pdf}` : '',
    vision ? `${PYQ_VISION_TEXT_MARKER}\n\n${vision}` : '',
    best ? `${PYQ_PREPARED_OCR_MARKER}\n\n${best}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** Prefer a dedicated preparedText field, then notes. */
export function officialPyqStoredOcrText(paper) {
  const rawDedicated = String(paper?.preparedText ?? '')
  const dedicated = sanitizeMathpixOcrText(rawDedicated)
  const fromNotes = sanitizeMathpixOcrText(extractPreparedTextFromPaperNotes(paper?.notes))
  // Skip FIITJEE PDF font-junk in preparedText when Mathpix vision lives in notes.
  const pua = (rawDedicated.match(/[\uE000-\uF8FF]/g) || []).length
  const notesMath = (fromNotes.match(/\\frac|\$/g) || []).length
  const dedicatedMath = (dedicated.match(/\\frac|\$/g) || []).length
  if (fromNotes.length >= 80 && dedicated.length >= 80 && pua >= 40 && notesMath > dedicatedMath * 2) {
    return fromNotes
  }
  if (dedicated.length >= 80) return dedicated
  return fromNotes
}

function buildStructuredPyqRows(structured, payload, defaults, slotMap) {
  const healed = mergeOrphanStemContinuations(
    structured.map((q) => ({ ...q, text: stripPageBreakAndSectionGlue(q.text) })),
  ).map((q) => ({
    ...q,
    text: stripPageBreakAndSectionGlue(extendStemFromSource(q.text, payload.text)),
  }))
  return parsedBulkToPyqItems(healed, defaults, 0, slotMap).map(repairGeminiPyqBankItem)
}

function buildTextFallbackPyqRows(text, payload, defaults, slotMap) {
  const engine = polishEngineForPyq(payload.engine)
  const paper = parsePyqPaperContent(text, engine)
  const sourceText = paper.preparedText || text
  return parsedBulkToPyqItems(
    mergeOrphanStemContinuations(paper.questions).map((q) => ({
      ...q,
      text: extendStemFromSource(q.text, sourceText),
    })),
    defaults,
    0,
    slotMap,
  ).map(repairGeminiPyqBankItem)
}

function buildMathpixSplitPyqRows(text, payload, defaults, slotMap) {
  const { blocks } = splitMathpixQuestionBlocks(text)
  if (blocks.length < 2) return []
  const parsed = blocks
    .map((block, i) => {
      const body = stripMathpixQuestionMarker(block)
      const pq = parseQuestionText(body)
      const stem = String(pq.text || body).trim()
      const options = Array.isArray(pq.options) ? [...pq.options] : ['', '', '', '']
      while (options.length < 4) options.push('')
      return {
        text: stem,
        options: options.slice(0, 4),
        questionType: inferBulkQuestionType(stem, pq) || 'single_correct',
        questionNumber: extractMathpixQuestionNumber(block) || i + 1,
      }
    })
    .filter((q) => q.text.length >= 12 && !looksLikePyqSectionInstructionStem(q.text))
  if (parsed.length < 2) return []
  const sourceText = payload.text || text
  return parsedBulkToPyqItems(
    mergeOrphanStemContinuations(parsed).map((q) => ({
      ...q,
      text: extendStemFromSource(q.text, sourceText),
    })),
    defaults,
    0,
    slotMap,
  ).map(repairGeminiPyqBankItem)
}

/**
 * Paper identity comes from the teacher form — never from a hallucinated Gemini year/date.
 * @param {{
 *   exam?: string
 *   examPatternId?: string
 *   year?: number
 *   pyqYear?: number
 *   pyqDate?: string
 *   pyqShift?: number
 *   session?: string
 *   pyqSession?: string
 *   paperId?: string
 *   paperLabel?: string
 *   sourceLabel?: string
 *   subject?: string
 *   chapter?: string
 * }} paperMeta
 */
export function officialPyqPaperDefaults(paperMeta) {
  const exam = normalizePyqExamId(paperMeta?.exam || paperMeta?.examPatternId)
  const year = normalizePyqYearValue(paperMeta?.year ?? paperMeta?.pyqYear)
  const ids = buildPyqPaperIds({
    pyqYear: year,
    examPatternId: exam,
    pyqDate: paperMeta?.pyqDate,
    pyqShift: paperMeta?.pyqShift,
    pyqSession: paperMeta?.session || paperMeta?.pyqSession,
    paperId: paperMeta?.paperId,
    paperLabel: paperMeta?.paperLabel,
  })
  return {
    pyqYear: year,
    examPatternId: exam,
    paperId: ids.paperId,
    paperLabel: ids.paperLabel,
    pyqDate: ids.pyqDate,
    pyqShift: ids.pyqShift,
    pyqSession: ids.pyqSession,
    sourceLabel: paperMeta?.sourceLabel,
    subject: paperMeta?.subject,
    chapter: paperMeta?.chapter || 'General',
  }
}

/**
 * Turn a Gemini vision extract (or OCR text) into PYQ rows tagged to one paper.
 * Prefers structured questions[] so local OCR polish cannot smash Gemini LaTeX.
 * @param {unknown} extracted
 * @param {Parameters<typeof officialPyqPaperDefaults>[0]} paperMeta
 * @param {{ existingQuestionCount?: number, printedAnswerKey?: Map<number, string> }} [opts]
 *   `printedAnswerKey` is read from stored text that was already cleaned of its answer boxes.
 *   An upload's `extracted.printedAnswerKey` was read from the raw OCR before cleaning.
 */
export function questionsFromOfficialPyqExtract(extracted, paperMeta, opts = {}) {
  const raw = coercePyqExtractPayload(extracted).text
  /** Answers / solutions printed after the last question: split without them, then put them on the cards. */
  const end = readEndAnswerSection(raw)
  if (end) {
    const input = typeof extracted === 'string' ? end.questionText : { ...extracted, text: end.questionText, raw: undefined }
    const built = questionsFromOfficialPyqExtract(input, paperMeta, opts)
    // Word/FIITJEE OCR often drops whole stems while the end key still names them.
    // Insert honest empty placeholders (never invent stems), then stamp + fill keys —
    // same contract as paperItemsFromMathpixOcr so Official / any-paper / book agree.
    const ocrForStamp = String(built.preparedText ?? end.questionText ?? '')
    const sectionMap = parsePaperSectionMap(ocrForStamp)
    let questions = insertMissingEndKeyPlaceholders(built.questions ?? [], end).map((q, i) => ({
      ...q,
      pyqSlot: i + 1,
      questionNumber: i + 1,
    }))
    questions = stampSubjectsFromPaper(questions, ocrForStamp, sectionMap)
    questions = applyEndAnswerSection(questions, end, { fillOnly: true })
    return {
      ...built,
      questions,
      preparedText: `${String(built.preparedText ?? '').trimEnd()}\n\n${end.sectionText}\n`,
      summary: built.summary
        ? { ...built.summary, found: questions.length, expected: Math.max(built.summary.expected || 0, questions.length) }
        : built.summary,
    }
  }
  const fromText = readPrintedAnswerKey(raw)
  const given = [opts.printedAnswerKey, extracted?.printedAnswerKey].find((k) => k instanceof Map && k.size)
  const printedKey = fromText.size ? fromText : given || fromText
  if (!printedKey.size) return questionsFromOfficialPyqExtractText(extracted, paperMeta, opts)
  const text = stripPrintedAnswerBoxes(raw)
  const input = typeof extracted === 'string' ? text : { ...extracted, text, raw: undefined }
  const built = questionsFromOfficialPyqExtractText(input, paperMeta, opts)
  return {
    ...built,
    questions: applyPrintedAnswerKey(built.questions ?? [], printedKey),
    preparedText: `${String(built.preparedText ?? '').trimEnd()}${formatStoredPrintedAnswerKey(printedKey)}`,
  }
}

/**
 * @param {unknown} extracted
 * @param {Parameters<typeof officialPyqPaperDefaults>[0]} paperMeta
 * @param {{ existingQuestionCount?: number }} [opts]
 */
function questionsFromOfficialPyqExtractText(extracted, paperMeta, opts = {}) {
  const payload = coercePyqExtractPayload(extracted)
  const defaults = officialPyqPaperDefaults(paperMeta)
  const exam = defaults.examPatternId
  const slotMap = flattenPaperQuestionMap(exam)
  /** @type {string[]} */
  const rejected = []
  const structured = []
  const rawForMap = String(payload.text ?? extracted?.text ?? extracted?.visionText ?? '')
  const sectionMap = parsePaperSectionMap(rawForMap)
  const text = sanitizeMathpixOcrText(payload.text)
  payload.text = text
  const confirmed =
    confirmedExpectedFromMeta(paperMeta) || confirmedExpectedFromMeta(opts) || 0
  const expected = expectedPyqPaperQuestionTarget(exam, paperMeta?.session, text, confirmed)
  const trustThreshold = pyqExtractLowCountThreshold(exam)
  const existingFromCaller = Number(opts.existingQuestionCount)

  payload.questions.forEach((raw, i) => {
    const v = validateGeminiPyqExtractItem(raw)
    if (!v.ok) {
      rejected.push(`Q${i + 1}: ${v.error}`)
      return
    }
    if (textIsMostlyHindi(v.item.stem)) {
      rejected.push(`Q${i + 1}: Hindi copy of a question (English is kept)`)
      return
    }
    // Upload is the split only. Tags, AI answers, and solutions come from the
    // Hybrid AI fill after Approve; an answer printed on the paper stays.
    const printed = v.item.answerKeyVisible || raw?.answerSource === 'from_paper'
    structured.push({
      text: v.item.stem,
      options: v.item.options,
      ...(printed
        ? {
            correctIndex: v.item.correctIndex,
            correctInteger: v.item.correctInteger,
            correctNumerical: v.item.correctNumerical,
          }
        : {}),
      ...((raw?.solutionSource === 'from_paper' || raw?.solutionPrinted === true || raw?.solution_printed === true) &&
      v.item.solution
        ? { solution: v.item.solution, solutionSource: 'from_paper' }
        : {}),
      subject: v.item.subject || defaults.subject || 'physics',
      chapter: defaults.chapter || 'General',
      questionType: v.item.questionType || 'single_correct',
      questionNumber: v.item.number ?? i + 1,
    })
  })

  const markerCount = countMathpixQuestionMarkers(text)
  // Mathpix markers incomplete (e.g. 32 of 51) but Gemini already read every PDF page —
  // keep that set before shouldRebuild refuses to "shrink" 51 down to 31 markers.
  if (
    structured.length >= trustThreshold &&
    structured.length > markerCount + 2 &&
    (markerCount < trustThreshold || payload.geminiPageRescue === true)
  ) {
    let fromPages = healPaperItemCards(buildStructuredPyqRows(structured, payload, defaults, slotMap))
    const pageFiltered = filterInstructionQuestionsFromRows(fromPages, rejected)
    fromPages = pageFiltered.questions
    // Rescue over-count (e.g. 71 vs Advanced 51): drop Sol. leftovers / weak duplicates.
    // Prefer upload-confirmed count, then catalog / OCR target.
    const catalog = pyqExamCatalogQuestionTarget(exam)
    const trimTo = Math.max(confirmed || 0, expected, catalog || 0, trustThreshold)
    if (trimTo >= trustThreshold && fromPages.length > trimTo + 2) {
      const before = fromPages.length
      fromPages = trimOverCountPyqQuestions(fromPages, trimTo)
      if (fromPages.length < before) {
        rejected.push(`Trimmed Gemini page rescue ${before} → ${fromPages.length} (target ~${trimTo})`)
      }
    }
    if (fromPages.length >= trustThreshold) {
      fromPages = finalizeExtractedPyqQuestions(fromPages, text, paperMeta, exam)
      const afterHeal = filterInstructionQuestionsFromRows(fromPages, rejected)
      fromPages = afterHeal.questions
      const summary = {
        expected: trimTo >= trustThreshold ? trimTo : Math.max(expected, fromPages.length),
        found: fromPages.length,
        structuredCount: structured.length,
        textParseCount: markerCount,
        rejectedCount: rejected.length,
        instructionFiltered: pageFiltered.instructionFiltered + afterHeal.instructionFiltered,
        source: 'gemini-page-rescue',
        lowCountWarning: fromPages.length < trustThreshold,
        minApprove: trustThreshold,
        preparedTextLength: text.length,
      }
      return {
        questions: fromPages,
        rejected,
        source: 'gemini-page-rescue',
        engine: payload.engine || 'cloud-vision',
        preparedText: text,
        instructionText: '',
        summary,
      }
    }
  }
  const rebuildExisting =
    Number.isFinite(existingFromCaller) && existingFromCaller >= 0
      ? existingFromCaller
      : structured.length
  if (shouldRebuildFromMathpixOcr(text, rebuildExisting, expected)) {
    const canonical = paperItemsFromMathpixOcr(text, { paperMeta: defaults, sectionMap })
    let questions = parsedBulkToPyqItems(canonical, defaults, 0, slotMap).map(repairGeminiPyqBankItem)
    questions = finalizeExtractedPyqQuestions(questions, text, paperMeta, exam)
    const filtered = filterInstructionQuestionsFromRows(questions, rejected)
    questions = filtered.questions
    if (expected >= trustThreshold && questions.length > expected + 2) {
      const before = questions.length
      questions = trimOverCountPyqQuestions(questions, expected)
      if (questions.length < before) {
        rejected.push(`Trimmed Mathpix canonical ${before} → ${questions.length} (target ~${expected})`)
      }
    }
    const summary = {
      expected,
      found: questions.length,
      structuredCount: structured.length,
      textParseCount: questions.length,
      rejectedCount: rejected.length,
      instructionFiltered: filtered.instructionFiltered,
      source: 'mathpix-canonical',
      lowCountWarning: questions.length < trustThreshold,
      minApprove: trustThreshold,
      preparedTextLength: text.length,
    }
    return {
      questions,
      rejected,
      source: 'mathpix-canonical',
      engine: payload.engine,
      preparedText: text,
      instructionText: '',
      summary,
    }
  }
  const textGarbled = localPyqTextLooksGarbled(text)
  let fromStructured = structured.length
    ? healPaperItemCards(buildStructuredPyqRows(structured, payload, defaults, slotMap))
    : []
  if (geminiStructureFailedSplit(fromStructured.length, text)) {
    fromStructured = []
  }
  const fromTextRaw = text.length > 80 ? buildTextFallbackPyqRows(text, payload, defaults, slotMap) : []
  let fromText = textGarbled ? [] : fromTextRaw
  if (
    !textGarbled &&
    looksLikeMathpixLatexPaper(text) &&
    markerCount >= 2 &&
    (fromText.length <= 1 || fromText.length < Math.min(8, markerCount))
  ) {
    const fromMathpix = buildMathpixSplitPyqRows(text, payload, defaults, slotMap)
    if (fromMathpix.length > fromText.length) {
      fromText = fromMathpix
    }
  }
  if (fromText.length) fromText = healPaperItemCards(fromText)

  let questions = []
  let source = 'empty'
  const sCount = fromStructured.length
  const tCount = fromText.length
  const sDist = sCount ? Math.abs(sCount - expected) : 999
  const tDist = tCount ? Math.abs(tCount - expected) : 999
  const structuredClose = sCount >= trustThreshold && sDist <= tDist

  if (structuredClose) {
    questions = fromStructured
    source = 'gemini-structured'
  } else if (tCount && tDist < sDist) {
    questions = fromText
    source = 'text-fallback'
  } else if (tCount) {
    questions = sCount ? mergeUniquePyqQuestions([fromText, fromStructured]) : fromText
    source = sCount ? 'text+structured-merge' : 'text-fallback'
    if (questions.length < Math.max(sCount, tCount) && Math.max(sCount, tCount) >= trustThreshold) {
      questions = tCount >= sCount ? fromText : fromStructured
      source = tCount >= sCount ? 'text-fallback' : 'gemini-structured'
    }
  } else if (sCount >= trustThreshold) {
    questions = fromStructured
    source = 'gemini-structured'
  } else if (sCount && textGarbled) {
    questions = fromStructured
    source = 'gemini-structured'
  } else if (sCount && exam === 'jee-advanced') {
    questions = []
    source = 'rejected-sparse-gemini'
    rejected.push(
      `Refused ${fromStructured.length} Gemini row(s) as the paper — need the full PDF text (expected ~${expected}, minimum ${trustThreshold}).`,
    )
  } else if (sCount) {
    questions = fromStructured
    source = 'gemini-structured'
  } else if (textGarbled && exam === 'jee-advanced') {
    questions = []
    source = 'rejected-garbled-text'
    rejected.push(
      `PDF text looks scanned/garbled (example: f () x) and was not used as the paper. Need page vision (Gemini) or a text-based official PDF (expected ~${expected}).`,
    )
  }

  questions = finalizeExtractedPyqQuestions(questions, text, paperMeta, exam)
  const filtered = filterInstructionQuestionsFromRows(questions, rejected)
  questions = filtered.questions

  /** @type {OfficialPyqExtractSummary} */
  const summary = {
    expected,
    found: questions.length,
    structuredCount: fromStructured.length,
    textParseCount: fromText.length,
    rejectedCount: rejected.length,
    instructionFiltered: filtered.instructionFiltered,
    source,
    lowCountWarning: questions.length < trustThreshold,
    minApprove: trustThreshold,
    preparedTextLength: text.length,
  }

  if (structured.length && !text.length) {
    rejected.push(
      `Gemini returned ${structured.length} structured row(s) but no OCR text — upload may be partial.`,
    )
  }

  return {
    questions,
    rejected,
    source,
    engine: payload.engine,
    preparedText: text,
    instructionText: '',
    summary,
  }
}

/**
 * PYQ-style generate job must have exam paper identity before calling Gemini.
 * @param {any} job
 */
export function assertGeminiPyqGenerateJob(job) {
  const ready = geminiPyqJobIsReady(job)
  if (!ready.ok) return ready
  return { ok: true }
}

/**
 * Merge per-page Gemini extracts into one paper payload.
 * @param {unknown[]} pageResults
 */
export function mergeGeminiPyqPageExtracts(pageResults = []) {
  const questions = []
  const texts = []
  let anyCloud = false
  for (const page of pageResults ?? []) {
    const payload = coercePyqExtractPayload(page)
    if (payload.engine === 'cloud-vision' || payload.engine === 'pix2text') anyCloud = true
    if (payload.text) texts.push(payload.text)
    for (const q of payload.questions) {
      if (!q || typeof q !== 'object') continue
      questions.push({ ...q, number: questions.length + 1 })
    }
  }
  const pageText = texts.join('\n\n--- page ---\n\n')
  return {
    engine: anyCloud || questions.length ? 'cloud-vision' : 'builtin',
    text: pageText,
    questions,
    pageCount: pageResults?.length ?? 0,
    geminiText: pageText,
  }
}

/**
 * Repair latex on an existing PYQ row without dropping it from the bank.
 * @param {any} q
 */
export function repairGeminiPyqBankItem(q) {
  if (!q || typeof q !== 'object') return q
  const recovered = recoverGeminiPyqStemOptions(
    { stem: q.text ?? q.stem, options: q.options },
    { keepEmpty: true },
  )
  const stem = recovered.stem || String(q.text ?? '').trim()
  if (!stem) return q
  return {
    ...q,
    text: stem,
    options: recovered.options.slice(0, 4),
    solution: q.solution ? repairGeminiPyqLatex(q.solution) : q.solution,
    toughnessLevel:
      q.toughnessLevel != null && q.toughnessLevel !== ''
        ? clampToughnessLevel(q.toughnessLevel, q.toughnessLevel)
        : q.toughnessLevel,
  }
}

function optionBodyKey(text) {
  return String(text ?? '')
    .replace(/\$+/g, '')
    .replace(/\\[a-zA-Z]+/g, '')
    .replace(/\s+/g, '')
    .toLowerCase()
}

/**
 * Fill blank / duplicate MCQ slots from the stem or OCR body when Gemini left them empty.
 * Numerical / integer / match-list / graph-option cards are left alone.
 * @param {any} q
 * @param {string} [sourceText]
 */
export function fillMissingPyqMcqOptions(q, sourceText = '') {
  if (!q || typeof q !== 'object') return q
  const type = String(q.questionType ?? '').toLowerCase()
  if (/^(?:numerical|integer|passage_integer)$/.test(type)) return q
  if (looksLikeMatchingListStem(q.text ?? q.stem) || /matrix_match|matching.?list/.test(type)) return q
  const regionTypes = Array.isArray(q.regionTypes) ? q.regionTypes.map(String) : []
  if (regionTypes.includes('optionGraph')) return q

  let stem = String(q.text ?? q.stem ?? '')
  let options = Array.isArray(q.options) ? q.options.map((o) => String(o ?? '')) : ['', '', '', '']
  while (options.length < 4) options.push('')
  options = options.slice(0, 4)

  // Wide stacked option plates left in the stem while options are "," / "and" debris.
  try {
    const peeled = peelWideStackedOptionPanels(stem, options, q.solution)
    if (peeled?.options?.filter((o) => String(o ?? '').trim()).length >= 4) {
      stem = peeled.text
      options = peeled.options.map((o) => String(o ?? ''))
      while (options.length < 4) options.push('')
      options = options.slice(0, 4)
      const padded = padShortWideOptionFigureCrops(options)
      if (padded) options = padded
      return { ...q, text: stem, options }
    }
  } catch {
    /* optional peel */
  }

  const filled = () => options.filter((o) => String(o).trim()).length
  const hasDup = () => {
    const keys = options.map(optionBodyKey).filter(Boolean)
    return keys.length >= 2 && new Set(keys).size < keys.length
  }
  // Four unlabeled drawings under the ask are the options. Do not keep a later question's
  // text choices on this card (2021 P2 Chem Q1 took Chem Q3).
  try {
    const figures = unlabeledFigureOptions(stem)
    const haveUrls = options.join('\n')
    if (figures && figures.options.some((opt) => !haveUrls.includes(opt.replace(/^\\includegraphics\{|\}$/g, '')))) {
      return { ...q, text: figures.stem, options: figures.options }
    }
  } catch {
    /* keep current */
  }
  if (filled() >= 4 && !hasDup()) return q

  const applyRecovered = (recStem, recOpts, { peelStem = false } = {}) => {
    if (!Array.isArray(recOpts)) return false
    const cleaned = recOpts.map((o) => repairGeminiPyqLatex(String(o ?? '').trim()))
    const recFilled = cleaned.filter(Boolean).length
    if (recFilled < 2) return false
    const next = options.slice()
    let changed = false
    for (let i = 0; i < 4; i += 1) {
      if (!String(next[i] ?? '').trim() && cleaned[i]) {
        next[i] = cleaned[i]
        changed = true
      }
    }
    const nextKeys = next.map(optionBodyKey).filter(Boolean)
    const nextHasDup = nextKeys.length >= 2 && new Set(nextKeys).size < nextKeys.length
    const recKeys = cleaned.map(optionBodyKey).filter(Boolean)
    const recDistinct = recFilled >= 4 && new Set(recKeys).size >= 4
    if (recDistinct && (next.filter((o) => String(o).trim()).length < 4 || nextHasDup)) {
      for (let i = 0; i < 4; i += 1) {
        if (cleaned[i] && cleaned[i] !== next[i]) {
          next[i] = cleaned[i]
          changed = true
        }
      }
    }
    if (!changed) return false
    options = next
    // Peel option bodies that OCR left in the stem: labelled (A)/(B)… or unlabeled
    // SMILES after "which are" when \\item[(B)] starts the list (2022 P2 Chem Q18).
    if (
      peelStem &&
      recStem &&
      String(recStem).trim().length >= 12 &&
      String(recStem).trim().length < String(stem).trim().length
    ) {
      const nextStem = String(recStem).trim()
      const peeledLabel =
        (/\(\s*[A-D]\s*\)/i.test(stem) && !/\(\s*[A-D]\s*\)/i.test(nextStem)) ||
        (/\\item\s*\[\s*\(?\s*[A-D]/i.test(stem) && !/\\item\s*\[\s*\(?\s*[A-D]/i.test(nextStem))
      const peeledSmiles = /<smiles>/i.test(stem) && !/<smiles>/i.test(nextStem)
      if (peeledLabel || peeledSmiles) stem = nextStem
    }
    return true
  }

  const labeled = recoverLabeledOptionsFromStem(stem)
  if (labeled) applyRecovered(labeled.stem, labeled.options, { peelStem: true })

  if (filled() < 4 || hasDup()) {
    try {
      const rec = recoverOptionsFromStem(stem, options)
      if (rec?.options?.filter((o) => String(o ?? '').trim()).length >= 2) {
        applyRecovered(rec.stem, rec.options, { peelStem: true })
      }
    } catch {
      /* keep current */
    }
  }

  if ((filled() < 4 || hasDup()) && String(sourceText ?? '').trim().length >= 40) {
    try {
      const src = String(sourceText)
      const body = ocrQuestionBodyForCard(stem, src) || ''
      const singleQuestionSrc = src.length <= 2400 && (src.match(/(?:^|\n)[ \t]*(?:\\item\s*\[\s*Q|Q\s*\.?\s*\d{1,3}\b|\(\s*Q\s*\)\s*\d{1,3}\b)/gi) || []).length <= 1
      const pools = (body ? [body] : singleQuestionSrc ? [src] : []).filter((t) => t && t.length >= 24)
      for (const pool of pools) {
        if (filled() >= 4 && !hasDup()) break
        const labeledBody = recoverLabeledOptionsFromStem(pool)
        if (labeledBody) applyRecovered(stem, labeledBody.options)
        if (filled() >= 4 && !hasDup()) break
        const pq = parseQuestionText(pool)
        if (Array.isArray(pq?.options) && pq.options.filter((o) => String(o ?? '').trim()).length >= 2) {
          applyRecovered(pq.text || stem, pq.options)
        }
      }
    } catch {
      /* keep current */
    }
  }

  if (stem === String(q.text ?? q.stem ?? '') && options.every((o, i) => o === String(q.options?.[i] ?? ''))) {
    return q
  }
  return { ...q, text: stem, options: options.slice(0, 4) }
}

/**
 * Heal + fill empty/duplicate MCQ options for every extract path (incl. page rescue).
 * @param {any[]} questions
 * @param {string} text
 * @param {object} paperMeta
 * @param {string} exam
 */
function finalizeExtractedPyqQuestions(questions, text, paperMeta, exam) {
  let next = healOfficialPyqPaperQuestions({
    notes: text,
    preparedText: text,
    questions,
    exam,
    examPatternId: exam,
    session: paperMeta?.session,
  })
  next = next.map((q) => fillMissingPyqMcqOptions(repairGeminiPyqBankItem(q), text))
  // OCR often repeats the same printed number; force 1..N so Missing-Q is empty when count matches.
  const numbered = assignUniqueOfficialPyqNumbers(next)
  const sectionMap = parsePaperSectionMap(text)
  return stampSubjectsFromPaper(numbered, text, sectionMap)
}

function dataUrlToPngFile(dataUrl, name) {
  const m = /^data:([^;]+);base64,(.+)$/.exec(String(dataUrl ?? ''))
  if (!m) throw new Error('Could not render PDF page.')
  const bin = atob(m[2])
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i)
  return new File([bytes], name, { type: m[1] || 'image/png' })
}

function pyqExtractTimeoutError(timeoutMs) {
  const sec = Math.round(Number(timeoutMs) / 1000)
  const err = new Error(
    `PYQ extract timed out after ${sec} seconds. Nothing was saved. Try again, or copy the PDF to the Desktop if it is on OneDrive.`,
  )
  err.code = 'PYQ_EXTRACT_TIMEOUT'
  return err
}

function pyqApiDownError() {
  const err = new Error(
    'Could not reach the API on port 3001. Keep the bottom panel open (Ctrl+J then Ctrl+`), press F5, then try the upload again. Nothing was saved.',
  )
  err.code = 'PYQ_API_DOWN'
  return err
}

function pyqMathpixRequiredError() {
  const err = new Error(
    'Mathpix keys were not loaded from onlinetest/.env. Keep the bottom panel open (Ctrl+J then Ctrl+`), then press F5. Nothing was saved. Gemini generate still works.',
  )
  err.code = 'PYQ_MATHPIX_REQUIRED'
  return err
}

function pyqVisionRequiredError() {
  const err = new Error(
    'API is running but Gemini is not set up. Add GEMINI_API_KEY to onlinetest/.env, keep the bottom panel open, press F5. Nothing was saved.',
  )
  err.code = 'PYQ_VISION_REQUIRED'
  return err
}

/** Strip extra percents so the UI shows one number. */
export function formatOfficialPyqProgress(pct, label) {
  const n = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)))
  const clean = String(label ?? '')
    .replace(/\s*\d+\s*%/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
  return { pct: n, label: clean }
}
export function formatOfficialPyqUploadError(err, extra = {}) {
  const timeoutMs = Number(extra.timeoutMs) || PYQ_VISION_TIMEOUT_MS
  const aborted = extra.aborted === true
  const raw = err instanceof Error ? err.message : String(err ?? 'Import failed.')
  const code = err && typeof err === 'object' ? err.code : ''
  if (code === 'PYQ_VISION_REQUIRED' || code === 'PYQ_API_DOWN' || code === 'PYQ_PDF_OPEN_TIMEOUT' || code === 'PYQ_MATHPIX_REQUIRED' || code === 'MATHPIX_NOT_CONFIGURED' || code === 'MATHPIX_TIMEOUT' || code === 'MATHPIX_NETWORK' || code === 'GEMINI_STRUCTURE_TIMEOUT') return raw
  if (/^\s*(fetch failed|socket hang up|other side closed)\s*\.?\s*$/i.test(raw) || /\b(ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)\b/.test(raw)) {
    return 'The internet connection dropped while the paper was being read, so nothing was saved and it is not in Pending approval. Check your internet, then upload the file again.'
  }
  if (code === 'PYQ_EXTRACT_TIMEOUT' || /timed out/i.test(raw)) {
    return raw
  }
  if (aborted && !/timed out/i.test(raw)) {
    return `PYQ extract timed out after ${Math.round(timeoutMs / 1000)} seconds. Nothing was saved.`
  }
  if (/failed to fetch|networkerror|econnrefused|err_connection/i.test(raw)) {
    return 'Could not reach the API on port 3001. Keep the bottom panel open (Ctrl+J then Ctrl+`), press F5, then try the upload again.'
  }
  if (/pdf|getdocument|worker|invalid pdf/i.test(raw)) {
    return `Could not read the PDF (${raw}). Try the official file again, or attach JSON/CSV questions.`
  }
  return raw || 'Import failed.'
}

/**
 * True when a per-page Gemini extract failure is worth retrying (502 / network / timeout).
 * @param {unknown} errOrMsg
 */
export function isPyqGeminiPageTransientError(errOrMsg) {
  if (!errOrMsg) return false
  if (typeof errOrMsg === 'object') {
    const code = /** @type {{ code?: string, name?: string, status?: number }} */ (errOrMsg).code
    const name = /** @type {{ name?: string }} */ (errOrMsg).name
    const status = Number(/** @type {{ status?: number }} */ (errOrMsg).status)
    if (code === 'VISION_NETWORK' || code === 'VISION_EMPTY') return true
    if (name === 'AbortError') return true
    if (Number.isFinite(status) && status >= 500 && status < 600) return true
    if (status === 429) return true
  }
  const raw = errOrMsg instanceof Error ? errOrMsg.message : String(errOrMsg)
  return /HTTP\s*50[0234]|fetch failed|Failed to fetch|NetworkError|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|other side closed|VISION_NETWORK|empty response|overloaded|unavailable|RESOURCE_EXHAUSTED|\b429\b|rate.?limit|timed?\s*out|aborted/i.test(
    raw,
  )
}

function sleepPyqGeminiMs(ms, signal) {
  const wait = Math.max(0, Number(ms) || 0)
  if (!wait) return Promise.resolve()
  if (signal?.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, wait)
    signal?.addEventListener?.(
      'abort',
      () => {
        clearTimeout(timer)
        resolve()
      },
      { once: true },
    )
  })
}

/**
 * Parallel Gemini page jobs with backoff retry. A failed / timed-out page does not stop later pages.
 * Transient HTTP 502 / "fetch failed" errors retry with backoff; concurrency drops when the gateway
 * looks overloaded; failed pages get one capped final single-file pass before giving up.
 * Parent `signal` stops scheduling new pages and aborts in-flight work; partial pages are kept.
 * @param {number} pageCount
 * @param {(page: number, signal: AbortSignal) => Promise<unknown>} extractPage
 * @param {{
 *   report?: (pct: number, label?: string) => void
 *   pageTimeoutMs?: number
 *   concurrency?: number
 *   retryWaitsMs?: number[]
 *   finalRetryWaitMs?: number
 *   finalRetryMax?: number
 *   signal?: AbortSignal
 *   garbled?: boolean
 *   earlyStopTarget?: number  stop scheduling new pages once merged Q count reaches this
 * }} [opts]
 */
export async function runPyqGeminiPageJobs(pageCount, extractPage, opts = {}) {
  const n = Math.max(0, Math.min(PYQ_GEMINI_PDF_MAX_PAGES, Number(pageCount) || 0))
  const pageTimeoutMs = Number(opts.pageTimeoutMs) > 0 ? Number(opts.pageTimeoutMs) : PYQ_GEMINI_PAGE_TIMEOUT_MS
  const initialConcurrency = Math.max(1, Math.min(8, Number(opts.concurrency) || 1))
  const retryWaits = Array.isArray(opts.retryWaitsMs)
    ? opts.retryWaitsMs.map((ms) => Math.max(0, Number(ms) || 0)).filter((ms) => Number.isFinite(ms))
    : PYQ_GEMINI_PAGE_RETRY_WAITS_MS
  const finalRetryWaitMs =
    Number(opts.finalRetryWaitMs) > 0
      ? Number(opts.finalRetryWaitMs)
      : PYQ_GEMINI_PAGE_FINAL_RETRY_WAIT_MS
  const finalRetryMax = Math.max(
    0,
    Number.isFinite(Number(opts.finalRetryMax))
      ? Math.floor(Number(opts.finalRetryMax))
      : PYQ_GEMINI_PAGE_FINAL_RETRY_MAX,
  )
  // Stop once we have enough questions (confirmed/catalog target + small buffer for trim).
  const earlyStopRaw = Math.floor(Number(opts.earlyStopTarget) || 0)
  const earlyStopTarget = earlyStopRaw >= 8 ? earlyStopRaw : 0
  const earlyStopAt = earlyStopTarget > 0 ? earlyStopTarget + 6 : 0
  const parentSignal = opts.signal
  const aborted = () => Boolean(parentSignal?.aborted)
  /** @type {(unknown | null)[]} */
  const pagesByIndex = Array.from({ length: n }, () => null)
  /** @type {{ page: number, error: string, transient?: boolean }[]} */
  const failures = []
  let finished = 0
  let activeConcurrency = initialConcurrency
  let gatewayPressure = 0
  let earlyStopped = false
  const countQuestionsSoFar = () => {
    const pages = pagesByIndex.filter(Boolean)
    if (!pages.length) return 0
    try {
      return mergeGeminiPyqPageExtracts(pages).questions.length
    } catch {
      return 0
    }
  }

  async function attemptOnce(i) {
    const pageCtl = new AbortController()
    const onParentAbort = () => pageCtl.abort()
    if (parentSignal) {
      if (parentSignal.aborted) pageCtl.abort()
      else parentSignal.addEventListener('abort', onParentAbort, { once: true })
    }
    const pageTimer = setTimeout(() => pageCtl.abort(), pageTimeoutMs)
    const hardMs = pageTimeoutMs + 2_000
    try {
      // Single promise so a failed page never becomes an unhandled rejection
      // (Promise.race leaves the loser unhandled in Node).
      return await new Promise((resolve, reject) => {
        const hardTimer = setTimeout(() => {
          pageCtl.abort()
          reject(
            Object.assign(
              new Error(`Gemini page ${i} timed out after ${Math.round(pageTimeoutMs / 1000)}s`),
              { name: 'AbortError', code: 'PYQ_PAGE_TIMEOUT' },
            ),
          )
        }, hardMs)
        Promise.resolve()
          .then(() => extractPage(i, pageCtl.signal))
          .then(
            (value) => {
              clearTimeout(hardTimer)
              resolve(value)
            },
            (err) => {
              clearTimeout(hardTimer)
              reject(err)
            },
          )
      })
    } finally {
      clearTimeout(pageTimer)
      parentSignal?.removeEventListener?.('abort', onParentAbort)
    }
  }

  /**
   * @param {number} i
   * @param {{ quietStart?: boolean, maxExtraAttempts?: number }} [runOpts]
   */
  async function runOne(i, runOpts = {}) {
    if (aborted()) {
      return { page: i, ok: false, retried: false, transientFail: true, skipped: true }
    }
    if (!runOpts.quietStart) {
      opts.report?.(20 + Math.round((finished / Math.max(1, n)) * 72), `Gemini page ${i}/${n}`)
    }
    const maxExtra = Number.isFinite(runOpts.maxExtraAttempts)
      ? Math.max(0, Number(runOpts.maxExtraAttempts))
      : retryWaits.length
    let lastErrMsg = 'page failed'
    let lastTransient = false
    for (let attempt = 0; attempt <= maxExtra; attempt += 1) {
      if (aborted()) break
      try {
        const cloud = await attemptOnce(i)
        if (cloud) pagesByIndex[i - 1] = cloud
        const failIdx = failures.findIndex((f) => f.page === i)
        if (failIdx >= 0) failures.splice(failIdx, 1)
        if (attempt > 0) {
          opts.report?.(
            20 + Math.round(((finished + 1) / Math.max(1, n)) * 72),
            `Recovered page ${i}/${n} after retry. Continuing…`,
          )
        }
        return { page: i, ok: true, retried: attempt > 0, transientFail: false }
      } catch (e) {
        lastErrMsg = e instanceof Error ? e.message : String(e ?? 'page failed')
        lastTransient = isPyqGeminiPageTransientError(e) || isPyqGeminiPageTransientError(lastErrMsg)
        // Blank / instruction pages often return empty — one retry is enough; more burns minutes.
        const emptyReply = /empty response|VISION_EMPTY/i.test(lastErrMsg)
        if (emptyReply && attempt >= 1) {
          lastTransient = false
          break
        }
        if (!lastTransient || attempt >= maxExtra || aborted()) break
        const waitMs = retryWaits[Math.min(attempt, Math.max(0, retryWaits.length - 1))] || 2_000
        opts.report?.(
          20 + Math.round((finished / Math.max(1, n)) * 72),
          emptyReply
            ? `Retrying page ${i}/${n} after empty AI reply…`
            : `Retrying page ${i}/${n} after gateway error…`,
        )
        await sleepPyqGeminiMs(waitMs, parentSignal)
      }
    }
    const existing = failures.find((f) => f.page === i)
    if (existing) {
      existing.error = lastErrMsg
      existing.transient = lastTransient
    } else {
      failures.push({ page: i, error: lastErrMsg, transient: lastTransient })
    }
    opts.report?.(
      20 + Math.round(((finished + 1) / Math.max(1, n)) * 72),
      `Failed at page ${i}/${n}: ${lastErrMsg.slice(0, 80)}. Continuing remaining pages…`,
    )
    return { page: i, ok: false, retried: maxExtra > 0, transientFail: lastTransient }
  }

  let next = 1
  while (next <= n && !aborted() && !earlyStopped) {
    const batchSize = Math.max(1, Math.min(activeConcurrency, n - next + 1))
    const batchPages = []
    for (let k = 0; k < batchSize; k += 1) batchPages.push(next + k)
    next += batchSize
    const batchResults = await Promise.all(batchPages.map((i) => runOne(i)))
    finished += batchResults.length
    const pressureHit =
      batchResults.some((r) => !r.ok && r.transientFail) || batchResults.some((r) => r.retried && r.ok)
    if (pressureHit) {
      gatewayPressure += 1
      activeConcurrency = Math.max(1, Math.ceil(activeConcurrency / 2))
    } else if (
      gatewayPressure > 0 &&
      batchResults.every((r) => r.ok) &&
      activeConcurrency < initialConcurrency
    ) {
      activeConcurrency = Math.min(initialConcurrency, activeConcurrency + 1)
      gatewayPressure = Math.max(0, gatewayPressure - 1)
    }
    if (earlyStopAt > 0) {
      const soFar = countQuestionsSoFar()
      if (soFar >= earlyStopAt) {
        earlyStopped = true
        opts.report?.(
          20 + Math.round((finished / Math.max(1, n)) * 72),
          `Gemini has ~${soFar} questions (target ${earlyStopTarget}) — skipping remaining pages…`,
        )
      }
    }
  }

  const retryList = earlyStopped
    ? []
    : failures
        .filter((f) => f.transient !== false && pagesByIndex[f.page - 1] == null)
        .map((f) => f.page)
        .sort((a, b) => a - b)
        .slice(0, finalRetryMax)
  if (retryList.length && !aborted()) {
    opts.report?.(
      20 + Math.round((finished / Math.max(1, n)) * 72),
      `Retrying ${retryList.length} failed page(s) at low concurrency…`,
    )
    await sleepPyqGeminiMs(finalRetryWaitMs, parentSignal)
  }
  for (const i of retryList) {
    if (aborted()) break
    await runOne(i, { quietStart: true, maxExtraAttempts: 1 })
  }

  const pages = pagesByIndex.filter(Boolean)
  const leftover = failures.filter((f) => pagesByIndex[f.page - 1] == null)
  failures.length = 0
  failures.push(...leftover)
  opts.report?.(
    92,
    aborted() || earlyStopped
      ? `Gemini stopped early with ${pages.length}/${n} page(s). Parsing what we have…`
      : `Gemini finished ${pages.length}/${n} page(s). Parsing questions…`,
  )
  return { pages, failures, pageCount: n, aborted: aborted(), earlyStopped }
}

/**
 * Page-by-page Gemini for scanned / garbled official PDFs. Merges every page.
 * @param {File} file
 * @param {{
 *   maxPages: number
 *   report: (pct: number, label?: string) => void
 *   signal?: AbortSignal
 *   garbled?: boolean
 * }} args
 */
async function extractPyqPagesWithGemini(file, args) {
  const { fetchCloudVisionStatus, extractWithCloudVisionClient } = await import(
    './cloudVisionClient.js'
  )
  const status = await fetchCloudVisionStatus({ force: false })
  if (status.reachable === false) {
    throw pyqApiDownError()
  }
  if (!status.configured) {
    return { configured: false, text: '', questions: [], pageCount: 0, failures: [] }
  }
  const { openPdfFromFileOrThrow } = await import('./pdfDocumentCache.js')
  const { renderPdfPageToDataUrl } = await import('./pdfPageRender.js')
  args.report?.(8, 'Gemini reading PDF pages…')
  const { pdf, numPages } = await openPdfFromFileOrThrow(file)
  const pagesToTry = Math.min(numPages, args.maxPages, PYQ_GEMINI_PDF_MAX_PAGES)
  const confirmed = confirmedExpectedFromMeta(args)
  const catalog = pyqExamCatalogQuestionTarget(args.exam)
  const earlyStopTarget = Math.max(confirmed || 0, catalog || 0)
  const ran = await runPyqGeminiPageJobs(
    pagesToTry,
    async (i, pageSignal) => {
      const page = await pdf.getPage(i)
      const dataUrl = await renderPdfPageToDataUrl(page, 2)
      const pageFile = dataUrlToPngFile(dataUrl, `pyq-vis-${i}.png`)
      return extractWithCloudVisionClient(pageFile, {
        hint: PYQ_GEMINI_PAGE_HINT,
        signal: pageSignal,
        skipRetry: true,
      })
    },
    {
      report: args.report,
      garbled: args.garbled,
      pageTimeoutMs: args.pageTimeoutMs || PYQ_GEMINI_PAGE_TIMEOUT_MS,
      concurrency: args.concurrency || PYQ_GEMINI_PAGE_CONCURRENCY,
      signal: args.signal,
      ...(earlyStopTarget >= 8 ? { earlyStopTarget } : {}),
    },
  )
  const merged = mergeGeminiPyqPageExtracts(ran.pages)
  return {
    configured: true,
    text: String(merged.text ?? '').trim(),
    questions: Array.isArray(merged.questions) ? merged.questions : [],
    pageCount: pagesToTry,
    engine: merged.engine,
    failures: ran.failures,
    aborted: ran.aborted === true,
  }
}

/**
 * Official PYQ extract: Mathpix OCR first, then Gemini splits questions vs instructions.
 * Does not auto-publish. Caller saves pending papers.
 * @param {File} file
 * @param {(pct: number, label?: string) => void} [onProgress]
 * @param {{ signal?: AbortSignal, timeoutMs?: number, exam?: string, year?: number, session?: string, paperLabel?: string }} [opts]
 */
export async function extractPyqFileWithGemini(file, onProgress, opts = {}) {
  const { extractMcqFromImage, isPdfFile, isImageFile, isWordFile } = await import(
    './extractDocument.js'
  )
  const { isAbortError } = await import('./ocrAbort.js')
  if (!file) {
    return { text: '', questions: [], engine: 'builtin' }
  }

  const timeoutMs = opts.timeoutMs ?? 400_000
  const ownCtl = new AbortController()
  const ownTimer = setTimeout(() => ownCtl.abort(), timeoutMs)
  const onParentAbort = () => ownCtl.abort()
  if (opts.signal) {
    if (opts.signal.aborted) ownCtl.abort()
    else opts.signal.addEventListener('abort', onParentAbort, { once: true })
  }
  const signal = ownCtl.signal
  const report = (pct, label) => {
    const formatted = formatOfficialPyqProgress(pct, label)
    try {
      onProgress?.(formatted.pct, formatted.label)
    } catch {
      /* ignore UI progress errors */
    }
  }
  const labelForExtractPct = (p) => {
    if (p < 68) return 'Mathpix reading the PDF…'
    if (p < 88) return 'Local AI splitting questions…'
    if (p < 96) return 'Checking the split…'
    return 'Saving pending paper…'
  }

  try {
    if (isWordFile(file) && !isImageFile(file) && !isPdfFile(file)) {
      report(8, 'Reading Word file…')
      const local = await extractMcqFromImage(file, (p) => report(8 + Math.round(Number(p) * 0.7), 'Reading Word file…'), {
        signal,
        saveToBank: false,
        officialPyq: true,
      })
      const localText = String(local?.text ?? '').trim()
      report(100, 'Parsing questions…')
      return {
        engine: local?.engine || 'word',
        text: localText,
        questions: Array.isArray(local?.questions) ? local.questions : [],
        ...(local?.printedAnswerKey ? { printedAnswerKey: local.printedAnswerKey } : {}),
        localOcrText: localText,
        pdfText: localText,
        visionText: '',
      }
    }

    report(5, 'Mathpix reading the PDF…')
    const extracted = await extractMcqFromImage(
      file,
      (p) => {
        const n = Number(p) || 0
        report(8 + Math.round(n * 0.8), labelForExtractPct(n))
      },
      {
        signal,
        timeoutMs,
        saveToBank: false,
        officialPyq: true,
        paperMeta: {
          exam: opts.exam,
          year: opts.year,
          session: opts.session,
          paperLabel: opts.paperLabel,
        },
      },
    )
    if (extracted?.mathpixMissing) {
      throw pyqMathpixRequiredError()
    }
    let parseText = String(extracted?.text ?? '').trim()
    let questions = Array.isArray(extracted?.questions) ? extracted.questions : []
    if (!parseText && !questions.length) {
      throw pyqMathpixRequiredError()
    }
    let cloudNote = String(extracted?.cloudNote || '')
    let engine = 'mathpix'
    let geminiPageRescue = false
    const exam = String(opts.exam || '')
    if (
      isPdfFile(file) &&
      exam &&
      mathpixOcrNeedsGeminiPageRescue(exam, parseText, questions.length)
    ) {
      report(72, 'Mathpix found too few questions — Gemini reading every page…')
      // Extend the wall clock for a full-paper page rescue (40+ page Advanced PDFs).
      clearTimeout(ownTimer)
      const rescueMs = Math.max(
        timeoutMs,
        Number(opts.rescueTimeoutMs) || PYQ_GEMINI_PAGE_RESCUE_TIMEOUT_MS,
      )
      const rescueTimer = setTimeout(() => ownCtl.abort(), rescueMs)
      try {
        const gemini = await extractPyqPagesWithGemini(file, {
          maxPages: PYQ_GEMINI_PDF_MAX_PAGES,
          report: (pct, label) => report(72 + Math.round((Number(pct) || 0) * 0.26), label),
          signal,
          concurrency: PYQ_GEMINI_PAGE_CONCURRENCY,
          pageTimeoutMs: 22_000,
          exam,
          uploadConfirmedExpected: confirmedExpectedFromMeta(opts),
          expectedQuestionCount: confirmedExpectedFromMeta(opts),
        })
        if (gemini.configured) {
          const geminiQs = Array.isArray(gemini.questions) ? gemini.questions : []
          const geminiText = String(gemini.text || '').trim()
          const minKeep = pyqExtractLowCountThreshold(exam)
          if (
            geminiQs.length > questions.length + 2 ||
            (geminiQs.length >= minKeep && geminiQs.length > questions.length)
          ) {
            questions = mergeUniquePyqQuestions([
              questions,
              geminiQs.map((q) => ({ ...q, text: q.text || q.stem })),
            ])
            const catalog = pyqExamCatalogQuestionTarget(exam)
            const confirmed = confirmedExpectedFromMeta(opts)
            const trimTo = Math.max(minKeep, confirmed || 0, catalog || 0)
            if (trimTo >= minKeep && questions.length > trimTo + 2) {
              questions = trimOverCountPyqQuestions(questions, trimTo)
            }
            parseText = combinePyqPreparedOcrText(parseText, geminiText)
            geminiPageRescue = true
            engine = 'mathpix+gemini-pages'
            cloudNote = [
              cloudNote,
              `Mathpix had too few questions; Gemini page reading raised the set to ${questions.length}.`,
            ]
              .filter(Boolean)
              .join(' ')
          } else if (
            geminiText.length > 400 &&
            countMathpixQuestionMarkers(geminiText) > countMathpixQuestionMarkers(parseText)
          ) {
            parseText = combinePyqPreparedOcrText(parseText, geminiText)
            geminiPageRescue = true
            engine = 'mathpix+gemini-pages'
            cloudNote = [cloudNote, 'Gemini page reading added OCR text Mathpix missed.']
              .filter(Boolean)
              .join(' ')
          }
        } else {
          cloudNote = [
            cloudNote,
            'Mathpix under-counted this paper; add GEMINI_API_KEY so every page can be read.',
          ]
            .filter(Boolean)
            .join(' ')
        }
      } finally {
        clearTimeout(rescueTimer)
      }
    }
    report(100, 'Done')
    return {
      engine,
      text: parseText,
      questions,
      ...(extracted?.printedAnswerKey ? { printedAnswerKey: extracted.printedAnswerKey } : {}),
      localOcrText: parseText,
      pdfText: parseText,
      visionText: parseText,
      textLayerGarbled: false,
      structuredQuestionCount: questions.length,
      instructionText: extracted?.instructionText || '',
      cloudNote,
      ...(geminiPageRescue ? { geminiPageRescue: true } : {}),
    }
  } catch (e) {
    if (e?.code === 'PYQ_VISION_REQUIRED' || e?.code === 'PYQ_API_DOWN' || e?.code === 'PYQ_PDF_OPEN_TIMEOUT' || e?.code === 'PYQ_MATHPIX_REQUIRED' || e?.code === 'MATHPIX_NOT_CONFIGURED') throw e
    if (e?.code === 'PYQ_EXTRACT_TIMEOUT' || signal?.aborted || isAbortError(e)) {
      throw e?.code === 'PYQ_EXTRACT_TIMEOUT' ? e : pyqExtractTimeoutError(timeoutMs)
    }
    throw e
  } finally {
    clearTimeout(ownTimer)
    opts.signal?.removeEventListener('abort', onParentAbort)
  }
}

function extractionCardLooksLikeInstruction(q) {
  const stem = String(q?.text ?? q?.stem ?? '').trim()
  return (
    !stem ||
    looksLikePyqSectionInstructionStem(stem) ||
    looksLikeAnswerKeyMappingBlob(stem) ||
    /--- page ---/i.test(stem)
  )
}

function extractionQuestionBody(q) {
  const stem = String(q?.text ?? q?.stem ?? '').trim()
  const opts = Array.isArray(q?.options) ? q.options.join('\n') : ''
  return [stem, opts].filter(Boolean).join('\n')
}

/** @param {unknown[]} questions */
export function countQuestionsByType(questions) {
  /** @type {Record<string, number>} */
  const out = {}
  for (const q of questions ?? []) {
    const id = String(q?.questionType ?? 'single_correct')
    out[id] = (out[id] || 0) + 1
  }
  return out
}

/** @param {Record<string, number>} typeCounts */
export function formatTypeCountSummary(typeCounts) {
  const entries = Object.entries(typeCounts || {}).filter(([, n]) => n > 0)
  if (!entries.length) return '—'
  return entries
    .map(([id, n]) => {
      const label = getQuestionType(id)?.label || id.replace(/_/g, ' ')
      return `${n} ${label}`
    })
    .join(', ')
}

/** @param {unknown[]} questions */
export function analyzeSplitQuality(questions) {
  const list = Array.isArray(questions) ? questions : []
  let correct = 0
  let partial = 0
  let incorrect = 0
  let instructions = 0
  for (const q of list) {
    if (extractionCardLooksLikeInstruction(q)) {
      instructions += 1
      continue
    }
    const opts = (Array.isArray(q?.options) ? q.options : []).filter((o) => String(o ?? '').trim()).length
    const stem = String(q?.text ?? '').trim()
    const qt = String(q?.questionType ?? 'single_correct')
    const bad =
      !stem ||
      stem.length < 10 ||
      /\\begin\{tabular\}/i.test(stem) ||
      ((qt === 'single_correct' || qt === 'multiple_correct') && opts < 2)
    if (bad) incorrect += 1
    else if (opts >= 4) correct += 1
    else partial += 1
  }
  return {
    questions: list.length - instructions,
    correct,
    partial,
    incorrect,
    instructionsFiltered: instructions,
  }
}

/**
 * Summary table rows for verify UI (PDF / LaTeX / split).
 * @param {{
 *   ocrText?: string
 *   questions?: unknown[]
 *   exam?: string
 *   session?: string
 *   fileKind?: string
 *   extractSummary?: OfficialPyqExtractSummary | null
 * }} input
 */
export function buildExtractionSummaryReport(input = {}) {
  const ocrText = String(input.ocrText ?? '')
  const questions = Array.isArray(input.questions) ? input.questions : []
  const exam = String(input.exam ?? '')
  const confirmed = confirmedExpectedFromMeta(input)
  const expected = expectedPyqPaperQuestionTarget(exam, input.session, ocrText, confirmed)
  const ocrCount = inferOcrQuestionCount(ocrText)
  const markers = countMathpixQuestionMarkers(ocrText)
  const ocrFigures = (ocrText.match(/\\includegraphics|cdn\.mathpix\.com/gi) || []).length
  let ocrErrors = 0
  if (ocrText && ocrCount < 1) ocrErrors += 1
  if (ocrText.length > 400 && markers < 2 && ocrCount < 2) ocrErrors += 1
  const split = analyzeSplitQuality(questions)
  const realQs = questions.filter((q) => !extractionCardLooksLikeInstruction(q))
  const typeCounts = countQuestionsByType(realQs)
  let splitFigures = 0
  for (const q of realQs) {
    if (hasMathpixMedia(extractionQuestionBody(q))) splitFigures += 1
  }
  const instrBlocks = (ocrText.match(/SECTION\s+\d+|This section contains|Maximum Marks:/gi) || []).length

  return {
    expected,
    pdf: {
      questionCount: ocrCount,
      figureQuestions: ocrFigures,
      instructionBlocks: instrBlocks,
    },
    latex: {
      questionCount: ocrCount,
      markers,
      figureQuestions: ocrFigures,
      errors: ocrErrors,
      charCount: ocrText.length,
    },
    split: {
      questionCount: split.questions,
      typeCounts,
      figureQuestions: splitFigures,
      correct: split.correct,
      partial: split.partial,
      incorrect: split.incorrect,
      instructionsFiltered: split.instructionsFiltered,
      matchExpected: (() => {
        if (expected <= 0) return split.questions >= 4
        const tight = expected >= 40
        const minSplit = tight ? expected - 0 : expected - 2
        const maxSplit = expected + 2
        return split.questions >= minSplit && split.questions <= maxSplit
      })(),
    },
    extractMeta: input.extractSummary || null,
  }
}
