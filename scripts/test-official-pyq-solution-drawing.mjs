/**
 * A solution drawing read as maths (2025 P2 Phys Q7 "Configuration II"): local quality and
 * Compare this solution must not say it matches, and the repair puts the page crop in its place.
 * Run: node scripts/test-official-pyq-solution-drawing.mjs
 */
import assert from 'node:assert/strict'

if (typeof globalThis.localStorage === 'undefined') {
  const store = new Map()
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
    get length() { return store.size },
    key: (i) => [...store.keys()][i] ?? null,
  }
}
if (typeof globalThis.sessionStorage === 'undefined') {
  globalThis.sessionStorage = globalThis.localStorage
}

const { addOfficialPyqPendingPaper, clearOfficialPyqPendingPapers, getOfficialPyqPendingPaper } = await import(
  '../src/utils/officialPyqPendingStore.js'
)
const { solutionDrawingAsText, solutionDrawingAsTextReason, solutionWithDrawingCrop } = await import(
  '../src/utils/solutionDrawingAsText.js'
)
const { compareOfficialPyqCardSolution, compareSolutionTexts } = await import('../src/utils/solutionCompareLocal.js')
const { repairSolutionDrawingAsText } = await import('../src/utils/officialPyqSolutionDrawingCrop.js')
const { officialPyqCardDamageReason } = await import('../src/utils/officialPyqLocalQuality.js')

let failed = 0
async function test(name, fn) {
  try {
    await fn()
    console.log(`ok - ${name}`)
  } catch (err) {
    failed += 1
    console.error(`FAIL - ${name}\n${err?.stack || err}`)
  }
}

const CONFIG_I =
  'https://cdn.mathpix.com/cropped/0866d698-447c-442d-9f07-b7a61704f80c-19.jpg?height=353&width=488&top_left_y=254&top_left_x=391'
const CONFIG_II_CROP =
  '/api/official-pyq/original/crops/opyq-q7-p19-a0611d779d723573.png?page=19&x0=0.5200&y0=0.0825&x1=0.7679&y1=0.2503'
const TEXT_DRAWING = [
  '$$\\begin{gathered}',
  '+\\frac{\\sigma_{0}}{2}-\\sigma_{0}+\\sigma_{0}-\\sigma_{0}+\\sigma_{0} \\frac{-\\sigma_{0}}{2} \\\\',
  '\\left|\\underset{\\mathrm{E}_{1}^{\\prime}}{1}\\right| \\stackrel{2}{\\mathrm{E}_{2}^{\\prime}}\\left|\\underset{\\mathrm{E}_{3}^{\\prime}}{3}\\right| \\stackrel{4}{\\mathrm{E}_{4}^{\\prime}} \\\\',
  '\\text { Configuration II }',
  '\\end{gathered}$$',
].join('\n')
const WORKING = [
  'In region -3 of configuration -II',
  '$\\mathrm{E}_{3}^{\\prime}=\\frac{\\sigma_{0} / 2}{2 \\varepsilon_{0}}+\\frac{\\sigma_{0} / 2}{2 \\varepsilon_{0}}=\\frac{\\sigma_{0}}{2 \\varepsilon_{0}}$',
  '$\\mathrm{V}_{\\mathrm{A}}^{\\prime}-\\mathrm{V}_{\\mathrm{F}}^{\\prime}=\\frac{\\sigma_{0}}{2 \\varepsilon_{0}} \\mathrm{~d}=\\frac{1}{2}$ Volts',
].join('\n')
const HEAD = [
  'In region -4 of configuration-I',
  '$$\\overrightarrow{\\mathrm{E}}_{4}=\\frac{\\sigma_{0}}{2 \\varepsilon_{0}}-\\frac{\\sigma_{0}}{2 \\varepsilon_{0}}+\\frac{\\sigma_{0}}{2 \\varepsilon_{0}}-\\frac{\\sigma_{0}}{2 \\varepsilon_{0}}=0$$',
  '',
  `\\includegraphics{${CONFIG_I}}`,
].join('\n')
const BROKEN = `${HEAD}\n${TEXT_DRAWING}\n${WORKING}`
const FIXED = `${HEAD}\n\\includegraphics{${CONFIG_II_CROP}}\n${WORKING}`

await test('the Configuration II block is found, with the Configuration I picture before it', () => {
  const hit = solutionDrawingAsText(BROKEN)
  assert.ok(hit)
  assert.equal(hit.caption, 'Configuration II')
  assert.equal(hit.siblingUrl, CONFIG_I)
  assert.match(solutionDrawingAsTextReason(BROKEN), /Configuration II.*broken text/)
})

await test('real working is never taken for a drawing', () => {
  assert.equal(solutionDrawingAsText(FIXED), null)
  assert.equal(solutionDrawingAsText(WORKING), null)
  const sum = '$$E=\\sigma_{0}+\\sigma_{0}-\\sigma_{0}+\\sigma_{0}-\\sigma_{0}=0$$'
  assert.equal(solutionDrawingAsText(sum), null, 'sign-joined terms with = are working')
  const captioned = '$$\\begin{gathered}F=q E \\\\ \\text { Figure 1 }\\end{gathered}$$'
  assert.equal(solutionDrawingAsText(captioned), null, 'a caption beside real maths is not a drawing')
})

await test('the page crop replaces the broken block right after the sibling picture', () => {
  const next = solutionWithDrawingCrop(BROKEN, CONFIG_II_CROP)
  assert.equal(next, FIXED)
  assert.equal(solutionWithDrawingCrop(FIXED, CONFIG_II_CROP), '')
})

await test('word compare does not say "matches" while a drawing is text or missing', () => {
  assert.equal(compareSolutionTexts(BROKEN, BROKEN).verdict, 'differs')
  const noPicture = `${HEAD.replace(/\\includegraphics\{[^}]+\}/, '')}\n${WORKING}`
  const gap = compareSolutionTexts(noPicture, FIXED)
  assert.equal(gap.verdict, 'differs')
  assert.match(gap.detail, /2 pictures; the card shows 0/)
  assert.equal(compareSolutionTexts(FIXED, FIXED).verdict, 'matches')
})

clearOfficialPyqPendingPapers()
const paper = addOfficialPyqPendingPaper({
  exam: 'jee-advanced',
  year: 2025,
  session: 'Paper 2',
  sourceLabel: 'test',
  questions: [
    {
      id: 'q7',
      pyqSlot: 23,
      printedNumber: 7,
      questionNumber: 23,
      subject: 'physics',
      questionType: 'multiple_correct',
      text: 'Six infinitely large and thin non-conducting sheets are fixed in configurations I and II. Which statements are correct?',
      options: ['Region 4 of I has zero field.', 'Region 3 of II has field $\\sigma_{0}/\\varepsilon_{0}$.', 'I: 5 V.', 'II: zero.'],
      correctIndices: [0],
      answerSource: 'institute',
      answerInstitute: 'A',
      solution: BROKEN,
      solutionSource: 'institute',
      solutionInstitute: BROKEN,
      adminEdited: true,
      adminEditedAt: 1,
      editSource: 'auto_compare',
    },
  ],
})
const paperId = paper.id

await test('local quality names the drawing read as text', () => {
  assert.match(officialPyqCardDamageReason(getOfficialPyqPendingPaper(paperId), 0), /Configuration II.*broken text/)
})

await test('Compare this solution flags the lost drawing on an institute solution', () => {
  const out = compareOfficialPyqCardSolution(paperId, 0)
  assert.equal(out.ok, true)
  assert.equal(out.result.verdict, 'differs')
  assert.equal(out.result.drawingMissing, true)
  assert.match(out.result.detail, /Configuration II/)
})

await test('repair crops beside the sibling picture and keeps the institute source', async () => {
  const asked = []
  const fix = await repairSolutionDrawingAsText(paperId, 0, {
    crop: async (id, sibling) => {
      asked.push([id, sibling])
      return { ok: true, url: CONFIG_II_CROP, page: 19 }
    },
  })
  assert.equal(fix.ok, true)
  assert.deepEqual(asked, [[paperId, CONFIG_I]])
  const card = getOfficialPyqPendingPaper(paperId).questions[0]
  assert.equal(card.solution, FIXED)
  assert.equal(card.solutionInstitute, FIXED)
  assert.equal(card.solutionSource, 'institute')
  assert.equal(card.editSource, 'auto_solution_figure_crop')
  assert.doesNotMatch(officialPyqCardDamageReason(getOfficialPyqPendingPaper(paperId), 0), /broken text/)
  assert.equal(compareOfficialPyqCardSolution(paperId, 0).result.verdict, 'matches')
})

await test('no sibling picture: the repair reports it and changes nothing', async () => {
  const again = await repairSolutionDrawingAsText(paperId, 0, { crop: async () => assert.fail('no crop expected') })
  assert.equal(again.reason, 'not_needed')
})

if (failed) {
  console.error(`\n${failed} solution drawing test(s) failed`)
  process.exit(1)
}
console.log('\nAll solution drawing tests passed')
