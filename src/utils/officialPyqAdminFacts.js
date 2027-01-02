/**
 * Paper facts the admin confirms (per subject: question numbers, types, options,
 * passages, match-list sizes). Once confirmed they replace the facts read from
 * the OCR instructions for splitting, the quality check and the Approve lock.
 * Pure functions only — no store access.
 */

import { buildPaperFacts, shapeOfficialPyqDrafts } from './officialPyqPaperFacts.js'
import {
  MATRIX_GRID_DEFAULT_COLS,
  MATRIX_GRID_DEFAULT_ROWS,
  MATRIX_GRID_FACT_TYPE,
  withFactType,
} from './matrixGridPyq.js'
import { stripHindiOcr } from './stripHindiOcr.js'
import { labelNumberedQuestions } from './numberedQuestionMarkers.js'
import { inferSubjectFromPaperBlob } from './parsePaperSectionMap.js'
import { isOfficialPyqPlaceholder, makeOfficialPyqPlaceholder } from './officialPyqMissingSlots.js'
import { keepOriginalPageFigures } from './mathpixMedia.js'

/** Subject from stem when OCR tags are missing / facts-stamped (single-hit ok). */
function contentSubjectGuess(text) {
  const inferred = String(inferSubjectFromPaperBlob(text) || '').trim().toLowerCase()
  if (inferred) return inferred
  const t = String(text ?? '')
  if (
    /\bmatrix\b|differentiable|\\mathbb\{R\}|five digit|probability|tan\s*\^?\{?-?1\}|polynomial|determinant|position vectors?|obtuse angled triangle/i.test(
      t,
    )
  ) {
    return 'mathematics'
  }
  if (
    /electric field|electromagnetic|young.?s|monochromatic|glass slab|radioactive|capacitor|magnetic field|thermodynamic processes|internal energy|isobaric|latent heat|relative velocit|thin rod|free to rotate|hollow spherical|black bod(?:y|ies)|evacuated hollow|angular momentum|moment of inertia|centre of mass|center of mass|projectile|equipotential|circuit shown/i.test(
      t,
    )
  ) {
    return 'physics'
  }
  if (
    /\\ce\{|colloids|urea|isomer|molecul|organic|reagent|hybridisation|smiles|reaction scheme|percentage yields|molal|boiling point|enthalpy|\\Delta H|\\Delta S/i.test(
      t,
    )
  ) {
    return 'chemistry'
  }
  return ''
}

/** Subject read from a printed heading ("PART II: CHEMISTRY"), not guessed from words. */
const HEADING_SUBJECT_SOURCES = new Set(['institute_ocr', 'paper', 'paper_header', 'printed_reset', 'section_cycle'])

/** The heading the card's subject was read from; survives the facts stamp while the subject agrees. */
function subjectHeadingOf(q) {
  const src = String(q?.subjectSource || '')
  if (HEADING_SUBJECT_SOURCES.has(src)) return src
  return HEADING_SUBJECT_SOURCES.has(String(q?.subjectHeading || '')) ? String(q.subjectHeading) : ''
}

/** True when a printed heading puts this card in `subject`; a keyword guess must not move it. */
function subjectFromHeading(q, subject) {
  const want = String(subject || '').trim().toLowerCase()
  return Boolean(want && subjectHeadingOf(q) && String(q?.subject || '').trim().toLowerCase() === want)
}

export const ADMIN_FACTS_VERSION = 1

export const FACT_SUBJECTS = [
  { id: 'physics', label: 'Physics' },
  { id: 'chemistry', label: 'Chemistry' },
  { id: 'mathematics', label: 'Mathematics' },
]

export const FACT_TYPES = [
  { id: 'single_correct', label: 'Only one correct', options: 4 },
  { id: 'multiple_correct', label: 'One or more correct', options: 4 },
  { id: 'integer', label: 'Integer', options: 0 },
  { id: 'numerical', label: 'Numerical (decimal)', options: 0 },
  { id: 'matrix_match', label: 'Match the lists', options: 4 },
  { id: MATRIX_GRID_FACT_TYPE, label: 'Matrix match (grid)', options: 0, listI: MATRIX_GRID_DEFAULT_ROWS, listII: MATRIX_GRID_DEFAULT_COLS },
]

/** A type whose answer is ticked on the paper, not picked from options. */
export function typeHasNoOptions(type) {
  return type === 'integer' || type === 'numerical' || type === MATRIX_GRID_FACT_TYPE
}

const TYPE_IDS = new Set(FACT_TYPES.map((t) => t.id))
const SUBJECT_IDS = FACT_SUBJECTS.map((s) => s.id)

export function subjectLabel(id) {
  return FACT_SUBJECTS.find((s) => s.id === id)?.label || String(id || '')
}

export function defaultOptionsFor(type) {
  return FACT_TYPES.find((t) => t.id === type)?.options ?? 4
}

/** Default Column I / Column II sizes for a type ('' when the type has none). */
export function defaultListSizesFor(type) {
  const t = FACT_TYPES.find((row) => row.id === type)
  return { listI: t?.listI ?? '', listII: t?.listII ?? '' }
}

/** @returns {{ from: number|'', to: number|'', type: string, options: number|'', listI: number|'', listII: number|'' }} */
export function emptyFactRow(from = '') {
  return { from, to: '', type: 'single_correct', options: 4, listI: '', listII: '' }
}

function int(value) {
  const n = Number(String(value ?? '').trim())
  return Number.isInteger(n) ? n : NaN
}

/**
 * "13-14, 15-16" → [[13, 14], [15, 16]]. Bad pieces are returned in `bad`.
 * @param {unknown} text
 */
export function parsePassageGroups(text) {
  /** @type {number[][]} */
  const groups = []
  /** @type {string[]} */
  const bad = []
  for (const piece of String(text ?? '').split(/[,;]+/)) {
    const t = piece.trim()
    if (!t) continue
    const m = t.match(/^Q?\s*(\d{1,3})\s*(?:-|–|to|and)\s*Q?\s*(\d{1,3})$/i)
    if (!m) {
      bad.push(t)
      continue
    }
    groups.push([Number(m[1]), Number(m[2])])
  }
  return { groups, bad }
}

export function formatPassageGroups(groups) {
  return (Array.isArray(groups) ? groups : []).map(([a, b]) => `${a}-${b}`).join(', ')
}

function rowsSignature(rows) {
  return rows.map((r) => `${r.to - r.from + 1}:${r.type}`).join('|')
}

/**
 * Pre-fill from the printed instructions. The admin checks and confirms it.
 * @param {unknown} ocr
 * @param {unknown[]} [questions]
 */
export function draftAdminFacts(ocr, questions = []) {
  const read = buildPaperFacts(ocr)
  /** @type {Map<number, { subject: string, sections: any[] }>} */
  const parts = new Map()
  for (const s of read.sections || []) {
    const key = Number(s.part) || 0
    if (!parts.has(key)) parts.set(key, { subject: s.subject || '', sections: [] })
    const part = parts.get(key)
    if (!part.subject && s.subject) part.subject = s.subject
    part.sections.push(s)
  }
  const order = []
  for (const part of parts.values()) {
    if (part.subject && !order.includes(part.subject)) order.push(part.subject)
  }
  for (const id of SUBJECT_IDS) if (order.length < 3 && !order.includes(id)) order.push(id)

  const toRows = (sections) => {
    const rows = []
    const passages = []
    let next = 1
    for (const s of sections) {
      const count = Number(s.count) || 0
      if (!count) continue
      const type = TYPE_IDS.has(s.type) ? s.type : 'single_correct'
      rows.push({
        from: next,
        to: next + count - 1,
        type,
        options: defaultOptionsFor(type),
        listI: Number(s.listI) > 0 ? Number(s.listI) : '',
        listII: Number(s.listII) > 0 ? Number(s.listII) : '',
      })
      const stems = Number(s.stems) || 0
      const each = stems > 0 ? count / stems : 0
      if (Number.isInteger(each) && each >= 2) {
        for (let a = next; a + each - 1 <= next + count - 1; a += each) passages.push([a, a + each - 1])
      }
      next += count
    }
    return { rows, passages: formatPassageGroups(passages) }
  }

  const partList = [...parts.values()]
  const first = partList.length ? toRows(partList[0].sections) : { rows: [], passages: '' }
  const shaped = partList.map((p) => toRows(p.sections))
  const samePattern =
    shaped.length <= 1 ||
    shaped.every((p) => rowsSignature(p.rows) === rowsSignature(first.rows) && p.passages === first.passages)
  const perSubject = first.rows.length ? first.rows[first.rows.length - 1].to : 0
  const maxPrinted = Math.max(
    0,
    ...(Array.isArray(questions) ? questions : []).map((q) => Number(q?.printedNumber) || 0),
  )
  const numbering =
    numberingPrintedInOcr(ocr, perSubject) ||
    (perSubject && maxPrinted > perSubject + 2 ? 'continuous' : 'restart')

  /** @type {Record<string, { rows: any[], passages: string }>} */
  const bySubject = {}
  order.forEach((id, k) => {
    bySubject[id] = shaped[k] ? shaped[k] : { rows: [emptyFactRow(1)], passages: '' }
  })

  return {
    version: ADMIN_FACTS_VERSION,
    totalQuestions: read.expectedQuestionCount || '',
    subjectOrder: order.slice(0, 3),
    numbering,
    samePattern,
    pattern: first.rows.length ? first : { rows: [emptyFactRow(1)], passages: '' },
    bySubject,
    readFromPaper: read.sections?.length > 0,
    readNotes: read.notes || [],
  }
}

function cleanRow(r) {
  return {
    from: int(r?.from),
    to: int(r?.to),
    type: String(r?.type || ''),
    options: r?.options === '' || r?.options == null ? NaN : int(r.options),
    listI: r?.listI === '' || r?.listI == null ? 0 : int(r.listI),
    listII: r?.listII === '' || r?.listII == null ? 0 : int(r.listII),
  }
}

/**
 * Check the form and build one slot per question in paper order.
 * @param {any} admin
 * @returns {{ errors: string[], slots: Array<{ subject: string, part: number, printed: number, type: string, options: number, listI: number, listII: number, passage: string }> }}
 */
export function validateAdminFacts(admin) {
  const errors = []
  const slots = []
  const order = (Array.isArray(admin?.subjectOrder) ? admin.subjectOrder : []).filter(Boolean)
  if (!order.length) errors.push('Pick the subject order.')
  if (new Set(order).size !== order.length) errors.push('A subject is listed twice in the subject order.')
  const total = int(admin?.totalQuestions)
  if (!(total > 0)) errors.push('Enter the total number of questions printed on the paper.')
  const same = admin?.samePattern !== false
  const continuous = admin?.numbering === 'continuous'
  let offset = 0

  order.forEach((subject, part) => {
    const name = subjectLabel(subject)
    const block = same ? admin?.pattern : admin?.bySubject?.[subject]
    const where = same ? 'Section pattern' : name
    const rows = (Array.isArray(block?.rows) ? block.rows : []).map(cleanRow)
    if (!rows.length) {
      errors.push(`${where}: add at least one section.`)
      return
    }
    const shift = same && continuous ? offset : 0
    let expectFrom = same ? 1 : rows[0].from
    rows.forEach((r, i) => {
      const label = `${where}, section ${i + 1}`
      if (!(r.from > 0) || !(r.to > 0)) {
        errors.push(`${label}: enter both question numbers.`)
        return
      }
      if (r.from > r.to) errors.push(`${label}: "from" Q${r.from} is after "to" Q${r.to}.`)
      if (r.from !== expectFrom) {
        errors.push(
          r.from > expectFrom
            ? `${where}: Q${expectFrom}–Q${r.from - 1} are in no section.`
            : `${label}: Q${r.from} overlaps the section before it.`,
        )
      }
      expectFrom = r.to + 1
      if (!TYPE_IDS.has(r.type)) errors.push(`${label}: pick the question type.`)
      const isMcq = r.type === 'single_correct' || r.type === 'multiple_correct' || r.type === 'matrix_match'
      if (isMcq && !(r.options >= 2)) errors.push(`${label}: enter how many options (usually 4).`)
      if (r.type === MATRIX_GRID_FACT_TYPE && (!(r.listI >= 1) || !(r.listII >= 1))) {
        errors.push(`${label}: enter how many Column I rows and Column II rows (usually 4 and 5).`)
      }
    })
    const { groups, bad } = parsePassageGroups(block?.passages)
    for (const piece of bad) errors.push(`${where}: passage "${piece}" — write it like 13-14.`)
    const first = rows[0].from
    const last = rows[rows.length - 1].to
    /** @type {Map<number, string>} */
    const passageOf = new Map()
    for (const [a, b] of groups) {
      if (a > b || a < first || b > last) {
        errors.push(`${where}: passage ${a}-${b} is outside Q${first}–Q${last}.`)
        continue
      }
      for (let n = a; n <= b; n += 1) {
        if (passageOf.has(n)) errors.push(`${where}: Q${n} is in two passages.`)
        passageOf.set(n, `${subject}:${a + shift}-${b + shift}`)
      }
    }
    for (const r of rows) {
      if (!(r.from > 0 && r.to >= r.from)) continue
      for (let n = r.from; n <= r.to; n += 1) {
        slots.push({
          subject,
          part,
          printed: n + shift,
          type: r.type,
          options: typeHasNoOptions(r.type) ? 0 : r.options || 0,
          listI: r.listI || 0,
          listII: r.listII || 0,
          passage: passageOf.get(n) || '',
        })
      }
    }
    offset += Math.max(0, last - first + 1)
  })

  if (total > 0 && slots.length && slots.length !== total) {
    errors.push(`The sections add up to ${slots.length} questions, and the total says ${total}.`)
  }
  return { errors: [...new Set(errors)], slots }
}

/** Questions in one subject, from the admin's section rows. */
function questionsPerSubject(admin) {
  const blocks = admin?.samePattern !== false ? [admin?.pattern] : Object.values(admin?.bySubject || {})
  const ends = blocks.flatMap((b) => (Array.isArray(b?.rows) ? b.rows : []).map((r) => int(r?.to)))
  return Math.max(0, ...ends.filter((n) => n > 0))
}

/**
 * How the scan numbers its questions: 'restart' when Q.1 is printed again in each
 * subject and no number goes past one subject, 'continuous' when the numbers run
 * past one subject. '' when the scan has too few numbers to tell.
 * @param {unknown} ocr
 * @param {number} perSubject
 */
export function numberingPrintedInOcr(ocr, perSubject) {
  const src = labelNumberedQuestions(stripHindiOcr(ocr))
  if (!(perSubject > 0) || !src) return ''
  const nums = allMatches(ANY_Q_MARKER_RE, src).map(({ index, end }) =>
    Number((src.slice(index, end).match(/\d{1,3}/g) || []).pop()),
  )
  const seen = nums.filter((n) => n > 0)
  if (seen.length < perSubject) return ''
  if (Math.max(...seen) > perSubject + 2) return 'continuous'
  return seen.filter((n) => n === 1).length >= 2 ? 'restart' : ''
}

/**
 * The printed numbers are on the page, so the scan settles "restart" vs "continuous".
 * A confirmed choice the scan contradicts would put Chemistry Q.3 on the card as Q39.
 * @param {any} admin
 * @param {unknown} ocr
 */
export function adminFactsMatchingScan(admin, ocr) {
  if (!admin || typeof admin !== 'object') return admin
  const printed = numberingPrintedInOcr(ocr, questionsPerSubject(admin))
  const chosen = admin.numbering === 'continuous' ? 'continuous' : 'restart'
  if (!printed || printed === chosen) return admin
  return { ...admin, numbering: printed, numberingFromScan: true }
}

/**
 * Facts in the shape the splitter and the quality check read.
 * Returns null when the admin facts are missing or invalid.
 * @param {any} admin
 */
export function adminFactsToPaperFacts(admin) {
  if (!admin || typeof admin !== 'object') return null
  const { errors, slots } = validateAdminFacts(admin)
  if (errors.length || !slots.length) return null
  return {
    known: true,
    source: 'admin',
    expectedQuestionCount: slots.length,
    sections: [],
    slots,
    notes: [],
  }
}

/**
 * Confirmed sections whose question type differs from the type the scan prints
 * in its "This section contains …" lines (Q1–10 confirmed "One or more correct"
 * on a paper that prints "Only One Option Correct Type"). Confirmed facts are
 * not changed; the admin is told. Empty when the scan does not settle it.
 * @param {any} admin
 * @param {unknown} ocr
 * @returns {string[]}
 */
export function adminFactsDisagreeWithScan(admin, ocr) {
  if (!admin?.confirmedAt) return []
  const read = buildPaperFacts(ocr)
  if (!read.known || !Array.isArray(read.sections)) return []
  const { errors, slots } = validateAdminFacts(adminFactsMatchingScan(admin, ocr))
  if (errors.length || slots.length !== read.expectedQuestionCount) return []
  const scanOrder = [...new Set(read.sections.map((s) => s.subject).filter(Boolean))]
  const slotOrder = [...new Set(slots.map((s) => s.subject))]
  if (scanOrder.join('|') !== slotOrder.join('|')) return []
  /** @type {string[]} */
  const scanTypes = []
  for (const s of read.sections) for (let k = 0; k < s.count; k += 1) scanTypes.push(s.type)
  if (scanTypes.length !== slots.length) return []
  const label = (id) => FACT_TYPES.find((t) => t.id === id)?.label || id
  /** @type {Array<{ subject: string, from: number, to: number, mine: string, scan: string }>} */
  const runs = []
  slots.forEach((slot, i) => {
    const scan = scanTypes[i]
    if (!scan || scan === slot.type) return
    // Match-the-lists questions with four choices are printed under "Only one option correct".
    if (slot.type === 'matrix_match' && scan === 'single_correct') return
    const last = runs[runs.length - 1]
    if (last && last.subject === slot.subject && last.mine === slot.type && last.scan === scan && last.to === slot.printed - 1) {
      last.to = slot.printed
    } else {
      runs.push({ subject: slot.subject, from: slot.printed, to: slot.printed, mine: slot.type, scan })
    }
  })
  return runs.map(
    (r) =>
      `Paper facts: ${subjectLabel(r.subject)} Q${r.from}–Q${r.to} are confirmed as “${label(r.mine)}”, and the scan prints “${label(r.scan)}” for that section. Please check the facts card.`,
  )
}

/** Confirmed admin facts win; otherwise the facts read from the OCR. */
export function factsForPaper(paper) {
  if (paper?.adminFacts?.confirmedAt) {
    const facts = adminFactsToPaperFacts(adminFactsMatchingScan(paper.adminFacts, paper.preparedText))
    if (facts) return facts
  }
  if (paper?.paperFacts?.known) return paper.paperFacts
  const rebuilt = buildPaperFacts(paper?.preparedText)
  if (rebuilt?.known) return rebuilt
  return paper?.paperFacts || null
}

const PASSAGE_HEADER_RE =
  /\\section\*?\{\s*["“”'‘’]?\s*(?:Question\s+Stem|Paragraph|PARAGRAPH|Passage|PASSAGE|Comprehension|COMPREHENSION)[^}]*\}|(?:^|\n)[ \t]*["“”'‘’]?(?:Question\s+Stem(?:\s+for\s+Question\s+Nos?\.?\s*\d{1,3}\s*(?:and|&|to|-|–|,)\s*\d{1,3})?|PARAGRAPH\b[^\n]{0,30}|Paragraph[ \t]*[A-Z0-9'"“”‘’]{0,6}|Passage[ \t]*[A-Z0-9'"“”‘’]{0,6}|Comprehension[ \t]*[A-Z0-9'"“”‘’]{0,6})[ \t]*(?=\n|$)/g

const ANY_Q_MARKER_RE =
  /\\item\s*\[\s*Q\.?\s*\]\s*\d{1,3}(?!\d)|\\item\s*\[\s*Q\.?\s*\d{1,3}\s*\]|\\item\s*\[\s*\d{1,3}\s*\.?]\s*(?=[A-Za-z$\\*])|\\item\s*\[\s*\]\s*\*?\s*(?:Q\s*\.?\s*)?\d{1,3}(?!\d)(?!\s*[-–])|(?<![A-Za-z\\])\*?Q\s*\.\s*\d{1,3}(?!\d)|(?:^|\n)[ \t]*\*?\d{1,3}\.(?!\d)[ \t]+(?=[A-Za-z$\\])/gm

const SUBJECT_SPAN_RE = /\\section\*?\{[^}\n]*\b(PHYSICS|CHEMISTRY|MATHEMATICS|MATHS?)\b[^}\n]*\}/gi

/** @param {number} n */
function questionMarkerRe(n) {
  return new RegExp(
    String.raw`\\item\s*\[\s*Q\.?\s*\]\s*${n}(?!\d)|\\item\s*\[\s*Q\.?\s*${n}\s*\]|\\item\s*\[\s*${n}\s*\.?]\s*(?=[A-Za-z$\\*])|\\item\s*\[\s*\]\s*\*?\s*(?:Q\s*\.?\s*)?${n}(?!\d)(?!\s*[-–])|(?<![A-Za-z\\])\*?Q\s*\.\s*${n}(?!\d)|(?:^|\n)[ \t]*\*?${n}\.(?!\d)[ \t]+(?=[A-Za-z$\\])`,
    'gm',
  )
}

function subjectNameFromHead(raw) {
  const s = String(raw ?? '').toLowerCase()
  return s.startsWith('math') ? 'mathematics' : s
}

/** OCR range of one subject's questions, from its PART/subject heading to the next. */
function subjectSpanFor(src, subject) {
  const want = String(subject ?? '').toLowerCase()
  if (!want) return null
  const heads = [...String(src ?? '').matchAll(SUBJECT_SPAN_RE)].map((m) => ({
    subject: subjectNameFromHead(m[1]),
    index: m.index ?? 0,
  }))
  const at = heads.findIndex((h) => h.subject === want)
  if (at < 0) return null
  return { start: heads[at].index, end: heads[at + 1]?.index ?? src.length }
}

function looksLikeQuestionMarker(src, end) {
  const after = String(src ?? '').slice(end, end + 80)
  if (/^\s*[-–]/.test(after)) return false
  if (/^\s*(?:Sol(?:ution)?\.?|Ans\.?)\b/i.test(after)) return false
  const line = after.split('\n')[0].trim()
  if (/^-?\d+(?:\.\d+)?$/.test(line)) return false
  return true
}

function questionMarkersIn(src, n, from = 0, to = src.length) {
  const region = src.slice(from, to)
  return allMatches(questionMarkerRe(n), region)
    .map((m) => ({ index: from + m.index, end: from + m.end }))
    .filter((m) => looksLikeQuestionMarker(src, m.end))
}

/** @param {RegExp} re @param {string} src */
function allMatches(re, src) {
  re.lastIndex = 0
  return [...src.matchAll(re)].map((m) => ({ index: m.index ?? 0, end: (m.index ?? 0) + m[0].length }))
}

function cleanPassageBody(body) {
  return String(body ?? '')
    .replace(PASSAGE_HEADER_RE, '\n')
    // "\section*{1. $\mathrm{NaNH}_{2}$ (excess)}" is a heading inside the paragraph; keep its words.
    .replace(/\\section\*?\{([^{}]*(?:\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\}[^{}]*)*)\}/g, '$1')
    .replace(/\\(?:begin|end)\{itemize\}/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * 1-based place of each card inside its subject. Papers set as continuous
 * (Chemistry Q24) often print per-subject numbers ("Q. 5") on the page.
 * @param {Array<{ subject?: string }>} list
 * @returns {number[]}
 */
export function subjectLocalNumbers(list) {
  /** @type {Map<string, number>} */
  const seen = new Map()
  return (Array.isArray(list) ? list : []).map((row) => {
    const sub = String(row?.subject ?? '')
    const n = (seen.get(sub) || 0) + 1
    seen.set(sub, n)
    return n
  })
}

/**
 * Passage text for each confirmed passage group, cut from the stored OCR:
 * after the passage heading, up to the first question of the group. Only
 * text from the OCR; a group whose place on the paper is not certain is left out.
 * @param {unknown} ocr
 * @param {Array<{ printed: number, passage: string }>} slots
 * @returns {Map<string, string>}
 */
export function cutAdminPassagesFromOcr(ocr, slots) {
  const src = String(ocr ?? '')
  /** @type {Map<string, string>} */
  const out = new Map()
  if (src.length < 80 || !Array.isArray(slots)) return out
  const headers = allMatches(PASSAGE_HEADER_RE, src)
  const anyMarkers = allMatches(ANY_Q_MARKER_RE, src).filter((m) => looksLikeQuestionMarker(src, m.end))
  /** @type {Map<string, Array<{ index: number, end: number }>>} */
  const markerCache = new Map()
  const local = subjectLocalNumbers(slots)
  const markerAt = (i) => {
    const slot = slots[i]
    const span = subjectSpanFor(src, slot?.subject)
    const nums = span ? [local[i], slot?.printed] : [slot?.printed, local[i]]
    for (const n of nums) {
      if (!(n > 0)) continue
      const cacheKey = `${slot?.subject || ''}:${n}`
      if (!markerCache.has(cacheKey)) {
        const from = span ? span.start : 0
        const to = span ? span.end : src.length
        markerCache.set(cacheKey, questionMarkersIn(src, n, from, to))
      }
      const markers = markerCache.get(cacheKey) || []
      if (!markers.length) continue
      if (span) return markers[0].index
      const sameNumber = (span ? local : slots.map((s) => s.printed)).filter((x) => x === n).length
      const occurrence = (span ? local : slots.map((s) => s.printed)).slice(0, i).filter((x) => x === n).length
      if (markers.length === sameNumber) return markers[occurrence].index
      if (markers[occurrence]) return markers[occurrence].index
    }
    return -1
  }
  slots.forEach((slot, i) => {
    const key = slot?.passage
    if (!key || out.has(key)) return
    const at = markerAt(i)
    if (at < 0) return
    const span = subjectSpanFor(src, slot?.subject)
    const floor0 = span ? span.start : 0
    const prevQuestion = anyMarkers.filter((m) => m.index >= floor0 && m.index < at).pop()
    const floor = prevQuestion ? prevQuestion.end : floor0
    const header = headers.filter((h) => h.index >= floor && h.index < at).shift()
    if (!header) return
    const body = cleanPassageBody(src.slice(header.end, at))
    if (body.length >= 40) out.set(key, body)
  })
  return out
}

/**
 * How well a card's body matches a confirmed facts type (higher = better).
 * Used to reorder scrambled Gemini/OCR cards before stamping slots.
 * @param {any} q
 * @param {string} type
 */
export function contentAffinityForFactType(q, type, slotSubject = '') {
  if (!q || typeof q !== 'object' || q.placeholder === true) return -1000
  const text = String(q.text ?? '')
  const opts = (Array.isArray(q.options) ? q.options : []).map((o) => String(o ?? '').trim()).filter(Boolean)
  const hasList =
    /(?:List|Column)\s*[-–]?\s*I(?!I)\b/i.test(text) ||
    /Match\s+(?:each|the)\s+(?:entry|entries|list)/i.test(text)
  const hasMapping = opts.some((o) => /[PQRS]\s*(?:→|->|\\to\b|\\rightarrow)/i.test(o) || /^\s*[PQRS]\s*[,;]/.test(o))
  const hasMcq = opts.length >= 3 && !hasMapping
  const numericalBlank = /(?:______|fill\s+in|nearest\s+integer|\binteger\b)/i.test(text)
  let score = 0
  if (type === 'matrix_match' || type === MATRIX_GRID_FACT_TYPE) {
    if (hasList) score += 50
    if (hasMapping) score += 40
    if (hasMcq && !hasList) score -= 35
    if (!opts.length && !hasList) score -= 20
  } else if (type === 'integer' || type === 'numerical') {
    if (!opts.length) score += 45
    if (numericalBlank) score += 20
    if (hasMcq) score -= 45
    if (hasMapping || hasList) score -= 55
  } else if (type === 'multiple_correct' || type === 'single_correct') {
    if (hasMcq) score += 40
    if (hasList || hasMapping) score -= 35
    if (!opts.length) score -= 25
  }
  const want = String(slotSubject || '').trim().toLowerCase()
  const tagged = String(q.subject || '').trim().toLowerCase()
  const guessed = contentSubjectGuess(String(q.text ?? q.stem ?? ''))
  // Override a prior facts stamp only when the body clearly belongs to another subject
  // (institute reprint parked in the wrong block). Otherwise keep the stamp sticky.
  let have = tagged
  if (q.adminEdited !== true && q.adminApproved !== true) {
    if (String(q.subjectSource || '') === 'admin_facts' && guessed && tagged && guessed !== tagged) {
      have = guessed
    } else if (!tagged || tagged === 'unknown') {
      have = guessed
    }
  }
  if (want && have && have !== 'unknown') {
    if (have === want) score += 90
    else score -= 120
  }
  return score
}

/**
 * Reorder cards so each confirmed slot gets the best-matching body, then stamp
 * subject/type/passage. Stops false integer/match/MCQ flags from scrambled order.
 * Never pulls a card across subjects when both sides already have a subject tag.
 * @param {unknown[]} questions
 * @param {any} admin
 * @param {unknown} ocr
 */
export function alignQuestionsToAdminFactSlots(questions, admin, ocr) {
  const list = Array.isArray(questions) ? questions.slice() : []
  if (!admin?.confirmedAt || list.length < 2) return enforceAdminFactsOnQuestions(list, admin, ocr)
  const { errors, slots } = validateAdminFacts(adminFactsMatchingScan(admin, ocr))
  // Count mismatch: stamp only. Persist / Auto-fix reserve or trim slots; do not
  // invent placeholders here or a re-upload of 56 scrambled cards becomes "60" early.
  if (errors.length || !slots.length || slots.length !== list.length) {
    return enforceAdminFactsOnQuestions(list, admin, ocr)
  }
  const locked = list.map((q) => q?.adminEdited === true || q?.adminApproved === true)
  if (locked.every(Boolean)) return enforceAdminFactsOnQuestions(list, admin, ocr)

  const slotSubject = (slot) => String(slot?.subject || '').trim().toLowerCase()
  // Prefer OCR / sticky facts tags. Override a facts stamp only when the stem
  // clearly belongs to another subject (institute reprint in the wrong block).
  const cardSubject = (q, index) => {
    if (locked[index]) return String(q?.subject || '').trim().toLowerCase()
    const tagged = String(q?.subject || '').trim().toLowerCase()
    const stem = String(q?.text ?? q?.stem ?? '')
    const guessed = contentSubjectGuess(stem)
    const src = String(q?.subjectSource || '')
    // Paper-header / printed-reset stamps beat a weak content guess (e.g. physics
    // chimney with "ideal gas" otherwise looks like chemistry).
    if (src === 'paper' || src === 'paper_header' || src === 'printed_reset' || src === 'section_cycle') {
      if (tagged && tagged !== 'unknown') return tagged
    }
    if (subjectHeadingOf(q) && tagged && tagged !== 'unknown') return tagged
    if (src === 'admin_facts') {
      // Only override a facts stamp when the stem *clearly* belongs elsewhere.
      // Weak "ideal gas" / "mol" chemistry hits must not move Physics thermo cards
      // (JEE Adv 2022 P1 Q35) into Chemistry and leave an empty Physics slot.
      if (guessed && tagged && guessed !== tagged) {
        const strongChem = /\\ce\{|<smiles>|hybridisation|reagent|phenol|alkene|alkyne/i.test(stem)
        const strongPhys =
          /electric field|magnetic field|capacitor|radioactive|focal length|lens|relative velocit|thin rod|free to rotate|hollow spherical|black bod(?:y|ies)|evacuated hollow|angular momentum|moment of inertia/i.test(
            stem,
          )
        const strongMath =
          /\\mathbb\{R\}|differentiable|determinant|polynomial|inverse trigonometric/i.test(stem)
        if (guessed === 'chemistry' && strongChem) return guessed
        if (guessed === 'physics' && strongPhys) return guessed
        if (guessed === 'mathematics' && strongMath) return guessed
      }
      return tagged || guessed
    }
    if (tagged && tagged !== 'unknown') return tagged
    return guessed
  }
  const subjectIndexes = new Map()
  slots.forEach((slot, i) => {
    const sub = slotSubject(slot)
    if (!sub) return
    if (!subjectIndexes.has(sub)) subjectIndexes.set(sub, [])
    subjectIndexes.get(sub).push(i)
  })

  /** Greedy within each subject block; never steal another subject's tagged card. */
  const used = new Set()
  /** @type {any[]} */
  const ordered = new Array(list.length)
  locked.forEach((isLocked, i) => {
    if (!isLocked) return
    ordered[i] = list[i]
    used.add(i)
  })

  // Pass 1a: same subject + same printed number (restart papers: Math/Phys/Chem each Q.1…).
  slots.forEach((slot, slotIndex) => {
    if (ordered[slotIndex] != null) return
    const want = slotSubject(slot)
    const wantPrinted = Number(slot?.printed) || 0
    if (!want || wantPrinted < 1) return
    for (let i = 0; i < list.length; i += 1) {
      if (used.has(i) || locked[i]) continue
      if (isOfficialPyqPlaceholder(list[i])) continue
      const have = cardSubject(list[i], i)
      if (have && have !== want) continue
      const pn = Number(list[i]?.printedNumber ?? list[i]?.questionNumber) || 0
      if (pn !== wantPrinted) continue
      used.add(i)
      ordered[slotIndex] = list[i]
      break
    }
  })

  // Pass 1b: within each subject, map restart OCR Q.1…Q.n onto that subject's
  // slot block (continuous 19–36 ↔ Physics Q.1–Q.18). Dense left-pack is wrong:
  // empty OCR-gap cards are skipped as placeholders, so Physics Q.17 (thermo)
  // used to slide into an earlier slot and leave real Q35 empty after Fix gaps.
  for (const [sub, block] of subjectIndexes) {
    if (!block.length) continue
    /** @type {number[]} */
    const leftover = []
    for (let i = 0; i < list.length; i += 1) {
      if (used.has(i) || locked[i]) continue
      const pn = Number(list[i]?.printedNumber ?? list[i]?.questionNumber) || 0
      if (pn < 1 || pn > block.length) continue
      const have = cardSubject(list[i], i)
      if (have && have !== 'unknown' && have !== sub) continue
      // Honest empty OCR-gap rows still reserve their printed slot.
      const target = block[pn - 1]
      if (target == null || ordered[target] != null) {
        if (!isOfficialPyqPlaceholder(list[i])) leftover.push(i)
        continue
      }
      used.add(i)
      ordered[target] = list[i]
    }
    const openSlots = block.filter((si) => ordered[si] == null)
    if (!openSlots.length || !leftover.length) continue
    leftover.sort((a, b) => {
      const pa = Number(list[a]?.printedNumber ?? list[a]?.questionNumber) || 0
      const pb = Number(list[b]?.printedNumber ?? list[b]?.questionNumber) || 0
      return pa - pb || a - b
    })
    const n = Math.min(openSlots.length, leftover.length)
    for (let k = 0; k < n; k += 1) {
      used.add(leftover[k])
      ordered[openSlots[k]] = list[leftover[k]]
    }
  }

  slots.forEach((slot, slotIndex) => {
    if (ordered[slotIndex] != null) return
    const want = slotSubject(slot)
    const sameSubjectPool = []
    for (let i = 0; i < list.length; i += 1) {
      if (used.has(i) || locked[i]) continue
      if (list[i]?.placeholder === true && !String(list[i]?.text ?? '').trim()) continue
      const have = cardSubject(list[i], i)
      if (want && have && have !== 'unknown' && have !== want) continue
      if (want && subjectIndexes.has(want)) {
        const block = subjectIndexes.get(want)
        // Prefer cards already sitting inside this subject's slot range.
        if (have === want || block.includes(i) || !have || have === 'unknown') {
          sameSubjectPool.push(i)
        }
        continue
      }
      sameSubjectPool.push(i)
    }
    // Never fall back to other subjects — honest missing slots beat wrong-body reprints.
    const pool = sameSubjectPool
    let best = -1
    let bestScore = -Infinity
    for (const i of pool) {
      let score = contentAffinityForFactType(list[i], slot.type, want)
      // Prefer keeping near-original index (stable; stays inside subject block).
      score -= Math.min(40, Math.abs(i - slotIndex))
      const tieBreak = score === bestScore && best >= 0 ? Math.abs(i - slotIndex) - Math.abs(best - slotIndex) : 0
      if (score > bestScore || (score === bestScore && tieBreak < 0)) {
        bestScore = score
        best = i
      }
    }
    if (best >= 0) {
      used.add(best)
      ordered[slotIndex] = list[best]
    }
  })
  // Fill holes only with leftovers that still match the slot subject (or unknown).
  // Otherwise reserve an empty placeholder — do not park Math stems in Chemistry.
  for (let i = 0; i < ordered.length; i += 1) {
    if (ordered[i] != null) continue
    const want = slotSubject(slots[i])
    let found = -1
    for (let c = 0; c < list.length; c += 1) {
      if (used.has(c) || locked[c]) continue
      if (isOfficialPyqPlaceholder(list[c]) && !String(list[c]?.text ?? '').trim()) continue
      const have = cardSubject(list[c], c)
      if (want && have && have !== 'unknown' && have !== want) continue
      found = c
      break
    }
    if (found >= 0) {
      used.add(found)
      ordered[i] = list[found]
    }
  }
  // Never drop a filled stem: park leftovers into remaining empty slots before
  // inventing placeholders (Fix gaps → updateOfficialPyqPendingPaper → align
  // used to wipe Physics Q35 when a weak chem guess stole the body).
  /** @type {number[]} */
  const leftoverFilled = []
  for (let c = 0; c < list.length; c += 1) {
    if (used.has(c) || locked[c]) continue
    if (isOfficialPyqPlaceholder(list[c])) continue
    if (!String(list[c]?.text ?? list[c]?.stem ?? '').trim()) continue
    leftoverFilled.push(c)
  }
  // Prefer empty slots that match the stem's subject (Physics thin-rod must not
  // land in a Chemistry hole and then get facts-stamped as Chemistry).
  for (let i = 0; i < ordered.length && leftoverFilled.length; i += 1) {
    if (ordered[i] != null && !isOfficialPyqPlaceholder(ordered[i])) continue
    const want = slotSubject(slots[i])
    const idx = leftoverFilled.findIndex((c) => {
      const have = cardSubject(list[c], c)
      return !want || !have || have === 'unknown' || have === want
    })
    if (idx < 0) continue
    const [c] = leftoverFilled.splice(idx, 1)
    used.add(c)
    ordered[i] = list[c]
  }
  // Last resort: keep the stem on the paper rather than delete it.
  for (let i = 0; i < ordered.length && leftoverFilled.length; i += 1) {
    if (ordered[i] != null && !isOfficialPyqPlaceholder(ordered[i])) continue
    const c = leftoverFilled.shift()
    if (c == null) break
    used.add(c)
    ordered[i] = list[c]
  }
  for (let i = 0; i < ordered.length; i += 1) {
    if (ordered[i] != null) continue
    ordered[i] = makeOfficialPyqPlaceholder(i + 1, '')
  }
  swapStrongContentIntoSubjectBlocks(ordered, slots, locked)
  return enforceAdminFactsOnQuestions(ordered, admin, ocr)
}

/**
 * When a stem clearly belongs to Physics/Chem/Math but sits in another subject's
 * block (institute rebuild / leftover parking), swap it with a weak or wrong-body
 * card in the correct block. Never invents text.
 * @param {any[]} ordered
 * @param {any[]} slots
 * @param {boolean[]} locked
 */
function swapStrongContentIntoSubjectBlocks(ordered, slots, locked) {
  if (!Array.isArray(ordered) || !Array.isArray(slots) || ordered.length !== slots.length) return
  const strongOf = (stem) => {
    const t = String(stem ?? '')
    if (/\\ce\{|<smiles>|hybridisation|reagent|phenol|alkene|alkyne|colloids|metal extraction/i.test(t)) {
      return 'chemistry'
    }
    if (
      /electric field|magnetic field|capacitor|radioactive|focal length|lens|relative velocit|thin rod|free to rotate|hollow spherical|black bod(?:y|ies)|evacuated hollow|angular momentum|moment of inertia/i.test(
        t,
      )
    ) {
      return 'physics'
    }
    if (/\\mathbb\{R\}|differentiable|determinant|polynomial|inverse trigonometric|parallelepiped/i.test(t)) {
      return 'mathematics'
    }
    return ''
  }
  const blockOf = (subj) => {
    /** @type {number[]} */
    const out = []
    slots.forEach((slot, i) => {
      if (String(slot?.subject || '').toLowerCase() === subj) out.push(i)
    })
    return out
  }
  for (let i = 0; i < ordered.length; i += 1) {
    if (locked[i]) continue
    const q = ordered[i]
    if (!q || isOfficialPyqPlaceholder(q)) continue
    const want = strongOf(q.text ?? q.stem)
    if (!want) continue
    const slotSub = String(slots[i]?.subject || '').toLowerCase()
    if (!slotSub || slotSub === want) continue
    if (subjectFromHeading(q, slotSub)) continue
    const block = blockOf(want)
    if (!block.length) continue
    // Prefer swapping with a placeholder, then a card whose stem looks like this wrong slot.
    let best = -1
    let bestScore = -Infinity
    for (const j of block) {
      if (j === i || locked[j]) continue
      const other = ordered[j]
      if (!other) continue
      if (subjectFromHeading(other, want)) continue
      if (isOfficialPyqPlaceholder(other) || !String(other.text ?? other.stem ?? '').trim()) {
        best = j
        bestScore = 1000
        break
      }
      const otherStrong = strongOf(other.text ?? other.stem)
      let score = 0
      if (otherStrong && otherStrong === slotSub) score = 80
      else if (otherStrong && otherStrong !== want) score = 60
      else if (!otherStrong) score = 40
      else score = 10
      // Prefer nearer printed-number mismatch repairs inside the block.
      score -= Math.min(20, Math.abs(j - block[0] - (Number(q.printedNumber) || 0)))
      if (score > bestScore) {
        bestScore = score
        best = j
      }
    }
    if (best < 0 || bestScore < 40) continue
    const tmp = ordered[i]
    ordered[i] = ordered[best]
    ordered[best] = tmp
  }
}

/**
 * Put the confirmed facts on the cards: subject, type, paper part, printed
 * number, and the shared passage of each passage group (cut from the OCR).
 * Cards outside every group lose a leftover passage. A passage the admin typed
 * in the Edit box stays. Does nothing when the card count differs from the facts.
 * Integer/numerical slots drop leftover MCQ options so facts cannot fight the body.
 * @param {unknown[]} questions
 * @param {any} admin
 * @param {unknown} ocr
 */
function passageWordsStillMatch(have, want) {
  const words = (text) =>
    String(text ?? '')
      .toLowerCase()
      .replace(/!\[[^\]]*\]\([^)]*\)|\\includegraphics(?:\[[^\]]*\])?\{[^}]*\}|https?:\/\/\S+|\/api\/\S+/gi, ' ')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .split(/\s+/)
      .filter((w) => w.length > 3)
  const left = new Set(words(have))
  const right = [...new Set(words(want))]
  if (!left.size || !right.length) return false
  const hit = right.filter((w) => left.has(w)).length
  return hit / Math.min(left.size, right.length) >= 0.55
}

export function enforceAdminFactsOnQuestions(questions, admin, ocr) {
  const list = Array.isArray(questions) ? questions : []
  if (!admin?.confirmedAt) return list
  const { errors, slots } = validateAdminFacts(adminFactsMatchingScan(admin, ocr))
  if (errors.length || !slots.length || slots.length !== list.length) return list
  const passages = cutAdminPassagesFromOcr(ocr, slots)
  return list.map((q, i) => {
    if (!q || typeof q !== 'object' || q.placeholder === true) return q
    const slot = slots[i]
    const heading = subjectFromHeading(q, slot.subject) ? subjectHeadingOf(q) : ''
    const { subjectHeading: _h, ...plain } = q
    // A section can be confirmed as one correct option, while the booklet prints
    // several correct options for one question ("Ans. (1, 2, 4)"). Keep that key's type.
    const printedMulti =
      slot.type === 'single_correct' && Array.isArray(plain.correctIndices) && plain.correctIndices.length > 1
    let next = {
      ...withFactType(plain, printedMulti ? 'multiple_correct' : slot.type),
      ...(heading ? { subjectHeading: heading } : {}),
      subject: slot.subject,
      subjectSource: 'admin_facts',
      typeSource: printedMulti ? 'institute_ocr' : 'admin_facts',
      paperPart: slot.part,
      printedNumber: slot.printed,
    }
    // Confirmed integer/numerical slots must not keep MCQ/match option shells.
    if (typeHasNoOptions(slot.type) && Array.isArray(next.options) && next.options.some((o) => String(o ?? '').trim())) {
      if (q.adminEdited !== true && q.adminApproved !== true) next = { ...next, options: [] }
    }
    if (q.adminApproved === true) return next
    // Hand-edited passages stay — unless they clearly belong to another subject
    // (Physics projectile stuck on Chemistry Q5–6 after a booklet rebuild / Auto-fix).
    const passageGuess = contentSubjectGuess(String(q.passageText ?? ''))
    const passageCrossSubject =
      q.passageSource === 'admin_edit' &&
      passageGuess &&
      slot.subject &&
      passageGuess !== String(slot.subject).toLowerCase()
    if (q.passageSource === 'admin_edit' && !passageCrossSubject) return next
    if (!slot.passage) {
      if (!q.passageText && !q.passageId && !q.passageGroup) return next
      const { passageText: _t, passageId: _i, passageGroup: _g, passageRole: _r, passageSource: _s, ...rest } = next
      return rest
    }
    const id = `admin-${slot.passage.replace(/[^a-z0-9]+/gi, '-')}`
    const cut = passages.get(slot.passage)
    if (cut) {
      const prevPass = String(q.passageText ?? '')
      const samePassage = passageWordsStillMatch(prevPass, cut)
      return {
        ...next,
        passageText: samePassage ? keepOriginalPageFigures(cut, prevPass) : cut,
        passageSource: 'admin_facts',
        passageId: id,
        passageGroup: id,
        passageRole: 'comprehension_child',
      }
    }
    // No OCR cut: drop a cross-subject hand passage; otherwise keep existing text.
    if (passageCrossSubject) {
      const { passageText: _t, passageId: _i, passageGroup: _g, passageRole: _r, passageSource: _s, ...rest } = next
      return {
        ...rest,
        passageId: id,
        passageGroup: id,
        passageRole: 'comprehension_child',
      }
    }
    return {
      ...next,
      passageId: id,
      passageGroup: id,
      passageRole: 'comprehension_child',
    }
  })
}

/**
 * Re-shape cards with the confirmed facts: drop passage-only and marks-text
 * cards, attach passages, stamp subject / type / printed number when the count
 * matches. Text comes only from the cards and the stored OCR.
 * @param {unknown[]} questions
 * @param {any} admin
 * @param {unknown} ocr
 */
export function applyAdminFactsToQuestions(questions, admin, ocr) {
  const facts = adminFactsToPaperFacts(adminFactsMatchingScan(admin, ocr))
  const list = Array.isArray(questions) ? questions : []
  if (!facts) return { questions: list, facts: null }
  const shaped = shapeOfficialPyqDrafts(list, ocr, { facts })
  return { questions: alignQuestionsToAdminFactSlots(shaped.questions, admin, ocr), facts }
}
