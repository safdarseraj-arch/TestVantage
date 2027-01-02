/**
 * Auto-repair for a solution drawing read as text: crop the page pixels beside the
 * sibling picture on the original PDF and put that picture in place of the broken block.
 */

import { getOfficialPyqPendingPaper, updateOfficialPyqPendingPaper } from './officialPyqPendingStore.js'
import { officialPyqDraftFromCard, saveOfficialPyqCardEdit } from './officialPyqCardEdit.js'
import { solutionDrawingAsText, solutionWithDrawingCrop } from './solutionDrawingAsText.js'

export const SOLUTION_DRAWING_CROP_SOURCE = 'auto_solution_figure_crop'

/**
 * Ask the server to crop the drawing printed beside the sibling picture.
 * @param {string} paperId @param {string} siblingUrl
 */
export async function requestSiblingFigureCrop(paperId, siblingUrl) {
  let res
  try {
    res = await fetch(`/api/official-pyq/original/${encodeURIComponent(paperId)}/sibling-figure-crop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sibling_url: siblingUrl, side: 'auto' }),
    })
  } catch {
    return { ok: false, reason: 'api_down', url: '' }
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null)
    return { ok: false, reason: String(data?.detail?.code || data?.detail?.message || `http_${res.status}`), url: '' }
  }
  return res.json()
}

/**
 * Crop the drawing the solution lost and save it in place of the broken text.
 * @param {string} paperId @param {number} index 0-based
 * @param {{ crop?: typeof requestSiblingFigureCrop }} [opts]
 */
export async function repairSolutionDrawingAsText(paperId, index, opts = {}) {
  const crop = opts.crop || requestSiblingFigureCrop
  const card = getOfficialPyqPendingPaper(paperId)?.questions?.[index]
  if (!card) return { ok: false, reason: 'no_card' }
  if (card.adminApproved === true) return { ok: false, reason: 'approved' }
  const hit = solutionDrawingAsText(card.solution)
  if (!hit) return { ok: false, reason: 'not_needed' }
  if (!hit.siblingUrl) return { ok: false, reason: 'no_sibling_picture' }
  const cropped = await crop(paperId, hit.siblingUrl)
  if (!cropped?.ok || !cropped.url) return { ok: false, reason: String(cropped?.reason || 'crop_failed') }
  const solution = solutionWithDrawingCrop(card.solution, cropped.url)
  if (!solution) return { ok: false, reason: 'place_failed' }
  const saved = saveOfficialPyqCardEdit(paperId, index, {
    ...officialPyqDraftFromCard(card),
    solution,
    source: SOLUTION_DRAWING_CROP_SOURCE,
  })
  if (!saved.ok) return { ok: false, reason: saved.error || 'save_failed' }
  // Same printed working with its own picture: keep where the solution came from.
  if (card.solutionSource && card.solutionSource !== 'admin_edit') {
    const paper = getOfficialPyqPendingPaper(paperId)
    const questions = Array.isArray(paper?.questions) ? paper.questions.slice() : []
    if (questions[index]) {
      questions[index] = {
        ...questions[index],
        solutionSource: card.solutionSource,
        ...(card.solutionInstitute ? { solutionInstitute: solution } : {}),
        solutionCompare: undefined,
      }
      updateOfficialPyqPendingPaper(paperId, { questions })
    }
  }
  return { ok: true, reason: 'cropped', url: cropped.url, page: cropped.page }
}
