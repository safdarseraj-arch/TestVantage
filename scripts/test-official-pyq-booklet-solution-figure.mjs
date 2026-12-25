/**
 * JEE Advanced 2024 P1 Phys Q4 (institute booklet): the printed drawing sits between
 * "Ans. C" and "Sol." and opens the working. The stored-OCR clean-up read it as the stem's
 * drawing copied into the solution and dropped it, so every Quality repair flagged
 * "The solution lost a printed drawing". A drawing above the answer line still leaves.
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
if (typeof globalThis.sessionStorage === 'undefined') globalThis.sessionStorage = globalThis.localStorage

const { healCardSolutionFigures } = await import('../src/utils/extendTruncatedStem.js')
const { applyStoredOcrCardFixes } = await import('../src/utils/uploadQualityGuards.js')
const { readInstituteSolutions } = await import('../src/utils/instituteSolutionsParse.js')
const { instituteBookletMismatchReason } = await import('../src/utils/officialPyqLocalQuality.js')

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

const SOL_FIG = 'https://cdn.mathpix.com/cropped/4c8dc289-dec8-45aa-ac80-b51ab381103b-14.jpg?height=110&width=570&top_left_y=1574&top_left_x=1120'
const Q3_FIG = 'https://cdn.mathpix.com/cropped/4c8dc289-dec8-45aa-ac80-b51ab381103b-14.jpg?height=463&width=559&top_left_y=730&top_left_x=1306'
const STEM_FIG = 'https://cdn.mathpix.com/cropped/4c8dc289-dec8-45aa-ac80-b51ab381103b-15.jpg?height=300&width=400&top_left_y=200&top_left_x=900'

const WORKING = [
  String.raw`$\mathrm{a}=-\frac{20 \mathrm{x}-10}{5}=-4\left(\mathrm{x}-\frac{1}{2}\right)$`,
  String.raw`So, $\mathrm{x}=\frac{1}{2}+\frac{1}{2} \cos (2 \mathrm{t}) \mathrm{m}$`,
  String.raw`So, momentum $\mathrm{P}=-5 \mathrm{~kg}-\mathrm{m} / \mathrm{s}$`,
].join('\n')

const Q4_STEM = String.raw`A block of mass 5 kg moves along the x-direction subject to the force $\mathrm{F}=(-20 \mathrm{x}+10) \mathrm{N}$, with the value of x in metre. At time $\mathrm{t}=0 \mathrm{~s}$, it is at rest at position $\mathrm{x}=1 \mathrm{~m}$. The position and momentum of the block at $\mathrm{t}=(\pi / 4)$ s are`

const OCR = [
  'PART-I : PHYSICS',
  '',
  String.raw`*Q. 3 A bead of charge q moves on a ring of radius R. The angular frequency of small oscillations is given by`,
  '(A) $q^{2}$',
  '(B) $q^{3}$',
  '(C) $q^{4}$',
  '(D) $q^{5}$',
  '',
  'Ans. B',
  String.raw`Sol. So, $\mathrm{a}_{\mathrm{t}}=$ tangential acceleration of the bead on the ring`,
  `![](${Q3_FIG})`,
  String.raw`So, $\omega^{2}=\frac{\mathrm{q}^{2}}{32 \pi \varepsilon_{0} \mathrm{mR}^{3}}$`,
  `*Q. 4 ${Q4_STEM}`,
  '(A) - 0.5 m, 5 kg m/s',
  '(B) 0.5 m, 0 kg m/s',
  '(C) 0.5 m, -5 kg m/s',
  '(D) - 1 m, 5 kg m/s',
  '',
  'Ans. C',
  `![](${SOL_FIG})`,
  '',
  `Sol. ${WORKING}`,
  '',
  '*Q. 5 A wire loop carries a current and is placed in a magnetic field with its plane along the field.',
  `![](${STEM_FIG})`,
  '(A) 1 N',
  '(B) 2 N',
  '(C) 3 N',
  '(D) 4 N',
  '',
  'Ans. A',
  'Sol. The torque is the magnetic moment times the field, and the force on the loop is zero.',
  '',
  '\\section*{SECTION 2 (Maximum Marks: 12)}',
].join('\n')

const q4 = {
  printedNumber: 4,
  questionNumber: 4,
  subject: 'physics',
  questionType: 'single_correct',
  text: Q4_STEM,
  options: ['- 0.5 m, 5 kg m/s', '0.5 m, 0 kg m/s', '0.5 m, -5 kg m/s', '- 1 m, 5 kg m/s'],
  correctIndex: 2,
  solution: `\\includegraphics{${SOL_FIG}}\n\n${WORKING}`,
  solutionSource: 'institute',
}

await test('booklet reads the drawing between "Ans." and "Sol." as part of the working', () => {
  const entry = readInstituteSolutions(OCR)?.entries?.get('physics:4')
  assert.ok(entry, 'physics:4 entry')
  assert.match(String(entry.solution), /b51ab381103b-14\.jpg\?height=110/)
})

await test('solution figure heal keeps the drawing printed after the answer line', () => {
  const healed = healCardSolutionFigures(q4, OCR)
  assert.match(String(healed.solution), /b51ab381103b-14\.jpg\?height=110/)
})

await test('stored-OCR card fixes keep the solution drawing', () => {
  const fixed = applyStoredOcrCardFixes(structuredClone(q4), OCR)
  assert.match(String(fixed.solution ?? q4.solution), /b51ab381103b-14\.jpg\?height=110/)
})

await test('a stem drawing above the answer line copied into the solution still leaves', () => {
  const q5 = {
    printedNumber: 5,
    questionNumber: 5,
    subject: 'physics',
    questionType: 'single_correct',
    text: `A wire loop carries a current and is placed in a magnetic field with its plane along the field.\n\\includegraphics{${STEM_FIG}}`,
    options: ['1 N', '2 N', '3 N', '4 N'],
    correctIndex: 0,
    solution: `\\includegraphics{${STEM_FIG}}\n\nThe torque is the magnetic moment times the field, and the force on the loop is zero.`,
    solutionSource: 'institute',
  }
  const healed = healCardSolutionFigures(q5, OCR)
  assert.doesNotMatch(String(healed.solution), /b51ab381103b-15\.jpg/)
})

await test('2023 P1 Chem Q3: one box on the original page may hold every drawing the scan split', () => {
  const filler = Array.from({ length: 20 }, (_, i) =>
    [`*Q. ${i + 6} A ball is thrown upward with speed ${i + 2} m/s; find the height reached.`, '(A) 1 m', '(B) 2 m', '(C) 3 m', '(D) 4 m', '', 'Ans. A', 'Sol. Use energy conservation for the ball.', ''].join('\n'),
  ).join('\n')
  const ocr = OCR.replace(`Sol. ${WORKING}`, `Sol. ${WORKING}\n![](${Q3_FIG})`).replace('\\section*{SECTION 2', `${filler}\n\\section*{SECTION 2`)
  const lost = { ...q4, solution: `\\includegraphics{${SOL_FIG}}\n\n${WORKING}` }
  assert.match(instituteBookletMismatchReason(lost, ocr), /lost a printed drawing/)
  const boxed = { ...q4, solution: '\\includegraphics{/api/official-pyq/original/crops/opyq-1-p14-0123456789abcdef.png?page=14&x0=0.1&y0=0.5&x1=0.9&y1=0.8}' }
  assert.doesNotMatch(instituteBookletMismatchReason(boxed, ocr), /lost a printed drawing/)
})

await test('2023 P2 Chem Q11: a next question glued into the Sol. ("Q. 1250 mL") does not lend its drawing', () => {
  const filler = Array.from({ length: 20 }, (_, i) =>
    [`*Q. ${i + 6} A ball is thrown upward with speed ${i + 2} m/s; find the height reached.`, '(A) 1 m', '(B) 2 m', '(C) 3 m', '(D) 4 m', '', 'Ans. A', 'Sol. Use energy conservation for the ball.', ''].join('\n'),
  ).join('\n')
  const glued = `Sol. ${WORKING}\nQ. 1250 mL of 0.2 molal urea solution is mixed with 250 mL of a urea solution.\nSol. 682\n![](${Q3_FIG})`
  const ocr = OCR.replace(`Sol. ${WORKING}`, glued).replace('\\section*{SECTION 2', `${filler}\n\\section*{SECTION 2`)
  const entry = readInstituteSolutions(ocr)?.entries?.get('physics:4')
  assert.match(String(entry?.solution), /Sol\. 682/)
  assert.doesNotMatch(instituteBookletMismatchReason(q4, ocr), /lost a printed drawing|not the one printed/)
})

if (failed) {
  console.error(`\n${failed} booklet solution figure test(s) failed`)
  process.exit(1)
}
console.log('\nAll booklet solution figure tests passed.')
