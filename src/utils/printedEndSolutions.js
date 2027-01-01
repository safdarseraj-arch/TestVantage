/**
 * Papers that print every answer, or every worked solution, after the last question:
 * "ANSWER KEY" then "1. (B)  2. (C) …", or "SOLUTIONS" / "HINTS & SOLUTIONS" then "1. …  2. …".
 * That part is no question: it is cut off before questions are counted or split, read into a
 * key by question number (one key per subject when the numbering restarts), and put on the
 * cards as printed on the paper.
 */
import { numericChoiceFields, parseLetterAnswerChoices, parseNumericAnswer, parseNumericAnswerChoices } from './answerAlternatives.js'

// FIITJEE Word OCR often glues the heading, subject and keys on one line:
 // "ANSWER KEY MATHEMATICS 1. 2.35 or 2.36 2. 0.5 … PHYSICS 1. …"
// ANSWER KEY / HINTS AND SOLUTIONS = end-of-paper. Bare ANSWERS must not match
// 2017 "Answers for the above questions" boxes. SOLUTIONS must not match
// FIITJEE cover titles ("SOLUTIONS TO JEE (ADVANCED) - 2022").
const HEADING_SRC = String.raw`^[ \t]*(?:\\section\*?\{\s*)?((?:ANSWER\s*KEYS?(?:\s*(?:&|\\&|AND|WITH)\s*(?:SOLUTIONS|EXPLANATIONS|HINTS))?|ANSWERS(?!\s+for\b)(?:\s*(?:&|\\&|AND|WITH)\s*(?:SOLUTIONS|EXPLANATIONS|HINTS))?|HINTS?\s*(?:&|\\&|AND)\s*SOLUTIONS|SOLUTIONS(?!\s+TO\b)|EXPLANATIONS))(?:[ \t]*(?:\\\\[ \t]*)?(PHYSICS|CHEMISTRY|MATHEMATICS|MATHS?|BIOLOGY))?[ \t]*(?:\}[ \t]*)?(?=\s*$|\s+\d|\s)`
const headingRe = () => new RegExp(HEADING_SRC, 'gim')
const SUBJECT_LINE_RE =
  /^[ \t]*(?:\\section\*?\{\s*)?(?:PART\s*[-\u2013\u2014]?\s*(?:IV|I{1,3}|[A-D1-4])\s*[:\-\u2013\u2014]?\s*)?(PHYSICS|CHEMISTRY|MATHEMATICS|MATHS?|BIOLOGY)[ \t]*(?:\}[ \t]*)?$/i
const QUESTION_MARK_RE =
  /\\item\s*\[\s*(?:\*?\s*Q|\]\s*\*?\s*Q\s*\.?\s*\d)|(?:^|\n)[ \t]*(?:\\section\*?\{\s*)?\*?\s*Q\s*\.?\s*\d{1,3}\b|(?:^|\n)[ \t]*(?:\\item\s*\[\s*)?\d{1,3}\s*\.(?:\s*\])?[ \t]+\S/g
const OPTION_D_LINE_RE = /(?:^|\n)[ \t]*(?:\\item\s*\[\s*)?\(\s*D\s*\)/g

const NUM_VAL_SRC = String.raw`(?:\[\s*-?\d+(?:\.\d+)?\s*(?:to|\u2013|\u2014|-)\s*-?\d+(?:\.\d+)?\s*\]|-?\d+(?:\.\d+)?)`
const VALUE_SRC = String.raw`\(\s*[A-D]\s*\)(?:\s*(?:,|&|and)\s*\(\s*[A-D]\s*\))*|[A-D](?:\s*,\s*[A-D])*|${NUM_VAL_SRC}(?:\s+or\s+${NUM_VAL_SRC})*|None`
const VALUE_RE = new RegExp(String.raw`^(?:${VALUE_SRC})$`, 'i')
const KEY_TOKEN_RE = new RegExp(
  String.raw`(?:^|[\s,;|])(?:Q\s*\.?\s*(?:No\.?\s*)?)?(\d{1,3})\s*[.):\-\u2013]\s*(${VALUE_SRC})(?=$|[\s,;|.])`,
  'gm',
)
const SOLUTION_START_RE =
  /^[ \t]*(?:\\item\s*\[\s*)?(?:(?:Q|Sol(?:ution)?|Ans)\s*\.?\s*)?(\d{1,3})\s*(?:[.):]\s*\]?|\])(?=\s|$)/
const ANSWER_LEAD_RE = new RegExp(String.raw`^(?:Ans(?:wer)?s?\s*[.:\-=]?\s*)?(\(\s*[A-D]\s*\)(?:\s*(?:,|&|and)\s*\(\s*[A-D]\s*\))*)(?=\s|$)`, 'i')
const ANSWER_LINE_RE = new RegExp(String.raw`(?:^|\n)[ \t]*Ans(?:wer)?s?\s*[.:\-=]\s*(${VALUE_SRC})[ \t]*(?=\n|$)`, 'i')
const SOLUTION_MARK_RE = /^(?:Sol(?:ution)?|Explanation|Hints?)\s*[.:\-\u2013]?\s*/i

function subjectName(raw) {
  const s = String(raw ?? '').toLowerCase()
  if (/^math/.test(s)) return 'mathematics'
  return ['physics', 'chemistry', 'biology'].includes(s) ? s : ''
}

/** Rows of a key table: a row of numbers over a row of answers, or "N & answer" / "N. & answer" pairs. */
function tabularEntries(tab) {
  const numOfCell = (c) => {
    const m = String(c ?? '').match(/^(\d{1,3})\.?$/)
    return m ? Number(m[1]) : 0
  }
  const rows = tab
    .replace(/\\(?:begin|end)\{tabular\}(?:\[[a-z]\])?(?:\{[^{}]*\})?/g, '')
    .replace(/\\hline/g, '')
    .split(/\\\\/)
    .map((row) => row.split('&').map((cell) => cell.replace(/\$/g, '').trim()))
    .filter((cells) => cells.some(Boolean))
  const out = []
  for (let i = 0; i < rows.length; i += 1) {
    const cells = rows[i]
    const next = rows[i + 1]
    if (cells.every((c) => numOfCell(c) > 0) && next?.length === cells.length && next.every((c) => VALUE_RE.test(c))) {
      cells.forEach((c, k) => out.push({ n: numOfCell(c), value: next[k] }))
      i += 1
      continue
    }
    if (cells.length % 2 === 0) {
      for (let k = 0; k < cells.length; k += 2) {
        const n = numOfCell(cells[k])
        if (n > 0 && VALUE_RE.test(cells[k + 1])) out.push({ n, value: cells[k + 1] })
      }
    }
  }
  return out
}

function keyEntries(text) {
  const out = []
  let rest = String(text)
  for (const tab of rest.match(/\\begin\{tabular\}[\s\S]*?\\end\{tabular\}/g) || []) {
    out.push(...tabularEntries(tab))
    rest = rest.replace(tab, '\n')
  }
  for (const m of rest.matchAll(KEY_TOKEN_RE)) out.push({ n: Number(m[1]), value: m[2].trim() })
  return out
}

/** One printed solution block: a leading "(B)", standalone first-line key ("2.35 or 2.36", "C, D", "None"), or "Ans. (B)" line is the answer, the rest the solution. */
function solutionBlock(content) {
  let s = String(content).replace(/\\(?:begin|end)\{(?:itemize|enumerate)\}/g, '').trim()
  let answer = ''
  const line = s.match(ANSWER_LINE_RE)
  if (line) {
    answer = line[1]
    s = s.replace(line[0], '\n').trim()
  } else {
    const lead = s.match(ANSWER_LEAD_RE)
    if (lead) {
      answer = lead[1]
      s = s.slice(lead[0].length).trim()
    } else {
      const firstNl = s.indexOf('\n')
      const firstLine = (firstNl >= 0 ? s.slice(0, firstNl) : s).trim()
      if (firstLine && VALUE_RE.test(firstLine)) {
        answer = firstLine
        s = firstNl >= 0 ? s.slice(firstNl + 1).trim() : ''
      } else {
        // FIITJEE: "2.35 or 2.36 Let $\\tan …" — key and working on one line.
        const peel = firstLine.match(new RegExp(String.raw`^(${VALUE_SRC})\s+(\S[\s\S]*)$`, 'i'))
        if (peel) {
          answer = peel[1]
          s = `${peel[2]}${firstNl >= 0 ? `\n${s.slice(firstNl + 1)}` : ''}`.trim()
        }
      }
    }
  }
  const solution = s.replace(SOLUTION_MARK_RE, '').replace(/\n{3,}/g, '\n\n').trim()
  return { answer, solution }
}

/** Steps "1. 2. 3." inside a solution are not new blocks; numbering restarts only after a long run. */
function solutionEntries(text) {
  const out = []
  let current = null
  let last = 0
  for (const line of String(text).split('\n')) {
    const m = line.match(SOLUTION_START_RE)
    const n = m ? Number(m[1]) : 0
    if (m && (last === 0 || n === last + 1 || (n === 1 && last >= 8))) {
      if (current) out.push(current)
      current = { n, restart: n === 1 && last > 0, lines: [line.slice(m[0].length)] }
      last = n
      continue
    }
    if (current) current.lines.push(line)
  }
  if (current) out.push(current)
  return out.map((b) => ({ n: b.n, restart: b.restart, ...solutionBlock(b.lines.join('\n')) }))
}

/** @param {string} sectionText */
function readSection(sectionText) {
  /** @type {Map<string, { answer?: string, solution?: string }>} */
  const entries = new Map()
  /** @type {string[]} */
  const subjects = []
  const heads = [...sectionText.matchAll(headingRe())]
  heads.forEach((head, h) => {
    const kind = /SOLUTION|EXPLANATION|HINT/i.test(head[1]) ? 'solutions' : 'key'
    const body = sectionText.slice(head.index + head[0].length, heads[h + 1]?.index ?? sectionText.length)
    /** @type {Array<{ subject: string, text: string }>} */
    const parts = [{ subject: subjectName(head[2]), text: '' }]
    for (const line of body.split('\n')) {
      const subject = line.match(SUBJECT_LINE_RE)
      if (subject) {
        parts.push({ subject: subjectName(subject[1]), text: '' })
        continue
      }
      parts[parts.length - 1].text += `${line}\n`
    }
    let index = 0
    for (const part of parts) {
      if (!part.text.trim()) continue
      if (part.subject && !subjects.includes(part.subject)) subjects.push(part.subject)
      let last = 0
      const rows =
        kind === 'key'
          ? keyEntries(part.text).map((e) => ({ ...e, solution: '' }))
          : solutionEntries(part.text).map((e) => ({ n: e.n, value: e.answer, solution: e.solution, restart: e.restart }))
      for (const row of rows) {
        if (!part.subject && last > 0 && (row.n <= last || row.restart)) index += 1
        last = row.n
        const key = `${part.subject || `#${index}`}:${row.n}`
        const prev = entries.get(key) || {}
        entries.set(key, {
          ...prev,
          ...(row.value && !prev.answer ? { answer: row.value } : {}),
          ...(row.solution && !prev.solution ? { solution: row.solution } : {}),
        })
      }
    }
  })
  return { entries, subjects }
}

let lastIn = ''
/** @type {ReturnType<typeof readEndAnswerSectionOnce>} */
let lastOut = null

/**
 * The answer / solution part printed after the last question, or null.
 * The heading must be a line of its own, at least two questions must come before it, and the
 * part must read as answers (not as more questions with options).
 * @param {unknown} raw
 * @returns {{ questionText: string, sectionText: string, entries: Map<string, { answer?: string, solution?: string }>, subjects: string[] } | null}
 */
export function readEndAnswerSection(raw) {
  const text = String(raw ?? '')
  if (text === lastIn) return lastOut
  lastIn = text
  lastOut = readEndAnswerSectionOnce(text)
  return lastOut
}

/** FIITJEE Word OCR: "ANSWER KEY MATHEMATICS 1. … PHYSICS 1. …" → one subject per line. */
function breakFiitjeeAnswerKeyLines(text) {
  // Mid-line keys: "… (PAPER-1) ANSWER KEY MATHEMATICS 1. …" must start a line for HEADING_SRC.
  const lined = String(text ?? '')
    .replace(/([^\n])[ \t]+((?:ANSWER\s*KEYS?|HINTS?\s*(?:&|AND)\s*SOLUTIONS)\b)/gi, '$1\n$2')
  return lined.replace(
    /\b((?:ANSWER\s*KEYS?|HINTS?\s*(?:&|AND)\s*SOLUTIONS))\b([\s\S]*?)(?=\n[ \t]*(?:---\s*page\s*---|HINTS?\s*(?:&|AND)\s*SOLUTIONS|ANSWER\s*KEYS?)\b|$)/gi,
    (_, head, body) =>
      `${head}\n${String(body)
        .replace(/\s+(PHYSICS|CHEMISTRY|MATHEMATICS|MATHS)\s+(?=\d{1,3}\s*[.)])/gi, '\n$1\n')
        .replace(/^(PHYSICS|CHEMISTRY|MATHEMATICS|MATHS)\s+(?=\d{1,3}\s*[.)])/i, '$1\n')
        .trim()}`,
  )
}

/** Printed question numbers, including Allen "\\item[Q.] 25" and "\\item[26.]". */
const PRINTED_Q_NUM_RE =
  /\\item\s*\[\s*Q\s*\.?\s*\]\s*(\d{1,3})\b|\\item\s*\[\s*(\d{1,3})\s*\.\s*\]|(?:^|\n)[ \t]*(?:Q\s*\.?\s*)?(\d{1,3})\s*[.)](?=\s+\S)/gi

function printedQuestionNumber(m) {
  return Number(m[1] || m[2] || m[3])
}

function highestPrintedQuestionNumber(text) {
  let max = 0
  for (const m of String(text ?? '').matchAll(PRINTED_Q_NUM_RE)) {
    const n = printedQuestionNumber(m)
    if (n > max) max = n
  }
  return max
}

/**
 * An advertisement can print "Answer Key" in the middle of an Allen booklet.
 * The real questions then continue with a higher number and a full stem.
 * A key printed at the end only repeats numbers already seen, as short key lines.
 * @param {string} before
 * @param {string} fromHeading
 */
function questionsContinueAfterHeading(before, fromHeading) {
  const maxBefore = highestPrintedQuestionNumber(before)
  if (maxBefore < 2) return false
  const body = String(fromHeading ?? '')
  for (const m of body.matchAll(PRINTED_Q_NUM_RE)) {
    const n = printedQuestionNumber(m)
    if (!(n > maxBefore)) continue
    const after = body.slice((m.index ?? 0) + m[0].length, (m.index ?? 0) + m[0].length + 180)
    const words = after.match(/[A-Za-z]{3,}/g) || []
    if (words.length >= 6) return true
  }
  return false
}

function readEndAnswerSectionOnce(raw) {
  const text = breakFiitjeeAnswerKeyLines(raw.replace(/\r\n?/g, '\n'))
  if (!new RegExp(HEADING_SRC, 'im').test(text)) return null
  for (const m of text.matchAll(headingRe())) {
    const before = text.slice(0, m.index)
    if ((before.match(QUESTION_MARK_RE) || []).length < 2) continue
    // Mid-booklet "Answer Key" on an ad page is not the end of the paper.
    if (questionsContinueAfterHeading(before, text.slice(m.index))) continue
    let sectionText = text.slice(m.index)
    const kind = /SOLUTION|EXPLANATION|HINT/i.test(m[1] || '') ? 'solutions' : 'key'
    // FIITJEE: ANSWER KEY then HINTS AND SOLUTIONS. Worked solutions print many "(D)" lines
    // that used to reject the whole end section — keep the key table on its own first.
    if (kind === 'key') {
      const afterHead = sectionText.slice(m[0].length)
      const nextSol = afterHead.search(
        /\n[ \t]*(?:HINTS?\s*(?:&|\\&|AND)\s*SOLUTIONS|SOLUTIONS|EXPLANATIONS)\b/i,
      )
      if (nextSol >= 0) {
        const keyOnly = sectionText.slice(0, m[0].length + nextSol)
        const solOnly = sectionText.slice(m[0].length + nextSol)
        const keyRead = readSection(keyOnly)
        const solRead = readSection(solOnly)
        const entries = new Map(keyRead.entries)
        for (const [k, v] of solRead.entries) {
          const prev = entries.get(k) || {}
          entries.set(k, {
            ...prev,
            ...(v.answer && !prev.answer ? { answer: v.answer } : {}),
            ...(v.solution && !prev.solution ? { solution: v.solution } : {}),
          })
        }
        const subjects = [...new Set([...keyRead.subjects, ...solRead.subjects])]
        if (entries.size >= 2) {
          return {
            questionText: before.replace(/\s+$/, ''),
            sectionText: sectionText.trim(),
            entries,
            subjects,
          }
        }
      }
    }
    const read = readSection(sectionText)
    if (read.entries.size < 2) continue
    if ((sectionText.match(OPTION_D_LINE_RE) || []).length >= Math.max(3, read.entries.size / 2)) continue
    return { questionText: before.replace(/\s+$/, ''), sectionText: sectionText.trim(), ...read }
  }
  return null
}

/**
 * Answers and / or worked solutions printed in a file of their own (an answer-key PDF or a
 * solutions booklet). Text before the first "ANSWER KEY" / "SOLUTIONS" heading is the file's
 * title. A file with no such heading is read as worked solutions when most numbered blocks hold
 * working, else as a key ("1. (B)  2. (C) …"). Same shape as {@link readEndAnswerSection}.
 * @param {unknown} raw
 */
export function readAnswerFileSection(raw) {
  const text = String(raw ?? '').replace(/\r\n?/g, '\n').trim()
  if (!text) return null
  const read = (sectionText) => {
    const got = readSection(sectionText)
    return got.entries.size ? { questionText: '', sectionText: sectionText.trim(), ...got } : null
  }
  const head = new RegExp(HEADING_SRC, 'im').exec(text)
  if (head) {
    const found = read(text.slice(head.index))
    if (found) return found
  }
  const asKey = read(`ANSWER KEY\n${text}`)
  const asSolutions = read(`SOLUTIONS\n${text}`)
  if (!asSolutions) return asKey
  const worked = [...asSolutions.entries.values()].filter((e) => String(e.solution ?? '').length >= 20).length
  const keySize = asKey?.entries.size ?? 0
  return worked >= Math.max(1, asSolutions.entries.size / 2) && asSolutions.entries.size >= keySize / 2
    ? asSolutions
    : asKey || asSolutions
}

/** Paper text without the printed answer / solution part at the end. @param {unknown} raw */
export function stripEndAnswerSection(raw) {
  const end = readEndAnswerSection(raw)
  return end ? end.questionText : String(raw ?? '')
}

/** The printed answer / solution part as stored after the paper ('' when there is none). @param {unknown} raw */
export function storedEndAnswerSectionText(raw) {
  const end = readEndAnswerSection(raw)
  return end ? `\n\n${end.sectionText}\n` : ''
}

const ANSWER_FIELDS = [
  'correctIndex',
  'correctIndices',
  'correctInteger',
  'correctNumerical',
  'numericalTolerance',
  'numericalAlternatives',
  'correctIndicesAlternatives',
]

/** Answer fields for one card from a printed value ("(B)", "A, C", "7", "[0.7 to 0.8]"). */
export function endKeyAnswerFields(value, q) {
  const v = String(value ?? '').trim().replace(/\band\b/gi, ',')
  if (/^none$/i.test(v) || /^bonus$/i.test(v) || /^marks\s+to\s+all$/i.test(v)) {
    return { bonusMarksToAll: true }
  }
  if (/^dropped$/i.test(v) || /^(?:zero|no|0)\s+marks?\s+(?:awarded\s+)?to\s+all$/i.test(v)) {
    return { zeroMarksToAll: true }
  }
  const letterSets = parseLetterAnswerChoices(v)
  if (letterSets && (q?.questionType === 'multiple_correct' || letterSets.some((set) => set.length > 1))) {
    return { correctIndices: letterSets[0], correctIndicesAlternatives: letterSets.slice(1) }
  }
  if (/^[\s(),&;A-D]+$/i.test(v)) {
    const letters = [...new Set([...v.toUpperCase().matchAll(/[A-D]/g)].map((m) => m[0].charCodeAt(0) - 65))].sort((a, b) => a - b)
    if (!letters.length) return null
    return letters.length > 1 || q?.questionType === 'multiple_correct' ? { correctIndices: letters } : { correctIndex: letters[0] }
  }
  const choices = parseNumericAnswerChoices(v)
  if (choices) return numericChoiceFields(choices)
  const band = parseNumericAnswer(v.replace(/^\[\s*(-?[\d.]+)\s*-\s*(-?[\d.]+)\s*\]$/, '[$1 to $2]'))
  if (!band) return null
  if (band.tolerance != null) return { correctNumerical: band.value, numericalTolerance: band.tolerance }
  const filledOptions = (Array.isArray(q?.options) ? q.options : []).filter((o) => String(o ?? '').trim()).length
  if (filledOptions >= 2 && Number.isInteger(band.value) && band.value >= 1 && band.value <= 4) {
    return { correctIndex: band.value - 1 }
  }
  return Number.isInteger(band.value) && q?.questionType !== 'numerical'
    ? { correctInteger: band.value }
    : { correctNumerical: band.value }
}

/**
 * The key table and the solutions are often printed apart (key without subjects, solutions under
 * subject lines with running numbers), so one card's answer and solution can sit under two keys.
 */
function entryFor(end, n, subject, seg, numberRun) {
  const keys = [subject && `${subject}:${n}`, end.subjects[seg] && `${end.subjects[seg]}:${n}`, `#${numberRun}:${n}`]
  const named = end.subjects.filter((s) => end.entries.has(`${s}:${n}`))
  if (!subject && named.length === 1) keys.push(`${named[0]}:${n}`)
  let answer = ''
  let solution = ''
  let question = ''
  /** @type {string[]} */
  const used = []
  for (const key of keys) {
    const e = key ? end.entries.get(key) : null
    if (!e || used.includes(key)) continue
    used.push(key)
    answer ||= e.answer || ''
    solution ||= e.solution || ''
    question ||= e.question || ''
  }
  return answer || solution ? { answer, solution, question, keys: used } : null
}

/**
 * The entry for every card (null where the file names none): by printed number, per subject when
 * the numbering restarts.
 * @param {Array<Record<string, any>>} questions
 * @param {{ entries: Map<string, { answer?: string, solution?: string, question?: string }>, subjects: string[] } | null} end
 * @returns {Array<{ answer: string, solution: string, question: string, keys: string[] } | null>}
 */
export function endSectionEntriesForCards(questions, end) {
  if (!end?.entries?.size || !Array.isArray(questions)) return Array.isArray(questions) ? questions.map(() => null) : []
  let seg = 0
  let numberRun = 0
  let prev = 0
  let prevSubject = ''
  return questions.map((q, i) => {
    if (!q || typeof q !== 'object') return null
    const n = Number(q.printedNumber ?? q.questionNumber) || 0
    const subject = subjectName(q.subject)
    const restart = i > 0 && n > 0 && prev > 0 && n <= prev
    if (restart) numberRun += 1
    if (restart || (i > 0 && subject && prevSubject && subject !== prevSubject)) seg += 1
    if (n) prev = n
    if (subject) prevSubject = subject
    if (!n) return null
    // Empty OCR-gap placeholders still take the printed end-key answer/solution.
    return entryFor(end, n, subject, seg, numberRun)
  })
}

/**
 * FIITJEE Word OCR sometimes drops whole stems (Physics Q1–4 / Q14) while the
 * end ANSWER KEY still names them. Insert empty placeholder cards for those
 * printed numbers so the sitting matches the key; never invent stem text.
 * @param {Array<Record<string, any>>} questions
 * @param {{ entries: Map<string, { answer?: string, solution?: string }>, subjects: string[] } | null} end
 */

function guessGapQuestionType(end, subject, n) {
  const entry = end?.entries?.get(`${subject}:${n}`)
  const ans = String(entry?.answer ?? '').trim()
  if (/^-?\d+(?:\.\d+)?(?:\s*or\s*-?\d+(?:\.\d+)?)?$/i.test(ans)) return 'numerical'
  if (/^none$/i.test(ans)) return 'matrix_match'
  if (/^[A-D](?:\s*,\s*[A-D])*$/i.test(ans.replace(/\s+/g, ''))) {
    return ans.replace(/\s+/g, '').includes(',') ? 'multiple_correct' : 'single_correct'
  }
  return 'numerical'
}

export function insertMissingEndKeyPlaceholders(questions, end) {
  const list = Array.isArray(questions) ? questions.slice() : []
  if (!end?.entries?.size || (end.subjects || []).length < 2 || list.length < 2) return list

  /** @type {Array<{ from: number, to: number, subject: string }>} */
  const runs = []
  let start = 0
  let prev = 0
  for (let i = 0; i < list.length; i += 1) {
    const n = Number(list[i]?.printedNumber ?? list[i]?.questionNumber) || 0
    const sub = subjectName(list[i]?.subject)
    const prevSub = subjectName(list[start]?.subject)
    if (
      i > start &&
      ((n > 0 && prev > 0 && n < prev && prev - n >= 4) || (sub && prevSub && sub !== prevSub))
    ) {
      runs.push({ from: start, to: i, subject: subjectName(list[start]?.subject) || end.subjects[runs.length] || '' })
      start = i
    }
    if (n) prev = n
  }
  runs.push({
    from: start,
    to: list.length,
    subject: subjectName(list[start]?.subject) || end.subjects[runs.length] || '',
  })

  /** @type {Array<Record<string, any>>} */
  const out = []
  for (let r = 0; r < runs.length; r += 1) {
    const run = runs[r]
    const cards = list.slice(run.from, run.to)
    const subject = run.subject || end.subjects[r] || ''
    if (!subject || cards.length < 2) {
      out.push(...cards)
      continue
    }
    const present = cards
      .map((q) => Number(q?.printedNumber ?? q?.questionNumber) || 0)
      .filter((n) => n > 0)
    if (!present.length) {
      out.push(...cards)
      continue
    }
    const minPresent = Math.min(...present)
    const maxPresent = Math.max(...present)
    const endNums = [...end.entries.keys()]
      .map((k) => {
        const m = String(k).match(new RegExp(`^${subject}:(\\d+)$`, 'i'))
        return m ? Number(m[1]) : 0
      })
      .filter((n) => n > 0)
    const missing = endNums
      .filter((n) => !present.includes(n) && n <= maxPresent)
      .sort((a, b) => a - b)
    if (!missing.length) {
      out.push(...cards)
      continue
    }
    const byNum = new Map()
    for (const q of cards) {
      const n = Number(q?.printedNumber ?? q?.questionNumber) || 0
      if (n > 0 && !byNum.has(n)) byNum.set(n, q)
    }
    const all = [...new Set([...byNum.keys(), ...missing])].sort((a, b) => a - b)
    for (const n of all) {
      if (byNum.has(n)) out.push(byNum.get(n))
      else {
        out.push({
          text: '',
          options: ['', '', '', ''],
          printedNumber: n,
          // Leave questionNumber / pyqSlot unset — caller renumbers sequential slots.
          subject,
          subjectSource: 'end_key_gap',
          placeholder: true,
          questionType: guessGapQuestionType(end, subject, n),
          chapter: 'General',
          answerSource: 'unknown',
        })
      }
    }
  }
  return out
}

/**
 * Put the end-of-paper answers and solutions on the cards (printed number, per subject when the
 * numbering restarts). A card the key does not name is left as it is; an admin's edit stays.
 * `fillOnly` leaves a card that already has a printed answer or a solution as it is.
 * @param {Array<Record<string, any>>} questions
 * @param {ReturnType<typeof readEndAnswerSection>} end
 * @param {{ fillOnly?: boolean }} [opts]
 */
export function applyEndAnswerSection(questions, end, opts = {}) {
  if (!end?.entries?.size || !Array.isArray(questions)) return questions
  const found = endSectionEntriesForCards(questions, end)
  return questions.map((q, i) => {
    const entry = found[i]
    if (!entry) return q
    const next = { ...q }
    const fields = entry.answer ? endKeyAnswerFields(entry.answer, q) : null
    if (fields && q.adminEdited !== true && !(opts.fillOnly && q.answerSource === 'from_paper')) {
      for (const key of ANSWER_FIELDS) delete next[key]
      Object.assign(next, fields, { answerSource: 'from_paper' })
      // Multi-letter end keys mean MSQ even when the OCR-gap placeholder defaulted to SCQ.
      if (
        Array.isArray(fields.correctIndices) &&
        fields.correctIndices.length > 1 &&
        (!next.questionType || next.questionType === 'single_correct')
      ) {
        next.questionType = 'multiple_correct'
      }
    }
    if (entry.solution && q.adminEdited !== true && q.solutionSource !== 'manual' && !(opts.fillOnly && String(q.solution ?? '').trim())) {
      next.solution = entry.solution
      next.solutionSource = 'from_paper'
    }
    return next
  })
}
