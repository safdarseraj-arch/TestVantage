/**
 * Crop the printed Sol. block from the attached original PDF, including a
 * continuation onto the next page. Pixels only. Used when the card solution
 * is a blank box or only a scan picture.
 */

import { officialPyqPrintedNumberPlace } from './officialPyqOriginalCompare.js'
import { officialPyqDraftFromCard, saveOfficialPyqCardEdit } from './officialPyqCardEdit.js'
import { getOfficialPyqPendingPaper } from './officialPyqPendingStore.js'
import { mathDrawFailure } from './mathDrawCheck.js'
import { visibleLatexSourceHits } from './visibleLatexSource.js'

export const PRINTED_SOLUTION_CROP_SOURCE = 'auto_printed_solution_crop'

/** Solution is only scan pictures, or it still has a symbol the scan could not read. */
export function solutionNeedsPrintedPageCrop(card) {
  const sol = String(card?.solution ?? '')
  if (/\\square|□/.test(sol)) return true
  if (!/cdn\.mathpix\.com/i.test(sol) || /\/original\/crops\//i.test(sol)) return false
  const rest = sol
    .replace(/\\includegraphics(?:\[[^\]]*\])?\{[^}]+\}/g, '')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
    .replace(/\bSol\.?\b/gi, '')
    .trim()
  return rest.length < 8
}

/**
 * Fallback when local repair and Compare could not fix a solution: use the printed Sol. block.
 * A readable solution is never replaced.
 */
export function solutionCanFallBackToPrintedPage(card) {
  if (!card || card.adminApproved) return false
  if (solutionNeedsPrintedPageCrop(card)) return true
  const sol = String(card.solution ?? '').trim()
  if (!sol) return false
  if (/<smiles\b/i.test(sol)) return true
  return Boolean(mathDrawFailure(sol) || visibleLatexSourceHits(sol).length)
}

/**
 * @param {string} paperId
 * @param {number} index 0-based
 * @param {{ fallback?: boolean, crop?: (paperId: string, body: object) => Promise<{ ok?: boolean, urls?: string[] }> }} [opts]
 */
export async function repairSolutionFromPrintedPage(paperId, index, opts = {}) {
  const paper = getOfficialPyqPendingPaper(paperId)
  const card = paper?.questions?.[index]
  const needed = opts.fallback ? solutionCanFallBackToPrintedPage(card) : solutionNeedsPrintedPageCrop(card)
  if (!card || !needed) return { ok: false, saved: false }
  const place = officialPyqPrintedNumberPlace(paperId, index, card)
  const crop = opts.crop || requestPrintedSolutionCrop
  const got = await crop(paperId, {
    printed_number: place.number,
    card_text: String(card.text ?? ''),
    occurrence: place.occurrence,
    same_number_count: place.sameNumberCount,
  })
  const urls = Array.isArray(got?.urls) ? got.urls.map((u) => String(u || '').trim()).filter(Boolean) : []
  if (!got?.ok || !urls.length) return { ok: false, saved: false }
  const latestPaper = getOfficialPyqPendingPaper(paperId)
  const latest = latestPaper?.questions?.[index]
  if (
    !latest ||
    String(latestPaper?.status) !== 'pending_review' ||
    latest.adminApproved ||
    String(latest.text ?? '') !== String(card.text ?? '') ||
    String(latest.solution ?? '') !== String(card.solution ?? '') ||
    Number(latest.adminEditedAt || 0) !== Number(card.adminEditedAt || 0)
  ) {
    return { ok: false, saved: false, error: 'The question changed while its solution was being cut.' }
  }
  const draft = officialPyqDraftFromCard(latest)
  draft.solution = urls
    .map((url) => {
      const marked =
        url.includes('/api/official-pyq/original/crops/') && url.includes('?') && !url.includes('printed_solution=')
          ? `${url}&printed_solution=1`
          : url
      return `\\includegraphics{${marked}}`
    })
    .join('\n')
  draft.source = PRINTED_SOLUTION_CROP_SOURCE
  const saved = saveOfficialPyqCardEdit(paperId, index, draft)
  return { ok: Boolean(saved.ok), saved: Boolean(saved.ok), error: saved.error || '' }
}

async function requestPrintedSolutionCrop(paperId, body) {
  let res
  try {
    res = await fetch(`/api/official-pyq/original/${encodeURIComponent(paperId)}/printed-solution-crop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch {
    return { ok: false, urls: [] }
  }
  if (!res.ok) return { ok: false, urls: [] }
  return res.json()
}
