import { buildPaperFacts } from './officialPyqPaperFacts.js'
import { mathDrawFailure } from './mathDrawCheck.js'
import { prepareTextForMathTextDisplay } from './prepareMathForRender.js'
import { looksLikeMatchingListStem, parseMatchingListForDisplay } from './parseMatchingListDisplay.js'
import { missingStructureLabels } from './structureLabels.js'
import { SCRAP_OPTION_RE } from './labelledFigureOptions.js'
import { bilingualLeftoversOnCard } from './bilingualScanLeftovers.js'
import { dropOptionFigureRepeatingStem } from './optionRepeatsStemFigure.js'
import {
  MATRIX_GRID_DEFAULT_COLS,
  MATRIX_GRID_DEFAULT_ROWS,
  MATRIX_GRID_FACT_TYPE,
  factTypeOfCard,
  isMatrixGridCard,
} from './matrixGridPyq.js'
import { solutionIsOnlyPrintedKeyLine } from './printedAnswerKey.js'
import { repairInstituteCardOptions } from './instituteSolutionsMatch.js'

const OPENING = /^Then\b/

function filled(options) {
  return (Array.isArray(options) ? options : [])
    .map((o) => String(o ?? '').trim())
    .filter((o) => !SCRAP_OPTION_RE.test(o))
}

/** Row "(1)" comes back after the (P) … rows a second time: List II was added under itself. */
function listTwoShownTwice(text) {
  const t = String(text ?? '')
  const firstRow = t.search(/(?:^|\n)[ \t]*\(\s*P\s*\)/)
  if (firstRow < 0) return false
  return [...t.slice(firstRow).matchAll(/\n[ \t]*\(\s*1\s*\)/g)].length >= 2
}

/** S, T, U drawn as one SMILES: the scan dropped the wedges that make them different isomers (2013 P2 Q36). */
function sameDrawingUnderTwoLabels(text) {
  const labelOf = new Map()
  for (const m of String(text ?? '').matchAll(/<smiles>([^<]*)<\/smiles>\s*(\$[^$\n]{1,40}\$|\(?\s*[IVX]{1,4}\s*\)?(?=\s*(?:\n|$)))/g)) {
    const code = m[1].trim()
    const label = m[2].replace(/\s+/g, '')
    if (labelOf.has(code) && labelOf.get(code) !== label) return true
    labelOf.set(code, label)
  }
  return false
}

function norm(text) {
  return String(text ?? '').replace(/\s+/g, '').toLowerCase()
}

/** Case counts inside math and molecules: c1 (aromatic) and C1 are different SMILES. */
function optionKey(text) {
  return String(text ?? '')
    .split(/(<smiles>[\s\S]*?<\/smiles>|\$[^$]*\$)/i)
    .map((part, i) => (i % 2 ? part : part.toLowerCase()))
    .join('')
    .replace(/\s+/g, '')
}

function cardBlob(q) {
  return [
    q?.text,
    q?.passageText,
    ...(Array.isArray(q?.options) ? q.options : []),
    ...(Array.isArray(q?.matrixRows) ? q.matrixRows : []),
    ...(Array.isArray(q?.matrixCols) ? q.matrixCols : []),
  ].join('\n')
}

/**
 * A grid card needs both lists at the size the facts give (Column I 4, Column II 5 by
 * default) and no options: its answer is a grid of ticks.
 */
function matrixGridReasons(q, size) {
  const reasons = []
  const rows = (Array.isArray(q?.matrixRows) ? q.matrixRows : []).filter((r) => String(r ?? '').trim()).length
  const cols = (Array.isArray(q?.matrixCols) ? q.matrixCols : []).filter((c) => String(c ?? '').trim()).length
  if (!rows || !cols) reasons.push('Column I or Column II is missing')
  else if (rows !== size.rows || cols !== size.cols) {
    reasons.push(`Column I should have ${size.rows} rows and Column II ${size.cols} rows`)
  }
  if (filled(q?.options).length) reasons.push('A grid question should have no options')
  return reasons
}

function gridSizeFromFacts(factCard, slot) {
  if (slot?.type === MATRIX_GRID_FACT_TYPE && slot.listI > 0 && slot.listII > 0) {
    return { rows: slot.listI, cols: slot.listII }
  }
  const read = (factCard?.sections || []).find((s) => s.type === MATRIX_GRID_FACT_TYPE && s.listI > 0)
  return {
    rows: read?.listI || MATRIX_GRID_DEFAULT_ROWS,
    cols: read?.listII || MATRIX_GRID_DEFAULT_COLS,
  }
}

/** An image, a saved question image, or a diagram the display draws from the text. */
function cardHasFigure(q) {
  if (String(q?.questionImage ?? '').trim()) return true
  const blob = `${cardBlob(q)}\n${String(q?.passageText ?? '')}`
  if (/\\includegraphics|!\[[^\]]*\]\([^)]+\)|cdn\.mathpix/i.test(blob)) return true
  // A printed reaction equation on the card is the scheme (2021 P2 Chem Q14 / Q22).
  if (/\\xrightarrow|\\longrightarrow/.test(blob)) return true
  try {
    return /sheet-config|data-sheet|<svg\b/i.test(prepareTextForMathTextDisplay(String(q?.text ?? '')))
  } catch {
    return false
  }
}

/**
 * Mathpix often dumps "(iii) …" on its own line after a \\xrightarrow that only
 * holds (i)/(ii). That left-wraps under Styrene/P on screen (2023 P1 Q37). A page
 * crop of the printed scheme is preferred; otherwise foldOrphanedReactionIiiSteps
 * must have already stacked (iii) under the arrow.
 */
function orphanedReactionIiiLeftWrap(text) {
  const t = String(text ?? '')
  if (!/\\xrightarrow\b/.test(t)) return false
  if (/\/api\/official-pyq\/original\/crops\//i.test(t)) return false
  // Bare "(iii) …" line still outside any arrow stack (fold should have removed these).
  if (!/(?:^|\n)\s*\(\s*iii\s*\)\s*(?:\$|\\mathrm|\\ce|\\text|[A-Za-z])/im.test(t)) return false
  return /\\xrightarrow\s*\[[^\]]*\(\s*ii\s*\)/i.test(t)
}

/**
 * Styrene / P–Q / R–S scheme split into 3+ orphan $$ rows (paper prints two).
 * Prefer a page crop; otherwise foldStyreneSchemeToTwoLines should have joined them.
 */
function styreneSchemeExplodedToThreeLines(text) {
  const t = String(text ?? '')
  if (!/Styrene/i.test(t) || !/following reaction scheme/i.test(t)) return false
  if (/\/api\/official-pyq\/original\/crops\//i.test(t)) return false
  const chem = [...t.matchAll(/\$\$([^$]+)\$\$/g)].filter((m) =>
    /\\(?:xrightarrow|longrightarrow)/.test(m[1]),
  )
  return chem.length >= 3
}

/** True when solution text expects a drawing. */
function solutionMentionsFigure(solution) {
  const s = String(solution ?? '')
  // A glued end-solutions / answer-key blob often says "Venn diagram" for a later
  // question (2022 P1 Q1 picked up Q3). That is not this card's figure need.
  if (
    /\bIf we make the Venn diagram\b/i.test(s) ||
    /\n---\s*page\s*---/i.test(s) ||
    /\bANSWER\s+KEY\b/i.test(s) ||
    (s.length > 2500 &&
      (/(?:\\item\s*\[\s*)?\d{1,2}\s*[.)]\s*(?:\d|Let |\$|[A-D]\b)/.test(s) ||
        /\b(?:2\.\s+0\.5|3\.\s+0\.80)\b/i.test(s)))
  ) {
    return false
  }
  // "equivalent circuit diagram" / "free-body diagram" / "Venn diagram" as prose,
  // with no "shown/refer/see", is not a missing crop by itself (2022 P1 Q1/Q25).
  // "For Figure -1 (Blue light)" labels the stem figure — not a missing Sol. crop (2023 P1 Q19).
  const stripped = s
    .replace(/\b(?:equivalent\s+)?(?:circuit|free[-\s]?body)\s+diagram\b/gi, ' ')
    .replace(/\b(?:phasor|vector|block|ray|venn)\s+diagram\b/gi, ' ')
    .replace(/\bFor\s+Figure\s*-?\s*\d+\b/gi, ' ')
    .replace(/\b(?:see\s+)?Figure\s*-?\s*\d+\b/gi, ' ')
  return /\b(?:figure|diagram|graph|shown below|as shown|see (?:the )?(?:fig|figure))\b/i.test(stripped)
}

function solutionHasFigure(solution) {
  const s = String(solution ?? '')
  return /\\includegraphics|!\[[^\]]*\]\([^)]+\)|cdn\.mathpix|original-crop|data:image\//i.test(s)
}
function passageHasFigure(passage) {
  return solutionHasFigure(passage)
}



/** Where one question's scan text ends: the next Q number, a section heading, the next stem/paragraph, the printed "Answer: [0.7 to 0.8]" / "Ans. +1" key, Sol., answer-key / solutions booklet, or a starred next item (*86.). */
const QUESTION_END =
  /\b[Qq]\s*\.?\s*\d{1,2}\b|\\item\s*\[\s*(?:\*?\s*[Qq]|\]\s*\*?\s*[Qq]\s*\.?\s*\d|\]\s*\*?\s*\d{1,2}|[0-9]{1,2}\s*\.)|\\section\*?\{|\bSECTION\s*[-–]?\s*\d+\b|\bQuestion Stem\b|\b(?:Paragraph|PARAGRAPH)\b|\b(?:Answer|Ans)\.?\s*[:.]?\s*(?:\[|\(|\$|[+\u2212\uFF0B-]?\s*\d|[A-D]\b)|\bSol(?:ution)?\.?\s*[:.]?(?:\s|$|[A-D0-9(])|\*\s*\d{1,2}\.|\bANSWER\s+KEY\b|\bSOLUTIONS?\s+TO\b|\n---\s*page\s*---/i

/**
 * Two questions can open with the same words ("One mole of a monatomic ideal gas undergoes…"),
 * so pick the occurrence whose next words still match this card.
 */
function probeOccurrence(flat, stem, probe) {
  const first = flat.indexOf(probe)
  if (first < 0 || flat.indexOf(probe, first + 1) < 0) return first
  for (const len of [160, 120, 80, 56]) {
    if (stem.length < len) continue
    const at = flat.indexOf(stem.slice(0, len))
    if (at >= 0) return at
  }
  return first
}

/** Heal often unwraps \\mathrm{A} to A. Similar questions must still match their own scan line. */
function flattenScanText(text) {
  return String(text ?? '')
    .replace(/\\mathrm\s*\{([^{}]*)\}/g, '$1')
    .replace(/\s+/g, ' ')
}

/** A decimal the scan invented while reading a matrix is not missing card text. */
function garbledMatrixDecimal(span, num, card) {
  if (!/begin\{(?:bmatrix|array|pmatrix)\}/.test(card)) return false
  const at = String(span).indexOf(num)
  if (at < 0) return false
  const near = String(span).slice(Math.max(0, at - 90), at + String(num).length + 24)
  return /\\frac\b/.test(near) && /det/i.test(near)
}

function nothingLost(q, ocr) {
  const src = String(ocr ?? '')
  const stem = flattenScanText(q?.text).trim()
  if (src.length < 80 || stem.length < 24) return ''
  const probe = stem.slice(0, 40)
  const flat = flattenScanText(src)
  const at = probeOccurrence(flat, stem, probe)
  if (at < 0) return ''
  const next = flat.slice(at + probe.length).search(QUESTION_END)
  const span = flat.slice(at, next >= 0 ? at + probe.length + next : at + 900)
  const card = norm(cardBlob(q))
  const missing = []
  for (const num of span.match(/\d+\.\d+/g) || []) {
    if (card.includes(num.replace(/\s+/g, ''))) continue
    // "3.1" printed as List-II row 3 with value 1 is "(3) 1" on the card.
    const [row, value] = num.split('.')
    if (/^[1-5]$/.test(row) && (card.includes(`(${row})${value}`) || card.includes(`${row}.${value}`))) continue
    // Mathpix read a printed matrix as "\frac{x}{x} x 4.0". The card kept the real matrix (2019 P2 maths Q2).
    if (garbledMatrixDecimal(span, num, card)) continue
    missing.push(num)
  }
  const optionLetters = new Set((span.match(/\(\s*[A-D]\s*\)/g) || []).map((l) => l.replace(/\s+/g, '')))
  const numerical = ['numerical', 'integer', 'passage_integer'].includes(String(q?.questionType ?? ''))
  if (!numerical && optionLetters.size >= 2 && optionLetters.size > filled(q?.options).length) {
    missing.push(`${optionLetters.size} options in the scan`)
  }
  const labels = span.match(/\(\s*[PQRS]\s*\)|\(\s*[1-5]\s*\)/g) || []
  const optionSlots = Array.isArray(q?.options) ? q.options.length : 0
  const optionCount = filled(q?.options).length
  for (const label of labels) {
    const compact = label.replace(/\s+/g, '')
    // JEE Main cards store option text without "(1)"…"(4)" wrappers (empty slots OK when Mathpix skipped one).
    if (/^\([1-4]\)$/.test(compact) && (optionCount >= 3 || optionSlots >= 4)) continue
    if (!card.includes(compact.toLowerCase()) && !card.includes(compact.toLowerCase().replace(/[()]/g, ''))) {
      missing.push(compact)
    }
  }
  if (!missing.length) return ''
  return `OCR text is missing from the card (${missing.slice(0, 4).join(', ')})`
}

function optionLabelMissing(q) {
  if (!looksLikeMatchingListStem(q?.text)) return ''
  const parsed = parseMatchingListForDisplay(q.text, q.options)
  const have = new Set([
    ...(parsed?.listI || []).map((row) => String(row.label || row.letter || '').replace(/[()]/g, '')),
    ...(parsed?.listII || []).map((row) => String(row.label || row.letter || '').replace(/[()]/g, '')),
  ])
  // Display peel can drop image-only List-I row bodies while leaving "(I)" markers;
  // still count those stem markers so I→P options are not falsely flagged.
  if (!have.size || ![...have].some((L) => /^(?:I{1,3}|IV|[PQRS]|[1-5])$/i.test(L))) {
    for (const m of String(q?.text ?? '').matchAll(/\(\s*([PQRSTpqrst1-5]|I{1,3}|IV)\s*\)/g)) {
      have.add(m[1].toUpperCase())
    }
  }
  const used = new Set()
  for (const opt of filled(q.options)) {
    for (const m of opt.matchAll(/\(\s*([PQRSTpqrst1-5]|I{1,3}|IV)\s*\)/g)) used.add(m[1].toUpperCase())
  }
  const missing = [...used].filter((label) => !have.has(label))
  if (!missing.length) return ''
  return `Option label ${missing.join(', ')} is not in the lists`
}

function answerKeySaved(q) {
  if (q?.bonusMarksToAll === true || q?.zeroMarksToAll === true) return true
  if (Array.isArray(q?.correctIndices) && q.correctIndices.length) return true
  if (q?.correctIndex != null && q.correctIndex !== '') return true
  if (q?.correctInteger != null && q.correctInteger !== '') return true
  if (q?.correctNumerical != null && q.correctNumerical !== '') return true
  if (Array.isArray(q?.numericalAlternatives) && q.numericalAlternatives.length) return true
  const grid = q?.matrixAnswerKey
  if (grid && typeof grid === 'object' && Object.values(grid).some((row) => (Array.isArray(row) ? row.length : row != null && row !== ''))) {
    return true
  }
  return false
}

function answerNotInOptions(q) {
  const opts = filled(q?.options)
  if (!opts.length) return ''
  const idx = Number(q?.correctIndex)
  if (!Number.isFinite(idx)) return ''
  if (idx < 0 || idx >= (Array.isArray(q.options) ? q.options.length : 0)) return 'The answer is not one of the options'
  if (!String(q.options[idx] ?? '').trim()) return 'The answer is not one of the options'
  return ''
}

const SUBJECT_NAME = { physics: 'Physics', chemistry: 'Chemistry', mathematics: 'Mathematics' }
const MCQ_TYPES = new Set(['single_correct', 'multiple_correct', 'matrix_match'])
const PASSAGE_ONLY = /^(?:\\section\*?\{[^}]*\})?\s*(?:Paragraph|PARAGRAPH|Passage|Question\s+Stem)\b/i

/** Reasons a card breaks the paper facts the admin confirmed. */
function adminFactReasons(q, slot) {
  const reasons = []
  const opts = filled(q?.options)
  if (PASSAGE_ONLY.test(String(q?.text ?? '').trim()) && opts.length < 2) {
    reasons.push('This card is a passage, not a question')
  }
  if (!slot) return reasons
  if (slot.subject && String(q?.subject || '') !== slot.subject) {
    reasons.push('The subject does not match the paper facts')
  }
  const printedMulti =
    slot.type === 'single_correct' &&
    factTypeOfCard(q) === 'multiple_correct' &&
    Array.isArray(q?.correctIndices) &&
    q.correctIndices.length > 1
  if (slot.type && factTypeOfCard(q) !== slot.type && !printedMulti) {
    reasons.push('The question type does not match the paper facts')
  }
  if (MCQ_TYPES.has(slot.type) && slot.options > 0 && opts.length !== slot.options) {
    reasons.push(`The number of options does not match the paper facts (${slot.options})`)
  }
  if ((slot.type === 'integer' || slot.type === 'numerical') && opts.length > 0) {
    reasons.push('An integer or numerical question should have no options')
  }
  if (slot.passage && !String(q?.passageText ?? '').trim()) {
    reasons.push('The paper facts say this question has a passage, and the card has none')
  }
  if (slot.type === 'matrix_match' && (slot.listI > 0 || slot.listII > 0)) {
    const parsed = parseMatchingListForDisplay(q?.text, q?.options)
    const nI = (parsed?.listI || []).length
    const nII = (parsed?.listII || []).length
    if ((slot.listI > 0 && nI !== slot.listI) || (slot.listII > 0 && nII !== slot.listII)) {
      reasons.push('List-I or List-II has a different number of rows than the paper facts')
    }
  }
  return reasons
}

function subjectCountLine(cards, slots) {
  const want = new Map()
  const have = new Map()
  for (const s of slots) want.set(s.subject, (want.get(s.subject) || 0) + 1)
  for (const q of cards) {
    const key = String(q?.subject || '')
    have.set(key, (have.get(key) || 0) + 1)
  }
  const differs = [...want].some(([k, n]) => (have.get(k) || 0) !== n)
  if (!differs) return ''
  const fmt = (map) =>
    [...want.keys()].map((k) => `${SUBJECT_NAME[k] || k} ${map.get(k) || 0}`).join(', ')
  return `Paper facts: ${fmt(want)}. This paper has ${fmt(have)}. Do not approve.`
}

/** @returns {string[]} */
function paperLevelMessages(list, factCard, adminSlots) {
  const messages = []
  const cards = list.filter((q) => q && q.placeholder !== true)
  if (!factCard.known) {
    messages.push(
      factCard.notes?.[0] ||
        'The facts card is unknown because the OCR instructions do not give every section count. Do not approve.',
    )
  } else if (cards.length !== factCard.expectedQuestionCount) {
    const who = factCard.source === 'admin' ? 'Paper facts (confirmed by you) say' : 'Facts card says'
    // Count filled cards only — placeholders in `list` made "54 vs 54" look absurd.
    messages.push(
      `${who} ${factCard.expectedQuestionCount} questions. This paper has ${cards.length}. Do not approve.`,
    )
  } else if (adminSlots) {
    const line = subjectCountLine(cards, adminSlots)
    if (line) messages.push(line)
  }
  for (const note of factCard.notes || []) {
    if (!messages.includes(note)) messages.push(note)
  }
  return messages
}

/**
 * One check for the list status and the red banner.
 * `cardsOnly` skips the paper-level count lines (used when checking one card or a slice).
 * @param {unknown[]} questions
 * @param {unknown} [ocr]
 * @param {ReturnType<typeof buildPaperFacts> | null} [facts]
 * @param {{ cardsOnly?: boolean, indexOf?: (q: object, index: number) => number }} [checkOpts]
 */
export function reviewOfficialPyqCards(questions, ocr = '', facts = null, checkOpts = {}) {
  const list = Array.isArray(questions) ? questions : []
  const cardsOnly = checkOpts?.cardsOnly === true
  const factCard =
    facts && typeof facts === 'object' ? facts : cardsOnly ? null : buildPaperFacts(ocr)
  const adminSlots =
    !cardsOnly && factCard?.source === 'admin' && Array.isArray(factCard.slots) ? factCard.slots : null
  const slotsLineUp = adminSlots && adminSlots.length === list.length
  /** @type {{ n: number, reason: string }[]} */
  const fails = []
  list.forEach((q, index) => {
    if (!q || q.placeholder === true || q.adminApproved === true) return
    const n =
      typeof checkOpts?.indexOf === 'function' ? Number(checkOpts.indexOf(q, index)) + 1 || index + 1 : index + 1
    const text = String(q.text ?? '')
    const passage = String(q.passageText ?? '').trim()
    const opts = filled(q.options)
    const type = String(q.questionType || '')
    const reasons = []
    const slot = slotsLineUp ? adminSlots[index] : null
    if (isMatrixGridCard(q)) {
      for (const part of [text, passage, ...(q.matrixRows || []), ...(q.matrixCols || [])]) {
        const draw = mathDrawFailure(String(part ?? ''))
        if (draw) {
          reasons.push(draw === 'draw failure' ? 'The math did not draw' : draw === 'leftover TeX' ? 'TeX is still showing after drawing' : draw)
          break
        }
      }
      reasons.push(...matrixGridReasons(q, gridSizeFromFacts(factCard, slot)))
      if (adminSlots) reasons.push(...adminFactReasons(q, slot))
      if (reasons.length) fails.push({ n, reason: reasons[0] })
      return
    }
    const solution = String(q.solution ?? '')
    // Stub solutions truncate mid-$…$ on purpose (deepSolutionGenerator / old fixtures
    // mis-tagged from_paper). Only real worked solutions must draw.
    const stubSolution =
      String(q.solutionSource || '') === 'draft' ||
      /replace with full working before publish/i.test(solution) ||
      (/\bQuick eliminations\b/i.test(solution) && /…/.test(solution))
    const drawParts = stubSolution ? [text, passage, ...opts] : [text, passage, ...opts, solution]
    for (const part of drawParts) {
      const draw = mathDrawFailure(part)
      if (draw) {
        reasons.push(draw === 'draw failure' ? 'The math did not draw' : draw === 'leftover TeX' ? 'TeX is still showing after drawing' : draw)
        break
      }
    }
    const lost = nothingLost(q, ocr)
    if (lost) reasons.push(lost)
    if (['numerical', 'integer', 'passage_integer'].includes(type) && filled(q?.options).length) {
      reasons.push('An integer or numerical question should have no options')
    }
    const numericalSaved =
      (q?.correctNumerical != null && q.correctNumerical !== '') ||
      (q?.correctInteger != null && q.correctInteger !== '') ||
      (/numerical|integer/.test(type) && /\d/.test(String(q?.answerInstitute ?? '')))
    const letterAnswer =
      !numericalSaved &&
      ((Array.isArray(q?.correctIndices) && q.correctIndices.length > 0) ||
        (q?.correctIndex != null && q?.correctIndex !== ''))
    if (letterAnswer && opts.length < 2) {
      reasons.push('This answer is a letter, and the options are missing')
    }
    if (
      /numerical|integer/.test(type) &&
      numericalSaved &&
      (() => {
        const head = String(solution ?? '')
          .split('\n')
          .map((line) => line.trim())
          .find(Boolean)
        return Boolean(head) && /\d/.test(head) && /^[\d.[\]() ,\-–toOR]+$/i.test(head)
      })()
    ) {
      reasons.push('The solution still starts with the printed answer, not the working')
    }
    if (q?.optionCropCut === true) {
      reasons.push('An option picture is cut off')
    }
    if (q?.figureCropCut === true) {
      reasons.push('A picture on this card is cut off')
    }
    if (/(?:^|\n)\s*\}\s*(?:\n|$)/.test(text)) {
      reasons.push('A leftover brace from the page is still in the question')
    }
    if (repairInstituteCardOptions(q?.options)) {
      reasons.push('An option still has another option glued on, or a limit option is split')
    }
    if (/single_correct|multiple_correct|matrix_match/.test(type)) {
      // Confirmed paper facts name the option count; their own message says it.
      if (opts.length < 4 && !(slot?.options > 0)) reasons.push('An MCQ option is empty')
      if (opts.some((opt) => /<smiles>\s*<\/smiles>/i.test(opt))) {
        reasons.push('An option has an empty structure (the scan lost the drawing)')
      }
      const seen = new Set()
      for (const opt of opts) {
        const key = optionKey(opt)
        if (seen.has(key)) reasons.push('Two options are the same')
        seen.add(key)
      }
    }
    const label = optionLabelMissing(q)
    if (label) reasons.push(label)
    const unlabelled = missingStructureLabels(q)
    if (unlabelled.length) {
      reasons.push(`The options name structures ${unlabelled.join(', ')}, and the drawings have no such label`)
    }
    reasons.push(...bilingualLeftoversOnCard(q).map((r) => r.charAt(0).toUpperCase() + r.slice(1)))
    if (dropOptionFigureRepeatingStem(q) !== q) reasons.push("An option repeats the question's figure")
    if (listTwoShownTwice(text)) reasons.push('List II is shown twice')
    if (sameDrawingUnderTwoLabels(text) || sameDrawingUnderTwoLabels(passage)) {
      reasons.push('Two labelled drawings show the same structure (the scan lost how they differ)')
    }
    if (!adminSlots && OPENING.test(text.trim()) && !passage) reasons.push('This question has no passage')
    if (/shown in the figure/i.test(text) && !cardHasFigure(q)) {
      reasons.push('The question says shown in the figure, and there is no figure')
    }
    const hasInlineReactionArrow =
      /\\(?:rightleftharpoons|longrightarrow|xrightarrow|rightarrow|leftrightarrow|ce\b)|[→⇌]/.test(text)
    if (
      /(?:consider(?:ing)? the following reaction|following reaction(?:\s+scheme|\s+sequence)?|reaction sequence given below)\b/i.test(
        text,
      ) &&
      !cardHasFigure(q) &&
      !hasInlineReactionArrow
    ) {
      reasons.push('The question points at a reaction scheme, and there is no figure')
    }
    if (orphanedReactionIiiLeftWrap(text)) {
      reasons.push(
        'A multi-step reaction arrow left (iii) on its own line (it will wrap left) — crop the printed scheme from the page, or fold (iii) under the arrow',
      )
    }
    if (styreneSchemeExplodedToThreeLines(text)) {
      reasons.push(
        'The reaction scheme is split into three or more lines (the paper prints two) — crop the printed scheme from the page, or fold into two lines',
      )
    }
    // Key-only Ans. lines often keep OCR bleed like "as shown in the figure" with no drawing.
    const stemFigureCoversSolution =
      cardHasFigure(q) &&
      /\b(?:the |this )?(?:graph|figure|diagram)\b/i.test(solution) &&
      !/\b(?:shown below|see (?:the )?(?:fig|figure)|as shown)\b/i.test(solution)
    if (
      solutionMentionsFigure(solution) &&
      !solutionHasFigure(solution) &&
      !solutionIsOnlyPrintedKeyLine(solution) &&
      !stemFigureCoversSolution &&
      !(passageHasFigure(passage) && /\b(?:graph|figure|diagram)\b/i.test(solution))
    ) {
      reasons.push('The solution needs a figure — crop from the page and place on Solution')
    }
    const answer = answerNotInOptions(q)
    if (answer) reasons.push(answer)
    if (type === 'single_correct' && Array.isArray(q?.correctIndices) && q.correctIndices.length > 1) {
      reasons.push('This question has more than one correct option, and the card is marked single correct')
    }
    if (
      !answerKeySaved(q) &&
      (q?.answerSource === 'institute' || q?.solutionSource === 'institute' || q?.typeSource === 'institute_ocr')
    ) {
      reasons.push('No answer is saved')
    }
    if (adminSlots) reasons.push(...adminFactReasons(q, slot))
    if (reasons.length) fails.push({ n, reason: reasons[0] })
  })
  const messages = cardsOnly ? [] : paperLevelMessages(list, factCard, adminSlots)
  const byReason = new Map()
  for (const fail of fails) {
    const nums = byReason.get(fail.reason) || []
    nums.push(fail.n)
    byReason.set(fail.reason, nums)
  }
  for (const [reason, nums] of byReason) {
    messages.push(`Go to Q ${nums.join(', ')}. ${reason}.`)
  }
  const failedGoTo = fails.map((fail) => fail.n)
  const passed = failedGoTo.length === 0 && messages.length === 0 && list.length > 0
  return { passed, failedGoTo, messages, facts: factCard }
}
