/**
 * MO-diagram / structure MCQs: OCR often dumps the left column (A then C) before
 * Sol., then a tall right-column crop (B+D) after "Sol. C". Split that tall crop,
 * then put panels in paper reading order (left→right, top→bottom). Prefer
 * \item[(A)] over a wrong \caption{(C)}. Never invents a missing crop.
 */

const IMG_RE =
  /(?:!\[[^\]]*\]\([^)\s]+\)|\\includegraphics\s*(?:\[[^\]]*\])?\s*\{[^}]+\})/gi

function asOptionFigure(fig) {
  const tex = String(fig).match(/\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/i)
  if (tex) return `\\includegraphics{${tex[1]}}`
  const md = String(fig).match(/!\[[^\]]*\]\(([^)\s]+)\)/)
  return md ? `![](${md[1]})` : String(fig)
}

function figureUrl(fig) {
  return String(fig).match(/https?:[^}\s)]+/)?.[0] || String(fig)
}

function parseCrop(url) {
  const u = String(url || '')
  const num = (k) => Number(u.match(new RegExp(k + '=(\\d+)', 'i'))?.[1] || 0)
  return { height: num('height'), width: num('width'), y: num('top_left_y'), x: num('top_left_x'), url: u }
}

/** OCR often stacks B+D (or C+D) in one tall right-column crop — split by half height using Mathpix crop params. */
function splitTallRightColumnCrop(fig) {
  const url = figureUrl(fig)
  const c = parseCrop(url)
  if (!(c.x >= 900 && c.width > 0 && c.width < 900 && c.height >= 900)) return null
  const half = Math.floor(c.height / 2)
  if (half < 200) return null
  const base = url.replace(/([?&])height=\d+/i, `$1height=${half}`)
  const top = base
  const bottom = base
    .replace(/([?&])height=\d+/i, `$1height=${c.height - half}`)
    .replace(/([?&])top_left_y=\d+/i, `$1top_left_y=${c.y + half}`)
  const wrap = (u) => (String(fig).includes('includegraphics') ? `\\includegraphics{${u}}` : `![](${u})`)
  return [wrap(top), wrap(bottom)]
}

/**
 * Rewrite Mathpix crop height / top_left_y on a CDN URL (same page file).
 * @param {string} url
 * @param {{ y: number, height: number }} box
 */
function withMathpixCropBox(url, box) {
  const u = String(url || '')
  if (!/cdn\.mathpix\.com\/cropped\//i.test(u)) return u
  const y = Math.max(0, Math.round(Number(box.y) || 0))
  const height = Math.max(1, Math.round(Number(box.height) || 0))
  return u
    .replace(/([?&])height=\d+/i, `$1height=${height}`)
    .replace(/([?&])top_left_y=\d+/i, `$1top_left_y=${y}`)
}

/**
 * Wide chem option rows need vertical pad — bare half-height splits cut benzene rings
 * (2023 P1 Q37). Expand outside the plate a little and overlap at the mid cut.
 */
const WIDE_OPTION_SPLIT_PAD = 52

/**
 * Two wide short option-row plates (A/B then C/D) — split each by half height.
 * Used when option text is OCR debris (",", "and") but the stem still holds the panels
 * (2023 P1 Chem Q3).
 */
function splitWideStackedOptionPair(fig) {
  const url = figureUrl(fig)
  const c = parseCrop(url)
  if (!(c.width >= 900 && c.height >= 200 && c.height <= 560)) return null
  const half = Math.floor(c.height / 2)
  if (half < 90) return null
  const pad = WIDE_OPTION_SPLIT_PAD
  const topY = Math.max(0, c.y - Math.floor(pad / 2))
  const topH = half + pad
  const botY = Math.max(0, c.y + half - pad)
  const botH = c.height - half + pad + Math.floor(pad / 2)
  const top = withMathpixCropBox(url, { y: topY, height: topH })
  const bottom = withMathpixCropBox(url, { y: botY, height: botH })
  const wrap = (u) => (String(fig).includes('includegraphics') ? `\\includegraphics{${u}}` : `![](${u})`)
  return [wrap(top), wrap(bottom)]
}

/**
 * Short wide Mathpix option crops (half-split chem rows) get a little vertical pad so
 * rings / reagent labels are not shaved. Leaves original-page crops and tall panels alone.
 * @param {unknown[]} options
 * @returns {string[] | null} padded options, or null when nothing changed
 */
export function padShortWideOptionFigureCrops(options) {
  const opts = (Array.isArray(options) ? options : []).map((o) => String(o ?? ''))
  if (opts.length < 2) return null
  let changed = false
  const next = opts.map((opt) => {
    const url = figureUrl(opt)
    const c = parseCrop(url)
    if (!(c.width >= 900 && c.height >= 90 && c.height <= 190 && c.y > 0)) return opt
    const pad = Math.max(36, Math.round(c.height * 0.28))
    const y = Math.max(0, c.y - pad)
    const height = c.height + pad * 2
    const padded = withMathpixCropBox(url, { y, height })
    if (padded === url) return opt
    changed = true
    if (/\\includegraphics/i.test(opt)) return `\\includegraphics{${padded}}`
    if (/!\[[^\]]*\]\(/i.test(opt)) return `![](${padded})`
    return padded
  })
  return changed ? next : null
}

/** Option cells that are empty or OCR debris like "," / "and" — not real choices. */
function optionsLookLikeDebris(options) {
  const opts = (Array.isArray(options) ? options : []).map((o) => String(o ?? '').trim())
  if (opts.length < 2) return true
  const real = opts.filter((o) => o && !/^[,;./\s]*$/.test(o) && !/^(?:and|or|only)$/i.test(o))
  return real.length < 2
}

/**
 * When MCQ options are debris but the stem (or Sol. tail) still has two wide option
 * plates, split them into A–D and peel the plates out of the stem.
 * @param {unknown} text
 * @param {unknown[]} options
 * @param {unknown} [solTail]
 * @returns {{ text: string, options: string[] } | null}
 */
export function peelWideStackedOptionPanels(text, options, solTail = '') {
  if (!optionsLookLikeDebris(options)) return null
  const t = String(text ?? '')
  if (!/correct option|major products|reaction scheme|which of the following/i.test(t)) return null
  const stemFigs = [...t.matchAll(IMG_RE)].map((m) => m[0])
  const solFigs = [...String(solTail ?? '').matchAll(IMG_RE)].map((m) => m[0])
  const pool = []
  for (const f of [...stemFigs, ...solFigs].map(asOptionFigure)) {
    const key = figureUrl(f)
    if (pool.some((u) => figureUrl(u) === key)) continue
    const c = parseCrop(key)
    if (c.width >= 900 && c.height >= 200 && c.height <= 560) pool.push(f)
  }
  if (pool.length < 2) return null
  const rows = []
  for (const fig of pool.slice(0, 2)) {
    const parts = splitWideStackedOptionPair(fig)
    if (!parts) return null
    rows.push(...parts)
  }
  if (rows.length < 4) return null
  let stem = t
  for (const fig of pool.slice(0, 2)) {
    const url = figureUrl(fig).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    stem = stem.replace(new RegExp(`\\\\includegraphics(?:\\[[^\\]]*\\])?\\{${url}\\}`, 'i'), '')
    stem = stem.replace(new RegExp(`!\\[[^\\]]*\\]\\(${url}\\)`, 'i'), '')
  }
  // Option SMILES / debris that sat next to the plates belong in the option boxes, not the stem.
  stem = stem
    .replace(/(?:<smiles>[\s\S]*?<\/smiles>\s*){2,}/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (stem.length < 40) return null
  return { text: stem, options: rows.slice(0, 4) }
}

/**
 * Four Mathpix option panels in a 2×2 (or one row / one column) — return them in
 * paper reading order. null when already ordered or not a clear spatial grid.
 * @param {unknown[]} options
 * @returns {string[] | null}
 */
export function orderFigureOptionsReadingOrder(options) {
  const opts = (Array.isArray(options) ? options : []).map((o) => String(o ?? ''))
  if (opts.length !== 4) return null
  if (!opts.every((o) => /cdn\.mathpix\.com|\\includegraphics|!\[[^\]]*\]\(/i.test(o))) return null
  const boxes = opts.map((o, i) => {
    const c = parseCrop(figureUrl(o))
    if (!(c.width > 0 && c.height > 0 && (c.x > 0 || c.y > 0))) return null
    return { ...c, i, fig: o }
  })
  if (boxes.some((b) => !b)) return null
  const yTol = Math.max(80, Math.min(...boxes.map((b) => b.height)) * 0.35)
  /** @type {{ y: number, items: typeof boxes }[]} */
  const rows = []
  for (const b of boxes) {
    const row = rows.find((r) => Math.abs(r.y - b.y) < yTol)
    if (row) row.items.push(b)
    else rows.push({ y: b.y, items: [b] })
  }
  let ordered = null
  const xs = [...boxes].sort((a, b) => a.x - b.x)
  const splitAt = xs.findIndex((b, i) => i > 0 && b.x - xs[i - 1].x > Math.max(180, b.width * 0.6))
  const leftCol = splitAt === 2 ? xs.slice(0, 2).sort((a, b) => a.y - b.y) : []
  const rightCol = splitAt === 2 ? xs.slice(2).sort((a, b) => a.y - b.y) : []
  // A two-column page can print (1)(2) low in the left column and (3)(4) higher in the
  // right column. Sorting those four by page height puts (3) first and breaks the key.
  const columnsDoNotShareRows =
    leftCol.length === 2 &&
    rightCol.length === 2 &&
    Math.abs(leftCol[0].y - rightCol[0].y) >= yTol
  if (columnsDoNotShareRows) {
    ordered = [...leftCol, ...rightCol].map((it) => it.fig)
  } else if (rows.length === 1 && rows[0].items.length === 4) {
    ordered = rows[0].items.sort((a, b) => a.x - b.x).map((it) => it.fig)
  } else if (rows.length === 2 && rows.every((r) => r.items.length === 2)) {
    ordered = rows
      .sort((a, b) => a.y - b.y)
      .flatMap((r) => r.items.sort((a, b) => a.x - b.x).map((it) => it.fig))
  } else if (rows.length === 4 && rows.every((r) => r.items.length === 1)) {
    ordered = rows.sort((a, b) => a.y - b.y).map((r) => r.items[0].fig)
  }
  if (!ordered) return null
  if (ordered.every((f, i) => f === opts[i])) return null
  return ordered
}

/**
 * @param {unknown} text question body before printed Sol.
 * @param {unknown} [solTail] printed Sol. tail (may hold right-column option crops)
 * @returns {{ text: string, options: string[] } | null}
 */
export function peelFigureMcqOptions(text, solTail = '') {
  const t = String(text ?? '')
  if (
    !/molecular orbital diagram|correct (?:structure|figure|diagram|option)|disaccharide|which of the following/i.test(
      t,
    )
  ) {
    return null
  }
  const itemA = t.search(/\\item\s*\[\s*\(?\s*A\s*\)?\s*\]/i)
  if (itemA < 0) return null
  const headFigs = [...t.slice(itemA).matchAll(IMG_RE)].map((m) => m[0])
  const sol = String(solTail ?? '')
  const solKey = sol.match(
    /^\s*(?:\\item\s*\[\s*\]\s*)?Sol(?:ution)?\s*[.:\-–]?\s*([A-D](?:\s*,\s*[A-D])*)?/i,
  )
  const afterKey = solKey ? sol.slice(solKey[0].length) : sol
  // Right-column crops sit before real Sol. prose / the next itemize solution block.
  const proseAt = afterKey.search(
    /\n\s*(?:Speed of|For |Apparent|Wavefront|In |The |\\begin\{aligned\}|\\begin\{itemize\}\s*\\item\s*\[\s*-)/i,
  )
  const early = proseAt >= 0 ? afterKey.slice(0, proseAt) : afterKey.slice(0, 600)
  const tailFigs = [...early.matchAll(IMG_RE)]
    .map((m) => m[0])
    .filter((fig) => {
      const url = figureUrl(fig)
      const x = Number(url.match(/top_left_x=(\d+)/i)?.[1] || 0)
      const w = Number(url.match(/width=(\d+)/i)?.[1] || 0)
      // Wide solution plates are not option panels.
      return x >= 900 && w > 0 && w < 900
    })
  const uniq = []
  for (const f of [...headFigs, ...tailFigs].map(asOptionFigure)) {
    const key = figureUrl(f)
    if (uniq.some((u) => figureUrl(u) === key)) continue
    uniq.push(f)
  }
  if (uniq.length === 3) {
    for (let i = 0; i < uniq.length; i += 1) {
      const parts = splitTallRightColumnCrop(uniq[i])
      if (!parts) continue
      uniq.splice(i, 1, ...parts)
      break
    }
  }
  if (uniq.length < 2) return null
  const stem = t
    .slice(0, itemA)
    .replace(/\\begin\{itemize\}\s*$/i, '')
    .replace(/\s+$/g, '')
    .trim()
  if (stem.length < 20) return null
  const options = ['', '', '', '']
  uniq.slice(0, 4).forEach((f, i) => {
    options[i] = f
  })
  const ordered = orderFigureOptionsReadingOrder(options)
  if (ordered) ordered.forEach((f, i) => {
    options[i] = f
  })
  return { text: stem, options }
}
