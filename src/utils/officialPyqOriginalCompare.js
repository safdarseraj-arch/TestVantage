/**
 * Compare Official PYQ cards with the original paper page (Gemini vision on
 * the FastAPI side, gemini-3.7-flash, max_output_tokens=1500).
 * Results are stored on the card as `originalCompare`. Nothing here rewrites
 * question text; a suggested correction only opens in the admin Edit
 * question box. The "Show original page" picture is local (no Gemini).
 */

import { officialPyqDrawnCutOff, officialPyqDrawnRawCode, officialPyqDrawnText } from './officialPyqDrawnCheck.js'
import { officialPyqMatchListLayoutProblems } from './matchListLayoutCheck.js'
import {
  getOfficialPyqPendingOcrText,
  getOfficialPyqPendingPaper,
  loadOfficialPyqPendingPapers,
  updateOfficialPyqPendingPaper,
  updateOfficialPyqPendingPapersMeta,
} from './officialPyqPendingStore.js'
import { numberingPrintedInOcr, subjectLocalNumbers } from './officialPyqAdminFacts.js'
import { isOfficialPyqPlaceholder } from './officialPyqMissingSlots.js'
import { officialPyqCompareCardKey } from './officialPyqCompareFreshness.js'
import {
  formatOfficialPyqAnswerKey,
  notifyOfficialPyqCardChanged,
  officialPyqCardForAdmin,
  officialPyqCompareHasSuggestion,
  officialPyqPrintedAnswerPatch,
  officialPyqSuggestedFigures,
} from './officialPyqCardEdit.js'

export const ORIGINAL_MISSING_MESSAGE =
  'No original PDF attached yet (optional). Attach the official / source PDF when you have it for record and Compare'
export const GEMINI_KEY_MISSING_MESSAGE = 'Gemini key missing'
const MAX_RETRIES = 1
/** Above the server's own Gemini limits (2 × 50 s per compare call, 150 s for the one-time page map). */
const COMPARE_TIMEOUT_MS = 170_000
/** Status / attach must not sit silent for minutes — Hybrid AI down should fail fast. */
const STATUS_TIMEOUT_MS = 12_000
const UPLOAD_TIMEOUT_MS = 90_000
const NO_ANSWER_MESSAGE = 'Gemini did not answer in time. Click Compare this question again.'
const UPLOAD_TIMEOUT_MESSAGE =
  'Attach timed out. Press F5 so Hybrid AI (port 8000) is running, keep the bottom panel open, then try again.'
const API_DOWN_MESSAGE = 'Hybrid AI (port 8000) is not running. Press F5, then try again.'
/** The server already retried these; another round only keeps the card on "Comparing" for minutes. */
const SERVER_ALREADY_RETRIED = new Set(['gemini_timeout', 'gemini_connection'])

class CompareStopError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

/** @param {Response} res */
async function readError(res) {
  let detail = null
  try {
    const data = await res.json()
    detail = data?.detail ?? data
  } catch {
    detail = null
  }
  const code = String(detail?.code ?? '')
  const message = String(detail?.message ?? (typeof detail === 'string' ? detail : '') ?? '')
  if (code === 'original_missing') return new CompareStopError(code, ORIGINAL_MISSING_MESSAGE)
  if (code === 'gemini_key_missing') return new CompareStopError(code, GEMINI_KEY_MISSING_MESSAGE)
  if (code === 'gemini_quota') return new CompareStopError(code, message || 'Gemini credits are used up.')
  if (res.status === 404 && !code) {
    return new CompareStopError(
      'api_old',
      'Compare service is not loaded yet. Press F5 to restart the app, then try again.',
    )
  }
  if (res.status === 503 && !code) {
    return new CompareStopError('api_down', API_DOWN_MESSAGE)
  }
  const err = new Error(message || `Compare failed (${res.status}).`)
  if (SERVER_ALREADY_RETRIED.has(code)) err.noRetry = true
  return err
}

/**
 * @param {string} url
 * @param {RequestInit} init
 * @param {AbortSignal | undefined} signal
 * @param {{ timeoutMs?: number, timeoutMessage?: string }} [opts]
 */
async function fetchWithTimeout(url, init, signal, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? COMPARE_TIMEOUT_MS
  const timeoutMessage = opts.timeoutMessage ?? NO_ANSWER_MESSAGE
  const ctl = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    ctl.abort()
  }, timeoutMs)
  const onAbort = () => ctl.abort()
  signal?.addEventListener('abort', onAbort)
  try {
    return await fetch(url, { ...init, signal: ctl.signal })
  } catch (err) {
    if (timedOut && !signal?.aborted) throw new Error(timeoutMessage)
    if (err instanceof TypeError) throw new Error(API_DOWN_MESSAGE)
    throw err
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

/** @param {string} paperId */
export async function getOfficialPyqOriginalStatus(paperId) {
  const res = await fetchWithTimeout(
    `/api/official-pyq/original/${encodeURIComponent(paperId)}`,
    { method: 'GET' },
    undefined,
    { timeoutMs: STATUS_TIMEOUT_MS, timeoutMessage: API_DOWN_MESSAGE },
  )
  if (!res.ok) throw await readError(res)
  return res.json()
}

/** @param {string} paperId @param {File | Blob} file @param {string} [fileName] */
export async function uploadOfficialPyqOriginal(paperId, file, fileName) {
  const form = new FormData()
  form.append('file', file, fileName || /** @type {File} */ (file).name || 'original.pdf')
  const res = await fetchWithTimeout(
    `/api/official-pyq/original/${encodeURIComponent(paperId)}`,
    { method: 'POST', body: form },
    undefined,
    { timeoutMs: UPLOAD_TIMEOUT_MS, timeoutMessage: UPLOAD_TIMEOUT_MESSAGE },
  )
  if (!res.ok) throw await readError(res)
  const stored = await res.json()
  noteOfficialPyqOriginalAttached(paperId)
  void keepPaperPicturesLocal(paperId)
  return stored
}

/**
 * Choose the subject PDFs that together make up one uploaded paper.
 * Separate answer/solution sidecars stay out of the question paper.
 * @param {File[]} picked @param {any} manifest @param {any} [paper]
 * @returns {{ files: File[], pictureIds: string[][] } | null}
 */
export function officialPyqOriginalParts(picked, manifest, paper) {
  if (!Array.isArray(picked) || picked.length < 2 || !manifest) return null
  let entries = Array.isArray(manifest.questionFiles) ? [...manifest.questionFiles] : []
  entries = entries.filter((e) => !e.hindiOnly)
  if (manifest.mode === 'questions_plus_solutions') {
    entries = entries.filter((e) => e.role !== 'solutions')
  }
  if (entries.length < 2) return null
  if (entries.some((e) => !/\.pdf$/i.test(String(picked[e.index]?.name || '')))) return null
  const main = paper?.exam === 'jee-main' && Number(paper?.year) >= 2025
  const order = main
    ? { mathematics: 0, physics: 1, chemistry: 2 }
    : { physics: 0, chemistry: 1, mathematics: 2 }
  entries.sort((a, b) => {
    const ra = order[/** @type {keyof typeof order} */ (a.subjectPart)] ?? 99
    const rb = order[/** @type {keyof typeof order} */ (b.subjectPart)] ?? 99
    return ra !== rb ? ra - rb : a.index - b.index
  })
  const parts = Array.isArray(manifest.originalParts) ? manifest.originalParts : []
  return {
    files: entries.map((e) => picked[e.index]),
    pictureIds: entries.map((e) => parts.find((p) => p.index === e.index)?.pictureIds || []),
  }
}

/** @param {string} paperId @param {File[]} files @param {string[][]} pictureIds */
export async function uploadOfficialPyqOriginalParts(paperId, files, pictureIds) {
  const form = new FormData()
  for (const file of files) form.append('files', file, file.name || 'part.pdf')
  form.append('picture_ids', JSON.stringify(pictureIds))
  const res = await fetchWithTimeout(
    `/api/official-pyq/original/${encodeURIComponent(paperId)}/parts`,
    { method: 'POST', body: form },
    undefined,
    { timeoutMs: UPLOAD_TIMEOUT_MS, timeoutMessage: UPLOAD_TIMEOUT_MESSAGE },
  )
  if (!res.ok) throw await readError(res)
  const stored = await res.json()
  noteOfficialPyqOriginalAttached(paperId)
  void keepPaperPicturesLocal(paperId)
  return stored
}

/**
 * A newly stored original gives every pending card a fresh Auto-fix try: tries made before it
 * (no page to read, or another file) say nothing about what this file prints (2025 P2 Q35, Q36).
 * `at` stays newer than any Compare report made against the earlier file.
 * @param {string} paperId @param {number} [now]
 */
export function noteOfficialPyqOriginalAttached(paperId, now = Date.now()) {
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper || String(paper.status) !== 'pending_review') return null
  const questions = Array.isArray(paper.questions)
    ? paper.questions.map((q) => (q?.autoFix && typeof q.autoFix === 'object' ? { ...q, autoFix: { at: now } } : q))
    : paper.questions
  return updateOfficialPyqPendingPaper(paperId, { questions, originalAttachedAt: now })
}

/** Attached after the last full Auto-fix run, so its flagged cards were never read against it. @param {any} paper */
export function officialPyqOriginalAwaitsAutoFix(paper) {
  const attached = Number(paper?.originalAttachedAt) || 0
  return attached > 0 && attached !== (Number(paper?.autoFixOriginalAt) || 0)
}

/**
 * Local copies of the paper's Mathpix pictures, cut from its stored original PDF.
 * @param {string} [paperId] one paper; every stored paper when omitted
 */
export async function keepPaperPicturesLocal(paperId) {
  try {
    const { keepOfficialPyqPicturesLocal } = await import('./mathpixLocalPictures.js')
    return await keepOfficialPyqPicturesLocal({
      papers: loadOfficialPyqPendingPapers(),
      ocrTextOf: getOfficialPyqPendingOcrText,
      savePaperMeta: updateOfficialPyqPendingPapersMeta,
      onlyPaperId: paperId,
      force: Boolean(paperId),
    })
  } catch {
    return { kept: 0, noOriginal: [] }
  }
}

/** Printed number on the original paper for this card. @param {any} q @param {number} index */
export function officialPyqPrintedNumber(q, index) {
  const n = Number(q?.printedNumber ?? q?.questionNumber ?? q?.pyqSlot)
  return Number.isFinite(n) && n > 0 ? n : index + 1
}

/**
 * Which of the cards with this printed number this one is. With numbering that
 * restarts per subject, chemistry Q11 is the 2nd of three Q11s.
 * @param {string} paperId @param {number} index @param {any} q
 */
export function officialPyqPrintedNumberPlace(paperId, index, q) {
  const paper = getOfficialPyqPendingPaper(paperId)
  const questions = Array.isArray(paper?.questions) ? paper.questions : []
  const numbers = numbersPrintedOnPage(paper, questions)
  const n = numbers[index] ?? officialPyqPrintedNumber(q, index)
  let occurrence = 0
  let sameNumberCount = 0
  questions.forEach((card, i) => {
    if (!card || isOfficialPyqPlaceholder(card) || numbers[i] !== n) return
    sameNumberCount += 1
    if (i < index) occurrence += 1
  })
  return { number: n, occurrence, sameNumberCount: Math.max(sameNumberCount, occurrence + 1) }
}

/**
 * The number the original page prints for each card. Cards numbered straight
 * through (Chemistry Q39) on a paper whose scan starts again at Q.1 in each
 * subject get their place inside the subject (Chemistry Q.3).
 * @param {any} paper @param {any[]} questions
 */
/** True when this subject's scan starts again at Q.1 in Section 2. */
function subjectScanRestartsSections(ocr, subject) {
  const name = String(subject ?? '').trim().toUpperCase()
  if (!/^(?:PHYSICS|CHEMISTRY|MATHEMATICS)$/.test(name)) return false
  const src = String(ocr ?? '')
  const heads = [...src.matchAll(/\b(?:PHYSICS|CHEMISTRY|MATHEMATICS)\b/g)]
  const start = heads.find((hit) => hit[0] === name)?.index
  if (start == null) return false
  const next = heads.find((hit) => (hit.index ?? 0) > start && hit[0] !== name)
  const slice = src.slice(start, next ? next.index : src.length)
  return /Section\s*2/i.test(slice)
}

/**
 * Booklets that print Q.1 again in Section 2 and Section 3. The card may store
 * the place inside the subject (Mathematics Q14) while the page prints Q.6.
 */
function sectionRestartPrintedNumbers(questions, ocr) {
  if (!/Section\s*2/i.test(String(ocr ?? ''))) return null
  let prevSubject = ''
  let prevType = ''
  let n = 0
  let changed = false
  const out = questions.map((card, i) => {
    const subject = String(card?.subject ?? '')
    const type = String(card?.questionType ?? '')
    const restarts = subjectScanRestartsSections(ocr, subject)
    if (subject !== prevSubject || (restarts && type && prevType && type !== prevType)) n = 0
    n += 1
    prevSubject = subject
    prevType = type || prevType
    const printed = restarts ? n : officialPyqPrintedNumber(card, i)
    if (printed !== officialPyqPrintedNumber(card, i)) changed = true
    return printed
  })
  return changed ? out : null
}

function numbersPrintedOnPage(paper, questions) {
  const ocr = getOfficialPyqPendingOcrText(paper?.id) || String(paper?.preparedText ?? '')
  const restarted = sectionRestartPrintedNumbers(questions, ocr)
  if (restarted) return restarted
  const stored = questions.map((card, i) => officialPyqPrintedNumber(card, i))
  const local = subjectLocalNumbers(questions)
  const perSubject = Math.max(0, ...local)
  if (Math.max(0, ...stored) <= perSubject + 2) return stored
  return numberingPrintedInOcr(ocr, perSubject) === 'restart' ? local : stored
}

export { officialPyqDrawnRawCode, officialPyqDrawnText }

/** "Go to Q 6, 44. Reason." lines from the local check that name this question. */
function qualityReasonsFor(paper, goTo) {
  const lines = Array.isArray(paper?.localQuality?.lines) ? paper.localQuality.lines : []
  const out = []
  for (const line of lines) {
    const m = String(line ?? '').match(/^Go to Q ([\d,\s]+)\.\s*(.*)$/)
    if (!m) continue
    if (!m[1].split(',').map((n) => Number(n.trim())).includes(goTo)) continue
    if (m[2].trim()) out.push(m[2].trim().replace(/\.$/, ''))
  }
  return out
}

/**
 * Problems a student would see on this card right now, from the local quality
 * check and from the drawn text (raw code, an option cut off after "and").
 * A Compare "matches" must not hide them.
 * @param {any} paper @param {number} index
 * @param {{ text?: string, passage?: string, options?: string[] }} drawn
 * @returns {string[]}
 */
export function officialPyqCardScreenProblems(paper, index, drawn) {
  const goTo = index + 1
  const out = []
  const flagged = (Array.isArray(paper?.localQuality?.failedGoTo) ? paper.localQuality.failedGoTo : [])
    .map(Number)
    .includes(goTo)
  if (flagged) {
    const reasons = qualityReasonsFor(paper, goTo)
    out.push(
      reasons.length
        ? `the quality check flags Q${goTo}: ${reasons.slice(0, 2).join('; ')}`
        : `the quality check flags Q${goTo} (see the red banner)`,
    )
  }
  const options = Array.isArray(drawn?.options) ? drawn.options.map((o) => String(o ?? '')) : []
  const parts = [drawn?.passage, drawn?.text, drawn?.solution, ...options]
  for (const hit of officialPyqDrawnRawCode(parts.map((p) => String(p ?? '')).join('\n'))) out.push(hit)
  out.push(...officialPyqDrawnCutOff(null, { text: String(drawn?.text ?? ''), options }))
  const card = paper?.questions?.[index]
  if (card) out.push(...officialPyqMatchListLayoutProblems(card).map((p) => `in the List-I / List-II layout, ${p}`))
  return out
}

/**
 * Gemini compares words with the page. When the words match but the card still
 * shows a problem, the result says so instead of "matches".
 * @param {any} result @param {string[]} problems
 */
export function honestOfficialPyqCompareResult(result, problems) {
  if (String(result?.verdict ?? '') !== 'matches' || !problems?.length) return result
  return {
    ...result,
    verdict: 'differs',
    textMatches: true,
    differences: problems.slice(0, 4).map((p) => ({
      kind: 'card_problem',
      detail: `The words match the original, but ${p}. Fix: Edit question (or Undo last edit), then compare again.`,
    })),
    suggested_text: '',
    suggested_options: [],
    suggested_passage: '',
    suggested_figures: undefined,
  }
}

/**
 * The page prints an answer key the card lacks or contradicts: Compare cannot say "matches"
 * (2013 P1 Q2 — the scan lost "ANSWER : A" at the foot of the page).
 * @param {any} result @param {any} card the card as sent
 */
export function withPrintedAnswerDifference(result, card) {
  const verdict = String(result?.verdict ?? '')
  if (verdict !== 'matches' && verdict !== 'differs') return result
  const patch = officialPyqPrintedAnswerPatch(card, result)
  const differences = Array.isArray(result?.differences) ? result.differences : []
  // Drop Gemini "answer differ" noise when the key already matches (e.g. "(C, D)" vs "C, D").
  const withoutCosmetic = differences.filter((d) => String(d?.kind ?? '') !== 'wrong_answer' || Boolean(patch))
  if (!patch) {
    return withoutCosmetic.length !== differences.length ? { ...result, differences: withoutCosmetic } : result
  }
  const onCard = formatOfficialPyqAnswerKey(card)
  const detail = onCard
    ? `The page prints answer ${String(result.printed_answer).trim()}; the card says ${onCard}.`
    : `The page prints answer ${String(result.printed_answer).trim()}; the card has no answer.`
  if (verdict === 'matches') {
    return { ...result, verdict: 'differs', textMatches: true, differences: [{ kind: 'wrong_answer', detail }] }
  }
  const already = withoutCosmetic.some((d) => String(d?.kind ?? '') === 'wrong_answer')
  return {
    ...result,
    differences: already ? withoutCosmetic : [...withoutCosmetic, { kind: 'wrong_answer', detail }],
  }
}

/** @param {any} q */
function cardHasFigure(q) {
  return Boolean(
    String(q?.questionImage ?? '').trim() ||
      /\\includegraphics|!\[[^\]]*\]\(|cdn\.mathpix\.com/i.test(String(q?.text ?? '')),
  )
}

/**
 * One card, up to 2 retries. Stops at once for a missing original / key.
 * @param {string} paperId @param {number} index @param {any} q @param {{ signal?: AbortSignal }} [opts]
 */
export async function compareOfficialPyqCardRemote(paperId, index, stored, { signal } = {}) {
  const q = officialPyqCardForAdmin(paperId, stored)
  const place = officialPyqPrintedNumberPlace(paperId, index, stored)
  const body = {
    paper_id: paperId,
    go_to: index + 1,
    printed_number: place.number,
    card_text: String(q?.text ?? q?.stem ?? ''),
    passage_text: String(q?.passageText ?? ''),
    subject: String(q?.subject ?? ''),
    occurrence: place.occurrence,
    same_number_count: place.sameNumberCount,
    options: Array.isArray(q?.options) ? q.options.map((o) => String(o ?? '')) : [],
    card_solution: String(q?.solution ?? ''),
    answer_key: formatOfficialPyqAnswerKey(q) || null,
    has_figure: cardHasFigure(q),
  }
  body.drawn_text = officialPyqDrawnText(body.card_text)
  body.drawn_passage = officialPyqDrawnText(body.passage_text)
  body.drawn_solution = officialPyqDrawnText(body.card_solution)
  body.drawn_options = body.options.map((o) => officialPyqDrawnText(o))
  const problems = officialPyqCardScreenProblems(getOfficialPyqPendingPaper(paperId), index, {
    text: body.drawn_text,
    passage: body.drawn_passage,
    solution: body.drawn_solution,
    options: body.drawn_options,
  })
  body.screen_problems = problems
  let lastError = null
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt += 1) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
    try {
      const res = await fetchWithTimeout(
        '/api/official-pyq/compare-question',
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
        signal,
      )
      if (!res.ok) throw await readError(res)
      return withPrintedAnswerDifference(honestOfficialPyqCompareResult(await res.json(), problems), q)
    } catch (err) {
      if (err instanceof CompareStopError) throw err
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      lastError = err
      if (err?.noRetry || err?.message === NO_ANSWER_MESSAGE) break
    }
  }
  const msg = lastError instanceof Error ? lastError.message : 'Compare failed.'
  return { verdict: 'error', differences: [], error: msg }
}

/**
 * Store a compare result on the card and refresh the list status.
 * Only touches `originalCompare` — question text stays as it is.
 * @param {string} paperId @param {number} index @param {any} result
 * @param {any} [comparedCard] the card as it was sent (defaults to the stored card)
 */
export function saveOfficialPyqCompareResult(paperId, index, result, comparedCard) {
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper || String(paper.status) !== 'pending_review') return null
  const questions = Array.isArray(paper.questions) ? paper.questions.slice() : []
  const card = questions[index]
  if (!card) return null
  const verdict = ['matches', 'differs', 'not_found', 'error'].includes(String(result?.verdict))
    ? String(result.verdict)
    : 'error'
  const figures = officialPyqSuggestedFigures(result?.suggested_figures)
  // A timeout must not erase a page reading that still matches this card (2019 P2 Q27).
  if (verdict === 'error') {
    const prev = card.originalCompare
    const key = officialPyqCompareCardKey(comparedCard ?? card)
    if (
      prev &&
      String(prev.cardKey || '') === key &&
      (prev.verdict === 'differs' || prev.verdict === 'matches') &&
      !prev.error
    ) {
      return paper
    }
  }
  questions[index] = {
    ...card,
    originalCompare: {
      verdict: verdict === 'not_found' ? 'differs' : verdict,
      notFound: verdict === 'not_found' || undefined,
      textMatches: result?.textMatches === true || result?.text_matches === true || undefined,
      differences: (Array.isArray(result?.differences) ? result.differences : [])
        .slice(0, 8)
        .map((d) => ({ kind: String(d?.kind ?? 'other'), detail: String(d?.detail ?? '') })),
      suggestedText: String(result?.suggested_text ?? ''),
      suggestedPassage: String(result?.suggested_passage ?? ''),
      suggestedOptions: Array.isArray(result?.suggested_options)
        ? result.suggested_options.map((o) => String(o ?? ''))
        : [],
      suggestedFigures: officialPyqCompareHasSuggestion({ suggestedFigures: figures }) ? figures : undefined,
      printedAnswer: typeof result?.printed_answer === 'string' ? result.printed_answer.trim() : undefined,
      pages: Array.isArray(result?.pages) ? result.pages : [],
      error: result?.error ? String(result.error) : undefined,
      checkedAt: Date.now(),
      model: String(result?.model ?? 'gemini-3.7-flash'),
      cardKey: officialPyqCompareCardKey(comparedCard ?? card),
    },
  }
  const saved = updateOfficialPyqPendingPaper(paper.id, { questions })
  if (!saved) return null
  notifyOfficialPyqCardChanged(paper.id, index)
  try {
    const compare = saved.questions?.[index]?.originalCompare
    const v = compare?.verdict
    const goTo = index + 1
    if (v === 'differs' || v === 'error' || compare?.notFound) {
      const diffs = Array.isArray(compare?.differences)
        ? compare.differences.map((d) => d?.detail || d?.kind).filter(Boolean).slice(0, 4).join('; ')
        : ''
      void import('./appErrorLog.js')
        .then((m) =>
          m.recordAppError({
            source: 'compare_question',
            kind: v === 'error' ? 'compare_error' : compare?.notFound ? 'compare_not_found' : 'compare_differs',
            message:
              compare?.error ||
              diffs ||
              (compare?.notFound
                ? `Compare this question: Q ${goTo} not found on the original page`
                : `Compare this question: Q ${goTo} differs from the original`),
            detail: diffs || compare?.error || undefined,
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
            sources: ['compare_question'],
            status: 'auto_fixed',
            fixNote: 'Auto-fixed: Compare this question matches',
          }),
        )
        .catch(() => {})
      void import('./localAiErrorLearning.js')
        .then((m) =>
          m.learnFromErrorOutcome({
            knownErrorId: 'compare-question-match',
            title: 'Compare question matches',
            cause: 'Card matches original page',
            fixNote: 'Compare+Fix / quality path that produced a matching card',
            status: 'auto_fixed',
            auto: true,
            source: 'compare_question',
          }),
        )
        .catch(() => {})
    }
  } catch {
    /* never block compare */
  }
  return saved
}

/**
 * @param {string} paperId @param {number} index @param {{ signal?: AbortSignal }} [opts]
 */
export async function compareOneOfficialPyqCard(paperId, index, opts = {}) {
  const paper = getOfficialPyqPendingPaper(paperId)
  const card = paper?.questions?.[index]
  if (!card || isOfficialPyqPlaceholder(card)) return { ok: false, error: 'No question on this card.' }
  try {
    const result = await compareOfficialPyqCardRemote(paperId, index, card, opts)
    const saved = saveOfficialPyqCompareResult(paperId, index, result, card)
    return { ok: true, result, card: saved?.questions?.[index] ?? null }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err
    const message = err instanceof Error ? err.message : 'Compare failed.'
    try {
      void import('./appErrorLog.js')
        .then((m) =>
          m.recordAppError({
            source: 'compare_question',
            kind: 'compare_stop',
            message,
            paperId,
            goTo: index + 1,
          }),
        )
        .catch(() => {})
    } catch {
      /* ignore */
    }
    return { ok: false, error: message, stop: true }
  }
}

/**
 * Go-to numbers (1-based) the local check flagged — the red-banner questions.
 * @param {any} paper
 * @returns {number[]}
 */
export function officialPyqFlaggedGoTo(paper) {
  const questions = Array.isArray(paper?.questions) ? paper.questions : []
  const nums = Array.isArray(paper?.localQuality?.failedGoTo) ? paper.localQuality.failedGoTo : []
  return Array.from(new Set(nums.map(Number)))
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= questions.length)
    .filter((n) => questions[n - 1] && !isOfficialPyqPlaceholder(questions[n - 1]))
    .sort((a, b) => a - b)
}

/**
 * Original page numbers for this card, found locally (PDF text layer or a
 * page map already saved). Never calls Gemini.
 * @param {string} paperId @param {number} index @param {any} q
 * @returns {Promise<{ available: boolean, pageCount: number, pages: number[], kind: string, fileName?: string }>}
 */
export async function locateOfficialPyqOriginalPage(paperId, index, q) {
  const place = officialPyqPrintedNumberPlace(paperId, index, q)
  const params = new URLSearchParams({
    printed_number: String(place.number),
    card_text: `${String(q?.passageText ?? '')}\n${String(q?.text ?? q?.stem ?? '')}`.trim().slice(0, 1500),
    occurrence: String(place.occurrence),
    same_number_count: String(place.sameNumberCount),
  })
  const res = await fetchWithTimeout(
    `/api/official-pyq/original/${encodeURIComponent(paperId)}/locate?${params}`,
    { method: 'GET' },
    undefined,
  )
  if (!res.ok) throw await readError(res)
  return res.json()
}

/** Picture of one original page, drawn locally on the server. @param {string} paperId @param {number} page 1-based */
export function officialPyqOriginalPageUrl(paperId, page) {
  return `/api/official-pyq/original/${encodeURIComponent(paperId)}/page/${Math.max(1, Math.floor(page))}`
}

/**
 * Cut a box out of one original page; the server copies the pixels (no Gemini).
 * @param {string} paperId
 * @param {number} page 1-based
 * @param {{ x0: number, y0: number, x1: number, y1: number, refine?: boolean }} box fractions of the page (0..1);
 *   `refine: false` cuts the box exactly as drawn (otherwise the server fits it to the drawing's ink)
 * @returns {Promise<{ url: string, width: number, height: number }>}
 */
export async function cropOfficialPyqOriginalPage(paperId, page, box) {
  const res = await fetchWithTimeout(
    `/api/official-pyq/original/${encodeURIComponent(paperId)}/crop`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ page: Math.max(1, Math.floor(page)), ...box }),
    },
    undefined,
  )
  if (!res.ok) throw await readError(res)
  return res.json()
}

/**
 * Compare cards with the attached PDF via Gemini, one at a time.
 * Default: only the questions the local check flagged (cost control).
 * Pass `{ scope: 'all' }` to walk every filled card (whole-paper Compare).
 * @param {string} paperId
 * @param {{ signal?: AbortSignal, onProgress?: (done: number, total: number, label: string) => void, scope?: 'flagged'|'all' }} [opts]
 */
export async function compareWholeOfficialPyqPaper(paperId, { signal, onProgress, scope = 'flagged' } = {}) {
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper) return { ok: false, error: 'Paper not found.' }
  const questions = Array.isArray(paper.questions) ? paper.questions : []
  const flaggedOrder = officialPyqFlaggedGoTo(paper).map((go) => ({ q: questions[go - 1], index: go - 1 }))
  const allOrder = questions
    .map((q, index) => ({ q, index }))
    .filter(({ q }) => q && !isOfficialPyqPlaceholder(q))
  const order = scope === 'all' ? allOrder : flaggedOrder
  const scopeLabel = scope === 'all' ? 'question' : 'flagged question'
  if (!order.length) {
    return { ok: true, tally: { matches: 0, differs: 0, error: 0 }, differsGoTo: [], failedGoTo: [], flagged: 0, scope }
  }
  onProgress?.(0, order.length, `Comparing ${order.length} ${scopeLabel}${order.length === 1 ? '' : 's'}`)
  const count = null
  const tally = { matches: 0, differs: 0, error: 0 }
  /** @type {number[]} */
  const differsGoTo = []
  /** @type {number[]} */
  const failedGoTo = []
  for (let i = 0; i < order.length; i += 1) {
    if (signal?.aborted) return { ok: false, error: 'Stopped.', aborted: true, tally, count, scope }
    const { index } = order[i]
    onProgress?.(
      i,
      order.length,
      `Comparing ${order.length} ${scopeLabel}${order.length === 1 ? '' : 's'} · Question ${i + 1} of ${order.length} (Q ${index + 1})`,
    )
    const fresh = getOfficialPyqPendingPaper(paperId)?.questions?.[index]
    if (!fresh) continue
    let result
    try {
      result = await compareOfficialPyqCardRemote(paperId, index, fresh, { signal })
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return { ok: false, error: 'Stopped.', aborted: true, tally, count }
      }
      if (err instanceof CompareStopError) return { ok: false, error: err.message, code: err.code, tally, count }
      result = { verdict: 'error', error: err instanceof Error ? err.message : 'Compare failed.' }
    }
    saveOfficialPyqCompareResult(paperId, index, result, fresh)
    if (result.verdict === 'matches') tally.matches += 1
    else if (result.verdict === 'error') {
      tally.error += 1
      failedGoTo.push(index + 1)
    } else {
      tally.differs += 1
      differsGoTo.push(index + 1)
    }
  }
  onProgress?.(order.length, order.length, 'Done')
  return { ok: true, tally, differsGoTo, failedGoTo, count, flagged: order.length, scope }
}
