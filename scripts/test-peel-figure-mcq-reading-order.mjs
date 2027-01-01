/**
 * 2023 P2 Chem Q1 (continuous Q35): OCR dumps left column A/C then splits the
 * tall right B+D crop — options must end in paper reading order TL,TR,BL,BR.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  orderFigureOptionsReadingOrder,
  peelFigureMcqOptions,
  padShortWideOptionFigureCrops,
  peelWideStackedOptionPanels,
} from '../src/utils/peelFigureMcqOptions.js'
import { sanitizeMathpixOcrText, paperItemsFromMathpixOcr } from '../src/utils/mathpixQuestionSplit.js'
import { parsePaperSectionMap, stampSubjectsFromPaper } from '../src/utils/parsePaperSectionMap.js'
import { cutPrintedSolutionTail } from '../src/utils/answerProvenance.js'
import { healUploadQuestionCard } from '../src/utils/extendTruncatedStem.js'

const base = 'https://cdn.mathpix.com/cropped/x-25.jpg'
const fig = (h, y, x) => `![](${base}?height=${h}&width=530&top_left_y=${y}&top_left_x=${x})`
const TL = fig(608, 874, 467)
const TR = fig(586, 874, 1151)
const BL = fig(560, 1486, 468)
const BR = fig(587, 1460, 1151)

const swapped = [TL, BL, TR, BR]
const ordered = orderFigureOptionsReadingOrder(swapped)
assert.deepEqual(ordered, [TL, TR, BL, BR], 'column-major B/C swap becomes reading order')
assert.equal(orderFigureOptionsReadingOrder([TL, TR, BL, BR]), null, 'already ordered stays null')

const colFig = (h, y, x) => `![](${base}?height=${h}&width=400&top_left_y=${y}&top_left_x=${x})`
const colLeft1 = colFig(413, 1571, 310)
const colLeft2 = colFig(440, 2042, 310)
const colRight3 = colFig(415, 484, 1245)
const colRight4 = colFig(451, 953, 1244)
assert.equal(
  orderFigureOptionsReadingOrder([colLeft1, colLeft2, colRight3, colRight4]),
  null,
  'two columns that do not share rows stay in printed (1)(2) then (3)(4) order',
)

const body = `The correct molecular orbital diagram for $\\mathrm{F}_{2}$ molecule in the ground state is
\\begin{itemize}
\\item[(A)]
\\includegraphics{${base}?height=608&width=530&top_left_y=874&top_left_x=467}
![](${base}?height=560&width=530&top_left_y=1486&top_left_x=468)
`
const tail = `Sol. C
![](${base}?height=1173&width=518&top_left_y=874&top_left_x=1151)
`
const peeled = peelFigureMcqOptions(body, tail)
assert.ok(peeled, 'peels MO diagram options')
const ys = peeled.options.map((o) => Number(String(o).match(/top_left_y=(\d+)/)?.[1] || 0))
const xs = peeled.options.map((o) => Number(String(o).match(/top_left_x=(\d+)/)?.[1] || 0))
assert.deepEqual(
  [ys[0] < ys[2], xs[0] < xs[1], xs[2] < xs[3], ys[1] < ys[3] || ys[1] === ys[0]],
  [true, true, true, true],
  'peeled options are TL,TR,BL,BR by crop coords',
)

const ocrPath = '.tmp-ja2023p2-ocr.txt'
if (fs.existsSync(ocrPath)) {
  const clean = sanitizeMathpixOcrText(fs.readFileSync(ocrPath, 'utf8'))
  const map = parsePaperSectionMap(clean)
  const items = stampSubjectsFromPaper(paperItemsFromMathpixOcr(clean, { sectionMap: map }), clean, map)
  const q = items.find((x) => x.subject === 'chemistry' && x.printedNumber === 1)
  assert.ok(q, 'finds Chem Q1 in OCR')
  const healed = healUploadQuestionCard(q, clean, map)
  const coords = (healed.options || []).map((o) => {
    const m = String(o).match(/top_left_y=(\d+).*top_left_x=(\d+)/)
    return m ? { y: +m[1], x: +m[2] } : null
  })
  assert.equal(coords.filter(Boolean).length, 4, 'four option crops')
  assert.ok(coords[0].y <= coords[2].y && coords[0].x < coords[1].x, 'A/B are top row L→R')
  assert.ok(coords[2].x < coords[3].x, 'C/D are bottom row L→R')
  assert.equal(orderFigureOptionsReadingOrder(healed.options), null, 'healed Chem Q1 already reading-ordered')

  const whole = String(
    clean.slice(clean.indexOf('molecular orbital diagram') - 20, clean.indexOf('molecular orbital diagram') + 1800),
  )
  const cut = cutPrintedSolutionTail(whole)
  const fromPeel = peelFigureMcqOptions(cut?.head || whole, cut?.tail || '')
  assert.ok(fromPeel?.options?.filter(Boolean).length >= 4, 'direct peel gets four panels')
}

// 2023 P1 Chem Q3: option text is "," / "and" debris; two wide plates still sit in the stem.
{
  const plateA = `\\includegraphics{${base}?height=303&width=1249&top_left_y=1402&top_left_x=369}`
  const plateB = `\\includegraphics{${base}?height=295&width=1392&top_left_y=1750&top_left_x=370}`
  const stem = `Consider the following reaction scheme and choose the correct option(s) for the major products Q, R and S.
$$\\text { Styrene }$$
<smiles>O=C(O)C(Cl)c1ccccc1</smiles>
<smiles>NC(=O)CCc1ccccc1</smiles>
${plateA}
${plateB}`
  const wide = peelWideStackedOptionPanels(stem, [',', ',', 'and', ''], '')
  assert.ok(wide, 'peels wide stacked option plates')
  assert.equal(wide.options.filter(Boolean).length, 4, 'four half-height option rows')
  assert.doesNotMatch(wide.text, /includegraphics|smiles/i, 'plates and SMILES leave the stem')
  for (const opt of wide.options) {
    const h = Number(String(opt).match(/height=(\d+)/i)?.[1] || 0)
    assert.ok(h > 160, 'split chem option rows keep vertical pad so rings are not shaved')
  }
  const tight = [
    `\\includegraphics{${base}?height=151&width=1249&top_left_y=1402&top_left_x=369}`,
    `\\includegraphics{${base}?height=152&width=1249&top_left_y=1553&top_left_x=369}`,
    `\\includegraphics{${base}?height=147&width=1392&top_left_y=1750&top_left_x=370}`,
    `\\includegraphics{${base}?height=148&width=1392&top_left_y=1897&top_left_x=370}`,
  ]
  const padded = padShortWideOptionFigureCrops(tight)
  assert.ok(padded, 'short wide option crops get vertical pad')
  for (const opt of padded) {
    const h = Number(String(opt).match(/height=(\d+)/i)?.[1] || 0)
    assert.ok(h >= 220, 'padded option crop is taller than the tight Mathpix half')
  }
  assert.equal(
    peelWideStackedOptionPanels(stem, ['A', 'B', 'C', 'D'], ''),
    null,
    'real options are left alone',
  )
}

console.log('test-peel-figure-mcq-reading-order: ok')
