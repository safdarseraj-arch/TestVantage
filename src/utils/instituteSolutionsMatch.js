/**
 * Which official card each institute entry belongs to. Institutes often number their copy in
 * their own way (1–54 straight through, Chemistry first, another set's order), so an entry that
 * repeats its question is matched by wording and numbers, one entry per card; the printed number
 * only adds a small bonus. An entry without question text (answer key only) is matched by number,
 * and only while the numbers agree with the wording matches. A match not clearly better than the
 * next candidate is reported as unsure — unless the printed number also points at the same card,
 * in which case it is applied so an institute upload keeps the maximum solutions. No Gemini.
 */
import { endSectionEntriesForCards } from './printedEndSolutions.js'

const SURE_SCORE = 0.5
const MIN_SCORE = 0.3
const SURE_MARGIN = 0.1
const NUMBER_BONUS = 0.03
const SUBJECT_PENALTY = 0.3
const TYPE_PENALTY = 0.15
/** Share of wording matches whose printed number points at the same card, for numbers to be trusted. */
const NUMBER_TRUST = 0.8

const OPTION_SURE = 0.6
const OPTION_MARGIN = 0.15

const STOP_WORDS = new Set(
  (
    'the and for with that are from its this these those which what when where then than there their ' +
    'into onto has have had been being was were will would can could shall should may might also such ' +
    'following given find value correct statement statements option options choose each any all not ' +
    'frac left right mathrm mathbf mathit text textbf textit operatorname times cdot quad qquad prime ' +
    'circ displaystyle limits array begin end item hline'
  ).split(' '),
)
const FORMAT_RE = /\\(?:mathrm|mathbf|mathit|mathsf|mathbb|mathcal|text|textbf|textit|textrm|operatorname|boldsymbol)\s*\{([^{}]*)\}/g
const PICTURE_RE = /\\includegraphics(?:\[[^\]]*\])?\{[^}]*\}|!\[[^\]]*\]\([^)]*\)|https?:\/\/\S+/g
const OPTION_LABEL_RE = /(^|\s)\(\s*(?:[A-Da-d]|[1-4])\s*\)/g
const MATH_RE = /\$\$?([^$]+)\$\$?|\\\(([\s\S]*?)\\\)|\\\[([\s\S]*?)\\\]/g
const LETTERS = 'ABCDEFGH'

function subjectName(raw) {
  const s = String(raw ?? '').toLowerCase()
  if (/^math/.test(s)) return 'mathematics'
  return ['physics', 'chemistry', 'biology'].includes(s) ? s : ''
}

function unwrap(text) {
  let s = String(text ?? '')
    .replace(PICTURE_RE, ' ')
    .replace(/\\(?:begin|end)\{[^}]*\}|\\item\b(?:\s*\[[^\]]*\])?/g, ' ')
  for (let k = 0; k < 3; k += 1) s = s.replace(FORMAT_RE, '$1')
  return s
}

/**
 * Words (stop words and LaTeX layout left out), numbers, chemical formulae as Mathpix spells them
 * in either PDF ("\mathrm{Al}_{2} \mathrm{O}_{3}" and "Al_2O_3" are both "al2o3"), and each maths
 * expression without its spacing — a maths question may have hardly any words.
 * @param {unknown} text
 */
export function matchTokensOf(text) {
  const s = unwrap(text)
  /** @type {Set<string>} */
  const words = new Set()
  for (const m of s.matchAll(MATH_RE)) {
    const compact = String(m[1] ?? m[2] ?? m[3] ?? '').replace(/\\[,;:! ]|[\s{}_~]/g, '')
    for (const f of compact.match(/(?:[A-Z][a-z]?\d*){2,}/g) || []) words.add(`=${f.toLowerCase()}`)
    if (compact.length >= 3 && /[a-z]/i.test(compact) && /[=+\-*/^()<>]/.test(compact)) words.add(`~${compact.toLowerCase()}`)
  }
  const plain = s
    .replace(OPTION_LABEL_RE, ' ')
    .replace(/\\([a-zA-Z]+)/g, ' $1 ')
    .replace(/(\d),(?=\d{3}\b)/g, '$1')
  for (const w of plain.toLowerCase().match(/[a-z]{3,}/g) || []) if (!STOP_WORDS.has(w)) words.add(w)
  const numbers = new Set((plain.match(/\d+(?:\.\d+)?/g) || []).map((n) => String(Number(n))))
  return { words, numbers }
}

/** @param {{ words: Set<string>, numbers: Set<string> }} t */
function hasQuestionText(t) {
  return t.words.size >= 4 || (t.words.size >= 2 && t.numbers.size >= 2)
}

/** @param {Set<string>} a @param {Set<string>} b */
function dice(a, b) {
  if (!a.size && !b.size) return null
  let both = 0
  for (const x of a) if (b.has(x)) both += 1
  return (2 * both) / (a.size + b.size)
}

/** How alike two questions read, 0…1: wording and numbers weigh the same. */
function textScore(a, b) {
  const w = dice(a.words, b.words) ?? 0
  const n = dice(a.numbers, b.numbers)
  if (n == null) return w
  if (!a.numbers.size || !b.numbers.size) return w * 0.85
  return 0.5 * w + 0.5 * n
}

function cardText(q) {
  return [
    q?.text ?? q?.stem,
    ...(Array.isArray(q?.options) ? q.options : []),
    ...(Array.isArray(q?.matrixRows) ? q.matrixRows : []),
    ...(Array.isArray(q?.matrixCols) ? q.matrixCols : []),
  ]
    .map((part) => String(part ?? ''))
    .join('\n')
}

/** 'choice' for option letters, 'number' for a value, '' when unknown ("3" may name option 3). @param {unknown} answer */
function answerKind(answer) {
  const a = String(answer ?? '').trim()
  if (!a || /^[1-4]$/.test(a) || a === 'Bonus') return ''
  return /^[A-H](?:, [A-H])*$/.test(a) ? 'choice' : 'number'
}

function cardKind(q) {
  const filled = (Array.isArray(q?.options) ? q.options : []).filter((o) => String(o ?? '').trim()).length
  if (Array.isArray(q?.matrixRows) && q.matrixRows.length) return ''
  return filled >= 2 ? 'choice' : 'number'
}

/** "Chemistry Q.12" for a subject entry, "Q.12" for a numbered one. @param {string} key */
export function instituteEntryLabel(key) {
  const at = String(key).lastIndexOf(':')
  const head = String(key).slice(0, at)
  const n = String(key).slice(at + 1)
  return head && !head.startsWith('#') ? `${head[0].toUpperCase()}${head.slice(1)} Q.${n}` : `Q.${n}`
}

/**
 * @typedef {{ answer: string, solution: string, question: string }} InstituteEntry
 * @typedef {{ key: string, label: string, entry: InstituteEntry, how: 'content' | 'number', score?: number }} InstituteMatch
 */

/**
 * One institute entry per card (cards with a printed number filled in).
 * @param {any[]} cards
 * @param {{ entries: Map<string, InstituteEntry>, subjects: string[] }} read
 * @param {{ skip?: (q: any) => boolean }} [opts] cards that take nothing (placeholders, empty cards)
 * @returns {{
 *   matches: Array<InstituteMatch | null>,
 *   unsure: Array<{ card: number, key: string, label: string, entry: InstituteEntry, score: number }>,
 *   unmatched: string[],
 *   byContent: number,
 *   byNumber: number,
 *   numbersAgree: boolean,
 * }}
 */
export function matchInstituteEntries(cards, read, opts = {}) {
  const list = Array.isArray(cards) ? cards : []
  const skip = (q) => !q || typeof q !== 'object' || Boolean(opts.skip?.(q))
  const entries = [...(read?.entries ?? new Map())].map(([key, entry]) => {
    const head = key.slice(0, key.lastIndexOf(':'))
    return {
      key,
      entry,
      label: instituteEntryLabel(key),
      subject: head.startsWith('#') ? '' : subjectName(head),
      tokens: matchTokensOf(entry.question),
      kind: answerKind(entry.answer),
    }
  })

  const byNumberFound = endSectionEntriesForCards(list, read)
  /** @type {Map<string, number>} */
  const numberCardOf = new Map()
  byNumberFound.forEach((found, i) => {
    if (!found || skip(list[i])) return
    for (const k of found.keys) if (!numberCardOf.has(k)) numberCardOf.set(k, i)
  })

  const candidates = list.map((q, i) =>
    skip(q) ? null : { i, tokens: matchTokensOf(cardText(q)), subject: subjectName(q.subject), kind: cardKind(q) },
  )
  const textual = entries.filter((e) => hasQuestionText(e.tokens))
  const scores = textual.map((e) =>
    candidates.map((c) => {
      if (!c) return -1
      let s = textScore(e.tokens, c.tokens)
      if (e.subject && c.subject && e.subject !== c.subject) s -= SUBJECT_PENALTY
      if (e.kind && c.kind && e.kind !== c.kind) s -= TYPE_PENALTY
      if (numberCardOf.get(e.key) === c.i) s += NUMBER_BONUS
      return s
    }),
  )

  /** @type {Array<{ a: number, b: number, s: number }>} */
  const pairs = []
  scores.forEach((row, a) => row.forEach((s, b) => s >= MIN_SCORE && pairs.push({ a, b, s })))
  pairs.sort((x, y) => y.s - x.s || x.a - y.a || x.b - y.b)
  const cardOf = textual.map(() => -1)
  const entryOf = list.map(() => -1)
  for (const p of pairs) {
    if (cardOf[p.a] >= 0 || entryOf[p.b] >= 0) continue
    cardOf[p.a] = p.b
    entryOf[p.b] = p.a
  }
  const own = (a) => (cardOf[a] >= 0 ? scores[a][cardOf[a]] : -1)
  // A near-tied rival counts unless it is clearly explained by its own match.
  const sure = (a, b) => {
    const s = scores[a][b]
    if (s < SURE_SCORE) return false
    for (let c = 0; c < list.length; c += 1) {
      if (c === b || scores[a][c] < 0) continue
      const holder = entryOf[c]
      if (holder >= 0 && scores[holder][c] >= scores[a][c] + SURE_MARGIN) continue
      if (scores[a][c] > s - SURE_MARGIN) return false
    }
    for (let e = 0; e < textual.length; e += 1) {
      if (e === a) continue
      if (cardOf[e] >= 0 && own(e) >= scores[e][b] + SURE_MARGIN) continue
      if (scores[e][b] > s - SURE_MARGIN) return false
    }
    return true
  }

  /** @type {Array<InstituteMatch | null>} */
  const matches = list.map(() => null)
  /** @type {Array<{ card: number, key: string, label: string, entry: InstituteEntry, score: number }>} */
  const unsure = []
  const used = new Set()
  let agree = 0
  textual.forEach((e, a) => {
    const b = cardOf[a]
    if (b < 0) return
    const score = Number(scores[a][b].toFixed(3))
    const numberAgrees = numberCardOf.get(e.key) === b
    // Wording alone is fuzzy, but the printed number points here → keep the institute solution.
    if (!sure(a, b) && !numberAgrees) {
      unsure.push({ card: b, key: e.key, label: e.label, entry: e.entry, score })
      return
    }
    matches[b] = {
      key: e.key,
      label: e.label,
      entry: e.entry,
      how: sure(a, b) ? 'content' : 'content+number',
      score,
    }
    used.add(e.key)
    if (numberAgrees) agree += 1
  })
  const byContent = matches.filter(Boolean).length
  const numbersAgree = byContent < 3 || agree / byContent >= NUMBER_TRUST

  const textKeys = new Set(textual.map((e) => e.key))
  const unsureCards = new Set(unsure.map((u) => u.card))
  let byNumber = 0
  if (numbersAgree) {
    byNumberFound.forEach((found, i) => {
      if (!found || matches[i] || skip(list[i])) return
      // Unsure wording that is the same entry the numbers pick → apply it (max institute sols).
      if (unsureCards.has(i)) {
        const guess = unsure.find((u) => u.card === i)
        if (!guess || !found.keys.includes(guess.key)) return
        matches[i] = {
          key: guess.key,
          label: guess.label,
          entry: guess.entry,
          how: 'number',
          score: guess.score,
        }
        used.add(guess.key)
        byNumber += 1
        return
      }
      if (found.keys.some((k) => textKeys.has(k) || used.has(k))) return
      found.keys.forEach((k) => used.add(k))
      matches[i] = { key: found.keys[0], label: instituteEntryLabel(found.keys[0]), entry: found, how: 'number' }
      byNumber += 1
    })
  }
  // Drop unsure rows that were promoted to matches above.
  for (let i = unsure.length - 1; i >= 0; i -= 1) {
    if (matches[unsure[i].card]) unsure.splice(i, 1)
  }
  const unsureKeys = new Set(unsure.map((u) => u.key))
  const unmatched = entries.filter((e) => !used.has(e.key) && !unsureKeys.has(e.key)).map((e) => e.label)
  return { matches, unsure, unmatched, byContent, byNumber, numbersAgree }
}

/**
 * The options printed in the institute's copy of a question ("(A) … (B) …", "(1) … (4)" or a
 * \begin{enumerate} list), or null.
 * @param {unknown} question
 * @returns {string[] | null}
 */
/**
 * Mathpix sometimes parks (D) after \\end{itemize} while (A)–(C) stay inside
 * (2021 P1 Math Q11). Fill empty letter slots from that trailing run.
 * @param {string} text
 * @param {string[]} out length-4 option slots
 */
function mergeTrailingLetterOptions(text, out) {
  const next = out.slice()
  const endAt = text.search(/\\end\{(?:enumerate|itemize)\}/i)
  if (endAt < 0) return next
  let rest = text.slice(endAt).replace(/^(?:\s*\\end\{(?:enumerate|itemize)\})+/i, '')
  // Stop before Sol. / Ans. so solution text never becomes option D.
  const solAt = rest.search(/(?:^|\n)\s*(?:\\item\s*\[\s*)?(?:Sol\.|Ans\.|Answer\b)/i)
  if (solAt >= 0) rest = rest.slice(0, solAt)
  for (const m of rest.matchAll(/(?:^|[\s$}])\(\s*([A-Da-d])\s*\)[ \t]*/g)) {
    const idx = m[1].toUpperCase().charCodeAt(0) - 65
    if (idx < 0 || idx > 3 || String(next[idx] ?? '').trim()) continue
    const from = /** @type {number} */ (m.index) + m[0].length
    const rel = rest.slice(from)
    const stop = rel.search(/(?:^|[\s])\(\s*[A-Da-d]\s*\)|\\begin\{|\\item\s*\[/i)
    const body = rel
      .slice(0, stop >= 0 ? stop : undefined)
      .replace(/\\end\{(?:itemize|enumerate)\}\s*$/i, '')
      .trim()
    if (body) next[idx] = body
  }
  return next
}

/**
 * The last complete (A)–(D) run printed at line starts ("\item[(A)] …" or "(A) …"), or null.
 * A match-list question prints its List-II as "(1)"–"(5)" items or table cells before the
 * options (2024 P1 Math Q16/Q17, Physics Q15); those must not be read as the options.
 * Null when a line-start "(1)"–"(4)" run follows, so statements (A)–(D) with
 * "(1) A and B only" choices keep their digit options.
 * `start` is where the (A) line begins.
 * @param {unknown} question
 * @returns {{ start: number, options: string[] } | null}
 */
export function lineLabelledLetterOptions(question) {
  const text = String(question ?? '')
  const labelRe = /(?:^|\n)[ \t]*(?:\\item\s*\[\s*)?\(\s*([A-Da-d])\s*\)(?:\s*\])?[ \t]*/g
  const labels = [...text.matchAll(labelRe)]
  let start = -1
  for (let i = labels.length - 4; i >= 0; i -= 1) {
    if (labels.slice(i, i + 4).every((m, k) => m[1].toUpperCase() === 'ABCD'[k])) {
      start = i
      break
    }
  }
  if (start < 0) return null
  const run = labels.slice(start, start + 4)
  const lastAt = /** @type {number} */ (run[3].index) + run[3][0].length
  const after = text.slice(lastAt)
  if (/(?:^|\n)[ \t]*(?:\\item\s*\[\s*)?\(\s*[1-4]\s*\)/.test(after.replace(/^[^\n]*/, ''))) return null
  const out = run.map((m, k) => {
    const from = /** @type {number} */ (m.index) + m[0].length
    let body = k < 3 ? text.slice(from, /** @type {number} */ (run[k + 1].index)) : text.slice(from)
    if (k === 3) {
      const stop = body.search(
        /\n\s*(?:\\item\s*\[[^\]]*\]\s*)?(?:Sol\.|Ans\.|Answer\b)|\\(?:begin|end)\{(?:itemize|enumerate)\}|\n\s*\\item\b/i,
      )
      if (stop >= 0) body = body.slice(0, stop)
    }
    return body
      .replace(/(?:\s*\\(?:end|begin)\{(?:itemize|enumerate)\})+\s*$/i, '')
      .trim()
  })
  if (!out.every(Boolean)) return null
  return { start: /** @type {number} */ (run[0].index) + (run[0][0].startsWith('\n') ? 1 : 0), options: out }
}

/**
 * JEE Main choices printed as (1)–(4) after statements or a short given list.
 * Those earlier (A)/(B) lines are part of the question, not the choices.
 * @param {string} text
 * @returns {string[] | null}
 */
function numberedChoicesAfterGivenList(text) {
  const src = String(text ?? '')
  const re = /(?:^|\n)[ \t]*(?:\\item\s*\[\s*)?\(\s*([1-4])\s*\)(?:\s*\])?[ \t]*/g
  const hits = [...src.matchAll(re)]
  /** @type {RegExpMatchArray[] | null} */
  let run = null
  for (let i = 0; i < hits.length; i += 1) {
    if (hits[i][1] !== '1') continue
    const got = [hits[i]]
    let expect = 2
    for (let j = i + 1; j < hits.length && expect <= 4; j += 1) {
      if (Number(hits[j][1]) === expect) {
        got.push(hits[j])
        expect += 1
      }
    }
    if (got.length === 4) run = got
  }
  if (!run) return null
  const start = /** @type {number} */ (run[0].index)
  const before = src.slice(0, start)
  const givenOrStatements = /(?:^|\n)[ \t]*(?:\\item\s*\[\s*)?\(?\s*[A-E]\s*[.):\]]/im.test(before)
  if (!givenOrStatements) return null
  const after = src.slice(/** @type {number} */ (run[3].index) + run[3][0].length)
  if (/(?:^|\n)[ \t]*(?:\\item\s*\[\s*)?\(\s*A\s*\)/.test(after) && /\(\s*D\s*\)/.test(after)) return null
  const options = run.map((m, k) => {
    const from = /** @type {number} */ (m.index) + m[0].length
    const to = k < 3 ? /** @type {number} */ (run[k + 1].index) : src.length
    return src
      .slice(from, to)
      .replace(/\\end\{(?:itemize|enumerate)\}[\s\S]*$/i, '')
      .replace(/\\begin\{(?:itemize|enumerate)\}[\s\S]*$/i, '')
      .trim()
  })
  return options.every(Boolean) ? options : null
}

/** `\item[(1)]` … `\item[(4)]` even when Mathpix dropped the `\begin{itemize}`. */
function looseNumberedItemOptions(text) {
  const src = String(text ?? '')
  if (/\\item\s*\[\s*\(\s*[A-D]\s*\)\s*\]/i.test(src)) return null
  const byLabel = ['', '', '', '']
  let labelled = 0
  for (const m of src.matchAll(
    /\\item\s*\[\s*\(\s*([1-4])\s*\)\s*\]\s*([\s\S]*?)(?=\\item\b|\\end\{(?:itemize|enumerate)\}|$)/g,
  )) {
    const idx = Number(m[1]) - 1
    const body = String(m[2] ?? '')
      .replace(/\\end\{(?:itemize|enumerate)\}\s*$/i, '')
      .trim()
    if (!body || byLabel[idx]) continue
    byLabel[idx] = body
    labelled += 1
  }
  return labelled === 4 && byLabel.every(Boolean) ? byLabel : null
}

export function instituteOptionsOf(question) {
  const text = String(question ?? '')
  const numbered = numberedChoicesAfterGivenList(text)
  if (numbered) return numbered
  const lettered = lineLabelledLetterOptions(text)
  if (lettered) return lettered.options
  const loose = looseNumberedItemOptions(text)
  if (loose) return loose
  const env = text.match(/\\begin\{(?:enumerate|itemize)\}([\s\S]*?)\\end\{(?:enumerate|itemize)\}/)
  if (env) {
    // Prefer labelled items "\item[(1)] …" / "\item[(A)] …" so a missing (1) still lands in the right slot.
    /** @type {(string | null)[]} */
    const byLabel = []
    let labelled = 0
    // Stop at the next \\item or \\end{itemize|enumerate} — never at \\end{array}
    // inside a matrix option (2021 P1 Math Q11 option A).
    for (const m of env[1].matchAll(
      /\\item\s*\[\s*\(\s*([A-Da-d]|[1-4])\s*\)\s*\]\s*([\s\S]*?)(?=\\item\b|\\end\{(?:itemize|enumerate)\}|$)/g,
    )) {
      const idx = /\d/.test(m[1]) ? Number(m[1]) - 1 : m[1].toUpperCase().charCodeAt(0) - 65
      if (idx < 0 || idx > 3) continue
      const body = String(m[2] ?? '')
        .replace(/\\end\{(?:itemize|enumerate)\}\s*$/i, '')
        .trim()
      // A repeated label (2021 P2 Physics Q3 prints (C) twice) goes in the next empty slot.
      let slot = idx
      if (String(byLabel[slot] ?? '').trim()) {
        slot = byLabel.findIndex((value, i) => i > idx && !String(value ?? '').trim())
        if (slot < 0) slot = [0, 1, 2, 3].find((i) => !String(byLabel[i] ?? '').trim()) ?? -1
      }
      if (slot < 0 || slot > 3) continue
      byLabel[slot] = body
      labelled += 1
    }
    if (labelled >= 2) {
      let out = [0, 1, 2, 3].map((i) => String(byLabel[i] ?? '').trim())
      out = mergeTrailingLetterOptions(text, out)
      // Keep empty slots so Ans. (2)/(3)/(4) still map to the right index when Mathpix skipped (1).
      if (out.filter(Boolean).length >= 2) return out
    }
    const items = env[1]
      .split(/\\item\b(?:\s*\[[^\]]*\])?/)
      .slice(1)
      .map((s) =>
        s
          .replace(/\\end\{(?:itemize|enumerate)\}\s*$/i, '')
          .trim(),
      )
      .filter(Boolean)
    if (items.length >= 2 && items.length <= 5) {
      const padded = [0, 1, 2, 3].map((i) => String(items[i] ?? '').trim())
      const merged = mergeTrailingLetterOptions(text, padded)
      if (merged.filter(Boolean).length > items.length) return merged
      return items
    }
  }
  /** @type {RegExpMatchArray[]} */
  let run = []
  let digits = false
  // Trailing [ \t]* only — do not let \s* eat the newline before the next "(2)" / "(B)".
  for (const m of text.matchAll(/(^|[\s$])\(\s*([A-Da-d]|[1-4])\s*\)[ \t]*/g)) {
    const isDigit = /\d/.test(m[2])
    const idx = isDigit ? Number(m[2]) - 1 : m[2].toUpperCase().charCodeAt(0) - 65
    if (idx < 0 || idx > 3) continue
    if (idx === 0) {
      // Mid-line "(A)" / "(R)" inside Assertion–Reason choice text must not smash a (1)–(4) run.
      if (digits && run.length >= 1 && !isDigit) continue
      run = [m]
      digits = isDigit
    } else if (run.length && idx === run.length && isDigit === digits) {
      run.push(m)
    }
  }
  if (run.length < 2) return null
  return run.map((m, k) => {
    const from = /** @type {number} */ (m.index) + m[0].length
    const to = k + 1 < run.length ? /** @type {number} */ (run[k + 1].index) : text.length
    return text.slice(from, to).trim()
  })
}

function optionCompact(s) {
  return unwrap(s)
    .replace(/\\\(|\\\)|\\\[|\\\]/g, '')
    .replace(/\\[,;:! ]|\\(?:left|right|quad|qquad|displaystyle)\b/g, '')
    .replace(/\\([a-zA-Z]+)/g, '$1')
    .replace(/[\s$~{}]/g, '')
    .replace(/[.;,]+$/, '')
    .toLowerCase()
}

function optionScore(a, b) {
  const x = optionCompact(a)
  const y = optionCompact(b)
  if (!x || !y) return 0
  if (x === y) return 1
  return dice(new Set(x.match(/[a-z]+|\d+(?:\.\d+)?/g) || []), new Set(y.match(/[a-z]+|\d+(?:\.\d+)?/g) || [])) ?? 0
}

/**
 * Where the institute's options sit among the card's, by option text.
 * `{ same: true }` when the order is the card's, or the copy has no options to judge;
 * `{ order }` (institute index → card index) when shuffled and every option is placed;
 * null when the options do not line up.
 * @param {unknown} question institute copy @param {unknown} cardOptions
 * @returns {{ same: true } | { order: number[] } | null}
 */
export function instituteOptionOrder(question, cardOptions) {
  const inst = instituteOptionsOf(question)
  const own = (Array.isArray(cardOptions) ? cardOptions : []).map((o) => String(o ?? ''))
  if (!inst || own.filter((o) => o.trim()).length < 2) return { same: true }
  const judged = inst.filter((o) => optionCompact(o)).length
  if (judged < 2) return { same: true }
  const s = inst.map((a) => own.map((b) => optionScore(a, b)))
  const order = inst.map((_, i) => {
    const row = s[i]
    const j = row.indexOf(Math.max(...row))
    if (row[j] < OPTION_SURE) return -1
    const rivalInRow = row.some((v, k) => k !== j && v > row[j] - OPTION_MARGIN)
    const rivalInCol = s.some((r, k) => k !== i && r[j] > row[j] - OPTION_MARGIN)
    return rivalInRow || rivalInCol ? -1 : j
  })
  const placed = order.filter((j) => j >= 0).length
  if (!order.some((j, i) => j >= 0 && j !== i)) return placed * 2 >= judged ? { same: true } : null
  if (inst.length !== own.length) return null
  const free = own.map((_, j) => j).filter((j) => !order.includes(j))
  const open = order.map((j, i) => (j < 0 ? i : -1)).filter((i) => i >= 0)
  if (open.length === 1 && free.length === 1) order[open[0]] = free[0]
  return order.every((j) => j >= 0) && new Set(order).size === order.length ? { order } : null
}

/** Mathpix crop size from its link ("…?height=199&width=912…"); null when the link has none. */
function mathpixFigureSize(url) {
  const s = String(url ?? '')
  const w = Number(s.match(/[?&]width=(\d+)/)?.[1])
  const h = Number(s.match(/[?&]height=(\d+)/)?.[1])
  return w > 0 && h > 0 ? { w, h } : null
}

/**
 * A wide reaction scheme under the ask, then a lone SMILES line where Mathpix misread graph (A),
 * then the three other graphs (2020 P2 Chem Q26). The scheme stays on the stem; the SMILES line
 * holds the (A) place so B–D keep their letters. Null for any other shape.
 * @param {string} text @param {RegExpMatchArray[]} figs exactly four pictures
 * @returns {{ stem: string, options: string[] } | null}
 */
function schemeThenMisreadOption(text, figs) {
  const sizes = figs.map((m) => mathpixFigureSize(m[1] || m[2]))
  if (sizes.some((s) => !s)) return null
  const [wide, ...graphs] = sizes
  const widestGraph = Math.max(...graphs.map((s) => s.w))
  if (wide.w / wide.h < 3 || wide.w < widestGraph * 1.8) return null
  if (graphs.some((s) => s.w / s.h > 2)) return null
  const schemeEnd = (figs[0].index ?? 0) + figs[0][0].length
  const between = text.slice(schemeEnd, figs[1].index ?? 0)
  const codes = between.match(/<smiles\b[^>]*>[\s\S]*?<\/smiles>/gi) || []
  if (codes.length !== 1) return null
  if (/[A-Za-z]{3,}/.test(between.replace(codes[0], ' '))) return null
  const ask = text.slice(0, figs[0].index ?? 0).replace(/\\(?:begin|end)\{(?:itemize|enumerate)\}/gi, ' ')
  if (ask.trim().length < 20) return null
  const tail = text.slice((figs[3].index ?? 0) + figs[3][0].length)
  if (/[A-Za-z]{4,}/.test(tail.replace(/\\(?:begin|end)\{(?:itemize|enumerate)\}/gi, ' ').replace(/\$[^$]*\$/g, ' '))) return null
  const stem = text
    .slice(0, schemeEnd)
    .replace(/\\(?:begin|end)\{(?:itemize|enumerate)\}\s*$/i, '')
    .trim()
  const options = [codes[0].trim(), ...figs.slice(1).map((m) => `\\includegraphics{${m[1] || m[2]}}`)]
  return { stem, options }
}

/**
 * Four unlabeled reaction drawings under the ask are the printed options (2021 P2 Chem Q1).
 * A labelled (A)–(D) list is left to {@link instituteOptionsOf}.
 * @param {unknown} question
 * @returns {{ stem: string, options: string[] } | null}
 */
export function unlabeledFigureOptions(question) {
  const text = String(question ?? '')
  if (!text.trim()) return null
  if (/\\item\s*\[\s*\(?\s*[A-Da-d1-4]\s*\)?\s*\]/.test(text)) return null
  if (/(?:^|\n)\s*\(\s*[A-Da-d]\s*\)\s+\S/.test(text)) return null
  // Column drawings are the printed lists, not A–D figure options (2020 P1 Chem Q6).
  if (/\bColumn\s*[-–]?\s*I\b/i.test(text) && /\bColumn\s*[-–]?\s*II\b/i.test(text)) return null
  const figRe = /!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)|\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/g
  const figs = [...text.matchAll(figRe)]
  // Four drawings are the options. A question drawing plus four option drawings
  // (2020 P1 Physics Q5) or two question drawings plus four options (Q3) still
  // leaves the last four as A–D.
  if (figs.length < 4 || figs.length > 6) {
    // 2024 P1 Chem Q3: 2 stem <smiles> + 4 trailing option <smiles> with no A–D labels.
    // Four structures alone are the question's compounds when the choices are text
    // ("I > II > III > IV", 2016 P2 Q23), and an I–IV label between them names a compound.
    const smiles = [...text.matchAll(/<smiles>[\s\S]*?<\/smiles>/gi)]
    const romanLabelBetween = (from, to) => /(?:^|\n)[ \t]*\(?\s*(?:I{1,3}|IV)\s*\)?[ \t]*(?=\n|$)/.test(text.slice(from, to))
    if (smiles.length >= 5 && smiles.length <= 6) {
      const optSmiles = smiles.slice(-4)
      const firstS = optSmiles[0].index ?? -1
      const lastS = optSmiles[3]
      if (romanLabelBetween(firstS, (lastS.index ?? 0) + lastS[0].length)) return null
      const afterS = text
        .slice((lastS.index ?? 0) + lastS[0].length)
        .replace(/\\(?:begin|end)\{(?:itemize|enumerate)\}/gi, ' ')
        .replace(/\$[^$]*\$/g, ' ')
        .replace(/[^A-Za-z]+/g, ' ')
        .trim()
      if (firstS >= 20 && !/[A-Za-z]{4,}/.test(afterS)) {
        const stemS = text
          .slice(0, firstS)
          .replace(/\\(?:begin|end)\{(?:itemize|enumerate)\}\s*$/i, '')
          .trim()
        if (stemS.length >= 20) {
          return { stem: stemS, options: optSmiles.map((m) => m[0]) }
        }
      }
    }
    return null
  }
  const scheme = figs.length === 4 ? schemeThenMisreadOption(text, figs) : null
  if (scheme) return scheme
  const optionFigs = figs.length === 4 ? figs : figs.slice(-4)
  const first = optionFigs[0].index ?? -1
  if (first < 12) return null
  const last = optionFigs[3]
  const after = text.slice((last.index ?? 0) + last[0].length)
  const afterPlain = after
    .replace(/\\(?:begin|end)\{(?:itemize|enumerate)\}/gi, ' ')
    .replace(/\$[^$]*\$/g, ' ')
    .replace(/[^A-Za-z]+/g, ' ')
    .trim()
  if (figs.length !== 4 && /[A-Za-z]{4,}/.test(afterPlain)) return null
  const stem = text
    .slice(0, first)
    .replace(/\\(?:begin|end)\{(?:itemize|enumerate)\}\s*$/i, '')
    .trim()
  if (stem.length < 20) return null
  const options = optionFigs.map((m) => `\\includegraphics{${m[1] || m[2]}}`)
  return { stem, options }
}

/**
 * The institute's option answer in the card's order ("C" → "A", "(3)" read as option 3); ''
 * when an option has no place.
 * @param {string} answer normalised ("A, C" or "3") @param {number[]} order
 */
function optionPlain(value) {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Rebuild options the scan split or glued. Uses only pieces already on the card.
 * Returns a new array when something changed, else null.
 * @param {unknown} options
 */
export function repairInstituteCardOptions(options) {
  const opts = (Array.isArray(options) ? options : []).map((o) => String(o ?? ''))
  if (opts.filter((o) => o.trim()).length < 2) return null
  const next = opts.slice()
  let changed = false
  for (let i = 0; i < next.length; i += 1) {
    let body = next[i].trim()
    if (!body) continue
    for (let j = 0; j < next.length; j += 1) {
      if (i === j) continue
      const other = next[j].trim()
      if (other.length < 12 || body === other) continue
      const compactBody = body.replace(/\s+/g, ' ').trim()
      const compactOther = other.replace(/\s+/g, ' ').trim()
      if (compactBody.endsWith(compactOther) && compactBody !== compactOther) {
        const cut = body.toLowerCase().lastIndexOf(other.toLowerCase())
        const leftover = (cut > 0 ? body.slice(0, cut) : body.slice(0, body.length - other.length)).trim()
        // "B, C and E only" ends with the shorter choice "C and E only". That is the printed
        // option, not a glued copy of the other choice.
        if (leftover.length < 12 || /[,;]$/.test(leftover) || /\b(?:and|or)$/i.test(leftover)) continue
        body = leftover
        next[i] = body
        changed = true
      }
    }
  }
  for (let i = 0; i < next.length - 1; i += 1) {
    const cur = next[i]
    const nxt = next[i + 1]
    const done = cur.match(/([\s\S]*?=\s*-?\d+)\s*\$?\s*\n+([\s\S]+)$/)
    if (!done) continue
    const leftover = done[2].trim()
    if (leftover.length < 4 || leftover.length > 90) continue
    const smashedZero = /\\frac\s*\{\s*0\s*\}/.test(nxt)
    const leftoverHasSin = /\\sin/.test(leftover)
    if (smashedZero && leftoverHasSin && /\\int/.test(`${leftover}\n${nxt}`)) {
      next[i] = /\$\s*$/.test(cur.slice(0, done[1].length + 2)) || /\$/.test(done[1])
        ? `${done[1].trim().replace(/\$\s*$/, '')}$`
        : done[1].trim()
      const intBit =
        (nxt.match(
          /(?:\\mathrm\{x\}|x)\s*\\int(?:\^\s*(?:\{?\\mathrm\{x\}\}?|x)|_\{?0\}?\^\{?\\?m?a?t?h?r?m?\{?x\}?\})?[\s\S]*?(?:\\mathrm\{f\}|f)\s*(?:\(|\\left\()[\s\S]*?(?:\\mathrm\{d\}|d)\s*(?:t|\\mathrm\{t\})/,
        ) || [])[0] ||
        (nxt.match(/(?:\\mathrm\{x\}|x)\s*\\int[\s\S]*?(?:d\s*t|\\mathrm\{d\}\s*t)/) || [])[0] ||
        ''
      let integrand = intBit.replace(/^(?:\\mathrm\{x\}|x)\s*/, '').replace(/\\int\s*\^\s*(?:\{\s*(?:\\mathrm\{x\}|x)\s*\}|x)/, '\\int_{0}^{x}')
      if (/\\mathrm\{[a-z]+\s*$/i.test(integrand)) integrand += '}'
      const numerator = `\\sin x ${integrand || '\\int_{0}^{x} f(t) dt'}`.replace(/\s+/g, ' ').trim()
      const rebuilt = nxt
        .replace(/\\frac\s*\{\s*0\s*\}\s*\{/, () => `\\frac{${numerator}}{`)
        .replace(/\n+[\s\S]*$/, '')
        .trim()
      next[i + 1] = rebuilt.startsWith('$') && !rebuilt.endsWith('$') ? `${rebuilt}$` : rebuilt
      changed = true
      continue
    }
    if (optionPlain(nxt).includes(optionPlain(leftover)) || leftover.split(/\s+/).some((w) => w.length > 2 && nxt.includes(w))) {
      next[i] = done[1].trim()
      changed = true
    }
  }
  return changed ? next : null
}

export function mapInstituteAnswerLetters(answer, order) {
  const a = String(answer ?? '').trim()
  const letters = /^[1-4]$/.test(a) ? [LETTERS[Number(a) - 1]] : a.match(/[A-H]/g) || []
  if (!letters.length) return ''
  const mapped = letters.map((l) => order[LETTERS.indexOf(l)])
  if (mapped.some((j) => !(j >= 0))) return ''
  return [...new Set(mapped)]
    .sort((x, y) => x - y)
    .map((j) => LETTERS[j])
    .join(', ')
}
