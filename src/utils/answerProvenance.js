/**
 * Answer + solution provenance for paper uploads.
 * Detects printed answer keys ("from paper") vs local heuristic / pattern solve ("AI-generated").
 * No cloud LLM required — uses OCR text patterns + safe local solvers.
 * Deep step drafts live in deepSolutionGenerator.js (optional cloud upgrade).
 */

import { generateDeepSolutionLocal, stemTooGarbledForSolution } from './deepSolutionGenerator.js'
import {
  tanInverseKIntegralAnswer,
} from './repairTanInverseKIntegralOcr.js'
import { isUltraLowConfidenceOcr, scoreLocalOcrWeakness } from './cloudVisionParse.js'
import {
  looksLikeCurveDerivativeGraphMcq,
  repairDerivativePrimeStemOcr,
  trySolveIncreasingConcaveDownGraphMcq,
} from './repairDerivativePrimeStemOcr.js'

import {
  BONUS_MARKS_TO_ALL_RE,
  ZERO_MARKS_TO_ALL_RE,
  numericChoiceFields,
  parseLetterAnswerChoices,
  parseNumericAnswer,
  parseNumericAnswerChoices,
} from './answerAlternatives.js'

/** @typedef {'from_paper' | 'ai_generated' | 'manual' | 'draft' | 'institute' | 'unknown'} AnswerSource */

/** "ANSWER : AD" prints the letters of a multiple-correct key side by side (2013 P2). */
const ANSWER_LINE =
  /^(?:Ans(?:wer)?s?|Key|Correct(?:\s+option)?|Ans\.?)\s*[\:\-\=]?\s*(?:is\s+)?(?:option\s+)?([A-D1-4](?:\s*[,;&\/]\s*[A-D1-4])*|[A-D]{2,4})\b(?!\s*or\s+(?:\d|[A-D]{1,4}\b))/i

const ANSWER_INLINE =
  /(?:^|[\n\s])(?:Ans(?:wer)?s?|Key|Correct(?:\s+option)?)\s*[\:\-\=]?\s*(?:is\s+)?(?:option\s+)?\(?([A-D])\)?(?:\s|$|[.,;])/i

const ANSWER_PAREN =
  /\(\s*(?:Ans(?:wer)?\.?|Sol\.?)\s*[:\-]?\s*([A-D1-4](?:\s*[,;]\s*[A-D1-4])*)\s*\)/i

const ANSWER_THEREFORE = /(?:∴|therefore|hence)\s*(?:the\s+)?(?:answer|option)?\s*(?:is\s+)?\(?([A-D])\)?/i

const SOLUTION_LINE = /^(?:Solution|Explanation|Sol\.?|Hint)\s*[\:\-]?\s*(.*)$/i

const INTEGER_ANS =
  /^(?:Ans(?:wer)?s?|Key)\s*[\:\-\=]?\s*(-?\d{1,4}(?:\.\d+)?)(?:\s*\(\s*[a-z]+\s*\))?\s*$/i

/** "Ans. 1.6", "Ans. 1.67 (Range 1.65 to 1.70)": a decimal or a printed range is a number key, never option 1 (2025 P2 Phys Q9, Q12, Q16). */
const NUMERIC_KEY_LINE =
  /^(?:Ans(?:wer)?s?|Key)\s*[:.\-=]?\s*(-?\d+\.\d+|-?\d+(?=\s*\())(?:\s*\(\s*(?:range\s*:?\s*)?(-?\d+(?:\.\d+)?)\s*(?:to|\u2013|\u2014)\s*(-?\d+(?:\.\d+)?)\s*\))?\s*$/i

/** "Ans. -2" / "Ans. –7.1": the dash right before the number is its sign, not a separator (2025 P1 Chem Q10, P2 Maths Q12). */
const SIGNED_KEY_RE = /\b((?:Ans(?:wer)?s?|Key)(?:\s*[.:=]+\s*|\s+))[-\u2012-\u2015\u2212](?=\.?\d)/gi

const LETTER_SET_SRC = String.raw`\(?[A-D]\)?(?:\s*(?:,|&|and)?\s*\(?[A-D]\)?)*`
/** "Ans. D or C, D": either option set scores on a one-or-more-correct question (2025 P2 Chem Q5). */
const LETTER_OR_KEY_LINE = new RegExp(
  String.raw`^(?:Ans(?:wer)?s?|Key)\s*[:.\-=]?\s*(${LETTER_SET_SRC}(?:\s+or\s+${LETTER_SET_SRC})+)\s*\.?$`,
  'i',
)

/** "Answer: (A), (C) and (D)" / "Answer (C) and (D)" (2014) → "Answer: A, C, D". */
const BRACKETED_LETTER_KEY = /((?:Ans(?:wer)?s?|Key)\s*[:\-=]?\s*)((?:\(\s*[A-D]\s*\)\s*(?:,|\band\b|&)?\s*)+)/gi

/**
 * A printed key at the end of a stem: "Answer: A", "Answer: 6", "Answer: [0.7 to 0.8]".
 * Never match the ask itself ("choose the correct option. [Atomic Number: …]").
 */
const PRINTED_ANSWER_TAIL =
  /(?:^|\n|\s)((?:(?:Official\s+)?(?:Ans(?:wer)?s?\.?|Key)|Correct\s+(?:option|answer))\s*[:.\-=]\s*(?:is\s+)?(?!\s*(?:the|atomic)\b)([^\n]{1,80}))\s*$/i

/** True when PRINTED_ANSWER_TAIL hit the match-list ask, not a printed key. */
function printedAnswerTailIsAskWording(fullMatch, value, before) {
  if (/atomic\s*numbers?/i.test(String(value ?? ''))) return true
  if (
    /(?:choose|select)\s+the\s*$/i.test(String(before ?? '')) &&
    /correct\s+(?:option|answer)/i.test(String(fullMatch ?? ''))
  ) {
    return true
  }
  // `\text { Ans. }=\frac{10}{3\sqrt{38}}` is the last line of the working, not a printed key
  // (2026 Main 23 Jan Q20). Peeling it leaves `\text {` and the solution does not draw.
  if (/\\text\s*\{[^}]*$/i.test(String(before ?? ''))) return true
  return false
}

/**
 * @param {string} key
 * @returns {{ correctIndex?: number, correctIndices?: number[], correctInteger?: number, correctNumerical?: number }}
 */
function lettersToAnswer(key) {
  const upper = String(key ?? '').toUpperCase()
  const letters = upper.match(/[A-D]/g) ?? []
  if (letters.length > 1) {
    return { correctIndices: [...new Set(letters.map((l) => l.charCodeAt(0) - 65))] }
  }
  if (letters.length === 1) {
    return { correctIndex: letters[0].charCodeAt(0) - 65 }
  }
  const digit = upper.match(/[1-4]/)
  if (digit) return { correctIndex: Number(digit[0]) - 1 }
  return {}
}

/**
 * Extract printed answer from a question block / OCR blob.
 * @param {string} block
 * @returns {{
 *   correctIndex?: number
 *   correctIndices?: number[]
 *   correctInteger?: number
 *   correctNumerical?: number
 *   answerSource: AnswerSource
 *   answerConfidence: number
 *   matchedLine?: string
 * }}
 */
export function detectAnswerFromPaper(block) {
  /** Mathpix prints some keys as headings: "\section*{Answer: [2.2 to 2.3]}" (2025 P1 Q9/Q41/Q42). */
  const text = String(block ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\\section\*?\{\s*((?:(?:Official\s+)?Ans(?:wer)?s?\.?|Key)\s*(?:[:.\-=]|(?=\(\s*[A-D]\s*\)))[^{}\n]*)\}/gi, '$1')
    .replace(BRACKETED_LETTER_KEY, (_, head, list) => `${head.replace(/[\s:\-=]*$/, '')}: ${[...list.matchAll(/\(\s*([A-D])\s*\)/gi)].map((m) => m[1]).join(', ')} `)
    .replace(SIGNED_KEY_RE, (_, head) => `${head.replace(/[\s.:=]+$/, '')}: -`)
  if (!text.trim()) {
    return { answerSource: 'unknown', answerConfidence: 0 }
  }
  const dropped = text.match(ZERO_MARKS_TO_ALL_RE)
  if (dropped) {
    return { zeroMarksToAll: true, answerSource: 'from_paper', answerConfidence: 90, matchedLine: dropped[0].trim() }
  }
  const bonus = text.match(BONUS_MARKS_TO_ALL_RE)
  if (bonus) {
    return { bonusMarksToAll: true, answerSource: 'from_paper', answerConfidence: 90, matchedLine: bonus[0].trim() }
  }

  const lines = text.split('\n')
  for (const line of lines) {
    const t = line.trim()
    if (!t) continue
    const orKey = t.match(LETTER_OR_KEY_LINE)
    const letterSets = orKey ? parseLetterAnswerChoices(orKey[1]) : null
    if (letterSets?.some((set) => set.length > 1)) {
      return {
        correctIndices: letterSets[0],
        correctIndicesAlternatives: letterSets.slice(1),
        answerSource: 'from_paper',
        answerConfidence: 94,
        matchedLine: t,
      }
    }
    const intM = t.match(INTEGER_ANS)
    if (intM) {
      const n = Number(intM[1])
      if (Number.isFinite(n) && Number.isInteger(n) && n >= 0 && n <= 9999) {
        return {
          correctInteger: n,
          answerSource: 'from_paper',
          answerConfidence: 92,
          matchedLine: t,
        }
      }
      if (Number.isFinite(n)) {
        return {
          correctNumerical: n,
          answerSource: 'from_paper',
          answerConfidence: 88,
          matchedLine: t,
        }
      }
    }
    const numKey = t.match(NUMERIC_KEY_LINE)
    if (numKey) {
      const band = numKey[2] != null && Number(numKey[3]) > Number(numKey[2]) ? parseNumericAnswer(`[${numKey[2]} to ${numKey[3]}]`) : null
      const value = band ? band.value : Number(numKey[1])
      if (Number.isFinite(value)) {
        return {
          correctNumerical: value,
          ...(band?.tolerance != null ? { numericalTolerance: band.tolerance } : {}),
          answerSource: 'from_paper',
          answerConfidence: 90,
          matchedLine: t,
        }
      }
    }
    const m = t.match(ANSWER_LINE)
    if (m && !(/^[A-D]{2,4}$/i.test(m[1]) && m[1] !== m[1].toUpperCase())) {
      return {
        ...lettersToAnswer(m[1]),
        answerSource: 'from_paper',
        answerConfidence: 94,
        matchedLine: t,
      }
    }
  }

  const paren = text.match(ANSWER_PAREN)
  if (paren) {
    return {
      ...lettersToAnswer(paren[1]),
      answerSource: 'from_paper',
      answerConfidence: 90,
      matchedLine: paren[0],
    }
  }

  const inline = text.match(ANSWER_INLINE)
  if (inline) {
    return {
      ...lettersToAnswer(inline[1]),
      answerSource: 'from_paper',
      answerConfidence: 86,
      matchedLine: inline[0].trim(),
    }
  }

  const there = text.match(ANSWER_THEREFORE)
  if (there) {
    return {
      ...lettersToAnswer(there[1]),
      answerSource: 'from_paper',
      answerConfidence: 78,
      matchedLine: there[0].trim(),
    }
  }

  const tail = printedAnswerTail(text)
  if (tail) return tail

  return { answerSource: 'unknown', answerConfidence: 0 }
}

/**
 * Read a printed key that sits at the end of the question, including a range.
 * A band such as [0.7 to 0.8] becomes 0.75 ± 0.05, so exactly the printed band is marked correct.
 * @param {string} text
 */
function printedAnswerTail(text) {
  const src = String(text ?? '')
  const m = src.match(PRINTED_ANSWER_TAIL)
  if (!m || m.index == null) return null
  const before = src.slice(Math.max(0, m.index - 28), m.index)
  if (printedAnswerTailIsAskWording(m[1], m[2], before)) return null
  let value = String(m[2] ?? '').trim()
  if (!value.includes('{')) value = value.replace(/\}+$/, '').trim()
  value = value.replace(/\.$/, '')
  if (!value || /^(?:a|an|the)\b/i.test(value)) return null
  const letter = value.match(/^\(?([A-D])\)?$/i)
  if (letter) {
    return {
      ...lettersToAnswer(letter[1]),
      answerSource: 'from_paper',
      answerConfidence: 94,
      matchedLine: m[1].trim(),
    }
  }
  const choices = parseNumericAnswerChoices(value)
  if (choices) {
    return {
      ...numericChoiceFields(choices),
      answerSource: 'from_paper',
      answerConfidence: 90,
      matchedLine: m[1].trim(),
    }
  }
  const num = value.match(/^(-?\d+(?:\.\d+)?)$/)
  if (num) {
    const n = Number(num[1])
    if (!Number.isFinite(n)) return null
    if (Number.isInteger(n)) {
      return {
        correctInteger: n,
        answerSource: 'from_paper',
        answerConfidence: 92,
        matchedLine: m[1].trim(),
      }
    }
    return {
      correctNumerical: n,
      answerSource: 'from_paper',
      answerConfidence: 88,
      matchedLine: m[1].trim(),
    }
  }
  if (!/^(?:-?\d|\[[\d.+\-])/.test(value)) return null
  const band = value.match(/^\[?\s*(-?\d+(?:\.\d+)?)\s*(?:to|–|—)\s*(-?\d+(?:\.\d+)?)\s*\]?$/i)
  const low = band ? Number(band[1]) : NaN
  const high = band ? Number(band[2]) : NaN
  /** "[0.27 to 0.33]" is the band itself: its middle with half its width accepts exactly that band. */
  const bandAnswer =
    Number.isFinite(low) && Number.isFinite(high) && high > low
      ? {
          correctNumerical: Number(((low + high) / 2).toFixed(6)),
          numericalTolerance: Number(((high - low) / 2).toFixed(6)),
        }
      : {}
  return {
    ...bandAnswer,
    answerSource: 'from_paper',
    answerConfidence: 90,
    matchedLine: m[1].trim(),
  }
}

const ANS_MARK_SRC = String.raw`(?:Ans(?:wer)?s?|ANS(?:WER)?S?)\s*(?:[.:\-=]|\(\s*[A-D]\s*\))`
const SOL_MARK_SRC = String.raw`(?:Sol(?:ution)?|SOL(?:UTION)?|Explanation|EXPLANATION|Hints?|HINTS?)\s*[.:\-\u2013]`
/** "Solution" / "\section*{Explanation}" alone on its line also opens a printed solution. */
const SOL_LINE_ALONE_SRC = String.raw`(?:\\section\*?\{\s*)?(?:Sol(?:ution)?|SOL(?:UTION)?|Explanation|EXPLANATION|Hints?|HINTS?)\s*\}?[ \t]*(?=\n|$)`
/** FIITJEE often prints "\\item[] Sol. A, D" / "\\item[] Ans. (B)" after the option list. */
const ITEM_EMPTY_PREFIX = String.raw`(?:\\item\s*\[\s*\]\s*)?`
const TAIL_START_RE = new RegExp(
  String.raw`(^|[ \t]+|\n[ \t]*${ITEM_EMPTY_PREFIX})(?=${ANS_MARK_SRC}|${SOL_MARK_SRC}|${SOL_LINE_ALONE_SRC})`,
  'g',
)
const SOL_START_RE = new RegExp(
  String.raw`(?:^|[ \t]|\n[ \t]*${ITEM_EMPTY_PREFIX})(?:${SOL_MARK_SRC}|${SOL_LINE_ALONE_SRC})`,
)
const ANS_START_LINE_RE = new RegExp(String.raw`^(?:\\section\*?\{\s*)?${ANS_MARK_SRC}`)
const SOL_START_LINE_RE = new RegExp(String.raw`^(?:${SOL_MARK_SRC}|${SOL_LINE_ALONE_SRC})`)

/**
 * A printed answer + solution under the question ("Ans. (B)" then "Sol. …"): the part before it is
 * the question, the part from it on is the paper's own answer and solution. Only when a solution
 * marker is printed; a lone "Answer: C" key is left to the key readers.
 * @param {unknown} block
 * @returns {{ head: string, tail: string } | null}
 */
export function cutPrintedSolutionTail(block) {
  const text = String(block ?? '').replace(/\r\n/g, '\n')
  for (const m of text.matchAll(TAIL_START_RE)) {
    const at = m.index + m[1].length
    // Skip Ans./Answer false hits (or mid-prose "solution") and keep scanning for a real Sol.
    if (!SOL_START_RE.test(text.slice(Math.max(0, at - 1)))) continue
    if (at === 0) continue
    return { head: text.slice(0, at).trimEnd(), tail: text.slice(at).trim() }
  }
  return null
}

/**
 * FIITJEE shared-paragraph Sol. often ends with "\item[14.] 1008" / "\item[15.] 0.25".
 * @param {unknown} solution
 * @returns {Map<number, string>}
 */
export function numberedAnswersFromPrintedSolution(solution) {
  const map = new Map()
  const text = String(solution ?? '')
  const re =
    /(?:\\item\s*\[\s*(\d{1,3})\s*\.?\]|\n\s*(\d{1,3})\s*\.\s+)[ \t]*(-?\d+(?:\.\d+)?|[A-D](?:\s*,\s*[A-D])*)\b/gi
  for (const m of text.matchAll(re)) {
    const n = Number(m[1] || m[2])
    const value = String(m[3] || '').trim()
    if (!(n > 0) || !value) continue
    const asAns = detectAnswerFromPaper(`Answer: ${value}`)
    if (asAns.answerSource === 'from_paper') map.set(n, value)
  }
  return map
}

/**
 * When Sol. starts with prose / figures / SMILES and the key sits only at the end
 * ("… $=\mathbf{6}$.", "Hence the answer is 24", final "C"), peel that conclusion.
 * @param {unknown} solution
 * @returns {string}
 */
export function peelTrailingPrintedSolConclusion(solution) {
  const text = String(solution ?? '').replace(/\r\n/g, '\n').trim()
  if (!text || text.length < 12) return ''

  const numbered = numberedAnswersFromPrintedSolution(text)
  if (numbered.size >= 2) return ''

  const cleaned = text
    .replace(/!\[[^\]]*\]\([^)\s]+\)/g, ' ')
    .replace(/\\includegraphics(?:\[[^\]]*\])?\s*\{[^}]+\}/gi, ' ')
    .replace(/<\/?smiles>[\s\S]*?<\/smiles>/gi, ' ')
    .replace(/\\(?:begin|end)\{(?:itemize|enumerate|figure)\}/gi, ' ')
    .replace(/\\item\s*\[[^\]]*\]/gi, ' ')
    .replace(/\\caption\s*\{[^{}]*\}/gi, ' ')
    .replace(/\$+/g, ' ')
    .replace(/\\(?:mathbf|mathrm|textbf|bold|boldsymbol)\s*\{([^{}]*)\}/gi, ' $1 ')
    .replace(/\\[A-Za-z]+/g, ' ')
    .replace(/[{}]/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (!cleaned) return ''

  const lines = cleaned
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  const tail = lines.slice(-6).join('\n')

  const patterns = [
    /(?:total|sum|value|answer|result|hence|therefore|thus|so|therefore)\b[^\n]{0,120}?=\s*(-?\d+(?:\.\d+)?)\s*\.?$/i,
    /=\s*(-?\d+(?:\.\d+)?)\s*\.?\s*$/i,
    /(?:answer|option)\s*(?:is|=)\s*\(?\s*([A-D](?:\s*,\s*[A-D])*)\s*\)?\s*\.?$/i,
    /^(-?\d+(?:\.\d+)?|[A-D](?:\s*,\s*[A-D])*)\s*\.?$/i,
  ]
  for (const re of patterns) {
    const m = tail.match(re) || cleaned.match(re)
    if (!m) continue
    const value = String(m[1] || '').trim()
    if (!value) continue
    // A lone tiny integer early in working (e.g. "= 2") is not a conclusion unless the Sol. is short
    // or the match sits near the end.
    if (/^-?\d+(?:\.\d+)?$/.test(value) && cleaned.length > 80) {
      const at = cleaned.lastIndexOf(m[0])
      if (at >= 0 && cleaned.length - at > 90) continue
    }
    const asAns = detectAnswerFromPaper(`Answer: ${value}`)
    if (asAns.answerSource === 'from_paper') return value
  }
  return ''
}

/**
 * Answer and solution from the printed tail of one question.
 * @param {unknown} tail
 * @param {{ printedNumber?: number }} [opts]
 * @returns {{
 *   answer: ReturnType<typeof detectAnswerFromPaper>,
 *   solution: string,
 *   numberedAnswers?: Map<number, string>,
 * }}
 */
export function readPrintedAnswerAndSolution(tail, opts = {}) {
  const lines = String(tail ?? '')
    .replace(/\r\n/g, '\n')
    .replace(new RegExp(String.raw`[ \t]+(?=${SOL_MARK_SRC}|${ANS_MARK_SRC})`, 'g'), '\n')
    .split('\n')
  const answerLines = []
  const solutionLines = []
  let inSolution = false
  for (const line of lines) {
    const t = line.trim()
    if (ANS_START_LINE_RE.test(t)) {
      answerLines.push(
        t
          .replace(/^(?:\\section\*?\{\s*)?(?:Ans(?:wer)?s?|ANS(?:WER)?S?)\s*(?:[.:=]|-(?!\.?\d))?\s*/, 'Answer: ')
          .replace(/\}\s*$/, ''),
      )
      continue
    }
    if (SOL_START_LINE_RE.test(t)) {
      inSolution = true
      const rest = t.replace(
        /^(?:\\section\*?\{\s*)?(?:Sol(?:ution)?|SOL(?:UTION)?|Explanation|EXPLANATION|Hints?|HINTS?)\s*[.:\-\u2013]?\s*\}?\s*/,
        '',
      )
      // FIITJEE booklets often print only "Sol. C" / "Sol. B, C" / "Sol. 16" (no Ans. line).
      // Take that leading key as the answer; leave "Sol. By Newton's…" as solution prose.
      if (!answerLines.length && rest) {
        const lead = rest.match(
          /^(?:\(?\s*([A-D](?:\s*,\s*[A-D])*)\s*\)?|(-?\d+(?:\.\d+)?))\b[ \t]*(.*)$/i,
        )
        if (lead) {
          const value = String(lead[1] || lead[2] || '').trim()
          const leftover = String(lead[3] || '').trim()
          const asAns = detectAnswerFromPaper(`Answer: ${value}`)
          if (asAns.answerSource === 'from_paper') {
            answerLines.push(`Answer: ${value}`)
            if (leftover) solutionLines.push(leftover)
            continue
          }
        }
      }
      if (rest) solutionLines.push(rest)
      continue
    }
    if (inSolution) solutionLines.push(line.trimEnd())
  }
  // Bare "Sol." then "C, D" / "18" on the next line (FIITJEE often splits the key).
  if (!answerLines.length && solutionLines.length) {
    const first = String(solutionLines[0] ?? '').trim()
    const lead = first.match(
      /^(?:\(?\s*([A-D](?:\s*,\s*[A-D])*)\s*\)?|(-?\d+(?:\.\d+)?))\b[ \t]*(.*)$/i,
    )
    if (lead) {
      const value = String(lead[1] || lead[2] || '').trim()
      const leftover = String(lead[3] || '').trim()
      const asAns = detectAnswerFromPaper(`Answer: ${value}`)
      if (asAns.answerSource === 'from_paper') {
        answerLines.push(`Answer: ${value}`)
        if (leftover) solutionLines[0] = leftover
        else solutionLines.shift()
      }
    }
  }
  const solutionRaw = solutionLines.join('\n')
  const numberedAnswers = numberedAnswersFromPrintedSolution(solutionRaw)
  if (!answerLines.length) {
    const pn = Number(opts.printedNumber)
    if (Number.isFinite(pn) && numberedAnswers.has(pn)) {
      answerLines.push(`Answer: ${numberedAnswers.get(pn)}`)
    } else if (numberedAnswers.size === 1) {
      answerLines.push(`Answer: ${[...numberedAnswers.values()][0]}`)
    } else {
      const trailed = peelTrailingPrintedSolConclusion(solutionRaw)
      if (trailed) answerLines.push(`Answer: ${trailed}`)
    }
  }
  const solution = solutionRaw
    .replace(/\\(?:begin|end)\{(?:itemize|enumerate)\}/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return {
    answer: detectAnswerFromPaper(answerLines.join('\n')),
    solution,
    ...(numberedAnswers.size ? { numberedAnswers } : {}),
  }
}

/**
 * Extract printed solution / explanation text from a block.
 * @param {string} block
 * @returns {{ solution?: string, solutionSource: AnswerSource, solutionConfidence: number }}
 */
export function detectSolutionFromPaper(block) {
  const lines = String(block ?? '')
    .replace(/\r\n/g, '\n')
    .split('\n')
  let start = -1
  for (let i = 0; i < lines.length; i++) {
    if (SOLUTION_LINE.test(lines[i].trim())) {
      start = i
      break
    }
  }
  if (start === -1) {
    return { solutionSource: 'unknown', solutionConfidence: 0 }
  }
  const first = lines[start].trim().match(SOLUTION_LINE)
  const parts = first?.[1]?.trim() ? [first[1].trim()] : []
  for (let i = start + 1; i < lines.length; i++) {
    const t = lines[i].trim()
    if (!t) continue
    if (ANSWER_LINE.test(t) || INTEGER_ANS.test(t)) break
    if (/^(?:Q(?:uestion)?\s*\.?\s*\d|\d{1,2}[\.\)])/i.test(t) && parts.length > 0) break
    parts.push(t)
  }
  if (!parts.length) {
    return { solutionSource: 'unknown', solutionConfidence: 0 }
  }
  return {
    solution: parts.join('\n'),
    solutionSource: 'from_paper',
    solutionConfidence: parts.join(' ').length >= 40 ? 88 : 72,
  }
}

/**
 * Strip answer/solution meta lines so they don't pollute the stem.
 * @param {string} block
 */
const PRINTED_ANSWER_LINE =
  /^(?:(?:Official\s+)?(?:Ans(?:wer)?s?\.?|Key)|Correct\s+(?:option|answer))\s*[:.\-=]?\s*(?:is\s+)?\(?[A-D1-4](?:\s*[,;&/]\s*[A-D1-4])*\)?\.?\s*$/i

export function stripAnswerMetaLines(block) {
  return String(block ?? '')
    .split('\n')
    .flatMap((line) => {
      const t = line.trim()
      if (!t) return [line]
      if (ANSWER_LINE.test(t) || INTEGER_ANS.test(t) || SOLUTION_LINE.test(t)) return []
      if (PRINTED_ANSWER_LINE.test(t)) return []
      if (BONUS_MARKS_TO_ALL_RE.test(t) || ZERO_MARKS_TO_ALL_RE.test(t)) return []
      if (PRINTED_ANSWER_TAIL.test(t)) {
        // 2025 P2: "Then the value of $r$ is \_\_\_\_. Answer: 6" — the question sentence stays.
        // Keep "choose the correct option. [Atomic Number: …]" (match-list ask, not a key).
        const kept = line.replace(PRINTED_ANSWER_TAIL, (full, _line, value, offset, str) => {
          const before = String(str).slice(Math.max(0, offset - 28), offset)
          return printedAnswerTailIsAskWording(full, value, before) ? full : ''
        }).trimEnd()
        return kept.trim() ? [kept] : []
      }
      if (ANSWER_PAREN.test(t) && t.length < 40) return []
      return [line]
    })
    .join('\n')
    .trim()
}

/**
 * Take a printed key off the question. The key can stay in the answer field.
 * Does not invent a key, and does not remove a sentence such as "the answer is a single number".
 * Cuts at printed Sol./Ans. first so stripping a lone "Sol. 3" line cannot leave worked
 * solution prose glued to the stem (2023 P1 Q13 after \\item[] chrome was rewritten).
 * @param {string} block
 */
export function peelPrintedAnswerFromStem(block) {
  const cut = cutPrintedSolutionTail(block)
  let s = stripAnswerMetaLines(cut?.head ?? block)
  s = s.replace(/\n\s*\\item\s*\[\s*\]\s*$/i, '')
  s = s.replace(PRINTED_ANSWER_TAIL, (full, _line, value, offset, str) => {
    const before = String(str).slice(Math.max(0, offset - 28), offset)
    return printedAnswerTailIsAskWording(full, value, before) ? full : ''
  })
  s = s.replace(
    /\s+(?:(?:Official\s+)?(?:Ans(?:wer)?s?\.?|Key)|Correct\s+(?:option|answer))\s*[:.\-=]?\s*(?:is\s+)?\(?[A-D1-4](?:\s*[,;&/]\s*[A-D1-4])*\)?\.?\s*$/i,
    '',
  )
  s = s.replace(
    /\n\s*(?:The\s+)?correct\s+(?:option|answer)\s+is\s+\(?[A-D]\)?\.?\s*$/i,
    '',
  )
  return s.trim()
}

const WORKED_SOL_CUE_RE =
  /\n[ \t]*(?:General term of\b|for coefficient of\b|for coeff\. of\b|∴|\\therefore\b|Given\b[^\n]{0,80}?\\Rightarrow)/i

/**
 * Normalize stem/solution prose for overlap checks (markup drift only).
 * @param {unknown} text
 */
function normSolutionOverlap(text) {
  return String(text ?? '')
    .replace(/\$+/g, '')
    .replace(/\\(?:mathrm|mathbf|textbf|text|bold|boldsymbol)\s*/gi, '')
    .replace(/[{}]/g, '')
    .replace(/\\[A-Za-z]+/g, ' ')
    .replace(/[^a-z0-9]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

/**
 * When Sol. chrome was stripped but worked steps still sit in the stem and match the
 * saved solution, cut the stem back to the ask (2023 P1 Q13: "…2b is General term…").
 * @param {unknown} text
 * @param {unknown} solution
 * @returns {string} cleaned stem, or '' when not this leak
 */
export function peelMatchingSolutionProseFromStem(text, solution) {
  const t = String(text ?? '')
  const sol = String(solution ?? '').trim()
  if (t.length < 80 || sol.length < 40) return ''
  const nt = normSolutionOverlap(t)
  const ns = normSolutionOverlap(sol)
  const probeLen = Math.min(100, Math.max(40, Math.floor(ns.length * 0.35)))
  const probe = ns.slice(0, probeLen)
  if (probe.length < 36 || !nt.includes(probe)) return ''
  const cue = t.match(WORKED_SOL_CUE_RE)
  if (!cue || cue.index == null || cue.index < 40) return ''
  let head = t.slice(0, cue.index).trimEnd()
  head = head.replace(/\n\s*\\item\s*\[\s*\]\s*$/i, '').trimEnd()
  head = head.replace(/\n\s*(?:Ans(?:wer)?\.?|Sol(?:ution)?\.?)\b[^\n]*$/i, '').trimEnd()
  if (head.length < 40 || head.length >= t.length - 24) return ''
  // Keep only when the ask still reads like a finished stem, not a mid-working cut.
  if (!/\bis\s*$/i.test(head) && !/(?:_{2,}|\.{3}|…|____|\\underline)\s*$/i.test(head)) {
    // Fill-blank / integer asks often end with "is"; MCQ stems may end without that —
    // still allow when the cue is clearly worked Sol. prose after a long ask.
    if (head.length < 120) return ''
  }
  return head
}

/**
 * Very safe local "AI" solve for trivial MCQs (arithmetic / direct match).
 * Never invents hard JEE answers — only high-confidence trivial cases.
 * @param {{ text?: string, options?: string[] }} q
 * @returns {{
 *   correctIndex?: number
 *   answerSource: AnswerSource
 *   answerConfidence: number
 *   solution?: string
 *   solutionSource?: AnswerSource
 *   reason?: string
 * } | null}
 */
export function tryAiSolveMcq(q) {
  const stem = String(q?.text ?? '').replace(/\s+/g, ' ').trim()
  const options = (q?.options ?? []).map((o) => String(o ?? '').trim())
  const filled = options.filter(Boolean)

  // Classic graph MCQ can have empty option text (crops only) — solve before early exit
  const curveGraphEarly = trySolveIncreasingConcaveDownGraphMcq(q)
  if (curveGraphEarly) {
    return {
      correctIndex: curveGraphEarly.correctIndex,
      answerSource: 'ai_generated',
      answerConfidence: 88,
      solution: curveGraphEarly.solution,
      solutionSource: 'ai_generated',
      reason: curveGraphEarly.reason,
    }
  }

  if (filled.length < 2) return null

  // Pattern: "What is 2+2?" / "2 + 2 = ?" with numeric options
  const arith = stem.match(
    /(?:what\s+is|evaluate|find(?:\s+the\s+value\s+of)?|compute)?\s*([\-]?\d+)\s*([+\-×x*\/÷])\s*([\-]?\d+)\s*[=\?]*/i,
  )
  if (arith) {
    const a = Number(arith[1])
    const b = Number(arith[3])
    const op = arith[2]
    let result = NaN
    if (op === '+') result = a + b
    else if (op === '-') result = a - b
    else if (op === '*' || op === 'x' || op === '×') result = a * b
    else if ((op === '/' || op === '÷') && b !== 0) result = a / b
    if (Number.isFinite(result)) {
      const idx = options.findIndex((o) => {
        const n = Number(String(o).replace(/[^\d.\-]/g, ''))
        return Number.isFinite(n) && Math.abs(n - result) < 1e-9
      })
      if (idx >= 0) {
        const label = String.fromCharCode(65 + idx)
        return {
          correctIndex: idx,
          answerSource: 'ai_generated',
          answerConfidence: 82,
          solution: `Compute $${a} ${op === '*' || op === 'x' ? '\\times' : op} ${b} = ${result}$. Option (${label}).`,
          solutionSource: 'ai_generated',
          reason: 'arithmetic_match',
        }
      }
    }
  }

  // Stem ends with "= ?" and one option equals a simple number stated in stem
  const equalsNum = stem.match(/=\s*([\-]?\d+(?:\.\d+)?)\s*[.?]?\s*$/)
  if (equalsNum) {
    const target = Number(equalsNum[1])
    const idx = options.findIndex((o) => {
      const n = Number(String(o).replace(/[^\d.\-]/g, ''))
      return Number.isFinite(n) && Math.abs(n - target) < 1e-9
    })
    if (idx >= 0) {
      return {
        correctIndex: idx,
        answerSource: 'ai_generated',
        answerConfidence: 70,
        solution: `The stem states the value equals $${target}$, which matches option (${String.fromCharCode(65 + idx)}).`,
        solutionSource: 'ai_generated',
        reason: 'stem_equals_option',
      }
    }
  }

  // Unique exact option echo in stem ("… is (B) …" already handled as option marker;
  // here: stem contains "correct answer is B" style without Ans: prefix)
  const spoken = stem.match(/\b(?:correct\s+answer|right\s+choice)\s+is\s+\(?([A-D])\)?/i)
  if (spoken) {
    const idx = spoken[1].toUpperCase().charCodeAt(0) - 65
    return {
      correctIndex: idx,
      answerSource: 'from_paper',
      answerConfidence: 80,
      reason: 'spoken_correct',
    }
  }

  // Classic graph MCQ: f'(x)>0 and f''(x)<0 → increasing + concave down → (D)
  const curveGraph = trySolveIncreasingConcaveDownGraphMcq(q)
  if (curveGraph) {
    return {
      correctIndex: curveGraph.correctIndex,
      answerSource: 'ai_generated',
      answerConfidence: 88,
      solution: curveGraph.solution,
      solutionSource: 'ai_generated',
      reason: curveGraph.reason,
    }
  }

  return null
}

/**
 * Build a short step-by-step solution draft when missing.
 * Prefers structured deep local draft for MCQ / integer keys.
 * @param {{
 *   text?: string
 *   options?: string[]
 *   correctIndex?: number
 *   correctIndices?: number[]
 *   correctInteger?: number
 *   correctNumerical?: number
 *   answerSource?: AnswerSource
 *   existingSolution?: string
 * }} q
 */
export function generateSolutionDraft(q) {
  const existing = String(q?.existingSolution ?? '').trim()
  if (existing) {
    return {
      solution: existing,
      solutionSource: /** @type {AnswerSource} */ (q.answerSource === 'from_paper' ? 'from_paper' : 'manual'),
      solutionConfidence: 90,
    }
  }

  const hasAnswer =
    q?.correctIndex != null ||
    (Array.isArray(q?.correctIndices) && q.correctIndices.length > 0) ||
    q?.correctInteger != null ||
    q?.correctNumerical != null

  if (hasAnswer) {
    if (stemTooGarbledForSolution(String(q?.text ?? ''), q?.options ?? [])) {
      return {
        solutionSource: 'unknown',
        solutionConfidence: 0,
      }
    }
    const deep = generateDeepSolutionLocal(q)
    if (deep.solution) {
      return {
        solution: deep.solution,
        solutionSource: /** @type {AnswerSource} */ (deep.solutionSource || 'draft'),
        solutionConfidence: deep.solutionConfidence,
        solutionQuality: deep.quality,
      }
    }
  }

  const opts = q?.options ?? []
  const labels = []
  if (q?.correctIndices?.length) {
    for (const i of q.correctIndices) labels.push(`(${String.fromCharCode(65 + i)})`)
  } else if (q?.correctIndex != null) {
    labels.push(`(${String.fromCharCode(65 + q.correctIndex)})`)
  }

  if (q?.correctInteger != null) {
    return {
      solution: `The correct integer answer is $${q.correctInteger}$.`,
      solutionSource: /** @type {AnswerSource} */ (
        q.answerSource === 'from_paper' ? 'from_paper' : 'ai_generated'
      ),
      solutionConfidence: 65,
    }
  }
  if (q?.correctNumerical != null) {
    return {
      solution: `The correct numerical answer is $${q.correctNumerical}$.`,
      solutionSource: /** @type {AnswerSource} */ (
        q.answerSource === 'from_paper' ? 'from_paper' : 'ai_generated'
      ),
      solutionConfidence: 65,
    }
  }

  if (!labels.length) {
    return { solutionSource: 'unknown', solutionConfidence: 0 }
  }

  const optTexts = labels
    .map((lab, i) => {
      const idx =
        q.correctIndices?.length != null && q.correctIndices[i] != null
          ? q.correctIndices[i]
          : q.correctIndex
      const body = String(opts[idx] ?? '').trim()
      return body ? `${lab} ${body}` : lab
    })
    .join('; ')

  const sourceNote =
    q.answerSource === 'from_paper'
      ? 'Answer taken from the printed key on the paper.'
      : q.answerSource === 'ai_generated'
        ? 'Answer suggested by local AI assist — please verify before publish.'
        : 'Confirm this answer before publish.'

  return {
    solution: `**Correct:** ${optTexts}\n\n${sourceNote}`,
    solutionSource: /** @type {AnswerSource} */ (q.answerSource === 'from_paper' ? 'from_paper' : 'ai_generated'),
    solutionConfidence: q.answerSource === 'from_paper' ? 70 : 55,
  }
}

/**
 * Parse printed Match-the-Column / matrix codes into a grid answer key.
 * Supports: `A → P,Q`, `(A)-(P),(Q)`, `A-P,Q`, `Codes: A → 1,2`.
 * Scoped to Codes/Answer sections when present — avoids Column-I math like `(A) -3/2`.
 * @param {string} block
 * @returns {{ matrixAnswerKey: Record<number, number[]>, answerSource: AnswerSource, answerConfidence: number } | null}
 */
export function detectMatrixAnswerKeyFromPaper(block) {
  const full = String(block ?? '').replace(/\r\n/g, '\n')
  if (!full.trim()) return null

  const codesIdx = full.search(
    /\b(?:Codes?|Answer\s*key|Correct\s*(?:matching|codes?)|Matching\s*list)\b/i,
  )
  const scope = codesIdx >= 0 ? full.slice(codesIdx) : full
  const allowDigits = codesIdx >= 0

  /** @type {Record<number, number[]>} */
  const key = {}

  const colTokenToIndex = (tok) => {
    const t = String(tok ?? '')
      .trim()
      .toUpperCase()
      .replace(/[()]/g, '')
    if (!t) return -1
    if (/^[P-T]$/.test(t)) return t.charCodeAt(0) - 80
    if (allowDigits && /^[1-5]$/.test(t)) return Number(t) - 1
    return -1
  }

  const absorbRow = (rowLetter, colsRaw) => {
    const row = rowLetter.toUpperCase().charCodeAt(0) - 65
    if (row < 0 || row > 3) return
    const letterCols = [...String(colsRaw).matchAll(/\(?\s*([P-Tp-t])\s*\)?/g)]
      .map((m) => colTokenToIndex(m[1]))
      .filter((c) => c >= 0 && c <= 4)
    const digitCols =
      allowDigits && !letterCols.length
        ? [...String(colsRaw).matchAll(/\(?\s*([1-5])\s*\)?/g)]
            .map((m) => colTokenToIndex(m[1]))
            .filter((c) => c >= 0 && c <= 4)
        : []
    const cols = letterCols.length ? letterCols : digitCols
    if (!cols.length) return
    key[row] = [...new Set([...(key[row] ?? []), ...cols])].sort((a, b) => a - b)
  }

  // Prefer arrow / "to" forms (safer than bare A-P inside algebra).
  // Do not let col tokens eat newlines — next row needs a line boundary.
  const arrowRe =
    /(?:^|[\n;])\s*\(?\s*([A-Da-d])\s*\)?\s*(?:→|->|⇒|\bto\b|=|:)\s*((?:\(?[ \t]*[P-Tp-t1-5][ \t]*\)?(?:[ \t]*,[ \t]*|[ \t]+|&|\/)*(?:and[ \t]+)*)+)/gi
  let m
  while ((m = arrowRe.exec(scope)) !== null) {
    absorbRow(m[1], m[2].trim())
  }

  // Compact: A-PQ ; B-R  (only inside Codes/Answer section)
  if (codesIdx >= 0) {
    const compact = scope.match(
      /\bCodes?\b[\s:]*([A-Da-d]\s*[-–→:=]\s*[P-Tp-t1-5,\s\(\)]+(?:\s*[,;|/]\s*[A-Da-d]\s*[-–→:=]\s*[P-Tp-t1-5,\s\(\)]+){1,3})/i,
    )
    if (compact?.[1]) {
      const parts = compact[1].split(/[,;|/]+/)
      for (const part of parts) {
        const pm = part.trim().match(/^\(?\s*([A-Da-d])\s*\)?\s*[-–→:=]\s*(.+)$/i)
        if (pm) absorbRow(pm[1], pm[2])
      }
    }
  }

  // Without a Codes header, only accept if ≥2 rows use explicit P–T letters.
  if (codesIdx < 0) {
    const letterOnly = Object.values(key).every((cols) =>
      cols.every((c) => c >= 0 && c <= 4),
    )
    const hasPt = Object.values(key).some((cols) => cols.some((c) => c <= 4))
    if (!letterOnly || !hasPt || Object.keys(key).length < 2) return null
    // Verify matches actually named P–T in scope (not digit-only leftovers)
    if (!/\([P-T]\)|[→:=]\s*[P-T]/i.test(scope)) return null
  }

  if (Object.keys(key).length < 2) return null
  return {
    matrixAnswerKey: key,
    answerSource: 'from_paper',
    answerConfidence: Object.keys(key).length >= 4 ? 90 : 78,
  }
}

/**
 * Fill answer/solution on a passage sub-question from its OCR chunk (no empty-A default).
 * @param {Record<string, unknown>} sq
 * @param {string} [chunk]
 */
export function enrichPassageSubQuestion(sq, chunk = '') {
  const opts = Array.isArray(sq?.options) ? [...sq.options] : ['', '', '', '']
  while (opts.length < 4) opts.push('')
  const block = String(chunk || `${sq?.text ?? ''}\n${opts.join('\n')}`)
  const enriched = enrichParsedWithAnswerProvenance(
    {
      text: String(sq?.text ?? ''),
      options: opts.slice(0, 4),
      correctIndex: sq?.correctIndex != null ? sq.correctIndex : undefined,
      correctIndices: sq?.correctIndices,
      correctInteger: sq?.correctInteger,
      correctNumerical: sq?.correctNumerical,
      solution: sq?.solution,
      answerSource: sq?.answerSource,
      solutionSource: sq?.solutionSource,
    },
    block,
  )
  /** @type {Record<string, unknown>} */
  const out = { ...sq, options: opts.slice(0, 4) }
  if (enriched.correctIndex != null) out.correctIndex = enriched.correctIndex
  else delete out.correctIndex
  if (Array.isArray(enriched.correctIndices) && enriched.correctIndices.length) {
    out.correctIndices = enriched.correctIndices
  }
  if (enriched.correctInteger != null) out.correctInteger = enriched.correctInteger
  if (enriched.correctNumerical != null) out.correctNumerical = enriched.correctNumerical
  if (enriched.solution) out.solution = enriched.solution
  if (enriched.answerSource) out.answerSource = enriched.answerSource
  if (enriched.solutionSource) out.solutionSource = enriched.solutionSource
  return out
}

/**
 * Enrich a parsed question (single or bulk item) with answer/solution provenance.
 * Paper answers win over AI; never overwrite an existing explicit correctIndex from caller
 * unless it came from the same enrich pass.
 * `paperOnly` keeps what the paper prints and stops there: no solving, no drafted solution.
 * @param {Record<string, unknown>} parsed
 * @param {string} [rawBlock]
 * @param {{ paperOnly?: boolean }} [opts]
 */
export function enrichParsedWithAnswerProvenance(parsed, rawBlock = '', opts = {}) {
  const block = String(rawBlock || parsed?.text || '')
  const paperAns = detectAnswerFromPaper(block)
  const paperSol = detectSolutionFromPaper(block)

  /** @type {Record<string, unknown>} */
  const out = { ...parsed }

  // Repair mangled f'/f'' in curve-graph stems before answer logic
  if (looksLikeCurveDerivativeGraphMcq(String(out.text ?? ''))) {
    const fixed = repairDerivativePrimeStemOcr(String(out.text ?? ''), block)
    if (fixed && fixed !== out.text) out.text = fixed
  }

  const optsArr = /** @type {string[]} */ (out.options ?? [])
  const imgsArr = /** @type {(string|null|undefined)[]} */ (out.optionImages ?? [])
  const graphOpts =
    looksLikeCurveDerivativeGraphMcq(String(out.text ?? '')) &&
    (imgsArr.filter(Boolean).length >= 2 ||
      optsArr.filter((o) => String(o ?? '').trim()).length === 0 ||
      optsArr.every((o) => !String(o ?? '').trim() || /graph|attach|diagram/i.test(String(o))))

  // Drop "correct = A" when option A is empty (common OCR / default mistake).
  // Also drop guessed A on derivative+graph MCQs unless a paper key restores it below.
  if (
    out.correctIndex === 0 &&
    ((!String(optsArr[0] ?? '').trim() && !(imgsArr[0])) || graphOpts)
  ) {
    delete out.correctIndex
  }

  const hasAnswer =
    out.correctIndex != null ||
    (Array.isArray(out.correctIndices) && out.correctIndices.length > 0) ||
    out.correctInteger != null ||
    out.correctNumerical != null

  if (!hasAnswer && paperAns.answerSource === 'from_paper') {
    if (paperAns.correctIndices) out.correctIndices = paperAns.correctIndices
    if (paperAns.correctIndex != null) out.correctIndex = paperAns.correctIndex
    if (paperAns.correctInteger != null) out.correctInteger = paperAns.correctInteger
    if (paperAns.correctNumerical != null) out.correctNumerical = paperAns.correctNumerical
    out.answerSource = 'from_paper'
    out.answerConfidence = paperAns.answerConfidence
  } else if (hasAnswer && !out.answerSource) {
    // Already had answer from bulk parseAnswerKey — treat as from paper
    out.answerSource = paperAns.answerSource === 'from_paper' ? 'from_paper' : 'from_paper'
    out.answerConfidence = paperAns.answerConfidence || 85
  }

  if (!out.solution && paperSol.solution) {
    out.solution = paperSol.solution
    out.solutionSource = 'from_paper'
    out.solutionConfidence = paperSol.solutionConfidence
  } else if (out.solution && !out.solutionSource) {
    out.solutionSource = paperSol.solutionSource === 'from_paper' ? 'from_paper' : 'from_paper'
    out.solutionConfidence = paperSol.solutionConfidence || 80
  }

  if (opts.paperOnly === true) {
    if (!out.answerSource) out.answerSource = 'unknown'
    return out
  }

  const stillNoAnswer =
    out.correctIndex == null &&
    !(Array.isArray(out.correctIndices) && out.correctIndices.length) &&
    out.correctInteger == null &&
    out.correctNumerical == null

  if (stillNoAnswer) {
    const kAns = tanInverseKIntegralAnswer(`${String(out.text ?? '')}\n${block}`)
    if (kAns != null) {
      out.correctInteger = kAns
      out.answerSource = 'ai_generated'
      out.answerConfidence = 86
    }
  }

  const stillNoAnswerAfterK =
    out.correctIndex == null &&
    !(Array.isArray(out.correctIndices) && out.correctIndices.length) &&
    out.correctInteger == null &&
    out.correctNumerical == null

  if (stillNoAnswerAfterK) {
    const ocrBlob = `${block}\n${(out.options ?? []).join('\n')}`
    const tooGarbled =
      scoreLocalOcrWeakness(ocrBlob) >= 65 || isUltraLowConfidenceOcr(ocrBlob)
    if (!tooGarbled) {
      const ai = tryAiSolveMcq({
        text: String(out.text ?? ''),
        options: optsArr,
        optionImages: imgsArr,
      })
      if (ai) {
        if (ai.correctIndex != null) out.correctIndex = ai.correctIndex
        out.answerSource = ai.answerSource
        out.answerConfidence = ai.answerConfidence
        if (!out.solution && ai.solution) {
          out.solution = ai.solution
          out.solutionSource = ai.solutionSource
          out.solutionConfidence = ai.answerConfidence
        }
      }
    }
  }

  if (
    !out.solution &&
    (out.answerSource === 'from_paper' || out.answerSource === 'ai_generated') &&
    (out.correctIndex != null ||
      out.correctIndices ||
      out.correctInteger != null ||
      out.correctNumerical != null) &&
    !stemTooGarbledForSolution(String(out.text ?? ''), /** @type {string[]} */ (out.options ?? []))
  ) {
    const draft = generateSolutionDraft({
      text: String(out.text ?? ''),
      options: /** @type {string[]} */ (out.options ?? []),
      correctIndex: /** @type {number|undefined} */ (out.correctIndex),
      correctIndices: /** @type {number[]|undefined} */ (out.correctIndices),
      correctInteger: /** @type {number|undefined} */ (out.correctInteger),
      correctNumerical: /** @type {number|undefined} */ (out.correctNumerical),
      answerSource: /** @type {AnswerSource} */ (out.answerSource || 'unknown'),
    })
    if (draft.solution) {
      out.solution = draft.solution
      out.solutionSource = draft.solutionSource
      out.solutionConfidence = draft.solutionConfidence
    }
  }

  if (!out.answerSource) out.answerSource = 'unknown'
  return out
}

/**
 * Human badge label for UI.
 * @param {AnswerSource | string | undefined} source
 */
export function answerSourceBadgeLabel(source) {
  switch (source) {
    case 'from_paper':
      return 'From paper'
    case 'ai_generated':
      return 'AI-generated'
    case 'draft':
      return 'Draft'
    case 'manual':
      return 'Manual'
    case 'institute':
      return 'Institute'
    default:
      return 'Needs check'
  }
}

/**
 * Solution-specific badge (From paper / AI solution / Draft).
 * @param {string | undefined} source
 * @param {{ quality?: string }} [meta]
 */
export function solutionBadgeLabel(source, meta = {}) {
  if (source === 'from_paper') return 'From paper'
  if (source === 'draft' || meta.quality === 'draft') return 'Draft'
  if (source === 'ai_generated') return 'AI solution'
  if (source === 'manual') return 'Manual'
  if (source === 'institute') return 'Institute solution'
  return 'Needs check'
}
