import { memoizeText } from './textMemo.js'
import { closedChemReactionDisplays, finishedMathReviewView, hasUnclosedDisplayMath } from './healTruncatedLatex.js'
import { prepareTextForMathTextDisplay, commandLeftOutsideMathSegments } from './prepareMathForRender.js'
import { stripSheetConfigHtml } from './latexTabularDisplay.js'
import { hasMathpixMedia, splitMathpixMediaSegments, stripMathpixFigureChrome } from './mathpixMedia.js'

const CHECKER_NOTE =
  /Raw LaTeX is still showing|Not inventing|Math looks cut off|Extraction incomplete|missing List-[I]{1,2}/i

/**
 * Commands that still show as source after the display step.
 * Commands inside a balanced $...$ or a real table are not source text.
 * @param {unknown} text
 * @returns {string[]}
 */
export function visibleLatexSourceHits(text) {
  const raw = String(text ?? '')
  return raw.trim() ? rememberedHits(raw).slice() : []
}

const rememberedHits = memoizeText((text) => findVisibleLatexSourceHits(text))

function findVisibleLatexSourceHits(text) {
  const raw = String(text ?? '')
  if (!raw.trim()) return []
  if (hasMathpixMedia(raw)) {
    const segments = splitMathpixMediaSegments(raw)
    // A broken figure line is still "media" but the split cannot pull the picture out.
    // Checking that same text again never ends (cdn.mathpix.com with no image command).
    if (segments.some((seg) => seg.kind !== 'text')) {
      const hits = []
      for (const seg of segments) {
        if (seg.kind !== 'text') continue
        // A figure written as $$\includegraphics...$$ leaves the opening $$ on the text.
        // A finished $$...$$ just before the picture must keep its closing $$.
        let piece = stripMathpixFigureChrome(String(seg.value ?? ''))
        if (hasUnclosedDisplayMath(piece)) {
          const withoutOpener = piece.replace(/\$\$\s*$/g, '')
          if (withoutOpener !== piece && !hasUnclosedDisplayMath(withoutOpener)) piece = withoutOpener
        }
        if (!piece.trim() || piece === raw) continue
        for (const hit of findVisibleLatexSourceHits(piece)) {
          if (!hits.includes(hit)) hits.push(hit)
        }
      }
      return hits
    }
  }
  const hits = []
  if (CHECKER_NOTE.test(raw)) hits.push('checker-note')
  if (/!\]\s*\[\s*\(|!\[\s*\]\s*\(\s*\)/.test(raw)) hits.push('empty-image')
  const viewed = finishedMathReviewView(raw)
  let shown = viewed
  try {
    shown = prepareTextForMathTextDisplay(viewed)
  } catch {
    shown = viewed
  }
  shown = stripSheetConfigHtml(shown)
  if (/\\(?:multirow|multicolumn)\b/.test(shown) || /\\begin\{tabular\}/i.test(shown)) {
    hits.push('table-command')
  }
  const chem = closedChemReactionDisplays(shown) || closedChemReactionDisplays(raw)
  const scan = hasUnclosedDisplayMath(viewed) ? shown : viewed
  if (!chem && hasUnclosedDisplayMath(scan)) hits.push('dangling-dollars')
  const visible = scan
    .replace(/\$\$[\s\S]*?\$\$/g, ' ')
    .replace(/\$[^$\n]*\$/g, ' ')
    // A matrix or determinant is often written as one $...$ that spans lines.
    // Those commands are still math, not source text left on the card.
    .replace(/\$[^$]*\\[^$]*\$/g, ' ')
    .replace(/\\begin\{(?:tabular|array)\}[\s\S]*?\\end\{(?:tabular|array)\}/gi, ' ')
  if (!chem && /\\(?:xrightarrow|mathbf|mathrm|mathbb|frac|epsilon|begin|end|in)\b/.test(visible)) hits.push('raw-command')
  if (!chem && commandLeftOutsideMathSegments(scan) && !hits.includes('raw-command')) hits.push('raw-command')
  if (!chem && /\$\$/.test(visible)) hits.push('stray-dollars')
  return hits
}

/**
 * @param {object} q
 */
export function questionHasVisibleLatexSource(q) {
  const parts = [
    q?.text,
    q?.stem,
    q?.passageText,
    ...(Array.isArray(q?.options) ? q.options : []),
  ]
  return parts.some((part) => visibleLatexSourceHits(part).length > 0)
}
