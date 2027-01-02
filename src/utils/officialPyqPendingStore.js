import { compactOfficialPyqNotes } from './officialPyqNotesCompact.js'
/**
 * Separate staging bank for official previous-year papers awaiting approval.
 * Never auto-publishes to student PYQ or the main Question Bank.
 */

import { getOfficialPyqExamLabel } from '../data/officialPyqSources.js'
import {
  cleanOfficialPyqQuestionList,
  keepBookletCleanupOnSave,
  keepDuplicateOptionsRemoved,
  keepPrintedTextOnSave,
} from './officialPyqFinalCleanup.js'
import { alignQuestionsToAdminFactSlots } from './officialPyqAdminFacts.js'
import {
  deleteOfficialPyqPapersFromIdb,
  readOfficialPyqPapersFromIdb,
  writeOfficialPyqPapersToIdb,
} from './officialPyqPendingIdb.js'

export const OFFICIAL_PYQ_PENDING_KEY = 'testvantage-official-pyq-pending'
export const OFFICIAL_PYQ_PENDING_BACKUP_KEY = 'testvantage-official-pyq-pending-backup'
/** Lightweight rows for tab lists — no question bodies or OCR. */
export const OFFICIAL_PYQ_PENDING_LIST_KEY = 'testvantage-official-pyq-pending-list'
/** One paper’s questions (no OCR blob) so Open does not JSON.parse the fat store. */
export const OFFICIAL_PYQ_PENDING_PAPER_KEY_PREFIX = 'testvantage-official-pyq-pending-item:'
/** Papers the admin removed, so IndexedDB / item-key / session backups never bring them back. */
export const OFFICIAL_PYQ_PENDING_REMOVED_KEY = 'testvantage-official-pyq-pending-removed'

/**
 * pending_review → approved (reviewed, not shown to students) → published (final ids, served).
 * @typedef {'pending_review' | 'approved' | 'published' | 'rejected'} OfficialPyqPaperStatus
 */

const OFFICIAL_PYQ_STATUSES = new Set(['pending_review', 'approved', 'published', 'rejected'])

/** @param {unknown} status @returns {OfficialPyqPaperStatus} */
function knownOfficialPyqStatus(status) {
  return OFFICIAL_PYQ_STATUSES.has(String(status)) ? /** @type {OfficialPyqPaperStatus} */ (status) : 'pending_review'
}

/**
 * @typedef {{
 *   id?: string
 *   text: string
 *   options?: string[]
 *   correctIndex?: number
 *   correctIndices?: number[]
 *   correctInteger?: number
 *   correctNumerical?: number
 *   solution?: string
 *   subject?: string
 *   chapter?: string
 *   questionType?: string
 *   answerSource?: string
 *   solutionSource?: string
 *   answerConfidence?: number
 *   solutionConfidence?: number
 *   provenance?: string
 *   pyqSlot?: number
 *   [key: string]: unknown
 * }} OfficialPyqPendingQuestion
 */

/**
 * @typedef {{
 *   id: string
 *   exam: 'jee-main' | 'jee-advanced' | 'neet'
 *   year: number
 *   session?: string
 *   pyqDate?: string
 *   pyqShift?: number
 *   paperId: string
 *   paperLabel: string
 *   sourceUrl?: string
 *   sourceLabel: string
 *   sourceSlotId?: string
 *   status: OfficialPyqPaperStatus
 *   importedAt: number
 *   reviewedAt?: number
 *   rejectReason?: string
 *   notes?: string
 *   preparedText?: string
 *   questions: OfficialPyqPendingQuestion[]
 *   paperKind?: 'other' | 'book'
 *   paperName?: string
 *   publishAudience?: 'other_institute' | 'own'
 *   publishedTestId?: string
 *   bookId?: string
 *   bookName?: string
 *   bookChapter?: string
 *   bookExercise?: string
 *   bookPartKind?: 'exercise' | 'examples'
 *   bookPageStart?: number
 *   bookPageEnd?: number
 *   bookNumberOffset?: number questions of this exercise printed before this part (a part that continues an exercise)
 * }} OfficialPyqPendingPaper
 */

/**
 * A named paper that is not an official exam sitting: "Upload any paper" (class test, mock,
 * another institute's paper) or one exercise of a book / question bank PDF. It goes through the
 * same upload, review, Quality check, Auto-fix, Approve, Hybrid AI fill and Publish as an
 * official paper; only Approve and Publish differ (see officialPyqApproval.js).
 * @param {{ paperKind?: unknown } | null | undefined} paper
 */
export function isOtherPaper(paper) {
  return paper?.paperKind === 'other' || paper?.paperKind === 'book'
}

/**
 * One exercise (or the solved examples) of a book page range. Answers are not needed to
 * approve; it publishes to the Question Bank only, tagged with book, chapter and exercise.
 * @param {{ paperKind?: unknown } | null | undefined} paper
 */
export function isBookPaper(paper) {
  return paper?.paperKind === 'book'
}

/**
 * @param {{ paperKind?: unknown } | null | undefined} paper
 * @param {'official' | 'other' | 'book' | 'all' | undefined} kind
 */
export function officialPyqPaperKindMatches(paper, kind) {
  if (kind === 'other') return paper?.paperKind === 'other'
  if (kind === 'book') return isBookPaper(paper)
  if (kind === 'official') return !isOtherPaper(paper)
  return true
}

/** @param {Partial<OfficialPyqPendingPaper> | null | undefined} paper */
export function bookPaperFields(paper) {
  if (!isBookPaper(paper)) return {}
  const text = (v) => String(v ?? '').replace(/\s+/g, ' ').trim()
  const page = (v) => (Number(v) >= 1 ? Math.floor(Number(v)) : undefined)
  return {
    bookId: text(paper.bookId) || undefined,
    bookName: text(paper.bookName) || undefined,
    bookChapter: text(paper.bookChapter) || undefined,
    bookExercise: text(paper.bookExercise) || undefined,
    bookExerciseKey: text(paper.bookExerciseKey) || undefined,
    bookPartKind: paper.bookPartKind === 'examples' ? 'examples' : 'exercise',
    bookPageStart: page(paper.bookPageStart),
    bookPageEnd: page(paper.bookPageEnd),
    bookNumberOffset: page(paper.bookNumberOffset),
  }
}

/** @param {unknown} raw */
export function normalizeOtherPaperName(raw) {
  return String(raw ?? '').replace(/\s+/g, ' ').trim()
}

/** @type {{ papers: OfficialPyqPendingPaper[], updatedAt: number } | null} */
let memoryRoot = null

/**
 * @typedef {{
 *   id: string
 *   paperId?: string
 *   paperLabel: string
 *   status: OfficialPyqPaperStatus
 *   year: number
 *   exam: OfficialPyqPendingPaper['exam']
 *   session?: string
 *   sourceLabel?: string
 *   sourceSlotId?: string
 *   questionCount: number
 *   importedAt?: number
 * }} OfficialPyqPendingSummary
 */

/** @type {OfficialPyqPendingSummary[] | null} */
let memorySummaries = null

/** @type {Map<string, OfficialPyqPendingPaper> | null} */
let memoryPaperById = null

function paperItemKey(id) {
  return `${OFFICIAL_PYQ_PENDING_PAPER_KEY_PREFIX}${String(id)}`
}

/** @param {OfficialPyqPendingPaper | null | undefined} paper */
function rememberPaper(paper) {
  if (!paper?.id) return
  if (!memoryPaperById) memoryPaperById = new Map()
  memoryPaperById.set(String(paper.id), paper)
}

/** Filled stems only — empty / placeholder rows do not count. */
export function countFilledOfficialPyqQuestions(questions) {
  return (Array.isArray(questions) ? questions : []).filter((q) =>
    String(q?.text ?? q?.stem ?? '').trim(),
  ).length
}

/** @param {OfficialPyqPendingPaper | OfficialPyqPendingSummary | null | undefined} paper */
export function officialPyqPaperQuestionCount(paper) {
  const stored = Number(paper?.questionCount)
  if (Number.isFinite(stored) && stored >= 0) return stored
  return Array.isArray(paper?.questions) ? paper.questions.length : 0
}

/**
 * Never replace a real paper (8+ filled cards) with an empty questions[].
 * Hung Approve / failed persist / hard reload used to wipe 51 → 0.
 * @param {OfficialPyqPendingPaper | null | undefined} prev
 * @param {unknown} nextQuestions
 * @param {{ allowEmpty?: boolean }} [opts]
 */
export function keepOfficialPyqQuestionsIfEmptied(prev, nextQuestions, opts = {}) {
  if (opts.allowEmpty === true) return Array.isArray(nextQuestions) ? nextQuestions : []
  const prevFilled = countFilledOfficialPyqQuestions(prev?.questions)
  if (prevFilled < 8) return nextQuestions
  const nextFilled = countFilledOfficialPyqQuestions(nextQuestions)
  if (nextFilled === 0) return prev.questions
  return nextQuestions
}

/** Card fields an admin can change in the Edit question box. */
export const OFFICIAL_PYQ_ADMIN_EDIT_FIELDS = [
  'text',
  'stem',
  'options',
  'correctIndex',
  'correctIndices',
  'correctInteger',
  'correctNumerical',
  'numericalTolerance',
  'numericalAlternatives',
  'correctIndicesAlternatives',
  'bonusMarksToAll',
  'zeroMarksToAll',
  'matrixRows',
  'matrixCols',
  'matrixColLabels',
  'matrixAnswerKey',
  'matrixAnswerAlternates',
  'questionImage',
  'passageText',
  'passageSource',
  'adminEdited',
  'adminEditedAt',
  'adminApproved',
  'adminApprovedAt',
  'editHistory',
  'editSource',
]

/** @param {unknown} q */
export function officialPyqCardIsAdminEdited(q) {
  return Boolean(q && typeof q === 'object' && /** @type {any} */ (q).adminEdited === true)
}

/**
 * Auto-fix or cheap local repair marked this card edited. A person did not type it,
 * so quality repair may still change glued options, a swapped solution, or a lost drawing.
 * @param {unknown} q
 */
export function officialPyqCardIsMachineEdited(q) {
  if (!officialPyqCardIsAdminEdited(q) || /** @type {any} */ (q).adminApproved === true) return false
  return String(/** @type {any} */ (q).editSource ?? '').startsWith('auto_')
}

/** A person edited this card. Machine marks such as auto_solution_tex do not count. @param {unknown} q */
function officialPyqCardIsHandEdited(q) {
  return officialPyqCardIsAdminEdited(q) && !officialPyqCardIsMachineEdited(q)
}

const FAKE_KEY_MIN_CARDS = 5

/** @param {any} q */
function hasTwoOptions(q) {
  return Array.isArray(q?.options) && q.options.filter((o) => String(o ?? '').trim()).length >= 2
}

/** @param {any} q */
function hasNumberOrGridAnswer(q) {
  if ([q?.correctInteger, q?.correctNumerical].some((v) => v != null && v !== '')) return true
  const grid = q?.matrixAnswerKey
  return Boolean(grid && typeof grid === 'object' && Object.values(grid).some((row) => (Array.isArray(row) ? row.length : row != null && row !== '')))
}

/**
 * Some older uploads (2018–2024) saved "(A), from the paper" on every question although those papers print
 * no answer key. A real key is never A for every question, so such answers are marked unchecked
 * (`answerKeyReleased`); Hybrid AI then solves them. A card whose answer came off the original page stays.
 * @param {unknown[]} questions
 * @returns {unknown[] | null} the corrected cards, or null when nothing changes
 */
export function releaseUnprintedAnswerKeys(questions) {
  const list = Array.isArray(questions) ? questions : []
  const claimed = list.filter(
    (q) => /** @type {any} */ (q)?.answerSource === 'from_paper' && /** @type {any} */ (q)?.answerFromOriginalPage !== true,
  )
  const choice = claimed.filter(hasTwoOptions)
  if (choice.length < FAKE_KEY_MIN_CARDS) return null
  const onlyA = (/** @type {any} */ q) =>
    Number(q.correctIndex) === 0 &&
    !(Array.isArray(q.correctIndices) ? q.correctIndices : []).some((i) => Number(i) !== 0) &&
    !(Array.isArray(q.correctIndicesAlternatives) && q.correctIndicesAlternatives.length)
  if (!choice.every(onlyA)) return null
  const fake = new Set(claimed.filter((q) => hasTwoOptions(q) || !hasNumberOrGridAnswer(q)))
  return list.map((q) => (fake.has(q) ? { .../** @type {any} */ (q), answerSource: 'unknown', answerKeyReleased: true } : q))
}

/** Sources that mean someone (paper, admin, institute, or Hybrid AI) has set a real answer since release. */
const ANSWER_SET_SINCE_RELEASE = new Set(['from_paper', 'manual', 'admin_edit', 'hybrid_ai', 'institute', 'ai_generated'])

/** The card's answer was marked unchecked by {@link releaseUnprintedAnswerKeys} and nobody has set it since. @param {any} q */
export function officialPyqAnswerKeyIsReleased(q) {
  return q?.answerKeyReleased === true && !ANSWER_SET_SINCE_RELEASE.has(String(q?.answerSource ?? ''))
}

/** An admin approved this one card as shown: no quality alarms, nothing may change it. @param {unknown} q */
export function officialPyqCardIsApproved(q) {
  return Boolean(q && typeof q === 'object' && /** @type {any} */ (q).adminApproved === true)
}

/** @param {any} q @param {number} index */
function officialPyqCardSlotKey(q, index) {
  const slot = Number(q?.pyqSlot ?? q?.questionNumber)
  return Number.isFinite(slot) && slot > 0 ? slot : index + 1
}

/**
 * Re-parse, auto-heal, quality fix, snapshot restore and Gemini fill must never
 * overwrite a card an admin edited by hand. Matches cards by slot number.
 * A newer admin save (larger adminEditedAt) is the only thing that replaces one.
 * A card marked edited only by Auto-fix or a cheap local repair is not a hand edit,
 * so quality repair can save glued options or a restored booklet solution.
 * `release` lists old card indexes the admin chose to undo (Undo last edit /
 * Go back to the scanned version); those may be replaced.
 * @param {unknown[] | null | undefined} prevQuestions
 * @param {unknown[] | null | undefined} nextQuestions
 * @param {{ release?: Iterable<number> }} [opts]
 * @returns {unknown[]}
 */
export function keepAdminEditedOfficialPyqCards(prevQuestions, nextQuestions, opts = {}) {
  const released = new Set(Array.from(opts?.release ?? [], Number))
  const prev = (Array.isArray(prevQuestions) ? prevQuestions : []).map((q, i) => (released.has(i) ? null : q))
  const next = Array.isArray(nextQuestions) ? nextQuestions : []
  if (!next.length) return next
  /** @type {Map<string, number>} */
  const nextById = new Map()
  next.forEach((q, i) => {
    const id = String(/** @type {any} */ (q)?.id ?? '').trim()
    if (id && !nextById.has(id)) nextById.set(id, i)
  })
  const editedContent = new Set(
    next
      .filter((q) => officialPyqCardIsAdminEdited(q))
      .map((q) => JSON.stringify([/** @type {any} */ (q).text ?? '', /** @type {any} */ (q).options ?? []])),
  )
  const edited = new Map()
  /** @type {Map<number, any>} */
  const carried = new Map()
  prev.forEach((q, i) => {
    if (!officialPyqCardIsHandEdited(q)) return
    // A card that moved slot (e.g. a passage card before it was removed) keeps its edit by id.
    const at = nextById.get(String(q?.id ?? '').trim())
    if (at != null && officialPyqCardIsHandEdited(next[at])) carried.set(at, q)
    else if (!editedContent.has(JSON.stringify([q.text ?? '', q.options ?? []]))) {
      edited.set(officialPyqCardSlotKey(q, i), q)
    }
  })
  if (!edited.size && !carried.size) return next
  let changed = false
  const used = new Set()
  const out = next.map((q, i) => {
    const mineById = carried.get(i)
    if (mineById) {
      const nextAt = Number(/** @type {any} */ (q)?.adminEditedAt) || 0
      if (nextAt > (Number(mineById.adminEditedAt) || 0)) return q
      const forced = { ...q }
      for (const field of OFFICIAL_PYQ_ADMIN_EDIT_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(mineById, field)) forced[field] = mineById[field]
        else delete forced[field]
      }
      changed = true
      return forced
    }
    const key = officialPyqCardSlotKey(q, i)
    const mine = edited.get(key)
    if (!mine || used.has(key)) return q
    used.add(key)
    const nextAt = Number(/** @type {any} */ (q)?.adminEditedAt) || 0
    const mineAt = Number(mine.adminEditedAt) || 0
    if (officialPyqCardIsHandEdited(q) && nextAt > mineAt) return q
    changed = true
    if (officialPyqCardIsHandEdited(q) && nextAt === mineAt) {
      const forced = { ...q }
      for (const field of OFFICIAL_PYQ_ADMIN_EDIT_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(mine, field)) forced[field] = mine[field]
        else delete forced[field]
      }
      return forced
    }
    return mine
  })
  // Only re-insert orphaned admin edits when the new list is not intentionally
  // shorter (trim / dedupe to confirmed 51). Otherwise one leftover edit grows 51→52.
  const allowAppendOrphans = out.length >= prev.filter(Boolean).length
  for (const [key, card] of edited) {
    if (used.has(key)) continue
    if (!allowAppendOrphans) continue
    changed = true
    const at = out.findIndex((q, i) => officialPyqCardSlotKey(q, i) > key)
    if (at < 0) out.push(card)
    else out.splice(at, 0, card)
  }
  return changed ? out : next
}

/**
 * Restore questions for this id from item cache / fat store / session backup.
 * Never invents cards. Returns [] if this paper truly has none.
 * @param {string} id
 * @returns {OfficialPyqPendingQuestion[]}
 */
export function recoverOfficialPyqQuestionsFromStore(id) {
  const needle = String(id ?? '').trim()
  if (!needle) return []
  const fromMem = memoryPaperById?.get(needle)
  if (countFilledOfficialPyqQuestions(fromMem?.questions) >= 8) {
    return Array.isArray(fromMem.questions) ? fromMem.questions : []
  }
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(paperItemKey(needle))
      if (raw) {
        const data = JSON.parse(raw)
        if (countFilledOfficialPyqQuestions(data?.questions) >= 8) {
          return data.questions
        }
      }
    }
  } catch {
    /* item cache optional */
  }
  if (memoryRoot) {
    const found = memoryRoot.papers.find((p) => p.id === needle)
    if (countFilledOfficialPyqQuestions(found?.questions) >= 8) {
      return found.questions
    }
  }
  const persisted = readPersistedRoot()
  const found = persisted.papers.find((p) => p.id === needle)
  if (countFilledOfficialPyqQuestions(found?.questions) >= 8) {
    return found.questions
  }
  return []
}

/**
 * Another stored paper (same exam + year) that still has real cards.
 * Paper 2 empty shell ≠ the Paper 1 the user already reviewed.
 * @param {Partial<OfficialPyqPendingPaper> | OfficialPyqPendingSummary | null | undefined} paper
 */
export function findOfficialPyqSiblingWithQuestions(paper) {
  const exam = String(paper?.exam || '')
  const year = Number(paper?.year)
  const exclude = String(paper?.id || '')
  if (!exam || !Number.isFinite(year) || year < 2000 || isOtherPaper(paper)) return null
  const list = Array.isArray(memorySummaries) ? memorySummaries : listOfficialPyqPendingSummaries('all')
  return (
    list.find(
      (p) =>
        String(p.id) !== exclude &&
        !isOtherPaper(p) &&
        String(p.exam) === exam &&
        Number(p.year) === year &&
        officialPyqPaperQuestionCount(p) >= 8,
    ) ?? null
  )
}

/**
 * Questions + meta for preview. Omits preparedText so Open is not an OCR parse.
 * @param {OfficialPyqPendingPaper} paper
 */
function paperToLightRecord(paper) {
  return {
    id: String(paper.id ?? ''),
    paperId: paper.paperId,
    paperLabel: paper.paperLabel,
    status: paper.status,
    year: paper.year,
    exam: paper.exam,
    session: paper.session,
    pyqDate: paper.pyqDate,
    pyqShift: paper.pyqShift,
    sourceLabel: paper.sourceLabel,
    sourceSlotId: paper.sourceSlotId,
    sourceUrl: paper.sourceUrl,
    notes: [
      String(paper.notes ?? '').match(/^Extract summary:[^\n]+/im)?.[0] || '',
      String(paper.notes ?? '').match(/Needs a look:[^\n]+/i)?.[0] || '',
    ]
      .filter(Boolean)
      .join('\n'),
    importedAt: paper.importedAt,
    reviewedAt: paper.reviewedAt,
    ...(paper.publishedAt ? { publishedAt: paper.publishedAt } : {}),
    ...(paper.keptPublishedIds ? { keptPublishedIds: paper.keptPublishedIds } : {}),
    rejectReason: paper.rejectReason,
    expectedQuestionCount: paper.expectedQuestionCount,
    ...(Number(paper.uploadConfirmedExpected) >= 8
      ? { uploadConfirmedExpected: Number(paper.uploadConfirmedExpected) }
      : {}),
    hasOcr: paper.hasOcr === true || String(paper.preparedText ?? '').trim().length >= 80,
    questionCount: officialPyqPaperQuestionCount(paper),
    questions: Array.isArray(paper.questions) ? paper.questions : [],
    localQuality: paper.localQuality,
    ...(paper.adminFacts ? { adminFacts: paper.adminFacts } : {}),
    ...(paper.aiReplicaPaper === true ? { aiReplicaPaper: true } : {}),
    ...(paper.replicaParentPaperId
      ? { replicaParentPaperId: String(paper.replicaParentPaperId) }
      : {}),
    ...(paper.replicaDifficultyOffset != null
      ? { replicaDifficultyOffset: Number(paper.replicaDifficultyOffset) }
      : {}),
    ...otherPaperFields(paper),
  }
}

/** @param {Partial<OfficialPyqPendingPaper> | null | undefined} paper */
function otherPaperFields(paper) {
  if (!isOtherPaper(paper)) return {}
  return {
    paperKind: isBookPaper(paper) ? 'book' : 'other',
    paperName: paper?.paperName,
    ...bookPaperFields(paper),
    ...(paper?.publishAudience ? { publishAudience: paper.publishAudience } : {}),
    ...(paper?.publishedTestId ? { publishedTestId: paper.publishedTestId } : {}),
  }
}

/**
 * Fat localStorage root must stay small — OCR blobs alone blow past the origin quota
 * once ~6+ papers are saved (and used to silently drop later uploads).
 * @param {OfficialPyqPendingPaper[]} papers
 */
function papersWithoutOcrBlob(papers) {
  return (Array.isArray(papers) ? papers : []).map((p) => {
    const ocr = String(p?.preparedText ?? '').trim()
    const { preparedText: _drop, ...rest } = p || {}
    return {
      ...rest,
      hasOcr: p?.hasOcr === true || ocr.length >= 80,
      ...(ocr.length >= 80 ? { ocrStoredApart: true } : {}),
    }
  })
}

/** @param {OfficialPyqPendingPaper} paper */
function writeLightPaper(paper) {
  rememberPaper(paper)
  try {
    if (typeof localStorage === 'undefined' || !paper?.id) return
    const light = paperToLightRecord(paper)
    // Keep item keys lean (questions only). Full OCR lives in IndexedDB + memoryRoot so
    // localStorage quota does not wipe the approval queue after a few papers.
    const payload = { ...light, hasOcr: light.hasOcr === true || String(paper.preparedText ?? '').trim().length >= 80 }
    delete payload.preparedText
    localStorage.setItem(paperItemKey(paper.id), JSON.stringify(payload))
  } catch {
    /* item cache is optional — IndexedDB still holds the full paper */
  }
}

/** @param {OfficialPyqPendingPaper[]} papers */
function writeAllLightPapers(papers) {
  for (const paper of Array.isArray(papers) ? papers : []) writeLightPaper(paper)
}

/** @param {string} id */
function readLightPaper(id) {
  try {
    if (typeof localStorage === 'undefined') return null
    const raw = localStorage.getItem(paperItemKey(id))
    if (!raw) return null
    const data = JSON.parse(raw)
    if (!data || typeof data !== 'object') return null
    rememberPaper(data)
    return data
  } catch {
    return null
  }
}

/** @param {Iterable<string>} ids */
function forgetPaperRecords(ids) {
  if (!memoryPaperById) memoryPaperById = new Map()
  for (const id of ids ?? []) {
    const key = String(id ?? '').trim()
    if (!key) continue
    memoryPaperById.delete(key)
    try {
      if (typeof localStorage !== 'undefined') localStorage.removeItem(paperItemKey(key))
    } catch {
      /* ignore */
    }
  }
}

function forgetAllPaperRecords() {
  const ids = [
    ...(memoryPaperById?.keys() ?? []),
    ...(memorySummaries ?? []).map((p) => p.id),
    ...(memoryRoot?.papers ?? []).map((p) => p.id),
  ]
  forgetPaperRecords(ids)
  memoryPaperById = new Map()
  try {
    if (typeof localStorage === 'undefined' || typeof localStorage.key !== 'function') return
    const toRemove = []
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i)
      if (key && key.startsWith(OFFICIAL_PYQ_PENDING_PAPER_KEY_PREFIX)) toRemove.push(key)
    }
    for (const key of toRemove) localStorage.removeItem(key)
  } catch {
    /* ignore */
  }
}

const REMOVED_TOMBSTONE_LIMIT = 500

/** @returns {{ ids: Record<string, number>, sittings: Record<string, number> }} */
function readRemovedTombstones() {
  try {
    if (typeof localStorage === 'undefined') return { ids: {}, sittings: {} }
    const data = JSON.parse(localStorage.getItem(OFFICIAL_PYQ_PENDING_REMOVED_KEY) || 'null')
    return {
      ids: data?.ids && typeof data.ids === 'object' ? data.ids : {},
      sittings: data?.sittings && typeof data.sittings === 'object' ? data.sittings : {},
    }
  } catch {
    return { ids: {}, sittings: {} }
  }
}

/** Keep only the newest entries so the record stays small. */
function newestEntries(map) {
  const entries = Object.entries(map).sort((a, b) => Number(b[1]) - Number(a[1]))
  return Object.fromEntries(entries.slice(0, REMOVED_TOMBSTONE_LIMIT))
}

/**
 * Remember removed papers by id and by sitting. A sitting entry hides every older copy of
 * that sitting (IndexedDB still holds earlier uploads under other ids); a copy uploaded
 * after the removal has a newer importedAt and stays.
 * @param {OfficialPyqPendingPaper[]} papers
 */
function rememberRemovedPapers(papers) {
  const list = (Array.isArray(papers) ? papers : []).filter((p) => p?.id)
  if (!list.length) return
  const now = Date.now()
  const tomb = readRemovedTombstones()
  for (const paper of list) {
    tomb.ids[String(paper.id)] = now
    tomb.sittings[officialPyqSittingKey(paper)] = now
  }
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(
      OFFICIAL_PYQ_PENDING_REMOVED_KEY,
      JSON.stringify({ ids: newestEntries(tomb.ids), sittings: newestEntries(tomb.sittings) }),
    )
  } catch {
    /* IndexedDB rows are still deleted below */
  }
}

/** @param {string} id */
function forgetRemovedPaperId(id) {
  const tomb = readRemovedTombstones()
  const key = String(id ?? '')
  if (!(key in tomb.ids)) return
  delete tomb.ids[key]
  try {
    localStorage.setItem(OFFICIAL_PYQ_PENDING_REMOVED_KEY, JSON.stringify(tomb))
  } catch {
    /* ignore */
  }
}

/**
 * Drop papers the admin removed. Published papers are never hidden here.
 * @template {{ id?: unknown, status?: unknown, importedAt?: unknown }} T
 * @param {T[]} papers
 * @param {{ ids: Record<string, number>, sittings: Record<string, number> }} [tomb]
 * @returns {T[]}
 */
function withoutRemovedPapers(papers, tomb = readRemovedTombstones()) {
  const list = Array.isArray(papers) ? papers : []
  if (!Object.keys(tomb.ids).length && !Object.keys(tomb.sittings).length) return list
  return list.filter((p) => {
    if (!p?.id || officialPyqPaperIsPublished(p)) return true
    if (String(p.id) in tomb.ids) return false
    const removedAt = Number(tomb.sittings[officialPyqSittingKey(/** @type {any} */ (p))])
    return !(removedAt > 0 && (Number(p.importedAt) || 0) < removedAt)
  })
}

/** @param {OfficialPyqPendingPaper | OfficialPyqPendingSummary} paper */
export function officialPyqPaperToSummary(paper) {
  return paperToSummary(paper)
}

/** @param {OfficialPyqPendingPaper | OfficialPyqPendingSummary} paper */
function paperToSummary(paper) {
  return {
    id: String(paper.id ?? ''),
    paperId: paper.paperId,
    paperLabel: String(paper.paperLabel || ''),
    status: knownOfficialPyqStatus(paper.status),
    year: Number(paper.year) || 0,
    exam: paper.exam,
    session: paper.session,
    pyqDate: paper.pyqDate,
    pyqShift: paper.pyqShift,
    sourceLabel: paper.sourceLabel,
    sourceSlotId: paper.sourceSlotId,
    questionCount: officialPyqPaperQuestionCount(paper),
    expectedQuestionCount: paper.expectedQuestionCount,
    ...(Number(paper.uploadConfirmedExpected) >= 8
      ? { uploadConfirmedExpected: Number(paper.uploadConfirmedExpected) }
      : {}),
    hasOcr: paper.hasOcr === true || String(paper.preparedText ?? '').trim().length >= 80,
    importedAt: paper.importedAt,
    localQuality: paper.localQuality,
    ...(paper.adminFacts?.confirmedAt || paper.factsConfirmedAt
      ? { factsConfirmedAt: paper.adminFacts?.confirmedAt || paper.factsConfirmedAt }
      : {}),
    ...(paper.aiReplicaPaper === true || paper.replicaParentPaperId ? { aiReplicaPaper: true } : {}),
    ...(paper.instituteSolutions?.institute
      ? { instituteSolutions: { institute: paper.instituteSolutions.institute, fileName: paper.instituteSolutions.fileName } }
      : {}),
    ...otherPaperFields(paper),
  }
}

function writeSummaryCache(summaries, updatedAt) {
  memorySummaries = summaries
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(
      OFFICIAL_PYQ_PENDING_LIST_KEY,
      JSON.stringify({ papers: summaries, updatedAt: updatedAt || Date.now() }),
    )
  } catch {
    /* list cache is optional */
  }
}

function readSummaryCache() {
  try {
    if (typeof localStorage === 'undefined') return null
    const raw = localStorage.getItem(OFFICIAL_PYQ_PENDING_LIST_KEY)
    if (!raw) return null
    const data = JSON.parse(raw)
    if (!Array.isArray(data?.papers)) return null
    return data.papers
  } catch {
    return null
  }
}

function rebuildSummariesFromPapers(papers, updatedAt) {
  writeSummaryCache((Array.isArray(papers) ? papers : []).map(paperToSummary), updatedAt)
  return memorySummaries ?? []
}

const STATUS_RANK = { published: 4, approved: 3, pending_review: 2, rejected: 1 }

/**
 * One row per exam sitting (exam + year + paper/session/shift).
 * @param {Partial<OfficialPyqPendingPaper> & { exam?: string, year?: number }} paper
 */
export function officialPyqSittingKey(paper) {
  if (paper?.aiReplicaPaper === true || String(paper?.replicaParentPaperId || '').trim()) {
    return `replica|${String(paper.id || paper.paperId || '').trim()}`
  }
  if (isBookPaper(paper)) {
    return `book|${String(paper?.bookId || '').trim()}|${normalizeOtherPaperName(paper?.paperName).toLowerCase()}`
  }
  if (isOtherPaper(paper)) return `other|${normalizeOtherPaperName(paper?.paperName).toLowerCase()}`
  const exam = String(paper?.exam || '').trim().toLowerCase()
  const year = Number(paper?.year)
  if (exam === 'jee-main') {
    const date = String(paper?.pyqDate || '').trim()
    const shift = paper?.pyqShift === 1 || paper?.pyqShift === 2 ? String(paper.pyqShift) : ''
    // Without date+shift, every Main paper of the same year used to share one key and
    // normalize() silently dropped all but one — a major “where did my PYQs go?” cause.
    if (!date || !shift) {
      const uniq = String(paper?.id || paper?.paperId || '').trim() || 'unknown'
      return [exam, year, 'pending-date', uniq].join('|')
    }
    return [exam, year, date, shift].join('|')
  }
  if (exam === 'jee-advanced') {
    const sessionRaw = String(paper?.session || paper?.paperLabel || '').trim()
    const session = /paper\s*2/i.test(sessionRaw) ? 'p2' : 'p1'
    return [exam, year, session].join('|')
  }
  return [exam, year].join('|')
}

/**
 * @param {OfficialPyqPendingPaper} a
 * @param {OfficialPyqPendingPaper} b
 */
function pickPreferredPaper(a, b) {
  const rankA = STATUS_RANK[a.status] ?? 0
  const rankB = STATUS_RANK[b.status] ?? 0
  if (rankA !== rankB) return rankA > rankB ? a : b
  const qa = a.questions?.length ?? 0
  const qb = b.questions?.length ?? 0
  if (qa !== qb) return qa > qb ? a : b
  const timeA = Math.max(a.reviewedAt ?? 0, a.importedAt ?? 0)
  const timeB = Math.max(b.reviewedAt ?? 0, b.importedAt ?? 0)
  return timeA >= timeB ? a : b
}

/**
 * Ensure status defaults and collapse duplicate sittings to one row.
 * @param {OfficialPyqPendingPaper[]} papers
 * @returns {OfficialPyqPendingPaper[]}
 */
export function normalizeOfficialPyqPendingPapers(papers) {
  const list = (Array.isArray(papers) ? papers : []).map((p) => {
    const status = knownOfficialPyqStatus(p.status)
    const released = status === 'published' ? null : releaseUnprintedAnswerKeys(p.questions)
    return released ? { ...p, status, questions: released } : { ...p, status }
  })
  /** @type {Map<string, OfficialPyqPendingPaper>} */
  const byKey = new Map()
  for (const paper of list) {
    const key = officialPyqSittingKey(paper)
    const prev = byKey.get(key)
    byKey.set(key, prev ? pickPreferredPaper(prev, paper) : paper)
  }
  return Array.from(byKey.values()).sort((a, b) => (b.importedAt ?? 0) - (a.importedAt ?? 0))
}

/**
 * @param {Partial<OfficialPyqPendingPaper> & { exam?: string, year?: number }} match
 */
export function findOfficialPyqPendingBySittingKey(match) {
  const key = officialPyqSittingKey(match)
  return loadOfficialPyqPendingPapers().find((p) => officialPyqSittingKey(p) === key) ?? null
}

/**
 * Groups with more than one stored row for the same sitting (before normalize).
 * @returns {Array<{ key: string, papers: OfficialPyqPendingPaper[] }>}
 */
export function listOfficialPyqDuplicateSittingGroups() {
  /** @type {Map<string, OfficialPyqPendingPaper[]>} */
  const groups = new Map()
  for (const paper of loadOfficialPyqPendingPapersRaw()) {
    const key = officialPyqSittingKey(paper)
    const list = groups.get(key) ?? []
    list.push(paper)
    groups.set(key, list)
  }
  return Array.from(groups.entries())
    .filter(([, papers]) => papers.length > 1)
    .map(([key, papers]) => ({ key, papers }))
}

/** @returns {OfficialPyqPendingPaper[]} */
function loadOfficialPyqPendingPapersRaw() {
  if (memoryRoot) return [...memoryRoot.papers]
  return readPersistedRoot().papers
}

/**
 * @param {string | null | undefined} raw
 * @returns {{ papers: OfficialPyqPendingPaper[], updatedAt: number } | null}
 */
function parsePersistedRootRaw(raw) {
  if (!raw) return null
  try {
    const data = JSON.parse(raw)
    const papers = Array.isArray(data?.papers) ? data.papers : []
    return { papers, updatedAt: Number(data?.updatedAt) || 0 }
  } catch {
    return null
  }
}

/**
 * Prefer the newer of localStorage vs session backup. A failed fat LS write used to leave
 * an older LS payload in place while session held the newer set — refresh then “lost”
 * every paper that only existed in the newer backup.
 * @returns {{ papers: OfficialPyqPendingPaper[], updatedAt: number }}
 */
function readPersistedRoot() {
  /** @type {{ papers: OfficialPyqPendingPaper[], updatedAt: number } | null} */
  let fromLs = null
  /** @type {{ papers: OfficialPyqPendingPaper[], updatedAt: number } | null} */
  let fromSession = null
  try {
    if (typeof localStorage !== 'undefined') {
      fromLs = parsePersistedRootRaw(localStorage.getItem(OFFICIAL_PYQ_PENDING_KEY))
    }
  } catch {
    fromLs = null
  }
  try {
    if (typeof sessionStorage !== 'undefined') {
      fromSession = parsePersistedRootRaw(sessionStorage.getItem(OFFICIAL_PYQ_PENDING_BACKUP_KEY))
    }
  } catch {
    fromSession = null
  }
  if (!fromLs && !fromSession) return { papers: [], updatedAt: 0 }
  if (!fromLs) return fromSession || { papers: [], updatedAt: 0 }
  if (!fromSession) return fromLs
  const lsCount = fromLs.papers.length
  const sessCount = fromSession.papers.length
  if (fromSession.updatedAt > fromLs.updatedAt || (sessCount > lsCount && fromSession.updatedAt >= fromLs.updatedAt)) {
    return fromSession
  }
  return fromLs
}

/**
 * Pull papers still sitting in per-id item keys (survives a wiped/truncated fat root).
 * @returns {OfficialPyqPendingPaper[]}
 */
export function collectOfficialPyqPapersFromItemKeys() {
  /** @type {OfficialPyqPendingPaper[]} */
  const out = []
  try {
    if (typeof localStorage === 'undefined' || typeof localStorage.key !== 'function') return out
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i)
      if (!key || !key.startsWith(OFFICIAL_PYQ_PENDING_PAPER_KEY_PREFIX)) continue
      try {
        const data = JSON.parse(localStorage.getItem(key) || 'null')
        if (data?.id && Array.isArray(data.questions) && data.questions.length) {
          out.push(/** @type {OfficialPyqPendingPaper} */ (data))
        }
      } catch {
        /* skip bad item */
      }
    }
  } catch {
    /* ignore */
  }
  return out
}

/**
 * @returns {{ papers: OfficialPyqPendingPaper[], updatedAt: number }}
 */
/**
 * Merge extra paper rows (item keys / IndexedDB) into a base list without dropping
 * papers that only exist in one source.
 * @param {OfficialPyqPendingPaper[]} base
 * @param {OfficialPyqPendingPaper[]} extra
 */
function mergePaperListsById(base, extra) {
  /** @type {Map<string, OfficialPyqPendingPaper>} */
  const byId = new Map()
  for (const p of Array.isArray(base) ? base : []) {
    if (p?.id) byId.set(String(p.id), p)
  }
  for (const p of Array.isArray(extra) ? extra : []) {
    if (!p?.id) continue
    const id = String(p.id)
    const prev = byId.get(id)
    if (!prev) {
      byId.set(id, p)
      continue
    }
    const prevQ = Array.isArray(prev.questions) ? prev.questions.length : 0
    const nextQ = Array.isArray(p.questions) ? p.questions.length : 0
    const prevOcr = String(prev.preparedText ?? '').trim().length
    const nextOcr = String(p.preparedText ?? '').trim().length
    // A published row keeps its own questions and status; an older copy only lends its scan text.
    if (officialPyqPaperIsPublished(prev)) {
      if (nextOcr > prevOcr) byId.set(id, { ...prev, preparedText: p.preparedText, hasOcr: true })
      continue
    }
    if (nextQ > prevQ || (nextQ >= prevQ && nextOcr > prevOcr)) byId.set(id, { ...prev, ...p })
    else if (nextOcr > prevOcr) byId.set(id, { ...prev, preparedText: p.preparedText, hasOcr: true })
  }
  return [...byId.values()]
}

function loadRoot() {
  if (memoryRoot) return memoryRoot
  const persisted = readPersistedRoot()
  const tomb = readRemovedTombstones()
  const fromItems = withoutRemovedPapers(collectOfficialPyqPapersFromItemKeys(), tomb)
  const merged = mergePaperListsById(withoutRemovedPapers(persisted.papers, tomb), fromItems)
  const papers = normalizeOfficialPyqPendingPapers(merged)
  memoryRoot = { papers, updatedAt: persisted.updatedAt || Date.now() }
  rebuildSummariesFromPapers(papers, memoryRoot.updatedAt)
  writeAllLightPapers(papers)
  const byId = new Map(merged.map((p) => [p?.id, p]))
  if (
    papers.length !== persisted.papers.length ||
    fromItems.length > 0 ||
    papers.some((p) => byId.get(p.id)?.questions !== p.questions)
  ) {
    persistRoot(memoryRoot)
  }
  return memoryRoot
}

/**
 * @param {{ papers: OfficialPyqPendingPaper[], updatedAt?: number }} data
 * @returns {{ ok: boolean, error?: string, papers: OfficialPyqPendingPaper[], updatedAt: number }}
 */
function persistRoot(data) {
  const incoming = normalizeOfficialPyqPendingPapers(data.papers ?? [])
  const prior = Array.isArray(memoryRoot?.papers) ? memoryRoot.papers : []
  const byId = new Map(prior.map((p) => [p.id, p]))
  const papers = incoming.map((p) => {
    const prev = byId.get(p.id)
    if (!prev) return p
    const kept = keepOfficialPyqQuestionsIfEmptied(prev, p.questions)
    return kept === p.questions ? p : { ...p, questions: kept }
  })
  const payload = {
    papers,
    updatedAt: data.updatedAt ?? Date.now(),
  }
  memoryRoot = payload
  rebuildSummariesFromPapers(papers, payload.updatedAt)
  // IndexedDB first — survives localStorage quota (the main reason ~30 uploads became ~6).
  void writeOfficialPyqPapersToIdb(papers, payload.updatedAt)
  const leanPayload = {
    papers: papersWithoutOcrBlob(papers),
    updatedAt: payload.updatedAt,
  }
  const raw = JSON.stringify(leanPayload)
  let savedLs = false
  let savedSession = false
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(OFFICIAL_PYQ_PENDING_KEY, raw)
      savedLs = true
    }
  } catch (e) {
    console.warn('[officialPyqPending] localStorage save failed — IndexedDB still has the full queue', e)
  }
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(OFFICIAL_PYQ_PENDING_BACKUP_KEY, raw)
      savedSession = true
    }
  } catch {
    /* backup optional */
  }
  writeAllLightPapers(papers)
  // Durable if LS or session or (at least) in-memory + IDB write was kicked off.
  const saved = savedLs || savedSession || papers.length > 0
  if (!saved) {
    return {
      ok: false,
      error: 'Could not save approval queue — browser storage may be full or blocked.',
      ...payload,
    }
  }
  if (!savedLs) {
    console.warn(
      '[officialPyqPending] Fat localStorage write failed; papers kept in memory + IndexedDB. Do not clear site data.',
    )
  }
  return { ok: true, ...payload }
}

/**
 * @param {{ papers: OfficialPyqPendingPaper[], updatedAt?: number }} data
 */
function saveRoot(data) {
  const result = persistRoot(data)
  if (!result.ok) {
    throw new Error(result.error || 'Could not save official PYQ pending queue.')
  }
  return result
}

/** @returns {OfficialPyqPendingPaper[]} */
export function loadOfficialPyqPendingPapers() {
  return loadRoot().papers
}

/** @param {OfficialPyqPaperStatus | 'all'} [status] */
export function listOfficialPyqPendingPapers(status = 'pending_review') {
  const papers = loadOfficialPyqPendingPapers()
  if (status === 'all') return papers
  return papers.filter((p) => p.status === status)
}

/**
 * Fill the light tab cache once if it is missing (older fat-store saves).
 * Also rebuilds when the list key was wiped to [] while the fat store still has papers
 * (Pending looked empty even though Paper 2 was still stored).
 * Tab clicks must keep using listOfficialPyqPendingSummaries — never this.
 */
export function hydrateOfficialPyqPendingSummariesIfEmpty() {
  if (Array.isArray(memorySummaries) && memorySummaries.length) return memorySummaries
  const cached = readSummaryCache()
  if (cached?.length) {
    memorySummaries = cached
    return memorySummaries
  }
  if (memoryRoot?.papers?.length) {
    return rebuildSummariesFromPapers(memoryRoot.papers, memoryRoot.updatedAt)
  }
  // Fat root empty but item keys still hold papers (quota truncated the aggregate).
  const fromItems = withoutRemovedPapers(collectOfficialPyqPapersFromItemKeys())
  if (fromItems.length) {
    const papers = normalizeOfficialPyqPendingPapers(fromItems)
    memoryRoot = { papers, updatedAt: Date.now() }
    rebuildSummariesFromPapers(papers, memoryRoot.updatedAt)
    try {
      persistRoot(memoryRoot)
    } catch {
      /* keep memory + item keys */
    }
    return memorySummaries ?? []
  }
  loadRoot()
  return memorySummaries ?? []
}

/**
 * IndexedDB rows that may rejoin the queue. Removed papers, and older copies of a sitting
 * the queue already holds under another id, are deleted from IndexedDB instead: they are
 * leftovers of a remove + re-upload and would otherwise replace the new upload.
 * @param {OfficialPyqPendingPaper[]} currentPapers
 * @param {object[]} idbPapers
 * @returns {OfficialPyqPendingPaper[]}
 */
function liveIdbPapers(currentPapers, idbPapers) {
  const rows = /** @type {OfficialPyqPendingPaper[]} */ (Array.isArray(idbPapers) ? idbPapers : [])
  const notRemoved = new Set(withoutRemovedPapers(rows))
  const currentIds = new Set(currentPapers.map((p) => String(p.id)))
  const currentSittings = new Set(currentPapers.map((p) => officialPyqSittingKey(p)))
  /** @type {string[]} */
  const dead = []
  const live = rows.filter((p) => {
    const id = String(p.id)
    const ghost =
      !notRemoved.has(p) ||
      (!currentIds.has(id) && !officialPyqPaperIsPublished(p) && currentSittings.has(officialPyqSittingKey(p)))
    if (ghost) dead.push(id)
    return !ghost
  })
  if (dead.length) void deleteOfficialPyqPapersFromIdb(dead)
  return live
}

/**
 * Restore the approval queue from IndexedDB when localStorage is empty/stale.
 * Call once on Official PYQ Pending mount (before the public snapshot seed).
 * @returns {Promise<{ recovered: boolean, count: number }>}
 */
export async function restoreOfficialPyqPendingFromIdbIfNeeded() {
  if (typeof window === 'undefined') return { recovered: false, count: 0 }
  try {
    const current = loadRoot()
    const idbRead = await readOfficialPyqPapersFromIdb()
    const idb = idbRead ? { ...idbRead, papers: liveIdbPapers(current.papers, idbRead.papers) } : null
    if (!idb?.papers?.length) {
      if (current.papers.length) {
        void writeOfficialPyqPapersToIdb(current.papers, current.updatedAt)
      }
      return { recovered: false, count: current.papers.length }
    }
    const merged = mergePaperListsById(current.papers, /** @type {OfficialPyqPendingPaper[]} */ (idb.papers))
    const papers = normalizeOfficialPyqPendingPapers(merged)
    const grew = papers.length > current.papers.length
    const newer = Number(idb.updatedAt) > Number(current.updatedAt || 0)
    if (!grew && !newer && current.papers.length) {
      // Still refresh OCR/questions from IDB for papers that lost preparedText in lean LS.
      let touched = false
      const byIdb = new Map(idb.papers.map((p) => [String(p.id), p]))
      const next = current.papers.map((p) => {
        const full = byIdb.get(String(p.id))
        if (!full) return p
        const needOcr =
          String(p.preparedText ?? '').trim().length < 80 &&
          String(full.preparedText ?? '').trim().length >= 80
        const needQ =
          !officialPyqPaperIsPublished(p) &&
          (Array.isArray(full.questions) ? full.questions.length : 0) >
            (Array.isArray(p.questions) ? p.questions.length : 0)
        if (!needOcr && !needQ) return p
        touched = true
        if (officialPyqPaperIsPublished(p)) return { ...p, preparedText: String(full.preparedText ?? ''), hasOcr: true }
        return {
          ...p,
          ...full,
          preparedText: String(full.preparedText ?? p.preparedText ?? ''),
          questions: needQ ? full.questions : p.questions,
        }
      })
      if (touched) {
        memoryRoot = { papers: next, updatedAt: Math.max(current.updatedAt || 0, idb.updatedAt || 0) }
        rebuildSummariesFromPapers(next, memoryRoot.updatedAt)
        writeAllLightPapers(next)
        return { recovered: true, count: next.length }
      }
      return { recovered: false, count: current.papers.length }
    }
    memoryRoot = {
      papers,
      updatedAt: Math.max(Number(current.updatedAt) || 0, Number(idb.updatedAt) || 0, Date.now()),
    }
    rebuildSummariesFromPapers(papers, memoryRoot.updatedAt)
    try {
      persistRoot(memoryRoot)
    } catch {
      writeAllLightPapers(papers)
    }
    return { recovered: true, count: papers.length }
  } catch {
    return { recovered: false, count: 0 }
  }
}

/**
 * Tab list only — never JSON.parses full OCR/question bodies, never maps fat papers.
 * @param {OfficialPyqPaperStatus | 'all'} [status]
 * @param {'official' | 'other' | 'all'} [kind] official papers, uploaded other papers, or both
 * @returns {OfficialPyqPendingSummary[]}
 */
export function listOfficialPyqPendingSummaries(status = 'pending_review', kind = 'all') {
  const list = allSummaries().filter((p) => officialPyqPaperKindMatches(p, kind))
  if (status === 'all') return list
  return list.filter((p) => p.status === status)
}

function allSummaries() {
  if (!memorySummaries) {
    memorySummaries = readSummaryCache()
  }
  // Empty [] must not stick — rebuild from fat store / item keys when needed.
  if (!Array.isArray(memorySummaries) || memorySummaries.length === 0) {
    hydrateOfficialPyqPendingSummariesIfEmpty()
  }
  return Array.isArray(memorySummaries) ? memorySummaries : []
}

/**
 * One pass over the light cache — used by tab badges.
 * @param {'official' | 'other' | 'all'} [kind]
 */
export function countOfficialPyqPendingByStatus(kind = 'all') {
  const all = listOfficialPyqPendingSummaries('all', kind)
  const out = { pending_review: 0, approved: 0, published: 0, rejected: 0, all: all.length }
  for (const p of all) {
    if (p.status === 'approved') out.approved += 1
    else if (p.status === 'published') out.published += 1
    else if (p.status === 'rejected') out.rejected += 1
    else out.pending_review += 1
  }
  return out
}

/** How complete tags/solutions look — used to prefer the fresher item cache over a stale memoryRoot. */
function officialPyqPaperFillScore(paper) {
  const qs = Array.isArray(paper?.questions) ? paper.questions : []
  let score = 0
  let newestEdit = 0
  for (const q of qs) {
    if (!q || typeof q !== 'object') continue
    if (String(/** @type {any} */ (q).solution ?? '').trim().length >= 40) score += 4
    if (String(/** @type {any} */ (q).chapter ?? '').trim() && !/^general$/i.test(String(/** @type {any} */ (q).chapter))) {
      score += 2
    }
    if (String(/** @type {any} */ (q).topic ?? '').trim()) score += 1
    newestEdit = Math.max(newestEdit, Number(/** @type {any} */ (q).adminEditedAt) || 0)
  }
  return score * 1e13 + newestEdit
}

/** @param {string} id */
export function getOfficialPyqPendingPaper(id) {
  const needle = String(id ?? '').trim()
  if (!needle) return null
  const light = readLightPaper(needle)
  if (memoryRoot) {
    const found = memoryRoot.papers.find((p) => p.id === needle) ?? null
    if (found && light && officialPyqPaperFillScore(light) > officialPyqPaperFillScore(found)) {
      const idx = memoryRoot.papers.findIndex((p) => p.id === needle)
      const fatNotes = String(found.notes ?? '')
      const lightNotes = String(light.notes ?? '')
      // Item-key "light" notes are summary-only; never let them wipe OCR stored in fat notes.
      const merged = {
        ...found,
        ...light,
        notes: fatNotes.length >= lightNotes.length ? fatNotes : lightNotes,
        preparedText: String(found.preparedText ?? '').trim() || String(light.preparedText ?? ''),
        questions: Array.isArray(light.questions) ? light.questions : found.questions,
      }
      if (idx >= 0) memoryRoot.papers[idx] = merged
      rememberPaper(merged)
      return merged
    }
    if (found) {
      rememberPaper(found)
      return found
    }
  }
  if (light) {
    if (String(light.preparedText ?? '').trim().length >= 80) return light
    // Light preview rows omit OCR; pull preparedText from the fat store when present.
    try {
      const found = loadRoot().papers.find((p) => p.id === needle)
      const ocr = String(found?.preparedText ?? '').trim()
      if (ocr.length >= 80) {
        const merged = { ...found, ...light, preparedText: ocr, questions: light.questions }
        rememberPaper(merged)
        return merged
      }
    } catch {
      /* keep light */
    }
    return light
  }
  const cached = memoryPaperById?.get(needle)
  if (cached && String(cached.preparedText ?? '').trim()) return cached
  const papers = loadRoot().papers
  return papers.find((p) => p.id === needle) ?? cached ?? null
}

/**
 * Preview/Open path — one paper’s questions, no fat-store JSON.parse when an item key exists.
 * @param {string} id
 */
export function getOfficialPyqPendingPreviewPaper(id) {
  const needle = String(id ?? '').trim()
  if (!needle) return null
  const cached = memoryPaperById?.get(needle)
  if (cached && countFilledOfficialPyqQuestions(cached.questions) >= 8) {
    return paperToLightRecord(cached)
  }
  const light = readLightPaper(needle)
  if (light) {
    if (countFilledOfficialPyqQuestions(light.questions) >= 8) return light
    const hint = officialPyqPaperQuestionCount(light)
    if (hint >= 8 || light.hasOcr === true) {
      const recovered = recoverOfficialPyqQuestionsFromStore(needle)
      if (countFilledOfficialPyqQuestions(recovered) >= 8) {
        const restored = { ...light, questions: recovered, questionCount: recovered.length }
        rememberPaper(restored)
        return paperToLightRecord(restored)
      }
    }
    return light
  }
  if (memoryRoot) {
    const found = memoryRoot.papers.find((p) => p.id === needle) ?? null
    if (found) {
      writeLightPaper(found)
      return paperToLightRecord(found)
    }
    return null
  }
  const full = getOfficialPyqPendingPaper(needle)
  return full ? paperToLightRecord(full) : null
}

/** Read preparedText from fat localStorage even when memoryRoot holds a light/stripped copy. */
function readPreparedTextFromFatStore(id) {
  const needle = String(id ?? '').trim()
  if (!needle || typeof localStorage === 'undefined') return ''
  try {
    const raw = localStorage.getItem(OFFICIAL_PYQ_PENDING_KEY)
    if (!raw || raw.length < 80) return ''
    const data = JSON.parse(raw)
    const papers = Array.isArray(data) ? data : Array.isArray(data?.papers) ? data.papers : []
    const found = papers.find((p) => p && String(p.id) === needle)
    return String(found?.preparedText ?? '').trim()
  } catch {
    return ''
  }
}

/**
 * Lean saves often clear preparedText and keep OCR only under notes markers
 * (--- prepared-ocr --- / --- vision-ocr --- / --- pdf-text ---).
 * @param {unknown} notes
 */
function ocrTextFromPaperNotes(notes) {
  const raw = String(notes ?? '').trim()
  if (raw.length < 80) return ''
  const markers = ['--- vision-ocr ---', '--- prepared-ocr ---', '--- pdf-text ---']
  for (const marker of markers) {
    const needle = `\n${marker}\n`
    const at = raw.toLowerCase().indexOf(needle.toLowerCase())
    if (at < 0) continue
    let body = raw.slice(at + needle.length)
    const next = body.search(/\n--- (?:prepared-ocr|pdf-text|vision-ocr) ---\n/i)
    if (next >= 0) body = body.slice(0, next)
    body = body.trim()
    if (body.length >= 80) return body
  }
  const imported = raw.match(/^Imported from [^\n]+\n\n/im)
  let body = imported ? raw.slice(imported.index + imported[0].length).trim() : raw
  body = body.replace(/^Extract summary:[^\n]+\s*/im, '').trim()
  if (body.length > 400 && !/^Imported from /i.test(body.slice(0, 80))) return body
  return ''
}

/** OCR blob only — idle List-I / figure restore. Never call from a tab click. */
export function getOfficialPyqPendingOcrText(id) {
  const needle = String(id ?? '').trim()
  if (!needle) return ''
  const cached = memoryPaperById?.get(needle)
  const fromCache = String(cached?.preparedText ?? '').trim()
  if (fromCache.length >= 80) return fromCache
  const full = getOfficialPyqPendingPaper(needle)
  const fromFull = String(full?.preparedText ?? '').trim()
  if (fromFull.length >= 80) return fromFull
  // Preview remembers a light copy without preparedText; OCR may still sit on the item
  // key (legacy) or the fat pending store — needed to restore missing figures (Q59/Q73).
  try {
    const light = readLightPaper(needle)
    const fromLight = String(light?.preparedText ?? '').trim()
    if (fromLight.length >= 80) {
      if (cached) rememberPaper({ ...cached, preparedText: fromLight })
      return fromLight
    }
  } catch {
    /* optional */
  }
  try {
    const found = loadRoot().papers.find((p) => p.id === needle)
    const fromRoot = String(found?.preparedText ?? '').trim()
    if (fromRoot.length >= 80) {
      rememberPaper({ ...(cached || found || { id: needle }), preparedText: fromRoot })
      return fromRoot
    }
  } catch {
    /* fall through — memoryRoot may be a stripped light copy */
  }
  const fromFat = readPreparedTextFromFatStore(needle)
  if (fromFat.length >= 80) {
    rememberPaper({ ...(cached || full || { id: needle }), preparedText: fromFat })
    if (memoryRoot?.papers) {
      const idx = memoryRoot.papers.findIndex((p) => p.id === needle)
      if (idx >= 0) {
        memoryRoot.papers[idx] = { ...memoryRoot.papers[idx], preparedText: fromFat }
      }
    }
    return fromFat
  }
  // Last resort: OCR lived only in notes after lean / ocrStoredApart saves.
  // Prefer the fattest notes copy (memory may hold a summary-only light merge).
  let notesBlob = String(full?.notes || cached?.notes || '')
  try {
    const idb = typeof indexedDB !== 'undefined' ? null : null
    void idb
  } catch {
    /* ignore */
  }
  if (notesBlob.length < 400) {
    try {
      const found = loadRoot().papers.find((p) => p.id === needle)
      const fatNotes = String(found?.notes ?? '')
      if (fatNotes.length > notesBlob.length) notesBlob = fatNotes
    } catch {
      /* optional */
    }
  }
  const fromNotes = ocrTextFromPaperNotes(notesBlob)
  if (fromNotes.length >= 80) {
    const base = { ...(cached || full || { id: needle }), preparedText: fromNotes, hasOcr: true, notes: notesBlob }
    rememberPaper(base)
    if (memoryRoot?.papers) {
      const idx = memoryRoot.papers.findIndex((p) => p.id === needle)
      if (idx >= 0) {
        memoryRoot.papers[idx] = {
          ...memoryRoot.papers[idx],
          preparedText: fromNotes,
          hasOcr: true,
          notes: notesBlob.length > String(memoryRoot.papers[idx].notes || '').length
            ? notesBlob
            : memoryRoot.papers[idx].notes,
        }
      }
    }
    return fromNotes
  }
  return ''
}

/** @param {string} sourceSlotId */
export function findOfficialPyqPendingBySourceSlot(sourceSlotId) {
  const id = String(sourceSlotId || '').trim()
  if (!id) return null
  return loadOfficialPyqPendingPapers().find((p) => p.sourceSlotId === id) ?? null
}

/**
 * @param {Omit<OfficialPyqPendingPaper, 'id' | 'importedAt' | 'status'> & {
 *   id?: string
 *   status?: OfficialPyqPaperStatus
 *   importedAt?: number
 * }} input
 * @returns {OfficialPyqPendingPaper}
 */
export function addOfficialPyqPendingPaper(input) {
  const root = loadRoot()
  const now = Date.now()
  const exam = /** @type {OfficialPyqPendingPaper['exam']} */ (input.exam || 'jee-main')
  const year = Number(input.year)
  if (!Number.isFinite(year) || year < 2000) {
    throw new Error('Year is required (e.g. 2024).')
  }
  const other = isOtherPaper(input)
  const book = isBookPaper(input)
  const paperName = normalizeOtherPaperName(input.paperName)
  if (other && !paperName) throw new Error('Type the name of this paper. It cannot be empty.')
  if (book && !String(input.bookId || '').trim()) throw new Error('A book part needs its book id.')
  const incoming = Array.isArray(input.questions) ? input.questions : []
  const questions =
    String(input.status ?? 'pending_review') === 'pending_review'
      ? cleanOfficialPyqQuestionList(incoming, String(input.preparedText ?? ''))
      : incoming
  const uniq = `${now}-${Math.random().toString(36).slice(2, 9)}`
  const session = !other && input.session ? String(input.session) : undefined
  const slug = paperName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  const paperId = String(
    input.paperId ||
      (book
        ? `book-${String(input.bookId).trim()}-${slug || uniq}`
        : other
          ? `other-${slug || uniq}`
          : `${exam}-${year}-${String(session || 'paper')
              .toLowerCase()
              .replace(/\s+/g, '-')}`),
  )
  /** @type {OfficialPyqPendingPaper} */
  const draft = {
    ...(other ? { paperKind: book ? 'book' : 'other', paperName, ...bookPaperFields(input) } : {}),
    id: String(input.id ?? `opyq-${uniq}`),
    exam,
    year,
    session,
    pyqDate: input.pyqDate ? String(input.pyqDate) : undefined,
    pyqShift:
      input.pyqShift === 1 || input.pyqShift === 2
        ? input.pyqShift
        : Number(input.pyqShift) === 1 || Number(input.pyqShift) === 2
          ? Number(input.pyqShift)
          : undefined,
    paperId,
    paperLabel: other
      ? paperName
      : String(input.paperLabel || '').trim() ||
        `${getOfficialPyqExamLabel(exam)} ${year}${session ? ` · ${session}` : ''}`,
    sourceUrl: input.sourceUrl ? String(input.sourceUrl) : undefined,
    sourceLabel: other
      ? String(input.sourceLabel || '').trim() || paperName
      : String(input.sourceLabel || 'Official source').trim() || 'Official source',
    sourceSlotId: input.sourceSlotId ? String(input.sourceSlotId) : undefined,
    status: input.status ?? 'pending_review',
    importedAt: input.importedAt ?? now,
    reviewedAt: input.reviewedAt,
    rejectReason: input.rejectReason,
    notes: input.notes,
    preparedText: input.preparedText ? String(input.preparedText) : undefined,
    expectedQuestionCount:
      Number(input.expectedQuestionCount) > 0 ? Number(input.expectedQuestionCount) : undefined,
    ...(Number(input.uploadConfirmedExpected) >= 8
      ? { uploadConfirmedExpected: Number(input.uploadConfirmedExpected) }
      : {}),
    questions,
  }

  const existing = findOfficialPyqPendingBySittingKey(draft)
  if (existing) {
    if (existing.status === 'published') {
      throw new Error(`“${existing.paperLabel}” is already published.`)
    }
    if (existing.status === 'approved') {
      throw new Error(`“${existing.paperLabel}” is already approved. Send it back to Pending first to upload it again.`)
    }
    const updated = updateOfficialPyqPendingPaper(existing.id, {
      ...draft,
      id: existing.id,
      importedAt: existing.importedAt,
      status: input.status ?? existing.status ?? 'pending_review',
      questions: questions.length ? questions : existing.questions,
    })
    if (!updated) throw new Error('Could not update existing pending paper.')
    return updated
  }

  forgetRemovedPaperId(draft.id)
  root.papers.unshift(draft)
  saveRoot({ papers: root.papers, updatedAt: now })
  return draft
}

/** Next SimilarN number for this published paper id. */
export function nextOfficialPyqReplicaNumber(parentPaperId) {
  const root = loadRoot()
  const parent = String(parentPaperId || '').trim()
  let max = 0
  for (const paper of root.papers || []) {
    if (String(paper?.replicaParentPaperId || '') !== parent) continue
    const match = String(paper.paperId || '').match(/-similar-(\d+)$/i)
    if (match) max = Math.max(max, Number(match[1]))
  }
  return max + 1
}

/**
 * A Hybrid AI replica sits in Pending review beside the published paper.
 * It does not replace that sitting and it is not approved.
 * @param {Partial<OfficialPyqPendingPaper> & { questions?: OfficialPyqPendingQuestion[], replicaParentPaperId?: string, replicaDifficultyOffset?: number }} input
 */
export function addOfficialPyqReplicaPendingPaper(input) {
  const now = Date.now()
  const uniq = `${now}-${Math.random().toString(36).slice(2, 8)}`
  const questions = Array.isArray(input?.questions) ? input.questions : []
  /** @type {OfficialPyqPendingPaper} */
  const paper = {
    id: String(input?.id || `opyq-replica-${uniq}`),
    exam: input.exam,
    year: Number(input.year),
    session: input.session ? String(input.session) : undefined,
    pyqDate: input.pyqDate ? String(input.pyqDate) : undefined,
    pyqShift: input.pyqShift,
    paperId: String(input.paperId || `replica-${uniq}`),
    paperLabel: String(input.paperLabel || 'Similar paper'),
    sourceLabel: String(input.sourceLabel || 'Hybrid AI replica'),
    status: 'pending_review',
    importedAt: now,
    notes: input.notes ? String(input.notes) : undefined,
    questions,
    aiReplicaPaper: true,
    replicaParentPaperId: input.replicaParentPaperId ? String(input.replicaParentPaperId) : undefined,
    replicaDifficultyOffset: Number(input.replicaDifficultyOffset),
    questionCount: questions.length,
  }
  const root = loadRoot()
  root.papers.unshift(paper)
  saveRoot({ papers: root.papers, updatedAt: now })
  return paper
}

/**
 * True once Approve has locked this paper’s question wording (Approved or Published).
 * Approved papers still take tag, answer, and solution saves through
 * allowPublishedQuestionWrite; Published papers take none.
 */
export function officialPyqQuestionsArePublishedLocked(paper) {
  const status = String(paper?.status ?? '')
  return status === 'approved' || status === 'published'
}

/** True when students are served this paper. */
export function officialPyqPaperIsPublished(paper) {
  return String(paper?.status ?? '') === 'published'
}

/** Why re-parse, heal, or a card edit cannot change this paper’s questions. */
export function officialPyqWordingLockedMessage(paper) {
  return officialPyqPaperIsPublished(paper)
    ? 'This paper is published. Unpublish it and send it back for review before re-parse or heal can change its questions.'
    : 'This paper is approved. Send it back for review before re-parse or heal can change its questions.'
}

/**
 * True when opening the page must not re-parse or heal this paper.
 * Published papers stay locked. A paper an admin sent back for review
 * keeps the published question copy until someone clicks Re-parse.
 */
export function officialPyqAutoRewriteBlocked(paper) {
  if (officialPyqQuestionsArePublishedLocked(paper)) return true
  return paper?.returnedFromPublished === true
}

/**
 * @param {string} id
 * @param {Partial<OfficialPyqPendingPaper> & { allowPublishedQuestionWrite?: boolean, releaseAdminEditIndexes?: number[], preserveUndo?: boolean }} updates
 */
export function updateOfficialPyqPendingPaper(id, updates) {
  const root = loadRoot()
  const idx = root.papers.findIndex((p) => p.id === id)
  if (idx === -1) return null
  const prev = root.papers[idx]
  const prevPublished = officialPyqPaperIsPublished(prev)
  // A published paper leaves only through Unpublish (→ approved). A stale pending copy
  // saved over it must not move it back to Pending or Rejected, nor carry its questions in.
  if (
    prevPublished &&
    updates &&
    Object.prototype.hasOwnProperty.call(updates, 'status') &&
    !officialPyqQuestionsArePublishedLocked({ status: updates.status })
  ) {
    const { status: _staleStatus, ...rest } = updates
    updates = rest
  }
  const unlocking =
    !prevPublished &&
    updates &&
    Object.prototype.hasOwnProperty.call(updates, 'status') &&
    !officialPyqQuestionsArePublishedLocked({ status: updates.status })
  const wantsQuestions =
    updates && Object.prototype.hasOwnProperty.call(updates, 'questions')
  const publishedLocked =
    officialPyqQuestionsArePublishedLocked(prev) &&
    wantsQuestions &&
    !unlocking &&
    !(updates.allowPublishedQuestionWrite === true && String(prev.status) === 'approved')
  let nextQuestions = publishedLocked
    ? prev.questions
    : wantsQuestions
      ? keepAdminEditedOfficialPyqCards(
          prev.questions,
          keepOfficialPyqQuestionsIfEmptied(prev, updates.questions, {
            allowEmpty: updates.allowEmptyQuestions === true,
          }),
          { release: Array.isArray(updates.releaseAdminEditIndexes) ? updates.releaseAdminEditIndexes : [] },
        )
      : prev.questions
  const {
    allowEmptyQuestions: _allowEmptyQuestions,
    allowPublishedQuestionWrite: _allowPublishedQuestionWrite,
    releaseAdminEditIndexes: _releaseAdminEditIndexes,
    preserveUndo: _preserveUndo,
    replaceNotes: _replaceNotes,
    ...safeUpdates
  } = updates || {}
  const adminFacts = Object.prototype.hasOwnProperty.call(safeUpdates, 'adminFacts')
    ? safeUpdates.adminFacts
    : prev.adminFacts
  if (wantsQuestions && !publishedLocked && adminFacts?.confirmedAt) {
    const ocr =
      String(safeUpdates.preparedText ?? '').trim() ||
      String(prev.preparedText ?? '').trim() ||
      String(memoryPaperById?.get(prev.id)?.preparedText ?? '')
    nextQuestions = alignQuestionsToAdminFactSlots(nextQuestions, adminFacts, ocr)
  }
  if (
    wantsQuestions &&
    !publishedLocked &&
    String(prev.status) === 'pending_review' &&
    (!updates.status || String(updates.status) === 'pending_review') &&
    updates.preserveUndo !== true
  ) {
    nextQuestions = keepDuplicateOptionsRemoved(prev.questions, nextQuestions)
    nextQuestions = keepBookletCleanupOnSave(
      prev.questions,
      nextQuestions,
      () => getOfficialPyqPendingOcrText(id) || String(prev.preparedText ?? ''),
    )
    nextQuestions = keepPrintedTextOnSave(
      prev.questions,
      nextQuestions,
      () => getOfficialPyqPendingOcrText(id) || String(prev.preparedText ?? ''),
    )
  }
  const nextNotes = Object.prototype.hasOwnProperty.call(safeUpdates, 'notes')
    ? String(safeUpdates.notes ?? '')
    : String(prev.notes ?? '')
  const prevNotes = String(prev.notes ?? '')
  let keepNotes = prevNotes.length > nextNotes.length ? prevNotes : nextNotes
  if (String(prev.status) === 'pending_review' && (!updates?.status || String(updates.status) === 'pending_review')) {
    if (updates?.replaceNotes === true && nextNotes) keepNotes = nextNotes
    keepNotes = compactOfficialPyqNotes(keepNotes)
  }
  const nextPrepared = Object.prototype.hasOwnProperty.call(safeUpdates, 'preparedText')
    ? String(safeUpdates.preparedText ?? '')
    : String(prev.preparedText ?? '')
  const prevPrepared = String(prev.preparedText ?? '')
  // Never shrink a real Mathpix OCR blob to shorter pdf-text / notes fallback
  // (that scramble figures and end-section Sol. crops). A re-import that also
  // sends questions may intentionally replace OCR with a shorter scan.
  const forceOcrReplace = safeUpdates.replacePreparedText === true
  const reimportWithQuestions =
    Object.prototype.hasOwnProperty.call(safeUpdates, 'preparedText') &&
    Object.prototype.hasOwnProperty.call(updates || {}, 'questions') &&
    Array.isArray(updates?.questions) &&
    updates.questions.length >= 8
  const keepPrepared =
    forceOcrReplace || reimportWithQuestions
      ? nextPrepared || prevPrepared
      : prevPrepared.length >= 80 && nextPrepared.length > 0 && nextPrepared.length < prevPrepared.length
        ? prevPrepared
        : nextPrepared || prevPrepared
  const {
    replacePreparedText: _replacePreparedText,
    ...safeUpdatesWithoutOcrForce
  } = safeUpdates
  root.papers[idx] = {
    ...prev,
    ...safeUpdatesWithoutOcrForce,
    questions: nextQuestions,
    id: prev.id,
    notes: keepNotes,
    ...(keepPrepared ? { preparedText: keepPrepared, hasOcr: true } : {}),
  }
  try {
    saveRoot({ papers: root.papers, updatedAt: Date.now() })
  } catch {
    return null
  }
  const saved = memoryRoot?.papers?.find((paper) => paper.id === prev.id) || root.papers[idx]
  writeLightPaper(saved)
  return saved
}

/**
 * Paper-level fields for many papers in one save. Never touches questions, status, or id.
 * @param {Record<string, Partial<OfficialPyqPendingPaper>>} patchById
 * @returns {number} papers changed
 */
export function updateOfficialPyqPendingPapersMeta(patchById) {
  const root = loadRoot()
  let changed = 0
  const papers = root.papers.map((paper) => {
    const patch = patchById?.[paper.id]
    if (!patch || typeof patch !== 'object') return paper
    const { questions: _questions, status: _status, id: _id, ...safe } = patch
    changed += 1
    return { ...paper, ...safe }
  })
  if (!changed) return 0
  saveRoot({ papers, updatedAt: Date.now() })
  return changed
}

/** @param {string} id */
export function removeOfficialPyqPendingPaper(id) {
  const root = loadRoot()
  const removed = root.papers.filter((p) => p.id === id)
  const next = root.papers.filter((p) => p.id !== id)
  if (!removed.length) return false
  try {
    saveRoot({ papers: next, updatedAt: Date.now() })
  } catch {
    return false
  }
  forgetRemovedPapers(removed)
  return true
}

/** Remove papers from every store: memory, item keys, IndexedDB, and future restores. */
function forgetRemovedPapers(papers) {
  rememberRemovedPapers(papers)
  const ids = papers.map((p) => String(p.id))
  forgetPaperRecords(ids)
  void deleteOfficialPyqPapersFromIdb(ids)
}

/**
 * Remove every queue row for the same sitting (all duplicates).
 * @param {Partial<OfficialPyqPendingPaper> & { exam?: string, year?: number }} match
 */
export function removeOfficialPyqPendingSitting(match) {
  const key = officialPyqSittingKey(match)
  const root = loadRoot()
  const removedPapers = root.papers.filter((p) => officialPyqSittingKey(p) === key)
  const next = root.papers.filter((p) => officialPyqSittingKey(p) !== key)
  const removed = root.papers.length - next.length
  if (!removed) return { ok: false, removed: 0 }
  try {
    saveRoot({ papers: next, updatedAt: Date.now() })
  } catch (e) {
    return {
      ok: false,
      removed: 0,
      error: e instanceof Error ? e.message : 'Could not save after remove.',
    }
  }
  forgetRemovedPapers(removedPapers)
  return { ok: true, removed }
}

/** Collapse duplicate sittings already in storage. @returns {number} rows removed */
export function dedupeOfficialPyqPendingPapers() {
  const root = loadRoot()
  const before = root.papers.length
  const papers = normalizeOfficialPyqPendingPapers(root.papers)
  if (papers.length === before) return 0
  saveRoot({ papers, updatedAt: Date.now() })
  return before - papers.length
}

export function clearOfficialPyqPendingPapers() {
  memoryRoot = { papers: [], updatedAt: Date.now() }
  memorySummaries = []
  forgetAllPaperRecords()
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(OFFICIAL_PYQ_PENDING_KEY)
      localStorage.removeItem(OFFICIAL_PYQ_PENDING_LIST_KEY)
    }
    if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(OFFICIAL_PYQ_PENDING_BACKUP_KEY)
  } catch {
    /* ignore */
  }
}

/** Drop in-memory cache and re-read localStorage (after external snapshot restore). */
export function reloadOfficialPyqPendingFromStorage() {
  memoryRoot = null
  memorySummaries = null
  memoryPaperById = new Map()
  return loadRoot()
}

/** @param {'official' | 'other' | 'all'} [kind] */
export function countOfficialPyqPendingReview(kind = 'all') {
  return countOfficialPyqPendingByStatus(kind).pending_review
}

/**
 * Build a pending paper shell from a curated source slot (questions empty until upload).
 * @param {import('../data/officialPyqSources').OfficialPyqSourceSlot} slot
 * @param {OfficialPyqPendingQuestion[]} [questions]
 */
export function pendingPaperFromSourceSlot(slot, questions = []) {
  return addOfficialPyqPendingPaper({
    exam: slot.exam,
    year: slot.year,
    session: slot.session,
    pyqDate: slot.pyqDate,
    pyqShift: slot.pyqShift,
    paperId: `${slot.exam}-${slot.year}-${slot.id}`,
    paperLabel: slot.paperLabel,
    sourceUrl: slot.sourceUrl,
    sourceLabel: slot.sourceLabel,
    sourceSlotId: slot.id,
    notes: slot.downloadHint,
    questions,
    status: 'pending_review',
  })
}
