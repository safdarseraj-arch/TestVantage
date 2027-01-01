/**
 * Auto reaction-scheme page crop (Official PYQ P0).
 * When a stem points at a printed scheme / sequence (or quality flags orphan (iii) /
 * exploded multi-line scheme / missing scheme figure), crop the ink from the attached
 * original PDF and place \\includegraphics{…/original/crops/…} — keep the lead sentence,
 * prefer page pixels over broken LaTeX. Never invents chemistry. Never rewrites options.
 */

import {
  getOfficialPyqPendingPaper,
  updateOfficialPyqPendingPaper,
} from './officialPyqPendingStore.js'
import {
  locateOfficialPyqOriginalPage,
  officialPyqPrintedNumberPlace,
} from './officialPyqOriginalCompare.js'
import {
  officialPyqDraftFromCard,
  saveOfficialPyqCardEdit,
} from './officialPyqCardEdit.js'
import { isOfficialPyqPlaceholder } from './officialPyqMissingSlots.js'
import { reviewOfficialPyqCards } from './officialPyqUnifiedCheck.js'

const ORIGINAL_CROP_RE = /\/api\/official-pyq\/original\/crops\//i
const FIGURE_MARKUP_RE =
  /\\includegraphics(?:\[[^\]]*])?\{[^}]+\}|!\[[^\]]*]\([^)]+\)|cdn\.mathpix\.com/i
const SCHEME_CUE_RE =
  /(?:consider(?:ing)?\s+the\s+following\s+reaction|following\s+reaction(?:\s+scheme|\s+sequence)?|reaction\s+sequence(?:\s+given\s+below)?|multistep\s+reaction)\b/i

export const OFFICIAL_PYQ_AUTO_SCHEME_SOURCE = 'auto_scheme_crop'

/** @param {unknown} text */
export function stemMentionsReactionScheme(text) {
  return SCHEME_CUE_RE.test(String(text ?? ''))
}

/** @param {unknown} text */
export function stemHasOriginalPageCrop(text) {
  return ORIGINAL_CROP_RE.test(String(text ?? ''))
}

/**
 * True when the stem already has a page crop we must not replace
 * (hand crops for Q37/Q38, prior auto crops, Compare stem figures).
 * @param {unknown} text
 */
export function stemHasGoodOriginalSchemeCrop(text) {
  const t = String(text ?? '')
  if (!ORIGINAL_CROP_RE.test(t)) return false
  // A crop after the lead / instead of LaTeX scheme is the preferred form.
  return true
}

/**
 * Orphan "(iii) …" left outside a \\xrightarrow (quality prefers a page crop).
 * @param {unknown} text
 */
export function stemHasOrphanReactionIii(text) {
  const t = String(text ?? '')
  if (ORIGINAL_CROP_RE.test(t)) return false
  if (!/\\xrightarrow\b/.test(t)) return false
  if (!/(?:^|\n)\s*\(\s*iii\s*\)\s*(?:\$|\\mathrm|\\ce|\\text|[A-Za-z])/im.test(t)) return false
  return /\\xrightarrow\s*\[[^\]]*\(\s*ii\s*\)/i.test(t)
}

/**
 * Styrene letter-scheme split into 3+ orphan $$ rows (paper prints two).
 * @param {unknown} text
 */
export function stemHasExplodedSchemeLines(text) {
  const t = String(text ?? '')
  if (!/Styrene/i.test(t) || !/following reaction scheme/i.test(t)) return false
  if (ORIGINAL_CROP_RE.test(t)) return false
  const chem = [...t.matchAll(/\$\$([^$]+)\$\$/g)].filter((m) =>
    /\\(?:xrightarrow|longrightarrow)/.test(m[1]),
  )
  return chem.length >= 3
}

/**
 * Whether Auto-fix / heal should try a page scheme crop for this card.
 * @param {any} card
 * @param {string[]} [reasons] optional unified-check reason strings
 */
export function cardNeedsReactionSchemeCrop(card, reasons = []) {
  const text = String(card?.text ?? card?.stem ?? '')
  if (!text.trim() || isOfficialPyqPlaceholder(card)) return false
  if (stemHasGoodOriginalSchemeCrop(text)) return false
  if (Array.isArray(reasons) && reasons.some((r) => /reaction scheme|orphan|\(iii\)|three or more lines/i.test(String(r)))) {
    return true
  }
  if (stemHasOrphanReactionIii(text) || stemHasExplodedSchemeLines(text)) return true
  // Stem still draws from a SMILES code with no original-page crop — prefer printed pixels.
  if (/<smiles\b/i.test(text) && !ORIGINAL_CROP_RE.test(text)) return true
  if (!stemMentionsReactionScheme(text)) return false
  // Mentions a scheme but has no figure at all, or only broken LaTeX arrows.
  if (!FIGURE_MARKUP_RE.test(text)) return true
  // Has Mathpix CDN / SMILES but no original page crop — still prefer a page crop
  // when the stem is a "reaction scheme" cue with smashed LaTeX.
  if (/\\xrightarrow\b/.test(text) && (stemHasOrphanReactionIii(text) || stemHasExplodedSchemeLines(text))) {
    return true
  }
  if (!ORIGINAL_CROP_RE.test(text) && !FIGURE_MARKUP_RE.test(text) && stemMentionsReactionScheme(text)) {
    return true
  }
  // Scheme cue + only LaTeX (no picture): prefer page crop over broken align.
  if (!FIGURE_MARKUP_RE.test(text) && /\\xrightarrow\b|\\begin\{(?:align|aligned)/i.test(text)) {
    return true
  }
  return !FIGURE_MARKUP_RE.test(text) && stemMentionsReactionScheme(text)
}

/**
 * Keep the lead sentence; drop exploded LaTeX / align scheme body; place the crop.
 * Does not invent reagents. Leaves option arrays alone (caller must not pass them here).
 * @param {unknown} stem
 * @param {string} cropUrl full /api/official-pyq/original/crops/… url (with or without query)
 */
export function placeReactionSchemeCropOnStem(stem, cropUrl) {
  const url = String(cropUrl || '').trim()
  if (!url || !ORIGINAL_CROP_RE.test(url)) return String(stem ?? '')
  const text = String(stem ?? '').trim()
  if (!text) return text
  if (stemHasGoodOriginalSchemeCrop(text)) return text

  let lead = text
  // Cut before display math / align / existing figures / SMILES.
  const cutters = [
    lead.search(/\n\s*\$\$/),
    lead.search(/\n\s*\\begin\{(?:align|aligned|gather|eqnarray)/i),
    lead.search(/\\includegraphics\b/),
    lead.search(/!\[[^\]]*]\(/),
    lead.search(/<smiles>/i),
    lead.search(/\n\s*\(\s*A\s*\)\s/),
  ].filter((n) => n >= 20)
  if (cutters.length) lead = lead.slice(0, Math.min(...cutters)).trim()

  // Soften: if still huge, keep through first scheme/sequence sentence.
  if (lead.length > 420 || /\\xrightarrow\b/.test(lead)) {
    const m = lead.match(
      /^([\s\S]{12,520}?(?:reaction\s+scheme|reaction\s+sequence|following\s+reaction)[^.!\n]*(?:[.!…])?)/i,
    )
    if (m) lead = m[1].trim()
  }
  lead = lead.replace(/\s+$/g, '').replace(/\n{3,}/g, '\n\n')
  if (!lead) lead = text.split('\n').find((ln) => ln.trim())?.trim() || text.slice(0, 160)

  const include = `\\includegraphics{${url}}`
  // The ask often sits under the printed structures (2026 Main 23 Jan Q62).
  const cutAt = cutters.length ? Math.min(...cutters) : -1
  const tail = cutAt >= 0 ? text.slice(cutAt) : ''
  const ask = tail
    .split('\n')
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length >= 18 &&
        /^(?:Arrange|Assuming|Identify|Which|What|How|Find|The correct|The value)\b/i.test(line) &&
        !/\(\s*i{1,3}\s*\)|\\xrightarrow|\\rightarrow/i.test(line) &&
        !/^<smiles\b/i.test(line) &&
        !/^\\includegraphics\b/.test(line) &&
        !/^\(\s*[1-4]\s*\)/.test(line),
    )
    .pop()
  return ask && !lead.includes(ask) ? `${lead}\n${include}\n${ask}` : `${lead}\n${include}`
}

/**
 * Ask Hybrid AI for an ink-boxed scheme crop on the attached PDF.
 * @param {string} paperId
 * @param {{
 *   page?: number,
 *   pages?: number[],
 *   printed_number?: number,
 *   card_text?: string,
 *   occurrence?: number,
 *   same_number_count?: number,
 *   signal?: AbortSignal,
 * }} [opts]
 */
export async function requestOfficialPyqAutoSchemeCrop(paperId, opts = {}) {
  const body = {
    page: opts.page > 0 ? Math.floor(opts.page) : undefined,
    pages: Array.isArray(opts.pages) ? opts.pages.filter((n) => Number(n) > 0).map((n) => Math.floor(n)) : [],
    printed_number: Math.max(0, Math.floor(Number(opts.printed_number) || 0)),
    card_text: String(opts.card_text || '').slice(0, 1500),
    occurrence: Math.max(0, Math.floor(Number(opts.occurrence) || 0)),
    same_number_count: Math.max(1, Math.floor(Number(opts.same_number_count) || 1)),
  }
  let res
  try {
    res = await fetch(`/api/official-pyq/original/${encodeURIComponent(paperId)}/auto-scheme-crop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: opts.signal,
    })
  } catch {
    return { ok: false, reason: 'api_down', url: '' }
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null)
    const detail = data?.detail
    return {
      ok: false,
      reason: String(detail?.code || detail?.message || `http_${res.status}`),
      url: '',
    }
  }
  return res.json()
}

/**
 * Locate + crop + return a stem with the scheme picture placed (options untouched).
 * @param {string} paperId
 * @param {number} index 0-based
 * @param {any} card
 * @param {{ signal?: AbortSignal }} [opts]
 */
export async function autoCropReactionSchemeForCard(paperId, index, card, opts = {}) {
  if (!cardNeedsReactionSchemeCrop(card)) {
    return { ok: false, reason: 'not_needed', url: '', text: String(card?.text ?? '') }
  }
  if (stemHasGoodOriginalSchemeCrop(card?.text)) {
    return { ok: false, reason: 'already_has_crop', url: '', text: String(card?.text ?? '') }
  }

  const place = officialPyqPrintedNumberPlace(paperId, index, card)
  let pages = []
  try {
    const located = await locateOfficialPyqOriginalPage(paperId, index, card)
    pages = Array.isArray(located?.pages) ? located.pages : []
  } catch {
    pages = []
  }

  const cropped = await requestOfficialPyqAutoSchemeCrop(paperId, {
    pages,
    printed_number: place.number,
    card_text: `${String(card?.passageText ?? '')}\n${String(card?.text ?? '')}`.trim(),
    occurrence: place.occurrence,
    same_number_count: place.sameNumberCount,
    signal: opts.signal,
  })
  if (!cropped?.ok || !cropped.url) {
    return {
      ok: false,
      reason: String(cropped?.reason || 'crop_failed'),
      url: '',
      text: String(card?.text ?? ''),
      pages,
    }
  }
  const nextText = placeReactionSchemeCropOnStem(card?.text, cropped.url)
  if (nextText === String(card?.text ?? '').trim() || !ORIGINAL_CROP_RE.test(nextText)) {
    return { ok: false, reason: 'place_failed', url: cropped.url, text: String(card?.text ?? '') }
  }
  return {
    ok: true,
    reason: 'cropped',
    url: cropped.url,
    text: nextText,
    page: cropped.page,
    box: cropped.box,
    pages,
  }
}

/**
 * Save a scheme crop onto one pending card (stem only — options / answers unchanged).
 * @param {string} paperId
 * @param {number} index
 * @param {any} card
 * @param {{ signal?: AbortSignal, source?: string }} [opts]
 */
export async function applyAutoSchemeCropToCard(paperId, index, card, opts = {}) {
  const result = await autoCropReactionSchemeForCard(paperId, index, card, opts)
  if (!result.ok) return { ...result, saved: false }
  const draft = {
    ...officialPyqDraftFromCard(card),
    text: result.text,
    // Keep existing options exactly — never rewrite option crops (Q37/Q38 / Q49–Q50).
    options: Array.isArray(card?.options) ? card.options.map((o) => String(o ?? '')) : [],
    source: opts.source || OFFICIAL_PYQ_AUTO_SCHEME_SOURCE,
  }
  const saved = saveOfficialPyqCardEdit(paperId, index, draft)
  if (!saved.ok) {
    return { ...result, ok: false, saved: false, reason: saved.error || 'save_failed' }
  }
  return { ...result, saved: true, paper: saved.paper }
}

/**
 * Walk flagged / scheme-needing cards on a pending paper and place page crops when possible.
 * @param {string} paperId
 * @param {{
 *   signal?: AbortSignal,
 *   onProgress?: (done: number, total: number, label: string) => void,
 *   max?: number,
 *   indices?: number[],
 * }} [opts]
 */
export async function autoCropReactionSchemesOnPaper(paperId, opts = {}) {
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper) return { ok: false, error: 'Paper not found.', fixed: [], skipped: [] }
  if (String(paper.status) !== 'pending_review') {
    return { ok: false, error: 'Scheme crop runs only on a pending paper.', fixed: [], skipped: [] }
  }
  const questions = Array.isArray(paper.questions) ? paper.questions : []
  const ocr = String(paper.preparedText ?? '')
  /** @type {number[]} */
  const todo = []
  if (Array.isArray(opts.indices) && opts.indices.length) {
    for (const i of opts.indices) {
      if (i >= 0 && i < questions.length) todo.push(i)
    }
  } else {
    questions.forEach((q, i) => {
      if (!q || isOfficialPyqPlaceholder(q)) return
      if (q.adminEdited === true && q.editSource !== OFFICIAL_PYQ_AUTO_SCHEME_SOURCE) return
      let reasons = []
      try {
        reasons = reviewOfficialPyqCards([q], ocr, null, { cardsOnly: true }).messages.map((m) =>
          String(m).replace(/^Go to Q [\d,\s]+\.\s*/, ''),
        )
      } catch {
        reasons = []
      }
      if (cardNeedsReactionSchemeCrop(q, reasons)) todo.push(i)
    })
  }

  const max = Math.max(0, Math.floor(Number(opts.max) || 20))
  const run = todo.slice(0, max)
  const out = {
    ok: true,
    fixed: /** @type {number[]} */ ([]),
    skipped: /** @type {{ goTo: number, reason: string }[]} */ ([]),
    notTried: todo.slice(run.length).map((i) => i + 1),
  }
  for (let n = 0; n < run.length; n += 1) {
    if (opts.signal?.aborted) return { ...out, ok: false, aborted: true, error: 'Stopped.' }
    const index = run[n]
    const goTo = index + 1
    opts.onProgress?.(n, run.length, `Scheme crop · Q ${goTo}`)
    const card = getOfficialPyqPendingPaper(paperId)?.questions?.[index]
    if (!card) continue
    try {
      const applied = await applyAutoSchemeCropToCard(paperId, index, card, { signal: opts.signal })
      if (applied.ok && applied.saved) out.fixed.push(goTo)
      else out.skipped.push({ goTo, reason: String(applied.reason || 'skipped') })
    } catch (err) {
      out.skipped.push({
        goTo,
        reason: err instanceof Error ? err.message : 'scheme crop failed',
      })
    }
  }
  opts.onProgress?.(run.length, run.length, 'Done')
  // Touch pending store so listeners refresh even when nothing fixed.
  if (out.fixed.length) updateOfficialPyqPendingPaper(paperId, {})
  return out
}
