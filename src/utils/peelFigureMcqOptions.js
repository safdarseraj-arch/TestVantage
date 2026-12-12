/**
 * MO-diagram / structure MCQs: OCR often prints left-column A/B before Sol., and
 * the right-column C/D crop after "Sol. C" (reading order). Prefer \item[(A)] over a
 * wrong \caption{(C)}. Never invents a missing crop.
 */

const IMG_RE =
  /(?:!\[[^\]]*\]\([^)\s]+\)|\\includegraphics\s*(?:\[[^\]]*\])?\s*\{[^}]+\})/gi

function asOptionFigure(fig) {
  const tex = String(fig).match(/\\includegraphics(?:\[[^\]]*\])?\{([^}]+)\}/i)
  if (tex) return `\\includegraphics{${tex[1]}}`
  const md = String(fig).match(/!\[[^\]]*\]\(([^)\s]+)\)/)
  return md ? `![](${md[1]})` : String(fig)
}

function figureUrl(fig) {
  return String(fig).match(/https?:[^}\s)]+/)?.[0] || String(fig)
}

function parseCrop(url) {
  const u = String(url || '')
  const num = (k) => Number(u.match(new RegExp(k + '=(\\d+)', 'i'))?.[1] || 0)
  return { height: num('height'), width: num('width'), y: num('top_left_y'), x: num('top_left_x'), url: u }
}

/** OCR often stacks C+D in one tall right-column crop — split by half height using Mathpix crop params. */
function splitTallRightColumnCrop(fig) {
  const url = figureUrl(fig)
  const c = parseCrop(url)
  if (!(c.x >= 900 && c.width > 0 && c.width < 900 && c.height >= 900)) return null
  const half = Math.floor(c.height / 2)
  if (half < 200) return null
  const base = url.replace(/([?&])height=\d+/i, `$1height=${half}`)
  const top = base
  const bottom = base
    .replace(/([?&])height=\d+/i, `$1height=${c.height - half}`)
    .replace(/([?&])top_left_y=\d+/i, `$1top_left_y=${c.y + half}`)
  const wrap = (u) => (String(fig).includes('includegraphics') ? `\\includegraphics{${u}}` : `![](${u})`)
  return [wrap(top), wrap(bottom)]
}


/**
 * @param {unknown} text question body before printed Sol.
 * @param {unknown} [solTail] printed Sol. tail (may hold right-column option crops)
 * @returns {{ text: string, options: string[] } | null}
 */
export function peelFigureMcqOptions(text, solTail = '') {
  const t = String(text ?? '')
  if (
    !/molecular orbital diagram|correct (?:structure|figure|diagram|option)|disaccharide|which of the following/i.test(
      t,
    )
  ) {
    return null
  }
  const itemA = t.search(/\\item\s*\[\s*\(?\s*A\s*\)?\s*\]/i)
  if (itemA < 0) return null
  const headFigs = [...t.slice(itemA).matchAll(IMG_RE)].map((m) => m[0])
  const sol = String(solTail ?? '')
  const solKey = sol.match(
    /^\s*(?:\\item\s*\[\s*\]\s*)?Sol(?:ution)?\s*[.:\-–]?\s*([A-D](?:\s*,\s*[A-D])*)?/i,
  )
  const afterKey = solKey ? sol.slice(solKey[0].length) : sol
  // Right-column crops sit before real Sol. prose / the next itemize solution block.
  const proseAt = afterKey.search(
    /\n\s*(?:Speed of|For |Apparent|Wavefront|In |The |\\begin\{aligned\}|\\begin\{itemize\}\s*\\item\s*\[\s*-)/i,
  )
  const early = proseAt >= 0 ? afterKey.slice(0, proseAt) : afterKey.slice(0, 600)
  const tailFigs = [...early.matchAll(IMG_RE)]
    .map((m) => m[0])
    .filter((fig) => {
      const url = figureUrl(fig)
      const x = Number(url.match(/top_left_x=(\d+)/i)?.[1] || 0)
      const w = Number(url.match(/width=(\d+)/i)?.[1] || 0)
      // Wide solution plates are not option panels.
      return x >= 900 && w > 0 && w < 900
    })
  const uniq = []
  for (const f of [...headFigs, ...tailFigs].map(asOptionFigure)) {
    const key = figureUrl(f)
    if (uniq.some((u) => figureUrl(u) === key)) continue
    uniq.push(f)
  }
  if (uniq.length === 3) {
    for (let i = 0; i < uniq.length; i += 1) {
      const parts = splitTallRightColumnCrop(uniq[i])
      if (!parts) continue
      uniq.splice(i, 1, ...parts)
      break
    }
  }
  if (uniq.length < 2) return null
  const stem = t
    .slice(0, itemA)
    .replace(/\\begin\{itemize\}\s*$/i, '')
    .replace(/\s+$/g, '')
    .trim()
  if (stem.length < 20) return null
  const options = ['', '', '', '']
  uniq.slice(0, 4).forEach((f, i) => {
    options[i] = f
  })
  return { text: stem, options }
}
