import { parseQuestionText } from './parseQuestionText.js'

function choiceKey(value) {
  return String(value ?? '')
    .replace(/\$+/g, '')
    .replace(/\\(?:mathrm|mathbf|text|operatorname)\s*\{([^{}]*)\}/g, '$1')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, '')
    .toLowerCase()
}

/**
 * True only when a labelled (A)–(D) / (1)–(4) band is the same choices already
 * stored on the card. Statement rows such as "(A) First line of Paschen series"
 * are not the MCQ options, so they stay in the stem.
 * @param {string} band
 * @param {unknown[]} [options]
 */
export function labelledBandRepeatsStoredOptions(band, options = []) {
  const stored = (Array.isArray(options) ? options : [])
    .map(choiceKey)
    .filter((s) => s.length >= 1)
  if (stored.length < 2) return false
  const parsed = parseQuestionText(String(band ?? '').trim())
  const bodies = (parsed?.options || []).map(choiceKey).filter(Boolean)
  if (bodies.length < 2) return false
  let hits = 0
  for (const body of bodies) {
    const matched = stored.some((opt) => {
      if (opt === body) return true
      if (opt.length < 2 || body.length < 2) return false
      return body.includes(opt) || opt.includes(body)
    })
    if (matched) hits += 1
  }
  return hits >= 2
}
