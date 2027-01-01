import { memoizeText } from './textMemo.js'
import { bookletKey, bookletMatchListFix, letteredListBeforeNumberedOptions, withoutBookletAdvertisements } from './officialPyqBookletCleanup.js'
/**
 * A coaching institute's solutions PDF (Allen, Resonance, FIITJEE…) added to an Official PYQ paper.
 * Read with Mathpix like an answer file; the PDF is kept on the helper beside the original.
 * - The official key wins: an answer printed on the paper, typed by an admin, or edited by hand is
 *   never changed. A different institute answer is noted on the card for the Quality check.
 * - A card with no answer (or only an AI one) takes the institute answer.
 * - On upload, every usable institute solution is kept (Mathpix first; PDF text salvaged when
 *   readable). Hybrid AI / draft solutions are replaced. Unreadable PDF-font junk is skipped.
 * - Each stem is checked against the institute's copy of the question (no Gemini).
 * Students see these answers and solutions like any other.
 */
import { endKeyAnswerFields } from './printedEndSolutions.js'
import { isJeeMain75, jeeMainFollowsPrintedNumbering, jeeMainQuestionTotal } from './officialPyqMainPattern.js'
import {
  INSTITUTE_NOTE_FIELDS,
  cleanInstituteSolutionBody,
  instituteAnswerAgrees,
  instituteAnswerText,
  instituteSolutionDisplayScore,
  instituteSolutionIsUsable,
  instituteSolutionLooksLikeRawPdf,
  instituteSolutionLooksPoorForStudents,
  healInstituteSolutionMath,
  instituteStemOnly,
  instituteSubjectHeading,
  instituteTextDifference,
  pdfTextIsMathFontJunk,
  peelGluedNextPassageFromSolution,
  pickInstituteSolutionsText,
  readInstituteSolutions,
  salvageInstituteSolutionBody,
} from './instituteSolutionsParse.js'
import { buildPaperFacts } from './officialPyqPaperFacts.js'
import { withFactType } from './matrixGridPyq.js'
import { officialPyqStoredOcrTextLocal } from './officialPyqLocalReparse.js'
import { cleanMathpixCardText, preCleanMathpixOcr } from './mathpixCleanPipeline.js'
import { wrapBareLatexRuns } from './wrapBareLatexRuns.js'
import { mathDrawFailure } from './mathDrawCheck.js'
import { visibleLatexSourceHits } from './visibleLatexSource.js'
import {
  instituteOptionOrder,
  instituteOptionsOf,
  lineLabelledLetterOptions,
  mapInstituteAnswerLetters,
  matchInstituteEntries,
  repairInstituteCardOptions,
  unlabeledFigureOptions,
} from './instituteSolutionsMatch.js'
import {
  officialPyqCardAnswerIsKept,
  saveOfficialPyqPaperSource,
} from './officialPyqPendingFill.js'
import {
  looksLikeWorkedSolutionStem,
  officialPyqQuestionsHaveCrossSubjectReprints,
} from './pyqGeminiExtract.js'
import {
  getOfficialPyqPendingOcrText,
  getOfficialPyqPendingPaper,
  isOtherPaper,
  updateOfficialPyqPendingPaper,
} from './officialPyqPendingStore.js'
import {
  isOfficialPyqPlaceholder,
  listOfficialPyqMissingSlots,
  mergeOfficialPyqQuestionsBySlot,
  officialPyqSlotNumber,
  reserveOfficialPyqMissingSlots,
} from './officialPyqMissingSlots.js'
import {
  alignQuestionsToAdminFactSlots,
  enforceAdminFactsOnQuestions,
  validateAdminFacts,
} from './officialPyqAdminFacts.js'
import { isMatrixGridCard } from './matrixGridPyq.js'
import { solutionIsOnlyPrintedKeyLine } from './printedAnswerKey.js'
import { keepMathpixPicturesLocal, mathpixPictureLinksIn } from './mathpixLocalPictures.js'
import { isOriginalCropUrl, keepOriginalPageFigures, ORIGINAL_CROP_URL_PREFIX } from './mathpixMedia.js'
import { recoverOptionsFromStem } from './mathpixQuestionSplit.js'
import { applyCheapOfficialPyqCardRepairs } from './officialPyqCheapLocalRepair.js'
import {
  flattenTabularMatchLists,
  parseMatchingListForDisplay,
  relabelLetteredListIRows,
  rewriteLatexItemLabels,
} from './parseMatchingListDisplay.js'
import { tidyMatchListText } from './matchListTidy.js'

const ANSWER_FIELDS = [
  'correctIndex',
  'correctIndices',
  'correctInteger',
  'correctNumerical',
  'numericalTolerance',
  'numericalAlternatives',
  'correctIndicesAlternatives',
]

/** Solutions the institute's worked solution may replace. */
const REPLACEABLE_SOLUTION_SOURCES = new Set(['hybrid_ai', 'ai_generated', 'draft', 'institute'])

const LINKS_PER_REQUEST = 200

const SOLUTION_FIGURE_RE =
  /\\includegraphics|!\[[^\]]*\]\(|\/api\/official-pyq\/original\/crops\/|cdn\.mathpix\.com/i

/** Default JEE Advanced subject order when OCR / facts omit one. */
const ADVANCED_SUBJECT_ORDER = ['physics', 'chemistry', 'mathematics']

/**
 * Sort institute entry keys as Physics → Chemistry → Mathematics, then printed number.
 * Sorting by printed number alone mixes Q.1 of every subject together (2021 P1 scramble).
 * @param {string} keyA
 * @param {string} keyB
 * @param {string[]} subjectOrder
 */
function compareInstituteEntryKeys(keyA, keyB, subjectOrder = ADVANCED_SUBJECT_ORDER) {
  const parse = (key) => {
    const s = String(key ?? '')
    const at = s.lastIndexOf(':')
    const subject = at > 0 ? s.slice(0, at).toLowerCase() : ''
    const n = Number(at > 0 ? s.slice(at + 1) : s.replace(/^#\d+:/, '')) || 0
    const seg = /^#(\d+):/.test(s) ? Number(RegExp.$1) : -1
    return { subject, n, seg }
  }
  const a = parse(keyA)
  const b = parse(keyB)
  const order = Array.isArray(subjectOrder) && subjectOrder.length ? subjectOrder : ADVANCED_SUBJECT_ORDER
  const ia = a.subject ? order.indexOf(a.subject) : -1
  const ib = b.subject ? order.indexOf(b.subject) : -1
  const ra = ia >= 0 ? ia : 50 + Math.max(0, a.seg)
  const rb = ib >= 0 ? ib : 50 + Math.max(0, b.seg)
  if (ra !== rb) return ra - rb
  return a.n - b.n
}

/**
 * Continuous pyqSlot for a restart-numbered Advanced paper (Phys 1–19, Chem 1–19, Math 1–19 → 1–57).
 * Prefers confirmed admin fact slots; else packs by subject order × per-subject count.
 * @param {string} subject
 * @param {number} printed
 * @param {{
 *   adminFacts?: any,
 *   subjectOrder?: string[],
 *   perSubject?: Map<string, number>,
 *   exam?: string,
 * }} ctx
 */
/** Booklet headings in the order the OCR prints them. */
export function instituteBookletSubjectOrder(ocr) {
  const order = []
  for (const line of String(ocr ?? '').split(/\n/)) {
    const probe = line.replace(/^\\(?:sub)*section\*?\{([\s\S]*)\}$/, '$1').trim()
    const name = instituteSubjectHeading(probe)
    if (name && !order.includes(name)) order.push(name)
  }
  return order
}

/**
 * Rebuild when a booklet paper is short, or Chemistry/Maths sat in the Physics slots
 * because a FIITJEE title heading was not read as Physics.
 * @param {any} paper
 * @param {unknown} ocr
 */
export function instituteBookletRebuildNeeded(paper, ocr) {
  if (!ocrLooksLikeInstituteSolutionsBooklet(ocr)) return false
  const questions = Array.isArray(paper?.questions) ? paper.questions : []
  const filled = questions.filter((q) => q && !isOfficialPyqPlaceholder(q) && String(q?.text ?? '').trim())
  const expected = Math.max(
    Math.floor(Number(paper?.adminFacts?.totalQuestions) || 0),
    Math.floor(Number(paper?.uploadConfirmedExpected) || 0),
    Math.floor(Number(paper?.expectedQuestionCount) || 0),
  )
  if (expected >= 8 && filled.length !== expected) return true
  const heads = instituteBookletSubjectOrder(ocr)
  if (heads.length < 2) return false
  const have = new Set(filled.map((q) => String(q?.subject ?? '').trim().toLowerCase()).filter(Boolean))
  if (heads.some((s) => !have.has(s))) return true
  const first = String(filled[0]?.subject ?? '').trim().toLowerCase()
  if (jeeMainFollowsPrintedNumbering(paper, filled)) return false
  return Boolean(first && first !== heads[0])
}

function namedSubjectOfKey(key) {
  const s = String(key ?? '')
  if (!s.includes(':') || s.startsWith('#')) return ''
  return s.slice(0, s.lastIndexOf(':')).toLowerCase()
}

function fillUnkeyedSubjectCounts(read, subjectOrder, perSubject) {
  const missing = subjectOrder.find((s) => !perSubject.has(s))
  if (!missing) return missing
  let max = 0
  let any = false
  for (const key of read.entries.keys()) {
    if (!String(key).startsWith('#')) continue
    any = true
    max = Math.max(max, Number(String(key).split(':').pop()) || 0)
  }
  if (any && max > 0) perSubject.set(missing, max)
  return any ? missing : ''
}

function subjectForInstituteKey(key, inferred) {
  return namedSubjectOfKey(key) || (String(key).startsWith('#') ? inferred : '')
}

function bookletSubjectOrder(paper, read, ocr) {
  if (paper?.adminFacts?.confirmedAt && Array.isArray(paper.adminFacts.subjectOrder) && paper.adminFacts.subjectOrder.length) {
    return paper.adminFacts.subjectOrder.map((s) => String(s || '').toLowerCase()).filter(Boolean)
  }
  const heads = instituteBookletSubjectOrder(ocr)
  const fromRead = Array.isArray(read?.subjects) ? read.subjects.map((s) => String(s || '').toLowerCase()).filter(Boolean) : []
  if (heads.length >= 2 && (fromRead.length < heads.length || heads.some((s) => !fromRead.includes(s)))) return heads
  if (fromRead.length) return fromRead
  if (heads.length) return heads
  return ADVANCED_SUBJECT_ORDER
}

/** Slot types from the scan instructions, carrying the last named subject forward. */
function scanSlotPlan(ocr) {
  let facts
  try {
    facts = buildPaperFacts(ocr)
  } catch {
    return []
  }
  if (!facts?.known || !Array.isArray(facts.sections)) return []
  /** @type {{ subject: string, type: string }[]} */
  const slots = []
  let subject = ''
  for (const sec of facts.sections) {
    if (sec?.subject) subject = String(sec.subject).toLowerCase()
    const count = Math.floor(Number(sec?.count) || 0)
    for (let i = 0; i < count; i += 1) slots.push({ subject, type: String(sec?.type || '') })
  }
  return slots
}

function stampBookletScanFacts(questions, ocr, paper) {
  if (paper?.adminFacts?.confirmedAt) return questions
  const plan = scanSlotPlan(ocr)
  if (plan.length !== questions.length) return questions
  return questions.map((q, i) => {
    if (!q || q.placeholder === true || q.adminApproved === true) return q
    const slot = plan[i]
    if (!slot) return q
    let next = q
    if (slot.subject && String(q.subject || '').toLowerCase() !== slot.subject) {
      next = { ...next, subject: slot.subject, subjectSource: 'institute_ocr' }
    }
    if (slot.type) next = withFactType(next, slot.type)
    return next
  })
}

function continuousSlotForInstituteEntry(subject, printed, ctx = {}) {
  const n = Number(printed) || 0
  if (!(n > 0)) return 0
  const sub = String(subject || '').trim().toLowerCase()
  const admin = ctx.adminFacts
  if (admin?.confirmedAt && Array.isArray(admin.subjectOrder)) {
    // Restart facts: each subject's printed 1..k maps onto that block in subjectOrder.
    const order = admin.subjectOrder.map((s) => String(s || '').toLowerCase()).filter(Boolean)
    // "Same pattern for every subject" leaves a stale bySubject table behind (2020 P1:
    // rows 1–6 each, so Chemistry landed on slot 7). Count the validated slots instead.
    const { errors, slots } = validateAdminFacts(admin)
    if (sub && order.includes(sub) && !errors.length && slots.length) {
      const before = new Set(order.slice(0, order.indexOf(sub)))
      const offset = slots.filter((s) => before.has(String(s?.subject || '').toLowerCase())).length
      const own = slots.filter((s) => String(s?.subject || '').toLowerCase() === sub).length
      if (n <= own) return offset + n
    }
    const bySub =
      admin.samePattern === false && admin.bySubject && typeof admin.bySubject === 'object' ? admin.bySubject : null
    if (sub && order.includes(sub) && bySub?.[sub]) {
      let offset = 0
      for (const s of order) {
        if (s === sub) break
        const rows = Array.isArray(bySub[s]?.rows) ? bySub[s].rows : []
        const maxTo = rows.reduce((m, r) => Math.max(m, Number(r?.to) || 0), 0)
        offset += maxTo > 0 ? maxTo : Number(ctx.perSubject?.get(s)) || 0
      }
      return offset + n
    }
    if (Number(admin.totalQuestions) > 0 && admin.numbering !== 'restart' && !sub) {
      return n
    }
  }
  // JEE Main: continuous 1–90 by printed number.
  if (ctx.exam === 'jee-main') return n
  if (!sub) return n
  const order =
    Array.isArray(ctx.subjectOrder) && ctx.subjectOrder.length
      ? ctx.subjectOrder.map((s) => String(s || '').toLowerCase())
      : ADVANCED_SUBJECT_ORDER
  let offset = 0
  for (const s of order) {
    if (s === sub) return offset + n
    offset += Number(ctx.perSubject?.get(s)) || 0
  }
  return n
}

/** @param {unknown} name */
export function cleanInstituteName(name) {
  return String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)
}

/** True when the solution already shows a picture (Mathpix or a local crop). */
export function instituteSolutionHasFigure(text) {
  return SOLUTION_FIGURE_RE.test(String(text ?? ''))
}

/**
 * Put a local crop URL into a solution that Mathpix left without a drawing.
 * Prefers the empty `$ $ $$` hole FIITJEE leaves where the figure was; otherwise after the
 * first display block, otherwise at the end.
 * @param {unknown} solution @param {string} url
 */
export function injectInstituteSolutionFigure(solution, url) {
  const src = String(url ?? '').trim()
  if (!src || (!isOriginalCropUrl(src) && !src.startsWith(ORIGINAL_CROP_URL_PREFIX) && !/^https?:\/\//i.test(src))) {
    return String(solution ?? '')
  }
  let s = String(solution ?? '')
  if (!s.trim() || instituteSolutionHasFigure(s)) return s
  const fig = `\\includegraphics{${src}}`
  // FIITJEE/Mathpix leave `$ $ $ $$…` (empty dollars then a real display) where the drawing was.
  const withHole = s.replace(/(?:\$\s+){2,}(?=\$\$)/, `\n\n${fig}\n\n`)
  if (withHole !== s) return withHole.trim()
  const display = s.match(/\$\$[\s\S]*?\$\$/)
  if (display && display.index != null) {
    const at = display.index + display[0].length
    return `${s.slice(0, at).trim()}\n\n${fig}\n\n${s.slice(at).trim()}`.trim()
  }
  return `${s.trim()}\n\n${fig}`
}

/**
 * Match crop metadata from the helper to a card (subject + printed number).
 * @param {any} q
 * @param {{ number?: number, subject?: string | null, url?: string }} fig
 */
function figureMatchesCard(q, fig) {
  const n = Number(fig?.number)
  const printed = Number(q?.printedNumber ?? q?.questionNumber)
  if (!n || printed !== n) return false
  const want = String(fig?.subject ?? '')
    .trim()
    .toLowerCase()
  if (!want) return true
  const have = String(q?.subject ?? '')
    .trim()
    .toLowerCase()
  return !have || have === want || have.startsWith(want) || want.startsWith(have)
}

/** The card's answer is the official key: printed on the paper, typed or edited by an admin. @param {any} q */
function hasOfficialAnswer(q) {
  if (q?.bonusMarksToAll === true || q?.zeroMarksToAll === true) return true
  return officialPyqCardAnswerIsKept(q) && q?.answerSource !== 'institute'
}

/** A worked solution that names options by letter reads wrong once the options are in another order. */
const NAMES_OPTION_RE = /\(\s*[A-D]\s*\)|\b(?:option|choice)s?\s*\(?\s*[A-D]\b/i

/** @param {any} q */
function takesNothing(q) {
  return !q || typeof q !== 'object' || isOfficialPyqPlaceholder(q) || !String(q.text ?? q.stem ?? '').trim()
}

/** @param {any} q */
function hasOptions(q) {
  return (Array.isArray(q?.options) ? q.options : []).filter((o) => String(o ?? '').trim()).length >= 2
}

/** @param {any} q */
function solutionIsReplaceable(q) {
  const current = String(q?.solution ?? '').trim()
  if (!current || solutionIsOnlyPrintedKeyLine(current)) return true
  // Official paper solution stays; PDF-font junk may still be upgraded by Mathpix.
  if (String(q?.solutionSource ?? '') === 'from_paper' && !instituteSolutionLooksLikeRawPdf(current)) return false
  if (instituteSolutionLooksLikeRawPdf(current)) return true
  return REPLACEABLE_SOLUTION_SOURCES.has(String(q?.solutionSource ?? ''))
}

/**
 * Clear institute / draft solutions that still look like font junk or broken OCR so Hybrid AI
 * can write proper ones. Good Mathpix institute solutions are kept.
 * @param {string} paperId
 * @returns {{ ok: boolean, cleared: number, kept: number, error?: string }}
 */
/**
 * After Quality check auto-repair: clear solutions that are still unreadable so Hybrid AI
 * can fill the gaps. Covers coaching-institute PDFs, solutions on the same question PDF,
 * and a separate answer-key / solutions PDF (from_paper). Never clears a hand edit.
 */
export function clearPoorInstituteSolutionsForHybrid(paperId) {
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper) return { ok: false, cleared: 0, kept: 0, error: 'Paper not found.' }
  if (paper.status === 'published') {
    return { ok: false, cleared: 0, kept: 0, error: 'Unpublish first, then clear poor institute solutions.' }
  }
  let cleared = 0
  let kept = 0
  const questions = (Array.isArray(paper.questions) ? paper.questions : []).map((q) => {
    if (takesNothing(q)) return q
    const src = String(q?.solutionSource ?? '')
    const sol = String(q?.solution ?? '').trim()
    if (!sol) return q
    if (q?.adminEdited === true || src === 'manual' || src === 'admin_edit') {
      kept += 1
      return q
    }
    const clearable =
      src === 'institute' ||
      src === 'draft' ||
      src === 'ai_generated' ||
      src === 'from_paper' ||
      src === ''
    if (!clearable) {
      kept += 1
      return q
    }
    if (!instituteSolutionLooksPoorForStudents(sol)) {
      kept += 1
      return q
    }
    cleared += 1
    const next = { ...q, solution: '' }
    delete next.solutionSource
    delete next.solutionInstitute
    return next
  })
  if (!cleared) return { ok: true, cleared: 0, kept }
  const saved = updateOfficialPyqPendingPaper(paper.id, {
    questions,
    allowPublishedQuestionWrite: paper.status === 'approved',
  })
  if (!saved) return { ok: false, cleared: 0, kept, error: 'Could not save.' }
  return { ok: true, cleared, kept }
}

/** Mathpix-style clean so students see drawn maths, not raw commands (same idea as Official PYQ stems). */
function prepareInstituteSolutionForStore(raw) {
  // Prefer salvaged readable wording over clearing — maximize institute solutions on upload.
  const salvaged = salvageInstituteSolutionBody(raw)
  const cleaned = salvaged || cleanInstituteSolutionBody(raw)
  if (!cleaned) return ''
  if (instituteSolutionLooksLikeRawPdf(cleaned)) return ''
  try {
    const pre = preCleanMathpixOcr(cleaned)
    const formatted = cleanMathpixCardText(pre).trim() || pre.trim() || cleaned
    const wrapped = wrapBareLatexRuns(formatted).trim() || formatted
    try {
      return healInstituteSolutionMath(wrapped).trim() || wrapped
    } catch {
      return wrapped
    }
  } catch {
    return cleaned
  }
}

/**
 * Put an institute solutions file on a Pending or Approved Official PYQ paper.
 * @param {string} paperId
 * @param {string} text Mathpix text of the institute file
 * @param {{ institute: string, fileName?: string, pdfStored?: boolean, read?: ReturnType<typeof readInstituteSolutions> }} opts
 */
export function applyInstituteSolutionsToOfficialPyqPaper(paperId, text, opts) {
  const institute = cleanInstituteName(opts?.institute)
  if (!institute) return { ok: false, error: 'Type the institute name first (for example Allen or Resonance).' }
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper) return { ok: false, error: 'Paper not found.' }
  if (isOtherPaper(paper)) return { ok: false, error: 'Institute solutions are for Official PYQ papers.' }
  if (paper.status === 'published') {
    return { ok: false, error: 'This paper is published. Press Unpublish first, then add the institute solutions.' }
  }
  if (paper.status === 'rejected') return { ok: false, error: 'This paper is in Rejected. Move it back to Pending first.' }
  const cards = Array.isArray(paper.questions) ? paper.questions : []
  if (!cards.length) return { ok: false, error: 'This paper has no questions yet. Upload the paper first.' }
  const read =
    opts?.read?.entries?.size > 0 ? opts.read : readInstituteSolutions(text, { institute })
  if (!read?.entries?.size) {
    return {
      ok: false,
      error:
        'No answers or solutions were found in this file. Each question must start with its number, then "Ans. (B)" or "Sol. …".',
    }
  }

  // Cards split without a printed number are matched by their place in the paper.
  const numbered = cards.map((q, i) =>
    Number(q?.printedNumber ?? q?.questionNumber) > 0 ? q : { ...q, printedNumber: Number(q?.pyqSlot) || i + 1 },
  )
  const plan = matchInstituteEntries(numbered, read, { skip: takesNothing })
  let answers = 0
  let solutions = 0
  /** @type {Array<{ n: number, institute: string, official: string }>} */
  const disagreements = []
  /** @type {number[]} */
  const notFound = []
  /** @type {number[]} */
  const textDiffers = []
  /** @type {number[]} */
  const noAnswer = []
  /** @type {number[]} */
  const reordered = []
  /** @type {number[]} */
  const optionsUnmatched = []
  /** @type {Array<{ n: number, label: string, answer: string }>} */
  const unsure = []
  const unsureOf = new Map(plan.unsure.map((u) => [u.card, u]))

  const questions = cards.map((q, i) => {
    if (takesNothing(q)) return q
    const next = { ...q }
    for (const key of INSTITUTE_NOTE_FIELDS) delete next[key]
    const guess = unsureOf.get(i)
    if (guess) {
      next.instituteUnsureMatch = { label: guess.label, answer: guess.entry.answer || '' }
      unsure.push({ n: i + 1, label: guess.label, answer: guess.entry.answer || '' })
      // True unsure (no number agreement): do not fill a blank / Hybrid AI card — only upgrade
      // unreadable PDF-font junk. Number-agreed fuzzy wording is promoted in the matcher instead.
      const upgrade = prepareInstituteSolutionForStore(guess.entry?.solution)
      const current = String(q.solution ?? '').trim()
      if (
        upgrade &&
        instituteSolutionIsUsable(upgrade) &&
        instituteSolutionLooksLikeRawPdf(current) &&
        instituteSolutionDisplayScore(upgrade) > instituteSolutionDisplayScore(current) + 4
      ) {
        next.solution = upgrade
        next.solutionSource = 'institute'
        next.solutionInstitute = institute
        solutions += 1
      } else if (instituteSolutionLooksLikeRawPdf(current) && !instituteSolutionIsUsable(current)) {
        next.solution = ''
        delete next.solutionSource
        delete next.solutionInstitute
      }
      return next
    }
    const match = plan.matches[i]
    if (!match) {
      notFound.push(i + 1)
      return next
    }
    const entry = match.entry
    let answer = entry.answer
    let shuffled = false
    if (answer && entry.question && hasOptions(q) && !isMatrixGridCard(q) && /^(?:[A-H](?:, [A-H])*|[1-4])$/.test(answer)) {
      const order = instituteOptionOrder(entry.question, q.options)
      const mapped = order && 'order' in order ? mapInstituteAnswerLetters(answer, order.order) : answer
      if (!order || !mapped) {
        next.instituteOptionsUnmatched = answer
        optionsUnmatched.push(i + 1)
        answer = ''
      } else if ('order' in order) {
        shuffled = true
        reordered.push(i + 1)
        answer = mapped
      }
    }
    const fields = answer && !isMatrixGridCard(q) ? endKeyAnswerFields(answer, q) : null
    let answerDisagrees = false
    if (fields && hasOfficialAnswer(q)) {
      if (!instituteAnswerAgrees(q, fields)) {
        answerDisagrees = true
        next.instituteAnswerDisagrees = instituteAnswerText(fields)
        disagreements.push({ n: i + 1, institute: next.instituteAnswerDisagrees, official: instituteAnswerText(q) })
      }
    } else if (fields && q.adminEdited !== true) {
      const before = instituteAnswerText(q)
      for (const key of ANSWER_FIELDS) delete next[key]
      Object.assign(next, fields, { answerSource: 'institute', answerInstitute: institute })
      delete next.answerKeyReleased
      delete next.hybridAnswerDisagrees
      if (q.answerSource !== 'institute' || before !== instituteAnswerText(next)) answers += 1
    }
    // Options that do not line up block the letter answer only — the worked solution is still useful.
    const blockSolution =
      answerDisagrees || (shuffled && NAMES_OPTION_RE.test(String(entry.solution || '')))
    if (entry.solution && !blockSolution) {
      const solution = prepareInstituteSolutionForStore(entry.solution)
      const current = String(q.solution ?? '').trim()
      const fromPaper =
        String(q.solutionSource ?? '') === 'from_paper' &&
        !instituteSolutionLooksLikeRawPdf(current) &&
        instituteSolutionIsUsable(current)
      // On institute upload: keep every usable institute solution (replace Hybrid AI / junk).
      const better =
        solution &&
        instituteSolutionIsUsable(solution) &&
        !fromPaper &&
        (solutionIsReplaceable(q) ||
          !current ||
          instituteSolutionLooksLikeRawPdf(current) ||
          instituteSolutionDisplayScore(solution) > instituteSolutionDisplayScore(current) + 2)
      if (better) {
        if (current !== solution || q.solutionSource !== 'institute') solutions += 1
        next.solution = solution
        next.solutionSource = 'institute'
        next.solutionInstitute = institute
      } else if (
        instituteSolutionLooksLikeRawPdf(current) &&
        !instituteSolutionIsUsable(current) &&
        !fromPaper
      ) {
        // Drop unreadable PDF-font junk only — never wipe a usable Hybrid AI fill here.
        next.solution = ''
        delete next.solutionSource
        delete next.solutionInstitute
      }
    }
    if (entry.question && instituteTextDifference(q, entry.question)?.differs) {
      next.instituteQuestionText = entry.question
      textDiffers.push(i + 1)
    }
    if (!instituteAnswerText(next) && !isMatrixGridCard(next)) noAnswer.push(i + 1)
    return next
  })

  // Peel next shared passage glued under a prior Sol. (heading already cut in clean*).
  for (let i = 0; i < questions.length - 1; i += 1) {
    const q = questions[i]
    const nxt = questions[i + 1]
    if (!q || q.adminApproved === true) continue
    const nextPass = String(nxt?.passageText ?? '').trim()
    if (nextPass.length < 40) continue
    const rawSol = String(q.solution ?? '')
    const peeled = peelGluedNextPassageFromSolution(rawSol, nextPass)
    if (peeled === rawSol) continue
    const rawInst = String(q.solutionInstitute ?? '')
    questions[i] = {
      ...q,
      solution: peeled,
      ...(rawInst
        ? { solutionInstitute: peelGluedNextPassageFromSolution(rawInst, nextPass) }
        : {}),
    }
  }

  if (!plan.byContent && !plan.byNumber && !unsure.length) {
    return {
      ok: false,
      error:
        'The file was read, but none of its questions matched a question on this paper (by wording or by number). Nothing was changed.',
    }
  }
  const counts = {
    byContent: plan.byContent,
    byNumber: plan.byNumber,
    unmatched: plan.unmatched,
    unsure,
    reordered,
    optionsUnmatched,
  }
  const summary = {
    institute,
    fileName: String(opts?.fileName || '').trim() || undefined,
    at: Date.now(),
    pdfStored: opts?.pdfStored === true,
    layout: read.layout,
    answers,
    solutions,
    disagreements: disagreements.map((d) => d.n),
    notFound,
    textDiffers,
    byContent: plan.byContent,
    byNumber: plan.byNumber,
    unmatched: plan.unmatched.length,
    unsure: unsure.map((u) => u.n),
    optionsUnmatched,
  }
  const saved = updateOfficialPyqPendingPaper(paper.id, {
    questions,
    allowPublishedQuestionWrite: paper.status === 'approved',
    instituteSolutions: summary,
  })
  if (!saved) return { ok: false, error: 'Could not save the institute answers. Nothing was changed.' }
  // Keep every card on the paper's own name (Hybrid AI must not leave mixed Paper 1 / Paper 2).
  if (saved.status === 'approved' || saved.status === 'pending_review') {
    saveOfficialPyqPaperSource(saved.id)
  }
  const latest = getOfficialPyqPendingPaper(saved.id) || saved
  return { ok: true, paper: latest, answers, solutions, disagreements, notFound, textDiffers, noAnswer, layout: read.layout, ...counts }
}

/**
 * Plain result note for the admin.
 * @param {{
 *   answers: number, solutions: number, disagreements: Array<{ n: number, institute: string, official: string }>,
 *   notFound: number[], textDiffers: number[], noAnswer?: number[], byContent?: number, byNumber?: number,
 *   unmatched?: string[], unsure?: Array<{ n: number, label: string }>, reordered?: number[], optionsUnmatched?: number[],
 * }} result
 * @param {{ institute: string, fileName?: string, pictures?: { kept: number, failed: number }, pdfStored?: boolean, textSource?: string }} info
 */
export function instituteResultNote(result, info) {
  const list = (nums) => `Q ${nums.slice(0, 15).join(', ')}${nums.length > 15 ? ' …' : ''}`
  const labels = (names) => `${names.slice(0, 15).join(', ')}${names.length > 15 ? ' …' : ''}`
  const unmatched = result.unmatched ?? []
  const unsure = result.unsure ?? []
  const parts = [
    `Read ${info.institute} solutions${info.fileName ? ` (“${info.fileName}”)` : ''}: ${result.answers} answer(s) filled, ${result.solutions} solution(s) filled.`,
    `Matched ${result.byContent ?? 0} question(s) by wording and ${result.byNumber ?? 0} by number; ${unmatched.length} institute question(s) not matched; ${unsure.length} not sure.`,
  ]
  if (info.textSource === 'pdf' || info.textSource === 'pdf-only') {
    parts.push('Read from the PDF’s own text (clearer than the scan for this file).')
  }
  if (info.textSource === 'merged') {
    parts.push('Mathpix maths and the PDF’s own text were combined (drawn maths preferred; PDF filled gaps).')
  }
  if (unsure.length) {
    const shown = unsure
      .slice(0, 6)
      .map((u) => `institute ${u.label} looks like official Q ${u.n}`)
      .join('; ')
    parts.push(`Not sure, so not used — check: ${shown}${unsure.length > 6 ? '; …' : ''}.`)
  }
  if (unmatched.length) parts.push(`Not matched to any question here: institute ${labels(unmatched)}.`)
  if (result.reordered?.length) {
    parts.push(`The institute prints the options in another order on ${list(result.reordered)}; its answers were moved to the matching options.`)
  }
  if (result.optionsUnmatched?.length) {
    parts.push(`The institute's options could not be matched on ${list(result.optionsUnmatched)} — those answers were not used; the Quality check lists them.`)
  }
  if (result.disagreements.length) {
    const shown = result.disagreements
      .slice(0, 6)
      .map((d) => `Q${d.n}: institute ${d.institute}, official ${d.official}`)
      .join('; ')
    parts.push(
      `${result.disagreements.length} answer(s) differ from the official key — the official answer is kept and the Quality check lists them (${shown}${result.disagreements.length > 6 ? '; …' : ''}).`,
    )
  } else {
    parts.push('No answer differs from the official key.')
  }
  parts.push(result.notFound.length ? `Not found in the file: ${list(result.notFound)}.` : 'Every question was found in the file.')
  parts.push(
    result.textDiffers.length
      ? `Question text differs from the institute copy on ${list(result.textDiffers)} — check against the original.`
      : 'Question text matches the institute copy.',
  )
  if (result.noAnswer?.length) parts.push(`Still no answer: ${list(result.noAnswer)}.`)
  if (info.pictures && (info.pictures.kept || info.pictures.failed)) {
    parts.push(
      `${info.pictures.kept} solution picture(s) kept on this computer${info.pictures.failed ? `, ${info.pictures.failed} could not be kept` : ''}.`,
    )
  }
  if (info.pdfStored === false) parts.push('The PDF itself could not be stored (is Hybrid AI on port 8000 running?).')
  return parts.join(' ')
}

/**
 * Store the institute PDF on the helper, beside the original paper.
 * @param {string} paperId @param {File | Blob} file @param {string} institute
 * @returns {Promise<{ ok: true } | { ok: false, error: string }>}
 */
export async function storeInstitutePdf(paperId, file, institute) {
  const form = new FormData()
  form.append('file', file, /** @type {File} */ (file).name || 'institute.pdf')
  form.append('institute', cleanInstituteName(institute))
  try {
    const res = await fetch(`/api/official-pyq/original/${encodeURIComponent(paperId)}/institute`, { method: 'POST', body: form })
    if (res.ok) return { ok: true }
    const data = await res.json().catch(() => null)
    return { ok: false, error: String(data?.detail?.message || `Could not store the institute PDF (${res.status}).`) }
  } catch {
    return { ok: false, error: 'Hybrid AI (port 8000) is not running.' }
  }
}

/**
 * Cut vector solution diagrams from the stored institute PDF (when Mathpix omitted pictures).
 * @param {string} paperId
 * @returns {Promise<{ ok: true, figures: Array<{ number: number, subject?: string, url: string }>, count: number } | { ok: false, error: string, figures: [], count: 0 }>}
 */
export async function fetchInstituteSolutionFigures(paperId) {
  try {
    const res = await fetch(`/api/official-pyq/original/${encodeURIComponent(paperId)}/institute/solution-figures`, {
      method: 'POST',
    })
    const data = await res.json().catch(() => null)
    if (!res.ok) {
      return {
        ok: false,
        error: String(data?.detail?.message || `Could not cut solution figures (${res.status}).`),
        figures: [],
        count: 0,
      }
    }
    const figures = Array.isArray(data?.figures) ? data.figures : []
    return { ok: true, figures, count: Number(data?.count) || figures.length }
  } catch {
    return { ok: false, error: 'Hybrid AI (port 8000) is not running.', figures: [], count: 0 }
  }
}

/**
 * Put recovered institute PDF diagrams onto institute solutions that still have no picture.
 * @param {string} paperId
 * @param {Array<{ number?: number, subject?: string | null, url?: string }>} [figures]
 */
export async function applyInstituteSolutionFiguresToPaper(paperId, figures) {
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper) return { ok: false, error: 'Paper not found.', added: 0 }
  if (paper.status === 'published' || paper.status === 'rejected' || isOtherPaper(paper)) {
    return { ok: false, error: 'Institute solution figures are for Pending or Approved papers.', added: 0 }
  }
  let list = Array.isArray(figures) ? figures : []
  if (!list.length) {
    const fetched = await fetchInstituteSolutionFigures(paperId)
    if (!fetched.ok) return { ok: false, error: fetched.error, added: 0 }
    list = fetched.figures
  }
  if (!list.length) return { ok: true, paper, added: 0 }
  let added = 0
  const questions = (Array.isArray(paper.questions) ? paper.questions : []).map((q) => {
    if (takesNothing(q) || String(q?.solutionSource ?? '') !== 'institute') return q
    if (instituteSolutionHasFigure(q?.solution)) return q
    const fig = list.find((f) => figureMatchesCard(q, f) && String(f?.url ?? '').trim())
    if (!fig) return q
    const nextSol = injectInstituteSolutionFigure(q.solution, String(fig.url))
    if (nextSol === String(q.solution ?? '')) return q
    added += 1
    return { ...q, solution: nextSol }
  })
  if (!added) return { ok: true, paper, added: 0 }
  const saved = updateOfficialPyqPendingPaper(paper.id, {
    questions,
    allowPublishedQuestionWrite: paper.status === 'approved',
  })
  if (!saved) return { ok: false, error: 'Could not save the solution figures.', added: 0 }
  return { ok: true, paper: getOfficialPyqPendingPaper(saved.id) || saved, added }
}

/**
 * Local copies of the pictures in the institute solutions: cut from the stored institute PDF,
 * or downloaded while the Mathpix links still load.
 * @param {string} paperId @param {string[]} links @param {{ pdfStored?: boolean }} [opts]
 */
export async function keepInstitutePicturesLocal(paperId, links, opts = {}) {
  let kept = 0
  /** @type {string[]} */
  let left = [...new Set(links)]
  if (opts.pdfStored && left.length) {
    /** @type {string[]} */
    const skipped = []
    for (let i = 0; i < left.length; i += LINKS_PER_REQUEST) {
      const part = left.slice(i, i + LINKS_PER_REQUEST)
      try {
        const res = await fetch(`/api/official-pyq/original/${encodeURIComponent(paperId)}/institute/mathpix-crops`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ urls: part }),
        })
        const data = res.ok ? await res.json().catch(() => null) : null
        if (!data) {
          skipped.push(...part)
          continue
        }
        kept += Object.keys(data.crops ?? {}).length
        skipped.push(...(Array.isArray(data.skipped) ? data.skipped : []))
      } catch {
        skipped.push(...part)
      }
    }
    left = skipped
  }
  if (!left.length) return { kept, failed: 0 }
  const downloaded = await keepMathpixPicturesLocal(left)
  return { kept: kept + downloaded.saved + downloaded.kept, failed: downloaded.ok ? downloaded.failed : left.length }
}

/**
 * Read an institute PDF: Mathpix for maths clarity, plus the PDF's own text when the file is
 * digital (FIITJEE / Allen print PDFs). The scan that yields more answers is used, so a thin
 * Mathpix read of a long solutions booklet does not drop most questions.
 * @param {File} file @param {string} institute @param {(pct: number) => void} [onProgress]
 */
/**
 * Prefer the helper's PyMuPDF text of a stored institute PDF (browser PDF.js often drops FIITJEE pages).
 * @param {string} paperId
 */
export async function fetchStoredInstitutePdfText(paperId) {
  try {
    const res = await fetch(`/api/official-pyq/original/${encodeURIComponent(paperId)}/institute/text`)
    if (!res.ok) return ''
    const data = await res.json().catch(() => null)
    return String(data?.text ?? '').trim()
  } catch {
    return ''
  }
}

export async function readInstituteSolutionsFileText(file, institute, onProgress, opts = {}) {
  const name = cleanInstituteName(institute)
  const isPdf = /\.pdf$/i.test(file?.name || '') || file?.type === 'application/pdf'
  /** @type {string} */
  let pdfText = ''
  /** @type {string} */
  let mathpixText = ''
  const paperId = String(opts?.paperId || '').trim()
  if (paperId) {
    onProgress?.(3)
    pdfText = await fetchStoredInstitutePdfText(paperId)
  }
  if (isPdf && !String(pdfText).trim()) {
    try {
      onProgress?.(4)
      const { extractTextFromPdf } = await import('./extractDocument.js')
      pdfText = await extractTextFromPdf(file, (p) => onProgress?.(Math.min(35, 4 + Math.round(Number(p) * 0.3))), undefined, {
        textLayerOnly: true,
        maxPages: 120,
      })
    } catch {
      pdfText = ''
    }
  } else if (String(pdfText).trim()) {
    onProgress?.(35)
  }
  try {
    const { readAnswerFileText } = await import('./officialPyqAnswerFile.js')
    mathpixText = await readAnswerFileText(file, (p) => onProgress?.(Math.min(92, 40 + Math.round(Number(p) * 0.5))))
  } catch (e) {
    if (!String(pdfText).trim()) throw e
    mathpixText = ''
  }
  const picked = pickInstituteSolutionsText(mathpixText, pdfText, { institute: name })
  onProgress?.(95)
  return picked
}

/**
 * Whole upload: store the PDF, read it (Mathpix and/or the PDF text), cut its pictures, then put
 * it on the paper. Pictures are cut before the cards are saved, so a background sweep never cuts
 * them from the original.
 * @param {string} paperId @param {File} file @param {string} institute @param {(pct: number) => void} [onProgress]
 */
/**
 * Re-read the institute PDF already stored on the helper (Mathpix + PyMuPDF text), then apply.
 * Used after Quality finds raw PDF-font solutions, and from “Add institute solutions”.
 * @param {string} paperId @param {string} [institute] @param {(pct: number) => void} [onProgress]
 */
/**
 * JEE Main subject from printed number (1–30 Math, 31–60 Physics, 61–90 Chemistry).
 * @param {number} n
 */
function jeeMainSubjectForNumber(n, paper) {
  if (isJeeMain75(paper)) {
    if (n >= 1 && n <= 25) return 'mathematics'
    if (n >= 26 && n <= 50) return 'physics'
    if (n >= 51 && n <= 75) return 'chemistry'
    return ''
  }
  if (n >= 1 && n <= 30) return 'mathematics'
  if (n >= 31 && n <= 60) return 'physics'
  if (n >= 61 && n <= 90) return 'chemistry'
  return ''
}

/** JEE Main Section-B numerical slots. @param {number} n @param {any} [paper] */
function jeeMainIsNumerical(n, paper) {
  if (isJeeMain75(paper)) {
    return n >= 1 && n <= 75 && (n - 1) % 25 >= 20
  }
  return (n >= 21 && n <= 30) || (n >= 51 && n <= 60) || (n >= 81 && n <= 90)
}

function jeeMainExpectedCount(paper) {
  if (isJeeMain75(paper)) return jeeMainQuestionTotal(paper)
  return Math.max(Number(paper.expectedQuestionCount) || 0, Number(paper.adminFacts?.totalQuestions) || 0, 90)
}

/**
 * Stem without the leading number and without the option block / trailing chrome.
 * Assertion (A) / Reason (R) stay in one flowing paragraph. Statement (I)/(II) rows
 * stay on their own lines, the same way the printed question shows them.
 * @param {unknown} questionText @param {string[] | null} options
 */
/** Drawings printed with the question, before the labelled options (2020 P1 Physics Q11). */
function questionFiguresBeforeOptions(questionText) {
  const text = String(questionText ?? '')
  const optAt = text.search(
    /\\item\s*\[\s*\(\s*[A-Da-d1-4]\s*\)\s*\]|(?:^|\n)\s*\(\s*[A-Da-d]\s*\)\s+\S/,
  )
  const head = optAt >= 0 ? text.slice(0, optAt) : text
  return [...head.matchAll(/!\[[^\]]*\]\([^)]+\)|\\includegraphics(?:\[[^\]]*\])?\{[^}]+\}/g)].map((m) => m[0])
}

function figureUrlOf(markup) {
  const m = String(markup ?? '').match(/https?:\/\/[^)\s}]+|\/api\/official-pyq\/original\/crops\/[^)\s}]+/)
  return m ? m[0] : String(markup ?? '')
}

function withQuestionFiguresBeforeOptions(stem, questionText, options) {
  const have = `${stem}\n${(Array.isArray(options) ? options : []).join('\n')}`
  const missing = questionFiguresBeforeOptions(questionText).filter((fig) => {
    const url = figureUrlOf(fig)
    return url && !have.includes(url)
  })
  if (!missing.length) return String(stem ?? '')
  return `${String(stem ?? '').trim()}\n${missing.join('\n')}`.trim()
}

/**
 * The stem of a match-list question whose List-I / List-II rows sit above "(A)"–"(D)"
 * options, as "\item[(P)] …" / "\item[(1)] …" items (2024 P1 Math Q16) or a one-page
 * tabular (Math Q15, Chem Q17). Cutting at the first itemize lost both lists, and the
 * raw tabular did not draw. Empty when the rows do not come out clean.
 * @param {string} text
 */
function bookletItemListStem(text) {
  const run = lineLabelledLetterOptions(text)
  if (!run) return ''
  const head = text.slice(0, run.start)
  const rowRe = /(?:^|\n)[ \t]*(?:\\item\s*\[\s*)?\(\s*([PQRS1-5])\s*\)(?:\s*\])?/g
  const rows = [...head.matchAll(rowRe)]
  const listI = new Set(rows.filter((m) => /[PQRS]/.test(m[1])).map((m) => m[1]))
  const listII = new Set(rows.filter((m) => /\d/.test(m[1])).map((m) => m[1]))
  const tables = head.match(/\\begin\{tabular\}/g) || []
  const tableAt = head.search(/\\begin\{tabular\}/)
  // Every row inside the one table: a page break that parks (S) / (4) after it (2024 P1 Chem Q16)
  // reads (5) with two structures, so that card keeps its table.
  const afterTable = head.slice(head.search(/\\end\{tabular\}/) + 1)
  const oneTable =
    tables.length === 1 &&
    /\\hline\s*\(\s*P\s*\)\s*&/.test(head) &&
    /&\s*\(\s*1\s*\)\s*&/.test(head) &&
    !/(?:^|\n)[ \t]*(?:\\item\s*\[\s*)?\(\s*(?:[PQRS]|[1-5])\s*\)/.test(afterTable)
  const itemLists = listI.size >= 2 && listII.size >= 2
  if (!itemLists && !oneTable) return ''
  const parsed = parseMatchingListForDisplay(
    tidyMatchListText(rewriteLatexItemLabels(flattenTabularMatchLists(head))),
  )
  if (!(parsed?.listI?.length >= 2) || !(parsed?.listII?.length >= 2)) return ''
  const leftover = /&|\\hline|\\(?:begin|end)\{(?:tabular|itemize|enumerate)\}/
  const rowText = (r) =>
    String(r?.text ?? '').replace(/\\includegraphics(?:\[[^\]]*\])?\{[^}]*\}|!\[[^\]]*\]\([^)]*\)|https?:\/\/\S+/g, ' ')
  if ([...parsed.listI, ...parsed.listII].some((r) => leftover.test(rowText(r)))) return ''
  const firstRow = itemLists ? /** @type {number} */ (rows[0].index) : tableAt
  const envAt = itemLists ? head.slice(0, firstRow).search(/\\begin\{(?:itemize|enumerate)\}\s*$/i) : -1
  const intro = head
    .slice(0, envAt >= 0 ? envAt : firstRow)
    .replace(/\\(?:begin|end)\{(?:itemize|enumerate)\}/gi, ' ')
    .replace(/(?:\s*\n[ \t]*(?:List|Column)\s*[-–]?\s*I{1,2}[ \t]*)+\s*$/i, '')
    .trim()
  const block = (title, list) =>
    `${title}\n${list.map((r) => `${r.label} ${String(r.text ?? '').trim()}`.trim()).join('\n')}`
  return [
    intro,
    block(parsed.listITitle || 'List-I', parsed.listI),
    block(parsed.listIITitle || 'List-II', parsed.listII),
    String(parsed.outro || '').trim(),
  ]
    .filter(Boolean)
    .join('\n\n')
}

function instituteStemOnlyText(questionText, options) {
  let text = String(questionText ?? '')
    .replace(/^\*{0,2}\s*\d{1,3}\s*[.):\-]?\s*/, '')
    .trim()
  const itemLists = bookletItemListStem(text)
  if (itemLists) return itemLists.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  // Statements or a short given list sit in the first itemize. The choices are the later (1)–(4).
  const choiceMarks = [...text.matchAll(/(?:^|\n)[ \t]*(?:\\item\s*\[\s*)?\(\s*([1-4])\s*\)(?:\s*\])?/g)]
  let choiceAt = -1
  for (let i = 0; i < choiceMarks.length; i += 1) {
    if (choiceMarks[i][1] !== '1') continue
    const rest = choiceMarks.slice(i + 1).map((m) => m[1]).join('')
    if (rest.startsWith('234') || (rest.includes('2') && rest.includes('3') && rest.includes('4'))) {
      choiceAt = choiceMarks[i].index ?? -1
    }
  }
  const beforeChoices = choiceAt > 0 ? text.slice(0, choiceAt) : ''
  const statementsBeforeChoices =
    choiceAt > 0 && /(?:^|\n)[ \t]*(?:\\item\s*\[\s*)?\(?\s*[A-E]\s*[.):\]]/im.test(beforeChoices)
  if (statementsBeforeChoices) {
    text = beforeChoices
      .replace(/\\(?:begin|end)\{(?:itemize|enumerate)\}/gi, '\n')
      .replace(/\\item\s*\[\s*\(?\s*([A-E])\s*[.)]?\s*\)?\s*\]/gi, '\n$1. ')
      .replace(/(?:^|\n)[ \t]*\\item\s*\[\s*\]\s*Choose the correct answer from the options given below\s*:?\s*/gi, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
    return text
  }
  // Cut option blocks even when peel failed — still drop bare "Options." / (1)–(4) / itemize tails.
  let cutAt = -1
  const cutCandidates = [
    text.search(/\\begin\{(?:itemize|enumerate)\}/i),
    text.search(/(?:^|\n)[ \t]*\\item\s*\[\s*\(\s*[1-4A-D]\s*\)\s*\]/i),
    text.search(/\n[ \t]*Options\.?[ \t]*(?=\n|$)/i),
    // Booklet choices printed as "A. …" under the stem (2019 P2 maths Q16).
    options?.length >= 3 ? text.search(/(?:^|\n)[ \t]*[A-D]\s*[.)]\s+\S/) : -1,
  ]
  if (options?.length) {
    // Cut at line-start MCQ "(1)" / "(A) …" — never at mid-line "Assertion (A):".
    for (const m of text.matchAll(/(?:^|\n)[ \t]*\(\s*([1-4A-D])\s*\)[ \t]*/gi)) {
      if (m.index == null) continue
      const before = text.slice(Math.max(0, m.index - 28), m.index)
      if (/Assertion\s*$/i.test(before) || /Reason\s*$/i.test(before) || /Statement\s*$/i.test(before)) {
        continue
      }
      cutCandidates.push(m.index)
      break
    }
  }
  for (const at of cutCandidates) {
    if (at >= 0) cutAt = cutAt < 0 ? at : Math.min(cutAt, at)
  }
  if (cutAt >= 0) text = text.slice(0, cutAt).trim()
  text = text
    .replace(/\\end\{(?:itemize|enumerate)\}/gi, ' ')
    .replace(/\\begin\{(?:itemize|enumerate)\}/gi, ' ')
    .replace(/(?:\n|^)[ \t]*Options\.?[ \t]*$/i, '')
    .trim()
  // Assertion / Reason labels stay in the flowing stem. Statement rows stay on their own lines.
  text = text
    .replace(/\n+[ \t]*(Assertion\s*\(\s*A\s*\)\s*:)/gi, ' $1')
    .replace(/\n+[ \t]*(Reason\s*\(\s*R\s*\)\s*:)/gi, ' $1')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
  return text
}

/**
 * True when OCR looks like an institute solutions booklet (dense Ans./Sol.), not a bare paper.
 * Used to auto-rebuild after a mistaken “paper” upload of FIITJEE / Allen / Resonance booklets.
 * @param {unknown} ocr
 */
export function ocrLooksLikeInstituteSolutionsBooklet(ocr) {
  return rememberedBookletLook(String(ocr ?? ''))
}

const rememberedBookletLook = memoizeText((ocr) => looksLikeBooklet(ocr), { max: 6 })

function looksLikeBooklet(ocr) {
  const s = String(ocr ?? '')
  if (s.length < 400) return false
  const ans = (s.match(/\bAns\.?\b/gi) || []).length
  const sol = (s.match(/\bSol(?:ution)?\.?\b/gi) || []).length
  // FIITJEE Advanced solutions often print only "Sol. C" / "Sol. 16" (no Ans. lines).
  const solKeys = (s.match(/\bSol\.\s*(?:\(?[A-D](?:\s*,\s*[A-D])*\)?|-?\d+(?:\.\d+)?)\b/gi) || []).length
  // OCR sometimes splits the brand: "FIITJ EE".
  const instituteBrand = /\bFIITJ\s*EE\b|\bALLEN\b|\bRESONANCE\b/i.test(s)
  // Full FIITJEE / Allen booklets usually exceed these; thin Mathpix samples still count.
  if (ans >= 20 && sol >= 15) return true
  if (ans >= 10 && sol >= 12 && ans + sol >= 28) return true
  if (solKeys >= 15 && sol >= 20) return true
  if (instituteBrand && solKeys >= 10 && sol >= 12) return true
  if (instituteBrand && ans >= 8 && sol >= 10 && ans + sol >= 22) {
    return true
  }
  return false
}

/**
 * Normal Mathpix/Gemini split on a FIITJEE booklet often hits 51 with cross-subject reprints
 * and almost no institute Sol. on cards — prefer {@link rebuildOfficialPyqFromInstituteSolutionsOcr}.
 * @param {any} paper
 * @param {unknown} bookletOcr
 */
export function shouldPreferInstituteRebuildOverPaperSplit(paper, bookletOcr) {
  if (paper?.instituteSolutions?.rebuiltFromOcr) return false
  const ocr = String(bookletOcr ?? '')
  if (!ocrLooksLikeInstituteSolutionsBooklet(ocr)) return false
  const questions = Array.isArray(paper?.questions) ? paper.questions : []
  if (questions.length < 8) return true
  if (officialPyqQuestionsHaveCrossSubjectReprints(questions)) return true
  const solJunk = questions.filter((q) => looksLikeWorkedSolutionStem(q?.text)).length
  if (solJunk >= 2) return true
  const withInstSol = questions.filter(
    (q) => String(q?.solutionSource ?? '') === 'institute' && String(q?.solution ?? '').trim(),
  ).length
  const read = readInstituteSolutions(ocr, {
    institute: cleanInstituteName(paper.instituteSolutions?.institute || 'Institute'),
  })
  const entries = read?.entries?.size ?? 0
  const ansMarkers = (ocr.match(/\bAns\.?\b/gi) || []).length
  if (entries >= 35 && withInstSol < Math.min(entries, ansMarkers) * 0.35) return true
  return false
}

/**
 * If a pending paper has too few cards but stored OCR is clearly an institute solutions booklet,
 * rebuild questions from Ans./Sol. blocks. Safe no-op when OCR is a normal paper.
 * @param {string} paperId
 * @param {{ institute?: string, minCount?: number }} [opts]
 * @returns {{ ok: boolean, rebuilt: boolean, paper?: any, built?: number, withSol?: number, withAns?: number, error?: string }}
 */
/**
 * When the paper original is the solutions booklet, cut Sol. Mathpix pictures from that PDF
 * so students still see the drawings after CDN links die.
 * @param {string} paperId
 */
export async function keepBookletSolutionPicturesLocal(paperId) {
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper) return { ok: false, saved: 0, error: 'Paper not found.' }
  const { mathpixPictureLinksIn, saveLocalCopiesOfMathpixPictures, keepMathpixPicturesLocal } = await import(
    './mathpixLocalPictures.js'
  )
  const links = mathpixPictureLinksIn(
    (Array.isArray(paper.questions) ? paper.questions : []).map((q) =>
      String(q?.solutionSource ?? '') === 'institute' ? q?.solution : '',
    ),
  )
  if (!links.length) return { ok: true, saved: 0 }
  const fromPdf = await saveLocalCopiesOfMathpixPictures(paperId, links)
  if (fromPdf.ok) return { ok: true, saved: fromPdf.saved, skipped: fromPdf.skipped }
  const downloaded = await keepMathpixPicturesLocal(links)
  return {
    ok: downloaded.ok,
    saved: downloaded.saved || 0,
    failed: downloaded.failed || 0,
    error: downloaded.error || fromPdf.error,
  }
}

export function maybeRebuildPendingFromSolutionsOcr(paperId, opts = {}) {
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper) return { ok: false, rebuilt: false, error: 'Paper not found.' }
  const count = Array.isArray(paper.questions) ? paper.questions.length : 0
  const min =
    opts.minCount != null
      ? Number(opts.minCount)
      : paper.exam === 'jee-main'
        ? 70
        : paper.exam === 'jee-advanced'
          ? 40
          : 40
  const bookletOcr = officialPyqStoredOcrTextLocal(paper) || String(paper.preparedText || '')
  if (!ocrLooksLikeInstituteSolutionsBooklet(bookletOcr)) {
    return { ok: true, rebuilt: false, paper }
  }
  const preferRebuild = shouldPreferInstituteRebuildOverPaperSplit(paper, bookletOcr)
  if (count >= min && !preferRebuild) return { ok: true, rebuilt: false, paper }
  const result = rebuildOfficialPyqFromInstituteSolutionsOcr(paperId, {
    institute: opts.institute || paper.instituteSolutions?.institute || 'Institute',
    ocrText: bookletOcr,
  })
  if (!result.ok) return { ok: false, rebuilt: false, paper, error: result.error }
  return {
    ok: true,
    rebuilt: true,
    paper: result.paper,
    built: result.built,
    withSol: result.withSol,
    withAns: result.withAns,
  }
}

/**
 * @param {any} entry
 * @param {number} n printed number within subject
 * @param {any} paper
 * @param {string} key
 * @param {number} [slot] continuous pyqSlot (defaults to printed n)
 */
function cardFromInstituteEntry(rawEntry, n, paper, key = '', slot = 0) {
  const entry = { ...rawEntry, question: relabelLetteredListIRows(rawEntry?.question) }
  const numerical = paper.exam === 'jee-main' ? jeeMainIsNumerical(n, paper) : false
  const listed = paper.exam === 'jee-main' && !numerical ? letteredListBeforeNumberedOptions(rawEntry?.question) : null
  let rawOptions = numerical ? [] : listed ? listed.options : instituteOptionsOf(entry.question) || []
  let text = listed ? listed.stem : ''
  if (!numerical && !listed) {
    const figures = unlabeledFigureOptions(entry.question)
    if (figures && rawOptions.filter((o) => String(o ?? '').trim()).length < 2) {
      rawOptions = figures.options
      text = figures.stem
    }
    // Peel bare SMILES / unlabelled plot figures left in the stem (2021 P1 Chem Q1/Q12/Q14).
    try {
      const rec = recoverOptionsFromStem(String(entry.question ?? ''), rawOptions)
      const recFilled = (rec.options || []).filter((o) => String(o ?? '').trim()).length
      const rawFilled = rawOptions.filter((o) => String(o ?? '').trim()).length
      if (recFilled > rawFilled) {
        rawOptions = rec.options || rawOptions
        text = String(rec.stem ?? '').trim()
      }
    } catch {
      /* keep instituteOptionsOf result */
    }
  }
  const mappedOptions = rawOptions.map((o) =>
    String(o ?? '')
      .replace(/\s*\\item\s*\[\s*\]\s*(?:\\(?:begin|end)\{(?:itemize|enumerate)\}\s*)?$/i, '')
      .replace(/\\end\{(?:itemize|enumerate)\}\s*$/i, '')
      .replace(/\\begin\{(?:itemize|enumerate)\}\s*$/i, '')
      .trim(),
  )
  const options = repairInstituteCardOptions(mappedOptions) || mappedOptions
  const filledOpts = options.filter(Boolean).length
  if (!text) text = instituteStemOnlyText(entry.question, options)
  // recoverOptionsFromStem can leave a bare printed "12 The reaction…" lead-in.
  text = String(text)
    .replace(/^\*{0,2}\s*\d{1,3}\s*[.):\-]?\s+(?=[A-Za-z$\\])/, '')
    .trim()
  text = withQuestionFiguresBeforeOptions(text, entry.question, options)
  if (!String(text).trim()) return null
  const subject =
    (String(key).includes(':') && !key.startsWith('#') ? key.slice(0, key.lastIndexOf(':')) : '') ||
    (paper.exam === 'jee-main' ? jeeMainSubjectForNumber(n, paper) : '')
  const pyqSlot = Number(slot) > 0 ? Number(slot) : n
  const ans = String(entry.answer || '').trim()
  /** @type {any} */
  const card = {
    id: `${paper.id}-q${pyqSlot}`,
    pyqSlot,
    printedNumber: n,
    questionNumber: pyqSlot,
    text,
    subject: subject || undefined,
    subjectSource: subject ? 'institute_ocr' : undefined,
    questionType: numerical
      ? 'numerical'
      : /[A-D]\s*,\s*[A-D]/i.test(ans)
        ? 'multiple_correct'
        : filledOpts >= 2 || /^[A-D]$/i.test(ans) || /^dropped$/i.test(ans)
          ? 'single_correct'
          : 'numerical',
    typeSource: 'institute_ocr',
    options: filledOpts >= 2 ? options : undefined,
    officialPyq: true,
    bankSource: 'official_pyq',
  }
  if (ans) {
    const fields = endKeyAnswerFields(ans, card)
    if (fields) {
      Object.assign(card, fields)
      card.answerSource = 'institute'
      card.answerInstitute = ans
    }
  }
  const solution = prepareInstituteSolutionForStore(entry.solution)
  if (solution) {
    card.solution = solution
    card.solutionSource = 'institute'
    card.solutionInstitute = solution
  }
  return card
}

/**
 * Fill only the missing printed numbers (e.g. 89 of 90 after a FIITJEE rebuild dropped one).
 * Uses stored OCR first; if that still misses slots, the caller can pass PDF text as `ocrText`.
 * @param {string} paperId
 * @param {{ institute?: string, ocrText?: string }} [opts]
 */
export function healMissingOfficialPyqSlotsFromSolutionsOcr(paperId, opts = {}) {
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper) return { ok: false, added: 0, error: 'Paper not found.' }
  if (paper.status === 'published') {
    return { ok: false, added: 0, error: 'Unpublish first, then heal missing questions.' }
  }
  const expected =
    paper.exam === 'jee-main'
      ? jeeMainExpectedCount(paper)
      : Number(paper.expectedQuestionCount) || Number(paper.adminFacts?.totalQuestions) || 0
  if (expected < 8) return { ok: true, added: 0, missing: [], paper }
  const questions = Array.isArray(paper.questions) ? paper.questions : []
  const missing = listOfficialPyqMissingSlots(questions, expected)
  if (!missing.length) return { ok: true, added: 0, missing: [], paper }

  const ocr = String(
    opts.ocrText ||
      officialPyqStoredOcrTextLocal(paper) ||
      getOfficialPyqPendingOcrText(paperId) ||
      paper.preparedText ||
      '',
  ).trim()
  if (ocr.length < 400) {
    return { ok: false, added: 0, missing, error: 'No OCR / PDF text available to fill the missing question(s).' }
  }
  // Never heal stems from FIITJEE private-use PDF soup — that creates garbage cards.
  if (opts.ocrText && pdfTextIsMathFontJunk(ocr)) {
    return {
      ok: false,
      added: 0,
      missing,
      error: 'Original PDF text layer is unreadable maths fonts — use Mathpix OCR instead.',
    }
  }
  const name = cleanInstituteName(opts.institute || paper.instituteSolutions?.institute || 'FIITJEE')
  const read = readInstituteSolutions(ocr, { institute: name })
  if (!read?.entries?.size) {
    return { ok: false, added: 0, missing, error: 'Could not parse question / Ans. / Sol. blocks from the text.' }
  }

  /** @type {any[]} */
  const incoming = []
  const subjectOrder = bookletSubjectOrder(paper, read, ocr)
  /** @type {Map<string, number>} */
  const perSubject = new Map()
  for (const key of read.entries.keys()) {
    const at = String(key).lastIndexOf(':')
    const sub = at > 0 && !String(key).startsWith('#') ? String(key).slice(0, at).toLowerCase() : ''
    const pn = Number(at > 0 ? String(key).slice(at + 1) : 0) || 0
    if (!sub || !(pn > 0)) continue
    perSubject.set(sub, Math.max(perSubject.get(sub) || 0, pn))
  }
  const inferredSubject = fillUnkeyedSubjectCounts(read, subjectOrder, perSubject)
  const slotCtx = {
    adminFacts: paper.adminFacts,
    subjectOrder,
    perSubject,
    exam: paper.exam,
  }
  for (const [key, entry] of read.entries.entries()) {
    const n = Number(String(key).split(':').pop())
    if (!Number.isFinite(n) || n < 1) continue
    const subject =
      subjectForInstituteKey(key, inferredSubject) ||
      (paper.exam === 'jee-main' ? jeeMainSubjectForNumber(n, paper) : '')
    const slot = continuousSlotForInstituteEntry(subject, n, slotCtx)
    // Missing list is continuous slots (1..57). Also accept printed-only matches for Main.
    if (!missing.includes(slot) && !(paper.exam === 'jee-main' && missing.includes(n))) continue
    const cardKey = subject && String(key).startsWith('#') ? `${subject}:${n}` : key
    const card = cardFromInstituteEntry(entry, n, paper, cardKey, slot || n)
    if (card) incoming.push(card)
  }
  if (!incoming.length) {
    return {
      ok: false,
      added: 0,
      missing,
      error: `Still missing question(s) ${missing.join(', ')} in the solutions text.`,
    }
  }
  const merged = mergeOfficialPyqQuestionsBySlot(questions, incoming, expected).filter(
    (q) => !isOfficialPyqPlaceholder(q) || String(q?.text ?? '').trim(),
  )
  const saved = updateOfficialPyqPendingPaper(paper.id, {
    questions: merged,
    expectedQuestionCount: expected,
    allowPublishedQuestionWrite: paper.status === 'approved',
    notes: [
      String(paper.notes || '').trim(),
      `Healed missing question(s) ${incoming.map((q) => officialPyqSlotNumber(q)).join(', ')} from solutions text (${name}).`,
    ]
      .filter(Boolean)
      .join('\n\n'),
  })
  if (!saved) return { ok: false, added: 0, missing, error: 'Could not save the healed paper.' }
  return {
    ok: true,
    added: incoming.length,
    missing: listOfficialPyqMissingSlots(saved.questions, expected),
    paper: saved,
  }
}

/**
 * Heal missing slots using stored OCR, or the original PDF text layer when OCR is thin.
 * @param {string} paperId
 * @param {{ institute?: string }} [opts]
 */
export async function healMissingOfficialPyqSlots(paperId, opts = {}) {
  const first = healMissingOfficialPyqSlotsFromSolutionsOcr(paperId, opts)
  if (first.ok && first.added > 0 && !(first.missing || []).length) return first
  if (first.ok && !(first.missing || []).length) return first

  let pdfText = ''
  try {
    const res = await fetch(`/api/official-pyq/original/${encodeURIComponent(paperId)}/text`)
    if (res.ok) {
      const body = await res.json()
      pdfText = String(body?.text || '').trim()
    }
  } catch {
    /* helper may be down */
  }
  if (pdfText.length < 400) {
    return first.ok ? first : { ...first, error: first.error || 'Original PDF text was not available.' }
  }
  if (pdfTextIsMathFontJunk(pdfText)) {
    return first.ok
      ? first
      : {
          ...first,
          error:
            first.error ||
            'Original PDF text layer is unreadable maths fonts — keep Mathpix OCR; do not heal from PDF text.',
        }
  }
  return healMissingOfficialPyqSlotsFromSolutionsOcr(paperId, { ...opts, ocrText: pdfText })
}

function bookletHead(text) {
  return String(text ?? '')
    .replace(/^\s*(?:\*{0,2}\s*)?(?:Q(?:ue(?:stion)?)?\s*\.?\s*(?:No\.?\s*)?)?\d{1,3}\s*[.):\-]?\s*/i, '')
    .replace(
      /!\[[^\]]*\]\([^)]*\)|\\includegraphics(?:\[[^\]]*\])?\{[^}]*\}|https?:\/\/\S+|\/api\/official-pyq\/original\/crops\/\S+/gi,
      ' ',
    )
    .replace(/\\(?:begin|end)\{(?:itemize|enumerate)\}/gi, ' ')
    .toLowerCase()
    .replace(/\$[^$]*\$/g, ' ')
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 72)
}

function sameBookletQuestion(have, want) {
  const left = bookletHead(have)
  const right = bookletHead(want)
  if (!left || !right) return false
  if (left === right) return true
  // Short numerical stems ("The value of x is") are the same question on this slot.
  if (Math.min(left.length, right.length) >= 10 && (left.startsWith(right) || right.startsWith(left))) return true
  const n = Math.min(36, left.length, right.length)
  return n >= 18 && (left.startsWith(right.slice(0, n)) || right.startsWith(left.slice(0, n)))
}

function stemPlainLength(text) {
  return String(text ?? '')
    .replace(/<smiles>[\s\S]*?<\/smiles>/gi, ' ')
    .replace(/\\(?:left|right|mathrm|mathbf|text)\b/g, '')
    .replace(/[$${}]/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)|\\includegraphics(?:\[[^\]]*\])?\{[^}]*\}|https?:\/\/\S+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim().length
}

function optionFigureCount(opts) {
  return (Array.isArray(opts) ? opts : []).filter((o) =>
    /cdn\.mathpix\.com|\/original\/crops\/|\\includegraphics|!\[[^\]]*\]\(/i.test(String(o ?? '')),
  ).length
}

/** Keep a Compare / page crop when the rebuilt booklet card only has the scan picture. */
function keepBookletCardFigures(built, cur) {
  if (!built || !cur) return built
  if (!sameBookletQuestion(String(cur.text ?? ''), String(built.text ?? ''))) return built
  const next = { ...built, text: keepOriginalPageFigures(built.text, cur.text) }
  if (cur.passageText) next.passageText = keepOriginalPageFigures(built.passageText || cur.passageText, cur.passageText)
  if (Array.isArray(cur.options) && Array.isArray(built.options)) {
    next.options = built.options.map((opt, i) => keepOriginalPageFigures(opt, cur.options[i]))
  }
  if (cur.solution) next.solution = keepOriginalPageFigures(built.solution, cur.solution)
  if (cur.solutionInstitute && next.solutionInstitute) {
    next.solutionInstitute = keepOriginalPageFigures(next.solutionInstitute, cur.solutionInstitute)
  }
  // The same pictures keep their warnings and repair history.
  for (const key of ['figureCropCut', 'optionCropCut', 'footerCropUrls', 'footerSafeCropUrls', 'autoFix', 'pageAnswerKey']) {
    if (cur[key] !== undefined && next[key] === undefined) next[key] = cur[key]
  }
  return next
}

const optionBody = (o) =>
  bookletKey(String(o ?? '').replace(/\\item\s*\[\s*\]/g, '').replace(/\\(?:dfrac|tfrac)\b/g, '\\frac'))
    .replace(/\\(?:circ|degree)\b|°/g, 'deg')
    .replace(/[^a-z0-9+\-.=<>/]/g, '')

/** Numbers and formulas have no long words, so compare their characters. */
function sameOptionBodies(have, want) {
  const a = (Array.isArray(have) ? have : []).map(optionBody)
  const b = (Array.isArray(want) ? want : []).map(optionBody)
  const pairs = b.map((body, i) => [a[i] || '', body]).filter(([, body]) => body)
  if (pairs.length < 2) return false
  const close = pairs.filter(([x, y]) => x && (x === y || (Math.min(x.length, y.length) >= 3 && (x.includes(y) || y.includes(x)))))
  return close.length >= Math.ceil(pairs.length / 2)
}

const BOOKLET_LATEX_WORDS = new Set([
  'mathrm',
  'mathbf',
  'mathbb',
  'begin',
  'end',
  'aligned',
  'frac',
  'dfrac',
  'left',
  'right',
  'text',
  'quad',
  'qquad',
  'cdot',
  'times',
  'sqrt',
  'infty',
  'ldots',
  'rightarrow',
  'Rightarrow',
])

function bookletWords(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/!\[[^\]]*\]\([^)]*\)|\\includegraphics(?:\[[^\]]*\])?\{[^}]*\}|https?:\/\/\S+|\/api\/\S+/gi, ' ')
    .replace(/\$[^$]*\$/g, ' ')
    .replace(/\\[a-zA-Z]+/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 3 && !BOOKLET_LATEX_WORDS.has(w) && w !== 'http' && w !== 'https' && w !== 'mathpix')
}

function bookletOverlap(a, b) {
  const left = new Set(bookletWords(a))
  const right = [...new Set(bookletWords(b))]
  if (!left.size || !right.length) return 0
  const hit = right.filter((w) => left.has(w)).length
  return hit / Math.min(left.size, right.length)
}

function cardScrapOptions(q) {
  const opts = (Array.isArray(q?.options) ? q.options : []).map((o) => String(o ?? '').trim()).filter(Boolean)
  return opts.some((o) => /will get \+?\d|choosing ONLY|question is unanswered/i.test(o))
}

/**
 * Put shifted / truncated / wrong-solution booklet cards back onto the confirmed slots.
 * Text and answers come only from the stored solutions OCR. Hand-approved cards stay.
 * @param {string} paperId
 * @param {{ institute?: string, ocrText?: string }} [opts]
 */
export function realignOfficialPyqCardsFromInstituteOcr(paperId, opts = {}) {
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper) return { ok: false, changed: 0, error: 'Paper not found.' }
  if (paper.status === 'published') return { ok: true, changed: 0, paper }
  const ocr = String(
    opts.ocrText || officialPyqStoredOcrTextLocal(paper) || getOfficialPyqPendingOcrText(paperId) || paper.preparedText || '',
  ).trim()
  if (ocr.length < 400 || !ocrLooksLikeInstituteSolutionsBooklet(ocr)) {
    return { ok: true, changed: 0, paper }
  }
  const name = cleanInstituteName(opts.institute || paper.instituteSolutions?.institute || 'FIITJEE')
  const read = readInstituteSolutions(ocr, { institute: name })
  if (!read?.entries?.size) return { ok: true, changed: 0, paper }
  const expected =
    paper.exam === 'jee-main'
      ? jeeMainExpectedCount(paper)
      : Number(paper.expectedQuestionCount) || Number(paper.adminFacts?.totalQuestions) || 0
  let questions = Array.isArray(paper.questions) ? paper.questions.map((q) => (q && typeof q === 'object' ? { ...q } : q)) : []
  if (expected >= 8) questions = reserveOfficialPyqMissingSlots(questions, expected, paper.id)
  const subjectOrder = bookletSubjectOrder(paper, read, ocr)
  /** @type {Map<string, number>} */
  const perSubject = new Map()
  for (const key of read.entries.keys()) {
    const at = String(key).lastIndexOf(':')
    const sub = at > 0 && !String(key).startsWith('#') ? String(key).slice(0, at).toLowerCase() : ''
    const pn = Number(at > 0 ? String(key).slice(at + 1) : 0) || 0
    if (!sub || !(pn > 0)) continue
    perSubject.set(sub, Math.max(perSubject.get(sub) || 0, pn))
  }
  const inferredSubject = fillUnkeyedSubjectCounts(read, subjectOrder, perSubject)
  const slotCtx = {
    adminFacts: paper.adminFacts,
    subjectOrder,
    perSubject,
    exam: paper.exam,
  }
  /** @type {number[]} */
  const releaseAdminEditIndexes = []
  let changed = 0
  for (const [key, entry] of read.entries.entries()) {
    const n = Number(String(key).split(':').pop())
    if (!Number.isFinite(n) || n < 1) continue
    const subject =
      subjectForInstituteKey(key, inferredSubject) ||
      (paper.exam === 'jee-main' ? jeeMainSubjectForNumber(n, paper) : '')
    const slot = continuousSlotForInstituteEntry(subject, n, slotCtx)
    if (!(slot >= 1) || slot > questions.length) continue
    const cur = questions[slot - 1]
    // A card a person edited or approved is never rewritten from the booklet (the edit would be lost).
    if (cur?.adminApproved === true || cur?.adminEdited === true) continue
    const cardKey = subject && String(key).startsWith('#') ? `${subject}:${n}` : key
    const built = cardFromInstituteEntry(entry, n, paper, cardKey, slot)
    if (!built) continue
    const wantStem = instituteStemOnly(entry.question) || String(entry.question || '')
    const haveStem = String(cur?.text ?? '')
    const placeholder = !cur || isOfficialPyqPlaceholder(cur) || !haveStem.trim()
    const listsSettled = !placeholder && Boolean(haveStem) && bookletMatchListFix(cur, ocr) === haveStem
    const headHit = listsSettled || sameBookletQuestion(haveStem, wantStem)
    const truncated =
      !listsSettled &&
      stemPlainLength(wantStem) > stemPlainLength(haveStem) + 40 &&
      stemPlainLength(haveStem) >= 24 &&
      bookletHead(wantStem).startsWith(bookletHead(haveStem).slice(0, 18))
    const filledOpts = (Array.isArray(cur?.options) ? cur.options : []).filter((o) => String(o ?? '').trim()).length
    const builtOpts = (Array.isArray(built.options) ? built.options : []).filter((o) => String(o ?? '').trim()).length
    const missingOpts = builtOpts >= 3 && filledOpts < Math.min(3, builtOpts)
    const figureUrls = (value) =>
      [...String(value ?? '').matchAll(/https?:\/\/cdn\.mathpix\.com\/[^\s)}"'\]]+/gi)].map((m) => m[0])
    const builtOptUrls = figureUrls((built.options || []).join('\n'))
    const haveOptUrls = figureUrls((Array.isArray(cur?.options) ? cur.options : []).join('\n'))
    const figureOptsMissing =
      builtOptUrls.length >= 4 &&
      builtOptUrls.some((url) => !haveOptUrls.includes(url)) &&
      optionFigureCount(cur?.options) < 4
    const optWords = (opts) =>
      (Array.isArray(opts) ? opts : [])
        .map((o) => String(o ?? '').replace(/\\includegraphics[\s\S]*?\}|!\[[^\]]*\]\([^)]*\)|https?:\/\/\S+/g, ' '))
        .join(' ')
    // Picture choices cut from the page stand in for the scan's pictures or structure codes.
    const drawnChoices =
      headHit &&
      filledOpts >= 4 &&
      filledOpts === builtOpts &&
      cur.options.every((o) => /\/original\/crops\//.test(String(o ?? ''))) &&
      built.options.every((o) => /<smiles\b|cdn\.mathpix\.com|\/original\/crops\//i.test(String(o ?? '')))
    const wrongOpts =
      !drawnChoices &&
      builtOpts >= 3 &&
      filledOpts >= 1 &&
      !sameOptionBodies(cur?.options, built.options) &&
      bookletOverlap(optWords(cur?.options), optWords(built.options)) < 0.34 &&
      bookletOverlap(optWords(built.options), optWords(cur?.options)) < 0.34
    // List-I rows taken from another question (2024 P1 Math Q16 showed Q14's matrices rows).
    const listIRows = (s) =>
      [...String(s ?? '').matchAll(/(?:^|\n)[ \t]*\(\s*[PQRS]\s*\)[ \t]*([^\n]*)/g)].map((m) => m[1]).join('\n')
    const haveRows = listIRows(haveStem)
    const builtRows = listIRows(built.text)
    const wrongListRows =
      bookletWords(builtRows).length >= 4 &&
      bookletWords(haveRows).length >= 4 &&
      bookletOverlap(haveRows, builtRows) < 0.34 &&
      bookletOverlap(builtRows, haveRows) < 0.34
    // Rows the booklet labels but the card lost: a List-I left as "List -I" or pictures with
    // only "(P)" printed (2025 P1 Physics Q15, Q16).
    const labelSet = (s, re) => new Set([...String(s ?? '').matchAll(re)].map((m) => m[1].toUpperCase()))
    const rowLabelsI = /(?:^|\n)[ \t]*\(\s*([PQRS])\s*\)/gi
    const rowLabelsII = /(?:^|\n)[ \t]*\(\s*([1-5])\s*\)/g
    const builtI = labelSet(built.text, rowLabelsI)
    const builtII = labelSet(built.text, rowLabelsII)
    const listRowsLost =
      builtI.size >= 4 &&
      builtII.size >= 4 &&
      (labelSet(haveStem, rowLabelsI).size < builtI.size || labelSet(haveStem, rowLabelsII).size < builtII.size) &&
      !/\\begin\{tabular\}/.test(haveStem)
    // "(2) $\sqrt{5}\n(3) (-2$, 6)": one inline formula runs into the next list row (2024 P1 Math Q15).
    const rowSpanningMath = (s) => /\$[^$\n]+\n[ \t]*\(\s*(?:[PQRS]|[1-5])\s*\)[^$\n]*\$/.test(String(s ?? ''))
    const mathAcrossRows = rowSpanningMath(haveStem) && !rowSpanningMath(built.text)
    // A raw List-I / List-II tabular does not draw on the card; the booklet gives clean rows.
    const tableListsFlattened =
      /\\begin\{tabular\}/.test(haveStem) &&
      !/\\begin\{tabular\}/.test(String(built.text ?? '')) &&
      /(?:^|\n)[ \t]*\(\s*P\s*\)\s+\S/.test(String(built.text ?? '')) &&
      /(?:^|\n)[ \t]*\(\s*1\s*\)\s+\S/.test(String(built.text ?? ''))
    // The printed key glued onto an option ("… H2O {Ans. (C)", 2024 P1 Chem Q4).
    const keyInOption = (opts) =>
      (Array.isArray(opts) ? opts : []).some((o) => /\bAns\.\s*\(?[A-D1-9]\b/.test(String(o ?? '')))
    const gluedKeyOpts = builtOpts >= 3 && keyInOption(cur?.options) && !keyInOption(built.options)
    const flatVectors =
      /\\overrightarrow\b/.test(wantStem) &&
      /\\overline\b/.test(haveStem) &&
      !/\\overrightarrow\b/.test(haveStem)
    const pictureMarks = (value) => {
      const s = String(value ?? '')
      return Math.max(
        (s.match(/!\[[^\]]*\]\(/g) || []).length,
        (s.match(/\\includegraphics/g) || []).length,
        (s.match(/\/original\/crops\//g) || []).length,
      )
    }
    const builtSolFigs = pictureMarks(withoutBookletAdvertisements(String(built.solution ?? ''), ocr))
    const haveSolFigs = pictureMarks(cur?.solution)
    // The whole printed solution already shows every drawing in it.
    const wholePrintedSol = haveSolFigs >= 1 && /printed_solution=1/.test(String(cur?.solution ?? ''))
    const missingSolFigs = !wholePrintedSol && builtSolFigs >= 1 && haveSolFigs < builtSolFigs
    const builtStemFigs = pictureMarks(withoutBookletAdvertisements(`${built.text}\n${(built.options || []).join('\n')}`, ocr))
    const haveStemFigs = pictureMarks(`${haveStem}\n${(Array.isArray(cur?.options) ? cur.options : []).join('\n')}`)
    const missingStemFigs = builtStemFigs > haveStemFigs
    const storedSol = String(cur?.solution ?? '')
    const bookletSol = String(entry.solution ?? '')
    const storedHead = storedSol.split('\n')[0].trim()
    const bookHead = bookletSol.split('\n')[0].trim()
    const printedKey = String(entry.answer || cur?.numericalAnswer || cur?.correctNumerical || '').trim()
    const truncatedHead =
      (Boolean(bookHead) &&
        Boolean(storedHead) &&
        bookHead !== storedHead &&
        bookHead.endsWith(storedHead) &&
        bookHead.length - storedHead.length <= 2) ||
      (/^-?\d+(?:\.\d+)?$/.test(printedKey) &&
        Boolean(storedHead) &&
        storedHead !== printedKey &&
        printedKey.endsWith(storedHead) &&
        printedKey.length - storedHead.length <= 2)
    const solOverlap = bookletOverlap(storedSol, bookletSol)
    // Working made only of formulas has no words to compare.
    const comparable = bookletWords(storedSol).length > 0 && bookletWords(bookletSol).length > 0
    const wrongSol =
      bookletSol.trim().length > 24 &&
      storedSol.trim().length > 12 &&
      comparable &&
      solOverlap < 0.25
    const replace =
      placeholder ||
      cardScrapOptions(cur) ||
      missingOpts ||
      figureOptsMissing ||
      wrongOpts ||
      wrongListRows ||
      listRowsLost ||
      mathAcrossRows ||
      tableListsFlattened ||
      gluedKeyOpts ||
      flatVectors ||
      truncated ||
      missingStemFigs ||
      !headHit
    if (replace) {
      const kept = keepBookletCardFigures(built, cur)
      const next = {
        ...kept,
        id: cur?.id || built.id,
        adminEdited: false,
      }
      // A card without the flag is already unlocked; adding `adminEdited: false` alone is not a change.
      if (cur && cur.adminEdited == null) delete next.adminEdited
      if (JSON.stringify(next) !== JSON.stringify(cur)) {
        questions[slot - 1] = next
        releaseAdminEditIndexes.push(slot - 1)
        changed += 1
      }
      continue
    }
    const missingSol = !storedSol.trim() && bookletSol.trim()
    const preparedBook = bookletSol.trim() ? prepareInstituteSolutionForStore(bookletSol) : ''
    const storedDirty =
      visibleLatexSourceHits(storedSol).length > 0 || Boolean(mathDrawFailure(storedSol))
    const bookClean =
      Boolean(preparedBook) &&
      visibleLatexSourceHits(preparedBook).length === 0 &&
      !mathDrawFailure(preparedBook)
    const dirtySol = storedDirty && bookClean && preparedBook !== storedSol
    const fixedOpts = repairInstituteCardOptions(cur?.options)
    const builtOptsFixed = repairInstituteCardOptions(built.options)
    const nextOpts = fixedOpts || (builtOptsFixed && builtOpts >= 3 ? built.options : null)
    if (nextOpts && JSON.stringify(nextOpts) !== JSON.stringify(cur?.options || [])) {
      questions[slot - 1] = { ...(questions[slot - 1] || cur), options: nextOpts }
      changed += 1
    }
    const baseAns = questions[slot - 1] || cur
    const haveAns =
      baseAns?.correctIndex != null ||
      (Array.isArray(baseAns?.correctIndices) && baseAns.correctIndices.length) ||
      baseAns?.correctNumerical != null ||
      baseAns?.correctInteger != null ||
      baseAns?.bonusMarksToAll === true
    const signLost =
      baseAns?.answerSource === 'institute' &&
      typeof baseAns?.correctNumerical === 'number' &&
      typeof built.correctNumerical === 'number' &&
      built.correctNumerical < 0 &&
      Math.abs(baseAns.correctNumerical + built.correctNumerical) < 1e-9
    if ((!haveAns || signLost) && built.answerSource === 'institute') {
      questions[slot - 1] = {
        ...baseAns,
        correctIndex: built.correctIndex,
        correctIndices: built.correctIndices,
        correctInteger: built.correctInteger,
        correctNumerical: built.correctNumerical,
        numericalTolerance: built.numericalTolerance,
        numericalAlternatives: built.numericalAlternatives,
        ...(built.bonusMarksToAll === true ? { bonusMarksToAll: true } : {}),
        answerSource: 'institute',
        answerInstitute: built.answerInstitute,
        questionType: built.questionType || baseAns.questionType,
      }
      changed += 1
    }
    if (wrongSol || missingSol || (truncatedHead && bookletSol.trim()) || dirtySol || missingSolFigs) {
      const prepared = prepareInstituteSolutionForStore(entry.solution)
      if (prepared) {
        const base = questions[slot - 1] || cur
        const solution = keepOriginalPageFigures(prepared, base?.solution)
        const bare = (s) => String(s ?? '').replace(/[\s$]/g, '')
        // Only the spacing or dollar marks differ: rewriting it starts the same loop again.
        if (!missingSol && bare(solution) === bare(base?.solution)) continue
        if (!missingSol && !wrongSol && !truncatedHead && !missingSolFigs && base?.solutionInstitute === solution) continue
        const next = {
          ...base,
          solution,
          solutionSource: 'institute',
          solutionInstitute: solution,
          adminEdited:
            missingSol
              ? false
              : base?.adminEdited === true && String(base?.solutionSource ?? '') === 'admin_edit'
                ? true
                : false,
        }
        if (next.adminEdited === false && base?.adminEdited == null) delete next.adminEdited
        if (JSON.stringify(next) !== JSON.stringify(base)) {
          questions[slot - 1] = next
          if (next.adminEdited !== true) releaseAdminEditIndexes.push(slot - 1)
          changed += 1
        }
      }
    }
  }
  if (!paper.adminFacts?.confirmedAt) {
    questions = stampBookletScanFacts(questions, ocr, paper)
  }
  if (paper.adminFacts?.confirmedAt) {
    try {
      // Stamp type / passage / subject. Do not re-order: booklet slots are already right,
      // and affinity matching swaps “The value of …” numericals (2021 P2).
      const beforeFacts = questions
      questions = enforceAdminFactsOnQuestions(questions, paper.adminFacts, ocr)
      questions = questions.map((q, i) => {
        const prev = beforeFacts[i]
        if (!q || !prev) return q
        const text = keepOriginalPageFigures(q.text, prev.text)
        const passageText = keepOriginalPageFigures(q.passageText, prev.passageText)
        const solution = keepOriginalPageFigures(q.solution, prev.solution)
        const options = Array.isArray(q.options) && Array.isArray(prev.options)
          ? q.options.map((opt, oi) => keepOriginalPageFigures(opt, prev.options[oi]))
          : q.options
        if (
          text === q.text &&
          passageText === String(q.passageText ?? '') &&
          solution === String(q.solution ?? '') &&
          JSON.stringify(options ?? null) === JSON.stringify(q.options ?? null)
        ) {
          return q
        }
        return { ...q, text, passageText, solution, options }
      })
    } catch {
      /* keep realigned cards */
    }
  }
  const changedNow = questions.filter((q, i) => JSON.stringify(q) !== JSON.stringify((paper.questions || [])[i])).length
  if (!changedNow) return { ok: true, changed: 0, paper }
  const saved = updateOfficialPyqPendingPaper(paper.id, {
    questions,
    expectedQuestionCount: expected >= 8 ? expected : questions.length,
    allowPublishedQuestionWrite: paper.status === 'approved',
    releaseAdminEditIndexes,
    notes: [
      String(paper.notes || '').trim(),
      `Auto-repair put ${changedNow} booklet card(s) back on the right question from stored OCR.`,
    ]
      .filter(Boolean)
      .join('\n\n'),
  })
  if (!saved) return { ok: false, changed: 0, error: 'Could not save the realigned paper.' }
  return { ok: true, changed: changedNow, paper: saved }
}

/**
 * Rebuild a broken Official PYQ paper from stored OCR that is really an institute solutions
 * booklet (e.g. FIITJEE JEE Main with Ans./Sol. for all 90). Used when the paper upload was the
 * solutions PDF and the normal Mathpix split only made a handful of cards.
 * @param {string} paperId
 * @param {{ institute?: string, ocrText?: string }} [opts]
 * @returns {{ ok: boolean, built?: number, withSol?: number, withAns?: number, error?: string, paper?: any }}
 */
export function rebuildOfficialPyqFromInstituteSolutionsOcr(paperId, opts = {}) {
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper) return { ok: false, error: 'Paper not found.' }
  if (paper.status === 'published') {
    return { ok: false, error: 'Unpublish first, then rebuild from the institute solutions OCR.' }
  }
  const preferred = String(
    opts.ocrText || officialPyqStoredOcrTextLocal(paper) || paper.preparedText || '',
  ).trim()
  const ocr = preferred
  if (ocr.length < 400) return { ok: false, error: 'This paper has no stored OCR to rebuild from.' }
  if (pdfTextIsMathFontJunk(ocr) && !/\$|\\frac/.test(ocr.slice(0, 12000))) {
    return {
      ok: false,
      error:
        'Stored OCR looks like PDF maths-font junk. Re-read with Mathpix (vision OCR in notes), then rebuild.',
    }
  }
  const name = cleanInstituteName(opts.institute || paper.instituteSolutions?.institute || 'FIITJEE')
  const read = readInstituteSolutions(ocr, { institute: name })
  if (!read?.entries?.size) {
    return { ok: false, error: 'Could not find institute question / Ans. / Sol. blocks in the stored OCR.' }
  }
  /** @type {any[]} */
  let questions = []
  let withSol = 0
  let withAns = 0
  const subjectOrder = bookletSubjectOrder(paper, read, ocr)
  /** @type {Map<string, number>} */
  const perSubject = new Map()
  for (const key of read.entries.keys()) {
    const at = String(key).lastIndexOf(':')
    const sub = at > 0 && !String(key).startsWith('#') ? String(key).slice(0, at).toLowerCase() : ''
    const n = Number(at > 0 ? String(key).slice(at + 1) : 0) || 0
    if (!sub || !(n > 0)) continue
    perSubject.set(sub, Math.max(perSubject.get(sub) || 0, n))
  }
  const inferredSubject = fillUnkeyedSubjectCounts(read, subjectOrder, perSubject)
  const sorted = [...read.entries.entries()].sort((a, b) =>
    compareInstituteEntryKeys(a[0], b[0], subjectOrder),
  )
  const slotCtx = {
    adminFacts: paper.adminFacts,
    subjectOrder,
    perSubject,
    exam: paper.exam,
  }
  for (const [key, entry] of sorted) {
    const n = Number(String(key).split(':').pop())
    if (!Number.isFinite(n) || n < 1) continue
    const subject =
      subjectForInstituteKey(key, inferredSubject) ||
      (paper.exam === 'jee-main' ? jeeMainSubjectForNumber(n, paper) : '')
    const slot = continuousSlotForInstituteEntry(subject, n, slotCtx)
    const cardKey = subject && String(key).startsWith('#') ? `${subject}:${n}` : key
    const card = cardFromInstituteEntry(entry, n, paper, cardKey, slot)
    if (!card) continue
    if (card.answerSource === 'institute') withAns += 1
    if (card.solutionSource === 'institute') withSol += 1
    questions.push(card)
  }
  const expected =
    paper.exam === 'jee-main'
      ? jeeMainExpectedCount(paper)
      : Math.max(
          Number(paper.expectedQuestionCount) || 0,
          Number(paper.adminFacts?.totalQuestions) || 0,
          Number(paper.uploadConfirmedExpected) || 0,
          questions.length,
        )
  // Full papers need ≥8; a confirmed short fixture (e.g. 6) may rebuild to that count.
  if (questions.length < 4 || (questions.length < 8 && expected >= 8)) {
    return {
      ok: false,
      error: `Rebuild found only ${questions.length} usable question(s) — need a clearer institute solutions OCR.`,
      built: questions.length,
    }
  }
  // Pad honest empty slots, then stamp subject/type from confirmed Paper facts.
  if (expected >= 8) {
    questions = reserveOfficialPyqMissingSlots(questions, expected, paper.id)
    if (paper.adminFacts?.confirmedAt) {
      try {
        questions = alignQuestionsToAdminFactSlots(questions, paper.adminFacts, ocr)
      } catch {
        /* keep subject-ordered rebuild */
      }
    } else {
      questions = stampBookletScanFacts(questions, ocr, paper)
    }
  }
  // After facts stamp MCQ types, peel SMILES / plot figures still stuck in stems.
  questions = questions.map((q) => {
    try {
      return applyCheapOfficialPyqCardRepairs(q, ocr).card
    } catch {
      return q
    }
  })
  const releaseAdminEditIndexes = (Array.isArray(paper.questions) ? paper.questions : []).map((_, i) => i)
  // Keep preparedText aligned with the Mathpix OCR we rebuilt from (never leave PDF font junk).
  const restorePrepared =
    ocr.length >= 400 &&
    (pdfTextIsMathFontJunk(String(paper.preparedText || '')) ||
      String(paper.preparedText || '').trim() !== ocr)
  const filledBuilt = questions.filter((q) => q && !isOfficialPyqPlaceholder(q)).length
  const saved = updateOfficialPyqPendingPaper(paper.id, {
    questions,
    expectedQuestionCount: expected >= 8 ? expected : questions.length,
    allowPublishedQuestionWrite: paper.status === 'approved',
    allowEmptyQuestions: false,
    ...(restorePrepared ? { preparedText: ocr } : {}),
    // Drop prior hand-edit locks — this rebuild replaces the whole card set from OCR.
    releaseAdminEditIndexes,
    instituteSolutions: {
      ...(paper.instituteSolutions && typeof paper.instituteSolutions === 'object' ? paper.instituteSolutions : {}),
      institute: name,
      appliedAt: Date.now(),
      rebuiltFromOcr: true,
      answers: withAns,
      solutions: withSol,
      subjectOrdered: true,
    },
    notes: [
      String(paper.notes || '')
        .replace(/\n*Extract summary:[^\n]*/gi, '')
        .trim(),
      `Extract summary: Rebuilt ${filledBuilt} questions from institute solutions OCR (${name}) · subject order ${subjectOrder.join(' → ') || 'n/a'} · ${withAns} answers · ${withSol} solutions`,
    ]
      .filter(Boolean)
      .join('\n\n'),
  })
  if (!saved) return { ok: false, error: 'Could not save the rebuilt paper.' }
  return { ok: true, built: filledBuilt, withAns, withSol, paper: saved }
}

/**
 * When preparedText was overwritten with PDF font junk but notes still hold Mathpix vision OCR,
 * restore preparedText and rebuild institute booklet cards (fixes Shift-2 garbage stems).
 * @param {string} paperId
 * @param {{ institute?: string }} [opts]
 */
export function repairOfficialPyqBookletFromMathpixNotes(paperId, opts = {}) {
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper) return { ok: false, repaired: false, error: 'Paper not found.' }
  if (paper.status === 'published') return { ok: true, repaired: false, paper }
  const mathpix = String(officialPyqStoredOcrTextLocal(paper) || '').trim()
  const prepared = String(paper.preparedText || '')
  const needs =
    mathpix.length >= 400 &&
    (pdfTextIsMathFontJunk(prepared) ||
      (instituteSolutionLooksLikeRawPdf(prepared.slice(0, 8000)) && /\$|\\frac/.test(mathpix.slice(0, 12000))))
  if (!needs) return { ok: true, repaired: false, paper }
  if (!ocrLooksLikeInstituteSolutionsBooklet(mathpix) && !paper.instituteSolutions?.rebuiltFromOcr) {
    const saved = updateOfficialPyqPendingPaper(paper.id, { preparedText: mathpix })
    return { ok: true, repaired: Boolean(saved), restoredPrepared: true, paper: saved || paper }
  }
  return {
    ...rebuildOfficialPyqFromInstituteSolutionsOcr(paperId, {
      institute: opts.institute || paper.instituteSolutions?.institute || 'FIITJEE',
      ocrText: mathpix,
    }),
    repaired: true,
    restoredPrepared: true,
  }
}

export async function rereadStoredInstituteSolutions(paperId, institute, onProgress) {
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper) return { ok: false, error: 'Paper not found.' }
  const name = cleanInstituteName(institute || paper.instituteSolutions?.institute)
  if (!name) return { ok: false, error: 'Type the institute name first (for example Allen or Resonance).' }
  let res
  try {
    res = await fetch(`/api/official-pyq/original/${encodeURIComponent(paperId)}/institute/file`)
  } catch {
    return { ok: false, error: 'Hybrid AI (port 8000) is not running.' }
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null)
    return { ok: false, error: String(data?.detail?.message || 'No institute PDF is stored for this paper.') }
  }
  const blob = await res.blob()
  const fileName = paper.instituteSolutions?.fileName || 'institute.pdf'
  const file = new File([blob], fileName, { type: 'application/pdf' })
  return addInstituteSolutionsToOfficialPyqPaper(paperId, file, name, onProgress)
}

/**
 * Add institute solutions from one PDF, or up to 3 subject-wise parts (Physics / Chemistry / Maths).
 * Parts are OCR’d separately and merged before matching onto the paper.
 * @param {string} paperId
 * @param {File | File[] | FileList} fileOrFiles
 * @param {string} institute
 * @param {(pct: number) => void} [onProgress]
 */
export async function addInstituteSolutionsToOfficialPyqPaper(paperId, fileOrFiles, institute, onProgress) {
  const name = cleanInstituteName(institute)
  if (!name) return { ok: false, error: 'Type the institute name first (for example Allen or Resonance).' }
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper) return { ok: false, error: 'Paper not found.' }
  if (paper.status === 'published' || paper.status === 'rejected' || isOtherPaper(paper)) {
    return applyInstituteSolutionsToOfficialPyqPaper(paperId, '', { institute: name })
  }
  const { orderFilesBySubjectPart } = await import('./uploadPipelineManifest.js')
  const files = orderFilesBySubjectPart(
    (Array.isArray(fileOrFiles) || typeof fileOrFiles?.length === 'number'
      ? [...fileOrFiles]
      : [fileOrFiles]
    )
      .filter(Boolean)
      .slice(0, 3),
  )
  if (!files.length) return { ok: false, error: 'Choose a solutions PDF (or up to 3 subject-wise parts).' }
  const file = files[0]
  const stored = await storeInstitutePdf(paperId, file, name)
  /** @type {string[]} */
  const texts = []
  /** @type {any} */
  let mergedRead = null
  for (let i = 0; i < files.length; i += 1) {
    const part = files[i]
    const picked = await readInstituteSolutionsFileText(
      part,
      name,
      (p) => {
        if (!onProgress) return
        const slice = 100 / files.length
        onProgress(Math.round(i * slice + (Number(p) || 0) * (slice / 100)))
      },
      { paperId: stored.ok && i === 0 ? paperId : '' },
    )
    if (picked?.text) texts.push(String(picked.text))
    if (picked?.read?.entries?.size) {
      if (!mergedRead) mergedRead = picked.read
      else {
        for (const [k, v] of picked.read.entries) mergedRead.entries.set(k, v)
      }
    }
  }
  const { joinOrderedOcrParts } = await import('./uploadPipelineManifest.js')
  const text = joinOrderedOcrParts(...texts)
  const read = mergedRead?.entries?.size
    ? mergedRead
    : readInstituteSolutions(text, { institute: name })
  const links = read ? mathpixPictureLinksIn([...read.entries.values()].map((e) => [e.solution, e.question])) : []
  const pictures = links.length ? await keepInstitutePicturesLocal(paperId, links, { pdfStored: stored.ok }) : { kept: 0, failed: 0 }
  const fileName = files.length === 1 ? file.name : files.map((f) => f.name).join(' + ')
  let result = applyInstituteSolutionsToOfficialPyqPaper(paperId, text, {
    institute: name,
    fileName,
    pdfStored: stored.ok,
    read,
  })
  if (!result.ok) return result
  /** @type {{ kept?: number, failed?: number, added?: number }} */
  let pictureInfo = pictures
  if (stored.ok) {
    const recovered = await applyInstituteSolutionFiguresToPaper(paperId)
    if (recovered.ok && recovered.added) {
      pictureInfo = { ...pictures, kept: (pictures.kept || 0) + recovered.added, added: recovered.added }
      result = { ...result, paper: recovered.paper || result.paper }
    }
  }
  // Drop still-unreadable institute sols so Hybrid AI can fill only the leftover gap (~5–10%).
  const cleared = clearPoorInstituteSolutionsForHybrid(paperId)
  const afterClear = cleared.ok && cleared.cleared ? getOfficialPyqPendingPaper(paperId) : result.paper
  const clearNote =
    cleared.ok && cleared.cleared
      ? ` Cleared ${cleared.cleared} unreadable institute solution(s) for Hybrid AI to fill later.`
      : ''
  const partsNote = files.length > 1 ? ` Merged ${files.length} subject-wise parts.` : ''
  const textSource = files.length > 1 ? 'merged_parts' : 'mathpix'
  return {
    ...result,
    paper: afterClear || result.paper,
    pictures: pictureInfo,
    pdfStored: stored.ok,
    textSource,
    clearedPoor: cleared.ok ? cleared.cleared : 0,
    note:
      instituteResultNote(
        { ...result, paper: afterClear || result.paper },
        { institute: name, fileName, pictures: pictureInfo, pdfStored: stored.ok, textSource },
      ) +
      partsNote +
      clearNote,
  }
}
