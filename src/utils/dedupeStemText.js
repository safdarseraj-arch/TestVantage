import { keepStructuredQuestionLines, restoreVerticalStatisticListLines } from './repairMatrixStem.js'

function collapseDedupeSpace(text) {
  const restored = restoreVerticalStatisticListLines(text)
  if (keepStructuredQuestionLines(restored)) {
    return restored.replace(/[^\S\n]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
  }
  return restored.replace(/\s+/g, ' ').trim()
}

/**
 * The tail is a second copy of the opening, not a different formula or phrase that starts the
 * same way: "$[Cr(NH_3)_5Cl]Cl_2$ and $[Cr(NH_3)_4Cl_2]Cl$" (2013 P2 Q31), "… unit cell of x >
 * Packing efficiency of unit cell of y" (2023 P2 Q40). Nearly all of the shorter side must match.
 * @param {string} text @param {string} rest @param {number} restAt
 */
function repeatsOpening(text, rest, restAt) {
  let same = 0
  while (same < rest.length && rest[same] === text[same]) same += 1
  return same >= 0.95 * Math.min(restAt, rest.length)
}

/**
 * Remove OCR/paste duplicates — same question stem or $...$ block repeated twice.
 * @param {string} text
 * @returns {string}
 */
export function dedupeRepeatedStemPhrase(text) {
  const original = collapseDedupeSpace(text)
  let out = original
  out = out.replace(/^Preview:\s*/i, '')
  if (!out || out.length < 40) return out

  // Same $…$ twice with the same trailing phrase — not two different numbers (e.g. $10$ yellow … $10$ balls)
  out = out.replace(
    /(\$[^$]+\$)(\s*[^$\n]{0,200}?)\s*\1\s*\2/gi,
    '$1$2',
  )
  out = out.replace(/(\$[^$\n]{18,}\$)\s*\1+/gi, '$1')

  // Only drop a *second* copy of the same integral. Searching from
  // `needle.length - 2` re-finds the first match when it starts later in the
  // text (2022 P2 Q14: one `\int…\mathrm{dx}` became `= }` and KaTeX failed).
  const intMatch = out.match(/((?:\\int\b|\bint\s)[\s\S]{12,280}?d\s*x)/i)
  if (intMatch) {
    const needle = intMatch[1].trim()
    const pos1 = typeof intMatch.index === 'number' ? intMatch.index : out.indexOf(needle)
    const pos2 = pos1 >= 0 ? out.indexOf(needle, pos1 + Math.max(1, needle.length)) : -1
    if (pos1 >= 0 && pos2 > pos1) {
      const head = out.slice(0, pos2).trim()
      const rest = out.slice(pos2 + needle.length).trim()
      const headPrefix = head.slice(0, Math.min(48, head.length))
      if (rest.startsWith(headPrefix.slice(0, Math.min(32, headPrefix.length)))) {
        out = head
      } else {
        out = `${head} ${rest}`.trim()
      }
    }
  }

  out = out.replace(/(\\int[\s\S]{12,280}?d\s*x)\s*\1/gi, '$1')
  out = out.replace(/(\bint[\s\S]{12,280}?d\s*x)\s*\1/gi, '$1')

  const maxProbe = Math.min(100, Math.floor(out.length * 0.5))
  for (let probeLen = maxProbe; probeLen >= 40; probeLen -= 4) {
    const head = out.slice(0, probeLen).trim()
    const anchor = head.slice(0, Math.min(36, head.length))
    const pos2 = out.indexOf(anchor, Math.max(anchor.length, 12))
    if (pos2 > 20 && pos2 < out.length - 25) {
      const rest = out.slice(pos2).trim()
      if (rest.startsWith(anchor.slice(0, Math.min(28, anchor.length))) && repeatsOpening(out, rest, pos2)) {
        out = out.slice(0, pos2).trim()
        break
      }
    }
  }

  out = out.replace(
    /(\bis\s+equal\s+to\b[^.]{0,180}?)(\s+\1)+/gi,
    '$1',
  )

  const result = collapseDedupeSpace(out)
  if (
    result.length < original.length * 0.55 &&
    /^(?:\)|\.{2,}|defined\b|forall\b)/i.test(result)
  ) {
    return original
  }
  if (/\bis\s+equal\s+to\b/i.test(original) && !/\bis\s+equal\s+to\b/i.test(result)) {
    return original
  }
  return result
}
