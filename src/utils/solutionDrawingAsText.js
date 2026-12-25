/**
 * A drawing in a worked solution that Mathpix read as maths instead of a picture
 * (2025 P2 Phys Q7: "Configuration II" became a gathered block of ±σ0 labels and
 * |1|E'2| cells next to the Configuration I picture). Gemini compares words, so the
 * check is on the structure of the text; the repair crops the page pixels beside the
 * sibling picture (officialPyqSolutionDrawingCrop.js; server, PyMuPDF — no Gemini).
 */

const DISPLAY_RE = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]/g
const CAPTION_RE =
  /\\text\s*\{\s*((?:Configuration|Config\.?|Fig(?:ure)?\.?|Diagram|Arrangement|Circuit|Case|Situation)\s*[-–]?\s*\(?\s*(?:[IVX]{1,4}|\d{1,2}|[a-d])\s*\)?)\s*\}/i
const RELATION_RE = /=|<|>|\\(?:approx|Rightarrow|rightarrow|to|propto|leq?|geq?|neq|sim|equiv|implies)\b/
const SYMBOL_RE = /\\[a-zA-Z]+(?:_\{?[^{}\s\\]+\}?)?|[A-Za-z](?:_\{?[^{}\s\\]+\}?)/g
const STACKED_DIGIT_RE =
  /\\(?:underset|overset)\s*\{(?:[^{}]|\{[^{}]*\})*\}\s*\{\s*\d\s*\}|\\stackrel\s*\{\s*\d\s*\}/g
const CELL_BAR_RE = /\\left\s*\|[\s\S]{0,80}?\\right\s*\||\|\s*\d\s*\|/g
const PICTURE_RE = /\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}|!\[[^\]]*\]\(([^)\s]+)\)/g

/** A row of sign-joined labels (+σ0 −σ0 +σ0 …) with no relation: charges over plates, not working. */
function labelRow(row) {
  if (RELATION_RE.test(row)) return false
  const symbols = row.match(SYMBOL_RE) || []
  const counts = new Map()
  for (const s of symbols) {
    if (/^\\(?:frac|left|right|quad|qquad|mathrm|text|begin|end)\b/.test(s)) continue
    counts.set(s, (counts.get(s) || 0) + 1)
  }
  if (Math.max(0, ...counts.values()) < 4) return false
  const rest = row
    .replace(SYMBOL_RE, '')
    .replace(/\\(?:frac|left|right|quad|qquad|[,;:!])/g, '')
    .replace(/[{}+\-−\s\d/()|.]/g, '')
  return rest.length <= 3
}

/**
 * The first display block that is a drawing read as text, with the picture printed just before it.
 * @param {unknown} text
 * @returns {{ start: number, end: number, caption: string, siblingUrl: string } | null}
 */
export function solutionDrawingAsText(text) {
  const s = String(text ?? '')
  if (!s.includes('$$') && !s.includes('\\[')) return null
  for (const m of s.matchAll(DISPLAY_RE)) {
    const body = String(m[1] ?? m[2] ?? '')
    const caption = body.match(CAPTION_RE)?.[1]?.replace(/\s+/g, ' ').trim() || ''
    const rows = body
      .replace(/\\(?:begin|end)\{[a-z*]+\}/g, '')
      .split(/\\\\/)
      .map((r) => r.trim())
    const labels = rows.some(labelRow)
    const stacked = (body.match(STACKED_DIGIT_RE) || []).length >= 2 || (body.match(CELL_BAR_RE) || []).length >= 2
    if (!((caption && (labels || stacked)) || (labels && stacked))) continue
    const start = m.index ?? 0
    const before = s.slice(0, start)
    let siblingUrl = ''
    for (const p of before.matchAll(PICTURE_RE)) {
      const gap = before.slice((p.index ?? 0) + p[0].length)
      siblingUrl = /^\s*$/.test(gap) ? String(p[1] ?? p[2] ?? '').trim() : ''
    }
    return { start, end: start + m[0].length, caption, siblingUrl }
  }
  return null
}

/** Quality / compare wording for {@link solutionDrawingAsText}; '' when the solution has none. @param {unknown} text */
export function solutionDrawingAsTextReason(text) {
  const hit = solutionDrawingAsText(text)
  if (!hit) return ''
  const what = hit.caption ? `the drawing “${hit.caption}”` : 'a drawing'
  return `In the solution, ${what} is shown as broken text instead of a picture from the original page`
}

/** The solution with the text-drawing replaced by the page crop ('' when nothing to replace). */
export function solutionWithDrawingCrop(text, cropUrl) {
  const s = String(text ?? '')
  const hit = solutionDrawingAsText(s)
  const url = String(cropUrl ?? '').trim()
  if (!hit || !url) return ''
  return `${s.slice(0, hit.start).trimEnd()}\n\\includegraphics{${url}}\n${s.slice(hit.end).trimStart()}`.trim()
}
