import assert from 'node:assert/strict'
import { dedupeRepeatedStemPhrase } from '../src/utils/dedupeStemText.js'
import { normalizeMathText } from '../src/utils/normalizeMathText.js'
import { mathDrawFailure } from '../src/utils/mathDrawCheck.js'
import { healCardSolutionFigures } from '../src/utils/extendTruncatedStem.js'

const user =
  "int tan(x-1) tan 2x tan(x+1)dx is equal to (where ' C ' is the integration constant) int tan(x-1) tan 2x tan(x+1)dx is equal to (where ' C ' is the integration constant)"

const cases = [
  user,
  '$\\int \\tan(x-1) \\tan 2x \\tan(x+1)dx$ is equal to (where C is constant) $\\int \\tan(x-1) \\tan 2x \\tan(x+1)dx$ is equal to (where C is constant)',
  '$\\int \\tan(x-1) \\tan 2x \\tan(x+1)dx is equal to (where C is constant) \\int \\tan(x-1) \\tan 2x \\tan(x+1)dx is equal to (where C is constant)$',
]

let failed = 0
for (const c of cases) {
  const d = dedupeRepeatedStemPhrase(c)
  const n = normalizeMathText(c)
  const countInt = (s) => (s.match(/\\int\b|\bint\s/gi) || []).length
  const ok = countInt(d) <= 1 && countInt(n) <= 1
  console.log(ok ? 'ok' : 'FAIL', 'ints', countInt(d), countInt(n))
  console.log(' ', d.slice(0, 100))
  if (!ok) failed++
}

// 2022 P2 Q14: a single integral mid-solution must not become "= }"
const q14sol = `$\\quad \\frac{\\mathrm{dy}}{\\mathrm{dx}}+12 \\mathrm{y}=\\cos \\left(\\frac{\\pi \\mathrm{x}}{12}\\right), \\mathrm{y}(0)=0$
$\\mathrm{ye}^{12 \\mathrm{x}}=\\int \\cos \\left(\\frac{\\pi \\mathrm{x}}{12}\\right) \\mathrm{e}^{12 \\mathrm{x}} \\mathrm{dx}$
$\\mathrm{ye}^{12 \\mathrm{x}}=\\frac{\\mathrm{e}^{12 \\mathrm{x}}}{12^{2}+\\frac{\\pi^{2}}{12^{2}}}\\left[12 \\cos \\left(\\frac{\\pi \\mathrm{x}}{12}\\right)+\\frac{\\pi}{12} \\sin \\left(\\frac{\\pi \\mathrm{x}}{12}\\right)\\right]+\\mathrm{c}$

$$\\Rightarrow \\quad y=\\frac{1}{12^{2}+\\frac{\\pi^{2}}{12^{2}}}\\left[12 \\cos \\left(\\frac{\\pi x}{12}\\right)+\\frac{\\pi}{12} \\sin \\left(\\frac{\\pi x}{12}\\right)-12 e^{-12 x}\\right]$$`
const kept = dedupeRepeatedStemPhrase(q14sol)
assert.match(kept, /\\int/, '2022 P2 Q14: keep the only integral')
assert.doesNotMatch(kept, /=\s*\}/, '2022 P2 Q14: do not leave "= }"')
assert.equal(mathDrawFailure(q14sol), '', '2022 P2 Q14 solution draws after dedupe fix')

// 2022 P2 Q39: Sol. "From the graph" reuses the stem OCR plot
const plot = '\\includegraphics{https://cdn.mathpix.com/cropped/e4460584-f5c1-4eee-9a6d-12a36341d686-12.jpg?height=455&width=509&top_left_y=1794&top_left_x=396}'
const q39 = healCardSolutionFigures(
  {
    printedNumber: 39,
    text: `The plot is given below.\n${plot}`,
    solution: 'Let $\\lambda_{m}^{0}$ the molar conductance by $\\mathrm{Z}_{m} \\mathrm{X}_{n}$\nFrom the graph\n$$339=\\lambda_{m}^{0}-b \\sqrt{c}$$',
  },
  '',
  null,
)
assert.match(String(q39.solution), /From the graph\n\\includegraphics\{https:\/\/cdn\.mathpix\.com/)
assert.match(String(q39.solution), /339=\\lambda/)

process.exit(failed)
