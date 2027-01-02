/**
 * Original-page option crops that stop while ink is still on the edge.
 * Expand the box on the same page until the edge is clean, then stop before the next option.
 * Pixels only. No Gemini.
 */

import { cropLinesIntoSmilesPlaces, isOriginalCropUrl } from './mathpixMedia.js'
import { isPrintedSolutionCrop } from './officialPyqCropIdentity.js'
import { recallCropCheck, rememberCropCheck, saveCropChecks } from './officialPyqCropMemory.js'
import {
  applyBookletFit,
  bookletFitPending,
  looksLikeBookletPaper,
  rememberBookletFit,
  requestBookletFit,
} from './officialPyqBookletCropFit.js'
import {
  getOfficialPyqPendingPaper,
  listOfficialPyqPendingSummaries,
  officialPyqCardIsMachineEdited,
  updateOfficialPyqPendingPaper,
} from './officialPyqPendingStore.js'

const FIGURE_URL =
  /\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}|!\[[^\]]*\]\(([^)\s]+)\)|(\/api\/official-pyq\/original\/crops\/[^\s)}]+)/g

/** @type {Map<string, { url: string, cut: boolean }>} fitted crop → the crop that replaced it */
const checked = new Map()
/** @type {Set<string>} pictures the background loop already looked at in this session */
const backgroundSeen = new Set()
/** Failures in a row before one pass stops waiting on a helper that is not answering. */
const MAX_FAILURES = 3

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
    // A stalled picture must not hold up this paper or every upload waiting behind it.
    const timer = setTimeout(() => {
      img.onload = null
      img.onerror = null
      img.src = ''
      reject(new Error('crop image timed out'))
    }, 45000)
    img.onload = () => {
      clearTimeout(timer)
      resolve(img)
    }
    img.onerror = () => {
      clearTimeout(timer)
      reject(new Error('crop image'))
    }
    img.src = url
  })
}

async function cropPixels(url) {
  const img = await loadImage(url)
  const canvas = document.createElement('canvas')
  canvas.width = img.naturalWidth || img.width
  canvas.height = img.naturalHeight || img.height
  try {
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return null
    ctx.drawImage(img, 0, 0)
    return ctx.getImageData(0, 0, canvas.width, canvas.height)
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}

async function anyEdgeCut(url) {
  const pixels = await cropPixels(url)
  if (!pixels) return false
  return /** @type {const} */ (['bottom', 'top', 'left', 'right']).some((edge) =>
    cropEdgeLooksCut(pixels.data, pixels.width, pixels.height, edge),
  )
}

/** @type {Map<string, ImageData>} */
const pages = new Map()
/** @type {Map<string, Promise<ImageData | null>>} */
const loadingPages = new Map()
/** Footer positions stay available after the much larger page pixels leave memory. */
/** @type {Map<string, number | null>} */
const pageFooters = new Map()
const MAX_CACHED_PAGE_BYTES = 64 * 1024 * 1024
const MAX_CACHED_PAGES = 8

async function pagePixels(paperId, page) {
  const key = `${paperId}:${page}`
  const hit = pages.get(key)
  if (hit) {
    pages.delete(key)
    pages.set(key, hit)
    return hit
  }
  const loading = loadingPages.get(key)
  if (loading) return loading
  const task = (async () => {
    const img = await loadImage(`/api/official-pyq/original/${encodeURIComponent(paperId)}/page/${page}`)
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth || img.width
    canvas.height = img.naturalHeight || img.height
    try {
      const ctx = canvas.getContext('2d', { willReadFrequently: true })
      if (!ctx) return null
      ctx.drawImage(img, 0, 0)
      const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height)
      pageFooters.set(key, pageFooterLimit(pixels))
      pages.set(key, pixels)
      let bytes = 0
      for (const cached of pages.values()) bytes += cached.width * cached.height * 4
      while (pages.size > 1 && (pages.size > MAX_CACHED_PAGES || bytes > MAX_CACHED_PAGE_BYTES)) {
        const oldest = pages.keys().next().value
        if (oldest === undefined) break
        const removed = pages.get(oldest)
        if (removed) bytes -= removed.width * removed.height * 4
        pages.delete(oldest)
      }
      return pixels
    } finally {
      canvas.width = 0
      canvas.height = 0
    }
  })()
  loadingPages.set(key, task)
  try {
    return await task
  } finally {
    loadingPages.delete(key)
  }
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
/** @type {WeakMap<object, Int16Array>} */
const rowRunsCache = new WeakMap()

function fullWidthRuns(page, y) {
  if (y < 0 || y >= page.height) return 0
  let cache = rowRunsCache.get(page)
  if (!cache) {
    cache = new Int16Array(page.height).fill(-1)
    rowRunsCache.set(page, cache)
  }
  if (cache[y] >= 0) return cache[y]
  let runs = 0
  let prev = false
  for (let x = Math.round(page.width * 0.1); x < Math.round(page.width * 0.95); x += 1) {
    const d = darkAt(page, x, y)
    if (d && !prev) runs += 1
    prev = d
  }
  cache[y] = runs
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

/**
 * Atom labels sit just above vertical chemical bonds, separated by a tiny white gap
 * (2024 P2 Q41). Include only small labels aligned with those bonds.
 */
function atomLabelsAboveBonds(page, box, limit) {
  const px = boxPx(page, box)
  const h = page.height
  const w = page.width
  const near = Math.max(3, Math.round(h * 0.004))
  const bondLen = Math.max(6, Math.round(h * 0.008))
  const bonds = []
  for (let x = Math.max(0, px.x0); x < Math.min(w, px.x1); x += 1) {
    let start = -1
    for (let y = px.y0; y <= px.y0 + near && y < px.y1; y += 1) {
      if (darkAt(page, x, y)) {
        start = y
        break
      }
    }
    if (start < 0) continue
    let length = 0
    for (let y = start; y < Math.min(px.y1, start + bondLen); y += 1) {
      if (!darkAt(page, x, y)) break
      length += 1
    }
    if (length >= bondLen) {
      bonds.push(x)
      continue
    }
    // Double bonds drawn diagonally also lead to an atom label (2019 P1 Q22).
    for (const dx of [-1, 1]) {
      let xx = x
      let diagonal = 0
      for (let y = start; y < Math.min(px.y1, start + bondLen); y += 1) {
        if (y > start && darkAt(page, xx + dx, y)) xx += dx
        else if (!darkAt(page, xx, y)) break
        diagonal += 1
      }
      if (diagonal >= bondLen && Math.abs(xx - x) >= 2) {
        bonds.push(x)
        break
      }
    }
  }
  if (!bonds.length) return null

  let y = px.y0 - 1
  let gap = 0
  while (y > 0 && rowDark(page, y, px.x0, px.x1) < 2) {
    y -= 1
    gap += 1
    if (gap > near) return null
  }
  const bottom = y
  let top = y
  const maxHeight = Math.max(8, Math.round(h * 0.018))
  while (y > 0 && bottom - y <= maxHeight && rowDark(page, y, px.x0, px.x1) >= 2) {
    top = y
    y -= 1
  }
  if (bottom - top + 1 < 3 || bottom - y > maxHeight) return null
  if (textRow(page, top, px.x0, px.x1)) return null

  // Group the label pixels into horizontal pieces.
  const columns = []
  for (let x = Math.max(0, px.x0); x < Math.min(w, px.x1); x += 1) {
    for (let r = top; r <= bottom; r += 1) {
      if (darkAt(page, x, r)) {
        columns.push(x)
        break
      }
    }
  }
  if (!columns.length) return null
  const groups = []
  const join = Math.max(2, Math.round(w * 0.004))
  for (const x of columns) {
    const last = groups[groups.length - 1]
    if (last && x - last[1] <= join) last[1] = x
    else groups.push([x, x])
  }
  const tolerance = Math.max(2, Math.round(w * 0.003))
  for (const [a, b] of groups) {
    if (b - a > w * 0.035) return null
    if (!bonds.some((x) => x >= a - tolerance && x <= b + tolerance)) return null
  }
  const next = Math.max(limit, (top - 2) / h)
  return next < box.y0 ? next : null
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

/** @type {WeakMap<object, number | null>} */
const footerCache = new WeakMap()

/**
 * The long horizontal rule above the publisher's footer. Returns the last safe
 * bottom edge for a crop, or null when the page has no such rule.
 * @param {{ width: number, height: number, data: ArrayLike<number> }} page
 * @returns {number | null}
 */
export function pageFooterLimit(page) {
  if (!page?.width || !page?.height || !page.data) return null
  if (footerCache.has(page)) return footerCache.get(page) ?? null
  const w = page.width
  const h = page.height
  let result = null
  const from = Math.floor(h * 0.85)
  const to = Math.min(h - 1, Math.ceil(h * 0.97))
  for (let y = from; y <= to; y += 1) {
    if (rowDark(page, y, 0, w) < w * 0.6) continue
    let run = 0
    let longest = 0
    let gap = 0
    let left = -1
    let right = -1
    for (let x = 0; x < w; x += 1) {
      if (darkAt(page, x, y)) {
        if (left < 0) left = x
        right = x
        run += gap + 1
        gap = 0
        longest = Math.max(longest, run)
      } else if (run > 0) {
        gap += 1
        if (gap > 2) {
          run = 0
          gap = 0
        }
      }
    }
    if (longest < w * 0.65) continue
    let end = y
    while (end + 1 < h && rowDark(page, end + 1, 0, w) >= w * 0.6) end += 1
    if (end - y + 1 > Math.max(4, h * 0.012)) {
      y = end
      continue
    }
    // A footer rule is separated from the content above and has publisher text below it.
    const above = Math.max(0, y - Math.max(2, Math.round(h * 0.002)))
    if (rowDark(page, above, 0, w) > w * 0.03) {
      y = end
      continue
    }
    let footerInk = 0
    const belowEnd = Math.min(h, end + 1 + Math.round(h * 0.035))
    for (let b = end + 1; b < belowEnd; b += 1) footerInk += rowDark(page, b, Math.max(0, left), Math.min(w, right + 1))
    if (footerInk < w * 0.1) {
      y = end
      continue
    }
    // Nothing substantial is printed below a footer except its own small lines.
    result = Math.max(0, (y - Math.max(2, Math.round(h * 0.003))) / h)
    break
  }
  footerCache.set(page, result)
  return result
}

async function recrop(paperId, box) {
  const first = await recropOnce(paperId, box)
  if (first !== undefined) return first
  // The helper was busy or restarting. One more try saves a false "cut picture" warning.
  await new Promise((resolve) => setTimeout(resolve, 1500))
  return (await recropOnce(paperId, box)) ?? null
}

/** @returns {Promise<string | null | undefined>} undefined when another try may work */
async function recropOnce(paperId, box) {
  try {
    const res = await fetch(`/api/official-pyq/original/${encodeURIComponent(paperId)}/crop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // growBoxOnPage already fitted box against page pixels and sibling neighbors; server refine must not expand it into the next row (2025 P1 Q30).
      body: JSON.stringify({ ...box, refine: false }),
      ...(typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? { signal: AbortSignal.timeout(45000) }
        : {}),
    })
    if (res.status >= 500) return undefined
    if (!res.ok) return null
    const data = await res.json()
    const url = String(data?.url ?? '').trim()
    return url && isOriginalCropUrl(url) ? url : null
  } catch {
    // Keep the original picture and the other repairs already made on this paper.
    return undefined
  }
}

function cropKey(scope, url, mode) {
  return `${scope}|${mode}|${url}`
}

function knownCrop(scope, url, mode) {
  const key = cropKey(scope, url, mode)
  const hit = checked.get(key)
  if (hit) return hit
  const saved = recallCropCheck(key) || recallCropCheck(cropKey(scope, url, 'locked'))
  return saved ? { url, cut: saved.cut } : null
}

/**
 * Grow one original-page crop while the edge is still cut.
 * @returns {Promise<{ url: string, cut: boolean }>}
 */
async function growCrop(paperId, url, neighbors, { option = false, printedSolution = false, seed = null, run = {} } = {}) {
  const scope = run.scope || paperId
  const mode = printedSolution ? 'printed' : option ? 'option' : 'figure'
  const cached = knownCrop(scope, url, mode)
  if (cached) return cached
  let box = parseOriginalCropBox(url)
  if (!box) return { url, cut: false }
  if ((run.failures || 0) >= MAX_FAILURES) return { url, cut: false, unknown: true }
  let page = null
  try {
    page = await pagePixels(paperId, box.page)
  } catch {
    page = null
  }
  if (!page) {
    run.failures = (run.failures || 0) + 1
    try {
      return { url, cut: await anyEdgeCut(url), unknown: true }
    } catch {
      return { url, cut: false, unknown: true }
    }
  }
  const start = { ...box }
  if (seed) box = { ...seed }
  const footer = pageFooterLimit(page)
  let grown
  if (printedSolution) {
    // The printed Sol. locator already bounded this block. Only remove a footer that got in.
    const trimmed = { ...box }
    if (footer != null && box.y1 > footer && box.y0 < footer - 0.005) trimmed.y1 = footer
    grown = { box: trimmed, cut: false }
  } else {
    grown = growBoxOnPage(page, box, neighbors, { option })
  }
  box = grown.box
  const cut = grown.cut
  let current = url
  const same = ['x0', 'y0', 'x1', 'y1'].every((k) => Math.abs(box[k] - start[k]) < 0.0005)
  if (!same) {
    const next = await recrop(paperId, box)
    if (!next) {
      // The unchanged picture still needs repair; do not remember it as clean.
      run.failures = (run.failures || 0) + 1
      return { url, cut: true, unknown: true }
    }
    current = next
  }
  run.failures = 0
  if (printedSolution && current.includes('?') && !current.includes('printed_solution=')) {
    current += '&printed_solution=1'
  }
  const result = { url: current, cut }
  checked.set(cropKey(scope, url, mode), result)
  checked.set(cropKey(scope, current, mode), result)
  // The fitted picture is final. Fitting it again would creep a little further on every pass.
  rememberCropCheck(cropKey(scope, current, mode), { cut })
  return result
}

/**
 * A circuit label such as "Input" can sit a short white gap outside the crop.
 * Include that short label, and stop before the next column.
 */
function includeDetachedSideLabels(page, box, neighbors) {
  let next = { ...box }
  for (const edge of /** @type {const} */ (['left', 'right'])) {
    const px = boxPx(page, next)
    const dir = edge
    const limit = cropGrowLimit(next, neighbors || [], dir)
    const searchDist = Math.max(8, Math.round(page.width * 0.03))
    const hardDist = Math.max(searchDist, Math.round(page.width * 0.04))
    const maxGap = Math.max(4, Math.round(page.width * 0.012))
    const y0 = Math.max(0, px.y0 - 2)
    const y1 = Math.min(page.height, px.y1 + 2)
    let farthest = edge === 'left' ? px.x0 : px.x1 - 1
    let seenInk = false
    let ended = false
    let gap = 0
    for (let d = 1; d <= hardDist + maxGap + 1; d += 1) {
      if (d > hardDist && (!seenInk || gap === 0)) break
      const x = edge === 'left' ? px.x0 - d : px.x1 - 1 + d
      if (x < 1 || x >= page.width - 1) break
      const frac = x / page.width
      if (edge === 'left' && frac < limit) break
      if (edge === 'right' && frac > limit) break
      let ink = 0
      for (let y = y0; y < y1; y += 1) {
        if (darkAt(page, x, y)) ink += 1
      }
      // A column rule is a tall line. Do not walk through it into the other column.
      if (ink > (y1 - y0) * 0.45) {
        ended = gap > 0
        break
      }
      if (ink > 0) {
        farthest = x
        seenInk = true
        gap = 0
      } else {
        gap += 1
        if (gap > maxGap) {
          ended = true
          break
        }
        if (!seenInk && d >= searchDist) break
      }
    }
    // Ink that keeps going is the next sentence or drawing, so leave it out.
    if (!seenInk || !ended) continue
    const from = edge === 'left' ? farthest : px.x1
    const to = edge === 'left' ? px.x0 : farthest + 1
    let tallest = 0
    let band = 0
    for (let y = y0; y < y1; y += 1) {
      band = rowDark(page, y, from, to) > 0 ? band + 1 : 0
      tallest = Math.max(tallest, band)
    }
    if (tallest > Math.max(30, page.height * 0.03)) continue
    if (edge === 'left') next = { ...next, x0: Math.max(limit, (farthest - 2) / page.width) }
    else next = { ...next, x1: Math.min(limit, (farthest + 3) / page.width) }
  }
  return next
}

/**
 * A solution crop that runs into the next question leaves a blank gap and then a
 * small fragment. Pull the bottom edge back above that fragment.
 */
function trimTrailingSeparateBlock(page, box, neighbors) {
  const px = boxPx(page, box)
  let continuesBelow = boxEdgeCut(page, box, 'bottom')
  // A clean edge is trimmed only when another picture starts right below it.
  if (!continuesBelow && cropGrowLimit(box, neighbors || [], 'down') - box.y1 < 0.02) {
    const look = Math.min(page.height - 1, px.y1 + Math.max(2, Math.round(page.height * 0.004)))
    for (let y = px.y1; y <= look; y += 1) {
      if (rowDark(page, y, px.x0, px.x1) > 0) {
        continuesBelow = true
        break
      }
    }
  }
  if (!continuesBelow) return box
  const floor = px.y0 + Math.round((px.y1 - px.y0) * 0.45)
  const blank = Math.max(2, Math.round((px.x1 - px.x0) * 0.006))
  const emptyRow = (row) => rowDark(page, row, px.x0, px.x1) <= blank
  let y = Math.min(page.height - 1, px.y1 - 1)
  const maxSkip = Math.max(3, Math.round(page.height * 0.008))
  let skipped = 0
  while (y > floor && emptyRow(y) && skipped < maxSkip) {
    y -= 1
    skipped += 1
  }
  const minGap = Math.max(8, Math.round(page.height * 0.012))
  let trail = 0
  let smallGap = 0
  while (y > floor) {
    if (!emptyRow(y)) {
      trail += 1
      smallGap = 0
      y -= 1
      continue
    }
    smallGap += 1
    if (smallGap >= minGap) break
    y -= 1
  }
  if (trail < 2 || trail > page.height * 0.06 || smallGap < minGap) return box
  let gap = smallGap
  while (y > floor && emptyRow(y)) {
    y -= 1
    gap += 1
  }
  if (gap < minGap || y <= floor) return box
  const y1 = Math.min(box.y1, (y + 3) / page.height)
  if (y1 - box.y0 < 0.04) return box
  return { ...box, y1 }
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
  let completedTop = false
  const footer = pageFooterLimit(page)
  if (footer != null && box.y1 > footer && box.y0 < footer - 0.005) {
    box.y1 = footer
    start.y1 = footer
  }
  if (option) box = trimOptionLabel(page, box)
  const edges = /** @type {const} */ ([
    ['bottom', 'down'],
    ['top', 'up'],
    ['left', 'left'],
    ['right', 'right'],
  ])
  const maxGrow = option ? 0.05 : 0.15
  const cap = {
    down: Math.min(0.98, start.y1 + maxGrow, footer != null && start.y0 < footer ? footer : 0.98),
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
      const grownTo = nowCut
        ? null
        : dir === 'down'
          ? inkPastEdge(page, box, dir, limit, option ? 8 : 45)
          : dir === 'up' && !option && step === 0
            ? atomLabelsAboveBonds(page, box, limit)
            : null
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
    if (dir === 'up' && !option && box.y0 < start.y0 && boxEdgeCut(page, start, 'top')) {
      // A single blank scan row inside a line must not leave the top of that line cut off.
      const limit = Math.max(cropGrowLimit(box, neighbors, 'up'), cap.up)
      const px = boxPx(page, box)
      let top = px.y0
      let last = -1
      let gap = 0
      const maxGap = Math.max(1, Math.round(page.height * 0.0015))
      // The rest of a cut formula can look like a text line; include only one short line.
      const maxRise = Math.max(6, Math.round(page.height * 0.016))
      let ended = false
      for (let y = px.y0 - 1; y > Math.max(0, Math.round(limit * page.height), px.y0 - maxRise); y -= 1) {
        if (rowDark(page, y, px.x0, px.x1) > 0) {
          last = y
          gap = 0
        } else {
          gap += 1
          if (gap > maxGap) {
            ended = true
            break
          }
        }
      }
      if (last >= 0 && ended) {
        top = Math.max(Math.round(limit * page.height), last - 2)
        box = { ...box, y0: Math.min(box.y0, top / page.height) }
        completedTop = true
      }
    }
    box = pullOffText(page, box, edge)
  }
  if (option) box = trimOptionLabel(page, box)
  if (!completedTop) box = trimTextLineInside(page, box, 'top')
  box = trimTextLineInside(page, box, 'bottom')
  if (footer != null && box.y1 > footer && box.y0 < footer - 0.005) box.y1 = footer
  if (!option) box = trimBelowSharedFigureRow(page, box, neighbors)
  box = finishClippedLabels(page, box, neighbors, footer)
  if (!option) box = includeReactionArrowLabels(page, box, neighbors, start)
  if (!option) {
    box = includeDetachedSideLabels(page, box, neighbors)
    box = trimTrailingSeparateBlock(page, box, neighbors)
  }
  const cutEdges = ['bottom', 'top', 'left', 'right'].filter((edge) => boxEdgeCut(page, box, edge))
  return { box, cut: cutEdges.length > 0, cutEdges }
}

/**
 * Side-by-side drawings share a row of captions. Remove answer text caught below
 * that row when one drawing's crop extends farther down than its siblings (2019 P1 Q22).
 */
function trimBelowSharedFigureRow(page, box, neighbors) {
  const row = [box]
  for (const other of neighbors || []) {
    if (!other || other.page !== box.page) continue
    if (Math.abs(other.y0 - box.y0) > 0.02) continue
    if (other.x1 > box.x0 + 0.005 && other.x0 < box.x1 - 0.005) continue
    if (row.some((r) => Math.abs(r.x0 - other.x0) < 0.005 && Math.abs(r.x1 - other.x1) < 0.005)) continue
    row.push(other)
  }
  if (row.length < 3) return box
  row.sort((a, b) => a.x0 - b.x0)
  const h = page.height
  const left = Math.max(0, Math.round(row[0].x0 * page.width))
  const right = Math.min(page.width, Math.round(row[row.length - 1].x1 * page.width))
  const top = Math.round(Math.max(...row.map((r) => r.y0)) * h)
  const bottom = Math.round(box.y1 * h)
  const shortest = Math.round(Math.min(...row.map((r) => r.y1)) * h)
  if (bottom - shortest < h * 0.012) return box

  // Split the area into horizontal bands separated by white rows across the whole set.
  const bands = []
  let band = null
  for (let y = Math.max(0, top); y < Math.min(h, bottom); y += 1) {
    if (rowDark(page, y, left, right) > 0) {
      if (!band) {
        band = { top: y, bottom: y }
        bands.push(band)
      } else band.bottom = y
    } else band = null
  }
  for (let i = 1; i < bands.length - 1; i += 1) {
    const caption = bands[i]
    const height = caption.bottom - caption.top + 1
    if (height > h * 0.016 || caption.top < top + h * 0.025) continue
    // Every drawing has a small caption on this same line.
    const captioned = row.every((r) => {
      const a = Math.round(r.x0 * page.width)
      const b = Math.round(r.x1 * page.width)
      let lo = b
      let hi = a
      for (let y = caption.top; y <= caption.bottom; y += 1) {
        for (let x = a; x < b; x += 1) {
          if (darkAt(page, x, y)) {
            lo = Math.min(lo, x)
            hi = Math.max(hi, x)
          }
        }
      }
      return hi >= lo && hi - lo <= page.width * 0.025
    })
    if (!captioned) continue
    const next = bands[i + 1]
    const boundary = Math.floor((caption.bottom + next.top) / 2)
    if (boundary > shortest + h * 0.004) continue
    // The following lines must spread across at least two neighbouring drawing columns.
    const occupied = row.filter((r) => {
      for (let y = next.top; y <= next.bottom; y += 1) {
        if (rowDark(page, y, Math.round(r.x0 * page.width), Math.round(r.x1 * page.width)) > 0) return true
      }
      return false
    })
    if (occupied.length < 2) continue
    return { ...box, y1: boundary / h }
  }
  return box
}

/**
 * Finish a small label whose stroke crosses the crop edge (2026 P1 Q29).
 * Follow only connected ink, and stop before the next picture.
 */
function finishClippedLabels(page, initial, neighbors, footer) {
  let box = { ...initial }
  for (const edge of /** @type {const} */ (['bottom', 'top', 'left', 'right'])) {
    const px = boxPx(page, box)
    const vertical = edge === 'bottom' || edge === 'top'
    const forward = edge === 'bottom' || edge === 'right'
    const sign = forward ? 1 : -1
    const size = vertical ? page.height : page.width
    const crossSize = vertical ? page.width : page.height
    const boundary = edge === 'bottom' ? px.y1 - 1 : edge === 'top' ? px.y0 : edge === 'right' ? px.x1 - 1 : px.x0
    const from = Math.max(0, vertical ? px.x0 : px.y0)
    const to = Math.min(crossSize, vertical ? px.x1 : px.y1)
    const ink = (distance, cross) => {
      const a = boundary + sign * distance
      const c = cross
      if (a < 0 || a >= size || c < 0 || c >= crossSize) return false
      const x = vertical ? c : a
      const y = vertical ? a : c
      const i = (y * page.width + x) * 4
      return page.data[i] + page.data[i + 1] + page.data[i + 2] < 600
    }
    let limit = forward ? 0.98 : 0.02
    if (edge === 'bottom' && footer != null && box.y0 < footer) limit = Math.min(limit, footer)
    const dir = edge === 'bottom' ? 'down' : edge === 'top' ? 'up' : edge
    for (const other of neighbors || []) {
      if (!other || other.page !== box.page) continue
      if (vertical ? !overlapsX(box, other) : !overlapsY(box, other)) continue
      if (dir === 'down' && other.y0 >= box.y1 - 0.008 && other.y0 > box.y0 + 0.01) limit = Math.min(limit, other.y0)
      if (dir === 'up' && other.y1 <= box.y0 + 0.008 && other.y1 < box.y1 - 0.01) limit = Math.max(limit, other.y1)
      if (dir === 'right' && other.x0 >= box.x1 - 0.008 && other.x0 > box.x0 + 0.01) limit = Math.min(limit, other.x0)
      if (dir === 'left' && other.x1 <= box.x0 + 0.008 && other.x1 < box.x1 - 0.01) limit = Math.max(limit, other.x1)
    }
    const maxDistance = Math.max(4, Math.round(size * 0.012))
    const maxWidth = Math.max(12, Math.round(crossSize * 0.045))
    const pad = Math.round((to - from) * 0.04)
    const seen = new Set()
    let farthest = 0
    let touchesEdge = false
    for (let c = from + pad; c < to - pad; c += 1) {
      if (!ink(0, c) || seen.has(`${0}:${c}`)) continue
      const queue = [[0, c]]
      seen.add(`${0}:${c}`)
      let bad = false
      let depth = 0
      let lo = c
      let hi = c
      for (let n = 0; n < queue.length; n += 1) {
        const [d, k] = queue[n]
        depth = Math.max(depth, d)
        lo = Math.min(lo, k)
        hi = Math.max(hi, k)
        if (d > maxDistance || hi - lo > maxWidth || queue.length > 1500) {
          bad = true
          break
        }
        for (let dd = -1; dd <= 1; dd += 1) {
          for (let dc = -1; dc <= 1; dc += 1) {
            const nd = d + dd
            const nk = k + dc
            if (nd < 0 || (!dd && !dc)) continue
            const key = `${nd}:${nk}`
            if (seen.has(key) || !ink(nd, nk)) continue
            seen.add(key)
            queue.push([nd, nk])
          }
        }
      }
      if (!bad && depth > 0) farthest = Math.max(farthest, depth)
      if (!bad && depth === 0) touchesEdge = true
    }
    let margin = 1
    if (!farthest && touchesEdge) {
      // The label ends exactly on the edge; add only blank pixels so a sharper render keeps it whole.
      margin = Math.max(2, Math.round(size * 0.003))
      for (let d = 1; d <= margin; d += 1) {
        let blocked = false
        for (let c = from; c < to; c += 1) {
          if (ink(d, c)) {
            blocked = true
            break
          }
        }
        if (blocked) {
          margin = d - 1
          break
        }
      }
      if (!margin) continue
    } else if (!farthest) continue
    const last = boundary + sign * farthest
    // Include the last ink pixel and, when there is room, a little white space.
    let target = forward ? (last + 1 + margin) / size : (last - margin) / size
    const required = !farthest
      ? forward ? (last + 2) / size : (last - 1) / size
      : forward ? (last + 1) / size : last / size
    if (forward) {
      if (required > limit + 0.00001) continue
      target = Math.min(target, limit)
      if (edge === 'bottom') box.y1 = Math.max(box.y1, target)
      else box.x1 = Math.max(box.x1, target)
    } else {
      if (required < limit - 0.00001) continue
      target = Math.max(target, limit)
      if (edge === 'top') box.y0 = Math.min(box.y0, target)
      else box.x0 = Math.min(box.x0, target)
    }
  }
  return box
}

/**
 * Reagents printed directly over a reaction arrow belong to the reaction (2019 P1 Q24).
 * Keep one short label line, and stop before the question text above it.
 */
function includeReactionArrowLabels(page, box, neighbors, start) {
  const px = boxPx(page, box)
  const w = page.width
  const h = page.height
  const x0 = Math.max(0, px.x0)
  const x1 = Math.min(w, px.x1)
  const minLen = Math.max(24, Math.round(w * 0.05))
  const maxLen = Math.round(w * 0.35)
  const headLen = Math.max(6, Math.round(w * 0.018))
  const headHeight = Math.max(5, Math.round(h * 0.009))
  const arrows = []

  const vertical = (x, y, dir, max) => {
    let n = 0
    for (let k = 1; k <= max; k += 1) {
      if (!darkAt(page, x, y + dir * k)) break
      n += 1
    }
    return n
  }
  const hasHead = (end, inward, y) => {
    let upper = 0
    let lower = 0
    for (let k = 0; k < headLen; k += 1) {
      const x = end + inward * k
      const up = vertical(x, y, -1, headHeight + 1)
      const down = vertical(x, y, 1, headHeight + 1)
      if (up > headHeight || down > headHeight) return false
      upper = Math.max(upper, up)
      lower = Math.max(lower, down)
    }
    return upper >= 2 && lower >= 2
  }

  const from = Math.max(1, px.y0)
  const originalTop = start ? Math.max(px.y0, Math.round(start.y0 * h)) : px.y0
  const to = Math.min(h - 1, px.y1 - 1, originalTop + Math.round(h * 0.032))
  for (let y = from; y <= to; y += 1) {
    let x = x0
    while (x < x1) {
      if (!darkAt(page, x, y)) {
        x += 1
        continue
      }
      const a = x
      while (x < x1 && darkAt(page, x, y)) x += 1
      const b = x - 1
      const length = b - a + 1
      if (length < minLen || length > maxLen) continue
      if (arrows.some((r) => Math.abs(r.y - y) <= 3 && Math.abs(r.a - a) < headLen && Math.abs(r.b - b) < headLen)) continue
      let thin = 0
      let middle = 0
      for (let c = a + Math.round(length * 0.3); c <= b - Math.round(length * 0.3); c += 1) {
        middle += 1
        if (vertical(c, y, -1, 4) + vertical(c, y, 1, 4) <= 3) thin += 1
      }
      if (!middle || thin < middle * 0.8) continue
      if (hasHead(b, -1, y) || hasHead(a, 1, y)) arrows.push({ a, b, y })
    }
  }
  if (!arrows.length) return box

  let target = px.y0
  let labelBoundary = null
  let labelTopmost = null
  const maxGap = Math.max(3, Math.round(h * 0.005))
  const maxHeight = Math.max(8, Math.round(h * 0.02))
  for (const arrow of arrows) {
    const inset = Math.max(headLen, Math.round((arrow.b - arrow.a) * 0.2))
    const a = arrow.a + inset
    const b = arrow.b - inset
    if (b <= a) continue
    let y = arrow.y - 1
    // Leave the arrow shaft and find the white gap beneath its reagent.
    while (y > 0 && arrow.y - y <= maxGap && rowDark(page, y, a, b + 1) > 0) y -= 1
    if (arrow.y - y > maxGap) continue
    while (y > 0 && arrow.y - y <= maxGap && rowDark(page, y, a, b + 1) === 0) y -= 1
    if (y <= 0 || arrow.y - y > maxGap) continue

    const bottom = y
    let top = y
    let gap = 0
    let ended = false
    for (; y > 0 && bottom - y <= maxHeight; y -= 1) {
      if (rowDark(page, y, a, b + 1) > 0) {
        top = y
        gap = 0
      } else {
        gap += 1
        if (gap >= Math.max(2, Math.round(h * 0.002))) {
          ended = true
          break
        }
      }
    }
    if (!ended || bottom - top + 1 < 3 || bottom - y > maxHeight) continue

    // Dots and tall letters at either end of the arrow are part of the same label.
    const fullA = Math.max(x0, arrow.a)
    const fullB = Math.min(x1, arrow.b + 1)
    let fullGap = 0
    for (let r = top; r > 0 && bottom - r <= maxHeight; r -= 1) {
      if (rowDark(page, r, fullA, fullB) > 0) {
        top = Math.min(top, r)
        fullGap = 0
      } else {
        fullGap += 1
        if (fullGap >= Math.max(2, Math.round(h * 0.002))) break
      }
    }

    // A sentence above the figure usually extends beyond the reaction arrows.
    let outside = 0
    let inside = 0
    const margin = Math.round(w * 0.012)
    for (let r = top; r <= bottom; r += 1) {
      for (let c = x0; c < x1; c += 1) {
        if (!darkAt(page, c, r)) continue
        if (arrows.some((other) => c >= other.a - margin && c <= other.b + margin)) inside += 1
        else outside += 1
      }
    }
    if (!inside || outside > inside * 0.15) continue

    let pad = 0
    const wantPad = Math.max(2, Math.round(h * 0.002))
    while (pad < wantPad && top - pad - 1 > 0 && rowDark(page, top - pad - 1, x0, x1) === 0) pad += 1
    const next = top - pad
    labelBoundary = labelBoundary == null ? next : Math.min(labelBoundary, next)
    labelTopmost = labelTopmost == null ? top : Math.min(labelTopmost, top)
    if (next < target) target = next
  }
  // Growing a cut reagent label must not carry the crop into the question above it.
  if (
    labelBoundary != null &&
    start &&
    Math.round(start.y0 * h) >= labelTopmost &&
    px.y0 < labelBoundary
  ) {
    let extraInk = false
    for (let y = Math.max(0, px.y0); y < labelBoundary; y += 1) {
      if (rowDark(page, y, x0, x1) > 0) {
        extraInk = true
        break
      }
    }
    if (extraInk) return { ...box, y0: labelBoundary / h }
  }
  if (target >= px.y0) return box
  const limit = Math.max(0.02, cropGrowLimit(box, neighbors || [], 'up'))
  if (target / h < limit) return box
  return { ...box, y0: target / h }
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
async function splitUnlabelledMatchColumn(paperId, text, scope = paperId) {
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
  if (!page) rowSplitTried.delete(key)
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
    if (!url) {
      rowSplitTried.delete(key)
      return text
    }
    // Row crops are already tight; growing them would reach into the next row.
    rememberCropCheck(cropKey(scope, url, 'locked'), { locked: true })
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

/** @type {Map<string, number>} */
const cutSolutionTried = new Map()

/**
 * A solution made of one picture can lose its last lines if picture fitting trims
 * the cut text away. Locate the whole printed Sol. block instead (2019 P2 Q7).
 */
async function restoreCutPrintedSolution(paperId, index, card, run = {}) {
  const solution = String(card?.solution ?? '').trim()
  const urls = figureUrls(solution)
  if (urls.length !== 1) return ''
  const url = urls[0]
  const box = parseOriginalCropBox(url)
  if (!box) return ''
  const rest = solution
    .replace(/\\includegraphics(?:\[[^\]]*\])?\{[^}]+\}/g, '')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
    .replace(url, '')
    .trim()
  if (rest) return ''
  const key = `${paperId}:${index}:${url}`
  const tried = cutSolutionTried.get(key)
  if (tried && Date.now() - tried < 5 * 60 * 1000) return ''
  const memoryKey = cropKey(run.scope || paperId, url, 'solution')
  if (recallCropCheck(memoryKey) || (run.failures || 0) >= MAX_FAILURES) return ''
  try {
    const page = await pagePixels(paperId, box.page)
    if (!page) return ''
    /** @type {Array<'bottom' | 'top' | 'left' | 'right'>} */
    let cutEdges = /** @type {const} */ (['bottom', 'top', 'left', 'right']).filter((edge) =>
      boxEdgeCut(page, box, edge),
    )
    // An earlier pass may have trimmed the cut line away, leaving a clean edge but an incomplete solution.
    if (!cutEdges.length && card.figureCropCut === true && !isPrintedSolutionCrop(card, url)) {
      cutEdges = ['bottom', 'top']
    }
    if (!cutEdges.length) {
      rememberCropCheck(memoryKey)
      return ''
    }
    cutSolutionTried.set(key, Date.now())
    const { officialPyqPrintedNumberPlace } = await import('./officialPyqOriginalCompare.js')
    const place = officialPyqPrintedNumberPlace(paperId, index, card)
    const res = await fetch(`/api/official-pyq/original/${encodeURIComponent(paperId)}/printed-solution-crop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        printed_number: place.number,
        card_text: String(card.text ?? ''),
        occurrence: place.occurrence,
        same_number_count: place.sameNumberCount,
      }),
      ...(typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
        ? { signal: AbortSignal.timeout(120000) }
        : {}),
    })
    if (res.status >= 500) return ''
    rememberCropCheck(memoryKey)
    if (!res.ok) return ''
    const got = await res.json()
    const found = Array.isArray(got?.urls) ? got.urls.map((u) => String(u || '').trim()).filter(Boolean) : []
    if (!got?.ok || !found.length) return ''
    const boxes = found.map(parseOriginalCropBox)
    if (boxes.some((b) => !b)) return ''
    const same = boxes.find((b) => b && b.page === box.page)
    if (!same) return ''
    const overlapW = Math.max(0, Math.min(box.x1, same.x1) - Math.max(box.x0, same.x0))
    const overlapH = Math.max(0, Math.min(box.y1, same.y1) - Math.max(box.y0, same.y0))
    const area = (box.x1 - box.x0) * (box.y1 - box.y0)
    // The located solution must be the same block, and must extend past a cut edge.
    if ((overlapW * overlapH) / area < 0.7) return ''
    const extendsPastCut =
      (cutEdges.includes('bottom') &&
        (same.y1 > box.y1 + 0.001 || boxes.some((b) => b && b.page > box.page))) ||
      (cutEdges.includes('top') &&
        (same.y0 < box.y0 - 0.001 || boxes.some((b) => b && b.page < box.page))) ||
      (cutEdges.includes('left') && same.x0 < box.x0 - 0.001) ||
      (cutEdges.includes('right') && same.x1 > box.x1 + 0.001)
    if (!extendsPastCut) return ''
    const result = []
    for (let i = 0; i < found.length; i += 1) {
      let next = found[i]
      const b = boxes[i]
      if (!b) return ''
      const p = await pagePixels(paperId, b.page)
      if (!p) return ''
      const footer = pageFooterLimit(p)
      if (footer != null && b.y1 > footer && b.y0 < footer - 0.005) {
        const trimmed = await recrop(paperId, { ...b, y1: footer })
        if (!trimmed) return ''
        next = trimmed
      }
      if (next.includes('?') && !next.includes('printed_solution=')) next += '&printed_solution=1'
      result.push(`\\includegraphics{${next}}`)
    }
    return result.join('\n')
  } catch {
    return ''
  }
}

function cardHumanLocked(q) {
  return q?.adminApproved === true || (q?.adminEdited === true && !officialPyqCardIsMachineEdited(q))
}

/**
 * Expand cut option crops on one pending paper. Returns true when a card changed.
 * @param {string} paperId
 */
export function expandCutOriginalOptionCrops(paperId, { headless = false } = {}) {
  if (!headless && (typeof document === 'undefined' || typeof Image === 'undefined')) {
    return Promise.resolve(false)
  }
  // The upload repair, Auto-fix and the background loop share one pass per paper.
  const running = runningPasses.get(paperId)
  if (running) return running
  const pass = passQueue
    .catch(() => false)
    .then(() => expandCropsOnce(paperId))
    .finally(() => {
      runningPasses.delete(paperId)
      saveCropChecks()
      if (!runningPasses.size) pages.clear()
    })
  runningPasses.set(paperId, pass)
  passQueue = pass
  return pass
}

/** @type {Map<string, Promise<boolean>>} */
const runningPasses = new Map()
/** @type {Promise<boolean>} */
let passQueue = Promise.resolve(false)

const cropScope = (paperId, paper) => `${paperId}@${Number(paper?.originalAttachedAt) || 0}`

async function expandCropsOnce(paperId) {
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper || String(paper.status) !== 'pending_review') return false
  const run = { scope: cropScope(paperId, paper), failures: 0 }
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
  const booklet = await requestBookletFit(paperId, run.scope, paper, questions, cardHumanLocked)
  // Ordinary fitting would pull booklet pictures into the next column; wait for the helper.
  if (booklet.state === 'down') return false
  const inBooklet = booklet.state === 'done'
  const settled = (url) => inBooklet && !url.includes('-institute-')
  let changed = false
  const nextQuestions = questions.slice()
  for (let i = 0; i < questions.length; i += 1) {
    const q = questions[i]
    if (!q || cardHumanLocked(q)) continue
    let cut = false
    let figureCut = false
    let optionUnknown = false
    let figureUnknown = false
    let options = Array.isArray(q.options) ? q.options.map((o) => String(o ?? '')) : []
    let text = String(q.text ?? '')
    let passage = String(q.passageText ?? '')
    let solution = String(q.solution ?? '')
    let moved = false
    let fitted = null
    if (inBooklet) {
      fitted = applyBookletFit(q, booklet.results.get(i))
      moved = fitted.text !== text || fitted.solution !== solution || fitted.options.some((o, k) => o !== options[k])
      ;({ text, solution, options } = fitted)
    }
    const cardBoxes = []
    const seedOf = new Map()
    let freshOption = false
    for (const opt of options) {
      for (const url of figureUrls(opt)) {
        const box = parseOriginalCropBox(url)
        if (!box) continue
        cardBoxes.push(box)
        seedOf.set(url, box)
        if (!settled(url) && !knownCrop(run.scope, url, 'option')) freshOption = true
      }
    }
    for (let a = 0; freshOption && a < cardBoxes.length; a += 1) {
      for (let b = a + 1; b < cardBoxes.length; b += 1) {
        const upper = cardBoxes[a].y0 <= cardBoxes[b].y0 ? cardBoxes[a] : cardBoxes[b]
        const lower = upper === cardBoxes[a] ? cardBoxes[b] : cardBoxes[a]
        if (upper.page !== lower.page || !overlapsX(upper, lower) || lower.y0 - upper.y1 > 0.03) continue
        if (run.failures >= MAX_FAILURES) continue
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
        const growNeighbors = [
          ...boxes.filter((item) => item.index !== i && item.box.page === box.page).map((item) => item.box),
          ...cardBoxes,
        ]
        const grown = settled(url)
          ? { url, cut: false }
          : await growCrop(paperId, url, growNeighbors, { option: true, seed: seedOf.get(url), run })
        if (grown.cut) cut = true
        if (grown.unknown) optionUnknown = true
        if (grown.url !== url) {
          options[oi] = replaceUrl(options[oi], url, grown.url)
          moved = true
        }
        if (!grown.cut && !grown.unknown && /<smiles\b/i.test(options[oi]) && cropCount(options[oi])) {
          options[oi] = stripSmiles(options[oi]) || options[oi]
          moved = true
        }
      }
    }
    const growPart = async (part, solutionPart = false) => {
      let next = part
      let partCut = false
      const partBoxes = figureUrls(part).map(parseOriginalCropBox).filter(Boolean)
      const partNeighbors = [...neighbors, ...partBoxes]
      for (const url of figureUrls(part)) {
        const box = parseOriginalCropBox(url)
        if (!box) continue
        const printedSolution = solutionPart && isPrintedSolutionCrop(q, url)
        const grown = settled(url) && part !== passage
          ? { url, cut: false }
          : await growCrop(paperId, url, partNeighbors.filter((b) => b !== box && b.page === box.page), { printedSolution, run })
        if (grown.unknown) {
          figureUnknown = true
          partCut = true
        }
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
    if (!inBooklet && unlabelledMatchRowsReason(text)) {
      const labelled = await splitUnlabelledMatchColumn(paperId, text, run.scope)
      if (labelled !== text) {
        text = labelled
        moved = true
      }
    }
    if (passage) passage = await growPart(passage)
    const restoredSolution = solution && !inBooklet ? await restoreCutPrintedSolution(paperId, i, q, run) : ''
    if (restoredSolution) {
      solution = restoredSolution
      moved = true
    }
    const solutionBefore = solution
    if (solution) solution = await growPart(solution, true)
    // The saved booklet copy follows the fitted pictures, so a later restore keeps them.
    let institute = fitted ? fitted.institute : typeof q.solutionInstitute === 'string' ? q.solutionInstitute : ''
    if (institute && solution !== solutionBefore) {
      const was = figureUrls(solutionBefore)
      const now = figureUrls(solution)
      if (was.length === now.length) was.forEach((url, k) => {
        if (url !== now[k] && institute.includes(url)) institute = replaceUrl(institute, url, now[k])
      })
    }
    const footerCrops = []
    const footerSafe = []
    for (const url of figureUrls(solution)) {
      const box = parseOriginalCropBox(url)
      if (!box || box.y0 < 0.85 || !isPrintedSolutionCrop(q, url)) continue
      if (settled(url)) {
        footerSafe.push(url)
        continue
      }
      const key = `${paperId}:${box.page}`
      const page = pageFooters.has(key)
      const footer = pageFooters.get(key) ?? null
      if (footer != null && box.y1 <= footer + 0.0001) footerSafe.push(url)
      else if (!page && Array.isArray(q.footerSafeCropUrls) && q.footerSafeCropUrls.includes(url)) footerSafe.push(url)
    }
    for (const part of [text, passage, solution, ...options]) {
      for (const url of figureUrls(part)) {
        const box = parseOriginalCropBox(url)
        if (!box || box.y1 < 0.84 || settled(url)) continue
        const key = `${paperId}:${box.page}`
        const page = pageFooters.has(key)
        const footer = pageFooters.get(key) ?? null
        if (footer != null) {
          // The saved limit is a few pixels above the rule; only flag a crop that reaches the rule itself.
          if (box.y1 > footer + 0.0025) footerCrops.push(url)
        } else if (!page && Array.isArray(q.footerCropUrls) && q.footerCropUrls.includes(url)) {
          footerCrops.push(url)
        }
      }
    }
    const footerChanged =
      JSON.stringify(footerCrops) !== JSON.stringify(q.footerCropUrls || []) ||
      JSON.stringify(footerSafe) !== JSON.stringify(q.footerSafeCropUrls || [])
    const hadCut = q.optionCropCut === true
    const hadFigureCut = q.figureCropCut === true
    // A picture that could not be loaded keeps its earlier warning.
    if (optionUnknown && hadCut) cut = true
    if (figureUnknown && hadFigureCut) figureCut = true
    if (!moved && !footerChanged && hadCut === cut && hadFigureCut === figureCut) {
      if (inBooklet) rememberBookletFit(run.scope, paper, q, i)
      continue
    }
    const next = { ...q, options, text, solution }
    if (inBooklet) rememberBookletFit(run.scope, paper, next, i)
    if (institute && institute !== q.solutionInstitute) next.solutionInstitute = institute
    if (!Array.isArray(q.options) && !options.length) {
      if (q.options === undefined) delete next.options
      else next.options = q.options
    }
    if (q.passageText != null || passage) next.passageText = passage
    if (cut) next.optionCropCut = true
    else delete next.optionCropCut
    if (figureCut) next.figureCropCut = true
    else delete next.figureCropCut
    if (footerCrops.length) next.footerCropUrls = footerCrops
    else delete next.footerCropUrls
    if (footerSafe.length) next.footerSafeCropUrls = footerSafe
    else delete next.footerSafeCropUrls
    nextQuestions[i] = next
    changed = true
  }
  if (!changed) return false
  // Pictures take time to cut. Keep anything another step or the admin saved meanwhile.
  const latest = getOfficialPyqPendingPaper(paperId)
  if (!latest || String(latest.status) !== 'pending_review') return false
  const live = Array.isArray(latest.questions) ? latest.questions : []
  if (live.length !== questions.length) return false
  const merged = live.slice()
  const released = []
  for (let i = 0; i < questions.length; i += 1) {
    if (nextQuestions[i] === questions[i]) continue
    const before = questions[i]
    const now = live[i]
    if (!now || cardHumanLocked(now)) continue
    const same =
      String(now.id ?? '') === String(before?.id ?? '') &&
      ['text', 'passageText', 'solution', 'options'].every(
        (key) => JSON.stringify(now[key] ?? '') === JSON.stringify(before?.[key] ?? ''),
      ) &&
      Number(now.adminEditedAt || 0) === Number(before?.adminEditedAt || 0)
    if (!same) continue
    const next = { ...now, ...nextQuestions[i] }
    // Preserve metadata written while the pictures were being cut.
    for (const key of Object.keys(now)) {
      if (!['text', 'passageText', 'solution', 'options', 'optionCropCut', 'figureCropCut', 'footerCropUrls', 'footerSafeCropUrls'].includes(key)) {
        next[key] = now[key]
      }
    }
    if (nextQuestions[i].solutionInstitute !== before.solutionInstitute && now.solutionInstitute === before.solutionInstitute) {
      next.solutionInstitute = nextQuestions[i].solutionInstitute
    }
    for (const key of ['optionCropCut', 'figureCropCut']) {
      if (nextQuestions[i][key]) next[key] = true
      else delete next[key]
    }
    if (nextQuestions[i].footerCropUrls) next.footerCropUrls = nextQuestions[i].footerCropUrls
    else delete next.footerCropUrls
    if (nextQuestions[i].footerSafeCropUrls) next.footerSafeCropUrls = nextQuestions[i].footerSafeCropUrls
    else delete next.footerSafeCropUrls
    merged[i] = next
    released.push(i)
  }
  if (!released.length) return false
  return Boolean(updateOfficialPyqPendingPaper(paperId, { questions: merged, releaseAdminEditIndexes: released }))
}

/**
 * One pending paper that still has unchecked original option crops.
 * @returns {Promise<string>} paper id, or '' when none changed
 */
export async function expandPendingOriginalOptionCrops({ skip } = {}) {
  const papers = listOfficialPyqPendingSummaries('pending_review')
  const { unlabelledMatchRowsReason } = await import('./officialPyqLocalQuality.js')
  const cardUrls = (q) =>
    [q?.text, q?.passageText, q?.solution, ...(Array.isArray(q?.options) ? q.options : [])]
      .flatMap((part) => figureUrls(part))
      .filter((url) => parseOriginalCropBox(url))
  for (const row of papers) {
    const id = String(row?.id ?? '')
    if (!id || runningPasses.has(id) || skip?.(id)) continue
    const paper = getOfficialPyqPendingPaper(id)
    const scope = cropScope(id, paper)
    const known = (url) =>
      backgroundSeen.has(url) || ['figure', 'option', 'printed'].some((mode) => knownCrop(scope, url, mode))
    const inBooklet = Boolean(paper) && looksLikeBookletPaper(id, paper)
    const needs = (paper?.questions || []).some((q, index) => {
      if (!q || cardHumanLocked(q)) return false
      if (inBooklet) {
        const mark = `${scope}#${index}#${String(q.text ?? '').length}#${String(q.solution ?? '').length}`
        if (backgroundSeen.has(mark) || !bookletFitPending(scope, paper, q, index)) return false
        backgroundSeen.add(mark)
        return true
      }
      if (cardUrls(q).some((url) => !known(url))) return true
      if (!unlabelledMatchRowsReason(q.text)) return false
      const column = matchColumnCropUrls(q.text)
      return column.length === 1 && !rowSplitTried.has(`${id}:${column[0]}`)
    })
    if (!needs) continue
    const changed = await expandCutOriginalOptionCrops(id)
    // Look at each picture once per session, even when the helper was down.
    const after = changed ? getOfficialPyqPendingPaper(id) : paper
    for (const q of after?.questions || []) {
      for (const url of cardUrls(q)) backgroundSeen.add(url)
      for (const url of matchColumnCropUrls(q?.text)) rowSplitTried.add(`${id}:${url}`)
    }
    if (changed) return id
  }
  return ''
}