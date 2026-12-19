/**
 * Detect expected paper size vs stored cards, and hold empty slots to fill later.
 */

import { expectedPyqTargetFromOcrLite, quickOcrQuestionCount } from './pyqOcrCountLite.js'
import { buildPaperFacts } from './officialPyqPaperFacts.js'

/** @param {unknown} q @param {number} index */
export function officialPyqSlotNumber(q, index = 0) {
  const slot = Number(q?.pyqSlot)
  if (Number.isFinite(slot) && slot > 0) return slot
  const qn = Number(q?.questionNumber)
  if (Number.isFinite(qn) && qn > 0) return qn
  return index + 1
}

export function isOfficialPyqPlaceholder(q) {
  if (!q || typeof q !== 'object') return false
  if (q.placeholder === true) return true
  return !String(q.text ?? q.stem ?? '').trim()
}

/** @param {unknown} paper */
export function officialPyqExpectedTotal(paper) {
  // Confirmed admin Paper facts win (handled via paperFacts after confirm).
  const storedFacts = paper?.paperFacts
  if (storedFacts?.known && storedFacts?.source === 'admin' && Number(storedFacts.expectedQuestionCount) >= 8) {
    return Number(storedFacts.expectedQuestionCount)
  }
  // Upload-time confirmation (before full section facts) beats OCR-inflated counts.
  const uploadConfirmed = Number(paper?.uploadConfirmedExpected)
  if (Number.isFinite(uploadConfirmed) && uploadConfirmed >= 8) return uploadConfirmed
  if (storedFacts?.known && Number(storedFacts.expectedQuestionCount) >= 8) {
    return Number(storedFacts.expectedQuestionCount)
  }
  const storedExpected = Number(paper?.expectedQuestionCount)
  if (Number.isFinite(storedExpected) && storedExpected >= 8 && paper?.uploadConfirmedExpected) {
    return storedExpected
  }
  const ocr = String(paper?.preparedText ?? '').trim()
  if (ocr.length >= 80) {
    const facts = buildPaperFacts(ocr)
    if (facts.known && Number(facts.expectedQuestionCount) >= 8) return Number(facts.expectedQuestionCount)
    return 0
  }
  const exam = String(paper?.exam || '')
  const markers = ocr.length >= 80 ? quickOcrQuestionCount(ocr) : 0
  if (markers >= 8) return markers
  const stored = Number(paper?.expectedQuestionCount)
  if (Number.isFinite(stored) && stored >= 8 && storedFacts?.known) return stored
  if (ocr.length >= 80) return expectedPyqTargetFromOcrLite(exam, ocr)
  return 0
}

/**
 * Slot numbers in 1..expected that have no real (non-placeholder) card.
 * @param {unknown[]} questions
 * @param {number} expected
 */
function filledStemCount(questions) {
  return (Array.isArray(questions) ? questions : []).filter(
    (q) => !isOfficialPyqPlaceholder(q) && String(q?.text ?? q?.stem ?? '').trim(),
  ).length
}

function uniqueFilledStemCount(questions) {
  const seen = new Set()
  for (const q of Array.isArray(questions) ? questions : []) {
    if (isOfficialPyqPlaceholder(q)) continue
    const stem = String(q?.text ?? q?.stem ?? '')
      .replace(/\$+/g, '')
      .replace(/\\[A-Za-z]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 96)
      .toLowerCase()
    if (stem.length >= 12) seen.add(stem)
  }
  return seen.size
}

export function listOfficialPyqMissingSlots(questions, expected) {
  const target = Number(expected) || 0
  if (target < 2) return []
  const list = Array.isArray(questions) ? questions : []
  // Full paper of real cards: slot labels can collide after a restart reprint,
  // but that is not a short count. Do not invent holes such as Q47–Q54 on a 51-card sitting.
  if (filledStemCount(list) >= target && uniqueFilledStemCount(list) >= target) return []
  // Honest OCR-gap placeholders already mark the real holes (e.g. Physics Q1–4).
  // Prefer those slots over inventing trailing Q47–Q54 when the paper is padded to expected.
  const placeholderSlots = []
  list.forEach((q, i) => {
    if (!isOfficialPyqPlaceholder(q)) return
    if (String(q?.text ?? q?.stem ?? '').trim()) return
    const n = officialPyqSlotNumber(q, i)
    if (n >= 1 && n <= Math.max(target, list.length)) placeholderSlots.push(n)
  })
  if (list.length >= target && placeholderSlots.length) {
    return [...new Set(placeholderSlots)].sort((a, b) => a - b)
  }
  const filled = new Set()
  list.forEach((q, i) => {
    if (isOfficialPyqPlaceholder(q) && !String(q?.text ?? '').trim()) return
    const n = officialPyqSlotNumber(q, i)
    if (n >= 1 && n <= Math.max(target, list.length)) filled.add(n)
  })
  if (filled.size >= target) return []
  const missing = []
  for (let n = 1; n <= target; n += 1) {
    if (!filled.has(n)) missing.push(n)
  }
  return missing
}

/** @param {number} slot @param {string} [paperId] */
export function makeOfficialPyqPlaceholder(slot, paperId = '') {
  const n = Number(slot) || 0
  return {
    id: `opyq-later-${paperId || 'paper'}-${n}`,
    text: '',
    options: ['', '', '', ''],
    questionType: 'single_correct',
    questionNumber: n,
    pyqSlot: n,
    printedNumber: n,
    placeholder: true,
    bankStatus: 'draft',
    answerSource: 'unknown',
    chapter: 'General',
  }
}

/**
 * Insert empty cards for missing slots so they can be filled later on this paper.
 * @param {unknown[]} questions
 * @param {number} expected
 * @param {string} [paperId]
 * @param {number[]} [preferredMissing] known OCR-gap slots to keep (e.g. Phys Q19–22)
 */
export function reserveOfficialPyqMissingSlots(questions, expected, paperId = '', preferredMissing = []) {
  const list = Array.isArray(questions) ? questions.slice() : []
  let missing = listOfficialPyqMissingSlots(list, expected)
  const target = Number(expected) || 0
  const preferred = [...new Set(
    (Array.isArray(preferredMissing) ? preferredMissing : [])
      .map(Number)
      .filter((n) => Number.isFinite(n) && n >= 1 && n <= target),
  )].sort((a, b) => a - b)
  // Quality often drops placeholders then renumbers 1..filled — naive missing becomes
  // trailing Q49–54. Prefer the real OCR-gap slots when the counts match.
  if (
    preferred.length &&
    missing.length &&
    preferred.length === missing.length &&
    missing[0] === target - missing.length + 1 &&
    missing.every((n, i) => n === missing[0] + i)
  ) {
    missing = preferred
  }
  if (!missing.length) return list
  const have = new Set(list.map((q, i) => officialPyqSlotNumber(q, i)))
  for (const slot of missing) {
    if (!have.has(slot)) {
      list.push(makeOfficialPyqPlaceholder(slot, paperId))
      have.add(slot)
    }
  }
  return list.sort((a, b) => officialPyqSlotNumber(a) - officialPyqSlotNumber(b))
}

/**
 * Trim / renumber filled cards to `expected`, keeping known placeholder slot
 * numbers (honest OCR gaps) instead of inventing trailing Q49–54.
 * @param {unknown[]} questions
 * @param {number} expected
 * @param {string} [paperId]
 * @param {(qs: unknown[], cap: number) => unknown[]} [trimFn]
 */
export function packOfficialPyqToExpected(questions, expected, paperId = '', trimFn = null) {
  const target = Number(expected) || 0
  const list = Array.isArray(questions) ? questions : []
  if (target < 8) return list.slice()
  const knownHoles = [
    ...new Set(
      list
        .map((q, i) => (isOfficialPyqPlaceholder(q) ? officialPyqSlotNumber(q, i) : 0))
        .filter((n) => n >= 1 && n <= target),
    ),
  ].sort((a, b) => a - b)
  let filled = list.filter((q) => q && !isOfficialPyqPlaceholder(q))
  if (typeof trimFn === 'function') filled = trimFn(filled, target)
  if (filled.length > target) filled = filled.slice(0, target)
  if (filled.length >= target) {
    return assignUniqueOfficialPyqNumbers(filled.slice(0, target))
  }
  const deficit = target - filled.length
  const holes =
    knownHoles.length === deficit
      ? knownHoles
      : Array.from({ length: deficit }, (_, i) => target - deficit + 1 + i)
  const holeSet = new Set(holes)
  let fi = 0
  /** @type {object[]} */
  const out = []
  for (let slot = 1; slot <= target; slot += 1) {
    if (holeSet.has(slot)) {
      out.push(makeOfficialPyqPlaceholder(slot, paperId))
      continue
    }
    const q = filled[fi++]
    if (!q) {
      out.push(makeOfficialPyqPlaceholder(slot, paperId))
      continue
    }
    const printed = Number(q.printedNumber ?? q.questionNumber ?? q.pyqSlot)
    out.push({
      ...q,
      pyqSlot: slot,
      questionNumber: slot,
      printedNumber: Number.isFinite(printed) && printed > 0 ? printed : slot,
      placeholder: false,
    })
  }
  return out
}

/**
 * Merge incoming questions onto existing cards by slot (fill placeholders, keep others).
 * @param {unknown[]} existing
 * @param {unknown[]} incoming
 */
export function mergeOfficialPyqQuestionsBySlot(existing, incoming, expected = 0) {
  const bySlot = new Map()
  ;(Array.isArray(existing) ? existing : []).forEach((q, i) => {
    bySlot.set(officialPyqSlotNumber(q, i), q)
  })
  ;(Array.isArray(incoming) ? incoming : []).forEach((q, i) => {
    const slot = officialPyqSlotNumber(q, i)
    if (!(slot > 0)) return
    const prev = bySlot.get(slot)
    const next = {
      ...q,
      pyqSlot: slot,
      questionNumber: slot,
      placeholder: false,
    }
    if (prev && !isOfficialPyqPlaceholder(prev) && String(prev.text ?? '').trim()) {
      const merged = {
        ...prev,
        ...next,
        id: prev.id || next.id,
      }
      if (prev.passageSource === 'admin_edit' && String(prev.passageText ?? '').trim()) {
        merged.passageText = prev.passageText
        merged.passageSource = 'admin_edit'
      } else if (!String(next.passageText ?? '').trim() && !next.passageId) {
        delete merged.passageText
        delete merged.passageId
        delete merged.passageGroup
        if (next.passageRole !== 'comprehension_child') delete merged.passageRole
      }
      bySlot.set(slot, merged)
    } else {
      bySlot.set(slot, { ...(prev || {}), ...next, id: next.id || prev?.id })
    }
  })
  let rows = Array.from(bySlot.entries()).sort((a, b) => a[0] - b[0])
  const target = Number(expected) || 0
  const incomingFilled = (Array.isArray(incoming) ? incoming : []).filter(
    (q) => !isOfficialPyqPlaceholder(q) && String(q?.text ?? '').trim(),
  ).length
  if (target >= 40 && incomingFilled >= target - 2 && incomingFilled <= target + 2) {
    const maxKeep = Math.max(target, incomingFilled)
    rows = rows.filter(([slot]) => slot <= maxKeep)
  }
  return rows.map(([, q]) => q)
}

function slotFingerprint(text) {
  return String(text ?? '')
    .replace(/\$+/g, '')
    .replace(/\\[A-Za-z]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .toLowerCase()
}

/**
 * Drop reprints of the same stem (consecutive same printed number, or any later
 * exact fingerprint match). Keeps the stronger/earlier card so subject slots are
 * not filled with Physics reprints after a Gemini over-count trim.
 * @param {unknown[]} questions
 */
export function dedupeUploadQuestionSlots(questions) {
  const list = Array.isArray(questions) ? questions : []
  const out = []
  const seenStem = new Set()
  for (const q of list) {
    if (!q || typeof q !== 'object') continue
    const prev = out[out.length - 1]
    const prevN = Number(prev?.printedNumber ?? prev?.questionNumber ?? prev?.pyqSlot)
    const nextN = Number(q?.printedNumber ?? q?.questionNumber ?? q?.pyqSlot)
    const fp = slotFingerprint(q.text)
    const sameNum = prev && prevN > 0 && prevN === nextN
    const sameStem = prev && fp && fp === slotFingerprint(prev.text)
    if (sameNum && sameStem) continue
    if (fp.length >= 24 && seenStem.has(fp)) continue
    if (fp.length >= 24) seenStem.add(fp)
    out.push(q)
  }
  return assignUniqueOfficialPyqNumbers(out)
}

/**
 * Sequential paper slots 1..N. Two real cards that OCR both labelled "6"
 * stay two cards — pyqSlot / questionNumber are rewritten so Missing-Q does
 * not treat duplicate OCR numbers as holes.
 *
 * printedNumber keeps the OCR label, including restart-paper repeats
 * (Physics/Chem/Math each print Q.1). Accidental back-to-back OCR dups
 * inside one subject run (6,6,8) rewrite the later printedNumber to the
 * sequential slot so figure/OCR-span lookup stays unique in that run.
 * @param {unknown[]} questions
 */
export function assignUniqueOfficialPyqNumbers(questions) {
  const list = Array.isArray(questions) ? questions : []
  /** @type {Set<number>} */
  const usedInRun = new Set()
  let prevRaw = 0
  return list.map((q, i) => {
    const n = i + 1
    const rawPrinted = Number(q?.printedNumber ?? q?.questionNumber ?? q?.pyqSlot)
    let printed = Number.isFinite(rawPrinted) && rawPrinted > 0 ? rawPrinted : n
    // Subject restart: printed drops sharply (…17, then 1…) — allow Q.1 again.
    if (prevRaw > 0 && printed > 0 && printed + 2 < prevRaw) usedInRun.clear()
    if (usedInRun.has(printed)) printed = n
    usedInRun.add(printed)
    prevRaw = Number.isFinite(rawPrinted) && rawPrinted > 0 ? rawPrinted : printed
    return {
      ...q,
      pyqSlot: n,
      questionNumber: n,
      printedNumber: printed,
    }
  })
}

/**
 * Write one filled question into a reserved slot.
 * @param {unknown[]} questions
 * @param {number} slot
 * @param {{ text?: string, options?: unknown[], questionType?: string }} draft
 */
export function fillOfficialPyqPlaceholder(questions, slot, draft) {
  const n = Number(slot) || 0
  const text = String(draft?.text ?? '').trim()
  const options = Array.isArray(draft?.options)
    ? draft.options.map((o) => String(o ?? ''))
    : ['', '', '', '']
  while (options.length < 4) options.push('')
  const list = Array.isArray(questions) ? questions.slice() : []
  const idx = list.findIndex((q, i) => officialPyqSlotNumber(q, i) === n)
  const row = {
    ...(idx >= 0 ? list[idx] : makeOfficialPyqPlaceholder(n)),
    text,
    options: options.slice(0, 4),
    questionType: draft?.questionType || 'single_correct',
    questionNumber: n,
    pyqSlot: n,
    placeholder: !text,
  }
  if (idx >= 0) list[idx] = row
  else list.push(row)
  return list.sort((a, b) => officialPyqSlotNumber(a) - officialPyqSlotNumber(b))
}
