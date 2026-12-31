/**
 * Extra List-I / List-II restore via parseMatchColumnUpload.
 * Kept off extendTruncatedStem so Convert (parseBulkQuestions) does not
 * circular-load JEE_Q_OPENER.
 */

import { parseMatchColumnUpload, looksLikeMatchColumnUpload } from './parseMatchColumnUpload.js'
import { hasOriginalPageCrop } from './mathpixMedia.js'
import { isMatrixGridCard } from './matrixGridPyq.js'
import { cleanMathpixCardText } from './mathpixCleanPipeline.js'
import {
  flattenTabularMatchLists,
  giveOrphanFiguresToThinListIRows,
  parseMatchingListForDisplay,
  rewriteLatexItemLabels,
} from './parseMatchingListDisplay.js'
import { tidyMatchListText } from './matchListTidy.js'
import { mainMatchListsText, readMainMatchLists } from './mainMatchLists.js'

/** Whole words only: "blister copper" is not a List question. */
const MATCH_WORD_RE = /\b(?:match|list|column)/i

/** A table row "P. Lift is accelerating" / "& 1. $d=1.2 m$" (2014 P2 Q20 keeps its lists in a tabular). */
const TABLE_ROW_RE = (labels) => new RegExp(`(?:^|[&\\n]|\\\\\\\\)\\s*[${labels}]\\s*\\.\\s+\\S`, 'm')

function matchQuestionMissingListI(q) {
  const t = String(q?.text ?? '')
  if (!MATCH_WORD_RE.test(t)) return false
  if (/\\begin\{tabular\}/.test(t) && TABLE_ROW_RE('PQRS').test(t)) return false
  return !/\(\s*[PQRSABCD]\s*\)\s+(?!\(\s*[PQRSABCD1-5]\s*\))\S/.test(t)
}

function formatListIFromMatchParse(parsed) {
  if (!parsed?.matrixRows) return ''
  const rows = parsed.matrixRows
    .map((r, i) => {
      const body = String(r ?? '').trim()
      if (!body) return ''
      return `(${['A', 'B', 'C', 'D'][i] || i + 1}) ${body}`
    })
    .filter(Boolean)
  if (rows.length < 2) return ''
  return `List-I\n${rows.join('\n')}`
}

function formatListIIFromMatchParse(parsed) {
  if (!parsed?.matrixCols) return ''
  const labels = Array.isArray(parsed.matrixColLabels) ? parsed.matrixColLabels : []
  const rows = parsed.matrixCols
    .map((c, i) => {
      const body = String(c ?? '').trim()
      if (!body) return ''
      return `${labels[i] || `(${i + 1})`} ${body}`.trim()
    })
    .filter(Boolean)
  if (rows.length < 2) return ''
  return `List-II\n${rows.join('\n')}`
}

function hasListTwo(text) {
  const t = String(text ?? '')
  const firstRow = t.search(/(?:^|\n)[ \t]*\(\s*P\s*\)/)
  if (firstRow >= 0 && new Set([...t.slice(firstRow).matchAll(/\n[ \t]*\(\s*([1-5])\s*\)/g)].map((m) => m[1])).size >= 2) {
    return true
  }
  const romanII = new Set(
    [...t.matchAll(/(?:^|\n)[ \t]*\(\s*(I{1,3}|IV)\s*\)/g)].map((m) => m[1]),
  ).size
  if (romanII >= 2 && /(?:List|Column)\s*[-–]?\s*II\b/i.test(t)) return true
  return (
    /(?:List|Column)\s*[-–]?\s*II\b/i.test(t) &&
    (/\(\s*[1-5]\s*\)/.test(t) ||
      /\(\s*[PQRS]\s*\)/.test(t) ||
      /\(\s*(?:I{1,3}|IV)\s*\)/.test(t) ||
      (/\\begin\{tabular\}/.test(t) && TABLE_ROW_RE('1-5').test(t)))
  )
}

/** The next part / section heading ends the window: its words are never list rows. */
const PAPER_HEADING_RE = /\n\s*(?:\\section\*?\{\s*)?(?:PART|SECTION)\s*[-–]?\s*(?:\d|[IVX]+)\b/i

/** Bare `\multicolumn` leftovers after unwrapReactionStepTables (Main Q36 → `2|c|List-I`). */
function looksLikeStrippedMatchShell(text) {
  return /\d+\s*\|\s*[lcr]+\s*\|\s*List/i.test(String(text ?? ''))
}

/**
 * Main Match List stem cut after the List-I heading (or with no A–D / Roman rows).
 * OCR still has the tabular; rebuildMatchListStemFromOcr must run.
 * @param {unknown} text
 */
export function looksLikeTruncatedMainMatchList(text) {
  const t = String(text ?? '')
  if (!/Match\s+List/i.test(t) && !/(?:List|Column)\s*[-–]?\s*I(?!I)\b/i.test(t)) return false
  if (/\\begin\{tabular\}/i.test(t)) return false
  const labeledAbcd =
    (t.match(/(?:^|\n)\s*(?:\(\s*[A-D]\s*\)|[A-D]\.)\s+\S/g) || []).length
  const romanIi = (t.match(/\(\s*(?:I{1,3}|IV)\s*\)/g) || []).length
  const arabicIi = (t.match(/(?:^|\n)\s*\(\s*[1-5]\s*\)\s+\S/g) || []).length
  const pqrs = (t.match(/(?:^|\n)\s*\(\s*[PQRS]\s*\)\s+\S/g) || []).length
  // "Match List I with List II\n\nList-I" has headings but no row bodies.
  return labeledAbcd < 2 && romanIi < 2 && arabicIi < 2 && pqrs < 2
}

/**
 * OCR window for one printed Match List card (`\\item[N.]` / `*N.`).
 * @param {string} src
 * @param {number} printed
 */
function matchListOcrWindow(src, printed) {
  const n = Number(printed)
  if (!(n > 0)) return ''
  // Paper order (`\\item[16.]`) or subject order (`\\item[Q.] 16 Match…`, 2023 P1 Chem).
  const re = new RegExp(
    String.raw`\\item\s*\[\s*${n}\s*\.?\s*\]|\\item\s*\[\s*Q\s*\.?\s*\]\s*${n}\b|(?:^|\n)\s*(?:\\item\s*\[\s*\]\s*)?\*?\s*${n}\s*\.|(?:^|\n)[ \t]*Q\s*\.\s*${n}(?=[ \t]+Match)`,
    'gi',
  )
  const m = re.exec(src)
  if (!m || m.index == null) return ''
  const start = m.index
  const tail = src.slice(start + m[0].length)
  // Cut before the next question; keep option rows that sit above Ans./Sol.
  const nextQ = tail.search(
    /\n\s*(?:\\item\s*\[[^\]]*\]\s*)?(?:\*\s*)?\d{1,3}\s*\.|\\item\s*\[\s*(?:\d{1,3}|Q)\s*\.?\]/i,
  )
  let chunk = nextQ > 40 ? src.slice(start, start + m[0].length + nextQ) : src.slice(start, start + 3500)
  const ansAt = chunk.search(/\n\s*Ans\.\s*\(/i)
  if (ansAt > 80) chunk = chunk.slice(0, ansAt)
  // Drop the item wrapper so flatten sees the tabular body.
  return chunk.replace(/^[\s\S]*?(?=Match\s+(?:the|each|List))/i, '')
}

/**
 * Rebuild a Match List stem from the OCR tabular window (Main Q36/Q65).
 * @param {string} text
 * @param {string} src
 * @param {number} [printed]
 */
function rebuildMatchListStemFromOcr(text, src, printed = 0) {
  let window = matchListOcrWindow(src, printed)
  if (!window) {
    // Fall back: distinctive row text (Ziegler / Maxwell) near Match List.
    const distinctive = String(text).match(
      /Ziegler catalyst|Wilkinson catalyst|Ampere\s*-?\s*Maxwell|Gauss['’]?\s*law for electricity/i,
    )
    if (distinctive) {
      const at = src.indexOf(distinctive[0])
      if (at >= 0) {
        const back = src.lastIndexOf('Match List', at)
        const start = back >= 0 ? back : Math.max(0, at - 200)
        const next = src.slice(start + 40).search(/\n\s*(?:\\item\s*\[[^\]]*\]\s*)?(?:\*\s*)?\d{1,3}\s*\.|Ans\.\s*\(/i)
        window = next > 80 ? src.slice(start, start + 40 + next) : src.slice(start, start + 3200)
      }
    }
  }
  if (!window) return ''
  const main = mainMatchListsText(window.split(/\n\s*(?:\\begin\{itemize\}\s*)?(?:\\item\s*\[\s*\(1\)\s*\]|\(1\)\s*\(?A)/)[0])
  if (main) return main
  // multirow[t]{(S)![](…)} smash must heal before flatten (2023 P1 Chem Q16).
  const flat = tidyMatchListText(
    rewriteLatexItemLabels(flattenTabularMatchLists(cleanMathpixCardText(window))),
  )
  const parsed = parseMatchingListForDisplay(flat)
  if (!parsed?.listI?.length || parsed.listI.length < 2) return ''
  if (!parsed.listII?.length || parsed.listII.length < 2) return ''
  const intro = String(parsed.intro || 'Match List I with List II').trim()
  const titleI = parsed.listITitle || 'List-I'
  const titleII = parsed.listIITitle || 'List-II'
  const blockI = parsed.listI.map((r) => `${r.label} ${String(r.text ?? '').trim()}`.trim()).join('\n')
  const blockII = parsed.listII.map((r) => `${r.label} ${String(r.text ?? '').trim()}`.trim()).join('\n')
  let outro = String(parsed.outro || '').trim()
  // Keep the "Choose the correct answer…" line; drop glued (1)(2)(3)(4) option rows from the stem.
  outro = outro
    .replace(/(?:^|\n)\s*\(\s*[1-4]\s*\)\s+[A-D]\s*[-–].*$/gim, '')
    // Main Maxwell style: (1) (A) - (II), (B) - (III), …
    .replace(/(?:^|\n)\s*\(\s*[1-4]\s*\)\s+\(\s*[A-D]\s*\)\s*[-–].*$/gim, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return [intro, `${titleI}\n${blockI}`, `${titleII}\n${blockII}`, outro].filter(Boolean).join('\n\n').trim()
}

/** Pull "(1) A-IV…" or "(1) (A) - (II)…" rows from the OCR window. */
function matchOptionsFromOcrWindow(src, printed) {
  const window = matchListOcrWindow(src, printed)
  if (!window) return null
  const compact = [...window.matchAll(/(?:^|\n)\s*\(\s*([1-4])\s*\)\s*([A-D]\s*[-–][^\n]+)/gi)]
  const paired = [
    ...window.matchAll(
      /(?:^|\n)\s*\(\s*([1-4])\s*\)\s*((?:\(\s*[A-D]\s*\)\s*[-–]\s*\(\s*(?:I{1,3}|IV)\s*\)\s*,?\s*){2,})/gi,
    ),
  ]
  const rows = compact.length >= 4 ? compact : paired
  if (rows.length < 4) return null
  /** @type {string[]} */
  const opts = ['', '', '', '']
  for (const m of rows) {
    const i = Number(m[1]) - 1
    if (i >= 0 && i < 4 && !opts[i]) opts[i] = String(m[2]).replace(/\s+/g, ' ').trim()
  }
  return opts.every(Boolean) ? opts : null
}

/**
 * If heal still left a match card without List-I or List-II, parse the OCR
 * window with the shared match-column parser. Never invents rows.
 * @param {object} q
 * @param {unknown} source
 */
/**
 * List-I reaction-row crops were dumped after the table / onto List-II while List-I
 * rows still show thin text (2023 P1 Chem Q16 / paper Q50). Rebuild from the OCR
 * tabular so (Q)(R)(S) keep the paper-aligned Mathpix row crops.
 * @param {unknown} text
 */
export function matchListFiguresStolenOntoListII(text) {
  const t = String(text ?? '')
  if (!/(?:List|Column)\s*[-–]?\s*I/i.test(t) || !/(?:List|Column)\s*[-–]?\s*II/i.test(t)) return false
  const figRe = /\\includegraphics(?:\[[^\]]*\])?\{[^}]+\}|!\[[^\]]*\]\([^)]+\)/gi
  const urls = t.match(figRe) || []
  if (urls.length < 1) return false

  // (S) cell / sequential row: remnant text, no figure before the next row / & / List-II.
  const sCell = t.match(
    /\(\s*S\s*\)([\s\S]{0,420}?)(?=\(\s*[PQR1-5]\s*\)|(?:^|\n)\s*(?:List|Column)\s*[-–]?\s*II\b|&\s*\(\s*[1-5]\s*\)|\\end\{tabular\})/i,
  )
  const sBody = String(sCell?.[1] ?? '')
  const sHasFig = figRe.test(sBody)
  figRe.lastIndex = 0
  // A missing (S) cell is not a thin (S) row. Empty body used to look thin and
  // rebuild a card that had already been cropped from the page (2020 P1 Q24).
  const sLooksThin =
    Boolean(sCell) &&
    !sHasFig &&
    (/\(\s*single enantiomer\s*\)|single enantiomer/i.test(sBody) ||
      (/\\xrightarrow/i.test(sBody) && sBody.replace(/\$[^$]*\$/g, '').trim().length < 80) ||
      !sBody.replace(/[\s$\\&]/g, '').trim())

  const trailingAfterTable =
    /\\end\{tabular\}[\s\S]{0,200}?(?:\\includegraphics|!\[[^\]]*\]\()/i.test(t) ||
    /(?:List|Column)\s*[-–]?\s*II[\s\S]+?(?:\\includegraphics(?:\[[^\]]*\])?\{[^}]+\}|!\[[^\]]*\]\([^)]+\))\s*$/i.test(
      t,
    )
  const gluedOnListII =
    /\(\s*[1-5]\s*\)[^\n]{0,80}?(?:Mixture of (?:diastereomers|enantiomers|structural isomers)|Inversion|Retention)[\s\S]{0,120}?(?:\\includegraphics|!\[[^\]]*\]\()/i.test(
      t,
    )

  // Text names on (Q)/(R) while 2+ row crops sit after the table → paper alignment lost.
  const qRAreText =
    /\(\s*Q\s*\)[^&\n]{8,120}?\\xrightarrow/i.test(t) &&
    /\(\s*R\s*\)[^&\n]{8,120}?\\xrightarrow/i.test(t) &&
    !/\(\s*Q\s*\)[^&]*?(?:\\includegraphics|!\[[^\]]*\]\()/i.test(t) &&
    !/\(\s*R\s*\)[^&]*?(?:\\includegraphics|!\[[^\]]*\]\()/i.test(t)
  const misalignedReactionRows = trailingAfterTable && qRAreText && urls.length >= 2

  return (sLooksThin && (trailingAfterTable || gluedOnListII)) || misalignedReactionRows
}

/**
 * True when OCR still has figure rows for (Q)/(R)/(S) but the card shows KaTeX
 * reaction names on (Q) (partial heal left paper alignment wrong).
 * @param {object} q
 * @param {unknown} source
 */
export function matchListKatexWhereOcrHasRowCrops(q, source) {
  const text = String(q?.text ?? '')
  const src = String(source ?? '')
  if (!text || src.length < 40) return false
  if (hasOriginalPageCrop(text) || hasOriginalPageCrop(q?.passageText)) return false
  if (!/\(\s*Q\s*\)[^&\n]{8,160}?\\xrightarrow/i.test(text)) return false
  if (/\(\s*Q\s*\)[^&\n]{0,160}?(?:\\includegraphics|!\[[^\]]*\]\()/i.test(text)) return false
  const printed = Number(q?.printedNumber ?? q?.questionNumber ?? q?.pyqSlot) || 0
  const ocrWindow = matchListOcrWindow(src, printed)
  if (!ocrWindow) return false
  return /(?:\\includegraphics|!\[[^\]]*\]\()[^)]*(?:Q|R|S)|(?:\(\s*[QRS]\s*\))\s*(?:\\includegraphics|!\[)/i.test(
    ocrWindow,
  )
}

/**
 * Shared heal / Auto-fix / Approve gate: List-I paper alignment is wrong.
 * @param {object} q
 * @param {unknown} [source]
 */
export function matchListPaperAlignmentBroken(q, source = '') {
  if (!q || typeof q !== 'object' || q.placeholder === true || isMatrixGridCard(q)) return false
  const text = String(q.text ?? '')
  if (matchListFiguresStolenOntoListII(text)) return true
  return matchListKatexWhereOcrHasRowCrops(q, source)
}

/**
 * Move orphan List-I row crops from after the table / List-II back onto (Q)/(R)/(S).
 * Persists the same placement the review page already shows via sanitize.
 * @param {string} text
 */
function persistOrphanListIRowCrops(text) {
  const raw = String(text ?? '')
  if (!/(?:List|Column)\s*[-–]?\s*I/i.test(raw)) return raw
  if (!/\\includegraphics|!\[[^\]]*\]\(/.test(raw)) return raw
  const flat = flattenTabularMatchLists(raw)
  const aligned = giveOrphanFiguresToThinListIRows(flat)
  return aligned || raw
}

/**
 * @param {object} q
 * @param {string} text
 * @param {unknown} [options]
 */
function finishMatchListCard(q, text, options) {
  const aligned = persistOrphanListIRowCrops(text)
  const opts = options !== undefined ? options : q.options
  if (aligned === String(q.text ?? '') && opts === q.options) return q
  return {
    ...q,
    text: aligned,
    ...(opts !== q.options ? { options: opts } : {}),
    cleanStatus: undefined,
    cleanNotes: undefined,
  }
}

export function enrichMatchListsFromOcr(q, source) {
  if (!q || typeof q !== 'object' || q.placeholder === true || isMatrixGridCard(q)) return q
  const src = String(source ?? '')
  let text = String(q.text ?? '').trim()
  if (!text) return q
  // A complete JEE Main table already holds both lists. Every such question opens with the
  // same words, so searching the scan by them would copy another question's rows.
  if (readMainMatchLists(text)) return q
  // Even without OCR, persist orphan→row placement so storage matches the preview.
  if (src.length < 40) return finishMatchListCard(q, text)
  if (hasOriginalPageCrop(text) || hasOriginalPageCrop(q.passageText)) return finishMatchListCard(q, text)

  const stripped = looksLikeStrippedMatchShell(text)
  const truncatedMain = looksLikeTruncatedMainMatchList(text)
  const stolenFigs = matchListFiguresStolenOntoListII(text)
  const printed = Number(q.printedNumber ?? q.questionNumber ?? q.pyqSlot) || 0
  // Truncated Main stems ("Match List…\n\nList-I") rebuild from the OCR tabular (Q36/Q65).
  // Stolen List-I crops on List-II (2023 P1 Chem Q16) also rebuild from the scan window.
  // Do NOT rebuild every complete "Match List" card that already has Arabic List-II —
  // that rewrote good tabular stems from a weaker OCR window (2014 P2 Q20).
  if (stripped || truncatedMain || stolenFigs) {
    const rebuilt = rebuildMatchListStemFromOcr(text, src, printed)
    if (rebuilt && (stripped || truncatedMain || stolenFigs || rebuilt.length >= 80)) {
      const fromOcr = matchOptionsFromOcrWindow(src, printed)
      return finishMatchListCard(q, rebuilt, fromOcr || q.options)
    }
  }

  // Even after a partial local heal left (S) as a figure, rebuild when OCR still has
  // figure rows for (Q)/(R) and the card shows KaTeX names instead (paper alignment).
  if (matchListKatexWhereOcrHasRowCrops(q, src)) {
    const rebuilt = rebuildMatchListStemFromOcr(text, src, printed)
    if (rebuilt && /\\includegraphics|!\[/.test(rebuilt) && rebuilt.length >= 80) {
      return finishMatchListCard(q, rebuilt, q.options)
    }
  }

  const needI = matchQuestionMissingListI({ text, options: q.options })
  const needII = MATCH_WORD_RE.test(text) && !hasListTwo(text)
  if (!needI && !needII) return finishMatchListCard(q, text)
  const rowP = text.match(/\(\s*P\s*\)\s+[^\n]{8,70}/)
  const distinctive = text.match(
    /(?:One mole of a|Four identical thin|A light ray is incident|The circuit shown in the figure|Let\s+\$\\alpha|Based on VSEPR|List-I contains various reaction sequences and List-II contains the possible|List-I contains various reaction sequences and List-II contains different phenolic|Among the following phenolic|In a conductometric)[^\n]{0,40}/i,
  )
  const probe = String(rowP?.[0] || distinctive?.[0] || text.replace(/\$+/g, '').replace(/\s+/g, ' ').trim().slice(0, 72))
  const idx = probe.length >= 12 ? src.indexOf(probe) : -1
  // "Match List I with List II" opens many questions in one paper.
  const shared = idx >= 0 && /^Match\b/i.test(probe) && src.indexOf(probe.slice(0, 20), idx + 1) >= 0
  if (shared || (idx < 0 && /^Match\s+(?:the\s+)?List/i.test(text) && (src.match(/Match\s+(?:the\s+)?List/gi) || []).length > 1)) {
    const rebuilt = rebuildMatchListStemFromOcr(text, src, printed)
    return rebuilt && readMainMatchLists(rebuilt) ? finishMatchListCard(q, rebuilt) : finishMatchListCard(q, text)
  }
  // List-II lives after this stem. Do not scan the previous item (that
  // glued a gas List-II onto a light-ray card).
  const from = idx >= 0 ? (needII && !needI ? idx : Math.max(0, idx - 3500)) : 0
  const rawWindow = idx >= 0 ? src.slice(from, idx + 2400) : src.slice(0, 8000)
  const nextStem = rawWindow.slice(needII && !needI ? 24 : 0).search(
    /\b(?:Four identical|A light ray is incident|A thin uniform rod|One mole of a|The circuit shown in the figure|Based on VSEPR|List-I contains various reaction sequences and List-II contains the possible|List-I contains various reaction sequences and List-II contains different phenolic|Among the following phenolic|In a conductometric)\b/i,
  )
  let window =
    nextStem > 40 ? rawWindow.slice(0, (needII && !needI ? 24 : 0) + nextStem) : rawWindow
  const heading = idx >= 0 ? window.slice(idx - from).search(PAPER_HEADING_RE) : -1
  if (heading > 0) window = window.slice(0, idx - from + heading)
  if (!looksLikeMatchColumnUpload(window) && !looksLikeMatchColumnUpload(text)) {
    return finishMatchListCard(q, text)
  }
  const parsed = parseMatchColumnUpload(window.length > 80 ? window : text)
  if (!parsed) return finishMatchListCard(q, text)
  if (needI) {
    const block = formatListIFromMatchParse(parsed)
    if (block && !/\(\s*[PQRSABCD]\s*\)\s+(?!\(\s*[PQRSABCD1-5]\s*\))\S/.test(text)) {
      const emptyI = text.search(/(?:^|\n)\s*(?:List|Column)\s*[-–]?\s*I(?!I)\b/i)
      const ii = text.search(/(?:^|\n)\s*(?:List|Column)\s*[-–]?\s*II\b/i)
      if (emptyI >= 0) {
        text = `${text.slice(0, emptyI).trim()}\n\n${block}\n\n${ii > emptyI ? text.slice(ii).trim() : ''}`.trim()
      } else if (ii >= 0) {
        text = `${text.slice(0, ii).trim()}\n\n${block}\n\n${text.slice(ii).trim()}`
      } else {
        text = `${text}\n\n${block}`
      }
    }
  }
  if (needII || !hasListTwo(text)) {
    const blockII = formatListIIFromMatchParse(parsed)
    if (blockII && !hasListTwo(text)) text = `${text.trim()}\n\n${blockII}`
  }
  return finishMatchListCard(q, text)
}
