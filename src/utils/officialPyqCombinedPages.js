/**
 * A paper stored from separate subject PDFs keeps each subject's own page numbers
 * on early crops. Combined page numbers start after the previous subject's pages.
 */

const SUBJECT_FILE = [
  ['mathematics', /math/i],
  ['physics', /phy/i],
  ['chemistry', /chem/i],
]

/** @param {any[]} parts @param {any} q */
export function partForOfficialPyqCard(parts, q) {
  if (!Array.isArray(parts) || parts.length < 2 || !q) return null
  const subject = String(q.subject ?? '').trim().toLowerCase()
  const named = SUBJECT_FILE.find(([name]) => name === subject)
  if (named) {
    const hit = parts.find((part) => named[1].test(String(part?.file_name ?? '')))
    if (hit) return hit
  }
  const printed = Number(q.printedNumber ?? q.questionNumber)
  if (parts.length === 3 && printed >= 1 && printed <= 75) {
    return parts[printed <= 25 ? 0 : printed <= 50 ? 1 : 2] || null
  }
  return null
}

/**
 * Page number inside the combined original.
 * A crop saved while only one subject PDF was attached still says page 1.
 * @param {any} part @param {number} page
 */
export function combinedPageForPart(part, page) {
  const local = Number(page)
  const pages = Number(part?.pages)
  const offset = Number(part?.offset)
  if (!Number.isInteger(local) || !Number.isInteger(pages) || !Number.isInteger(offset) || pages < 1) return null
  const start = offset + 1
  const end = offset + pages
  if (local >= start && local <= end) return local
  if (local >= 1 && local <= pages) return offset + local
  return null
}

const CROP = /\/api\/official-pyq\/original\/crops\/[^\s)}"'<>\]]+/g

/** @param {unknown} value */
export function officialPyqCropUrls(value) {
  return String(value ?? '').match(CROP) || []
}

/** @param {string} url */
export function officialPyqCropBox(url) {
  const query = String(url ?? '').split('?')[1] || ''
  const params = new URLSearchParams(query)
  const page = Number(params.get('page'))
  const x0 = Number(params.get('x0'))
  const y0 = Number(params.get('y0'))
  const x1 = Number(params.get('x1'))
  const y1 = Number(params.get('y1'))
  if (![page, x0, y0, x1, y1].every(Number.isFinite)) return null
  return { page, x0, y0, x1, y1 }
}

/** @param {any} q @param {any} paper */
export function officialPyqCardHasWrongPageCrop(q, paper) {
  const parts = Array.isArray(paper?.originalParts) ? paper.originalParts : []
  const part = partForOfficialPyqCard(parts, q)
  if (!part) return false
  const fields = [q?.text, q?.passageText, q?.solution, q?.solutionInstitute, ...(Array.isArray(q?.options) ? q.options : [])]
  for (const field of fields) {
    for (const url of officialPyqCropUrls(field)) {
      const box = officialPyqCropBox(url)
      if (!box) continue
      const combined = combinedPageForPart(part, box.page)
      if (combined != null && combined !== box.page) return true
    }
  }
  return false
}

function overlap(a, b) {
  const x0 = Math.max(a.x0, b.x0)
  const y0 = Math.max(a.y0, b.y0)
  const x1 = Math.min(a.x1, b.x1)
  const y1 = Math.min(a.y1, b.y1)
  if (x1 <= x0 || y1 <= y0) return 0
  const inter = (x1 - x0) * (y1 - y0)
  const area = Math.min((a.x1 - a.x0) * (a.y1 - a.y0), (b.x1 - b.x0) * (b.y1 - b.y0))
  return area > 0 ? inter / area : 0
}

const SCAN = /https?:\/\/cdn\.mathpix\.com\/cropped\/[^\s)}"'<>\]]+/g
const MARK = /\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}|!\[[^\]]*\]\(([^)]+)\)/g
const cleanUrl = (url) => String(url ?? '').replace(/\\&/g, '&').replace(/&amp;/g, '&')
const area = (b) => (b.x1 - b.x0) * (b.y1 - b.y0)

/** Mathpix renders an A4 page at about 2066 × 2922 px. @param {string} url */
export function scanPictureBox(url) {
  const m = cleanUrl(url).match(/^https?:\/\/cdn\.mathpix\.com\/cropped\/([A-Za-z0-9-]+?)-(\d{1,3})\.jpg\?(\S+)$/)
  if (!m) return null
  const q = new URLSearchParams(m[3])
  const [x, y, w, h] = ['top_left_x', 'top_left_y', 'width', 'height'].map((k) => Number(q.get(k)))
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return null
  return { doc: m[1].toLowerCase(), page: Number(m[2]), x0: x / 2066, y0: y / 2922, x1: (x + w) / 2066, y1: (y + h) / 2922 }
}

/** Page offset of each scanned subject file inside the combined original. @param {any} parts */
export function scanPageOffsets(parts) {
  /** @type {Map<string, number>} */
  const out = new Map()
  for (const part of Array.isArray(parts) ? parts : []) {
    for (const id of Array.isArray(part?.picture_ids) ? part.picture_ids : []) out.set(String(id).toLowerCase(), Number(part.offset) || 0)
  }
  return out
}

function cropBox(url) {
  if (!String(url).includes('/original/crops/') || !/[?&]page=/.test(url)) return null
  const box = officialPyqCropBox(url)
  return box && box.x1 > box.x0 && box.y1 > box.y0 ? box : null
}

/** A scan picture and a page crop show the same drawing. */
export function scanPictureMatchesCrop(scanUrl, cropUrl, offsets) {
  const s = scanPictureBox(scanUrl)
  const c = cropBox(cleanUrl(cropUrl))
  if (!s || !c) return false
  if (offsets?.size && !offsets.has(s.doc)) return false
  if (s.page + (offsets?.get(s.doc) || 0) !== c.page) return false
  const cx = (s.x0 + s.x1) / 2
  const cy = (s.y0 + s.y1) / 2
  const ratio = area(s) / area(c)
  return cx >= c.x0 && cx <= c.x1 && cy >= c.y0 && cy <= c.y1 && ratio > 0.35 && ratio < 2.5
}

const sameCrop = (a, b) => a.page === b.page && overlap(a, b) >= 0.7

/** Two crops of the same drawing, or the same picture link written twice. @param {unknown} value */
export function officialPyqFieldRepeatsPicture(value) {
  const text = String(value ?? '')
  if (!text.includes('crops/') && !text.includes('mathpix')) return false
  const urls = [...officialPyqCropUrls(text), ...(text.match(SCAN) || [])]
  const seen = new Set()
  const boxes = []
  for (const url of urls) {
    if (seen.has(url)) return true
    seen.add(url)
    const box = officialPyqCropBox(url)
    if (!box) continue
    if (boxes.some((prev) => sameCrop(prev, box))) return true
    boxes.push(box)
  }
  return false
}

/**
 * Show each drawing once. The cleaner, larger page crop stays in the first place the drawing appears.
 * @param {unknown} value
 * @param {{ offsets?: Map<string, number> | null, scan?: boolean }} [opts] scan: compare scan pictures with page crops
 */
export function withoutRepeatedPictures(value, opts = {}) {
  const text = String(value ?? '')
  if (!text.includes('crops/') && !text.includes('mathpix')) return text
  const marks = [...text.matchAll(MARK)].map((m) => {
    const url = cleanUrl(m[1] || m[2])
    return { mark: m[0], url, box: cropBox(url) }
  })
  if (marks.length < 2) return text
  /** @type {(string | null)[]} */
  const out = marks.map((m) => m.mark)
  const kept = []
  marks.forEach((m, i) => {
    const hit = kept.find((k) => {
      if (k.url === m.url || k.urls.has(m.url)) return true
      if (k.box && m.box) return sameCrop(k.box, m.box)
      if (!opts.scan) return false
      return k.box ? scanPictureMatchesCrop(m.url, k.url, opts.offsets) : Boolean(m.box) && scanPictureMatchesCrop(k.url, m.url, opts.offsets)
    })
    if (!hit) {
      kept.push({ ...m, at: i, urls: new Set([m.url]) })
      return
    }
    hit.urls.add(m.url)
    out[i] = null
    if (m.box && (!hit.box || area(m.box) > area(hit.box) * 1.15)) {
      out[hit.at] = m.mark
      Object.assign(hit, { url: m.url, box: m.box, mark: m.mark })
    }
  })
  if (kept.length === marks.length) return text
  let i = 0
  return text
    .replace(MARK, () => out[i++] ?? '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
