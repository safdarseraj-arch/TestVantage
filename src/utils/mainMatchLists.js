/**
 * JEE Main match questions: List-I rows A–D and List-II rows I–IV, printed as a
 * four-column table or as two lists. Only a complete, unambiguous set is read.
 */

const LEFT = ['A', 'B', 'C', 'D']
const RIGHT = ['I', 'II', 'III', 'IV']
const PICTURE = /\\includegraphics|!\[[^\]]*\]\(|<smiles|\/original\/crops\/|cdn\.mathpix/i
const HEAD_I = /^[ \t]*(?:List|Column)[ \t]*[-–]?[ \t]*I(?![A-Za-z])[ \t]*:?[ \t]*(.*)$/i
const HEAD_II = /^[ \t]*(?:List|Column)[ \t]*[-–]?[ \t]*II(?![A-Za-z])[ \t]*:?[ \t]*(.*)$/i
const ROW = /^[ \t]*(?:\\item\s*\[\s*\(?\s*(IV|I{1,3}|[A-D])\s*[.)]?\s*\)?\s*\]|\(\s*(IV|I{1,3}|[A-D])\s*\)|(IV|I{1,3}|[A-D])\s*[.)])[ \t]*(.*)$/
const OUTRO = /^[ \t]*(?:Choose|Select)\s+the\s+(?:correct|most\s+appropriate|right)\b/i
const WRAPPER = /\\(?:begin|end)\s*\{(?:itemize|enumerate)\}/g

function unbold(s) {
  return String(s ?? '')
    .replace(/\\(?:textbf|textit|underline)\s*\{([^{}]*)\}/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
}

function unwrapMulti(s) {
  let out = String(s)
  for (let i = 0; i < 4; i += 1) {
    const next = out.replace(/\\multicolumn\s*\{\s*\d\s*\}\s*\{[^{}]*\}\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g, '$1')
    if (next === out) break
    out = next
  }
  return out
}

const flat = (s) => String(s ?? '').replace(/\s+/g, ' ').trim()

function subtitle(s) {
  let t = flat(unbold(s)).replace(/^[:\-–]\s*/, '').replace(/\s*:$/, '')
  if (/^\([^()]*\)$/.test(t)) t = t.slice(1, -1).trim()
  return t
}

function okSubtitle(t) {
  if (!t) return true
  return t.length <= 80 && !/[$\\&{}]/.test(t) && /[A-Za-z]{2}/.test(t) && !/\b(?:List|Column)\s*[-–]?\s*I/i.test(t)
}

function label(cell) {
  const t = flat(unbold(cell)).replace(/^\$\s*(?:\\mathrm\s*)?\{?\s*([A-Z]+)\s*\}?\s*\$/, '$1')
  const m = t.match(/^\(?\s*(IV|I{1,3}|[A-D])\s*[.)]?\s*\)?\.?$/)
  return m ? m[1] : ''
}

function okRow(t) {
  if (!t) return false
  if (/\\(?:hline|item|multicolumn|multirow)|\\(?:begin|end)\{(?:tabular|itemize|enumerate|table)\}/.test(t)) return false
  if (/(?<!\\)&/.test(t)) return false
  return (t.replace(/\\\$/g, '').match(/\$/g) || []).length % 2 === 0
}

function finish(intro, subI, subII, left, right, outro) {
  const head = flat(unbold(intro).replace(WRAPPER, ' '))
  const tail = flat(unbold(outro).replace(WRAPPER, ' '))
  if (!/^Match\b/i.test(head) || head.length > 120 || /[$\\]/.test(head)) return null
  if (tail && (!OUTRO.test(tail) || tail.length > 120 || /[$\\]/.test(tail))) return null
  if (!okSubtitle(subI) || !okSubtitle(subII)) return null
  const a = left.map(flat)
  const b = right.map(flat)
  if (a.length !== 4 || b.length !== 4 || ![...a, ...b].every(okRow)) return null
  return { intro: head, subI, subII, left: a, right: b, outro: tail }
}

function readTable(text) {
  const m = text.match(/\\begin\{tabular\}(?:\[[^\]]*\])?\s*\{(?:[^{}]|\{[^{}]*\})*\}([\s\S]*?)\\end\{tabular\}/)
  if (!m) return null
  const before = text.slice(0, m.index)
  const after = text.slice(/** @type {number} */ (m.index) + m[0].length)
  if (/\\begin\{(?:tabular|table)\}|\\end\{table\}/.test(before + after)) return null
  const rows = unwrapMulti(m[1])
    .replace(/\\hline/g, ' ')
    .split(/\\\\/)
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => r.split(/(?<!\\)&/).map((c) => flat(c)))
  const left = []
  const right = []
  let subI = ''
  let subII = ''
  let headed = false
  for (const cells of rows) {
    if (!left.length && cells.length === 4 && label(cells[0]) !== 'A' && !label(cells[0]) && !label(cells[2])) {
      if (cells[0] || cells[2]) return null
      const r = readHead(cells[1], cells[3], headed)
      if (!r) return null
      subI = flat(`${subI} ${r[0]}`)
      subII = flat(`${subII} ${r[1]}`)
      headed = true
      continue
    }
    if (!left.length && cells.length === 2) {
      const r = readHead(cells[0], cells[1], headed)
      if (!r) return null
      subI = flat(`${subI} ${r[0]}`)
      subII = flat(`${subII} ${r[1]}`)
      headed = true
      continue
    }
    const i = left.length
    if (cells.length !== 4 || i > 3 || label(cells[0]) !== LEFT[i] || label(cells[2]) !== RIGHT[i]) return null
    left.push(cells[1])
    right.push(cells[3])
  }
  return finish(before, subtitle(subI), subtitle(subII), left, right, after)
}

function readHead(a, b, headed) {
  const x = flat(unbold(a))
  const y = flat(unbold(b))
  const one = x.match(HEAD_I)
  const two = y.match(HEAD_II)
  if (one && two) return [one[1], two[1]]
  if (headed && !one && !two) return [x, y]
  return null
}

function readSide(lines, labels) {
  const sub = []
  const rows = []
  for (const line of lines) {
    const m = line.match(ROW)
    if (m) {
      if ((m[1] || m[2] || m[3]) !== labels[rows.length]) return null
      rows.push(m[4])
    } else if (rows.length) rows[rows.length - 1] += ` ${line}`
    else sub.push(line)
  }
  return rows.length === 4 ? { sub: subtitle(sub.join(' ')), rows } : null
}

function readLines(text) {
  const lines = text
    .replace(WRAPPER, '\n')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  const one = lines.findIndex((l) => HEAD_I.test(unbold(l)))
  const two = lines.findIndex((l) => HEAD_II.test(unbold(l)))
  if (one < 1 || two <= one) return null
  let end = lines.findIndex((l, i) => i > two && OUTRO.test(l))
  if (end < 0) end = lines.length
  const h1 = /** @type {RegExpMatchArray} */ (unbold(lines[one]).match(HEAD_I))[1]
  const h2 = /** @type {RegExpMatchArray} */ (unbold(lines[two]).match(HEAD_II))[1]
  const a = readSide([h1, ...lines.slice(one + 1, two)].filter(Boolean), LEFT)
  const b = readSide([h2, ...lines.slice(two + 1, end)].filter(Boolean), RIGHT)
  if (!a || !b) return null
  return finish(lines.slice(0, one).join(' '), a.sub, b.sub, a.rows, b.rows, lines.slice(end).join(' '))
}

/** @param {unknown} value */
/**
 * List-I printed as A–D lines, and List-II alone in a table. A nested tabular inside
 * one cell ("Red colour / Appears") is joined into that row.
 * @param {string} text
 */
function listTwoTableAsLines(text) {
  let src = String(text ?? '')
  // Mathpix can smash a List-II-only table: `\$\\`, `&$`, and `($III)` (2026 Main 23 Jan Q66).
  if (/\\begin\{tabular\}/.test(src) && /List-II/i.test(src)) {
    src = src
      .replace(/\(\s*\$\s*(IV|I{1,3})\s*\)/g, '($1)')
      // Only a glued `&$` smash. A real math cell is `& $\oint…$` and must keep its dollars
      // (2026 Main 23 Jan Q28).
      .replace(/&\$\s*/g, '& ')
      .replace(/\s*\\\$\s*(?=\\\\)/g, ' ')
      // Live OCR ends the row with `$\` and a newline, not `\\`.
      .replace(/[ \t]*(?:\\\$|\$\\)[ \t]*$/gm, ' \\\\')
      .replace(/\\end\{tabular\}\s*\$/g, '\\end{tabular}')
  }
  src = src.replace(
    /\\begin\{tabular\}(?:\[[^\]]*\])?\s*\{[^{}]*\}((?:(?!\\begin\{tabular\})[\s\S])*?)\\end\{tabular\}/g,
    (full, body) => (/\\hline|\(I\)/.test(full) && /List-II/i.test(src) ? full : String(body).replace(/\\\\/g, ' ').replace(/\s+/g, ' ').trim()),
  )
  const m = src.match(/\\begin\{tabular\}(?:\[[^\]]*\])?\s*\{(?:[^{}]|\{[^{}]*\})*\}([\s\S]*?)\\end\{tabular\}/)
  if (!m || /\\begin\{tabular\}/.test(m[1])) return src
  const before = src.slice(0, m.index)
  if (!/(?:List|Column)\s*[-–]?\s*I\b/i.test(before) || !/\(\s*A\s*\)|(?:^|\n)\s*A\s*[.)]/m.test(before)) return src
  const rows = m[1]
    .replace(/\\hline/g, '\n')
    .split(/\\\\/)
    .map((r) => r.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  const right = []
  let sub = ''
  for (const row of rows) {
    const cells = row.split(/(?<!\\)&/).map((c) => c.trim())
    const lab = (cells[0] || cells[1] || '').match(/^\(?\s*(IV|I{1,3})\s*\)?$/)
    if (!lab) {
      const head = cells.find((c) => /List-II|Change observed|detection/i.test(c))
      if (head && !/List-II/i.test(head)) sub = head
      continue
    }
    const body = cells
      .filter((c) => c && !/^\(?\s*(?:IV|I{1,3})\s*\)?$/.test(c))
      .join(' ')
      .replace(/[\s\\$]+$/g, '')
      .trim()
    if (lab[1] !== RIGHT[right.length] || !body) return src
    right.push(`(${lab[1]}) ${body}`)
  }
  if (right.length !== 4) return src
  const after = src.slice(m.index + m[0].length)
  return `${before.trim()}\n\nList-II\n${sub ? `${sub}\n` : ''}${right.join('\n')}\n${after}`
}

function healMatchListOcr(text) {
  let src = String(text ?? '')
  // Gauss-law OCR reads ε₀ as ∈₀ (2026 Main 23 Jan Q28).
  src = src.replace(/\\frac\{1\}\{\\in_\{0\}\}/g, '\\frac{1}{\\epsilon_{0}}')
  // Ampere–Maxwell OCR reads the current I as the digit 1 before ε₀.
  if (/Ampere-Maxwell|\\phi_\{?\\mathrm\{E\}\}?|\\phi_E/i.test(src)) {
    src = src.replace(/\\mu_\{0\}(\\left)?\(1\+/g, (_, left) => `\\mu_{0}${left || ''}(I+`)
  }
  return src
}

export function readMainMatchLists(value) {
  const text = listTwoTableAsLines(healMatchListOcr(String(value ?? '').replace(/\r\n/g, '\n').trim()))
  if (!/^Match\b/i.test(text) || text.length > 4000) return null
  if (!/(?:List|Column)\s*[-–]?\s*II/i.test(text) || PICTURE.test(text)) return null
  return text.includes('\\begin{tabular}') ? readTable(text) : readLines(text)
}

/** One stable written form for a complete JEE Main match question, or '' when it is not one. */
export function mainMatchListsText(value) {
  const p = readMainMatchLists(value)
  if (!p) return ''
  const side = (title, sub, labels, rows) =>
    [title, sub, ...rows.map((r, i) => `(${labels[i]}) ${r}`)].filter(Boolean).join('\n')
  return [p.intro, side('List-I', p.subI, LEFT, p.left), side('List-II', p.subII, RIGHT, p.right), p.outro]
    .filter(Boolean)
    .join('\n\n')
}

/** The same lists in the shape the review and exam pages draw. */
export function mainMatchListsDisplay(value) {
  const p = readMainMatchLists(value)
  if (!p) return null
  return {
    intro: p.intro,
    listITitle: 'List-I',
    listIITitle: 'List-II',
    ...(p.subI ? { listISubtitle: p.subI } : {}),
    ...(p.subII ? { listIISubtitle: p.subII } : {}),
    listI: p.left.map((text, i) => ({ label: `(${LEFT[i]})`, text })),
    listII: p.right.map((text, i) => ({ label: `(${RIGHT[i]})`, text })),
    ...(p.outro ? { outro: p.outro } : {}),
  }
}
