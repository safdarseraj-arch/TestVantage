/**
 * Solutions-booklet cleanup: publisher advertisements, page headers, and cards whose
 * numbered options or opening quantity were lost. Every restored value comes from the saved scan.
 */

import { mainMatchListsText, readMainMatchLists } from './mainMatchLists.js'

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function bookletKey(text) {
  return String(text ?? '')
    .replace(/\\(?:left|right|mathrm|mathbf|text|textbf)\b/g, '')
    .replace(/\\%/g, '%')
    .replace(/[\s${}~]/g, '')
    .toLowerCase()
}

function words(text) {
  return String(text ?? '')
    .replace(/\\includegraphics(?:\[[^\]]*\])?\{[^}]*\}|!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\\[A-Za-z]+/g, ' ')
    .toLowerCase()
    .match(/[a-z]{3,}/g) || []
}

const QUESTION_MARKER =
  /^[ \t]*(?:\\item\s*\[\s*(?:Q\s*\.?\s*\]\s*(\d{1,3})\s*[.)]?|(\d{1,3})\s*\.\s*\])|Q\s*\.\s*(\d{1,3})\s*[.)]?(?=\s))[ \t]*/gm
const ANSWER_LINE = /^[ \t]*(?:\\item\s*\[\s*\]\s*)?(?:\*\*)?Ans(?:wer)?\.?\s*[:.]?\s*(?:\*\*)?\s*\(?\s*([^\n)]+?)\s*\)?\s*(?:\*\*)?[ \t]*$/im
const OPTION_LINE = /^[ \t]*(?:\\item\s*\[\s*\(?\s*([1-4])\s*\)?\s*\]|\(\s*([1-4])\s*\))[ \t]*(.*)$/
const LIST_WRAPPER = /^[ \t]*\\(?:begin|end)\s*\{(?:itemize|enumerate)\}\s*$/

/** @type {{ ocr: string, blocks: any[], allen: boolean, footerDocs: Set<string>, adPages: Set<string> } | null} */
let cache = null

function indexOcr(ocr) {
  const src = String(ocr ?? '')
  if (cache && cache.ocr === src) return cache
  const blocks = []
  const markers = [...src.matchAll(QUESTION_MARKER)]
  for (let i = 0; i < markers.length; i += 1) {
    const m = markers[i]
    const start = /** @type {number} */ (m.index) + m[0].length
    const end = i + 1 < markers.length ? /** @type {number} */ (markers[i + 1].index) : src.length
    const body = src.slice(start, end)
    const ans = body.match(ANSWER_LINE)
    if (!ans) continue
    const question = body.slice(0, ans.index)
    blocks.push({
      number: Number(m[1] || m[2] || m[3]),
      question,
      answer: ans[1].trim(),
      ...splitQuestion(question),
    })
  }
  const allen =
    /ALLEN/i.test(src) &&
    /Percentile\s+Predictor|For\s+Class\s+\$?12[\s\S]{0,40}Pass\s+Students|TEST\s+PAPER\s+WITH\s+SOLUTION/i.test(src)
  const footerDocs = new Set()
  if (allen) {
    // Allen booklets print the same advertisement banner at the bottom of every page.
    /** @type {Map<string, Set<string>>} */
    const pages = new Map()
    for (const m of src.matchAll(/https?:\/\/cdn\.mathpix\.com\/cropped\/[^\s)}"'<>\]]+/g)) {
      const b = mathpixBox(m[0])
      if (!b || !inAllenFooter(b)) continue
      if (!pages.has(b.id)) pages.set(b.id, new Set())
      pages.get(b.id)?.add(String(b.page))
    }
    for (const [id, set] of pages) {
      if (set.size >= 2) footerDocs.add(id)
    }
  }
  const docs = new Set([...src.matchAll(/cdn\.mathpix\.com\/cropped\/([A-Za-z0-9-]+?)-\d{1,3}\.jpg/g)].map((m) => m[1]))
  const adPages = new Set()
  if (allen) {
    let inAd = false
    for (const line of src.split('\n')) {
      if (inAd && (NEXT_EXAM.test(line) || isQuestionLine(line))) inAd = false
      if (!inAd && startsAdvertisement(line)) inAd = true
      if (!inAd) continue
      for (const m of line.matchAll(/https?:\/\/cdn\.mathpix\.com\/cropped\/[^\s)}"'<>\]]+/g)) {
        const b = mathpixBox(m[0])
        if (b) adPages.add(`${b.id}-${b.page}`)
      }
    }
  }
  cache = { ocr: src, blocks, allen, footerDocs, adPages, oneDoc: docs.size <= 1 }
  return cache
}

/** Scan page numbers equal original page numbers only when the scan picture is in this one scanned file. */
export function bookletScanIsOneFile(ocr, value = '') {
  if (!ocr || !indexOcr(ocr).oneDoc) return false
  const ids = [...String(value).matchAll(/cdn\.mathpix\.com\/cropped\/([A-Za-z0-9-]+?)-\d{1,3}\.jpg/g)].map((m) => m[1])
  return ids.length > 0 && ids.every((id) => String(ocr).includes(id))
}

/** A scan picture that is the booklet's advertisement banner or sits on an advertisement page. */
export function bookletPictureIsAdvertisement(url, ocr) {
  const b = ocr ? mathpixBox(url) : null
  if (!b) return false
  const info = indexOcr(ocr)
  if (!info.allen) return false
  return (info.footerDocs.has(b.id) && inAllenFooter(b)) || (b.page >= 9 && isAllenAdvertisementPage(b, info))
}

/**
 * A lettered list (a)–(d) followed by the actual question and then numbered choices (1)–(4).
 * The list belongs to the question. @returns {{ stem: string, options: string[] } | null}
 */
export function letteredListBeforeNumberedOptions(question) {
  const lines = String(question ?? '').split('\n')
  const letter = /^[ \t]*(?:\\item\s*\[\s*\(?\s*([a-dA-D])\s*[.)]?\s*\)?\s*\]|\(\s*([a-dA-D])\s*\))[ \t]*(.+)$/
  const first = lines.findIndex((l) => letter.test(l))
  if (first < 1) return null
  const one = lines.findIndex((l, i) => i > first && (l.match(OPTION_LINE) || []).slice(1, 3).includes('1'))
  if (one < 0) return null
  const { options } = splitQuestion(lines.slice(one).join('\n'))
  if (!options) return null
  const labels = []
  const body = []
  let tail = []
  for (const l of lines.slice(first, one)) {
    if (LIST_WRAPPER.test(l) || !l.trim()) continue
    const m = l.match(letter)
    if (m) {
      labels.push((m[1] || m[2]).toLowerCase())
      body.push('(' + (m[1] || m[2]) + ') ' + m[3].trim())
      tail = []
    } else {
      body.push(l.trim())
      tail.push(l.trim())
    }
  }
  if (labels.join('') !== 'abcd') return null
  const ask = tail.join(' ')
  if ((ask.match(/[A-Za-z]{2,}/g) || []).length < 4) return null
  const head = lines.slice(0, first).filter((l) => !LIST_WRAPPER.test(l)).join('\n').trim()
  const stem = [head, ...body].join('\n').trim()
  if (!head || hasPicture(stem) || /<smiles|\\begin\{tabular\}/i.test(stem) || /(?:List|Column)\s*[-–]?\s*I/i.test(stem)) return null
  return { stem, options: options.map((o) => o.replace(/\\item\s*\[\s*\]\s*$/, '').trim()) }
}

function mathpixBox(url) {
  const m = String(url).match(/^https?:\/\/cdn\.mathpix\.com\/cropped\/([A-Za-z0-9-]+?)-(\d{1,3})\.jpg\?(\S+)$/)
  if (!m) return null
  const q = new URLSearchParams(m[3].replace(/\\&/g, '&').replace(/&amp;/g, '&'))
  return {
    id: m[1].toLowerCase(),
    page: Number(m[2]),
    y: Number(q.get('top_left_y')),
    h: Number(q.get('height')),
  }
}

function inAllenFooter(b) {
  // 250 DPI A4 page: the banner is printed from about y=2550 to y=2776.
  return b.y >= 2535 && b.y <= 2600 && b.h > 0 && b.y + b.h <= 2810
}

function splitQuestion(question) {
  const lines = String(question).split('\n')
  /** @type {{ line: number, label: number, body: string[] }[]} */
  const found = []
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(OPTION_LINE)
    if (m) {
      const label = Number(m[1] || m[2])
      if (!found.length && label !== 1) continue
      found.push({ line: i, label, body: [m[3]] })
    } else if (found.length && !LIST_WRAPPER.test(lines[i])) {
      found[found.length - 1].body.push(lines[i])
    }
  }
  let options = null
  if (found.length === 4) {
    const labels = found.map((f) => f.label)
    const wrong = labels.filter((label, i) => label !== i + 1).length
    // The printed booklet itself can misprint one label, e.g. (1), (2), (4), (4).
    const ordered = labels.join('') === '1234' || (wrong === 1 && labels[0] === 1 && labels[3] === 4)
    const bodies = found.map((f) => f.body.join('\n').trim())
    if (ordered && bodies.every(Boolean)) options = bodies
  }
  const stem = (found.length ? lines.slice(0, found[0].line) : lines)
    .filter((line) => !LIST_WRAPPER.test(line))
    .join('\n')
    .trim()
  return { stem, options }
}

/** The saved scan block of this booklet question, matched by number and wording. */
export function bookletBlockForCard(q, ocr) {
  if (!q || !ocr) return null
  const n = Number(q.printedNumber || q.questionNumber)
  if (!(n > 0)) return null
  const candidates = indexOcr(ocr).blocks.filter((b) => b.number === n)
  if (!candidates.length) return null
  const cardWords = words(q.text)
  let best = null
  let bestScore = 0
  for (const b of candidates) {
    const bw = words(b.stem)
    if (!cardWords.length || !bw.length) {
      const a = bookletKey(q.text).slice(0, 40)
      if (a.length >= 12 && bookletKey(b.stem).startsWith(a)) return b
      continue
    }
    const set = new Set(bw)
    const head = cardWords.slice(0, 12)
    const score = head.filter((w) => set.has(w)).length / head.length
    if (score > bestScore) {
      best = b
      bestScore = score
    }
  }
  return bestScore >= 0.7 ? best : null
}

const AD_START =
  /(?:RISE\.\s*REPEAT\.\s*RANK\s+UP|JOIN\s+LEADER\s+COURSE|Think\s+JEE\s+\d{4}\s+will\s+be\s+your\s+best\s+shot|Get\s+REAL\s+exam\s+practice\s+for\s+JEE|IIT-JEE\s+Special\s+Books\s+at\s+Your\s+Door|JOIN\s+THE\s+JOURNEY\s+OF\s+LEARNING|DON'T\s+PREPARE\s+HARDER\s+PREPARE\s+RIGHT)/i

function plainLine(line) {
  return String(line)
    .replace(/\\(?:section|subsection|subsubsection)\*?\{/g, '')
    .replace(/\\(?:textbf|mathrm|text)\s*\{/g, '')
    .replace(/[{}*$]/g, '')
    .replace(/^\s*\\item\s*\[\s*\]\s*/, '')
    .replace(/^\s*#+\s*/, '')
    .trim()
}

function startsAdvertisement(line) {
  const p = plainLine(line)
  if (/^For\s+Class\s+12/i.test(p) && /Pass\s+Students/i.test(p)) return true
  return AD_START.test(p) && p.length < 180
}

const NEXT_EXAM =
  /JEE\s*[-–]?\s*MAIN\s+EXAMINATION|JEE\s*\(?\s*ADVANCED\s*\)?\s*[-–]?\s*\d{4}|NEET\s*\(?\s*UG\s*\)?\s*[-–]?\s*\d{4}/i

function isQuestionLine(line) {
  QUESTION_MARKER.lastIndex = 0
  const hit = QUESTION_MARKER.test(line)
  QUESTION_MARKER.lastIndex = 0
  return hit
}

/** Remove trailing advertisement pages. In a whole scan, stop at the next subject or question. */
export function withoutBookletAdvertisements(text, ocr = '', wholeScan = false) {
  const s = String(text ?? '')
  if (!s) return s
  const info = indexOcr(ocr || (wholeScan ? s : ''))
  const allen = info.allen || (/ALLEN/i.test(s) && /Percentile\s+Predictor/i.test(s))
  let changed = false
  const out = []
  const lines = s.split('\n')
  let skipping = false
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (skipping) {
      if (wholeScan && (NEXT_EXAM.test(line) || isQuestionLine(line))) {
        skipping = false
      } else {
        changed = true
        continue
      }
    }
    if (startsAdvertisement(line)) {
      // Only a confirmed publisher advertisement, never an ordinary sentence.
      const tail = lines.slice(i, i + 60).join('\n')
      if (allen || /ALLEN|Buy\s+Now|Leader\s+(?:Online\s+)?Course|mock\s+tests/i.test(tail)) {
        skipping = true
        changed = true
        continue
      }
    }
    const p = plainLine(line)
    // "Predict your JEE Main percentile / Try / ALLEN's FREE Percentile Predictor" is one banner.
    if (/^Try$/i.test(p)) {
      const near = (from, step) => {
        for (let k = from; k >= 0 && k < lines.length; k += step) if (lines[k].trim()) return plainLine(lines[k])
        return ''
      }
      const banner = /Predict\s+your\s+JEE|Percentile\s+Predictor/i
      if (banner.test(near(i - 1, -1)) || banner.test(near(i + 1, 1))) {
        changed = true
        continue
      }
      if (!wholeScan && allen && !near(i + 1, 1) && /Percentile\s+Predictor/i.test(info.ocr)) {
        changed = true
        continue
      }
    }
    if (
      /Predict\s+your\s+JEE.*percentile|ALLEN.*Percentile\s+Predictor|FREE\s+Percentile\s+Predictor/i.test(p) ||
      (allen && /^(?:Check\s+Now|Buy\s+Now|Know\s+more|Enrol(?:l)?\s+Now|Shop\s+Now|ALLEN(?:\s+ONLINE)?)[ \t]*(?:»|>|→)?$/i.test(p)) ||
      /^(?:Check\s+Now|Buy\s+Now|Know\s+more|Enrol(?:l)?\s+Now|Shop\s+Now)[ \t]*(?:»|>|→)?$/.test(p) ||
      (/Percentile\s+Predictor|Predict\s+your\s+JEE|JEE[-–\s]*Main\s+Exam\s+Session|TEST\s+PAPER\s+WITH\s+SOLUTIONS?/i.test(p) &&
        !wholeScan &&
        p.length < 160 &&
        !/\$/.test(line))
    ) {
      changed = true
      continue
    }
    if (
      /^(?:JEE\s*[-–]\s*MAIN\s+EXAMINATION\s*[-–]\s*(?:[A-Z]+\s+)?\d{4}(?:\s*\\\\.*)?|TEST\s+PAPER\s+WITH\s+SOLUTIONS?|\(HELD\s+ON\s+.*\)\s*TIME\s*:.*|JEE\s*[-–]\s*Main\s+Exam\s+Session.*\d{4}.*Shift|SECTION\s*[-–]\s*[A-C]|SPACE\s+FOR\s+ROUGH\s+WORK|ROUGH\s+WORK)$/i.test(p) &&
      !wholeScan
    ) {
      changed = true
      continue
    }
    if (
      !wholeScan &&
      /^(?:This\s+section\s+contains\s+(?:\w+|\d+).*questions?.*|Each\s+question\s+(?:has|carries)\s+.*(?:marks?|options?).*|For\s+each\s+question\s+in\s+this\s+section.*|Full\s+Marks\s*:\s*[+−-]?\d+.*|Negative\s+Marking\s*:.*)$/i.test(p)
    ) {
      changed = true
      continue
    }
    if (allen) {
      const pics = line.match(/\\includegraphics(?:\[[^\]]*\])?\{[^}]+\}|!\[[^\]]*\]\([^)]+\)/g) || []
      let cleaned = line
      for (const pic of pics) {
        const url = (pic.match(/https?:\/\/cdn\.mathpix\.com\/cropped\/[^})\s]+/) || [])[0]
        if (!url) continue
        const b = mathpixBox(url)
        if (!b) continue
        const adPage = b.page >= 9 && isAllenAdvertisementPage(b, info)
        if ((info.footerDocs.has(b.id) && inAllenFooter(b)) || adPage) {
          cleaned = cleaned.replace(pic, '')
        }
      }
      if (cleaned !== line) {
        changed = true
        if (!cleaned.trim()) continue
        out.push(cleaned.trimEnd())
        continue
      }
    }
    out.push(line)
  }
  if (!changed) return s
  const result = out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  return result || (wholeScan ? s : result)
}

/** A picture located inside an advertisement block of the saved scan. */
function isAllenAdvertisementPage(b, info) {
  return info.adPages.has(`${b.id}-${b.page}`)
}

/** Show \% as % where the scan left the LaTeX escape outside a formula. */
export function plainPercentOutsideMath(text) {
  const s = String(text ?? '')
  if (!s.includes('\\%')) return s
  const parts = s.split(/(\$\$[\s\S]*?\$\$|(?<!\\)\$[^$\n]*?(?<!\\)\$|\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\])/g)
  return parts
    .map((part, i) => {
      if (i % 2 === 1) return part
      if (/\\begin\{/.test(part)) return part
      return part.replace(/(^|[^\\])\\%/g, '$1%')
    })
    .join('')
}

function tidyStem(stem) {
  return String(stem ?? '')
    .replace(/^[ \t]*\\item\s*\[\s*([A-E])\s*[.)]?\s*\][ \t]*/gm, '$1. ')
    .replace(/^[ \t]*\\(?:begin|end)\s*\{(?:itemize|enumerate)\}[ \t]*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function hasPicture(value) {
  return /\\includegraphics|!\[[^\]]*\]\(|\/original\/crops\/|cdn\.mathpix\.com/i.test(String(value ?? ''))
}

const optionCode = (o) => String(o ?? '').replace(/^\s*\(\s*[1-4]\s*\)\s*/, '').replace(/[^A-Z]/g, '')

/** The complete match lists this booklet prints for the card, proved by its four answer choices. */
function bookletMatchLists(q, ocr) {
  const n = Number(q.printedNumber || q.questionNumber)
  const options = Array.isArray(q.options) ? q.options.map(optionCode) : []
  if (!(n > 0) || options.length !== 4 || options.some((o) => !o)) return ''
  const hits = indexOcr(ocr).blocks.filter((b) => b.number === n)
  const found = []
  for (const b of hits) {
    if (b.lists === undefined) b.lists = mainMatchListsText(withoutBookletAdvertisements(b.stem, ocr))
    if (!b.lists || !b.options) continue
    if (b.options.every((o, i) => optionCode(o) === options[i])) found.push(b.lists)
  }
  return found.length === 1 ? found[0] : ''
}

const rowKeys = (rows) => rows.map((r) => bookletKey(r).replace(/[^a-z0-9]/g, ''))

/** @returns {string} corrected match-list text, or '' to keep the card's text */
export function bookletMatchListFix(q, ocr = '') {
  const text = String(q?.text ?? '')
  if (!/^\s*Match\b/i.test(text) || hasPicture(text) || /<smiles/i.test(text)) return ''
  const own = readMainMatchLists(text)
  const scan = ocr ? bookletMatchLists(q, ocr) : ''
  if (!scan) {
    // A List-II table that already reads as complete lists is written out, so the card
    // does not keep raw tabular source (2026 Main 23 Jan Q66).
    if (own && (text.includes('\\item') || /\\begin\{tabular\}/.test(text))) return mainMatchListsText(text)
    return ''
  }
  if (!own) return /(?:List|Column)\s*[-–]?\s*I/i.test(text) ? scan : ''
  const printed = readMainMatchLists(scan)
  if (!printed) return mainMatchListsText(text)
  const differs = (a, b) => {
    const x = rowKeys(a)
    const y = rowKeys(b)
    return x.filter((k, i) => k !== y[i] && !k.includes(y[i]) && !y[i].includes(k)).length >= 3
  }
  if (differs(own.left, printed.left) || differs(own.right, printed.right)) return scan
  if ((!own.subI && printed.subI) || (!own.subII && printed.subII)) return scan
  return mainMatchListsText(text)
}

/** Question text between this printed number and the next, even when the booklet printed no Ans. line. */
function bookletQuestionText(ocr, n) {
  if (!(n > 0)) return ''
  const src = String(ocr ?? '')
  const markers = [...src.matchAll(QUESTION_MARKER)]
  const at = markers.findIndex((m) => Number(m[1] || m[2] || m[3]) === n)
  if (at < 0) return ''
  const start = /** @type {number} */ (markers[at].index) + markers[at][0].length
  const end = at + 1 < markers.length ? /** @type {number} */ (markers[at + 1].index) : src.length
  return src.slice(start, end)
}

/**
 * A page crop kept the first line of a printed reaction and dropped the next arrow
 * (JEE Main 23 Jan 2026 Shift 2 Q75: aq. NaOH / Δ → (Q)).
 * @returns {string} the stem with that printed arrow put back, or ''
 */
function stemWithDroppedReactionStep(text, scanQuestion) {
  const have = String(text ?? '')
  if (!/\\includegraphics|\/original\/crops\//.test(have) || /\\xrightarrow\b/.test(have)) return ''
  const scan = String(scanQuestion ?? '')
  const figAt = scan.search(/\\includegraphics|!\[[^\]]*\]\(|cdn\.mathpix\.com\/cropped\//)
  if (figAt < 0) return ''
  const after = scan.slice(figAt)
  const arrow = after.match(/\$\$?\\xrightarrow[\s\S]{0,220}?\$\$?/)
  if (!arrow) return ''
  const line = arrow[0].trim()
  const ask = have
    .replace(/\\includegraphics(?:\[[^\]]*\])?\{[^}]+\}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const probe = ask.slice(0, 24)
  if (probe.length < 16) return ''
  const scanAsk = scan.replace(/\s+/g, ' ')
  if (!scanAsk.includes(probe.slice(0, 16))) return ''
  const arrowAt = scanAsk.indexOf(line.replace(/\s+/g, ' '))
  const askAt = scanAsk.indexOf(probe.slice(0, 16))
  if (arrowAt < 0 || askAt < 0 || arrowAt > askAt) return ''
  return have.replace(/(\\includegraphics(?:\[[^\]]*\])?\{[^}]+\})/, `$1\n${line}`)
}

/** Restore missing opening quantities and broken numbered options from the booklet scan. */
export function restoreBookletCardFromScan(q, ocr = '') {
  if (!q || !ocr) return q
  const lists = bookletMatchListFix(q, ocr)
  if (lists && lists !== q.text) q = { ...q, text: lists }
  const block = bookletBlockForCard(q, ocr)
  const scanQuestion = block?.question || bookletQuestionText(ocr, Number(q.printedNumber || q.questionNumber))
  const continued = stemWithDroppedReactionStep(q.text, scanQuestion)
  if (continued) q = { ...q, text: continued }
  if (!block) return q
  let next = q
  if (String(next.questionType ?? '') === 'single_correct' && Array.isArray(next.options) && next.options.length === 4) {
    if (block.listed === undefined) block.listed = letteredListBeforeNumberedOptions(block.question)
    const listed = block.listed
    const have = bookletKey(next.text)
    if (listed && have.length >= 12 && !hasPicture(next.text) && !/<smiles/i.test(String(next.text))) {
      const whole = bookletKey(listed.stem)
      const sameOptions = listed.options.every((o, i) => bookletKey(o) === bookletKey(next.options[i]))
      if (sameOptions && whole.length > have.length + 20 && whole.startsWith(have)) next = { ...next, text: listed.stem }
      else if (!sameOptions && !listed.options.some((o) => /<smiles/i.test(o) || hasPicture(o))) {
        const rows = listed.stem.split('\n').filter((l) => /^\([a-dA-D]\) /.test(l)).map((l) => bookletKey(l.slice(4)))
        const listAsOptions = rows.length === 4 && rows.every((r, i) => r === bookletKey(next.options[i]))
        if (listAsOptions && whole.startsWith(have.slice(0, 20))) {
          next = { ...next, text: listed.stem, options: [...listed.options], ...answerPatch(next, block.answer) }
        }
      }
    }
  }

  const text = String(next.text ?? '')
  const lead = block.stem.match(/^(\d+(?:\.\d+)?)\s+(\S[\s\S]*)$/)
  if (lead && text.trim() && !/^\s*[\d$]/.test(text)) {
    const sourceRest = lead[2].replace(/\s+/g, ' ').trim()
    const card = text.replace(/\s+/g, ' ').trim()
    const probe = sourceRest.slice(0, Math.min(35, sourceRest.length))
    if (probe.length >= 15 && card.toLowerCase().startsWith(probe.toLowerCase())) {
      next = { ...next, text: `${lead[1]} ${text.trimStart()}` }
    }
  }

  if (String(next.questionType ?? '') !== 'single_correct' || !block.options) return next
  const options = Array.isArray(next.options) ? next.options.map((o) => String(o ?? '')) : []
  const scan = block.options
  const scanHasCode = scan.some((o) => /<smiles>/i.test(o))
  const cardHasPictures = options.some(hasPicture)

  // The lettered statements were saved as answer choices, and the real choices stayed in the stem.
  const statements = [...block.stem.matchAll(
    /(?:^|\n)[ \t]*(?:\\item\s*\[\s*([A-E])\s*[.)]?\s*\]|([A-E])\s*[.)])[ \t]*([^\n]+)/g,
  )].map((m) => ({ label: m[1] || m[2], body: m[3].trim() }))
  const swapped =
    statements.length >= 3 &&
    options.length === 4 &&
    options.every((o, i) => statements[i] && bookletKey(o) === bookletKey(statements[i].body)) &&
    scan.every((o) => bookletKey(next.text).includes(bookletKey(o)))
  if (swapped) {
    return {
      ...next,
      text: tidyStem(block.stem),
      options: [...scan],
      ...answerPatch(next, block.answer),
    }
  }

  const missing = options.length < 4 || options.some((o) => !o.trim())
  const glued = options.some((o) => /\n\s*(?:\\item\s*\[\s*\(?\s*[1-4]\s*\)?\s*\]|\(\s*[1-4]\s*\))\s*\S/.test(o))
  if ((!missing && !glued) || scanHasCode || cardHasPictures || options.length > 4) return next

  // Every saved option fragment must be printed in this question's options.
  const scanKeys = scan.map(bookletKey)
  const fragments = options
    .flatMap((o) => o.split(/\n\s*(?:\\item\s*\[\s*\(?\s*[1-4]\s*\)?\s*\]|\(\s*[1-4]\s*\))\s*/))
    .map((o) => o.replace(/^\s*(?:\\item\s*\[\s*\(?\s*[1-4]\s*\)?\s*\]|\(\s*[1-4]\s*\))\s*/, ''))
    .map(bookletKey)
    .filter(Boolean)
  if (!fragments.length || !fragments.every((f) => scanKeys.includes(f))) return next

  return { ...next, options: [...scan], ...answerPatch(next, block.answer) }
}

function answerPatch(q, answer) {
  const a = String(answer ?? '').trim()
  if (!/^[1-4]$/.test(a)) return {}
  if (q.answerSource && !['institute', 'from_paper', 'unknown'].includes(String(q.answerSource))) return {}
  return { correctIndex: Number(a) - 1 }
}
