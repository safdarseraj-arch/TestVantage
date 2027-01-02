/**
 * Unambiguous cleanup shared by the first save of an upload and every later repair.
 * Removes only text proved to be extra; never invents question content.
 */
import {
  bookletKey,
  bookletMatchListFix,
  bookletScanIsOneFile,
  plainPercentOutsideMath,
  restoreBookletCardFromScan,
  withoutBookletAdvertisements,
} from './officialPyqBookletCleanup.js'
import { withoutRepeatedPictureCaption } from './officialPyqMainSitting.js'
import { withoutRepeatedPictures } from './officialPyqCombinedPages.js'
import {
  gluedOptionsSplit,
  stemWithoutOwnOptionLines,
  stemWithoutPrintedNumber,
  stemWithoutScanPlaceholders,
  withGluedWordsSplit,
  withSpaceAfterComma,
} from './officialPyqCardTidy.js'

export function officialPyqCleanupProtected(q) {
  if (!q || typeof q !== 'object') return true
  if (q.adminApproved === true) return true
  return q.adminEdited === true && !String(q.editSource ?? '').startsWith('auto_')
}

/** The same picture link written twice in one field is shown twice. Keep the first. */
/** "$\\&" broken across lines before a structure code. */
function withBrokenStructureJoins(text) {
  const s = String(text ?? '')
  return s.includes('<$smiles>') ? s.replace(/\$\\&\s*<\$smiles>/g, '&\n<smiles>').replace(/<\$smiles>/g, '<smiles>') : s
}

function withoutRepeatedPicture(value, scan = false) {
  if (String(value ?? '').includes('/original/crops/')) {
    const once = withoutRepeatedPictures(value, { scan })
    if (once !== value) return once
  }
  const text = String(value ?? '')
  if (!text) return text
  const seen = new Set()
  const pic = /\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}|!\[[^\]]*\]\(([^)]+)\)/g
  const next = text.replace(pic, (full, a, b) => {
    const url = String(a || b || '')
    if (!url || seen.has(url)) return url ? '' : full
    seen.add(url)
    return full
  })
  if (next === text) return text
  return next.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

function equivalent(text) {
  return String(text ?? '')
    .replace(/\\(?:rightarrow|longrightarrow|to)\b/g, '→')
    .replace(/\\(?:mid)\b/g, '|')
    .replace(/\\(?:quad|qquad)\b/g, '')
    .replace(/\\(?:left|right|mathrm|mathbf|text|textbf)\b/g, '')
    .replace(/[\s${}~]/g, '')
    .toLowerCase()
}

const TRAILING_OPTION_RE =
  /^\s*(?:\\item\s*\[\s*\(?\s*([A-D1-4])\s*\.?\s*\)?\s*\]|\(\s*([A-D1-4])\s*\)|\[\s*([A-D1-4])\s*\])\s*(.+?)\s*$/

/** Remove a trailing copy of saved options, including a single leftover option line. */
function withoutTrailingDuplicateOptions(q) {
  const text = String(q.text ?? '')
  const options = Array.isArray(q.options) ? q.options.map((o) => String(o ?? '')) : []
  if (options.length < 4 || options.some((o) => !o.trim())) return text
  const lines = text.split('\n')
  let end = lines.length
  let removed = 0
  let previous = 4
  while (end > 1) {
    const line = lines[end - 1]
    if (!line.trim()) {
      end -= 1
      continue
    }
    const m = line.match(TRAILING_OPTION_RE)
    if (!m) break
    const label = m[1] || m[2] || m[3]
    const index = /[1-4]/.test(label) ? Number(label) - 1 : label.charCodeAt(0) - 65
    if (index >= previous) break
    const body = bookletKey(equivalent(m[4]))
    if (!body || body !== bookletKey(equivalent(options[index]))) break
    previous = index
    removed += 1
    end -= 1
  }
  if (!removed) return text
  let kept = lines.slice(0, end).join('\n').trimEnd()
  kept = kept.replace(/(?:^|\n)[ \t]*(?:\*\*)?Options?(?:\*\*)?[ \t]*:?[ \t]*$/i, '').trimEnd()
  return kept.trim() ? kept : text
}

/** A complete A–D list glued into one option box, when the other boxes are empty. */
function splitLabelledOptions(q) {
  if (!/single_correct|multiple_correct|matrix_match/.test(String(q.questionType ?? ''))) return null
  const options = Array.isArray(q.options) ? q.options.map((o) => String(o ?? '')) : []
  const filled = options.filter((o) => o.trim())
  if (filled.length !== 1 || options.length > 4) return null
  const s = filled[0].trim()
  const first = s.match(/^\(?\s*A\s*\)\s*/)
  if (!first) return null
  const marks = [...s.matchAll(/(?:^|\s)\(\s*([A-D])\s*\)\s*/g)]
  if (marks.length !== 4 || marks.map((m) => m[1]).join('') !== 'ABCD') return null
  const out = marks.map((m, i) => {
    const start = /** @type {number} */ (m.index) + m[0].length
    const end = i + 1 < marks.length ? /** @type {number} */ (marks[i + 1].index) : s.length
    return s.slice(start, end).trim()
  })
  if (out.some((o) => !o)) return null
  // Do not split through a maths expression.
  if (out.some((o) => (o.replace(/\\\$/g, '').match(/\$/g) || []).length % 2 === 1)) return null
  return out
}

const PUBLISHER_LINE =
  /^[ \t]*(?:(?:FIITJEE|ALLEN|Aakash|Resonance)\b[^\n]*(?:House|www\.|Ph\.?\s*\d|Fax\s*\d)[^\n]*|(?:website\s*:\s*)?www\.(?:fiitjee|allen|aakash)\.[a-z.]+[^\n]*|JEE\s*\(?ADVANCED\)?\s*[-–]\s*\d{4}\s*[-–]\s*Paper\s*[-–]?\s*[12]\s*[-–]\s*PCM\s*[-–]\s*\d+)[ \t]*$/i

/** "Allen Ans. (Bonus)" / "NTA Ans. (1)" is the printed key line, not the working. */
function withoutPrintedAnswerHeaders(text) {
  const s = String(text ?? '')
  const next = s.replace(/^(?:\s*(?:NTA|Allen)\s+Ans(?:wer)?\.?\s*(?:\([^)\n]*\)|[^\n]*)\s*)+/i, '').trim()
  return next || s
}

function withoutPublisherLines(text) {
  const s = String(text ?? '')
  if (!/FIITJEE|ALLEN|Aakash|Resonance|JEE/i.test(s)) return s
  const lines = s.split('\n')
  const kept = lines.filter((line) => !PUBLISHER_LINE.test(line))
  if (kept.length === lines.length) return s
  const out = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  return out || s
}

/** Show a LaTeX figure wrapper as the picture itself, keeping a descriptive caption as plain text. */
function withoutFigureWrappers(text) {
  const s = String(text ?? '')
  if (!s.includes('\\begin{figure')) return text
  return s.replace(
    /\\begin\{figure\*?\}(?:\[[^\]]*\])?\s*(?:\\centering\s*)?(\\includegraphics(?:\[[^\]]*\])?\{[^}]+\})\s*(?:\\caption\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}\s*)?\\end\{figure\*?\}/g,
    (_full, picture, caption) => {
      const c = String(caption ?? '').trim()
      // A lone label such as (S) is printed inside the chemical drawing itself.
      if (!c || /^\(\s*[A-Z]\s*\)$/.test(c)) return picture
      return `${picture}\n${c}`
    },
  )
}

/** Letters and digits of a choice, so "(2n, 2n+1/2)" still matches the scan's "2n, 2n+1/2". */
function choiceKey(text) {
  return bookletKey(text).replace(/[()[\]]/g, '')
}

/** Answer choices such as "A and B only" mean the A–E lines in the stem are statements, not choices. */
function optionsAreStatementChoices(options) {
  const joined = (Array.isArray(options) ? options : []).map((o) => String(o ?? '')).join('\n')
  return /\bonly\b/i.test(joined) && /\b[A-E]\b/.test(joined)
}

const PRINTED_CHOICE_LINE =
  /^\s*(?:\\item\s*\[\s*\(?\s*([A-D])\s*\.?\s*\]|\(\s*([A-D])\s*\)|([A-D])\s*[.)])\s+(\S.*)$/

/**
 * A printed choice left under the question. When the option box already has that choice,
 * the extra line is removed (2019 P2 maths Q5). When the box holds the solution working
 * instead, the printed choice is put back from that line (2019 P1 maths Q2).
 */
function withMisplacedPrintedChoice(q, ocr) {
  const options = Array.isArray(q?.options) ? q.options.map((o) => String(o ?? '')) : []
  if (options.length !== 4 || options.some((o) => !o.trim()) || optionsAreStatementChoices(options)) return q
  const lines = String(q?.text ?? '').split('\n')
  let end = lines.length
  while (end > 1 && !lines[end - 1].trim()) end -= 1
  const match = end > 1 ? lines[end - 1].match(PRINTED_CHOICE_LINE) : null
  if (!match) return q
  const label = match[1] || match[2] || match[3]
  const index = label.charCodeAt(0) - 65
  const body = match[4].trim()
  const bodyKey = choiceKey(body)
  const optKey = choiceKey(options[index])
  if (bodyKey.length < 8 || !optKey) return q
  const sameChoice = optKey === bodyKey || optKey.includes(bodyKey) || bodyKey.includes(optKey)
  const boxHoldsWorking = /\\Rightarrow|⇒/.test(options[index]) || optKey.length > bodyKey.length * 2
  if (!sameChoice && !boxHoldsWorking) return q
  if (!sameChoice) {
    const scan = choiceKey(ocr)
    if (scan && !scan.includes(bodyKey.slice(0, Math.min(16, bodyKey.length)))) return q
    options[index] = body
  }
  const kept = lines.slice(0, end - 1).join('\n').replace(/\n{3,}/g, '\n\n').trim()
  if (!kept) return q
  return { ...q, text: kept, options }
}

/**
 * Five statements printed A–D, D, while the choices name E (Allen booklet, 23 Jan 2026 Shift 1 Q55).
 * The fifth statement is E; the statement text itself stays.
 */
function withRepeatedStatementLetter(text, options) {
  const src = String(text ?? '')
  const choices = (Array.isArray(options) ? options : []).map((o) => String(o ?? '')).join(' ')
  if (!/\bE\b/.test(choices)) return src
  if (/(?:^|\n)\s*\(?E\)?[.)]\s+\S/.test(src)) return src
  const labels = [...src.matchAll(/(?:^|\n)\s*\(?([A-E])\)?[.)]\s+\S/g)].map((m) => m[1])
  if (labels.join('') !== 'ABCDD') return src
  let seenD = 0
  return src.replace(/(^|\n)([ \t]*)(\(?)D(\)?)([.)])(?=\s+\S)/g, (full, br, sp, open, close, punct) => {
    seenD += 1
    if (seenD < 2) return full
    return `${br}${sp}${open}E${close}${punct}`
  })
}

/** A closed option followed by one spare "$" still shows TeX on the card (23 Jan 2026 Shift 2 Q28). */
function withoutLoneOptionDollar(option) {
  const s = String(option ?? '')
  const trimmed = s.trim()
  if (!/^\$[^$\n]+\$\s+\$$/.test(trimmed)) return s
  return trimmed.replace(/\s+\$$/, '')
}

/** Remove an immediately repeated labelled statement ("E. …" twice). */
function withoutRepeatedStatements(text) {
  const lines = String(text ?? '').split('\n')
  const out = []
  let previous = ''
  let changed = false
  for (const line of lines) {
    const t = line.trim()
    if (t && t.length >= 20 && /^(?:[A-E][.)]|\([A-E]\))\s+/.test(t) && t === previous) {
      changed = true
      continue
    }
    if (t) previous = t
    out.push(line)
  }
  return changed ? out.join('\n') : text
}

function normalizeMatchingSeparators(option) {
  const s = String(option ?? '')
  const pair = /\(?[P-T]\)?\s*(?:→|->|\\rightarrow|\\to|[-–])\s*\(?[1-5P-T]\)?/
  const all = new RegExp(pair.source, 'g')
  if ((s.match(all) || []).length < 3) return s
  return s.replace(/([1-5P-T]\)?)\s*:\s*(?=\(?[P-T]\)?\s*(?:→|->|\\rightarrow|\\to|[-–]))/g, '$1; ')
}

/**
 * @param {any} q
 * @param {string} [ocr]
 * @returns {any}
 */
export function cleanOfficialPyqKnownLeftovers(q, ocr = '') {
  if (officialPyqCleanupProtected(q)) return q
  let next = restoreBookletCardFromScan(q, ocr)
  const set = (key, value) => {
    if (value !== next[key]) next = { ...next, [key]: value }
  }
  if (typeof q.text === 'string' && q.text) {
    let text = stemWithoutPrintedNumber(next, ocr) || next.text
    text = stemWithoutOwnOptionLines({ ...next, text }) || text
    text = withoutTrailingDuplicateOptions({ ...next, text })
    text = stemWithoutScanPlaceholders(text) || text
    text = withoutPublisherLines(text)
    // A lone "NTA" under the question is the start of the printed key line, not the question
    // (JEE Main 23 Jan 2026 Shift 1 Q74).
    text = text.replace(/\n[ \t]*NTA[ \t]*$/i, '').trimEnd() || text
    if (text.includes('/original/crops/')) text = withoutRepeatedPictures(text)
    text = withoutBookletAdvertisements(text, ocr) || text
    if (Array.isArray(next.options) && next.options.length >= 2 && next.options.every((o) => String(o ?? '').trim())) {
      text = text.replace(/\n[ \t]*(?:\*\*)?Options?(?:\*\*)?[ \t]*:?[ \t]*$/i, '').trimEnd() || text
    }
    text = text.replace(/\\item\s*\[\s*\(?\s*([A-E])\s*[.):]?\s*\)?\s*\]/gi, '\n($1) ')
    text = withoutRepeatedStatements(text)
    text = plainPercentOutsideMath(text)
    text = withSpaceAfterComma(text) || text
    text = withGluedWordsSplit(text, ocr) || text
    set('text', text)
  }
  for (const key of ['passageText', 'solution', 'solutionInstitute']) {
    if (typeof next[key] === 'string' && next[key]) {
      let value = key === 'solutionInstitute' ? next[key] : withoutPublisherLines(next[key])
      if (key === 'solution' || key === 'solutionInstitute') value = withoutPrintedAnswerHeaders(value)
      // Allen prints this under a solution when the calculated value is not one of the choices.
      if (key === 'solution' || key === 'solutionInstitute') {
        value = value.replace(/(?:^|\n)[ \t]*No options matching[ \t]*(?=\n|$)/gi, '\n').replace(/\n{3,}/g, '\n\n').trim() || value
      }
      value = withoutBookletAdvertisements(value, ocr)
      value = withoutFigureWrappers(value)
      value = withBrokenStructureJoins(value)
      value = withoutRepeatedPicture(value, value.includes('mathpix') && value.includes('/original/crops/') && bookletScanIsOneFile(ocr, value))
      if (key === 'solution' || key === 'solutionInstitute') value = withoutRepeatedPictureCaption(value)
      set(key, value)
    }
  }
  next = withMissingSolutionMatrixRow(next)
  if (Array.isArray(next.options)) {
    const split = splitLabelledOptions(next) || gluedOptionsSplit(next)
    if (split) set('options', split)
    const options = next.options.map((o) => {
      if (typeof o !== 'string' || !o) return o
      let out = withoutPublisherLines(o)
      out = withoutBookletAdvertisements(out, ocr) || out
      out = plainPercentOutsideMath(out)
      out = normalizeMatchingSeparators(out)
      // "B, C only" then a lone "NTA" / "Ans." line is the answer header, not the choice.
      out = out.replace(/\s+(?:NTA|Allen)\s*(?:Ans(?:wer)?\.?)?\s*$/i, '').replace(/\s+Ans(?:wer)?\.?\s*$/i, '')
      out = withoutLoneOptionDollar(out)
      return out
    })
    if (options.some((o, i) => o !== next.options[i])) set('options', options)
  }
  next = withMisplacedPrintedChoice(next, ocr)
  if (typeof next.text === 'string' && next.text) {
    const relabelled = withRepeatedStatementLetter(next.text, next.options)
    if (relabelled !== next.text) next = { ...next, text: relabelled }
  }
  return next
}

const MATRIX_BLOCK_RE = /\\begin\{(array|bmatrix|pmatrix)\}(?:\{[^}]*\})?[\s\S]*?\\end\{\1\}/g

/** @param {string} block */
function matrixRows(block) {
  const body = String(block ?? '')
    .replace(/^\\begin\{(?:array|bmatrix|pmatrix)\}(?:\{[^}]*\})?/, '')
    .replace(/\\end\{(?:array|bmatrix|pmatrix)\}$/, '')
  return body.split(/\\\\/).map((row) => row.replace(/\s+/g, ' ').trim())
}

/**
 * Mathpix can drop the last entry of a solution column and leave "4 \\ 0 \\" .
 * Put that entry back only when the question itself prints the same column with one more row.
 * @param {any} q
 */
function withMissingSolutionMatrixRow(q) {
  const stemBlocks = [...String(q?.text ?? '').matchAll(MATRIX_BLOCK_RE)].map((m) => m[0])
  if (!stemBlocks.length) return q
  const restore = (text) =>
    String(text ?? '').replace(MATRIX_BLOCK_RE, (block) => {
      const rows = matrixRows(block)
      if (rows.length < 2 || rows[rows.length - 1] !== '') return block
      const kept = rows.slice(0, -1)
      if (!kept.length || kept.some((row) => !row)) return block
      const matches = stemBlocks.filter((stemBlock) => {
        const stemRows = matrixRows(stemBlock).filter(Boolean)
        return stemRows.length === kept.length + 1 && kept.every((row, i) => row === stemRows[i])
      })
      if (matches.length !== 1) return block
      const last = matrixRows(matches[0]).filter(Boolean).at(-1)
      if (!last) return block
      return block.replace(/\\\\\s*\\end\{(array|bmatrix|pmatrix)\}$/, `\\\\ ${last} \\end{$1}`)
    })
  let next = q
  for (const key of ['solution', 'solutionInstitute']) {
    if (typeof next?.[key] !== 'string' || !next[key].includes('\\begin{')) continue
    const fixed = restore(next[key])
    if (fixed !== next[key]) next = { ...next, [key]: fixed }
  }
  return next
}

/**
 * A later automatic save must not put duplicate options back into a card that was already clean.
 * @param {any[]} previous
 * @param {any[]} incoming
 */
export function keepDuplicateOptionsRemoved(previous, incoming) {
  if (!Array.isArray(previous) || !Array.isArray(incoming)) return incoming
  const byId = new Map(previous.filter((q) => q?.id).map((q) => [String(q.id), q]))
  let changed = false
  const out = incoming.map((q, i) => {
    if (!q || officialPyqCleanupProtected(q) || typeof q.text !== 'string') return q
    const before = q.id ? byId.get(String(q.id)) : previous[i]
    if (!before || before.text === q.text || typeof before.text !== 'string') return q
    let text = withoutTrailingDuplicateOptions(q)
    if (text === q.text && /Options?[ \t*:]*$/i.test(q.text)) {
      text = q.text.replace(/\n[ \t]*(?:\*\*)?Options?(?:\*\*)?[ \t]*:?[ \t]*$/i, '').trimEnd()
    }
    if (text === q.text) return q
    // Only preserve a clean version of the same question.
    if (before.text.trim() !== text.trim()) return q
    changed = true
    return { ...q, text }
  })
  return changed ? out : incoming
}

const SAVED_BLANK_RE = /\$\\_\\_\\_\\_\$|\$____\$|(?:\\_){3,}|_{3,}/g
const SCAN_BLANK = String.raw`$\_\_\_\_$`

function plainWords(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/**
 * Keep words and answer blanks already restored from the scan when a later automatic
 * save writes an older, incomplete copy of the same question.
 * @param {any[]} previous
 * @param {any[]} incoming
 * @param {() => string} getOcr
 */
export function keepPrintedTextOnSave(previous, incoming, getOcr) {
  if (!Array.isArray(previous) || !Array.isArray(incoming)) return incoming
  const byId = new Map(previous.filter((q) => q?.id).map((q) => [String(q.id), q]))
  let ocr = null
  let ocrWords = ''
  const scan = () => {
    if (ocr === null) {
      ocr = String(getOcr() || '')
      ocrWords = ` ${plainWords(ocr)} `
    }
    return ocr
  }
  let changed = false
  const out = incoming.map((q, index) => {
    if (!q || officialPyqCleanupProtected(q) || typeof q.text !== 'string' || !q.text.trim()) return q
    let before = q.id ? byId.get(String(q.id)) : null
    if (!q.id && previous.length === incoming.length) {
      const candidate = previous[index]
      if (
        candidate &&
        !candidate.id &&
        candidate.questionNumber === q.questionNumber &&
        candidate.subject === q.subject
      ) {
        before = candidate
      }
    }
    if (!before || typeof before.text !== 'string' || before.text === q.text) return q

    let restore = false
    if (before.text.includes(String.raw`\_\_\_`) && q.text.length < before.text.length) {
      const a = before.text.match(SAVED_BLANK_RE) || []
      const b = q.text.match(SAVED_BLANK_RE) || []
      const escaped = (token) => token === SCAN_BLANK || /^(?:\\_){3,}$/.test(token)
      if (
        a.length &&
        a.length === b.length &&
        before.text.replace(SAVED_BLANK_RE, '____') === q.text.replace(SAVED_BLANK_RE, '____') &&
        a.every((token, i) => token === b[i] || (escaped(token) && scan().includes(token)))
      ) {
        restore = true
      }
    }

    if (!restore && q.text.length < before.text.length) {
      const a = before.text.trim().split(/\s+/)
      const b = q.text.trim().split(/\s+/)
      let start = 0
      while (start < b.length && a[start] === b[start]) start += 1
      let end = 0
      while (end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1
      const removed = a.slice(start, a.length - end)
      if (
        start >= 2 &&
        start + end === b.length &&
        removed.length >= 2 &&
        removed.length <= 30 &&
        removed.every((word) => /^[A-Za-z0-9][A-Za-z0-9,.;:!?()\-]*$/.test(word)) &&
        removed.filter((word) => /^[A-Za-z]{2,}/.test(word)).length >= 2 &&
        !/\b(?:sol|solution|answer|ans|options|fiitjee|allen|section)\b/i.test(removed.join(' '))
      ) {
        const left = a.slice(Math.max(0, start - 3), start).join(' ')
        const right = a.slice(a.length - end, a.length - end + 2).join(' ')
        const phrase = plainWords(`${left} ${removed.join(' ')} ${right}`)
        scan()
        if (phrase && ocrWords.includes(` ${phrase} `)) restore = true
      }
    }
    if (!restore) return q
    changed = true
    return { ...q, text: before.text }
  })
  return changed ? out : incoming
}

/** True when an incoming field is the saved printed-structure field written back as SMILES. */
function sameExceptPrintedStructures(before, incoming) {
  if (!/<smiles>/i.test(incoming) || !before.includes('/api/official-pyq/original/crops/')) return false
  const token = '\u0000'
  const a = before.replace(/\\includegraphics\{\/api\/official-pyq\/original\/crops\/[^}]+\}/g, token)
  const b = incoming.replace(/<smiles>[\s\S]*?<\/smiles>(?:\s*<smiles>[\s\S]*?<\/smiles>)*/gi, token)
  return a.trim() === b.trim()
}

/**
 * Later automatic saves must not bring back advertisements or drop restored opening quantities.
 * @param {any[]} previous @param {any[]} incoming @param {() => string} getOcr
 */
export function keepBookletCleanupOnSave(previous, incoming, getOcr) {
  if (!Array.isArray(previous) || !Array.isArray(incoming)) return incoming
  const byId = new Map(previous.filter((q) => q?.id).map((q) => [String(q.id), q]))
  let ocr = null
  const scan = () => {
    if (ocr === null) ocr = String(getOcr() || '')
    return ocr
  }
  let changed = false
  const out = incoming.map((q) => {
    if (!q || officialPyqCleanupProtected(q) || !q.id) return q
    const before = byId.get(String(q.id))
    if (!before || before === q) return q
    let next = q
    for (const key of ['text', 'passageText', 'solution', 'solutionInstitute']) {
      if (typeof q[key] !== 'string' || !q[key] || q[key] === before[key]) continue
      const cleaned = withoutBookletAdvertisements(q[key], scan())
      if (cleaned !== q[key] && cleaned) next = { ...next, [key]: cleaned }
    }
    // An older copy of the same card must not replace printed structures with scan codes.
    for (const key of ['text', 'solution', 'solutionInstitute']) {
      if (typeof next[key] === 'string' && typeof before[key] === 'string' && next[key] !== before[key]) {
        if (sameExceptPrintedStructures(before[key], next[key])) next = { ...next, [key]: before[key] }
      }
    }
    if (Array.isArray(next.options) && Array.isArray(before.options) && next.options.length === before.options.length) {
      const options = next.options.map((o, i) =>
        typeof o === 'string' && typeof before.options[i] === 'string' && sameExceptPrintedStructures(before.options[i], o)
          ? before.options[i]
          : o,
      )
      if (options.some((o, i) => o !== next.options[i])) next = { ...next, options }
    }
    if (typeof next.text === 'string' && typeof before.text === 'string' && next.text !== before.text) {
      const lead = before.text.match(/^(\d+(?:\.\d+)?)\s+([\s\S]+)$/)
      if (lead && lead[2].trim() === next.text.trim()) {
        const restored = restoreBookletCardFromScan(next, scan())
        if (restored.text !== next.text) next = { ...next, text: restored.text }
      }
    }
    if (next !== q) changed = true
    return next
  })
  return changed ? out : incoming
}

/** @param {any[]} questions @param {string} [ocr] */
export function cleanOfficialPyqQuestionList(questions, ocr = '') {
  if (!Array.isArray(questions)) return questions
  let changed = false
  const out = questions.map((q) => {
    const next = cleanOfficialPyqKnownLeftovers(q, ocr)
    if (next !== q) changed = true
    return next
  })
  return changed ? out : questions
}

/** @param {any} q @param {string} [ocr] */
export function officialPyqKnownLeftoverReason(q, ocr = '') {
  if (!q || officialPyqCleanupProtected(q)) return ''
  const next = cleanOfficialPyqKnownLeftovers(q, ocr)
  if (next === q) return ''
  if (next.text !== q.text && /^\s*Match\b/i.test(String(q.text ?? '')) && bookletMatchListFix(q, ocr)) {
    return 'The List-I / List-II rows on this card are incomplete or out of shape; they are put back from the scan'
  }
  if (next.text !== q.text && stemWithoutPrintedNumber(q, ocr)) {
    return 'The card text starts with its printed question number'
  }
  return 'The card still has extra printed text, glued words, or repeated or uneven options; it is cleaned automatically'
}
