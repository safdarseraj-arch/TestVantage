/** Local repair of booklet pictures: printed chemical structures and publisher footer advertisements. */
import {
  getOfficialPyqPendingOcrText,
  getOfficialPyqPendingPaper,
  updateOfficialPyqPendingPaper,
} from './officialPyqPendingStore.js'
import { officialPyqCleanupProtected } from './officialPyqFinalCleanup.js'
import { mathpixPictureLinksIn } from './mathpixLocalPictures.js'
import { officialPyqOcrLooksLikeAllenBooklet } from './officialPyqMainSitting.js'
import {
  combinedPageForPart,
  officialPyqCropBox,
  officialPyqCropUrls,
  partForOfficialPyqCard,
  scanPageOffsets,
  withoutRepeatedPictures,
} from './officialPyqCombinedPages.js'

const SMILES = /<smiles>[\s\S]*?<\/smiles>/i
const GROUP = /<smiles>[\s\S]*?<\/smiles>(?:\s*<smiles>[\s\S]*?<\/smiles>)*/gi
const PIC = /\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}|!\[[^\]]*\]\(([^)]+)\)/g

const image = (url) => `\\includegraphics{${url}}`

/** @param {any} q @param {any} result */
export function applyBookletStructureCrops(q, result) {
  if (!q || !result || officialPyqCleanupProtected(q)) return q
  let next = q
  if (
    Array.isArray(result.options) &&
    result.options.length === 4 &&
    Array.isArray(q.options) &&
    q.options.length === 4 &&
    q.options.every((o) => SMILES.test(String(o ?? '')) && !/\\includegraphics|!\[/.test(String(o ?? '')))
  ) {
    next = { ...next, options: result.options.map(image) }
  }
  const duplicate = result.duplicateSolution
  if (duplicate && q.solution === duplicate.before && typeof duplicate.after === 'string' && duplicate.after) {
    next = { ...next, solution: duplicate.after }
    if (q.solutionInstitute === q.solution) next.solutionInstitute = duplicate.after
  }
  for (const field of ['text', 'solution']) {
    const found = result[field]
    const text = q[field]
    if (!found || typeof text !== 'string' || !Array.isArray(found.groups) || !Array.isArray(found.urls)) continue
    const groups = text.match(GROUP) || []
    if (
      !groups.length ||
      groups.length !== found.urls.length ||
      groups.some((g, i) => g !== found.groups[i])
    ) continue
    let i = 0
    const value = text.replace(GROUP, () => image(found.urls[i++]))
    next = { ...next, [field]: value }
    if (field === 'solution' && q.solutionInstitute === q.solution) next.solutionInstitute = value
  }
  return next
}

/** @param {string} value @param {Set<string>} discarded */
function removeDiscarded(value, discarded) {
  if (typeof value !== 'string' || !discarded.size) return value
  const out = value.replace(PIC, (full, a, b) => {
    const url = String(a || b || '').replace(/\\&/g, '&').replace(/&amp;/g, '&')
    return discarded.has(url) ? '' : full
  })
  if (out === value) return value
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

function separateInstituteSolution(paper, q) {
  return q?.solutionSource === 'institute' && paper?.instituteSolutions && paper.instituteSolutions.rebuiltFromOcr !== true
}

const CARD_FIELDS = ['text', 'passageText', 'solution', 'solutionInstitute']

/** @param {string} value @param {Record<string, string>} crops */
function replacePictureLinks(value, crops) {
  if (typeof value !== 'string' || !value) return value
  return value.replace(PIC, (full, a, b) => {
    const url = String(a || b || '').replace(/\\&/g, '&').replace(/&amp;/g, '&')
    return crops[url] ? image(crops[url]) : full
  })
}

const timed = (ms = 120000) =>
  typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? { signal: AbortSignal.timeout(ms) } : {}

/**
 * Put every picture on the combined original, and drop a second copy of the same drawing.
 * @param {string} paperId
 */
async function repairOriginalPagePictures(paperId) {
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper || paper.status !== 'pending_review') return false
  let parts = Array.isArray(paper.originalParts) ? paper.originalParts : []
  try {
    const status = await fetch(`/api/official-pyq/original/${encodeURIComponent(paperId)}`, timed(20000))
    if (status.ok) {
      const data = await status.json()
      if (Array.isArray(data.parts) && data.parts.length) parts = data.parts
    }
  } catch {
    /* keep any parts already saved on the paper */
  }

  const mathpix = new Set()
  /** @type {Map<string, { page: number, x0: number, y0: number, x1: number, y1: number }>} */
  const recuts = new Map()
  for (const q of paper.questions || []) {
    if (!q || officialPyqCleanupProtected(q)) continue
    const part = partForOfficialPyqCard(parts, q)
    const values = [...CARD_FIELDS.map((key) => q[key]), ...(Array.isArray(q.options) ? q.options : [])]
    for (const url of mathpixPictureLinksIn(...values)) mathpix.add(url)
    if (!part) continue
    for (const value of values) {
      for (const url of officialPyqCropUrls(value)) {
        const box = officialPyqCropBox(url)
        if (!box) continue
        const page = combinedPageForPart(part, box.page)
        if (page != null && page !== box.page) recuts.set(url, { ...box, page })
      }
    }
  }

  /** @type {Record<string, string>} */
  const crops = {}
  if (mathpix.size) {
    const res = await fetch(`/api/official-pyq/original/${encodeURIComponent(paperId)}/mathpix-crops`, {
      method: 'POST',
      ...timed(),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ urls: [...mathpix].slice(0, 800) }),
    })
    if (res.ok) Object.assign(crops, (await res.json()).crops || {})
  }
  for (const [url, box] of recuts) {
    const res = await fetch(`/api/official-pyq/original/${encodeURIComponent(paperId)}/crop`, {
      method: 'POST',
      ...timed(),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...box, refine: true }),
    })
    if (!res.ok) continue
    const data = await res.json()
    if (data?.url) crops[url] = data.url
  }

  const current = getOfficialPyqPendingPaper(paperId)
  if (!current || current.status !== 'pending_review') return false
  const changed = []
  const offsets = scanPageOffsets(parts)
  const questions = (current.questions || []).map((q, index) => {
    if (!q || officialPyqCleanupProtected(q)) return q
    let next = q
    const rewrite = (value, scan = true) => {
      if (typeof value !== 'string' || !value) return value
      return withoutRepeatedPictures(replacePictureLinks(value, crops), { scan, offsets })
    }
    for (const key of CARD_FIELDS) {
      const value = rewrite(next[key], !(key.startsWith('solution') && separateInstituteSolution(current, q)))
      if (value !== next[key]) next = { ...next, [key]: value }
    }
    if (Array.isArray(next.options)) {
      const options = next.options.map((opt) => rewrite(String(opt ?? '')))
      if (options.some((opt, i) => opt !== String(next.options[i] ?? ''))) next = { ...next, options }
    }
    if (next !== q) changed.push(index)
    return next
  })
  const partsChanged = JSON.stringify(parts) !== JSON.stringify(current.originalParts || [])
  if (!changed.length && !partsChanged) return false
  return Boolean(
    updateOfficialPyqPendingPaper(paperId, {
      ...(parts.length ? { originalParts: parts } : {}),
      ...(changed.length ? { questions, releaseAdminEditIndexes: changed } : {}),
    }),
  )
}

/**
 * Put back a solution graph the scan read as maths and then dropped
 * (2026 Main 23 Jan Q22). Only when the solution has no picture yet.
 * @param {string} paperId
 */
async function repairBookletSolutionLeadFigures(paperId) {
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper || paper.status !== 'pending_review') return false
  const cards = []
  for (const q of paper.questions || []) {
    if (!q?.id || officialPyqCleanupProtected(q) || separateInstituteSolution(paper, q)) continue
    const solution = String(q.solution ?? '')
    if (!solution.trim() || PIC.test(solution) || /cdn\.mathpix\.com/i.test(solution)) continue
    PIC.lastIndex = 0
    cards.push({
      id: String(q.id),
      printedNumber: q.printedNumber || q.questionNumber,
      text: String(q.text ?? ''),
      solution,
    })
  }
  if (!cards.length) return false
  let figures = []
  try {
    const res = await fetch(`/api/official-pyq/original/${encodeURIComponent(paperId)}/booklet-solution-lead-figures`, {
      method: 'POST',
      ...timed(),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cards: cards.slice(0, 100) }),
    })
    if (!res.ok) return false
    figures = (await res.json()).figures || []
  } catch {
    return false
  }
  if (!figures.length) return false
  const current = getOfficialPyqPendingPaper(paperId)
  if (!current || current.status !== 'pending_review') return false
  const byId = new Map(figures.map((f) => [String(f.id), String(f.url || '')]))
  const changed = []
  const questions = (current.questions || []).map((q, index) => {
    const url = byId.get(String(q?.id || ''))
    if (!url || officialPyqCleanupProtected(q)) return q
    const solution = String(q.solution ?? '')
    if (PIC.test(solution)) {
      PIC.lastIndex = 0
      return q
    }
    PIC.lastIndex = 0
    const nextSol = `${image(url)}\n${solution}`.trim()
    changed.push(index)
    return {
      ...q,
      solution: nextSol,
      ...(q.solutionInstitute === q.solution ? { solutionInstitute: nextSol } : {}),
    }
  })
  if (!changed.length) return false
  return Boolean(updateOfficialPyqPendingPaper(paperId, { questions, releaseAdminEditIndexes: changed }))
}

/** @param {string} paperId */
export async function repairOfficialPyqBookletPictures(paperId) {
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper || paper.status !== 'pending_review') return false
  let pictures = false
  try {
    pictures = await repairOriginalPagePictures(paperId)
  } catch {
    pictures = false
  }
  const live = getOfficialPyqPendingPaper(paperId) || paper
  const ocr = getOfficialPyqPendingOcrText(paperId) || String(live.preparedText ?? '')
  const booklet = officialPyqOcrLooksLikeAllenBooklet(ocr)
  if (!booklet) return pictures
  let leadFigures = false
  try {
    leadFigures = await repairBookletSolutionLeadFigures(paperId)
  } catch {
    leadFigures = false
  }
  pictures = pictures || leadFigures

  const sent = new Map()
  for (const q of live.questions || []) {
    if (!q?.id || officialPyqCleanupProtected(q)) continue
    const options = Array.isArray(q.options) ? q.options.map((o) => String(o ?? '')) : []
    const solution = separateInstituteSolution(live, q) ? '' : String(q.solution ?? '')
    const pictureTail = /(?:\\includegraphics(?:\[[^\]]*\])?\{[^}]+\}|!\[[^\]]*\]\([^)]+\))\s*\n+\s*[^\n$\\!]+$/.test(solution.trim())
    if (
      !SMILES.test(String(q.text ?? '')) &&
      !SMILES.test(solution) &&
      !options.some((o) => SMILES.test(o)) &&
      !pictureTail
    ) continue
    sent.set(String(q.id), {
      id: String(q.id),
      printedNumber: q.printedNumber || q.questionNumber,
      text: String(q.text ?? ''),
      options,
      solution,
    })
  }

  /** @type {any[]} */
  let structures = []
  if (sent.size) {
    const res = await fetch(`/api/official-pyq/original/${encodeURIComponent(paperId)}/booklet-structures`, {
      method: 'POST',
      ...timed(),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cards: [...sent.values()].slice(0, 100) }),
    })
    if (res.ok) structures = (await res.json()).cards || []
  }

  // Footer pictures are checked against the PDF itself, which knows where repeated banners are.
  const footerLinks = new Set()
  for (const q of live.questions || []) {
    if (!q || officialPyqCleanupProtected(q)) continue
    const values = [q.text, q.passageText]
    if (!separateInstituteSolution(live, q)) values.push(q.solution, q.solutionInstitute)
    for (const url of mathpixPictureLinksIn(...values)) {
      const query = new URLSearchParams(url.split('?')[1] || '')
      if (Number(query.get('top_left_y')) >= 2350) footerLinks.add(url)
    }
  }
  // A solution made only of scan pictures is saved as pictures cut from the original PDF.
  const solutionLinks = new Map()
  for (const q of live.questions || []) {
    if (!q?.id || officialPyqCleanupProtected(q) || separateInstituteSolution(live, q)) continue
    const sol = String(q.solution ?? '')
    if (!/cdn\.mathpix\.com/i.test(sol)) continue
    const rest = sol.replace(PIC, '').replace(/\bSol\.?\b/gi, '').trim()
    if (rest.length >= 8) continue
    solutionLinks.set(String(q.id), sol)
    for (const url of mathpixPictureLinksIn(sol)) footerLinks.add(url)
  }

  /** @type {Set<string>} */
  const discarded = new Set()
  /** @type {Record<string, string>} */
  let originalCrops = {}
  if (footerLinks.size) {
    const res = await fetch(`/api/official-pyq/original/${encodeURIComponent(paperId)}/mathpix-crops`, {
      method: 'POST',
      ...timed(),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ urls: [...footerLinks].slice(0, 800) }),
    })
    if (res.ok) {
      const data = await res.json()
      for (const url of data.discarded || []) discarded.add(url)
      originalCrops = data.crops || {}
    }
  }
  const hasSolutionCrops = [...solutionLinks.values()].some((sol) =>
    mathpixPictureLinksIn(sol).some((url) => originalCrops[url]),
  )
  if (!structures.length && !discarded.size && !hasSolutionCrops) return pictures

  const current = getOfficialPyqPendingPaper(paperId)
  if (!current || current.status !== 'pending_review') return false
  const byId = new Map(structures.map((r) => [String(r.id), r]))
  const changed = []
  const questions = (current.questions || []).map((q, index) => {
    if (!q || officialPyqCleanupProtected(q)) return q
    let next = q
    const id = String(q.id || '')
    const before = sent.get(id)
    const result = byId.get(id)
    if (before && result) {
      // Apply only fields that did not change while the PDF was being read.
      const safe = { ...result }
      if (String(q.text ?? '') !== before.text) delete safe.text
      if (String(q.solution ?? '') !== before.solution) delete safe.solution
      if (JSON.stringify((q.options || []).map((o) => String(o ?? ''))) !== JSON.stringify(before.options)) {
        delete safe.options
      }
      next = applyBookletStructureCrops(q, safe)
    }
    if (solutionLinks.has(id) && q.solution === solutionLinks.get(id) && next.solution === q.solution) {
      const links = mathpixPictureLinksIn(q.solution)
      const usable = links.filter((url) => !discarded.has(url))
      if (usable.length && usable.every((url) => originalCrops[url])) {
        const value = removeDiscarded(q.solution, discarded).replace(PIC, (full, a, b) => {
          const url = String(a || b || '').replace(/\\&/g, '&').replace(/&amp;/g, '&')
          return originalCrops[url] ? image(originalCrops[url]) : full
        })
        next = { ...next, solution: value }
        if (q.solutionInstitute === q.solution) next.solutionInstitute = value
      }
    }
    if (discarded.size) {
      const fields = separateInstituteSolution(current, q)
        ? ['text', 'passageText']
        : ['text', 'passageText', 'solution', 'solutionInstitute']
      for (const field of fields) {
        if (typeof next[field] !== 'string') continue
        const value = removeDiscarded(next[field], discarded)
        if (value !== next[field] && (value || field !== 'text')) next = { ...next, [field]: value }
      }
    }
    if (next !== q) changed.push(index)
    return next
  })
  if (!changed.length) return pictures
  return Boolean(updateOfficialPyqPendingPaper(paperId, { questions, releaseAdminEditIndexes: changed })) || pictures
}
