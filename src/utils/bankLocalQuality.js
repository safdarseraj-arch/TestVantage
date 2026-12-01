/**
 * Question Bank quality check — same local AI pass + auto-fix as Official PYQ.
 * Runs on OCR / Word / Mathpix drafts. Does not publish.
 */
import {
  LOCAL_QUALITY_REVISION,
  localOfficialPyqQualityCheck,
  localQualityListMark,
  repairOfficialPyqUntilQuality,
} from './officialPyqLocalQuality.js'
import { loadUploadedQuestions, updateUploadedQuestion } from './questionBank.js'
import { effectiveBankStatus } from './questionUploadFilter.js'

export { LOCAL_QUALITY_REVISION, localQualityListMark }

/** Engines that read a page/image — must pass Quality check before Publish. */
const OCR_ENGINES = new Set(['mathpix', 'word', 'cloud-vision', 'pix2text', 'pptx', 'builtin', 'hybrid-ocr-latex'])

/**
 * @param {any} q
 */
export function questionNeedsUploadQualityCheck(q) {
  if (!q || effectiveBankStatus(q) === 'published') return false
  const engine = String(q.ocrEngine || q.engine || '').trim().toLowerCase()
  if (OCR_ENGINES.has(engine)) return true
  const raw = String(q.extractedRaw ?? q.preparedText ?? q.ocrText ?? q.rawOcr ?? '').trim()
  return raw.length >= 40
}

/**
 * @param {any} q
 */
export function questionUploadQualityIsCurrent(q) {
  const quality = q?.localQuality
  return Boolean(quality && quality.revision === LOCAL_QUALITY_REVISION && typeof quality.passed === 'boolean')
}

/**
 * @param {any} q
 */
export function questionUploadQualityPassed(q) {
  return questionUploadQualityIsCurrent(q) && q.localQuality?.passed === true
}

/**
 * Publish blocker line (empty when OK / not required).
 * @param {any} q
 */
export function questionUploadQualityBlocker(q) {
  if (!questionNeedsUploadQualityCheck(q)) return ''
  if (!questionUploadQualityIsCurrent(q)) {
    return 'Quality check by local AI has not passed. Press “Run quality check and fix” on Draft questions.'
  }
  if (q.localQuality?.passed === false) {
    const nums = Array.isArray(q.localQuality.failedGoTo) ? q.localQuality.failedGoTo.slice(0, 12).join(', ') : ''
    return `Quality checked by local AI — not passed.${nums ? ` Go to Q ${nums}.` : ''} Fix before Publish.`
  }
  return ''
}

/**
 * @param {any[]} questions
 */
function sharedOcrText(questions) {
  const list = Array.isArray(questions) ? questions : []
  for (const q of list) {
    const raw = String(q?.extractedRaw ?? q?.preparedText ?? q?.ocrText ?? q?.rawOcr ?? '').trim()
    if (raw.length >= 40) return raw
  }
  return list.map((q) => String(q?.text ?? q?.stem ?? '').trim()).filter(Boolean).join('\n\n')
}

/**
 * Run the Official PYQ local check + auto-fix on a list of cards (in memory).
 * @param {any[]} questions
 * @param {string} [preparedText]
 */
export function runBankLocalQualityFix(questions, preparedText) {
  const list = (Array.isArray(questions) ? questions : []).filter(Boolean).map((q) => ({ ...q }))
  if (!list.length) {
    return {
      questions: [],
      quality: {
        passed: true,
        failedGoTo: [],
        revision: LOCAL_QUALITY_REVISION,
        checkedAt: Date.now(),
        by: 'local',
        questionCount: 0,
        sameCheck: 'bank-v1',
      },
      questionsChanged: false,
    }
  }
  const ocr = String(preparedText ?? sharedOcrText(list)).trim()
  const paper = {
    id: 'bank-quality',
    status: 'pending_review',
    questions: list,
    preparedText: ocr,
  }
  let repaired
  try {
    repaired = repairOfficialPyqUntilQuality(paper)
  } catch {
    const quality = {
      passed: false,
      failedGoTo: list.map((_, i) => i + 1),
      revision: LOCAL_QUALITY_REVISION,
      checkedAt: Date.now(),
      by: 'local',
      questionCount: list.length,
      sameCheck: 'bank-v1',
    }
    return {
      questions: list.map((q) => ({ ...q, localQuality: quality, extractedRaw: q.extractedRaw || ocr })),
      quality,
      questionsChanged: false,
    }
  }
  const nextQs = Array.isArray(repaired.paper?.questions) ? repaired.paper.questions : list
  const quality = repaired.quality || localOfficialPyqQualityCheck({ ...paper, questions: nextQs, preparedText: ocr })
  const failedSet = new Set(Array.isArray(quality.failedGoTo) ? quality.failedGoTo.map(Number) : [])
  const stamped = nextQs.map((q, i) => {
    const goTo = i + 1
    const cardFailed = failedSet.has(goTo)
    return {
      ...q,
      extractedRaw: q.extractedRaw || ocr,
      preparedText: q.preparedText || ocr,
      localQuality: {
        ...quality,
        passed: quality.passed === true ? true : !cardFailed,
        failedGoTo: cardFailed ? [goTo] : [],
        paperFailedGoTo: quality.failedGoTo,
        sameCheck: 'bank-v1',
      },
    }
  })
  return {
    questions: stamped,
    quality,
    questionsChanged: Boolean(repaired.questionsChanged),
    autoFixedGoTo: Array.isArray(repaired.autoFixedGoTo) ? repaired.autoFixedGoTo : [],
    initiallyFailedGoTo: Array.isArray(repaired.initiallyFailedGoTo) ? repaired.initiallyFailedGoTo : [],
  }
}

/**
 * Run quality check + fix on Draft questions in the bank and save.
 * @param {{ ids?: string[], onlyNeeding?: boolean }} [opts]
 */
export function persistBankDraftsQualityRun(opts = {}) {
  const bank = loadUploadedQuestions()
  const idSet = Array.isArray(opts.ids) && opts.ids.length ? new Set(opts.ids.map(String)) : null
  const drafts = bank.filter((q) => {
    if (effectiveBankStatus(q) !== 'draft') return false
    if (idSet && !idSet.has(String(q.id))) return false
    if (opts.onlyNeeding === false) return true
    return questionNeedsUploadQualityCheck(q)
  })
  if (!drafts.length) {
    return { checked: 0, passed: 0, failed: 0, changed: 0, quality: null }
  }

  // Group by shared OCR blob so one PDF upload is checked as one paper.
  /** @type {Map<string, any[]>} */
  const groups = new Map()
  for (const q of drafts) {
    const key =
      String(q.uploadBatchId || q.paperName || q.paperLabel || q.source || '').trim() ||
      String(q.extractedRaw || q.preparedText || q.id || '').slice(0, 120) ||
      String(q.id)
    const list = groups.get(key) || []
    list.push(q)
    groups.set(key, list)
  }

  let checked = 0
  let passed = 0
  let failed = 0
  let changed = 0
  /** @type {any} */
  let lastQuality = null
  /** @type {{ questionId: string, quality: any, previousFailedGoTo: number[], previousLines: string[], autoFixedGoTo: number[] }[]} */
  const errorSyncJobs = []

  for (const group of groups.values()) {
    const ocr = sharedOcrText(group)
    const previousFailedGoTo = [
      ...new Set(
        group.flatMap((q) =>
          Array.isArray(q?.localQuality?.failedGoTo)
            ? q.localQuality.failedGoTo.map(Number).filter((n) => n > 0)
            : Array.isArray(q?.localQuality?.paperFailedGoTo)
              ? q.localQuality.paperFailedGoTo.map(Number).filter((n) => n > 0)
              : [],
        ),
      ),
    ]
    const previousLines = [
      ...new Set(
        group.flatMap((q) => (Array.isArray(q?.localQuality?.lines) ? q.localQuality.lines.filter(Boolean) : [])),
      ),
    ]
    const result = runBankLocalQualityFix(group, ocr)
    lastQuality = result.quality
    const autoFixedGoTo = Array.isArray(result.autoFixedGoTo) ? result.autoFixedGoTo : []
    checked += result.questions.length
    if (result.quality?.passed) passed += result.questions.length
    else failed += Array.isArray(result.quality?.failedGoTo) ? result.quality.failedGoTo.length : result.questions.length

    result.questions.forEach((next, i) => {
      const prev = group[i]
      if (!prev?.id) return
      const updates = {
        text: next.text,
        stem: next.stem,
        options: next.options,
        passageText: next.passageText,
        solution: next.solution,
        correctIndex: next.correctIndex,
        correctIndices: next.correctIndices,
        correctInteger: next.correctInteger,
        localQuality: next.localQuality,
        extractedRaw: next.extractedRaw || prev.extractedRaw || ocr,
        preparedText: next.preparedText || prev.preparedText || ocr,
      }
      const before = JSON.stringify({
        text: prev.text,
        options: prev.options,
        solution: prev.solution,
        localQuality: prev.localQuality,
      })
      const after = JSON.stringify({
        text: updates.text,
        options: updates.options,
        solution: updates.solution,
        localQuality: updates.localQuality,
      })
      if (before !== after) {
        updateUploadedQuestion(prev.id, updates, { skipHistory: true, silent: true })
        changed += 1
      } else if (!questionUploadQualityIsCurrent(prev)) {
        updateUploadedQuestion(prev.id, { localQuality: next.localQuality }, { skipHistory: true, silent: true })
        changed += 1
      }
      errorSyncJobs.push({
        questionId: String(prev.id),
        quality: next.localQuality || result.quality,
        previousFailedGoTo,
        previousLines,
        autoFixedGoTo,
      })
    })
  }

  if (errorSyncJobs.length) {
    try {
      void import('./appErrorLog.js')
        .then((m) => {
          for (const job of errorSyncJobs) {
            m.syncQualityCheckAppErrors({
              questionId: job.questionId,
              quality: job.quality,
              previousFailedGoTo: job.previousFailedGoTo,
              previousLines: job.previousLines,
              autoFixedGoTo: job.autoFixedGoTo,
              source: 'bank_drafts',
            })
          }
        })
        .catch(() => {})
    } catch {
      /* never block bank quality */
    }
  }

  return { checked, passed, failed, changed, quality: lastQuality }
}

/**
 * Apply quality fix to in-memory cards before first save (Convert / Mathpix pipeline).
 * @param {any[]} questions
 * @param {string} [preparedText]
 */
export function stampBankQuestionsWithQuality(questions, preparedText) {
  const result = runBankLocalQualityFix(questions, preparedText)
  return result.questions
}
