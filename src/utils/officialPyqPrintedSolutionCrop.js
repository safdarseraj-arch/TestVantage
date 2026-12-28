/**
 * Crop the printed Sol. block from the attached original PDF, including a
 * continuation onto the next page. Pixels only. Used when the card solution
 * is a blank box or only a scan picture.
 */

import { officialPyqPrintedNumberPlace } from './officialPyqOriginalCompare.js'
import { officialPyqDraftFromCard, saveOfficialPyqCardEdit } from './officialPyqCardEdit.js'
import { getOfficialPyqPendingPaper } from './officialPyqPendingStore.js'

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
 * @param {string} paperId
 * @param {number} index 0-based
 * @param {{ crop?: (paperId: string, body: object) => Promise<{ ok?: boolean, urls?: string[] }> }} [opts]
 */
export async function repairSolutionFromPrintedPage(paperId, index, opts = {}) {
  const paper = getOfficialPyqPendingPaper(paperId)
  const card = paper?.questions?.[index]
  if (!card || !solutionNeedsPrintedPageCrop(card)) return { ok: false, saved: false }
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
  const draft = officialPyqDraftFromCard(card)
  draft.solution = urls.map((url) => `\\includegraphics{${url}}`).join('\n')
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
