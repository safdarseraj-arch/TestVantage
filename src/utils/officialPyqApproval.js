/**
 * Official PYQ approval state machine:
 *   pending_review → approved   (Reviewed — Approve: not shown to students yet)
 *   approved → published        (Publish: final question ids, student PYQ + Question Bank)
 *   published → approved        (Unpublish: pull from student PYQ + bank)
 *   approved → pending_review   (send back for review)
 *   pending_review → rejected   (stay out of PYQ / bank)
 *
 * Never invents official papers. AI solutions stay labelled separately.
 */

import { answerSourceBadgeLabel } from './answerProvenance.js'
import { cleanOfficialPyqQuestionList } from './officialPyqFinalCleanup.js'
import { getOfficialPyqUploadRepair, isOfficialPyqUploadRepairActive } from './officialPyqUploadRepair.js'
import {
  LOCAL_QUALITY_REVISION,
  localOfficialPyqQualityCheck,
  officialPyqInitialUploadCheck,
  persistOfficialPyqQualityRun,
} from './officialPyqLocalQuality.js'
import { recordPipelineUpload } from './officialPyqPipelineErrors.js'
import { alignQuestionsToAdminFactSlots, factsForPaper } from './officialPyqAdminFacts.js'
import { letterAlternativesOf, numericalAlternativesOf } from './answerAlternatives.js'
import {
  looksLikeAnswerKeyMappingBlob,
  looksLikePyqSectionInstructionStem,
} from './bulkExtractClean.js'
import { looksLikeOfficialPyqPassageOnly } from './passage.js'
import {
  officialPyqContentReviewMessages,
  officialPyqMissingListMessage,
  storedReviewIndex,
} from './officialPyqReviewFlags.js'
import { hasMathpixMedia } from './mathpixMedia.js'
import {
  extendOfficialPyqHealCard,
  finalizeOfficialPyqHealCards,
  healOfficialPyqPaperQuestions,
  healUploadQuestionCard,
  matchQuestionMissingListI,
  officialPyqPaperSourceText,
  prepareOfficialPyqHealContext,
} from './extendTruncatedStem.js'
import { enrichMatchListsFromOcr, matchListPaperAlignmentBroken } from './restoreMatchListsOcr.js'
import { gridFieldsOf, isMatrixGridCard } from './matrixGridPyq.js'
import { addImportedPyqs } from './pyqStore.js'
import {
  OFFICIAL_PYQ_ALREADY_PUBLISHED_MESSAGE,
  removeOlderDuplicateOfficialPyqPublishes,
} from './officialPyqPublishOnce.js'
import {
  BOOK_PAPER_BANK_SOURCE,
  OTHER_PAPER_BANK_SOURCE,
  officialPyqFinalIdContext,
  officialPyqKeptIdsWithCards,
  officialPyqRowBelongsToPaper,
  otherPaperUnansweredNumbers,
  pickOfficialPyqFinalId,
  pickOtherPaperFinalId,
  removeOfficialPyqStudentRows,
} from './officialPyqPublishFlow.js'
import { addCustomTest, removeCustomTest } from './customTests.js'
import { createPublishSnapshot } from './paperPublish.js'
import {
  addBulkUploadedQuestions,
  loadQuestionBank,
  publishUploadedQuestions,
  saveQuestionBank,
} from './questionBank.js'
import { assignClassifiedQuestionId } from './classifiedQuestionId.js'
import { officialPyqReplicaChildId } from './officialPyqReplica.js'
import { pyqId, stripFounderIdSuffixes } from './questionId.js'
import {
  addOfficialPyqPendingPaper,
  bookPaperFields,
  isBookPaper,
  isOtherPaper,
  getOfficialPyqPendingPaper,
  getOfficialPyqPendingOcrText,
  loadOfficialPyqPendingPapers,
  officialPyqQuestionsArePublishedLocked,
  officialPyqSittingKey,
  officialPyqWordingLockedMessage,
  removeOfficialPyqPendingPaper,
  removeOfficialPyqPendingSitting,
  updateOfficialPyqPendingPaper,
} from './officialPyqPendingStore.js'
import {
  expectedPyqPaperQuestionTarget,
  extractPreparedTextFromPaperNotes,
  formatOfficialPyqExtractSummary,
  formatOfficialPyqStoredNotes,
  officialPyqStoredOcrText,
  pyqExtractLowCountThreshold,
  questionsFromOfficialPyqExtract,
  trimOverCountPyqQuestions,
} from './pyqGeminiExtract.js'
import { sanitizeMathpixOcrText } from './mathpixQuestionSplit.js'
import { formatStoredPrintedAnswerKey, readPrintedAnswerKey } from './printedAnswerKey.js'
import { storedEndAnswerSectionText } from './printedEndSolutions.js'
import { raceStepTimeout } from './ocrTimeout.js'
import { getOfficialPyqExamLabel, officialPyqPaperSourceName } from '../data/officialPyqSources.js'
import {
  healAndPersistOfficialPyqPaper,
  officialPyqStoredOcrTextLocal,
  reExtractOfficialPyqPendingPaperLocal,
} from './officialPyqLocalReparse.js'
import {
  assignUniqueOfficialPyqNumbers,
  isOfficialPyqPlaceholder,
  listOfficialPyqMissingSlots,
  officialPyqExpectedTotal,
} from './officialPyqMissingSlots.js'

/** Cards the admin approved one by one are published exactly as saved, never re-healed. */
export function keepApprovedOfficialPyqCards(paper, healed) {
  const approved = (Array.isArray(paper?.questions) ? paper.questions : []).filter((q) => q?.adminApproved === true)
  if (!approved.length) return healed
  const byId = new Map(approved.filter((q) => String(q?.id ?? '').trim()).map((q) => [String(q.id), q]))
  // Some saved cards carry no id; the slot and subject still name the same question.
  const slotKey = (q) => {
    const slot = Number(q?.pyqSlot ?? q?.questionNumber)
    return Number.isFinite(slot) && slot > 0 ? `${slot}/${String(q?.subject ?? '')}` : ''
  }
  const bySlot = new Map(approved.filter((q) => slotKey(q)).map((q) => [slotKey(q), q]))
  return healed.map((q) => byId.get(String(q?.id ?? '').trim()) || bySlot.get(slotKey(q)) || q)
}

function healOfficialPyqPaperQuestionsEnriched(paper, opts) {
  const source = officialPyqPaperSourceText(paper)
  return keepApprovedOfficialPyqCards(
    paper,
    healOfficialPyqPaperQuestions(paper, opts).map((q) =>
      enrichMatchListsFromOcr(healUploadQuestionCard(q, source), source),
    ),
  )
}

/** Keep in sync with GEMINI_REPARSE_TIMEOUT_MS in mathpixGeminiPipeline.js */
const GEMINI_REPARSE_TIMEOUT_MS = 90_000
const REPARSE_API_DOWN_HINT =
  'Start the API (port 3001): keep the bottom panel open, press F5 or Ctrl+Shift+B, then try Re-parse again.'

/** @typedef {import('./officialPyqPendingStore').OfficialPyqPendingPaper} OfficialPyqPendingPaper */
/** @typedef {import('./officialPyqPendingStore').OfficialPyqPendingQuestion} OfficialPyqPendingQuestion */

/** Lists, grid key and marking of a grid card; nothing for other cards. @param {any} q */
function gridFieldsForPublish(q) {
  if (!isMatrixGridCard(q)) return {}
  const out = gridFieldsOf(q)
  for (const field of Object.keys(out)) if (out[field] === undefined) delete out[field]
  return out
}

/**
 * @param {OfficialPyqPendingPaper} paper
 * @param {OfficialPyqPendingQuestion} q
 * @param {number} index
 */
export function pendingQuestionToPyqItem(paper, q, index) {
  const year = paper.year
  const examPatternId = paper.exam
  const paperId = paper.paperId
  const paperLabel = paper.paperLabel
  const answerSource = q.answerSource || 'unknown'
  const solutionSource = q.solutionSource || (q.solution ? 'unknown' : undefined)
  let solution = q.solution ? String(q.solution) : undefined
  if (solution && solutionSource === 'ai_generated' && !/AI solution/i.test(solution)) {
    solution = `**AI solution** (not from official key):\n\n${solution}`
  }

  return {
    id: String(q.id ?? `opyq-pub-${paper.id}-${index}`),
    text: String(q.text ?? '').trim(),
    options: Array.isArray(q.options) ? q.options.map((o) => String(o ?? '')) : [],
    correctIndex: q.correctIndex,
    correctIndices: q.correctIndices,
    correctInteger: q.correctInteger,
    correctNumerical: q.correctNumerical,
    ...(q.numericalTolerance != null ? { numericalTolerance: Number(q.numericalTolerance) } : {}),
    ...answerExtrasOf(q),
    ...gridFieldsForPublish(q),
    solution,
    subject: String(q.subject || 'physics'),
    chapter: String(q.chapter || 'General'),
    questionType: q.questionType || 'single',
    pyqYear: year,
    examPatternId,
    paperId,
    paperLabel,
    pyqSession: paper.session,
    pyqDate: paper.pyqDate,
    pyqShift: paper.pyqShift,
    pyqSlot: q.pyqSlot != null ? Number(q.pyqSlot) : index + 1,
    imported: true,
    officialPyq: true,
    source: `PYQ · ${officialPyqPaperSourceName(paper) || `${getOfficialPyqExamLabel(examPatternId)} ${year}`}`,
    sourceUrl: paper.sourceUrl,
    sourceLabel: paper.sourceLabel,
    answerSource,
    solutionSource,
    answerConfidence: q.answerConfidence,
    solutionConfidence: q.solutionConfidence,
    provenance: q.provenance || `${paper.sourceLabel}${paper.sourceUrl ? ` · ${paper.sourceUrl}` : ''}`,
    passageText: String(q.passageText ?? '').trim() || undefined,
    passageGroup: q.passageGroup || undefined,
    passageId: q.passageId || undefined,
    passageRole: q.passageRole || undefined,
    ...(q.parentQuestionId ? { parentQuestionId: String(q.parentQuestionId) } : {}),
    ...(q.replicaDifficultyOffset != null && q.replicaDifficultyOffset !== ''
      ? { replicaDifficultyOffset: Number(q.replicaDifficultyOffset) }
      : {}),
    ...(q.section || q.unit ? { section: String(q.section || q.unit) } : {}),
    ...(q.topic ? { topic: String(q.topic) } : {}),
    ...(q.toughnessLevel != null && q.toughnessLevel !== '' ? { toughnessLevel: q.toughnessLevel } : {}),
  }
}

/** Either-of answers and "marks to all" travel with the card to students and the bank. */
function answerExtrasOf(q) {
  const alternatives = numericalAlternativesOf(q)
  const letterSets = letterAlternativesOf(q)
  return {
    ...(alternatives.length ? { numericalAlternatives: alternatives } : {}),
    ...(letterSets.length ? { correctIndicesAlternatives: letterSets } : {}),
    ...(q?.bonusMarksToAll === true ? { bonusMarksToAll: true } : {}),
    ...(q?.zeroMarksToAll === true ? { zeroMarksToAll: true } : {}),
  }
}

/**
 * @param {OfficialPyqPendingPaper} paper
 * @param {ReturnType<typeof pendingQuestionToPyqItem>} pyq
 * @param {number} index
 */
export function pyqItemToBankQuestion(paper, pyq, index) {
  const now = Date.now()
  return {
    id: `uq-opyq-${paper.id}-${index}-${now}`,
    text: pyq.text,
    options: pyq.options,
    correctIndex: pyq.correctIndex,
    correctIndices: pyq.correctIndices,
    correctInteger: pyq.correctInteger,
    correctNumerical: pyq.correctNumerical,
    ...(pyq.numericalTolerance != null ? { numericalTolerance: pyq.numericalTolerance } : {}),
    ...answerExtrasOf(pyq),
    ...gridFieldsForPublish(pyq),
    solution: pyq.solution,
    subject: pyq.subject,
    chapter: pyq.chapter,
    questionType: pyq.questionType || 'single',
    examIds: [paper.exam],
    examPatternId: paper.exam,
    pyqYear: paper.year,
    paperId: paper.paperId,
    paperLabel: paper.paperLabel,
    pyqSession: paper.session,
    pyqDate: paper.pyqDate || pyq.pyqDate,
    pyqShift: paper.pyqShift ?? pyq.pyqShift,
    pyqSlot: pyq.pyqSlot,
    source: pyq.source,
    tags: ['PYQ', 'official', paper.exam, String(paper.year)],
    officialPyq: true,
    imported: true,
    bankSource: 'official_pyq',
    ...(pyq.parentQuestionId ? { parentQuestionId: String(pyq.parentQuestionId) } : {}),
    ...(pyq.replicaDifficultyOffset != null && pyq.replicaDifficultyOffset !== ''
      ? { replicaDifficultyOffset: Number(pyq.replicaDifficultyOffset) }
      : {}),
    ...(pyq.section ? { section: String(pyq.section) } : {}),
    ...(pyq.topic ? { topic: String(pyq.topic) } : {}),
    ...(pyq.toughnessLevel != null && pyq.toughnessLevel !== ''
      ? { toughnessLevel: pyq.toughnessLevel }
      : {}),
    sub_bank_type: 'pyq',
    answerSource: pyq.answerSource,
    solutionSource: pyq.solutionSource,
    provenance: pyq.provenance,
    bankStatus: 'draft',
    savedAt: now,
    passageText: pyq.passageText || undefined,
    passageGroup: pyq.passageGroup || undefined,
    passageId: pyq.passageId || undefined,
    passageRole: pyq.passageRole || undefined,
  }
}

/** First child keeps the passage; later children point at it. Preview still has passageText on each. */
export function linkOfficialPyqBankPassages(rows) {
  const list = Array.isArray(rows) ? rows : []
  const firstByGroup = new Map()
  return list.map((row) => {
    if (!row || typeof row !== 'object') return row
    const g = row.passageGroup
    const pt = String(row.passageText ?? '').trim()
    if (!g || !pt) {
      const { passageGroup, ...rest } = row
      return rest
    }
    if (!firstByGroup.has(g)) {
      firstByGroup.set(g, row.id)
      const { passageGroup, ...rest } = row
      return { ...rest, passageText: pt, passageRole: rest.passageRole || 'comprehension_child' }
    }
    const { passageText, passageGroup, ...rest } = row
    return {
      ...rest,
      passageId: firstByGroup.get(g),
      passageRole: rest.passageRole || 'comprehension_child',
    }
  })
}

/**
 * Mint a classified core then append exam letter + year (founder PYQ id).
 * @param {ReturnType<typeof pyqItemToBankQuestion>} row
 * @param {OfficialPyqPendingPaper} paper
 * @param {import('../data/tests').Question[]} peers
 */
export function assignOfficialPyqSaveId(row, paper, peers = []) {
  const forId = {
    ...row,
    section: row.section || row.unit || 'General',
    chapter: row.chapter || 'General',
  }
  const assigned = assignClassifiedQuestionId(forId, peers, {
    excludeIds: [String(row.id ?? '')],
  })
  const core = stripFounderIdSuffixes(assigned.id)
  return pyqId(core, paper.exam || row.examPatternId, paper.year ?? row.pyqYear)
}

/**
 * Validate a paper can be approved.
 * @param {OfficialPyqPendingPaper | null | undefined} paper
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateOfficialPyqForApprove(paper) {
  const { ok, errors } = officialPyqApproveCheck(paper)
  return { ok, errors }
}

/**
 * Heal once, judge once, publish the very cards that were judged.
 *
 * Approve & Publish used to call the validate gate and then heal the paper a
 * second time, so a 51-card paper ran the whole heal + enrich chain twice on
 * the main thread and the page froze. The healed list travels with the result
 * instead.
 *
 * @param {OfficialPyqPendingPaper | null | undefined} paper
 * @returns {{ ok: boolean, errors: string[], healed: OfficialPyqPendingQuestion[] }}
 */
function officialPyqApproveCheck(paper, preHealed) {
  /** @type {string[]} */
  const errors = []
  if (!paper) {
    errors.push('Paper not found.')
    return { ok: false, errors, healed: [] }
  }
  /** @type {OfficialPyqPendingQuestion[]} */
  let healedOut = Array.isArray(paper.questions) ? paper.questions : []
  if (paper.status !== 'pending_review') {
    errors.push(
      paper.status === 'published'
        ? OFFICIAL_PYQ_ALREADY_PUBLISHED_MESSAGE
        : paper.status === 'approved'
          ? 'This paper is already approved. Fill tags, answers, and solutions, then press Publish.'
          : 'This paper was rejected. Import again if you still want it.',
    )
  }
  if (paper.aiReplicaPaper !== true && !paper.replicaParentPaperId && !paper.adminFacts?.confirmedAt) {
    errors.push('Paper facts are not confirmed. Open “Paper facts”, check every row, and press Confirm.')
  }
  if (!Array.isArray(paper.questions) || paper.questions.length === 0) {
    errors.push('Add at least one question before approving.')
  } else {
    const ocr = String(paper.preparedText ?? '').trim() || getOfficialPyqPendingOcrText(paper.id)
    const ready = ocr && ocr !== String(paper.preparedText ?? '').trim() ? { ...paper, preparedText: ocr } : paper
    let healed = Array.isArray(preHealed) && preHealed.length
      ? preHealed
      : Array.isArray(paper.questions)
        ? paper.questions
        : []
    if (!(Array.isArray(preHealed) && preHealed.length)) {
      try {
        const live = keepApprovedOfficialPyqCards(ready, healOfficialPyqPaperQuestionsEnriched(ready))
        if (Array.isArray(live) && live.length) {
          const expectedCap = officialPyqExpectedTotal(paper)
          const stored = Array.isArray(paper.questions) ? paper.questions : []
          // Institute solutions OCR (FIITJEE etc.) re-heals into Sol. fragments and overshoots
          // the confirmed paper size — keep the curated stored cards instead.
          const liveOvershoot = expectedCap >= 40 && live.length > expectedCap + 1
          const storedFilled = stored.filter(
            (q) => !isOfficialPyqPlaceholder(q) && String(q?.text ?? q?.stem ?? '').trim(),
          ).length
          const liveFilled = live.filter(
            (q) => !isOfficialPyqPlaceholder(q) && String(q?.text ?? q?.stem ?? '').trim(),
          ).length
          const storedCloser =
            stored.length > 0 &&
            Math.abs(stored.length - expectedCap) < Math.abs(live.length - expectedCap)
          // Heal that drops a confirmed full paper (54 stored, 45 after OCR rebuild) keeps the stored cards.
          const healDroppedConfirmed =
            expectedCap >= 8 && storedFilled === expectedCap && liveFilled < storedFilled
          if ((liveOvershoot && storedCloser) || healDroppedConfirmed) {
            healed = stored
          } else {
            healed = live
          }
        }
      } catch {
        /* use stored cards */
      }
    }
    const expectedCap = officialPyqExpectedTotal(paper)
    if (expectedCap >= 40 && healed.length > expectedCap + 1) {
      healed = trimOverCountPyqQuestions(healed, expectedCap)
    }
    healed = alignQuestionsToAdminFactSlots(assignUniqueOfficialPyqNumbers(healed), paper.adminFacts, ocr)
    healed = cleanOfficialPyqQuestionList(healed, ocr)
    healedOut = healed
    if (!healed.length) {
      errors.push(
        'No usable questions left after dropping paper instructions or the printed answer key. Re-parse or re-upload.',
      )
    }
    const empty = healed.filter((q) => !String(q?.text ?? '').trim())
    const reserved = empty.filter((q) => isOfficialPyqPlaceholder(q))
    const blank = empty.filter((q) => !isOfficialPyqPlaceholder(q))
    if (reserved.length) {
      errors.push(
        `${reserved.length} reserved slot(s) are empty — fill them later on this paper. Do not Approve.`,
      )
    }
    if (blank.length) errors.push(`${blank.length} question(s) have no text.`)
    const expected = officialPyqExpectedTotal(paper)
    const filled = healed.filter((q) => !isOfficialPyqPlaceholder(q) && String(q?.text ?? '').trim()).length
    const missing = listOfficialPyqMissingSlots(healed, expected)
    if (expected > 0 && filled < expected && missing.length && !reserved.length) {
      errors.push(
        `Do not approve: ${filled} filled question(s), OCR/catalog shows ${expected}. Run Quality check again, or use “Add missing questions later” / re-upload.`,
      )
    } else if (expected > 0 && filled < expected && missing.length && reserved.length) {
      errors.push(
        `Do not approve until reserved slot(s) are filled (${filled} ready of ${expected}). Run Quality check to pull more from the institute booklet OCR, or add questions manually.`,
      )
    }
    if (expected >= 40 && filled > expected + 1) {
      errors.push(
        `Do not approve: ${filled} card(s) vs ~${expected} expected. Extra fragments are not a full paper. Re-parse stored OCR.`,
      )
    }
    errors.push(
      ...officialPyqContentReviewMessages(healed, (q, i) =>
        storedReviewIndex(paper.questions, q, i),
      ),
    )
    const junk = healed.filter((q) => {
      const t = String(q?.text ?? '').trim()
      return (
        looksLikePyqSectionInstructionStem(t) ||
        looksLikeAnswerKeyMappingBlob(t) ||
        looksLikeOfficialPyqPassageOnly(t) ||
        /--- page ---/i.test(t)
      )
    })
    if (junk.length) {
      errors.push(
        `${junk.length} row(s) look like paper instructions or the printed answer key, not a question. Do not approve.`,
      )
    }
    const matchMissingListI = healed.filter((q) => matchQuestionMissingListI(q))
    if (matchMissingListI.length) {
      errors.push(
        `Do not approve: ${matchMissingListI.length} match-the-column question(s) are missing List-I. Re-parse stored OCR or upload again.`,
      )
    }
    const matchAlignBroken = healed.filter(
      (q) => !isOfficialPyqPlaceholder(q) && matchListPaperAlignmentBroken(q, ocr),
    )
    if (matchAlignBroken.length) {
      const nums = matchAlignBroken
        .map((q) => Number(q?.pyqSlot ?? q?.questionNumber) || 0)
        .filter((n) => n > 0)
        .slice(0, 24)
      errors.push(
        `Do not approve: ${matchAlignBroken.length} match-list question(s) still have List-I row pictures out of place${
          nums.length ? ` (Go to Q ${nums.join(', ')})` : ''
        }. Run Quality check or Auto-fix, then try again.`,
      )
    }
    const missingList = officialPyqMissingListMessage(healed, (q, i) =>
      storedReviewIndex(paper.questions, q, i),
    )
    if (missingList) errors.push(missingList)
    errors.push(...paperWideQualityBlockers({ ...ready, questions: healed, preparedText: ocr || ready.preparedText }, filled))
    if (paper.exam === 'jee-advanced' && !isOtherPaper(paper)) {
      const min = pyqExtractLowCountThreshold('jee-advanced')
      const ocrExpected = expectedPyqPaperQuestionTarget(paper.exam, paper.session, paper.preparedText)
      if (filled < min) {
        errors.push(
          `Do not approve: found ${filled} question(s), need at least ${min} for a JEE Advanced paper (detected ~${ocrExpected} in OCR). Re-upload the official PDF or use Re-parse stored OCR.`,
        )
      }
    }
  }
  if (!paper.year || !paper.exam) {
    errors.push('Exam and year must be set.')
  }
  if (!String(paper.sourceLabel || '').trim()) {
    errors.push('Source label is required (e.g. Official NTA).')
  }
  return { ok: errors.length === 0, errors, healed: healedOut }
}

/**
 * Card N of T maps onto 2–90% so “question 17 of 51” reads 33%, not 19%.
 * @param {number} done 1-based card index
 * @param {number} total
 */
export function officialPyqHealProgressPercent(done, total) {
  const n = Math.max(1, Number(total) || 1)
  const i = Math.min(n, Math.max(0, Number(done) || 0))
  return Math.min(90, Math.max(2, Math.round((i / n) * 100)))
}

/**
 * Reviewed — Approve, one stage at a time. Saves the checked cards and marks the
 * paper Approved. Nothing goes to students and no final ids are made here.
 *
 * A 90-card paper needs a second or two of heal. Splitting it into stages lets
 * the async caller repaint between them, so the page shows real progress
 * instead of going white. Both the sync and async entry points drive this same
 * generator — there is only one implementation.
 *
 * @param {string} paperId
 */
function uploadRepairBlocksApproval(paperId) {
  const state = getOfficialPyqUploadRepair(paperId)?.state
  return isOfficialPyqUploadRepairActive(paperId) || state === 'queued' || state === 'running'
}

function* officialPyqApproveStages(paperId) {
  const paper = getOfficialPyqPendingPaper(paperId)
  if (uploadRepairBlocksApproval(paperId)) {
    return { ok: false, errors: ['Automatic repair is still running for this paper. Wait for it to finish before approving.'], questionCount: 0 }
  }
  yield { pct: 2, label: 'Checking and healing the paper…' }
  const ocr = paper ? getOfficialPyqPendingOcrText(paper.id) : ''
  const ready =
    paper && ocr && !String(paper.preparedText ?? '').trim()
      ? { ...paper, preparedText: ocr }
      : paper
  let preHealed
  if (ready?.aiReplicaPaper === true && Array.isArray(ready.questions) && ready.questions.length) {
    preHealed = ready.questions
  } else if (ready && Array.isArray(ready.questions) && ready.questions.length) {
    yield { pct: 2, label: 'Preparing question cards…' }
    const ctx = prepareOfficialPyqHealContext(ready)
    const source = ctx.source
    const n = ctx.cards.length || 1
    const extended = []
    for (let i = 0; i < ctx.cards.length; i += 1) {
      const pct = officialPyqHealProgressPercent(i + 1, n)
      yield {
        pct,
        label: `Checking and healing question ${i + 1} of ${ctx.cards.length}…`,
      }
      const ext = extendOfficialPyqHealCard(ctx.cards[i], source)
      extended.push(enrichMatchListsFromOcr(healUploadQuestionCard(ext, source), source))
    }
    preHealed = keepApprovedOfficialPyqCards(ready, finalizeOfficialPyqHealCards(extended, ctx, { skipGuards: true }))
  }
  const check = officialPyqApproveCheck(ready, preHealed)
  if (!check.ok || !paper) {
    return { ok: false, errors: check.errors, questionCount: 0 }
  }
  if (uploadRepairBlocksApproval(paperId)) {
    return { ok: false, errors: ['Automatic repair is still running for this paper. Wait for it to finish before approving.'], questionCount: 0 }
  }

  yield { pct: 95, label: 'Saving the approved paper…' }
  // Already healed and enriched by the gate above — these exact cards are what Publish sends later.
  const saved = updateOfficialPyqPendingPaper(paperId, {
    questions: check.healed,
    status: 'approved',
    reviewedAt: Date.now(),
    rejectReason: undefined,
    returnedFromPublished: false,
  })
  if (!saved) {
    return { ok: false, errors: ['Could not save the approved paper. Try again.'], questionCount: 0 }
  }
  return {
    ok: true,
    errors: [],
    questionCount: Array.isArray(saved.questions) ? saved.questions.length : 0,
    paperId,
    paper: saved,
  }
}

/** @template T @param {Generator<{ pct: number, label: string }, T>} stages */
function runStagesSync(stages) {
  let step = stages.next()
  while (!step.done) step = stages.next()
  return step.value
}

/**
 * @template T
 * @param {Generator<{ pct: number, label: string }, T>} stages
 * @param {{ onProgress?: (pct: number, label: string) => void, yieldFn?: () => Promise<void> }} opts
 */
async function runStagesAsync(stages, opts) {
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : () => {}
  const yieldFn = typeof opts.yieldFn === 'function' ? opts.yieldFn : () => Promise.resolve()
  let step = stages.next()
  while (!step.done) {
    onProgress(step.value.pct, step.value.label)
    await yieldFn()
    step = stages.next()
  }
  onProgress(100, 'Done')
  return step.value
}

/**
 * Reviewed — Approve. The paper becomes Approved; students do not see it yet.
 * @param {string} paperId
 */
export function approveOfficialPyqPaper(paperId) {
  return runStagesSync(officialPyqApproveStages(paperId))
}

/**
 * Same approve, with a repaint between stages so the button reports what it is
 * doing instead of freezing the page on a big paper.
 * @param {string} paperId
 * @param {{
 *   onProgress?: (pct: number, label: string) => void
 *   yieldFn?: () => Promise<void>
 * }} [opts]
 */
export async function approveOfficialPyqPaperAsync(paperId, opts = {}) {
  return runStagesAsync(officialPyqApproveStages(paperId), opts)
}

/**
 * Can this Approved paper be published? Cards are not healed again here:
 * Publish sends exactly what the Approved paper shows.
 * @param {OfficialPyqPendingPaper | null | undefined} paper
 */
export function validateOfficialPyqForPublish(paper) {
  /** @type {string[]} */
  const errors = []
  if (!paper) return { ok: false, errors: ['Paper not found.'] }
  if (paper.status === 'published') errors.push(OFFICIAL_PYQ_ALREADY_PUBLISHED_MESSAGE)
  else if (paper.status !== 'approved') {
    errors.push('Approve this paper first (Reviewed — Approve). Then press Publish.')
  }
  const sitting = officialPyqSittingKey(paper)
  const twin = loadOfficialPyqPendingPapers().find(
    (p) => p?.id !== paper.id && p?.status === 'published' && officialPyqSittingKey(p) === sitting,
  )
  if (twin) errors.push(`“${twin.paperLabel}” is already published for this sitting. Unpublish it first.`)
  const cards = Array.isArray(paper.questions) ? paper.questions : []
  if (!cards.length) errors.push('This paper has no questions.')
  const reserved = cards.filter((q) => isOfficialPyqPlaceholder(q)).length
  if (reserved) {
    errors.push(`${reserved} reserved slot(s) are still empty. Send the paper back to Pending to fill them.`)
  }
  const blank = cards.filter((q) => !isOfficialPyqPlaceholder(q) && !String(q?.text ?? '').trim()).length
  if (blank) errors.push(`${blank} question(s) have no text.`)
  if (!paper.year || !paper.exam) errors.push('Exam and year must be set.')
  if (isOtherPaper(paper)) {
    const unanswered = otherPaperUnansweredNumbers(paper)
    if (unanswered.length) {
      errors.push(
        `${unanswered.length} question(s) have no answer (Go to Q ${unanswered.slice(0, 24).join(', ')}). Fill them with Hybrid AI or set them with Edit, then Publish.`,
      )
    }
  }
  errors.push(...paperWideQualityBlockers(paper, cards.length - reserved))
  return { ok: errors.length === 0, errors }
}

const FACTS_UNKNOWN_LINE = /facts card is unknown/i
/** Soft notes that must not stop Publish once cards themselves are clean (failedGoTo empty). */
const SOFT_PUBLISH_QUALITY_LINE =
  /institute(?:'s)? options could not be matched|looks like official Q|text differs from the institute|Institute says .+ official key says|Hybrid AI got a different answer|its answer and solution were not used/i

/**
 * Turn one quality mark into an Approve / Publish error, or '' when the mark
 * is only a facts-unknown / soft note that confirmed facts already cover.
 * @param {OfficialPyqPendingPaper} paper
 * @param {{ passed?: boolean, failedGoTo?: number[], lines?: string[] } | null | undefined} quality
 */
function qualityMarkBlockMessage(paper, quality) {
  if (quality?.passed !== false) return ''
  const failed = Array.isArray(quality.failedGoTo) ? quality.failedGoTo : []
  // Confirmed facts stand in for a scan whose instructions give no section counts.
  // Soft institute / Hybrid AI notes alone must not freeze Publish when no card failed.
  const lines = (Array.isArray(quality.lines) ? quality.lines : []).filter((line) => {
    const text = String(line)
    if (paper.adminFacts?.confirmedAt && FACTS_UNKNOWN_LINE.test(text)) return false
    if (!failed.length && SOFT_PUBLISH_QUALITY_LINE.test(text)) return false
    if (!failed.length && FACTS_UNKNOWN_LINE.test(text) && paper.adminFacts?.confirmedAt) return false
    return true
  })
  if (!(failed.length || lines.length)) return ''
  const nums = failed.slice(0, 24).join(', ')
  const tip = FACTS_UNKNOWN_LINE.test(String(lines[0] || ''))
    ? ' Open “Paper facts”, check every row, and press Confirm — then Publish again.'
    : ' Fix it before continuing.'
  return `The quality check has not passed.${nums ? ` Go to Q ${nums}.` : ` ${lines[0] || ''}`}${tip}`
}

/**
 * The quality check failed (always re-run on the current cards), or the card count is not the count the admin confirmed
 * (a question lost by the split renumbers the rest, so no slot looks empty — 2025 P2 Q5).
 * A saved pass is not trusted on its own: a later edit, or a missing mark, must not let Approve through.
 * @param {OfficialPyqPendingPaper} paper
 * @param {number} filled
 */
function paperWideQualityBlockers(paper, filled) {
  const errors = []
  const saved = paper?.localQuality
  const savedCurrent = saved && saved.revision === LOCAL_QUALITY_REVISION ? saved : null
  let live = null
  try {
    const ocr = String(paper.preparedText ?? '').trim() || getOfficialPyqPendingOcrText(paper.id)
    live = localOfficialPyqQualityCheck({ ...paper, preparedText: ocr })
  } catch {
    live = null
  }
  const savedBlock = qualityMarkBlockMessage(paper, savedCurrent)
  const liveBlock = live ? qualityMarkBlockMessage(paper, live) : ''
  if (savedBlock) errors.push(savedBlock)
  else if (liveBlock) errors.push(liveBlock)
  else if (!live && !savedCurrent) {
    errors.push('The quality check has not passed. Run the quality check again. Fix it before continuing.')
  }
  const facts = paper?.adminFacts?.confirmedAt ? factsForPaper(paper) : null
  const expected = facts?.known && facts.source === 'admin' ? Number(facts.expectedQuestionCount) || 0 : 0
  if (expected && filled !== expected) {
    errors.push(`Paper facts (confirmed by you) say ${expected} questions. This paper has ${filled}. Re-parse stored OCR.`)
  }
  return errors
}

/**
 * The bank renumbers a row whose kept id no longer fits its tags. Put the
 * paper's final id back so the bank, student PYQ, and the paper agree.
 * @param {OfficialPyqPendingPaper} paper
 * @param {OfficialPyqPendingQuestion[]} finalCards
 */
function keepOfficialPyqBankIds(paper, finalCards) {
  const bank = loadQuestionBank()
  const rows = Array.isArray(bank.questions) ? bank.questions : []
  const ids = new Set(rows.map((row) => String(row?.id ?? '')))
  const wantBySlot = new Map(
    finalCards.map((q, i) => [q?.pyqSlot != null ? Number(q.pyqSlot) : i + 1, String(q.id)]),
  )
  /** @type {Map<string, string>} */
  const renames = new Map()
  for (const row of rows) {
    if (!officialPyqRowBelongsToPaper(paper, row)) continue
    const want = wantBySlot.get(Number(row.pyqSlot))
    if (!want || want === String(row.id) || ids.has(want)) continue
    renames.set(String(row.id), want)
    ids.add(want)
  }
  if (!renames.size) return 0
  const next = rows.map((row) => {
    let out = row
    const renamed = renames.get(String(row?.id ?? ''))
    if (renamed) out = { ...out, id: renamed }
    for (const field of ['passageId', 'parentQuestionId', 'similarToId', 'seedPyqId']) {
      const ref = renames.get(String(out?.[field] ?? ''))
      if (ref) out = { ...out, [field]: ref }
    }
    return out
  })
  saveQuestionBank({ ...bank, questions: next })
  return renames.size
}

/**
 * Publish, one stage at a time: final question ids, then student PYQ and the
 * Question Bank. A question that already has a final id keeps it.
 * @param {string} paperId
 * @param {{ skipBank?: boolean }} opts
 */
function* officialPyqPublishStages(paperId, opts) {
  const paper = getOfficialPyqPendingPaper(paperId)
  const check = validateOfficialPyqForPublish(paper)
  if (!check.ok || !paper) return { ok: false, errors: check.errors, pyqCount: 0, bankCount: 0 }
  if (isOtherPaper(paper)) return yield* otherPaperPublishStages(paper, opts)

  yield { pct: 5, label: 'Clearing any old student copy…' }
  try {
    removeOlderDuplicateOfficialPyqPublishes()
  } catch {
    /* this paper's own old rows are removed next */
  }
  removeOfficialPyqStudentRows(paper)

  const cards = paper.questions
  yield { pct: 20, label: `Giving ${cards.length} question(s) their final Question ID…` }
  const ctx = officialPyqFinalIdContext(paper)
  const finalCards = cards.map((card, i) => {
    const parentId = String(card?.parentQuestionId || '').trim()
    if (paper.aiReplicaPaper !== true && !parentId) {
      return { ...card, id: pickOfficialPyqFinalId(paper, card, i, ctx) }
    }
    const offset = card?.replicaDifficultyOffset ?? paper.replicaDifficultyOffset
    const probe = {
      ...card,
      parentQuestionId: parentId,
      ...(offset != null && offset !== '' && Number.isFinite(Number(offset))
        ? { replicaDifficultyOffset: Number(offset) }
        : {}),
    }
    const id = officialPyqReplicaChildId(probe, ctx.peers)
    ctx.taken.add(id)
    ctx.peers.push({ ...probe, id })
    return { ...probe, id }
  })

  yield { pct: 50, label: 'Preparing question cards…' }
  const pyqItems = finalCards.map((q, i) => pendingQuestionToPyqItem(paper, q, i))
  const bankRows = linkOfficialPyqBankPassages(
    pyqItems.map((q, i) => {
      const row = pyqItemToBankQuestion(paper, q, i)
      row.id = q.id
      const source = finalCards[i]
      const parentId = String(source?.parentQuestionId || '').trim()
      if (paper.aiReplicaPaper === true || parentId) {
        row.parentQuestionId = parentId
        row.similarToId = parentId
        row.seedPyqId = parentId
        row.similarToPyq = true
        row.aiReplicaPaper = true
        row.officialPyq = false
        row.sub_bank_type = 'similar_pyq'
        row.bankSource = 'ai_replica_paper'
        q.aiReplicaPaper = true
        q.similarToPyq = true
        q.officialPyq = false
        q.sub_bank_type = 'similar_pyq'
        q.source = String(paper.paperLabel || q.source || '')
        if (source.replicaDifficultyOffset != null) {
          row.replicaDifficultyOffset = Number(source.replicaDifficultyOffset)
          q.replicaDifficultyOffset = Number(source.replicaDifficultyOffset)
        }
        if (parentId) q.parentQuestionId = parentId
      }
      return row
    }),
  )

  yield { pct: 70, label: 'Publishing to student PYQ…' }
  addImportedPyqs(pyqItems)

  let bankCount = 0
  if (!opts.skipBank) {
    yield { pct: 85, label: 'Saving to the Question Bank…' }
    const added = addBulkUploadedQuestions(bankRows)
    bankCount = publishUploadedQuestions(added.map((row) => row.id)).length
    keepOfficialPyqBankIds(paper, finalCards)
  }

  yield { pct: 96, label: 'Saving the published paper…' }
  const saved = updateOfficialPyqPendingPaper(paperId, {
    questions: finalCards,
    allowPublishedQuestionWrite: true,
    status: 'published',
    publishedAt: Date.now(),
  })
  if (!saved || saved.status !== 'published') {
    removeOfficialPyqStudentRows(paper)
    return { ok: false, errors: ['Could not save the published paper. Nothing was published.'], pyqCount: 0, bankCount: 0 }
  }
  return {
    ok: true,
    errors: [],
    pyqCount: pyqItems.length,
    bankCount,
    questionIds: finalCards.map((q) => String(q.id)),
    paperId,
  }
}

/** @typedef {'other_institute' | 'own'} OtherPaperAudience */

/**
 * Question Bank row for a card of an uploaded other paper: named after the paper, not a PYQ.
 * @param {OfficialPyqPendingPaper} paper
 * @param {OfficialPyqPendingQuestion} card
 * @param {number} index
 * @param {OtherPaperAudience} audience
 */
function otherPaperBankRow(paper, card, index, audience) {
  const name = String(paper.paperName || paper.paperLabel || '').trim()
  const item = pendingQuestionToPyqItem(paper, card, index)
  const {
    pyqYear: _year,
    pyqSession: _session,
    pyqDate: _date,
    pyqShift: _shift,
    sub_bank_type: _subBank,
    ...row
  } = pyqItemToBankQuestion(paper, item, index)
  const base = {
    ...row,
    id: String(card.id),
    paperId: paper.paperId,
    paperLabel: name,
    paperName: name,
    officialPyq: false,
    imported: false,
  }
  if (isBookPaper(paper)) {
    const book = String(paper.bookName || name).trim()
    return {
      ...base,
      source: book,
      bookId: paper.bookId,
      bookName: book,
      bookChapter: paper.bookChapter || undefined,
      bookExercise: paper.bookExercise || undefined,
      bookPages: paper.bookPageStart ? `${paper.bookPageStart}-${paper.bookPageEnd || paper.bookPageStart}` : undefined,
      tags: ['Book', book, paper.bookChapter, paper.bookExercise, paper.bookPartKind === 'examples' ? 'Solved example' : '']
        .map((t) => String(t || '').trim())
        .filter(Boolean),
      bankSource: BOOK_PAPER_BANK_SOURCE,
      paperAudience: 'other_institute',
    }
  }
  return {
    ...base,
    source: name,
    tags: ['Uploaded paper', name, paper.exam].filter(Boolean),
    bankSource: OTHER_PAPER_BANK_SOURCE,
    paperAudience: audience,
  }
}

/**
 * Publish an uploaded other paper. Its questions go to the Question Bank and are served to
 * students one by one. `own`: the whole paper is also a test students see under Tests.
 * `other_institute`: the paper itself is never shown to students.
 * @param {OfficialPyqPendingPaper} paper
 * @param {{ audience?: OtherPaperAudience }} opts
 */
function* otherPaperPublishStages(paper, opts) {
  const book = isBookPaper(paper)
  /** A book part goes to the Question Bank only; it is never a student test. */
  const audience = book ? 'other_institute' : opts?.audience
  if (audience !== 'own' && audience !== 'other_institute') {
    return {
      ok: false,
      errors: ['Choose whether this paper is from another institute or your own, then Publish.'],
      pyqCount: 0,
      bankCount: 0,
    }
  }
  yield { pct: 5, label: 'Clearing any old copy…' }
  removeOfficialPyqStudentRows(paper)
  if (paper.publishedTestId) removeCustomTest(paper.publishedTestId)

  const cards = paper.questions
  yield { pct: 20, label: `Giving ${cards.length} question(s) their final Question ID…` }
  const ctx = officialPyqFinalIdContext(paper)
  const finalCards = cards.map((card) => ({ ...card, id: pickOtherPaperFinalId(card, ctx) }))

  yield { pct: 50, label: 'Preparing question cards…' }
  const bankRows = linkOfficialPyqBankPassages(finalCards.map((q, i) => otherPaperBankRow(paper, q, i, audience)))

  yield { pct: 70, label: 'Saving to the Question Bank…' }
  const added = addBulkUploadedQuestions(bankRows)
  const bankCount = publishUploadedQuestions(added.map((row) => row.id)).length

  let testId = ''
  if (audience === 'own') {
    yield { pct: 88, label: 'Adding the paper to students’ Tests…' }
    const byId = new Map(
      (loadQuestionBank().questions || [])
        .filter((row) => officialPyqRowBelongsToPaper(paper, row))
        .map((row) => [String(row.id), row]),
    )
    const questions = bankRows.map((row) => byId.get(String(row.id)) || row)
    const name = String(paper.paperName || paper.paperLabel || '').trim()
    const config = {
      title: name,
      description: `${name} · ${questions.length} questions`,
      examPatternId: paper.exam,
      testTypeId: 'full',
      questions,
      antiCheatShuffle: true,
      status: 'published',
      uploadedPaperId: paper.id,
    }
    testId = addCustomTest({ ...config, ...createPublishSnapshot(config, questions) }).id
  }

  yield { pct: 96, label: 'Saving the published paper…' }
  const saved = updateOfficialPyqPendingPaper(paper.id, {
    questions: finalCards,
    allowPublishedQuestionWrite: true,
    status: 'published',
    publishedAt: Date.now(),
    publishAudience: book ? undefined : audience,
    publishedTestId: testId || undefined,
  })
  if (!saved || saved.status !== 'published') {
    removeOfficialPyqStudentRows(paper)
    if (testId) removeCustomTest(testId)
    return { ok: false, errors: ['Could not save the published paper. Nothing was published.'], pyqCount: 0, bankCount: 0 }
  }
  return {
    ok: true,
    errors: [],
    pyqCount: 0,
    bankCount,
    testId,
    audience,
    questionIds: finalCards.map((q) => String(q.id)),
    paperId: paper.id,
  }
}

/**
 * Publish an Approved paper: final question ids, student PYQ, Question Bank.
 * An uploaded other paper needs `audience` and publishes as {@link otherPaperPublishStages}.
 * @param {string} paperId
 * @param {{ skipBank?: boolean, audience?: OtherPaperAudience }} [opts]
 */
export function publishOfficialPyqPaper(paperId, opts = {}) {
  return runStagesSync(officialPyqPublishStages(paperId, opts))
}

/**
 * @param {string} paperId
 * @param {{
 *   skipBank?: boolean
 *   audience?: OtherPaperAudience
 *   onProgress?: (pct: number, label: string) => void
 *   yieldFn?: () => Promise<void>
 * }} [opts]
 */
export async function publishOfficialPyqPaperAsync(paperId, opts = {}) {
  return runStagesAsync(officialPyqPublishStages(paperId, opts), opts)
}

/**
 * Reject — stay out of student PYQ and Question Bank.
 * @param {string} paperId
 * @param {string} [reason]
 */
export function rejectOfficialPyqPaper(paperId, reason = '') {
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper) {
    return { ok: false, error: 'Paper not found.' }
  }
  if (paper.status !== 'pending_review') {
    return {
      ok: false,
      error:
        paper.status === 'published'
          ? 'Already published — cannot reject from here.'
          : paper.status === 'approved'
            ? 'Already approved — send it back for review first.'
            : 'Already rejected.',
    }
  }
  const updated = updateOfficialPyqPendingPaper(paperId, {
    status: 'rejected',
    reviewedAt: Date.now(),
    rejectReason: String(reason || '').trim() || 'Rejected by reviewer',
  })
  if (!updated) {
    return { ok: false, error: 'Could not save rejection — try again or Remove from list.' }
  }
  return { ok: true }
}

/**
 * Put a rejected paper back in Pending approval. Does not invent questions.
 * Approved papers use {@link unapproveOfficialPyqPaper}; published papers
 * use {@link unpublishOfficialPyqPaper} first.
 * @param {string} paperId
 */
export function returnOfficialPyqPaperToPending(paperId) {
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper) {
    return { ok: false, error: 'Paper not found.' }
  }
  if (paper.status === 'published') {
    return {
      ok: false,
      error: 'Already published — press Unpublish first, then send it back to Pending.',
    }
  }
  if (paper.status === 'approved') {
    return {
      ok: false,
      error: 'Already approved — use Send back for review to move it to Pending.',
    }
  }
  if (paper.status === 'pending_review') {
    return { ok: true, paper }
  }
  const updated = updateOfficialPyqPendingPaper(paperId, {
    status: 'pending_review',
    reviewedAt: undefined,
    rejectReason: '',
  })
  if (!updated) {
    return { ok: false, error: 'Could not move this paper back to Pending approval.' }
  }
  return { ok: true, paper: updated }
}

function browserMaySendPublishedPaperBack() {
  if (typeof window === 'undefined') return true
  try {
    const raw = sessionStorage.getItem('testvantage-session')
    const session = raw ? JSON.parse(raw) : null
    return session?.role === 'admin'
  } catch {
    return false
  }
}

/**
 * Unpublish: published → approved. Removes this paper from student PYQ and the
 * Question Bank. The cards keep their final ids, so the next Publish reuses them.
 * @param {string} paperId
 */
export function unpublishOfficialPyqPaper(paperId) {
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper) {
    return { ok: false, error: 'Paper not found.' }
  }
  if (paper.status === 'approved') {
    return { ok: true, paper, alreadyApproved: true, pyqRemoved: 0, bankRemoved: 0 }
  }
  if (paper.status !== 'published') {
    return { ok: false, error: 'Only a published paper can be unpublished.' }
  }
  if (!browserMaySendPublishedPaperBack()) {
    return { ok: false, error: 'Only an admin can unpublish a paper.' }
  }
  const { pyqRemoved, bankRemoved } = removeOfficialPyqStudentRows(paper)
  if (paper.publishedTestId) removeCustomTest(paper.publishedTestId)
  const updated = updateOfficialPyqPendingPaper(paperId, {
    status: 'approved',
    publishedAt: undefined,
    unpublishedAt: Date.now(),
    keptPublishedIds: officialPyqKeptIdsWithCards(paper),
    ...(isOtherPaper(paper) ? { publishAudience: undefined, publishedTestId: undefined } : {}),
  })
  if (!updated) {
    return {
      ok: false,
      error: 'Removed from student stores but could not move the paper to Approved.',
      pyqRemoved,
      bankRemoved,
    }
  }
  return { ok: true, paper: updated, pyqRemoved, bankRemoved }
}

/**
 * Send back for review: approved → pending_review. Students never had this paper,
 * so nothing is removed from them. Does not invent questions. Does not re-extract.
 * @param {string} paperId
 * @param {{ preparedText?: string, notes?: string, questions?: OfficialPyqPendingQuestion[] }} [restore]
 */
export function unapproveOfficialPyqPaper(paperId, restore = {}) {
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper) {
    return { ok: false, error: 'Paper not found.' }
  }
  if (paper.status === 'pending_review') {
    return { ok: true, paper, alreadyPending: true }
  }
  if (paper.status === 'rejected') {
    return returnOfficialPyqPaperToPending(paperId)
  }
  if (paper.status === 'published') {
    return { ok: false, error: 'This paper is published. Press Unpublish first.' }
  }
  if (paper.status !== 'approved') {
    return { ok: false, error: `Cannot send back status "${paper.status}".` }
  }
  if (!browserMaySendPublishedPaperBack()) {
    return { ok: false, error: 'Only an admin can send an approved paper back for review.' }
  }

  /** @type {Partial<OfficialPyqPendingPaper>} */
  const patch = {
    status: 'pending_review',
    reviewedAt: undefined,
    rejectReason: '',
    returnedFromPublished: true,
  }
  if (typeof restore.preparedText === 'string' && restore.preparedText.trim().length >= 80) {
    patch.preparedText = restore.preparedText
  }
  if (typeof restore.notes === 'string' && restore.notes.trim()) {
    patch.notes = restore.notes
  }
  if (Array.isArray(restore.questions) && restore.questions.length) {
    patch.questions = restore.questions
  }

  const updated = updateOfficialPyqPendingPaper(paperId, patch)
  if (!updated) {
    return { ok: false, error: 'Could not move the paper to Pending.' }
  }
  return { ok: true, paper: updated }
}

/**
 * Remove a pending or rejected paper from the approval queue (not student PYQ / bank).
 * Approved and published papers cannot be removed here.
 * @param {string} paperId
 */
export function dismissOfficialPyqPaper(paperId) {
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper) {
    return { ok: false, error: 'Paper not found.' }
  }
  if (paper.status === 'published') {
    return {
      ok: false,
      error: 'Already published — it stays in student PYQ. Remove from PYQ Bank if needed.',
    }
  }
  if (paper.status === 'approved') {
    return { ok: false, error: 'Already approved — send it back for review before removing it.' }
  }
  const removed = removeOfficialPyqPendingPaper(paperId)
  if (!removed) {
    return { ok: false, error: 'Could not remove this paper — refresh and try again.' }
  }
  return { ok: true, paperLabel: paper.paperLabel }
}

/**
 * Remove every queue row for the same sitting (duplicate imports).
 * @param {Partial<import('./officialPyqPendingStore.js').OfficialPyqPendingPaper>} match
 */
export function dismissOfficialPyqSitting(match) {
  const result = removeOfficialPyqPendingSitting(match)
  if (!result.ok) {
    return { ok: false, error: result.error || 'Could not remove this sitting.' }
  }
  return { ok: true, removed: result.removed }
}

/**
 * Human-readable status for UI.
 * @param {string} status
 */
export function officialPyqStatusLabel(status) {
  switch (status) {
    case 'pending_review':
      return 'Pending approval'
    case 'approved':
      return 'Approved'
    case 'published':
      return 'Published'
    case 'rejected':
      return 'Rejected'
    default:
      return String(status || 'Unknown')
  }
}

export function officialPyqStemLooksMissingFigure(text) {
  const t = String(text ?? '')
  if (hasMathpixMedia(t)) return false
  return /\b(?:as shown in the figure|shown in (?:the )?figure|given below)\b/i.test(t)
}

/**
 * Short provenance line for a pending question.
 * @param {OfficialPyqPendingQuestion} q
 */
export function officialPyqQuestionProvenanceLabel(q) {
  if (officialPyqStemLooksMissingFigure(q?.text) && !String(q?.questionImage ?? '').trim()) {
    return 'Answer: Needs check · missing figure'
  }
  const ans = answerSourceBadgeLabel(/** @type {any} */ (q.answerSource))
  const sol = q.solutionSource ? answerSourceBadgeLabel(/** @type {any} */ (q.solutionSource)) : null
  if (sol && sol !== ans) return `Answer: ${ans} · Solution: ${sol}`
  return `Answer: ${ans}`
}

/**
 * Import normalised question list into a new pending paper (does not publish).
 * @param {{
 *   exam: 'jee-main' | 'jee-advanced' | 'neet'
 *   year: number
 *   session?: string
 *   paperLabel?: string
 *   paperId?: string
 *   sourceUrl?: string
 *   sourceLabel?: string
 *   sourceSlotId?: string
 *   notes?: string
 *   questions: OfficialPyqPendingQuestion[]
 * }} input
 */
export function importQuestionsToOfficialPyqPending(input) {
  const questions = (input.questions ?? []).filter((q) => String(q?.text ?? '').trim())
  if (!questions.length) {
    throw new Error('No questions found to import. Check the file or paste again.')
  }
  const ocr = String(input.preparedText || '')
  const uploadConfirmed = Math.floor(
    Number(input.uploadConfirmedExpected ?? input.expectedQuestionCount) || 0,
  )
  const confirmed = uploadConfirmed >= 8 ? uploadConfirmed : 0
  const expected =
    confirmed ||
    (ocr.length >= 80
      ? expectedPyqPaperQuestionTarget(input.exam, input.session, ocr, confirmed)
      : questions.length >= 40
        ? expectedPyqPaperQuestionTarget(input.exam, input.session, '', confirmed)
        : undefined)
  const saved = addOfficialPyqPendingPaper({
    ...(isOtherPaper(input)
      ? { paperKind: isBookPaper(input) ? 'book' : 'other', paperName: input.paperName, ...bookPaperFields(input) }
      : {}),
    exam: input.exam,
    year: input.year,
    session: input.session,
    pyqDate: input.pyqDate,
    pyqShift: input.pyqShift,
    paperLabel: input.paperLabel,
    paperId: input.paperId,
    sourceUrl: input.sourceUrl,
    sourceLabel: input.sourceLabel || 'Official source (uploaded PDF)',
    sourceSlotId: input.sourceSlotId,
    notes: input.notes,
    preparedText: input.preparedText,
    expectedQuestionCount: expected,
    ...(confirmed ? { uploadConfirmedExpected: confirmed } : {}),
    questions: questions.map((q, i) => ({
      ...q,
      provenance:
        q.provenance ||
        `${input.sourceLabel || 'Official source'}${input.sourceUrl ? ` · ${input.sourceUrl}` : ''}`,
      pyqSlot: q.pyqSlot ?? i + 1,
    })),
    status: 'pending_review',
  })
  try {
    let initialCheck = null
    try {
      initialCheck = officialPyqInitialUploadCheck({
        ...saved,
        questions: input.questions.filter((q) => String(q?.text ?? '').trim()),
        preparedText: input.preparedText || saved.preparedText,
      })
    } catch {
      /* the count and later checks are still recorded */
    }
    recordPipelineUpload(saved, {
      questions: input.questions,
      notes: input.notes ?? saved.notes,
      check: initialCheck,
    })
  } catch {
    /* logging must never stop an upload */
  }
  try {
    return persistOfficialPyqQualityRun(saved) || saved
  } catch {
    return saved
  }
}

/**
 * Write merged/healed questions back to the pending paper (53 fragment cards → 51).
 * Preview-only heal used to leave the stored count at 53.
 * @param {OfficialPyqPendingPaper | null | undefined} paper
 */
export function persistHealedOfficialPyqPaper(paper) {
  const result = healAndPersistOfficialPyqPaper(paper)
  return {
    ok: result.ok,
    changed: result.changed,
    count: result.count,
    previousCount: result.previousCount,
  }
}

/** Re-export for UI — instant Mathpix heal/split without Gemini. */
export { reExtractOfficialPyqPendingPaperLocal }

/**
 * Re-parse stored OCR from pending paper notes (fixes partial Gemini / SECTION garbage).
 * Pass extractOverride.questions when Gemini already structured the stored text.
 * @param {OfficialPyqPendingPaper | null | undefined} paper
 * @param {{ engine?: string, text?: string, questions?: unknown[] }} [extractOverride]
 */
export function reExtractOfficialPyqPendingPaper(paper, extractOverride) {
  if (!paper) {
    return { ok: false, error: 'Paper not found.', questions: [], count: 0 }
  }
  if (officialPyqQuestionsArePublishedLocked(paper)) {
    return {
      ok: false,
      error: officialPyqWordingLockedMessage(paper),
      questions: paper.questions ?? [],
      count: paper.questions?.length ?? 0,
      previousCount: paper.questions?.length ?? 0,
    }
  }
  // The Gemini re-parse passes text already cleaned of its answer boxes; the stored copy still has them.
  const printedAnswerKey = readPrintedAnswerKey(
    [extractOverride?.text, paper.preparedText, extractPreparedTextFromPaperNotes(paper.notes)].join('\n'),
  )
  const endSection =
    [extractOverride?.text, paper.preparedText, extractPreparedTextFromPaperNotes(paper.notes)]
      .map(storedEndAnswerSectionText)
      .find(Boolean) || ''
  const preparedText =
    sanitizeMathpixOcrText(extractOverride?.text || officialPyqStoredOcrText(paper)) +
    formatStoredPrintedAnswerKey(printedAnswerKey) +
    endSection
  if (!preparedText || preparedText.length < 80) {
    return {
      ok: false,
      error: 'No stored OCR text on this paper — upload the PDF again.',
      questions: [],
      count: 0,
    }
  }
  const existingQuestionCount = Array.isArray(paper.questions) ? paper.questions.length : 0
  const built = questionsFromOfficialPyqExtract(
    {
      engine: extractOverride?.engine || 'builtin',
      text: preparedText,
      questions: Array.isArray(extractOverride?.questions) ? extractOverride.questions : [],
    },
    {
      exam: paper.exam,
      year: paper.year,
      session: paper.session,
      pyqDate: paper.pyqDate,
      pyqShift: paper.pyqShift,
      paperLabel: paper.paperLabel,
      sourceLabel: paper.sourceLabel,
    },
    { existingQuestionCount, printedAnswerKey },
  )
  let questions = (built.questions ?? []).map((q, i) => ({
    ...q,
    answerSource: q.answerSource || (q.correctIndex != null ? 'from_paper' : 'unknown'),
    solutionSource: q.solutionSource || (q.solution ? 'unknown' : undefined),
    provenance:
      q.provenance ||
      `${paper.sourceLabel}${paper.sourceUrl ? ` · ${paper.sourceUrl}` : ''}`,
    pyqSlot: q.pyqSlot ?? i + 1,
  }))
  const minKeep =
    paper.exam === 'jee-advanced' ? 40 : pyqExtractLowCountThreshold(paper.exam)
  if (questions.length < minKeep && existingQuestionCount >= minKeep) {
    const healedOnly = healOfficialPyqPaperQuestionsEnriched(paper)
    if (healedOnly.length >= minKeep && healedOnly.length <= existingQuestionCount) {
      questions = healedOnly.map((q, i) => ({
        ...q,
        answerSource: q.answerSource || (q.correctIndex != null ? 'from_paper' : 'unknown'),
        solutionSource: q.solutionSource || (q.solution ? 'unknown' : undefined),
        provenance:
          q.provenance ||
          `${paper.sourceLabel}${paper.sourceUrl ? ` · ${paper.sourceUrl}` : ''}`,
        pyqSlot: q.pyqSlot ?? i + 1,
      }))
    } else {
      return {
        ok: false,
        error: `Re-parse found only ${questions.length} question(s); keeping the existing ${existingQuestionCount} cards. Re-upload the official PDF if the stored OCR is incomplete.`,
        questions: paper.questions,
        count: existingQuestionCount,
        previousCount: existingQuestionCount,
      }
    }
  }
  if (!questions.length) {
    return {
      ok: false,
      error: built.rejected?.[0]
        ? `Re-parse rejected: ${built.rejected[0]}`
        : 'Re-parse found no questions in stored OCR.',
      questions: [],
      count: 0,
    }
  }
  const updated = updateOfficialPyqPendingPaper(paper.id, {
    questions,
    preparedText: preparedText,
  })
  if (!updated) {
    return { ok: false, error: 'Could not save re-parsed questions.', questions: [], count: 0 }
  }
  const summaryLine = built.summary ? formatOfficialPyqExtractSummary(built.summary) : ''
  if (summaryLine) {
    const importLine = String(paper.notes ?? '').match(/^Imported from [^\n]+/im)?.[0] ?? ''
    const fileName = importLine?.replace(/^Imported from\s+/i, '') || ''
    const notes = formatOfficialPyqStoredNotes({
      fileName,
      summaryLine,
      pdfText: paper.notes,
      visionText: preparedText,
    })
    updateOfficialPyqPendingPaper(paper.id, { notes, preparedText })
  }
  const saved = getOfficialPyqPendingPaper(paper.id)
  persistHealedOfficialPyqPaper(saved)
  const finalPaper = getOfficialPyqPendingPaper(paper.id)
  const finalQs = finalPaper?.questions ?? questions
  return {
    ok: true,
    questions: finalQs,
    count: finalQs.length,
    source: built.source,
    summary: built.summary,
    previousCount: paper.questions?.length ?? 0,
  }
}

/**
 * Re-parse: Gemini splits stored Mathpix text (no second Mathpix bill), then backup splitter.
 * Heals the existing pending row in place.
 * @param {OfficialPyqPendingPaper | null | undefined} paper
 * @param {{ signal?: AbortSignal, timeoutMs?: number, onProgress?: (pct: number, label: string) => void }} [io]
 */
export async function reExtractOfficialPyqPendingPaperWithGemini(paper, io = {}) {
  if (!paper) {
    return { ok: false, error: 'Paper not found.', questions: [], count: 0 }
  }
  const preparedText = officialPyqStoredOcrTextLocal(paper) || officialPyqStoredOcrText(paper)
  if (!preparedText || preparedText.length < 80) {
    return {
      ok: false,
      error: 'No stored OCR text on this paper — upload the PDF again.',
      questions: [],
      count: 0,
    }
  }
  const progress = io.onProgress || (() => {})
  const geminiBudget = Math.max(12_000, Number(io.timeoutMs) || GEMINI_REPARSE_TIMEOUT_MS)
  const paperMeta = {
    exam: paper.exam,
    year: paper.year,
    session: paper.session,
    paperLabel: paper.paperLabel,
  }
  const { localMathpixSplitGoodEnough } = await import('./pyqGeminiExtract.js')
  const { paperItemsFromMathpixOcr } = await import('./mathpixQuestionSplit.js')
  const localCanonical = paperItemsFromMathpixOcr(preparedText, { paperMeta })
  const healedLocal = healOfficialPyqPaperQuestionsEnriched({
    ...paper,
    questions: localCanonical,
    preparedText,
  })
  if (localMathpixSplitGoodEnough(healedLocal, preparedText, paper)) {
    progress(84, 'Healing question cards…')
    const result = reExtractOfficialPyqPendingPaper(paper, {
      engine: 'mathpix',
      text: preparedText,
      questions: [],
    })
    if (!result.ok) {
      progress(100, 'Done (local Mathpix)')
      return { ...result, geminiNote: '', usedGemini: false, apiDown: false }
    }
    progress(100, 'Done (local Mathpix)')
    const finalPaper = getOfficialPyqPendingPaper(paper.id)
    const finalCount = finalPaper?.questions?.length ?? result.count
    return {
      ...result,
      count: finalCount,
      questions: finalPaper?.questions ?? result.questions,
      geminiNote: `Local Mathpix split found ${result.count} clean question(s). Tags, answers, and solutions are filled after you approve.`,
      usedGemini: false,
      apiDown: false,
    }
  }
  let geminiQuestions = []
  let geminiNote = ''
  let apiDown = false
  progress(18, 'Checking Gemini on port 3001…')
  try {
    const { structureOcrWithGeminiClient } = await import('./mathpixGeminiPipeline.js')
    progress(28, 'Gemini splitting stored OCR…')
    const structured = await structureOcrWithGeminiClient({
      text: preparedText,
      format: 'latex',
      officialPyq: true,
      paperMeta: {
        exam: paper.exam,
        year: paper.year,
        session: paper.session,
        paperLabel: paper.paperLabel,
      },
      signal: io.signal,
      timeoutMs: geminiBudget,
    })
    geminiQuestions = Array.isArray(structured.questions) ? structured.questions : []
    progress(72, 'Saving re-parsed questions…')
  } catch (err) {
    const code = err && typeof err === 'object' ? err.code : undefined
    const msg = err instanceof Error ? err.message : 'Gemini unavailable; used local Mathpix split.'
    if (
      code === 'VISION_NOT_CONFIGURED' ||
      code === 'VISION_STATUS_TIMEOUT' ||
      /port 3001|API server|GEMINI_API_KEY|not reachable/i.test(msg)
    ) {
      apiDown = true
      geminiNote = `${REPARSE_API_DOWN_HINT} Using local Mathpix split meanwhile.`
    } else if (code === 'GEMINI_STRUCTURE_TIMEOUT' || code === 'STEP_TIMEOUT') {
      geminiNote = `Gemini timed out after ${Math.round(geminiBudget / 1000)}s. Using local Mathpix split. ${REPARSE_API_DOWN_HINT}`
    } else {
      geminiNote = `${msg} Using local Mathpix split.`
    }
  }
  await Promise.resolve()
  progress(84, 'Healing question cards…')
  const result = reExtractOfficialPyqPendingPaper(paper, {
    engine: 'mathpix',
    text: preparedText,
    questions: geminiQuestions,
  })
  progress(100, 'Done')
  if (!result.ok) {
    return { ...result, geminiNote, apiDown }
  }
  return {
    ...result,
    geminiNote,
    usedGemini: geminiQuestions.length > 0,
    apiDown,
  }
}

/**
 * Re-parse with an overall deadline so a hung API cannot freeze the page silently.
 * @param {OfficialPyqPendingPaper | null | undefined} paper
 * @param {{ signal?: AbortSignal, timeoutMs?: number, onProgress?: (pct: number, label: string) => void }} [io]
 */
export async function reExtractOfficialPyqPendingPaperWithGeminiTimed(paper, io = {}) {
  const overallMs =
    Number(io.overallTimeoutMs) > 0 ? Number(io.overallTimeoutMs) : 120_000
  const work = reExtractOfficialPyqPendingPaperWithGemini(paper, io)
  return raceStepTimeout(
    work,
    overallMs,
    `Re-parse timed out after ${Math.round(overallMs / 1000)} seconds. ${REPARSE_API_DOWN_HINT}`,
    'REPARSE_OVERALL_TIMEOUT',
  )
}
