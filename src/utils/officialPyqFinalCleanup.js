/**
 * Unambiguous cleanup shared by the first save of an upload and every later repair.
 * Removes only text proved to be extra; never invents question content.
 */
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
  /^\s*(?:\\item\s*\[\s*\(?\s*([A-D])\s*\.?\s*\)?\s*\]|\(\s*([A-D])\s*\)|\[\s*([A-D])\s*\])\s*(.+?)\s*$/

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
    const index = (m[1] || m[2] || m[3]).charCodeAt(0) - 65
    if (index >= previous) break
    const body = equivalent(m[4])
    if (!body || body !== equivalent(options[index])) break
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

function withoutPublisherLines(text) {
  const s = String(text ?? '')
  if (!/FIITJEE|ALLEN|Aakash|Resonance|JEE/i.test(s)) return s
  const lines = s.split('\n')
  const kept = lines.filter((line) => !PUBLISHER_LINE.test(line))
  if (kept.length === lines.length) return s
  const out = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  return out || s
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
  let next = q
  const set = (key, value) => {
    if (value !== next[key]) next = { ...next, [key]: value }
  }
  if (typeof q.text === 'string' && q.text) {
    let text = stemWithoutPrintedNumber(next, ocr) || next.text
    text = stemWithoutOwnOptionLines({ ...next, text }) || text
    text = withoutTrailingDuplicateOptions({ ...next, text })
    text = stemWithoutScanPlaceholders(text) || text
    text = withoutPublisherLines(text)
    text = withSpaceAfterComma(text) || text
    text = withGluedWordsSplit(text, ocr) || text
    set('text', text)
  }
  for (const key of ['passageText', 'solution']) {
    if (typeof next[key] === 'string' && next[key]) set(key, withoutPublisherLines(next[key]))
  }
  if (Array.isArray(next.options)) {
    const split = splitLabelledOptions(next) || gluedOptionsSplit(next)
    if (split) set('options', split)
    const options = next.options.map((o) => {
      if (typeof o !== 'string' || !o) return o
      let out = withoutPublisherLines(o)
      out = normalizeMatchingSeparators(out)
      return out
    })
    if (options.some((o, i) => o !== next.options[i])) set('options', options)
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
    const text = withoutTrailingDuplicateOptions(q)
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
  if (next.text !== q.text && stemWithoutPrintedNumber(q, ocr)) {
    return 'The card text starts with its printed question number'
  }
  return 'The card still has extra printed text, glued words, or repeated or uneven options; it is cleaned automatically'
}
