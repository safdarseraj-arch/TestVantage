/**
 * Cheap local repairs for Official PYQ cards — run before Gemini Compare in
 * Auto-fix / Quality. Only uses stored OCR / PDF text; never invents chemistry
 * or maths content.
 */

import { fillMissingPyqMcqOptions } from './pyqGeminiExtract.js'
import { cleanOfficialPyqKnownLeftovers } from './officialPyqFinalCleanup.js'
import { healInstituteSolutionMath } from './instituteSolutionsParse.js'
import { mathDrawFailure } from './mathDrawCheck.js'
import { visibleLatexSourceHits } from './visibleLatexSource.js'
import { paperItemsFromMathpixOcr } from './mathpixQuestionSplit.js'
import {
  fillOfficialPyqGapsFromIncoming,
  listOfficialPyqSavedPdfHealGaps,
} from './officialPyqHealFromSavedPdf.js'
import { isOfficialPyqPlaceholder } from './officialPyqMissingSlots.js'
import { alignQuestionsToAdminFactSlots } from './officialPyqAdminFacts.js'

const MCQ_TYPES = /single_correct|multiple_correct|matrix_match/

/** Truncated mid-command at EOF (institute Sol. cut off). */
const TRUNCATED_CMD_TAIL =
  /\\(?:cot|tan|sin|cos|sec|csc|log|ln|frac|dfrac|mathrm|mathbf|sum|prod|int|left|right|begin|end)\s*[\^_{]*\s*$/i

/**
 * Keep a short printed Answer / Correct line when the worked steps are unusable.
 * @param {string} text
 */
function salvageAnswerLineOnly(text) {
  const s = String(text ?? '')
  // Prefer the leading Answer/Correct key; ignore later “Quick eliminations” noise.
  const head = s.slice(0, 180)
  const answer = head.match(/\*\*Answer\.\*\*\s*\([A-D](?:\s*,\s*[A-D])*\)/i)?.[0]
  if (answer) return answer.trim()
  const correct = head.match(/\*\*Correct:\*\*\s*\([A-D](?:\s*,\s*[A-D])*\)/i)?.[0]
  if (correct) return correct.trim()
  const bare = head.match(/(?:^|\n)\s*(?:Ans(?:wer)?\.?|Correct)\s*[:.\-]?\s*\(?\s*[A-D](?:\s*,\s*[A-D])*\s*\)?/i)?.[0]
  return bare ? bare.trim() : ''
}

/**
 * Clear or close a solution that still shows raw / broken TeX after local heal.
 * Prefer clearing truncated scraps over leaving leftover TeX on the card.
 * Long broken sols (mathDrawFailure / raw commands) are cleared too — keeping them
 * makes Quality treat the card as page-leftover scrap (2014 P2 Q10).
 * @param {any} q
 */
export function repairTruncatedSolutionTeX(q) {
  if (!q || typeof q !== 'object') return q
  const raw = String(q.solution ?? '')
  if (!raw.trim()) return q
  let cleaned = raw
  try {
    cleaned = healInstituteSolutionMath(raw)
  } catch {
    cleaned = raw
  }
  const stillBroken =
    Boolean(mathDrawFailure(cleaned)) || visibleLatexSourceHits(cleaned).length > 0
  if (!stillBroken) {
    if (cleaned === raw || cleaned === raw.trim()) return q
    return { ...q, solution: cleaned }
  }
  // Broken after heal — drop the unusable scrap (keep a short Answer/Correct line
  // when present). Hybrid AI / page Compare can refill the working later.
  const openDisplay = (cleaned.match(/\$\$/g) || []).length % 2 === 1
  const truncTail = TRUNCATED_CMD_TAIL.test(cleaned.replace(/\s+/g, ' ').trim())
  const openAligned =
    /\\begin\{aligned\}/i.test(cleaned) && !/\\end\{aligned\}/i.test(cleaned)
  const keepLine = salvageAnswerLineOnly(cleaned) || salvageAnswerLineOnly(raw)
  // Always clear when still broken: length alone must not preserve scrap that
  // cleanInstituteSolutionBody would keep rewriting (leftover → local display fail).
  if (openDisplay || truncTail || openAligned || stillBroken) {
    // Keep a long printed institute working after local heal. Clearing it made Quality
    // put the broken OCR back on the next booklet realign (2021 P2 Chem Q9).
    if (String(q.solutionSource ?? '') === 'institute' && cleaned.trim().length > 40) {
      return cleaned === raw || cleaned === raw.trim() ? q : { ...q, solution: cleaned }
    }
    const next = { ...q, solution: keepLine }
    if (!keepLine) {
      delete next.solutionSource
      delete next.solutionInstitute
    }
    return next
  }
  if (cleaned !== raw && cleaned !== raw.trim()) return { ...q, solution: cleaned }
  return q
}

/**
 * Fill empty MCQ options from the stem / OCR when the scan already has them.
 * @param {any} q
 * @param {string} ocr
 */
export function repairEmptyMcqOptionsFromOcr(q, ocr = '') {
  if (!q || typeof q !== 'object' || isOfficialPyqPlaceholder(q)) return q
  const type = String(q.questionType ?? '')
  if (!MCQ_TYPES.test(type)) return q
  const filledBefore = (Array.isArray(q.options) ? q.options : []).filter((o) =>
    String(o ?? '').trim(),
  ).length
  if (filledBefore >= 4) return q
  try {
    return fillMissingPyqMcqOptions(q, ocr)
  } catch {
    return q
  }
}

/**
 * One card: empty options + truncated solution TeX. Returns the next card and
 * which cheap sources changed it.
 * @param {any} card
 * @param {string} ocr
 * @returns {{ card: any, sources: string[] }}
 */
export function applyCheapOfficialPyqCardRepairs(card, ocr = '') {
  const machineEdited = card?.adminEdited === true && String(card?.editSource ?? '').startsWith('auto_')
  if (
    !card ||
    typeof card !== 'object' ||
    isOfficialPyqPlaceholder(card) ||
    card.adminApproved === true ||
    (card.adminEdited === true && !machineEdited)
  ) {
    return { card, sources: [] }
  }
  /** @type {string[]} */
  const sources = []
  let next = cleanOfficialPyqKnownLeftovers(card, ocr)
  if (next !== card) sources.push('auto_leftover_cleanup')

  const withOpts = repairEmptyMcqOptionsFromOcr(next, ocr)
  const optsBefore = (Array.isArray(next.options) ? next.options : [])
    .map((o) => String(o ?? '').trim())
    .join('\0')
  const optsAfter = (Array.isArray(withOpts.options) ? withOpts.options : [])
    .map((o) => String(o ?? '').trim())
    .join('\0')
  if (withOpts !== next && (optsAfter !== optsBefore || String(withOpts.text ?? '') !== String(next.text ?? ''))) {
    next = withOpts
    sources.push('auto_fill_options')
  }

  const withSol = repairTruncatedSolutionTeX(next)
  if (withSol !== next && String(withSol.solution ?? '') !== String(next.solution ?? '')) {
    next = withSol
    sources.push('auto_solution_tex')
  }

  return { card: next, sources }
}

/**
 * Fill placeholder / empty-stem slots from a fresh OCR split when the scan has
 * those questions. Never invents stems.
 * @param {any[]} questions
 * @param {string} ocr
 * @param {any} [adminFacts]
 */
export function fillPlaceholderSlotsFromOcrSplit(questions, ocr, adminFacts = null) {
  const list = Array.isArray(questions) ? questions : []
  const gaps = listOfficialPyqSavedPdfHealGaps(list).filter((g) => g.kind === 'empty_stem')
  if (!gaps.length || String(ocr ?? '').trim().length < 400) {
    return { questions: list, stemsFilled: 0, figuresFilled: 0, aligned: false }
  }
  let incoming = []
  try {
    incoming = paperItemsFromMathpixOcr(ocr)
  } catch {
    incoming = []
  }
  if (!incoming.length) {
    return { questions: list, stemsFilled: 0, figuresFilled: 0, aligned: false }
  }
  const filled = fillOfficialPyqGapsFromIncoming(list, incoming)
  let next = filled.questions
  let aligned = false
  if (adminFacts?.confirmedAt && next.length === list.length) {
    try {
      const ordered = alignQuestionsToAdminFactSlots(next, adminFacts, ocr)
      if (Array.isArray(ordered) && ordered.length === next.length) {
        next = ordered
        aligned = true
      }
    } catch {
      /* keep gap-filled order */
    }
  }
  return {
    questions: next,
    stemsFilled: filled.stemsFilled,
    figuresFilled: filled.figuresFilled,
    aligned,
  }
}
