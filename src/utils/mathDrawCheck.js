import { memoizeText } from './textMemo.js'
import katex from 'katex'
import { convertLatexTabularToArray } from './latexTabularDisplay.js'
import { prepareTextForMathTextDisplay } from './prepareMathForRender.js'
import { hasMathpixMedia, splitMathpixMediaSegments, stripMathpixFigureChrome } from './mathpixMedia.js'

/**
 * FIITJEE / JEE stems use `[4x]` for greatest-integer inside `$…$`; bare brackets
 * trip KaTeX or leave `\frac` outside math after display prep.
 * @param {unknown} text
 */
export function repairGreatestIntegerBracketsInMath(text) {
  return String(text ?? '').replace(/\$\$([\s\S]*?)\$\$|\$([^$\n]*)\$/g, (full, displayInner, inlineInner) => {
    const inner = displayInner != null ? displayInner : inlineInner
    const fixed = String(inner).replace(/\[(\d*[a-zA-Z][\w]*)\]/g, '\\lfloor $1 \\rfloor')
    if (fixed === inner) return full
    return displayInner != null ? `$$${fixed}$$` : `$${fixed}$`
  })
}

/**
 * A real draw failure: KaTeX rejects the math, or a TeX command is still
 * sitting outside math after the pieces that do draw are removed.
 * Raw HTML and a raw tabular environment are failures too.
 * @param {unknown} text
 * @returns {string}
 */
export function mathDrawFailure(text) {
  const raw = String(text ?? '')
  return raw.trim() ? rememberedFailure(raw) : ''
}

const rememberedFailure = memoizeText((text) => findMathDrawFailure(text))

function findMathDrawFailure(text) {
  let raw = text
  // MathText draws each side of a figure on its own. A whole solution that still
  // holds an aligned block can pass while the text after the figure is broken.
  if (hasMathpixMedia(raw)) {
    const segments = splitMathpixMediaSegments(raw)
    // A broken figure line is still "media" but the split cannot pull the picture out.
    // Checking that same text again never ends.
    if (segments.some((seg) => seg.kind !== 'text')) {
      for (const seg of segments) {
        if (seg.kind !== 'text') continue
        const piece = stripMathpixFigureChrome(String(seg.value ?? ''))
        if (!piece.trim() || piece === raw) continue
        const fail = findMathDrawFailure(piece)
        if (fail) return fail
      }
      return ''
    }
  }
  // MathText draws its own reaction-align blocks; "2<P<8" in math is not a <p> tag.
  const htmlLeft = raw.replace(/<div class="reaction-align"[\s\S]*?<\/div>/gi, ' ')
  if (/<(?:div|table|span|br|p|td|tr)(?:\s[^<>]*)?\/?>/i.test(htmlLeft)) return 'raw HTML'
  const source = raw
  try {
    const prepared = prepareTextForMathTextDisplay(raw)
      .replace(/<annotation\b[\s\S]*?<\/annotation>/gi, ' ')
      // Real tags only. A broad <\/?[a-zA-Z][^<>]*> ate "$x<y$ … $\left(X_2>Y_2\right)$"
      // as one fake <y…> tag (2022 P1 Q16) and left a broken "$x Y_2\right)$" scrap.
      .replace(
        /<\/?(?:div|span|table|thead|tbody|tr|td|th|br|p|img|svg|path|math|mi|mo|mn|mrow|mfrac|msup|msub|semantics)(?:\s[^<>]*)?\/?>/gi,
        ' ',
      )
    // prepare can splice $ inside \text { … } ("Weight$ of product") — judge the source instead.
    const prepBrokeTextCmd =
      /\\text\s*\{[^}]*\$/.test(prepared) && !/\\text\s*\{[^}]*\$/.test(source)
    raw = prepBrokeTextCmd ? source : prepared
  } catch {
    /* judge the stored text */
  }
  if (/\\begin\{tabular\}/i.test(raw)) {
    raw = convertLatexTabularToArray(raw)
    if (/\\begin\{tabular\}/i.test(raw)) return 'tabular source'
  }
  let rest = raw
  const segs = [...raw.matchAll(/\$\$[\s\S]*?\$\$|\$[^$\n]*\$/g)]
  for (const seg of segs) {
    const display = seg[0].startsWith('$$')
    let latex = (display ? seg[0].slice(2, -2) : seg[0].slice(1, -1)).trim()
    latex = latex.replace(/^\$+|\$+$/g, '').trim()
    if (!latex) {
      rest = rest.replace(seg[0], ' ')
      continue
    }
    if (/\\[a-zA-Z]/.test(latex) || /[_^]/.test(latex) || display) {
      if (!katexDraws(latex, display)) return 'draw failure'
    }
    rest = rest.replace(seg[0], ' ')
  }
  if (/\\(?:frac|dfrac|mathrm|mathbf|mathbb|xrightarrow|begin|end|epsilon|text|left|right)\b/.test(rest)) {
    return 'leftover TeX'
  }
  return ''
}

const rememberedDraw = memoizeText((key) => katexDrawsNow(key.slice(1), key[0] === '1'), { max: 8000 })

function katexDraws(latex, displayMode) {
  return rememberedDraw((displayMode ? '1' : '0') + latex)
}

function katexDrawsNow(latex, displayMode) {
  try {
    const html = katex.renderToString(latex, {
      throwOnError: false,
      output: 'html',
      displayMode: Boolean(displayMode),
      strict: 'ignore',
    })
    return Boolean(html) && !html.includes('katex-error')
  } catch {
    return false
  }
}
