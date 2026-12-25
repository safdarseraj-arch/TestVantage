/**
 * Local “Compare solutions” — same idea as Official PYQ originalCompare, but for
 * worked solutions (same PDF printout or institute / separate answer file).
 * No Gemini: compares the card solution with the printed / institute reference.
 */
import { prepareAndCheckSolution } from './solutionFill.js'
import { updateUploadedQuestion, loadUploadedQuestions } from './questionBank.js'
import { paperItemsFromMathpixOcr } from './mathpixQuestionSplit.js'
import { notifyOfficialPyqCardChanged } from './officialPyqCardEdit.js'
import { cleanInstituteSolutionBody } from './instituteSolutionsParse.js'
import { solutionDrawingAsTextReason } from './solutionDrawingAsText.js'
import {
  getOfficialPyqPendingOcrText,
  getOfficialPyqPendingPaper,
  updateOfficialPyqPendingPaper,
} from './officialPyqPendingStore.js'

/** Soft match: raw OCR or the same text after institute tidy (\\item[(p)] ↔ (p)). */
function solutionTextsAgree(cardSol, referenceSol) {
  const direct = compareSolutionTexts(cardSol, referenceSol)
  if (direct.verdict === 'matches' || direct.verdict === 'missing') return direct
  const cardClean = cardSol ? cleanInstituteSolutionBody(cardSol) || cardSol : ''
  const refClean = referenceSol ? cleanInstituteSolutionBody(referenceSol) || referenceSol : ''
  if (cardClean === cardSol && refClean === referenceSol) return direct
  const tidy = compareSolutionTexts(cardClean, refClean)
  if (tidy.verdict === 'matches') return tidy
  // Card already tidied; OCR still has \\item chrome — compare tidy card to tidy OCR.
  return compareSolutionTexts(cardSol, refClean).verdict === 'matches'
    ? compareSolutionTexts(cardSol, refClean)
    : direct
}

function pictureCount(text) {
  return (String(text ?? '').match(/\\includegraphics\b|!\[[^\]]*\]\(/g) || []).length
}

/**
 * Words can agree while a drawing is lost: squash() drops pictures, and a drawing read as
 * maths (2025 P2 Phys Q7 "Configuration II") keeps its labels as words. '' when no gap.
 * @param {string} cardSol
 * @param {string} referenceSol
 */
export function solutionPictureGap(cardSol, referenceSol) {
  const asText = solutionDrawingAsTextReason(cardSol)
  if (asText) return `${asText}.`
  const want = pictureCount(referenceSol)
  const have = pictureCount(cardSol)
  if (want > have) {
    return `The reference solution has ${want} picture${want === 1 ? '' : 's'}; the card shows ${have}. A drawing is missing.`
  }
  return ''
}

function squash(s) {
  return String(s ?? '')
    .replace(/\\includegraphics(?:\[[^\]]*\])?\{[^}]*\}|!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\$+/g, '')
    .replace(/\\[A-Za-z]+/g, ' ')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
}

/**
 * @param {string} cardSol
 * @param {string} referenceSol
 * @returns {{ verdict: 'matches'|'differs'|'missing'|'error', detail: string, qualityPassed?: boolean }}
 */
export function compareSolutionTexts(cardSol, referenceSol) {
  const card = String(cardSol ?? '').trim()
  const ref = String(referenceSol ?? '').trim()
  if (!card && !ref) {
    return { verdict: 'missing', detail: 'No solution on the card and none in the reference.' }
  }
  if (!card) {
    return { verdict: 'missing', detail: 'The card has no solution; the reference does.' }
  }
  if (!ref) {
    return { verdict: 'missing', detail: 'No printed / institute solution to compare against.' }
  }
  const a = squash(card)
  const b = squash(ref)
  if (!a || !b) {
    return { verdict: 'error', detail: 'Could not compare (solution text looks empty after cleaning).' }
  }
  if (a === b || a.includes(b) || b.includes(a)) {
    const gap = solutionPictureGap(card, ref)
    if (gap) return { verdict: 'differs', detail: gap, qualityPassed: false }
    return { verdict: 'matches', detail: 'Card solution matches the printed / institute reference.' }
  }
  const checked = prepareAndCheckSolution(card)
  return {
    verdict: 'differs',
    detail: 'Card solution differs from the printed / institute reference — check by hand.',
    qualityPassed: checked.passed === true,
  }
}

/**
 * Reference solution for one Official PYQ card: institute text if still held, else fresh OCR split.
 * @param {any} paper
 * @param {number} index
 * @param {any} card
 */
function officialReferenceSolution(paper, index, card) {
  const instituteHeld = String(card?.instituteSolutionText ?? card?.solutionFromInstitute ?? '').trim()
  if (instituteHeld) return instituteHeld
  // When the card itself came from the institute PDF, the solution is the reference.
  if (String(card?.solutionSource ?? '') === 'institute' && String(card?.solution ?? '').trim()) {
    return String(card.solution)
  }
  // OCR often lives in the durable OCR store, not on paper.preparedText (empty after hydrate).
  const ocr = String(
    (paper?.id ? getOfficialPyqPendingOcrText(paper.id) : '') ||
      paper?.preparedText ||
      paper?.extractedRaw ||
      paper?.ocrText ||
      '',
  ).trim()
  if (ocr.length < 40) return ''
  let items = []
  try {
    items = paperItemsFromMathpixOcr(ocr) || []
  } catch {
    items = []
  }
  const fresh = items[index]
  let ref = String(fresh?.solution ?? '').trim()
  if (!ref) {
    // Index drift: match by stem words (Advanced reprints 1..N per subject — never
    // pick another subject's same printedNumber as the reference).
    const stemProbe = String(card?.text ?? card?.stem ?? '')
      .replace(/\$+/g, ' ')
      .replace(/\\[A-Za-z]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 48)
      .toLowerCase()
    if (stemProbe.length >= 20) {
      const hit = items.find((it) => {
        const t = String(it?.text ?? '')
          .replace(/\$+/g, ' ')
          .replace(/\\[A-Za-z]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
          .toLowerCase()
        return t.includes(stemProbe.slice(0, 28)) || stemProbe.includes(t.slice(0, 28))
      })
      ref = String(hit?.solution ?? '').trim()
    }
  }
  return ref
}

/**
 * Compare one Official PYQ card’s solution; stores `solutionCompare` (mirrors originalCompare).
 * @param {string} paperId
 * @param {number} index
 */
export function compareOfficialPyqCardSolution(paperId, index) {
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper || String(paper.status) !== 'pending_review') {
    return { ok: false, error: 'Open a pending paper first.' }
  }
  const questions = Array.isArray(paper.questions) ? paper.questions.slice() : []
  const card = questions[index]
  if (!card) return { ok: false, error: 'Question not found.' }

  const reference = officialReferenceSolution(paper, index, card)
  const cardSol = String(card.solution ?? '').trim()
  const quality = prepareAndCheckSolution(cardSol)
  // Institute solution already on the card: compare = local solution quality (no second copy).
  const selfIsInstitute =
    String(card?.solutionSource ?? '') === 'institute' &&
    !String(card?.instituteSolutionText ?? card?.solutionFromInstitute ?? '').trim()
  const textResult = selfIsInstitute
    ? {
        verdict: !cardSol ? 'missing' : quality.passed ? 'matches' : 'differs',
        detail: !cardSol
          ? 'The card has no solution.'
          : quality.passed
            ? 'Institute solution looks clear for students.'
            : `Institute solution still needs a look: ${(quality.errors || []).slice(0, 2).join('; ') || 'unclear text'}.`,
      }
    : solutionTextsAgree(cardSol, reference)
  const pictureGap = textResult.verdict === 'matches' ? solutionPictureGap(cardSol, selfIsInstitute ? '' : reference) : ''
  const result = pictureGap ? { verdict: 'differs', detail: pictureGap } : textResult
  const solutionCompare = {
    verdict: result.verdict,
    detail: result.detail,
    ...(pictureGap ? { drawingMissing: true } : {}),
    qualityPassed: quality.passed === true,
    qualityErrors: quality.passed ? [] : quality.errors || [],
    checkedAt: Date.now(),
    by: 'local',
    source: selfIsInstitute ? 'institute' : reference ? 'printed' : 'none',
  }
  questions[index] = { ...card, solutionCompare }
  const saved = updateOfficialPyqPendingPaper(paper.id, { questions })
  if (!saved) return { ok: false, error: 'Could not save compare result.' }
  notifyOfficialPyqCardChanged(paper.id, index)
  try {
    const v = solutionCompare.verdict
    const goTo = index + 1
    if (v === 'differs' || v === 'missing' || v === 'error') {
      void import('./appErrorLog.js')
        .then((m) =>
          m.recordAppError({
            source: 'compare_solution',
            kind: `solution_${v}`,
            message:
              solutionCompare.detail ||
              (v === 'missing'
                ? `Compare this solution: Q ${goTo} has no matching solution`
                : `Compare this solution: Q ${goTo} ${v}`),
            detail: Array.isArray(solutionCompare.qualityErrors) && solutionCompare.qualityErrors.length
              ? solutionCompare.qualityErrors.slice(0, 3).join('; ')
              : undefined,
            paperId: paper.id,
            goTo,
          }),
        )
        .catch(() => {})
    } else if (v === 'matches') {
      void import('./appErrorLog.js')
        .then((m) =>
          m.resolveAppErrorsMatching({
            paperId: paper.id,
            goTo,
            sources: ['compare_solution'],
            status: 'auto_fixed',
            fixNote: 'Auto-fixed: Compare this solution matches',
          }),
        )
        .catch(() => {})
      void import('./localAiErrorLearning.js')
        .then((m) =>
          m.learnFromErrorOutcome({
            knownErrorId: 'compare-solution-match',
            title: 'Compare solution matches',
            cause: 'Solution matches institute/printed reference',
            fixNote: 'Keep institute Mathpix + solution tidy pipeline',
            status: 'auto_fixed',
            auto: true,
            source: 'compare_solution',
          }),
        )
        .catch(() => {})
    }
  } catch {
    /* never block solution compare */
  }
  return { ok: true, card: saved.questions?.[index], result: solutionCompare, paper: saved }
}

/**
 * Compare solutions on flagged (or all) Official PYQ cards that have a solution.
 * @param {string} paperId
 * @param {{ onlyFlagged?: boolean }} [opts]
 */
export function compareOfficialPyqPaperSolutions(paperId, opts = {}) {
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper || String(paper.status) !== 'pending_review') {
    return { ok: false, error: 'Open a pending paper first.', checked: 0, matches: 0, differs: 0, missing: 0 }
  }
  const flagged = new Set(
    (Array.isArray(paper.localQuality?.failedGoTo) ? paper.localQuality.failedGoTo : []).map(Number),
  )
  const questions = Array.isArray(paper.questions) ? paper.questions : []
  let checked = 0
  let matches = 0
  let differs = 0
  let missing = 0
  let last = paper
  questions.forEach((q, i) => {
    if (!q) return
    if (opts.onlyFlagged !== false && flagged.size && !flagged.has(i + 1)) return
    if (!String(q.solution ?? '').trim() && !officialReferenceSolution(paper, i, q)) return
    const out = compareOfficialPyqCardSolution(paperId, i)
    if (!out.ok) return
    last = out.paper || last
    checked += 1
    const v = out.result?.verdict
    if (v === 'matches') matches += 1
    else if (v === 'differs') differs += 1
    else missing += 1
  })
  return { ok: true, paper: last, checked, matches, differs, missing }
}

/**
 * Stamp solutionCompare on bank drafts that already have a solution (vs OCR / prepared text).
 * @param {{ ids?: string[] }} [opts]
 */
export function compareBankDraftSolutions(opts = {}) {
  const bank = loadUploadedQuestions()
  const idSet = Array.isArray(opts.ids) && opts.ids.length ? new Set(opts.ids.map(String)) : null
  const drafts = bank.filter((q) => {
    if (String(q.status || 'draft') === 'published') return false
    if (idSet && !idSet.has(String(q.id))) return false
    return Boolean(String(q.solution ?? '').trim())
  })
  let checked = 0
  let matches = 0
  let differs = 0
  let missing = 0
  for (const q of drafts) {
    const ocr = String(q.extractedRaw ?? q.preparedText ?? q.ocrText ?? '').trim()
    let reference = ''
    if (ocr.length >= 40) {
      try {
        const items = paperItemsFromMathpixOcr(ocr) || []
        const goTo = Number(q.printedNumber || q.questionNumber || 0)
        const hit =
          (goTo > 0 && items.find((it) => Number(it.printedNumber) === goTo)) ||
          items.find((it) => squash(it?.text).slice(0, 40) === squash(q.text || q.stem).slice(0, 40))
        reference = String(hit?.solution ?? '').trim()
      } catch {
        reference = ''
      }
    }
    const result = compareSolutionTexts(q.solution, reference)
    const quality = prepareAndCheckSolution(String(q.solution ?? ''))
    const solutionCompare = {
      verdict: result.verdict,
      detail: result.detail,
      qualityPassed: quality.passed === true,
      qualityErrors: quality.passed ? [] : quality.errors || [],
      checkedAt: Date.now(),
      by: 'local',
      source: reference ? 'printed' : 'none',
    }
    updateUploadedQuestion(q.id, { solutionCompare }, { skipHistory: true, silent: true })
    checked += 1
    if (result.verdict === 'matches') matches += 1
    else if (result.verdict === 'differs') differs += 1
    else missing += 1
  }
  return { checked, matches, differs, missing }
}
