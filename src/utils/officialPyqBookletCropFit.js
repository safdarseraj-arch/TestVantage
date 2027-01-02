/**
 * Picture fitting for two-column solutions booklets. The helper reads the PDF's own text
 * layer and fits every picture of the paper in one request, so a picture stays inside its
 * column and its question. Pixels only. No Gemini.
 */
import { mathpixPictureLinksIn } from './mathpixLocalPictures.js'
import { isPrintedSolutionCrop } from './officialPyqCropIdentity.js'
import { recallCropCheck, rememberCropCheck } from './officialPyqCropMemory.js'
import { officialPyqOcrLooksLikeAllenBooklet } from './officialPyqMainSitting.js'
import { getOfficialPyqPendingOcrText } from './officialPyqPendingStore.js'

const PIC = /\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}|!\[[^\]]*\]\(([^)]+)\)/g
const CROP = '/api/official-pyq/original/crops/'
const SMILES = /<smiles\b/i

const clean = (url) => String(url ?? '').replace(/\\&/g, '&').replace(/&amp;/g, '&')
const image = (url) => `\\includegraphics{${url}}`

function cropUrls(value) {
  return [...String(value ?? '').matchAll(PIC)].map((m) => clean(m[1] || m[2])).filter((u) => u.startsWith(CROP))
}

const valid = (url) => typeof url === 'string' && url.startsWith(CROP) && url.includes('?')

function separateSolution(paper, q) {
  return q?.solutionSource === 'institute' && paper?.instituteSolutions && paper.instituteSolutions.rebuiltFromOcr !== true
}

/** What one card asks the helper for, or null when it has nothing to fit. */
export function bookletFitRequest(paper, q, index) {
  if (!q || q.placeholder) return null
  const text = String(q.text ?? '')
  const options = Array.isArray(q.options) ? q.options.map((o) => String(o ?? '')) : []
  const solution = separateSolution(paper, q) ? '' : String(q.solution ?? '')
  const urls = [text, solution, ...options].flatMap(cropUrls)
  if (!urls.length && !SMILES.test(text) && !SMILES.test(solution)) return null
  return {
    id: String(index),
    printedNumber: Number(q.printedNumber || q.questionNumber) || index + 1,
    text,
    options,
    solution,
    printed: cropUrls(solution).filter((u) => isPrintedSolutionCrop(q, u)),
    allowPrinted: true,
  }
}

const cardKey = (scope, card) => `${scope}|booklet|${JSON.stringify(card)}`

/** True while this card still waits for booklet fitting. */
export function bookletFitPending(scope, paper, q, index) {
  if (recallCropCheck(`${scope}|booklet|none`)) return false
  const card = bookletFitRequest(paper, q, index)
  return Boolean(card) && !recallCropCheck(cardKey(scope, card))
}

export function rememberBookletFit(scope, paper, q, index) {
  const card = bookletFitRequest(paper, q, index)
  if (card) rememberCropCheck(cardKey(scope, card))
}

export function looksLikeBookletPaper(paperId, paper) {
  if (recallCropCheck(`${paperId}@${Number(paper?.originalAttachedAt) || 0}|booklet|none`)) return false
  if (paper?.exam && paper.exam !== 'jee-main') return false
  return officialPyqOcrLooksLikeAllenBooklet(getOfficialPyqPendingOcrText(paperId) || paper?.preparedText)
}

/**
 * @returns {Promise<{ state: 'skip' | 'down' | 'done', results?: Map<number, any> }>}
 * 'skip' leaves the paper to ordinary fitting; 'down' means try again later.
 */
export async function requestBookletFit(paperId, scope, paper, questions, locked) {
  if (!looksLikeBookletPaper(paperId, paper)) return { state: 'skip' }
  const cards = []
  questions.forEach((q, i) => {
    if (!q || locked(q)) return
    const card = bookletFitRequest(paper, q, i)
    if (card && !recallCropCheck(cardKey(scope, card))) cards.push(card)
  })
  if (!cards.length) return { state: 'done', results: new Map() }
  const ocr = getOfficialPyqPendingOcrText(paperId) || String(paper?.preparedText ?? '')
  const scan = mathpixPictureLinksIn(ocr, questions.map((q) => q?.solutionInstitute)).slice(0, 800)
  const results = new Map()
  for (let at = 0; at < cards.length; at += 100) {
    let data
    try {
      const res = await fetch(`/api/official-pyq/original/${encodeURIComponent(paperId)}/booklet-crops`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cards: cards.slice(at, at + 100), scan }),
        ...(typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? { signal: AbortSignal.timeout(180000) }
          : {}),
      })
      if (res.status >= 500) return { state: 'down' }
      if (!res.ok) return { state: 'skip' }
      data = await res.json()
    } catch {
      return { state: 'down' }
    }
    if (!data?.booklet) {
      rememberCropCheck(`${scope}|booklet|none`)
      return { state: 'skip' }
    }
    for (const r of Array.isArray(data.cards) ? data.cards : []) results.set(Number(r.id), r)
  }
  return { state: 'done', results }
}

function swap(value, crops) {
  return value.replace(PIC, (full, a, b) => {
    const next = crops[clean(a || b)]
    return valid(next) ? image(next) : full
  })
}

/** Apply one card's result. `handled` lists every picture the helper has settled. */
export function applyBookletFit(q, result) {
  const before = {
    text: String(q.text ?? ''),
    solution: String(q.solution ?? ''),
    options: Array.isArray(q.options) ? q.options.map((o) => String(o ?? '')) : [],
    institute: typeof q.solutionInstitute === 'string' ? q.solutionInstitute : '',
  }
  const out = { ...before, handled: new Set(), wholeSolution: false }
  if (!result) return out
  const crops = result.crops && typeof result.crops === 'object' ? result.crops : {}
  for (const url of Array.isArray(result.handled) ? result.handled : []) {
    out.handled.add(url)
    if (valid(crops[url])) out.handled.add(crops[url])
  }
  const edit = (field, value) =>
    (Array.isArray(result.edits) ? result.edits : []).reduce(
      (v, e) => (e?.field === field && e.before && typeof e.after === 'string' ? v.replace(e.before, () => e.after) : v),
      value,
    )
  out.text = swap(edit('text', before.text), crops)
  out.options = before.options.map((o) => swap(o, crops))
  out.solution = swap(edit('solution', before.solution), crops)
  out.institute = swap(edit('solution', before.institute), crops)
  const block = result.block
  if (block?.before && valid(block.url) && out.text.includes(block.before)) {
    out.text = out.text.replace(block.before, () => image(block.url))
    out.handled.add(block.url)
  }
  const whole = Array.isArray(result.printedSolution) ? result.printedSolution : []
  if (whole.length && whole.every(valid)) {
    const urls = whole.map((u) => (u.includes('printed_solution=') ? u : `${u}&printed_solution=1`))
    out.solution = urls.map(image).join('\n')
    if (before.institute && before.institute === before.solution) out.institute = out.solution
    urls.forEach((u) => out.handled.add(u))
    out.wholeSolution = true
  }
  return out
}
