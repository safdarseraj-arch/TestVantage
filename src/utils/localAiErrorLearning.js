/**
 * Adaptive Local AI memory: learn from the whole upload → quality → Compare → Error log loop
 * (successes, failures, auto-repairs, human/pipeline resolutions) so suggestions improve over time.
 * Never throws into callers.
 */

export const LOCAL_AI_LEARNING_LS_KEY = 'tv-local-ai-error-learning'
export const LOCAL_AI_LEARNING_EVENT = 'tv-local-ai-error-learning'
const MAX_LESSONS = 160

/**
 * @typedef {{
 *   knownErrorId: string
 *   title?: string
 *   cause?: string
 *   bestFix: string
 *   autoWins: number
 *   manualWins: number
 *   reopenCount: number
 *   confidence: number
 *   preferAuto: boolean
 *   lastLearnedAt: string
 *   samples?: number
 *   sources?: string[]
 * }} LocalAiLesson
 */

/** @type {LocalAiLesson[] | null} */
let cache = null

function emit() {
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(LOCAL_AI_LEARNING_EVENT))
    }
  } catch {
    /* ignore */
  }
}

/** @returns {LocalAiLesson[]} */
function readAll() {
  if (cache) return cache
  if (typeof localStorage === 'undefined') {
    cache = []
    return cache
  }
  try {
    const raw = localStorage.getItem(LOCAL_AI_LEARNING_LS_KEY)
    const parsed = raw ? JSON.parse(raw) : null
    const list = Array.isArray(parsed?.lessons) ? parsed.lessons : Array.isArray(parsed) ? parsed : []
    cache = list.map(normalizeLesson).filter(Boolean)
  } catch {
    cache = []
  }
  return cache
}

/** @param {LocalAiLesson[]} list */
function writeAll(list) {
  cache = list.slice(0, MAX_LESSONS)
  if (typeof localStorage === 'undefined') {
    emit()
    return
  }
  try {
    localStorage.setItem(
      LOCAL_AI_LEARNING_LS_KEY,
      JSON.stringify({
        updatedAt: Date.now(),
        lessons: cache,
      }),
    )
  } catch {
    /* quota */
  }
  emit()
}

/** @param {any} row @returns {LocalAiLesson | null} */
function normalizeLesson(row) {
  try {
    if (!row || typeof row !== 'object') return null
    const knownErrorId = String(row.knownErrorId ?? '').trim().slice(0, 120)
    const bestFix = String(row.bestFix ?? '').trim().slice(0, 400)
    if (!knownErrorId || !bestFix) return null
    const autoWins = Math.max(0, Number(row.autoWins) || 0)
    const manualWins = Math.max(0, Number(row.manualWins) || 0)
    const reopenCount = Math.max(0, Number(row.reopenCount) || 0)
    const samples = Math.max(1, Number(row.samples) || autoWins + manualWins || 1)
    const confidence = clampConfidence(
      row.confidence != null
        ? Number(row.confidence)
        : computeConfidence({ autoWins, manualWins, reopenCount, samples }),
    )
    const sources = Array.isArray(row.sources)
      ? [...new Set(row.sources.map((s) => String(s).trim()).filter(Boolean))].slice(0, 12)
      : []
    return {
      knownErrorId,
      title: row.title != null ? String(row.title).slice(0, 160) : undefined,
      cause: row.cause != null ? String(row.cause).slice(0, 400) : undefined,
      bestFix,
      autoWins,
      manualWins,
      reopenCount,
      confidence,
      preferAuto: row.preferAuto === true || (autoWins >= manualWins && autoWins > 0),
      lastLearnedAt: String(row.lastLearnedAt || new Date().toISOString()),
      samples,
      sources,
    }
  } catch {
    return null
  }
}

function clampConfidence(n) {
  if (!Number.isFinite(n)) return 0.2
  return Math.max(0.05, Math.min(0.98, n))
}

/**
 * @param {{ autoWins: number, manualWins: number, reopenCount: number, samples: number }} s
 */
function computeConfidence(s) {
  const wins = s.autoWins + s.manualWins
  if (wins <= 0) return 0.15
  const successRate = wins / Math.max(1, wins + s.reopenCount)
  const volumeBoost = Math.min(0.25, Math.log10(wins + 1) * 0.12)
  const autoBoost = s.autoWins > s.manualWins ? 0.08 : 0
  return clampConfidence(0.35 * successRate + 0.4 + volumeBoost + autoBoost - Math.min(0.3, s.reopenCount * 0.05))
}

/**
 * @param {string} knownErrorId
 */
export function getLocalAiLesson(knownErrorId) {
  try {
    const key = String(knownErrorId ?? '').trim()
    if (!key) return null
    return readAll().find((l) => l.knownErrorId === key) || null
  } catch {
    return null
  }
}

/** @returns {LocalAiLesson[]} */
export function listLocalAiLessons() {
  try {
    return [...readAll()].sort((a, b) => b.confidence - a.confidence || b.samples - a.samples)
  } catch {
    return []
  }
}

/**
 * Adaptive suggestion for a cause / message (Local AI memory).
 * @param {{ knownErrorId?: string, message?: string, cause?: string }} parts
 * @returns {{
 *   knownErrorId?: string
 *   bestFix?: string
 *   confidence: number
 *   preferAuto: boolean
 *   learned: boolean
 *   summary?: string
 * } | null}
 */
export function getAdaptiveRepairSuggestion(parts = {}) {
  try {
    const id = String(parts.knownErrorId ?? '').trim()
    let lesson = id ? getLocalAiLesson(id) : null
    if (!lesson) {
      const hay = `${parts.cause || ''} ${parts.message || ''}`.toLowerCase()
      lesson =
        listLocalAiLessons().find(
          (l) =>
            (l.cause && hay.includes(String(l.cause).toLowerCase().slice(0, 40))) ||
            (l.title && hay.includes(String(l.title).toLowerCase().slice(0, 24))) ||
            hay.includes(l.knownErrorId.replace(/-/g, ' ')),
        ) || null
    }
    if (!lesson) return null
    return {
      knownErrorId: lesson.knownErrorId,
      bestFix: lesson.bestFix,
      confidence: lesson.confidence,
      preferAuto: lesson.preferAuto,
      learned: true,
      summary: lesson.preferAuto
        ? `Local AI learned: prefer auto-repair (${Math.round(lesson.confidence * 100)}% confidence, ${lesson.autoWins} auto wins).`
        : `Local AI learned fix (${Math.round(lesson.confidence * 100)}% confidence): ${lesson.bestFix}`,
    }
  } catch {
    return null
  }
}

/**
 * Record a successful or failed outcome so Local AI adapts.
 * @param {{
 *   knownErrorId?: string
 *   title?: string
 *   cause?: string
 *   fixNote?: string
 *   suggestedFix?: string
 *   status?: string
 *   auto?: boolean
 *   reopened?: boolean
 *   source?: string
 * }} outcome
 * @returns {LocalAiLesson | null}
 */
export function learnFromErrorOutcome(outcome = {}) {
  try {
    const knownErrorId = String(outcome.knownErrorId ?? '').trim().slice(0, 120)
    if (!knownErrorId) return null
    const fix =
      String(outcome.fixNote || outcome.suggestedFix || '').trim().slice(0, 400) ||
      (outcome.auto ? 'Auto-repair on quality check' : '')
    if (!fix && !outcome.reopened) return null

    const list = readAll().slice()
    const idx = list.findIndex((l) => l.knownErrorId === knownErrorId)
    const prev = idx >= 0 ? list[idx] : null
    let autoWins = prev?.autoWins || 0
    let manualWins = prev?.manualWins || 0
    let reopenCount = prev?.reopenCount || 0
    let samples = prev?.samples || 0
    const sources = [...(prev?.sources || [])]
    if (outcome.source) sources.push(String(outcome.source))

    if (outcome.reopened) {
      reopenCount += 1
      samples += 1
    } else if (outcome.status === 'auto_fixed' || outcome.auto === true) {
      autoWins += 1
      samples += 1
    } else if (outcome.status === 'fixed' || outcome.status === 'wont_fix' || outcome.status === 'success') {
      manualWins += 1
      samples += 1
    } else {
      return prev || null
    }

    const bestFix =
      fix ||
      prev?.bestFix ||
      (autoWins >= manualWins ? 'Keep strengthening quality auto-repair for this cause.' : 'Document the winning manual/pipeline fix.')

    const lesson = normalizeLesson({
      knownErrorId,
      title: outcome.title || prev?.title,
      cause: outcome.cause || prev?.cause,
      bestFix,
      autoWins,
      manualWins,
      reopenCount,
      samples,
      preferAuto: autoWins >= manualWins && autoWins > 0,
      lastLearnedAt: new Date().toISOString(),
      sources,
    })
    if (!lesson) return null
    if (idx >= 0) list[idx] = lesson
    else list.unshift(lesson)
    writeAll(list)
    return lesson
  } catch {
    return null
  }
}

/**
 * Rebuild / reinforce lessons from the current Error log entries.
 * @param {any[]} entries
 * @returns {{ lessons: number, reinforced: number }}
 */
export function trainLocalAiFromErrorLog(entries = []) {
  try {
    let reinforced = 0
    const list = Array.isArray(entries) ? entries : []
    for (const entry of list.slice(0, 400)) {
      if (!entry) continue
      const knownErrorId =
        entry.knownErrorId ||
        (entry.message ? String(entry.message).slice(0, 40) : '') ||
        ''
      if (!knownErrorId && !entry.cause) continue
      const id = entry.knownErrorId || `other:${String(entry.cause || entry.message || 'unknown').slice(0, 48)}`
      if (entry.status === 'auto_fixed' || entry.status === 'fixed') {
        const got = learnFromErrorOutcome({
          knownErrorId: id,
          title: entry.cause,
          cause: entry.cause,
          fixNote: entry.fixNote || entry.suggestedFix || entry.prevention,
          suggestedFix: entry.suggestedFix,
          status: entry.status,
          auto: entry.status === 'auto_fixed' || entry.autoRepairable === true,
          source: entry.source || 'error_log',
        })
        if (got) reinforced += 1
      } else if (
        entry.status === 'open' &&
        /prior fix|came back|after being marked/i.test(String(entry.fixNote || entry.detail || ''))
      ) {
        const got = learnFromErrorOutcome({
          knownErrorId: id,
          cause: entry.cause,
          reopened: true,
          fixNote: entry.fixNote,
          source: entry.source || 'error_log',
        })
        if (got) reinforced += 1
      }
    }
    return { lessons: readAll().length, reinforced }
  } catch {
    return { lessons: 0, reinforced: 0 }
  }
}

/**
 * Learn from upload timeline (success + failure patterns).
 * @param {any[]} uploads
 */
export function trainLocalAiFromUploads(uploads = []) {
  try {
    let reinforced = 0
    const list = Array.isArray(uploads) ? uploads : []
    for (const row of list.slice(0, 80)) {
      if (!row) continue
      if (row.error || row.mode === 'error') {
        const got = learnFromErrorOutcome({
          knownErrorId: `upload:${normalizeKey(row.error || row.mode || 'failed')}`,
          title: 'Upload / OCR failed',
          cause: row.error || 'Upload failed',
          fixNote:
            row.needsAgentRepair
              ? 'Re-run OCR with Mathpix; check keys; then quality check.'
              : 'Retry upload / OCR; review engine and file type.',
          status: 'fixed',
          source: 'upload',
        })
        if (got) reinforced += 1
      } else if (row.readyToSave || (Number(row.found) || 0) > 0) {
        const got = learnFromErrorOutcome({
          knownErrorId: `upload-ok:${normalizeKey(row.engine || row.detectedType || 'ocr')}`,
          title: 'Upload / OCR succeeded',
          cause: `Engine ${row.engine || 'ocr'} · type ${row.detectedType || 'unknown'}`,
          fixNote: `Prefer this path: ${[row.engine, row.detectedType].filter(Boolean).join(' / ') || 'successful OCR'}`,
          status: 'auto_fixed',
          auto: true,
          source: 'upload',
        })
        if (got) reinforced += 1
      }
    }
    return { reinforced, lessons: readAll().length }
  } catch {
    return { reinforced: 0, lessons: readAll().length }
  }
}

/**
 * Learn from Official PYQ cards: quality auto-pass, Compare question/solution outcomes.
 * @param {{ listSummaries?: Function, getPaper?: Function }} [store]
 */
export function trainLocalAiFromPapers(store = {}) {
  try {
    let reinforced = 0
    const listSummaries = store.listSummaries
    const getPaper = store.getPaper
    if (typeof listSummaries !== 'function' || typeof getPaper !== 'function') {
      return { reinforced: 0, lessons: readAll().length }
    }
    const statuses = ['pending_review', 'approved', 'published']
    for (const status of statuses) {
      const summaries = listSummaries(status) || []
      for (const sum of summaries.slice(0, 40)) {
        const paper = getPaper(sum.id) || sum
        const qs = Array.isArray(paper?.questions) ? paper.questions : []
        const quality = paper?.localQuality
        if (quality?.passed === true) {
          const got = learnFromErrorOutcome({
            knownErrorId: 'quality-pass',
            title: 'Quality check passed',
            cause: 'Paper passed local quality after repair/check',
            fixNote: 'Keep running local quality + auto-repair on every upload',
            status: 'auto_fixed',
            auto: true,
            source: 'quality_check',
          })
          if (got) reinforced += 1
        } else if (Array.isArray(quality?.lines)) {
          for (const line of quality.lines.slice(0, 20)) {
            const got = learnFromErrorOutcome({
              knownErrorId: `quality-open:${normalizeKey(String(line).slice(0, 60))}`,
              title: 'Quality still open',
              cause: String(line).slice(0, 220),
              fixNote: 'Use Compare + Fix / crop / pipeline action from Error log',
              status: 'fixed',
              source: 'quality_check',
            })
            if (got) reinforced += 1
          }
        }
        for (const q of qs.slice(0, 80)) {
          const oc = q?.originalCompare
          if (oc?.verdict === 'matches') {
            const got = learnFromErrorOutcome({
              knownErrorId: 'compare-question-match',
              title: 'Compare question matches',
              cause: 'Card matches original page',
              fixNote: 'Compare+Fix / quality path that produced a matching card',
              status: 'auto_fixed',
              auto: true,
              source: 'compare_question',
            })
            if (got) reinforced += 1
          } else if (oc?.verdict === 'differs' || oc?.verdict === 'error') {
            const detail = Array.isArray(oc.differences)
              ? oc.differences.map((d) => d?.detail || d?.kind).filter(Boolean).slice(0, 2).join('; ')
              : oc.error || 'differs'
            const got = learnFromErrorOutcome({
              knownErrorId: `compare-q:${normalizeKey(detail || 'differs')}`,
              title: 'Compare question differs',
              cause: String(detail || 'Compare differs').slice(0, 220),
              fixNote: 'Apply Compare Fix from original page; then re-check quality',
              status: 'fixed',
              source: 'compare_question',
            })
            if (got) reinforced += 1
          }
          const sc = q?.solutionCompare
          if (sc?.verdict === 'matches') {
            const got = learnFromErrorOutcome({
              knownErrorId: 'compare-solution-match',
              title: 'Compare solution matches',
              cause: 'Solution matches institute/printed reference',
              fixNote: 'Keep institute Mathpix + solution tidy pipeline',
              status: 'auto_fixed',
              auto: true,
              source: 'compare_solution',
            })
            if (got) reinforced += 1
          } else if (sc?.verdict === 'differs' || sc?.verdict === 'missing' || sc?.verdict === 'error') {
            const got = learnFromErrorOutcome({
              knownErrorId: `compare-sol:${normalizeKey(sc.detail || sc.verdict)}`,
              title: 'Compare solution issue',
              cause: String(sc.detail || sc.verdict).slice(0, 220),
              fixNote: 'Re-read institute solutions with Mathpix; clear key-line-only solutions',
              status: 'fixed',
              source: 'compare_solution',
            })
            if (got) reinforced += 1
          }
        }
      }
    }
    return { reinforced, lessons: readAll().length }
  } catch {
    return { reinforced: 0, lessons: readAll().length }
  }
}

/**
 * Full platform train: Error log + uploads + papers (quality/compare/solutions).
 * Async so it can load upload history / pending store without circular imports.
 * @param {{ errorEntries?: any[], uploads?: any[] }} [opts]
 */
export async function trainLocalAiFromPlatform(opts = {}) {
  try {
    let reinforced = 0
    const fromLog = trainLocalAiFromErrorLog(opts.errorEntries)
    reinforced += fromLog.reinforced || 0

    let uploads = opts.uploads
    if (!Array.isArray(uploads)) {
      try {
        const mod = await import('./uploadHistory.js')
        uploads = mod.listUploadHistory?.() || []
      } catch {
        uploads = []
      }
    }
    const fromUploads = trainLocalAiFromUploads(uploads)
    reinforced += fromUploads.reinforced || 0

    let fromPapers = { reinforced: 0 }
    try {
      const store = await import('./officialPyqPendingStore.js')
      fromPapers = trainLocalAiFromPapers({
        listSummaries: (status) => store.listOfficialPyqPendingSummaries?.(status) || [],
        getPaper: (id) => store.getOfficialPyqPendingPaper?.(id),
      })
      reinforced += fromPapers.reinforced || 0
    } catch {
      /* optional */
    }

    return {
      lessons: readAll().length,
      reinforced,
      fromErrorLog: fromLog.reinforced || 0,
      fromUploads: fromUploads.reinforced || 0,
      fromPapers: fromPapers.reinforced || 0,
    }
  } catch {
    return { lessons: readAll().length, reinforced: 0, fromErrorLog: 0, fromUploads: 0, fromPapers: 0 }
  }
}

function normalizeKey(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[^a-z0-9 .:-]+/g, '')
    .trim()
    .slice(0, 48) || 'unknown'
}

/**
 * Snapshot for health UI / export.
 */
export function summarizeLocalAiLearning() {
  try {
    const lessons = listLocalAiLessons()
    const strong = lessons.filter((l) => l.confidence >= 0.7)
    const autoReady = lessons.filter((l) => l.preferAuto && l.confidence >= 0.55)
    const fragile = lessons.filter((l) => l.reopenCount > 0 && l.reopenCount >= l.autoWins + l.manualWins)
    const sourceSet = new Set()
    for (const l of lessons) for (const s of l.sources || []) sourceSet.add(s)
    return {
      lessonCount: lessons.length,
      strongCount: strong.length,
      autoReadyCount: autoReady.length,
      fragileCount: fragile.length,
      sourcesCovered: [...sourceSet],
      topLessons: lessons.slice(0, 8),
      selfSufficientScore: Math.round(
        Math.min(
          98,
          (autoReady.length * 12 +
            strong.length * 8 +
            Math.min(20, lessons.length) +
            Math.min(15, sourceSet.size * 3)) *
            (fragile.length ? 0.85 : 1),
        ),
      ),
    }
  } catch {
    return {
      lessonCount: 0,
      strongCount: 0,
      autoReadyCount: 0,
      fragileCount: 0,
      sourcesCovered: [],
      topLessons: [],
      selfSufficientScore: 0,
    }
  }
}

/**
 * Whether Local AI wants aggressive auto-repair for this cause on the next quality pass.
 * @param {string} knownErrorId
 */
export function preferAutoRepairForCause(knownErrorId) {
  try {
    const lesson = getLocalAiLesson(knownErrorId)
    return Boolean(lesson && lesson.preferAuto && lesson.confidence >= 0.55)
  } catch {
    return false
  }
}

/** Test helper */
export function __resetLocalAiLearningForTests() {
  cache = []
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(LOCAL_AI_LEARNING_LS_KEY)
    } catch {
      /* ignore */
    }
  }
}
