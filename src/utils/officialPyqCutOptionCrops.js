/**
 * Original-page option crops that stop while ink is still on the edge.
 * Expand the box on the same page until the edge is clean, then stop before the next option.
 * Pixels only. No Gemini.
 */

import { cropLinesIntoSmilesPlaces, isOriginalCropUrl } from './mathpixMedia.js'
import {
  getOfficialPyqPendingPaper,
  listOfficialPyqPendingSummaries,
  officialPyqCardIsMachineEdited,
  updateOfficialPyqPendingPaper,
} from './officialPyqPendingStore.js'

const FIGURE_URL =
  /\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}|!\[[^\]]*\]\(([^)\s]+)\)|(\/api\/official-pyq\/original\/crops\/[^\s)}]+)/g

/** @type {Map<string, string>} checked crop url → replacement url (same url when already clean) */
const checked = new Map()

/**
 * @param {unknown} url
 * @returns {{ page: number, x0: number, y0: number, x1: number, y1: number } | null}
 */
export function parseOriginalCropBox(url) {
  const raw = String(url ?? '').trim()
  if (!isOriginalCropUrl(raw)) return null
  const qAt = raw.indexOf('?')
  if (qAt < 0) return null
  const q = new URLSearchParams(raw.slice(qAt + 1))
  const page = Number(q.get('page'))
  const x0 = Number(q.get('x0'))
  const y0 = Number(q.get('y0'))
  const x1 = Number(q.get('x1'))
  const y1 = Number(q.get('y1'))
  if (![page, x0, y0, x1, y1].every(Number.isFinite) || page < 1 || x1 <= x0 || y1 <= y0) return null
  return { page, x0, y0, x1, y1 }
}

/**
 * True when an edge still has drawing ink.
 * @param {ArrayLike<number>} data RGBA bytes
 * @param {number} width
 * @param {number} height
 * @param {'top' | 'bottom' | 'left' | 'right'} edge
 */
export function cropEdgeLooksCut(data, width, height, edge) {
  const w = Math.floor(Number(width) || 0)
  const h = Math.floor(Number(height) || 0)
  if (!data || w < 8 || h < 8) return false
  let dark = 0
  let span = w
  if (edge === 'left' || edge === 'right') {
    span = h
    const cols = edge === 'left' ? [0, 1, 2] : [w - 1, w - 2, w - 3]
    for (const x of cols) {
      if (x < 0 || x >= w) continue
      for (let y = 0; y < h; y += 1) {
        const i = (y * w + x) * 4
        if (Number(data[i]) + Number(data[i + 1]) + Number(data[i + 2]) < 540) dark += 1
      }
    }
  } else {
    const rows = edge === 'top' ? [0, 1, 2] : [h - 1, h - 2, h - 3]
    for (const y of rows) {
      if (y < 0 || y >= h) continue
      for (let x = 0; x < w; x += 1) {
        const i = (y * w + x) * 4
        if (Number(data[i]) + Number(data[i + 1]) + Number(data[i + 2]) < 540) dark += 1
      }
    }
  }
  return dark >= Math.max(4, Math.ceil(span * 0.012))
}

function figureUrls(text) {
  const out = []
  const t = String(text ?? '')
  FIGURE_URL.lastIndex = 0
  let m
  while ((m = FIGURE_URL.exec(t))) {
    const url = String(m[1] || m[2] || m[3] || '').trim()
    if (url) out.push(url)
  }
  return out
}

function replaceUrl(text, from, to) {
  return String(text ?? '').split(from).join(to)
}

function cropUrlWithBox(url, box) {
  const raw = String(url ?? '')
  const qAt = raw.indexOf('?')
  const base = qAt >= 0 ? raw.slice(0, qAt) : raw
  const q = new URLSearchParams(qAt >= 0 ? raw.slice(qAt + 1) : '')
  q.set('page', String(box.page))
  q.set('x0', box.x0.toFixed(4))
  q.set('y0', box.y0.toFixed(4))
  q.set('x1', box.x1.toFixed(4))
  q.set('y1', box.y1.toFixed(4))
  return `${base}?${q.toString()}`
}

function overlapsX(a, b) {
  return a.x0 < b.x1 - 0.01 && b.x0 < a.x1 - 0.01
}

function overlapsY(a, b) {
  return a.y0 < b.y1 - 0.01 && b.y0 < a.y1 - 0.01
}

/**
 * How far this crop may grow before it reaches the next option on the same page.
 * @param {{ page: number, x0: number, y0: number, x1: number, y1: number }} box
 * @param {Array<{ page: number, x0: number, y0: number, x1: number, y1: number }>} neighbors
 * @param {'up' | 'down' | 'left' | 'right'} dir
 */
export function cropGrowLimit(box, neighbors, dir) {
  let limit = dir === 'down' || dir === 'right' ? 0.98 : 0.02
  for (const other of neighbors) {
    if (!other || other.page !== box.page) continue
    if ((dir === 'down' || dir === 'up') && !overlapsX(box, other)) continue
    if ((dir === 'left' || dir === 'right') && !overlapsY(box, other)) continue
    if (dir === 'down' && other.y0 >= box.y1 - 0.008 && other.y0 > box.y0 + 0.01) limit = Math.min(limit, other.y0 - 0.004)
    if (dir === 'up' && other.y1 <= box.y0 + 0.008 && other.y1 < box.y1 - 0.01) limit = Math.max(limit, other.y1 + 0.004)
    if (dir === 'right' && other.x0 >= box.x1 - 0.008 && other.x0 > box.x0 + 0.01) limit = Math.min(limit, other.x0 - 0.004)
    if (dir === 'left' && other.x1 <= box.x0 + 0.008 && other.x1 < box.x1 - 0.01) limit = Math.max(limit, other.x1 + 0.004)
  }
  return limit
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('crop image'))
    img.src = url
  })
}

async function cropPixels(url) {
  const img = await loadImage(url)
  const canvas = document.createElement('canvas')
  canvas.width = img.naturalWidth || img.width
  canvas.height = img.naturalHeight || img.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.drawImage(img, 0, 0)
  return ctx.getImageData(0, 0, canvas.width, canvas.height)
}

async function edgeCut(url, edge) {
  const pixels = await cropPixels(url)
  if (!pixels) return false
  return cropEdgeLooksCut(pixels.data, pixels.width, pixels.height, edge)
}

/** @type {Map<string, ImageData>} */
const pages = new Map()

async function pagePixels(paperId, page) {
  const key = `${paperId}:${page}`
  const hit = pages.get(key)
  if (hit) return hit
  const img = await loadImage(`/api/official-pyq/original/${encodeURIComponent(paperId)}/page/${page}`)
  const canvas = document.createElement('canvas')
  canvas.width = img.naturalWidth || img.width
  canvas.height = img.naturalHeight || img.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.drawImage(img, 0, 0)
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height)
  pages.set(key, pixels)
  return pixels
}

function darkAt(page, x, y) {
  if (x < 0 || y < 0 || x >= page.width || y >= page.height) return false
  const i = (y * page.width + x) * 4
  return page.data[i] + page.data[i + 1] + page.data[i + 2] < 540
}

function rowDark(page, y, x0, x1) {
  let dark = 0
  const ya = Math.max(0, Math.min(page.height - 1, y))
  for (let x = Math.max(0, x0); x < Math.min(page.width, x1); x += 1) {
    if (darkAt(page, x, ya)) dark += 1
  }
  return dark
}

/**
 * A printed text line packs many short ink runs into a short stretch (about 20 per 120 px);
 * structure labels such as CH(CH3)2 stay near 10.
 */
function textRow(page, y, x0, x1) {
  const ya = Math.max(0, Math.min(page.height - 1, y))
  const window = Math.round(page.width * 0.112)
  const starts = []
  let prev = false
  for (let x = Math.max(0, x0); x < Math.min(page.width, x1); x += 1) {
    const d = darkAt(page, x, ya)
    if (d && !prev) starts.push(x)
    prev = d
  }
  for (let a = 0, b = 0; b < starts.length; b += 1) {
    while (starts[b] - starts[a] > window) a += 1
    if (b - a + 1 >= 15) return true
  }
  return false
}

/**
 * A text row that starts at the left of the crop, like a sentence from the column margin.
 * Reagent labels over a reaction arrow start well inside the crop (2025 P2 Q35 "(i) O3, Zn-H2O").
 */
function sentenceRow(page, y, x0, x1) {
  if (!textRow(page, y, x0, x1)) return false
  const ya = Math.max(0, Math.min(page.height - 1, y))
  for (let x = Math.max(0, x0); x < Math.min(page.width, x1); x += 1) {
    if (darkAt(page, x, ya)) return x - x0 <= (x1 - x0) * 0.2
  }
  return false
}

/** Ink runs across the whole printed column; a sentence or option line (with arrows) is far denser than structure labels. */
function fullWidthRuns(page, y) {
  let runs = 0
  let prev = false
  for (let x = Math.round(page.width * 0.1); x < Math.round(page.width * 0.95); x += 1) {
    const d = darkAt(page, x, y)
    if (d && !prev) runs += 1
    prev = d
  }
  return runs
}

function textBetween(page, ya, yb, x0, x1) {
  const lo = Math.min(ya, yb)
  const hi = Math.max(ya, yb)
  for (let y = lo; y <= hi; y += 1) if (textRow(page, y, x0, x1)) return true
  return false
}

/**
 * Move a stacked pair apart at the whitest row between their centres.
 * Overlapping option boxes cannot grow into each other (2020 P1 Chem Q5, Q9).
 */
export function splitStacked(page, upper, lower) {
  if (!page || !overlapsX(upper, lower)) return null
  const gap = lower.y0 - upper.y1
  if (gap > 0.03 && upper.y1 < lower.y0) return null
  const top = Math.round(((upper.y0 + upper.y1) / 2) * page.height)
  const bot = Math.round(((lower.y0 + lower.y1) / 2) * page.height)
  if (bot - top < 8) return null
  const x0 = Math.round(Math.min(upper.x0, lower.x0) * page.width)
  const x1 = Math.round(Math.max(upper.x1, lower.x1) * page.width)
  const darks = []
  for (let y = top; y <= bot; y += 1) darks.push(rowDark(page, y, x0, x1))
  const bestDark = Math.min(...darks)
  if (bestDark > 6) return null
  let best = -1
  let bestLen = 0
  for (let i = 0; i < darks.length; ) {
    if (darks[i] !== bestDark) {
      i += 1
      continue
    }
    let j = i
    while (j + 1 < darks.length && darks[j + 1] === bestDark) j += 1
    if (j - i + 1 > bestLen) {
      bestLen = j - i + 1
      best = top + Math.round((i + j) / 2)
    }
    i = j + 1
  }
  if (best < 0) return null
  const split = best / page.height
  return {
    upper: { ...upper, y1: Math.min(upper.y1, split - 0.002) > upper.y0 + 0.01 ? split - 0.002 : upper.y1 },
    lower: { ...lower, y0: Math.max(lower.y0, split + 0.002) < lower.y1 - 0.01 ? split + 0.002 : lower.y0 },
  }
}

function boxPx(page, box) {
  return {
    x0: Math.round(box.x0 * page.width),
    y0: Math.round(box.y0 * page.height),
    x1: Math.round(box.x1 * page.width),
    y1: Math.round(box.y1 * page.height),
  }
}

/** Nearby drawing ink past a clean edge, stopping at a text line or the grow limit. */
function inkPastEdge(page, box, dir, limit, maxGap = 8) {
  const px = boxPx(page, box)
  const reach = Math.round(0.045 * (dir === 'left' || dir === 'right' ? page.width : page.height))
  if (dir === 'down' || dir === 'up') {
    const step = dir === 'down' ? 1 : -1
    let y = dir === 'down' ? px.y1 : px.y0
    const stop = Math.round(limit * page.height)
    let found = -1
    let beforeRun = -1
    let gap = 0
    for (let n = 0; n < reach; n += 1) {
      y += step
      if (dir === 'down' ? y >= stop : y <= stop) break
      if (textRow(page, y, px.x0, px.x1) || fullWidthRuns(page, y) >= 40) {
        if (gap === 0) found = beforeRun
        break
      }
      const dark = rowDark(page, y, px.x0, px.x1)
      if (dark >= 3) {
        if (gap > 0 || found < 0) beforeRun = found
        found = y
        gap = 0
      } else {
        gap += 1
        if (gap > maxGap) break
      }
    }
    if (found < 0) return null
    return dir === 'down' ? Math.min(limit, (found + 3) / page.height) : Math.max(limit, (found - 3) / page.height)
  }
  const step = dir === 'right' ? 1 : -1
  let x = dir === 'right' ? px.x1 : px.x0
  const stop = Math.round(limit * page.width)
  let found = -1
  let gap = 0
  const y0 = px.y0 + Math.round((px.y1 - px.y0) * 0.18)
  for (let n = 0; n < reach; n += 1) {
    x += step
    if (dir === 'right' ? x >= stop : x <= stop) break
    let dark = 0
    for (let y = y0; y < px.y1; y += 1) if (darkAt(page, x, y)) dark += 1
    if (dark >= 2) {
      found = x
      gap = 0
    } else {
      gap += 1
      if (gap > maxGap) break
    }
  }
  if (found < 0) return null
  return dir === 'right' ? Math.min(limit, (found + 3) / page.width) : Math.max(limit, (found - 3) / page.width)
}

/** Drop an option label sitting on the top of the crop, above the drawing. */
function trimOptionLabel(page, box) {
  const px = boxPx(page, box)
  const band = Math.max(8, Math.round((px.y1 - px.y0) * 0.16))
  const leftEnd = px.x0 + Math.round((px.x1 - px.x0) * 0.3)
  let inkSeen = false
  for (let y = px.y0; y < px.y0 + band; y += 1) {
    let dark = 0
    let outside = 0
    for (let x = px.x0; x < px.x1; x += 1) {
      if (!darkAt(page, x, y)) continue
      dark += 1
      if (x >= leftEnd) outside += 1
    }
    if (outside) return box
    if (dark) inkSeen = true
    else if (inkSeen) {
      const y0 = (y + 2) / page.height
      return y0 < box.y1 - 0.02 ? { ...box, y0 } : box
    }
  }
  return box
}

async function recrop(paperId, box) {
  const res = await fetch(`/api/official-pyq/original/${encodeURIComponent(paperId)}/crop`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // growBoxOnPage already fitted box against page pixels and sibling neighbors; server refine must not expand it into the next row (2025 P1 Q30).
    body: JSON.stringify({ ...box, refine: false }),
  })
  if (!res.ok) return null
  const data = await res.json()
  const url = String(data?.url ?? '').trim()
  return url && isOriginalCropUrl(url) ? url : null
}

/**
 * Grow one original-page crop while the edge is still cut.
 * @returns {Promise<{ url: string, cut: boolean }>}
 */
async function growCrop(paperId, url, neighbors, { option = false } = {}) {
  const cached = checked.get(url)
  if (cached && !option) return { url: cached, cut: false }
  let box = parseOriginalCropBox(url)
  if (!box) return { url, cut: false }
  let page = null
  try {
    page = await pagePixels(paperId, box.page)
  } catch {
    page = null
  }
  if (!page) {
    let cut = false
    try {
      cut =
        (await edgeCut(url, 'bottom')) ||
        (await edgeCut(url, 'top')) ||
        (await edgeCut(url, 'left')) ||
        (await edgeCut(url, 'right'))
    } catch {
      cut = false
    }
    if (!cut) checked.set(url, url)
    return { url, cut }
  }
  const start = { ...box }
  const grown = growBoxOnPage(page, box, neighbors, { option })
  box = grown.box
  const cut = grown.cut
  let current = url
  const same = ['x0', 'y0', 'x1', 'y1'].every((k) => Math.abs(box[k] - start[k]) < 0.0005)
  if (!same) {
    const next = await recrop(paperId, box)
    if (next) current = next
  }
  if (!cut) checked.set(url, current)
  return { url: current, cut }
}

/**
 * Pure page-pixel growth of one crop box.
 * @param {{ width: number, height: number, data: ArrayLike<number> }} page RGBA page pixels
 * @param {{ page: number, x0: number, y0: number, x1: number, y1: number }} startBox
 * @param {Array<{ page: number, x0: number, y0: number, x1: number, y1: number }>} neighbors
 * @returns {{ box: { page: number, x0: number, y0: number, x1: number, y1: number }, cut: boolean }}
 */
export function growBoxOnPage(page, startBox, neighbors, { option = false } = {}) {
  const start = { ...startBox }
  let box = { ...startBox }
  if (option) box = trimOptionLabel(page, box)
  const edges = /** @type {const} */ ([
    ['bottom', 'down'],
    ['top', 'up'],
    ['left', 'left'],
    ['right', 'right'],
  ])
  const maxGrow = option ? 0.05 : 0.15
  const cap = {
    down: Math.min(0.98, start.y1 + maxGrow),
    up: Math.max(0.02, start.y0 - maxGrow),
    right: Math.min(0.98, start.x1 + maxGrow),
    left: Math.max(0.02, start.x0 - maxGrow),
  }
  const textX0 = Math.round(start.x0 * page.width)
  const textX1 = Math.round(start.x1 * page.width)
  for (const [edge, dir] of edges) {
    for (let step = 0; step < 40; step += 1) {
      const near = cropGrowLimit(box, neighbors, dir)
      const limit = dir === 'down' || dir === 'right' ? Math.min(near, cap[dir]) : Math.max(near, cap[dir])
      const nowCut = boxEdgeCut(page, box, edge)
      const grownTo = nowCut || dir !== 'down' ? null : inkPastEdge(page, box, dir, limit, option ? 8 : 45)
      if (!nowCut && grownTo == null) break
      const nextBox = { ...box }
      if (dir === 'down') {
        const want = grownTo != null ? grownTo : Math.min(limit, box.y1 + 0.004)
        if (want <= box.y1 + 0.001) break
        if (textBetween(page, Math.round(box.y1 * page.height), Math.round(want * page.height), textX0, textX1)) break
        nextBox.y1 = want
      } else if (dir === 'up') {
        const want = grownTo != null ? grownTo : Math.max(limit, box.y0 - 0.004)
        if (want >= box.y0 - 0.001) break
        if (textBetween(page, Math.round(want * page.height), Math.round(box.y0 * page.height), textX0, textX1)) break
        nextBox.y0 = want
      } else if (dir === 'right') {
        const want = Math.min(limit, box.x1 + 0.004)
        if (want <= box.x1 + 0.001) break
        nextBox.x1 = want
      } else {
        const want = Math.max(limit, box.x0 - 0.004)
        if (want >= box.x0 - 0.001) break
        nextBox.x0 = want
      }
      box = nextBox
    }
    box = pullOffText(page, box, edge)
  }
  if (option) box = trimOptionLabel(page, box)
  box = trimTextLineInside(page, box, 'top')
  box = trimTextLineInside(page, box, 'bottom')
  const cutEdges = ['bottom', 'top', 'left', 'right'].filter((edge) => boxEdgeCut(page, box, edge))
  return { box, cut: cutEdges.length > 0, cutEdges }
}

/**
 * A printed sentence line caught just inside the top/bottom of the crop (2020 P1 Q9 "The correct
 * structure of" above option A): move the edge past it to the blank row on the drawing side.
 */
function trimTextLineInside(page, box, edge) {
  const px = boxPx(page, box)
  const near = Math.round(0.02 * page.height)
  const span = px.y1 - px.y0
  const step = edge === 'top' ? 1 : -1
  const from = edge === 'top' ? px.y0 : px.y1 - 1
  let sawText = false
  for (let n = 0; n < Math.min(span * 0.4, near * 2); n += 1) {
    const y = from + step * n
    if (sentenceRow(page, y, px.x0, px.x1)) {
      if (n > near) return box
      sawText = true
      continue
    }
    if (sawText && rowDark(page, y, px.x0, px.x1) === 0) {
      const next = edge === 'top' ? { ...box, y0: (y + 1) / page.height } : { ...box, y1: y / page.height }
      return next.y1 - next.y0 > 0.03 ? next : box
    }
  }
  return box
}

/**
 * A top/bottom edge still cut because a printed text line touches it: move the edge inward
 * past the text until it is clean (at most 0.015 of the page).
 */
function pullOffText(page, box, edge) {
  if (edge !== 'top' && edge !== 'bottom') return box
  if (!boxEdgeCut(page, box, edge)) return box
  const px = boxPx(page, box)
  const outside = edge === 'top' ? px.y0 - 2 : px.y1 + 1
  if (!textBetween(page, outside - 3, outside + 3, px.x0, px.x1)) return box
  const maxRows = Math.round(0.015 * page.height)
  for (let n = 1; n <= maxRows; n += 1) {
    const y = edge === 'top' ? px.y0 + n : px.y1 - n
    if (rowDark(page, y, px.x0, px.x1) === 0) {
      const next = edge === 'top' ? { ...box, y0: (y + 1) / page.height } : { ...box, y1: y / page.height }
      return next.y1 - next.y0 > 0.02 ? next : box
    }
  }
  return box
}

/**
 * Ink that crosses the edge: dark on the edge line and on the line just outside it.
 * The outer 8% at each end of the edge is ignored so stray text touching a corner does not count.
 */
function boxEdgeCut(page, box, edge) {
  const px = boxPx(page, box)
  let crossing = 0
  if (edge === 'left' || edge === 'right') {
    const inX = edge === 'left' ? px.x0 : px.x1 - 1
    const outX = edge === 'left' ? px.x0 - 1 : px.x1
    const pad = Math.round((px.y1 - px.y0) * 0.08)
    let onEdge = 0
    for (let y = px.y0 + pad; y < px.y1 - pad; y += 1) {
      if (!darkAt(page, inX, y)) continue
      onEdge += 1
      if (darkAt(page, outX, y)) crossing += 1
    }
    // A bond lying exactly on the edge column is clipped when the crop is rendered sharper (2025 P2 Q35 ring).
    if (onEdge >= Math.max(4, Math.ceil((px.y1 - px.y0) * 0.12))) return true
    return crossing >= Math.max(2, Math.ceil((px.y1 - px.y0) * 0.004))
  }
  const inY = edge === 'top' ? px.y0 : px.y1 - 1
  const outY = edge === 'top' ? px.y0 - 1 : px.y1
  const pad = Math.round((px.x1 - px.x0) * 0.08)
  for (let x = px.x0 + pad; x < px.x1 - pad; x += 1) if (darkAt(page, x, inY) && darkAt(page, x, outY)) crossing += 1
  return crossing >= Math.max(2, Math.ceil((px.x1 - px.x0) * 0.004))
}

/**
 * Split one unlabelled Column-I / List-I picture into its stacked rows (2020 P1 Q24: P, Q, R, S
 * Fischer projections in one crop). Rows are ink bands separated by white horizontal gaps.
 * Returns null unless exactly `count` bands separate cleanly; it never guesses a cut.
 * @param {{ width: number, height: number, data: ArrayLike<number> }} page RGBA page pixels
 * @param {{ page: number, x0: number, y0: number, x1: number, y1: number }} box
 * @param {number} [count]
 * @returns {Array<{ page: number, x0: number, y0: number, x1: number, y1: number }> | null}
 */
export function splitMatchListColumnBox(page, box, count = 4) {
  if (!page || !box || !(count >= 2) || !page.width || !page.height) return null
  const px = boxPx(page, box)
  if (px.y1 - px.y0 < count * 4 || px.x1 - px.x0 < 4) return null
  const minGap = Math.max(2, Math.round(0.004 * page.height))
  /** @type {Array<{ top: number, bot: number }>} */
  let bands = []
  let gapRun = 0
  for (let y = px.y0; y < px.y1; y += 1) {
    if (rowDark(page, y, px.x0, px.x1) > 0) {
      const last = bands[bands.length - 1]
      if (last && gapRun < minGap) last.bot = y
      else bands.push({ top: y, bot: y })
      gapRun = 0
    } else {
      gapRun += 1
    }
  }
  bands = bands.filter((b) => b.bot - b.top >= 1)
  if (bands.length < count) return null
  if (bands.length > count) {
    const gaps = bands.slice(1).map((b, i) => ({ at: i, size: b.top - bands[i].bot - 1 }))
    const bySize = [...gaps].sort((a, b) => b.size - a.size)
    const kept = bySize.slice(0, count - 1)
    const dropped = bySize.slice(count - 1)
    if (kept[kept.length - 1].size < dropped[0].size * 2) return null
    const cuts = new Set(kept.map((g) => g.at))
    const merged = [{ ...bands[0] }]
    for (let i = 1; i < bands.length; i += 1) {
      if (cuts.has(i - 1)) merged.push({ ...bands[i] })
      else merged[merged.length - 1].bot = bands[i].bot
    }
    bands = merged
  }
  const heights = bands.map((b) => b.bot - b.top + 1).sort((a, b) => a - b)
  const median = heights[Math.floor(heights.length / 2)]
  if (heights[0] < median * 0.25) return null
  const padY = Math.max(2, Math.round(0.004 * page.height))
  const padX = Math.max(2, Math.round(0.004 * page.width))
  return bands.map((b, i) => {
    let left = px.x1
    let right = px.x0 - 1
    for (let y = b.top; y <= b.bot; y += 1) {
      for (let x = px.x0; x < px.x1; x += 1) {
        if (!darkAt(page, x, y)) continue
        if (x < left) left = x
        if (x > right) right = x
      }
    }
    const upperLimit = i > 0 ? Math.ceil((bands[i - 1].bot + b.top) / 2) : px.y0
    const lowerLimit = i < bands.length - 1 ? Math.floor((b.bot + bands[i + 1].top) / 2) : px.y1
    const top = Math.max(upperLimit, px.y0, b.top - padY)
    const bot = Math.min(lowerLimit, px.y1, b.bot + 1 + padY)
    return {
      page: box.page,
      x0: Math.max(box.x0, (left - padX) / page.width),
      y0: Math.max(box.y0, top / page.height),
      x1: Math.min(box.x1, (right + 1 + padX) / page.width),
      y1: Math.min(box.y1, bot / page.height),
    }
  })
}

const LIST_ONE_HEAD = /(?:^|\n)[ \t]*(?:Column|List)[ \t]*[-–]?[ \t]*I[ \t]*[:.]?[ \t]*(?:\n|$)/i
const LIST_TWO_HEAD = /(?:^|\n)[ \t]*(?:Column|List)[ \t]*[-–]?[ \t]*II[ \t]*[:.]?[ \t]*(?:\n|$)/i

/** Start/end of the rows under the Column-I / List-I heading (up to the Column-II heading). */
function listOneBlock(text) {
  const t = String(text ?? '')
  const head = LIST_ONE_HEAD.exec(t)
  if (!head) return null
  const start = head.index + head[0].length
  const rest = t.slice(start)
  const two = LIST_TWO_HEAD.exec(rest)
  return { start, end: two ? start + two.index : t.length }
}

/** The page crop urls in the Column-I / List-I block. */
export function matchColumnCropUrls(text) {
  const t = String(text ?? '')
  const block = listOneBlock(t)
  if (!block) return []
  return figureUrls(t.slice(block.start, block.end)).filter((url) => parseOriginalCropBox(url))
}

/**
 * Put one labelled picture per row in place of the single Column-I / List-I picture.
 * Returns the text unchanged when the block does not hold exactly one picture or the row count is wrong.
 * @param {string} text
 * @param {string[]} rowUrls
 * @param {string[]} [labels]
 */
export function replaceUnlabelledMatchColumnCrop(text, rowUrls, labels = ['P', 'Q', 'R', 'S']) {
  const t = String(text ?? '')
  const urls = Array.isArray(rowUrls) ? rowUrls.map((u) => String(u ?? '').trim()) : []
  if (!urls.length || urls.length !== labels.length || urls.some((u) => !u)) return t
  const block = listOneBlock(t)
  if (!block) return t
  const inside = t.slice(block.start, block.end)
  FIGURE_URL.lastIndex = 0
  const hits = [...inside.matchAll(FIGURE_URL)]
  if (hits.length !== 1) return t
  const hit = hits[0]
  const rows = urls.map((url, i) => `(${labels[i]}) \\includegraphics{${url}}`).join('\n')
  const at = block.start + /** @type {number} */ (hit.index)
  return t.slice(0, at) + rows + t.slice(at + hit[0].length)
}

/** @type {Set<string>} Column-I crops already tried for a row split */
const rowSplitTried = new Set()

/**
 * Cut a flagged card's single Column-I picture into labelled P, Q, R, S row crops.
 * @returns {Promise<string>} new text, or the same text when it cannot split cleanly
 */
async function splitUnlabelledMatchColumn(paperId, text) {
  const urls = matchColumnCropUrls(text)
  if (urls.length !== 1) return text
  const key = `${paperId}:${urls[0]}`
  if (rowSplitTried.has(key)) return text
  rowSplitTried.add(key)
  const box = parseOriginalCropBox(urls[0])
  if (!box) return text
  let page = null
  try {
    page = await pagePixels(paperId, box.page)
  } catch {
    page = null
  }
  const rows = page ? splitMatchListColumnBox(page, box, 4) : null
  if (!rows) return text
  const rowUrls = []
  for (const row of rows) {
    let url = null
    try {
      url = await recrop(paperId, row)
    } catch {
      url = null
    }
    if (!url) return text
    // Row crops are already tight; growing them would reach into the next row.
    checked.set(url, url)
    rowUrls.push(url)
  }
  return replaceUnlabelledMatchColumnCrop(text, rowUrls)
}

function stripSmiles(text) {
  return String(text ?? '')
    .replace(/<smiles\b[^>]*>[\s\S]*?<\/smiles>/gi, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * Page crops that sit after every SMILES line move up into the SMILES places in reading
 * order, so each drawing replaces its own codes (2020 P1 Q22 figure before "Which one ...",
 * Q24 Column-I drawings under "Column-I").
 */
export function cropsToSmilesPlace(text) {
  return cropLinesIntoSmilesPlaces(text, (line) => figureUrls(line).some((url) => parseOriginalCropBox(url)))
}

function cropCount(text) {
  return figureUrls(text).filter((url) => parseOriginalCropBox(url)).length
}

function smilesCount(text) {
  return (String(text ?? '').match(/<smiles\b/gi) || []).length
}

function cardHumanLocked(q) {
  return q?.adminEdited === true && !officialPyqCardIsMachineEdited(q)
}

/**
 * Expand cut option crops on one pending paper. Returns true when a card changed.
 * @param {string} paperId
 */
export async function expandCutOriginalOptionCrops(paperId) {
  if (typeof document === 'undefined' || typeof Image === 'undefined') return false
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper || String(paper.status) !== 'pending_review') return false
  const questions = Array.isArray(paper.questions) ? paper.questions : []
  const { unlabelledMatchRowsReason } = await import('./officialPyqLocalQuality.js')
  const boxes = []
  questions.forEach((q, index) => {
    if (!q || cardHumanLocked(q)) return
    for (const opt of Array.isArray(q.options) ? q.options : []) {
      for (const url of figureUrls(opt)) {
        const box = parseOriginalCropBox(url)
        if (box) boxes.push({ index, url, box })
      }
    }
  })
  const neighbors = boxes.map((b) => b.box)
  let changed = false
  const nextQuestions = questions.slice()
  for (let i = 0; i < questions.length; i += 1) {
    const q = questions[i]
    if (!q || cardHumanLocked(q)) continue
    let cut = false
    let figureCut = false
    let options = Array.isArray(q.options) ? q.options.map((o) => String(o ?? '')) : []
    let text = String(q.text ?? '')
    let passage = String(q.passageText ?? '')
    let solution = String(q.solution ?? '')
    let moved = false
    const cardBoxes = []
    for (const opt of options) {
      for (const url of figureUrls(opt)) {
        const box = parseOriginalCropBox(url)
        if (box) cardBoxes.push(box)
      }
    }
    for (let a = 0; a < cardBoxes.length; a += 1) {
      for (let b = a + 1; b < cardBoxes.length; b += 1) {
        const upper = cardBoxes[a].y0 <= cardBoxes[b].y0 ? cardBoxes[a] : cardBoxes[b]
        const lower = upper === cardBoxes[a] ? cardBoxes[b] : cardBoxes[a]
        let page = null
        try {
          page = await pagePixels(paperId, upper.page)
        } catch {
          page = null
        }
        const split = splitStacked(page, upper, lower)
        if (!split) continue
        upper.y1 = split.upper.y1
        lower.y0 = split.lower.y0
      }
    }
    for (let oi = 0; oi < options.length; oi += 1) {
      for (const url of figureUrls(options[oi])) {
        const box = parseOriginalCropBox(url)
        if (!box) continue
        const stacked = cardBoxes.find((item) => item.page === box.page && Math.abs(item.x0 - box.x0) < 0.02 && Math.abs(item.y0 - box.y0) < 0.03)
        const seed = stacked ? cropUrlWithBox(url, stacked) : url
        const growNeighbors = [
          ...boxes.filter((item) => item.index !== i).map((item) => item.box),
          ...cardBoxes,
        ]
        const grown = await growCrop(paperId, seed, growNeighbors, { option: true })
        if (grown.cut) cut = true
        if (grown.url !== url) {
          options[oi] = replaceUrl(options[oi], url, grown.url)
          moved = true
        }
        if (!grown.cut && /<smiles\b/i.test(options[oi]) && cropCount(options[oi])) {
          options[oi] = stripSmiles(options[oi]) || options[oi]
          moved = true
        }
      }
    }
    const growPart = async (part) => {
      let next = part
      let partCut = false
      const partBoxes = figureUrls(part).map(parseOriginalCropBox).filter(Boolean)
      const partNeighbors = [...neighbors, ...partBoxes]
      for (const url of figureUrls(part)) {
        const box = parseOriginalCropBox(url)
        if (!box) continue
        const grown = await growCrop(paperId, url, partNeighbors.filter((b) => b !== box))
        if (grown.cut) {
          figureCut = true
          partCut = true
        }
        if (grown.url !== url) {
          next = replaceUrl(next, url, grown.url)
          moved = true
        }
      }
      const codes = smilesCount(next)
      const crops = cropCount(next)
      const shownBelow = /\bshown below\b/i.test(next)
      if (codes && crops && !partCut && (crops >= codes || (shownBelow && crops >= 1))) {
        const stripped = stripSmiles(cropsToSmilesPlace(next))
        if (stripped && stripped !== next) {
          next = stripped
          moved = true
        }
      }
      return next
    }
    text = await growPart(text)
    if (unlabelledMatchRowsReason(text)) {
      const labelled = await splitUnlabelledMatchColumn(paperId, text)
      if (labelled !== text) {
        text = labelled
        moved = true
      }
    }
    if (passage) passage = await growPart(passage)
    if (solution) solution = await growPart(solution)
    const hadCut = q.optionCropCut === true
    const hadFigureCut = q.figureCropCut === true
    if (!moved && hadCut === cut && hadFigureCut === figureCut) continue
    const next = { ...q, options, text, solution }
    if (q.passageText != null || passage) next.passageText = passage
    if (cut) next.optionCropCut = true
    else delete next.optionCropCut
    if (figureCut) next.figureCropCut = true
    else delete next.figureCropCut
    nextQuestions[i] = next
    changed = true
  }
  if (!changed) return false
  return Boolean(updateOfficialPyqPendingPaper(paperId, { questions: nextQuestions, releaseAdminEditIndexes: nextQuestions.map((q, i) => (q !== questions[i] ? i : -1)).filter((i) => i >= 0) }))
}

/**
 * One pending paper that still has unchecked original option crops.
 * @returns {Promise<string>} paper id, or '' when none changed
 */
export async function expandPendingOriginalOptionCrops() {
  const papers = listOfficialPyqPendingSummaries('pending_review')
  const { unlabelledMatchRowsReason } = await import('./officialPyqLocalQuality.js')
  for (const row of papers) {
    const id = String(row?.id ?? '')
    if (!id) continue
    const paper = getOfficialPyqPendingPaper(id)
    const needs = (paper?.questions || []).some((q) => {
      const parts = [q?.text, q?.passageText, q?.solution, ...(Array.isArray(q?.options) ? q.options : [])]
      if (parts.some((part) => figureUrls(part).some((url) => parseOriginalCropBox(url) && !checked.has(url)))) return true
      if (!q || cardHumanLocked(q) || !unlabelledMatchRowsReason(q.text)) return false
      const column = matchColumnCropUrls(q.text)
      return column.length === 1 && !rowSplitTried.has(`${id}:${column[0]}`)
    })
    if (!needs) continue
    const changed = await expandCutOriginalOptionCrops(id)
    if (changed) return id
    // Mark remaining urls checked so the quality loop does not refetch every tick.
    for (const q of paper?.questions || []) {
      const parts = [q?.text, q?.passageText, q?.solution, ...(Array.isArray(q?.options) ? q.options : [])]
      for (const part of parts) {
        for (const url of figureUrls(part)) {
          if (parseOriginalCropBox(url) && !checked.has(url)) checked.set(url, url)
        }
      }
    }
  }
  return ''
}
