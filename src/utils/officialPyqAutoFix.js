/**
 * Auto-fix for a PENDING Official PYQ paper: each flagged question is compared
 * with the original page (the same per-question Compare, gemini-3.7-flash on the
 * FastAPI side) and a correction that passes the local checks is saved with the
 * same Undo-able save as "Fix it now". Admin-edited cards are listed, not changed.
 * Each card is tried once per version, so a reload does not spend Gemini again.
 */

import { getOfficialPyqPendingPaper, getOfficialPyqPendingOcrText, updateOfficialPyqPendingPaper } from './officialPyqPendingStore.js'
import {
  applyOfficialPyqCardDraft,
  formatOfficialPyqAnswerKey,
  officialPyqCardForAdmin,
  officialPyqCompareHasSuggestion,
  officialPyqDraftFigureProblem,
  officialPyqDraftFromCard,
  officialPyqDraftFromSuggestion,
  officialPyqPrintedAnswerPatch,
  recheckOfficialPyqCardQuality,
  saveOfficialPyqCardEdit,
} from './officialPyqCardEdit.js'
import {
  compareOfficialPyqCardRemote,
  officialPyqFlaggedGoTo,
  officialPyqPrintedNumber,
  saveOfficialPyqCompareResult,
} from './officialPyqOriginalCompare.js'
import { officialPyqDrawnProblems } from './officialPyqDrawnCheck.js'
import { officialPyqCurrentCompare } from './officialPyqCompareFreshness.js'
import { isOfficialPyqPlaceholder } from './officialPyqMissingSlots.js'
import { reviewOfficialPyqCards } from './officialPyqUnifiedCheck.js'
import {
  officialPyqCountRepairNeeded,
  officialPyqPrintedKeyMissingGoTo,
  persistOfficialPyqQualityRun,
  officialPyqCardNeedsOriginalPage,
  originalCropIsPageFooter,
} from './officialPyqLocalQuality.js'
import { cleanOfficialPyqKnownLeftovers, officialPyqKnownLeftoverReason } from './officialPyqFinalCleanup.js'
import {
  applyAutoSchemeCropToCard,
  cardNeedsReactionSchemeCrop,
} from './officialPyqAutoSchemeCrop.js'
import { repairSolutionDrawingAsText, SOLUTION_DRAWING_CROP_SOURCE } from './officialPyqSolutionDrawingCrop.js'
import {
  PRINTED_SOLUTION_CROP_SOURCE,
  repairSolutionFromPrintedPage,
  solutionCanFallBackToPrintedPage,
  solutionNeedsPrintedPageCrop,
} from './officialPyqPrintedSolutionCrop.js'
import { solutionDrawingAsText } from './solutionDrawingAsText.js'
import { enrichMatchListsFromOcr, matchListPaperAlignmentBroken } from './restoreMatchListsOcr.js'
import {
  applyCheapOfficialPyqCardRepairs,
  fillPlaceholderSlotsFromOcrSplit,
} from './officialPyqCheapLocalRepair.js'
import {
  listOfficialPyqSavedPdfHealGaps,
  maybeAutoHealOfficialPyqGapsFromSavedPdf,
} from './officialPyqHealFromSavedPdf.js'
import { officialPyqScanStructureReason } from './officialPyqScanStructures.js'
import {
  maybeRebuildPendingFromSolutionsOcr,
  ocrLooksLikeInstituteSolutionsBooklet,
  rebuildOfficialPyqFromInstituteSolutionsOcr,
  shouldPreferInstituteRebuildOverPaperSplit,
} from './officialPyqInstituteSolutions.js'
import { officialPyqQuestionsHaveCrossSubjectReprints } from './pyqGeminiExtract.js'

export const OFFICIAL_PYQ_AUTO_FIX_SOURCE = 'auto_compare'
/** Runs that may retry a card after a timeout or network failure. */
export const OFFICIAL_PYQ_AUTO_FIX_ERROR_RETRIES = 2
/** Gemini calls one run may spend on a paper. */
export const OFFICIAL_PYQ_AUTO_FIX_MAX = 30
/** Tries at the answer printed on the page for a card still missing it; the scan often drops an "ANSWER : C" line (2012 P2 Q9). */
export const OFFICIAL_PYQ_AUTO_FIX_KEY_TRIES = 2
/** Compare retries for cards that still draw from SMILES / scan structure codes. */
export const OFFICIAL_PYQ_AUTO_FIX_STRUCTURE_TRIES = 2
/** Compare retries for a blank box, a collapsed matrix, or a lost determinant. */
export const OFFICIAL_PYQ_AUTO_FIX_PAGE_TRIES = 2

/** Several failures in a row mean the service is down; waiting on every card would not help. */
const MAX_ERRORS_IN_ROW = 4

const MCQ_TYPES = /single_correct|multiple_correct|matrix_match/

/** @param {any} card */
export function officialPyqAutoFixSignature(card) {
  // No solution: same signature as before solutions counted, so earlier "tried" marks still hold.
  const solution = String(card?.solution ?? '')
  const raw = JSON.stringify([card?.text ?? '', card?.passageText ?? '', card?.options ?? [], ...(solution ? [solution] : [])])
  let h = 0
  for (let i = 0; i < raw.length; i += 1) h = (Math.imul(h, 31) + raw.charCodeAt(i)) | 0
  return `${raw.length}:${(h >>> 0).toString(36)}`
}

const drawnProblems = officialPyqDrawnProblems

/**
 * Go-to numbers (1-based) that show an alert: the local quality flag, or raw code /
 * a broken picture line on the drawn card.
 * @param {any} paper
 */
export function officialPyqAlertGoTo(paper) {
  const questions = Array.isArray(paper?.questions) ? paper.questions : []
  const ocr = String(paper?.preparedText ?? '')
  const out = new Set(officialPyqFlaggedGoTo(paper))
  questions.forEach((q, i) => {
    if (!q || isOfficialPyqPlaceholder(q) || q.adminApproved === true) return
    if (drawnProblems(q).length) out.add(i + 1)
    if (String(paper?.status ?? 'pending_review') === 'pending_review') {
      if (originalCropIsPageFooter(q) || officialPyqKnownLeftoverReason(q, ocr)) out.add(i + 1)
    }
    // List-I row crops after the table / KaTeX where OCR has paper figures.
    if (matchListPaperAlignmentBroken(q, ocr)) out.add(i + 1)
  })
  return [...out].sort((a, b) => a - b)
}

/** @param {any} card @param {string} ocr */
function cardReasons(card, ocr) {
  try {
    return reviewOfficialPyqCards([card], ocr, null, { cardsOnly: true }).messages.map((m) =>
      String(m).replace(/^Go to Q [\d,\s]+\.\s*/, ''),
    )
  } catch {
    return []
  }
}

/**
 * Why a Compare correction must not be saved automatically, or '' when it is safe.
 * @param {any} card the card as the admin sees it
 * @param {{ text: string, passageText: string, options: string[] }} draft
 * @param {{ ocr?: string, printedNumber?: number }} [ctx]
 */
/**
 * Strong stem cues that mean the body belongs to another subject. Used so Compare
 * Auto-fix cannot park a Physics stem in a Chemistry slot (2021 P1 mix-ups).
 * @param {string} text
 * @returns {'' | 'physics' | 'chemistry' | 'mathematics'}
 */
function strongContentSubject(text) {
  const t = String(text ?? '')
  if (
    /\\ce\{|<smiles>|hybridisation|hybridization|reagent|phenol|alkene|alkyne|Carius|PhSNa|enantiomer|diastereomer/i.test(
      t,
    )
  ) {
    return 'chemistry'
  }
  if (
    /electric field|magnetic field|capacitor|radioactive|focal length|\blens\b|relative velocit|thin rod|free to rotate|hollow spherical|black bod(?:y|ies)|evacuated hollow|angular momentum|moment of inertia|Vernier|equipotential/i.test(
      t,
    )
  ) {
    return 'physics'
  }
  if (/\\mathbb\{R\}|differentiable|determinant|polynomial|inverse trigonometric|orthocentre|orthocenter/i.test(t)) {
    return 'mathematics'
  }
  return ''
}

/**
 * Words of the question a correction would delete. Swapping a structure code for a page crop
 * must not take the sentence around it ("Structure of phenylalanine and aspartic acid are given
 * below.", 2024 P1 Chem Q3). Empty when only a few words go.
 * @param {any} card @param {any} next
 */
/** Solution working glued under the question is not part of the printed question. */
function withoutGluedSolutionTail(text) {
  const s = String(text ?? '')
  const end = s.search(/\b(?:correct|equals)\s*\??/i)
  if (end < 0) return s
  const head = s.slice(0, end + s.slice(end).match(/^(?:correct|equals)\s*\??/i)[0].length)
  const tail = s.slice(head.length)
  if (tail.trim().length < 20) return s
  if (!/\\begin\{aligned\}|\bIf we equate\b|\bSol\./i.test(tail)) return s
  return head
}

function droppedPrintedWords(card, next) {
  const words = (s) =>
    new Set(
      String(s ?? '')
        .replace(/<smiles>[\s\S]*?<\/smiles>/gi, ' ')
        .replace(/\\includegraphics(?:\[[^\]]*\])?\{[^}]*\}|!\[[^\]]*\]\([^)]*\)|https?:\/\/\S+|\/api\/\S+/g, ' ')
        .replace(/\\(?:begin|end)\{[^}]*\}/g, ' ')
        .replace(/\$[^$]*\$/g, ' ')
        .replace(/\\[A-Za-z]+/g, ' ')
        .toLowerCase()
        .match(/[a-z]{4,}/g) || [],
    )
  const before = words(`${withoutGluedSolutionTail(card?.text)}\n${card?.passageText ?? ''}`)
  if (before.size < 6) return []
  const after = words(
    [next?.text, next?.passageText, ...(Array.isArray(next?.options) ? next.options : [])].join('\n'),
  )
  const lost = [...before].filter((w) => !after.has(w))
  return lost.length >= 3 && lost.length / before.size >= 0.15 ? lost : []
}

export function officialPyqAutoFixRejectReason(card, draft, ctx = {}) {
  const figure = officialPyqDraftFigureProblem(draft)
  if (figure) return figure
  const next = applyOfficialPyqCardDraft(card, draft)
  if (!String(next.text ?? '').trim()) return 'the corrected question text is empty'
  if (originalCropIsPageFooter(next) && !originalCropIsPageFooter(card)) {
    return 'the correction adds a picture that includes the page footer'
  }
  const lost = droppedPrintedWords(card, next)
  if (lost.length) return `the correction drops words printed in the question (${lost.slice(0, 4).join(', ')})`
  // Never save a "fix" that still draws structures from scan codes (Q81 / 2012 P2).
  const draftBlob = [draft?.text, draft?.passageText, draft?.solution, ...(Array.isArray(draft?.options) ? draft.options : [])].join('\n')
  if (/<smiles\b/i.test(draftBlob)) {
    return 'the correction still uses a structure code (SMILES) instead of a page drawing'
  }
  const slotSubject = String(card?.subject ?? next?.subject ?? '')
    .trim()
    .toLowerCase()
  const draftSubject = strongContentSubject(String(draft?.text ?? next?.text ?? ''))
  if (slotSubject && draftSubject && draftSubject !== slotSubject) {
    const label = { physics: 'Physics', chemistry: 'Chemistry', mathematics: 'Mathematics' }
    return `the correction looks like ${label[draftSubject] || draftSubject}, not ${label[slotSubject] || slotSubject}`
  }
  const shown = drawnProblems(next)
  if (shown.length) return shown[0]
  const beforeBlob = [card?.text, card?.passageText, ...(Array.isArray(card?.options) ? card.options : [])].join('\n')
  const afterBlob = [next?.text, next?.passageText, ...(Array.isArray(next?.options) ? next.options : [])].join('\n')
  const ocrBlob = String(ctx.ocr ?? '')
  if (
    (/\\overrightarrow\b/.test(beforeBlob) || /\\overrightarrow\b/.test(ocrBlob)) &&
    /\\overline\{\\mathrm\{O[A-Za-z]/.test(afterBlob) &&
    !/\\overrightarrow\b/.test(afterBlob)
  ) {
    return 'the correction turns printed vector arrows into bars'
  }
  const n = Number(ctx.printedNumber)
  const printed = String(next.text).match(/^\s*Q\s*\.?\s*(\d{1,3})\b/)
  if (printed && Number.isFinite(n) && Number(printed[1]) !== n) return `the correction is for Q${printed[1]}, not Q${n}`
  const opts = (Array.isArray(next.options) ? next.options : []).map((o) => String(o ?? '').trim()).filter(Boolean)
  // "(A), (B) and (C) only" stripped to ", (B) and (C) only" must never auto-save (Q33).
  if (opts.some((o) => /^,\s*\(\s*[A-Da-d]\s*\)/.test(o) || /^,\s*[A-Da-d]\b/.test(o))) {
    return 'an option lost its leading (A)/(B) label and starts with a comma'
  }
  const type = String(next.questionType ?? '')
  if (MCQ_TYPES.test(type)) {
    if (opts.length < 2) return 'the correction leaves an option box empty'
    if (new Set(opts.map((o) => o.replace(/\s+/g, ''))).size < opts.length) return 'two options in the correction are the same'
  } else if (/^(?:integer|numerical)$/.test(type) && opts.length) {
    return 'the correction adds options to a number-answer question'
  }
  const before = new Set(cardReasons(card, ctx.ocr ?? ''))
  const added = cardReasons(next, ctx.ocr ?? '').filter((r) => !before.has(r))
  if (added.length) return `the correction raises a new alert (${added[0]})`
  return ''
}

/** Edited by a person, not by an earlier Auto-fix / cheap local repair. @param {any} card */
export function officialPyqCardHumanEdited(card) {
  if (card?.adminEdited !== true) return false
  const src = String(card?.editSource ?? '')
  // auto_compare, auto_scheme_crop, auto_match_list_align, auto_fill_options, …
  if (src === OFFICIAL_PYQ_AUTO_FIX_SOURCE || src.startsWith('auto_')) return false
  return true
}

/**
 * Go-to numbers the next run would send: alert cards not edited by a person and
 * not already tried in this version.
 * @param {any} paper
 */
export function officialPyqAutoFixTodo(paper) {
  const questions = Array.isArray(paper?.questions) ? paper.questions : []
  const keyOnly = answerOnlyGoTo(paper)
  return officialPyqAlertGoTo(paper).filter((goTo) => {
    const card = questions[goTo - 1]
    if (!card || isOfficialPyqPlaceholder(card)) return false
    if (keyOnly.has(goTo) && storedKeyPatch(card)) return true
    if (storedNewerCorrection(card)) return true
    if (storedStructureCrop(card)) return true
    const structureRetry =
      Boolean(officialPyqScanStructureReason(card)) &&
      (Number(card?.autoFix?.structureTries) || 0) < OFFICIAL_PYQ_AUTO_FIX_STRUCTURE_TRIES
    const pageRetry =
      officialPyqCardNeedsOriginalPage(card) &&
      (Number(card?.autoFix?.pageTries) || 0) < OFFICIAL_PYQ_AUTO_FIX_PAGE_TRIES
    if (structureRetry || pageRetry) return !officialPyqCardHumanEdited(card) || keyOnly.has(goTo)
    if (printedSolutionRetry(card)) return true
    if (fallbackRetry(card)) return true
    if (alreadyTried(card, keyOnly.has(goTo))) return false
    return !officialPyqCardHumanEdited(card) || keyOnly.has(goTo)
  })
}

/** The key an earlier Compare read on the original page, when it can now go on the card. @param {any} card */
function storedKeyPatch(card) {
  const compared = officialPyqCurrentCompare(card)
  return compared ? officialPyqPrintedAnswerPatch(card, compared) : null
}

/**
 * A Compare report on this version of the card, newer than its last Auto-fix try, with a correction
 * still to apply: "Compare with original paper" answered after Auto-fix runs timed out (2012 P2 Q26).
 * It is applied without asking Gemini again. @param {any} card
 */
function storedNewerCorrection(card) {
  if (officialPyqCardHumanEdited(card)) return null
  const compared = officialPyqCurrentCompare(card)
  if (!compared || String(compared.verdict) !== 'differs') return null
  if (!(Number(compared.checkedAt) > (Number(card?.autoFix?.at) || 0))) return null
  return officialPyqCompareHasSuggestion(compared) ? compared : null
}

/**
 * A page crop already compared for a card that still draws from a scan code.
 * A later timeout must not throw that crop away, and two earlier misses must
 * not block putting the crop on the card (2019 P2 Q27).
 * @param {any} card
 */
function storedStructureCrop(card) {
  if (officialPyqCardHumanEdited(card)) return null
  if (!officialPyqScanStructureReason(card)) return null
  const compared = officialPyqCurrentCompare(card)
  if (!compared || String(compared.verdict) === 'error') return null
  if (!officialPyqCompareHasSuggestion(compared)) return null
  const triedAt = Number(card?.autoFix?.at) || 0
  const checkedAt = Number(compared.checkedAt) || 0
  if (String(card?.autoFix?.outcome ?? '') === 'needs_admin' && triedAt >= checkedAt) return null
  return compared
}

/**
 * An older Auto-fix may have tried this card before printed-solution crops existed.
 * Give that card one free crop from the original PDF.
 */
function printedSolutionRetry(card) {
  return Boolean(
    card &&
      !card.adminApproved &&
      !officialPyqCardHumanEdited(card) &&
      solutionNeedsPrintedPageCrop(card) &&
      card.autoFix?.printedSolutionTried !== officialPyqAutoFixSignature(card),
  )
}

/** One free fallback for a flagged card whose earlier Compare attempt did not fix it. */
function fallbackRetry(card) {
  if (!card || card.adminApproved || officialPyqCardHumanEdited(card)) return false
  if (!card.autoFix) return false
  const signature = officialPyqAutoFixSignature(card)
  if (card.autoFix.fallbackTried === signature) return false
  return solutionCanFallBackToPrintedPage(card) || originalCropIsPageFooter(card)
}

/** A person's wording is never rewritten, but the answer printed on the page may still be filled in. */
function answerOnlyGoTo(paper) {
  try {
    return new Set(officialPyqPrintedKeyMissingGoTo(paper))
  } catch {
    return new Set()
  }
}

/**
 * A card still flagged for its missing key is tried again until Compare has looked for the printed
 * key {@link OFFICIAL_PYQ_AUTO_FIX_KEY_TRIES} times: a try that fixed only the wording or pictures,
 * or saw no key on the page, leaves the key unread.
 * @param {any} card @param {boolean} [keyMissing]
 */
function alreadyTried(card, keyMissing = false) {
  const tried = Array.isArray(card?.autoFix?.tried) ? card.autoFix.tried : []
  if (!tried.includes(officialPyqAutoFixSignature(card))) return false
  if (!keyMissing) return true
  return (Number(card.autoFix.keyTries) || 0) >= OFFICIAL_PYQ_AUTO_FIX_KEY_TRIES
}

/**
 * Remember the attempt on the card, outside the edit history: after Undo the card is
 * back to a version already tried, so the next run does not fix it again.
 * @param {string[]} signatures versions of the card this attempt covered
 */
function markAttempt(paperId, index, signatures, info) {
  const paper = getOfficialPyqPendingPaper(paperId)
  const questions = Array.isArray(paper?.questions) ? paper.questions.slice() : null
  if (!questions?.[index]) return
  const priorFix = questions[index].autoFix && typeof questions[index].autoFix === 'object' ? questions[index].autoFix : {}
  const prior = Array.isArray(priorFix.tried) ? priorFix.tried : []
  const tried = [...new Set([...signatures, ...prior])].slice(0, 8)
  questions[index] = {
    ...questions[index],
    autoFix: { ...priorFix, ...info, tried, at: Date.now() },
  }
  updateOfficialPyqPendingPaper(paperId, { questions })
}
/**
 * Last free attempt for questions still flagged after the normal repairs.
 * Changes only the damaged solution or pictures, and never calls AI.
 */
async function runFreeFallbackRepairs(paperId, out, opts) {
  let paper = getOfficialPyqPendingPaper(paperId)
  if (!paper || String(paper.status) !== 'pending_review') return
  let cropsChecked = false
  for (const goTo of officialPyqAlertGoTo(paper)) {
    if (opts.signal?.aborted) return
    paper = getOfficialPyqPendingPaper(paperId)
    if (!paper || String(paper.status) !== 'pending_review') return
    const index = goTo - 1
    const card = paper.questions?.[index]
    if (!card || isOfficialPyqPlaceholder(card) || card.adminApproved || officialPyqCardHumanEdited(card)) continue
    const signature = officialPyqAutoFixSignature(card)
    if (card.autoFix?.fallbackTried === signature) continue
    const printed = solutionCanFallBackToPrintedPage(card)
    const footer = originalCropIsPageFooter(card)
    if (!printed && !footer) continue
    try {
      if (footer && !cropsChecked) {
        cropsChecked = true
        const { expandCutOriginalOptionCrops } = await import('./officialPyqCutOptionCrops.js')
        await expandCutOriginalOptionCrops(paperId)
      }
      let current = getOfficialPyqPendingPaper(paperId)
      if (!current || String(current.status) !== 'pending_review') return
      let now = current.questions?.[index]
      if (!now || officialPyqCardHumanEdited(now) || now.adminApproved) continue
      if (solutionCanFallBackToPrintedPage(now)) {
        opts.onProgress?.(0, 1, `Auto-fix · Cutting the solution of Q ${goTo} from the original PDF…`)
        await repairSolutionFromPrintedPage(paperId, index, { fallback: true })
      }
      current = getOfficialPyqPendingPaper(paperId)
      if (!current || String(current.status) !== 'pending_review') return
      now = current.questions?.[index]
      if (!now) continue
      const afterSignature = officialPyqAutoFixSignature(now)
      const qs = current.questions.slice()
      qs[index] = { ...now, autoFix: { ...(now.autoFix || {}), fallbackTried: afterSignature } }
      updateOfficialPyqPendingPaper(paperId, { questions: qs })
      if (afterSignature !== signature || (footer && !originalCropIsPageFooter(now))) {
        recheckOfficialPyqCardQuality(paperId, index)
        const checked = getOfficialPyqPendingPaper(paperId)
        if (checked && !officialPyqAlertGoTo(checked).includes(goTo)) {
          if (Array.isArray(out.fixed) && !out.fixed.includes(goTo)) out.fixed.push(goTo)
          if (Array.isArray(out.stillFlagged)) out.stillFlagged = out.stillFlagged.filter((n) => n !== goTo)
          if (Array.isArray(out.needsAdmin)) out.needsAdmin = out.needsAdmin.filter((n) => n.goTo !== goTo)
        }
      }
    } catch {
      /* the question remains flagged for review */
    }
  }
}

/** @type {Map<string, Promise<any>>} */
const activeAutoFixes = new Map()

/**
 * @param {string} paperId
 * @param {{
 *   signal?: AbortSignal,
 *   onProgress?: (done: number, total: number, label: string) => void,
 *   max?: number,
 *   compare?: typeof compareOfficialPyqCardRemote,
 *   storedOnly?: boolean,
 *   prepared?: boolean,
 *   repeatPass?: boolean,
 * }} [opts] `storedOnly`: apply only corrections a Compare run already saved; no Gemini, no Mathpix.
 */
export async function autoFixFlaggedOfficialPyqCards(paperId, opts = {}) {
  // One Auto-fix at a time per paper: the upload, the preview and Confirm facts may all start it.
  const running = activeAutoFixes.get(paperId)
  if (running) return running
  const job = runAutoFixFlaggedOfficialPyqCards(paperId, opts)
    .then(async (out) => {
      if (!opts.storedOnly && !opts.signal?.aborted && out && !out.aborted) {
        await runFreeFallbackRepairs(paperId, out, opts)
      }
      return out
    })
    .finally(() => {
      activeAutoFixes.delete(paperId)
    })
  activeAutoFixes.set(paperId, job)
  return job
}

/**
 * @param {string} paperId
 * @param {Parameters<typeof autoFixFlaggedOfficialPyqCards>[1]} [opts]
 */
async function runAutoFixFlaggedOfficialPyqCards(paperId, opts = {}) {
  const { signal, onProgress, max = OFFICIAL_PYQ_AUTO_FIX_MAX, compare = compareOfficialPyqCardRemote, storedOnly = false } = opts
  let paper = getOfficialPyqPendingPaper(paperId)
  if (!paper) return { ok: false, error: 'Paper not found.' }
  if (String(paper.status) !== 'pending_review') {
    return { ok: false, error: 'Auto-fix runs only on a pending paper. Published questions stay locked.' }
  }
  let prepared = false
  try {
    const { expandCutOriginalOptionCrops } = await import('./officialPyqCutOptionCrops.js')
    if (!opts.prepared) prepared = await expandCutOriginalOptionCrops(paperId)
  } catch {
    /* cut-crop expand is local and best-effort */
  }
  if (!storedOnly && !opts.prepared) {
    try {
      const { cleanOfficialPyqQuestionList } = await import('./officialPyqFinalCleanup.js')
      const { repairOfficialPyqBookletPictures } = await import('./officialPyqBookletPictures.js')
      const live = getOfficialPyqPendingPaper(paperId) || paper
      const scan = getOfficialPyqPendingOcrText(paperId) || String(live.preparedText ?? '')
      const questions = cleanOfficialPyqQuestionList(live.questions || [], scan)
      let cleaned = false
      if (questions !== live.questions) {
        const changed = questions.map((q, i) => (q !== live.questions[i] ? i : -1)).filter((i) => i >= 0)
        cleaned = Boolean(updateOfficialPyqPendingPaper(paperId, { questions, releaseAdminEditIndexes: changed }))
      }
      cleaned = (await repairOfficialPyqBookletPictures(paperId)) || cleaned
      prepared = cleaned || prepared
      if (cleaned) {
        // Cleanup can add pictures from the original PDF; fit those too.
        const { expandCutOriginalOptionCrops } = await import('./officialPyqCutOptionCrops.js')
        await expandCutOriginalOptionCrops(paperId)
      }
    } catch {
      /* local cleanup is best-effort; Compare still checks the remaining errors */
    }
  }
  if (prepared) {
    try {
      persistOfficialPyqQualityRun(getOfficialPyqPendingPaper(paperId) || paper)
    } catch {
      /* the saved pictures and text stay */
    }
    paper = getOfficialPyqPendingPaper(paperId) || paper
  }
  /** @type {{ from: number, to: number, expected: number } | null} */
  let rebuilt = null
  const expected = officialPyqCountRepairNeeded(paper)
  if (expected) {
    // Missing or split questions shift every later card, so Compare would judge the wrong question.
    const from = paper.questions?.length ?? 0
    onProgress?.(0, 1, `Auto-fix · Rebuilding the question list from the scan (${from} of ${expected})`)
    try {
      persistOfficialPyqQualityRun(paper)
    } catch {
      /* the count line stays on the paper */
    }
    paper = getOfficialPyqPendingPaper(paperId) || paper
    rebuilt = { from, to: paper.questions?.length ?? 0, expected }
  }
  let ocr = getOfficialPyqPendingOcrText(paperId) || String(paper.preparedText ?? '')
  // Paper-wide mix (Physics in Maths, cross-subject reprints): rebuild from institute
  // solutions OCR in subject order before wasting Gemini on the wrong cards.
  /** @type {{ built?: number } | null} */
  let paperWideRebuild = null
  try {
    const qs = Array.isArray(paper.questions) ? paper.questions : []
    const mixed =
      officialPyqQuestionsHaveCrossSubjectReprints(qs) ||
      shouldPreferInstituteRebuildOverPaperSplit(paper, ocr)
    if (
      mixed &&
      ocrLooksLikeInstituteSolutionsBooklet(ocr) &&
      String(paper.status) === 'pending_review'
    ) {
      onProgress?.(0, 1, 'Auto-fix · Rebuilding the whole paper from the solutions scan (subject order)')
      const force =
        paper.instituteSolutions?.rebuiltFromOcr && !paper.instituteSolutions?.subjectOrdered
          ? rebuildOfficialPyqFromInstituteSolutionsOcr(paperId, {
              institute: paper.instituteSolutions?.institute || paper.sourceLabel,
              ocrText: ocr,
            })
          : maybeRebuildPendingFromSolutionsOcr(paperId, {
              institute: paper.instituteSolutions?.institute || paper.sourceLabel,
              minCount: 9999,
            })
      if (force?.ok && (force.rebuilt || force.built > 0) && force.paper) {
        paper = getOfficialPyqPendingPaper(paperId) || force.paper
        ocr = getOfficialPyqPendingOcrText(paperId) || String(paper.preparedText ?? '') || ocr
        paperWideRebuild = { built: force.built || paper.questions?.length }
        try {
          persistOfficialPyqQualityRun(paper)
          paper = getOfficialPyqPendingPaper(paperId) || paper
        } catch {
          /* rebuild kept */
        }
      }
    }
  } catch {
    /* paper-wide rebuild is best-effort */
  }
  /** @type {{ stemsFilled: number, fromSavedPdf?: boolean } | null} */
  let gapsFilled = null
  // Cheap: fill empty placeholder slots from OCR before spending Gemini (even when
  // an institute booklet rebuild already ran and blocked a full re-split).
  try {
    const gap = fillPlaceholderSlotsFromOcrSplit(paper.questions, ocr, paper.adminFacts)
    if (gap.stemsFilled > 0) {
      const savedGap = updateOfficialPyqPendingPaper(paperId, { questions: gap.questions })
      if (savedGap) {
        paper = savedGap
        gapsFilled = { stemsFilled: gap.stemsFilled }
        try {
          persistOfficialPyqQualityRun(paper)
          paper = getOfficialPyqPendingPaper(paperId) || paper
        } catch {
          /* gap fill still kept */
        }
      }
    }
  } catch {
    /* gap fill is best-effort */
  }
  // Empty seats solutions OCR never had: Mathpix the attached original PDF and fill
  // only real gaps (never invent). Auto-fix used to skip this and leave 53/57 forever.
  try {
    // Reading the whole PDF again is slow and costly, so only the first pass does it.
    const emptyStems = storedOnly || opts.repeatPass
      ? []
      : listOfficialPyqSavedPdfHealGaps(paper.questions).filter((g) => g.kind === 'empty_stem')
    if (emptyStems.length && String(paper.status) === 'pending_review') {
      onProgress?.(0, 1, 'Auto-fix · Filling empty questions from the original PDF…')
      const pdfHeal = await maybeAutoHealOfficialPyqGapsFromSavedPdf(paperId, {
        signal,
        reason: 'auto_fix',
        onProgress: (pct, label) =>
          onProgress?.(0, 1, label || `Auto-fix · Original PDF gaps (${Math.round(Number(pct) || 0)}%)`),
      })
      if (pdfHeal?.ok && !pdfHeal.skipped) {
        paper = getOfficialPyqPendingPaper(paperId) || paper
        ocr = getOfficialPyqPendingOcrText(paperId) || String(paper.preparedText ?? '') || ocr
        const stems = Math.max(0, Math.floor(Number(pdfHeal.stemsFilled) || 0))
        const figs = Math.max(0, Math.floor(Number(pdfHeal.figuresFilled) || 0))
        if (stems || figs) {
          gapsFilled = {
            stemsFilled: (gapsFilled?.stemsFilled || 0) + stems,
            fromSavedPdf: true,
          }
        }
        try {
          persistOfficialPyqQualityRun(paper)
          paper = getOfficialPyqPendingPaper(paperId) || paper
        } catch {
          /* PDF gap fill kept */
        }
      }
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { ok: false, aborted: true, error: 'Stopped.', rebuilt, gapsFilled, paperWideRebuild }
    }
    /* saved-PDF gap heal is best-effort; Compare may still help filled cards */
  }
  const out = {
    ok: true,
    rebuilt,
    gapsFilled,
    paperWideRebuild,
    fixed: /** @type {number[]} */ ([]),
    stillFlagged: /** @type {number[]} */ ([]),
    needsAdmin: /** @type {{ goTo: number, reason: string }[]} */ ([]),
    skippedAdminEdited: /** @type {number[]} */ ([]),
    skippedTried: /** @type {number[]} */ ([]),
    notTried: /** @type {number[]} */ ([]),
  }
  const todo = []
  const keyOnly = answerOnlyGoTo(paper)
  for (const goTo of officialPyqAlertGoTo(paper)) {
    const card = paper.questions[goTo - 1]
    if (!card || isOfficialPyqPlaceholder(card) || card.adminApproved === true) continue
    // SMILES / scan structure codes: retry Compare a few times until a page crop replaces them.
    // Skipping "already tried" left figure flags forever after one miss.
    const structureRetry =
      Boolean(officialPyqScanStructureReason(card)) &&
      (Number(card?.autoFix?.structureTries) || 0) < OFFICIAL_PYQ_AUTO_FIX_STRUCTURE_TRIES
    const pageRetry =
      officialPyqCardNeedsOriginalPage(card) &&
      (Number(card?.autoFix?.pageTries) || 0) < OFFICIAL_PYQ_AUTO_FIX_PAGE_TRIES
    if (
      storedOnly &&
      !storedNewerCorrection(card) &&
      !storedStructureCrop(card) &&
      !(keyOnly.has(goTo) && storedKeyPatch(card))
    ) {
      out.notTried.push(goTo)
    } else if (officialPyqCardHumanEdited(card) && !keyOnly.has(goTo) && !structureRetry && !pageRetry) {
      out.skippedAdminEdited.push(goTo)
    } else if (
      alreadyTried(card, keyOnly.has(goTo)) &&
      !(keyOnly.has(goTo) && storedKeyPatch(card)) &&
      !storedNewerCorrection(card) &&
      !storedStructureCrop(card) &&
      !structureRetry &&
      !pageRetry &&
      !printedSolutionRetry(card)
    ) {
      if (!fallbackRetry(card)) out.skippedTried.push(goTo)
    }
    else todo.push(goTo)
  }
  const run = todo.slice(0, Math.max(0, max))
  out.notTried = [...out.notTried, ...todo.slice(run.length)]
  let errorsInRow = 0
  for (let i = 0; i < run.length; i += 1) {
    if (signal?.aborted) return { ...out, ok: false, aborted: true, error: 'Stopped.' }
    if (String(getOfficialPyqPendingPaper(paperId)?.status || '') !== 'pending_review') {
      return { ...out, ok: false, error: 'Auto-fix stopped because the paper is no longer pending.' }
    }
    const goTo = run[i]
    const index = goTo - 1
    onProgress?.(i, run.length, `Auto-fix · Question ${i + 1} of ${run.length} (Q ${goTo})`)
    const card = getOfficialPyqPendingPaper(paperId)?.questions?.[index]
    if (!card) continue
    const signature = officialPyqAutoFixSignature(card)
    // Cheap local: empty MCQ options from OCR + truncated solution TeX — before Gemini.
    let workingCard = card
    if (!officialPyqCardHumanEdited(workingCard)) {
      const cheap = applyCheapOfficialPyqCardRepairs(workingCard, ocr)
      if (cheap.sources.length) {
        const draft = {
          ...officialPyqDraftFromCard(workingCard),
          text: String(cheap.card.text ?? ''),
          passageText: String(cheap.card.passageText ?? ''),
          options: Array.isArray(cheap.card.options)
            ? cheap.card.options.map((o) => String(o ?? ''))
            : Array.isArray(workingCard?.options)
              ? workingCard.options.map((o) => String(o ?? ''))
              : [],
          solution: String(cheap.card.solution ?? ''),
          source: cheap.sources[0],
        }
        const saved = saveOfficialPyqCardEdit(paperId, index, draft)
        if (saved.ok) {
          const freshCheap = getOfficialPyqPendingPaper(paperId)?.questions?.[index]
          workingCard = freshCheap || cheap.card
          markAttempt(paperId, index, [officialPyqAutoFixSignature(workingCard), signature], {
            outcome: 'fixed',
            source: cheap.sources.join('+'),
          })
          const rechecked = recheckOfficialPyqCardQuality(paperId, index)
          const still =
            (rechecked?.localQuality?.failedGoTo || []).map(Number).includes(goTo) ||
            officialPyqAlertGoTo(getOfficialPyqPendingPaper(paperId)).includes(goTo)
          if (!still) {
            out.fixed.push(goTo)
            continue
          }
          // Cheap repair helped but another alert remains — fall through.
        }
      }
    }
    // Cheap List-I paper alignment: put orphan row crops back / rebuild from OCR before Gemini.
    if (!officialPyqCardHumanEdited(workingCard) && matchListPaperAlignmentBroken(workingCard, ocr)) {
      const aligned = enrichMatchListsFromOcr(workingCard, ocr)
      if (aligned && String(aligned.text ?? '') !== String(workingCard.text ?? '')) {
        const draft = {
          ...officialPyqDraftFromCard(workingCard),
          text: aligned.text,
          options: Array.isArray(aligned.options)
            ? aligned.options.map((o) => String(o ?? ''))
            : Array.isArray(workingCard?.options)
              ? workingCard.options.map((o) => String(o ?? ''))
              : [],
          source: 'auto_match_list_align',
        }
        const saved = saveOfficialPyqCardEdit(paperId, index, draft)
        if (saved.ok) {
          const freshAlign = getOfficialPyqPendingPaper(paperId)?.questions?.[index]
          workingCard = freshAlign || workingCard
          markAttempt(paperId, index, [officialPyqAutoFixSignature(freshAlign), signature], {
            outcome: 'fixed',
            source: 'auto_match_list_align',
          })
          const rechecked = recheckOfficialPyqCardQuality(paperId, index)
          const still = (rechecked?.localQuality?.failedGoTo || []).map(Number).includes(goTo)
          if (!still && !matchListPaperAlignmentBroken(freshAlign, ocr)) {
            out.fixed.push(goTo)
            continue
          }
          // Alignment improved but another alert remains — fall through.
        }
      }
    }
    // P0 scheme crop: place printed PDF pixels before spending Gemini, when the alert is
    // a missing / exploded / orphan-(iii) reaction scheme. Never rewrites option crops.
    if (
      !officialPyqCardHumanEdited(workingCard) &&
      cardNeedsReactionSchemeCrop(workingCard, cardReasons(workingCard, ocr))
    ) {
      try {
        const scheme = await applyAutoSchemeCropToCard(paperId, index, workingCard, { signal })
        if (scheme.ok && scheme.saved) {
          const freshScheme = getOfficialPyqPendingPaper(paperId)?.questions?.[index]
          workingCard = freshScheme || workingCard
          markAttempt(paperId, index, [officialPyqAutoFixSignature(freshScheme), signature], {
            outcome: 'fixed',
            source: 'auto_scheme_crop',
          })
          const rechecked = recheckOfficialPyqCardQuality(paperId, index)
          const still = (rechecked?.localQuality?.failedGoTo || []).map(Number).includes(goTo)
          if (!still) {
            out.fixed.push(goTo)
            continue
          }
          // Scheme placed but another alert remains — fall through to Compare.
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return { ...out, ok: false, aborted: true, error: 'Stopped.' }
        }
        /* scheme crop is best-effort; Compare may still help */
      }
    }
    // A blank-box solution, or a solution that is only a scan picture, is the printed Sol. block.
    if (!officialPyqCardHumanEdited(workingCard) && solutionNeedsPrintedPageCrop(workingCard)) {
      try {
        const beforePrinted = getOfficialPyqPendingPaper(paperId)
        if (beforePrinted?.questions?.[index] && String(beforePrinted.status) === 'pending_review') {
          const qs = beforePrinted.questions.slice()
          qs[index] = {
            ...qs[index],
            autoFix: {
              ...(qs[index].autoFix || {}),
              printedSolutionTried: officialPyqAutoFixSignature(qs[index]),
            },
          }
          updateOfficialPyqPendingPaper(paperId, { questions: qs })
        }
        const printed = await repairSolutionFromPrintedPage(paperId, index)
        if (printed.ok) {
          const freshPrinted = getOfficialPyqPendingPaper(paperId)?.questions?.[index]
          workingCard = freshPrinted || workingCard
          markAttempt(paperId, index, [officialPyqAutoFixSignature(freshPrinted), signature], {
            outcome: 'fixed',
            source: PRINTED_SOLUTION_CROP_SOURCE,
          })
          const rechecked = recheckOfficialPyqCardQuality(paperId, index)
          const still = (rechecked?.localQuality?.failedGoTo || []).map(Number).includes(goTo)
          if (!still) {
            out.fixed.push(goTo)
            continue
          }
        }
      } catch {
        /* printed solution crop is best-effort; Compare may still help */
      }
    }
    // Gemini Compare reads words, so a solution drawing read as maths is cropped from the page pixels.
    if (!officialPyqCardHumanEdited(workingCard) && solutionDrawingAsText(workingCard?.solution)?.siblingUrl) {
      try {
        const drawn = await repairSolutionDrawingAsText(paperId, index)
        if (drawn.ok) {
          const freshDrawn = getOfficialPyqPendingPaper(paperId)?.questions?.[index]
          workingCard = freshDrawn || workingCard
          markAttempt(paperId, index, [officialPyqAutoFixSignature(freshDrawn), signature], {
            outcome: 'fixed',
            source: SOLUTION_DRAWING_CROP_SOURCE,
          })
          const rechecked = recheckOfficialPyqCardQuality(paperId, index)
          const still = (rechecked?.localQuality?.failedGoTo || []).map(Number).includes(goTo)
          if (!still) {
            out.fixed.push(goTo)
            continue
          }
        }
      } catch {
        /* solution drawing crop is best-effort; Compare may still help */
      }
    }
    const liveCard = getOfficialPyqPendingPaper(paperId)?.questions?.[index] || workingCard
    const keyOnStore = keyOnly.has(goTo) && storedKeyPatch(liveCard)
    const stored = keyOnStore ? null : storedNewerCorrection(liveCard) || storedStructureCrop(liveCard)
    let result
    let compared
    if (keyOnStore || stored) {
      compared = stored || officialPyqCurrentCompare(card)
      result = { verdict: String(compared?.verdict ?? 'differs'), differences: compared?.differences, pages: compared?.pages }
    } else if (storedOnly) {
      out.notTried.push(goTo)
      continue
    } else {
      try {
        result = await compare(paperId, index, liveCard, { signal })
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return { ...out, ok: false, aborted: true, error: 'Stopped.' }
        if (err?.code) return { ...out, ok: false, error: err.message || 'Compare stopped.' }
        result = { verdict: 'error', error: err instanceof Error ? err.message : 'Compare failed.' }
      }
      const afterCompare = getOfficialPyqPendingPaper(paperId)
      if (!afterCompare || String(afterCompare.status) !== 'pending_review') {
        return { ...out, ok: false, error: 'Auto-fix stopped because the paper is no longer pending.' }
      }
      const currentCard = afterCompare.questions?.[index]
      if (
        !currentCard ||
        officialPyqAutoFixSignature(currentCard) !== officialPyqAutoFixSignature(liveCard) ||
        (officialPyqCardHumanEdited(currentCard) && !officialPyqCardHumanEdited(liveCard))
      ) {
        out.stillFlagged.push(goTo)
        continue
      }
      compared = saveOfficialPyqCompareResult(paperId, index, result, liveCard)?.questions?.[index]?.originalCompare
    }
    const verdict = String(result?.verdict ?? 'error')
    const hadStructure = Boolean(officialPyqScanStructureReason(liveCard))
    const hadPageDamage = officialPyqCardNeedsOriginalPage(liveCard)
    const keyInfo = {
      ...(keyOnly.has(goTo)
        ? {
            keyRead: String(compared?.printedAnswer ?? '').trim() !== '',
            keyTries: (Number(liveCard.autoFix?.keyTries) || 0) + 1,
          }
        : {}),
      ...(hadStructure
        ? { structureTries: (Number(liveCard.autoFix?.structureTries) || 0) + 1 }
        : {}),
      ...(hadPageDamage ? { pageTries: (Number(liveCard.autoFix?.pageTries) || 0) + 1 } : {}),
    }
    // The version Compare saw may differ from the first one after a local repair.
    const triedNow = [officialPyqAutoFixSignature(liveCard), signature]
    const note = (reason) => {
      out.needsAdmin.push({ goTo, reason })
      markAttempt(paperId, index, triedNow, { outcome: 'needs_admin', reason, ...keyInfo })
    }
    errorsInRow = verdict === 'error' ? errorsInRow + 1 : 0
    if (verdict === 'error') {
      // A timeout or network failure does not use up the card's one try, up to OFFICIAL_PYQ_AUTO_FIX_ERROR_RETRIES runs.
      const errors = (Number(liveCard.autoFix?.errors) || 0) + 1
      if (errors < OFFICIAL_PYQ_AUTO_FIX_ERROR_RETRIES) {
        out.needsAdmin.push({ goTo, reason: `Compare failed: ${result?.error || 'no answer'} It will be tried again next run.` })
        markAttempt(paperId, index, [], { outcome: 'error', errors, reason: String(result?.error || '') })
      } else {
        note(`Compare failed ${errors} times: ${result?.error || 'no answer'}`)
      }
      if (errorsInRow >= MAX_ERRORS_IN_ROW) {
        return {
          ...out,
          ok: false,
          error: `Compare with the original PDF failed ${errorsInRow} times in a row (${result?.error || 'no answer'}). Run the quality check later to continue.`,
        }
      }
      continue
    }
    const answer = compared ? officialPyqPrintedAnswerPatch(liveCard, compared) : null
    const human = officialPyqCardHumanEdited(liveCard)
    if (!compared || (!answer && (human || verdict === 'matches' || !officialPyqCompareHasSuggestion(compared)))) {
      const lost =
        result?.notFound === true ||
        (Array.isArray(result?.differences) && result.differences.some((d) => d?.kind === 'extra_card'))
      if (!lost && keyOnly.has(goTo) && compared?.printedAnswer === '') {
        markAttempt(paperId, index, triedNow, { outcome: 'no_printed_key', ...keyInfo })
        const rechecked = recheckOfficialPyqCardQuality(paperId, index)
        if ((rechecked?.localQuality?.failedGoTo || []).map(Number).includes(goTo)) out.stillFlagged.push(goTo)
        continue
      }
      note(
        lost
          ? `Compare could not find this question on the original page it looked at (page ${(result?.pages || []).join(', ') || '?'}); check the card's question number`
          : 'Compare found no correction, but the alert is still there',
      )
      continue
    }
    let draft
    if (human || keyOnStore) {
      draft = { ...officialPyqDraftFromCard(liveCard), answerKey: formatOfficialPyqAnswerKey(answer), answerFromPage: true }
    } else {
      const shown = officialPyqCardForAdmin(paperId, liveCard)
      draft = officialPyqDraftFromSuggestion(shown, compared)
      const proposed = applyOfficialPyqCardDraft(liveCard, draft)
      const tidy = cleanOfficialPyqKnownLeftovers(
        { ...proposed, adminApproved: false, adminEdited: false },
        ocr,
      )
      if (tidy.text !== proposed.text || tidy.passageText !== proposed.passageText ||
          tidy.solution !== proposed.solution || JSON.stringify(tidy.options) !== JSON.stringify(proposed.options)) {
        draft = {
          ...draft,
          text: String(tidy.text ?? ''),
          passageText: String(tidy.passageText ?? ''),
          solution: String(tidy.solution ?? ''),
          options: Array.isArray(tidy.options) ? tidy.options : [],
        }
      }
      const reject = officialPyqAutoFixRejectReason(shown, draft, { ocr, printedNumber: officialPyqPrintedNumber(liveCard, index) })
      if (reject) {
        note(`Correction not used: ${reject}`)
        continue
      }
    }
    const res = saveOfficialPyqCardEdit(paperId, index, human ? draft : { ...draft, source: OFFICIAL_PYQ_AUTO_FIX_SOURCE })
    if (!res.ok) {
      note(`Correction not saved: ${res.error}`)
      continue
    }
    const fresh = getOfficialPyqPendingPaper(paperId)?.questions?.[index]
    const passed = !(res.paper?.localQuality?.failedGoTo || []).map(Number).includes(goTo)
    const stillStructure = Boolean(officialPyqScanStructureReason(fresh))
    const stillPageDamage = officialPyqCardNeedsOriginalPage(fresh)
    markAttempt(paperId, index, [officialPyqAutoFixSignature(fresh), signature], {
      outcome: passed && !stillStructure && !stillPageDamage ? 'fixed' : 'still_flagged',
      source: OFFICIAL_PYQ_AUTO_FIX_SOURCE,
      ...keyInfo,
    })
    if (passed && !stillStructure && !stillPageDamage) out.fixed.push(goTo)
    else out.stillFlagged.push(goTo)
  }
  const attachedAt = Number(getOfficialPyqPendingPaper(paperId)?.originalAttachedAt) || 0
  if (!storedOnly && attachedAt) updateOfficialPyqPendingPaper(paperId, { autoFixOriginalAt: attachedAt })
  onProgress?.(run.length, run.length, 'Done')
  return out
}
