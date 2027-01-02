/**
 * JEE Advanced 2025 P2 (FIITJEE booklet) errors Auto-fix used to leave behind:
 *   "Ans. 1.67 (Range 1.65 to 1.70)" and "Ans. 1.6" read as option A (Phys Q9, Q12, Q16);
 *   "Close answer is B" read as no answer (Phys Q4);
 *   a reaction scheme above text choices P/Q/R/S flagged as figure options (Chem Q3);
 *   a lone "(D)" left at the end of the stem (Chem Q4).
 */
import assert from 'node:assert/strict'

if (typeof globalThis.localStorage === 'undefined') {
  const store = new Map()
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
    get length() {
      return store.size
    },
    key: (i) => [...store.keys()][i] ?? null,
  }
}
if (typeof globalThis.sessionStorage === 'undefined') {
  globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {}, clear() {} }
}
if (typeof globalThis.window === 'undefined') globalThis.window = globalThis

const { detectAnswerFromPaper } = await import('../src/utils/answerProvenance.js')
const { normalizeInstituteAnswer } = await import('../src/utils/instituteSolutionsParse.js')
const { instituteBookletMismatchReason, repairOfficialPyqUntilQuality } = await import('../src/utils/officialPyqLocalQuality.js')

let failed = 0
function test(name, fn) {
  try {
    fn()
    console.log(`ok - ${name}`)
  } catch (err) {
    failed += 1
    console.error(`FAIL - ${name}\n${err?.stack || err}`)
  }
}

const fig = (n) => `\\includegraphics{https://cdn.mathpix.com/cropped/abc-27.jpg?height=130&width=800&top_left_y=${n}&top_left_x=380}`
const OCR = 'x'.repeat(200)

test('a decimal or ranged printed key is a number, never option A', () => {
  const band = detectAnswerFromPaper('Ans. 1.67 (Range 1.65 to 1.70)\nSol. In case of shell')
  assert.equal(band.correctIndex, undefined)
  assert.equal(band.correctNumerical, 1.675)
  assert.equal(band.numericalTolerance, 0.025)
  const same = detectAnswerFromPaper('Ans. 2.33 (Range 2.33 to 2.33)')
  assert.equal(same.correctIndex, undefined)
  assert.equal(same.correctNumerical, 2.33)
  assert.equal(detectAnswerFromPaper('Ans. 32.01 (Range 32 to 32.02)').correctNumerical, 32.01)
  const plain = detectAnswerFromPaper('Ans. 1.6\nSol. x')
  assert.equal(plain.correctIndex, undefined)
  assert.equal(plain.correctNumerical, 1.6)
})

test('letter keys read as before', () => {
  assert.equal(detectAnswerFromPaper('Ans. B').correctIndex, 1)
  assert.deepEqual(detectAnswerFromPaper('Ans. A, C').correctIndices, [0, 2])
  assert.equal(detectAnswerFromPaper('Answer: 6').correctInteger, 6)
})

test('the booklet reader takes "(Range a to b)" and "Close answer is B"', () => {
  assert.equal(normalizeInstituteAnswer('1.67 (Range 1.65 to 1.70)'), '[1.65 to 1.70]')
  assert.equal(normalizeInstituteAnswer('2.33 (Range 2.33 to 2.33)'), '2.33')
  assert.equal(normalizeInstituteAnswer('25.6 (25.60 to 25.60)'), '25.6')
  assert.equal(normalizeInstituteAnswer('Close answer is B'), 'B')
})

test('a reaction scheme above text choices P, Q, R, S is not flagged as figure options', () => {
  const q = {
    questionType: 'single_correct',
    text: `Monocyclic compounds P, Q, R and S are the major products formed in the reaction sequences given below.\n${fig(1)}\n${fig(2)}\n${fig(3)}\n(ii) $\\mathrm{CH}_{3} \\mathrm{MgBr}$ (2 equiv.)\n${fig(4)}\nThe product having the highest number of unsaturated carbon atom(s) is`,
    options: ['P', 'Q', 'R', 'S'],
  }
  assert.doesNotMatch(instituteBookletMismatchReason(q, OCR), /figure options are still in the question/)
})

test('four drawings under the ask with empty option boxes are still flagged', () => {
  const q = {
    questionType: 'single_correct',
    text: `The correct reaction sequence that would produce a dicarboxylic acid as the major product is\n${fig(1)}\n${fig(2)}\n${fig(3)}\n${fig(4)}`,
    options: ['', '', '', ''],
  }
  assert.match(instituteBookletMismatchReason(q, OCR), /figure options are still in the question/)
})

test('a lone "(D)" at the end of the stem goes when all four option boxes are filled', () => {
  const card = {
    questionNumber: 4,
    printedNumber: 4,
    pyqSlot: 4,
    subject: 'chemistry',
    questionType: 'single_correct',
    text: 'The correct reaction/reaction sequence that would produce a dicarboxylic acid as the major product is\n\n(D)',
    options: [fig(1), fig(2), fig(3), fig(4)].map((f) => f.replace('\\includegraphics{', '![](').replace(/\}$/, ')')),
  }
  const out = repairOfficialPyqUntilQuality({ id: 'opyq-test-d', status: 'pending_review', questions: [card], preparedText: '' })
  assert.equal(out.paper.questions[0].text, 'The correct reaction/reaction sequence that would produce a dicarboxylic acid as the major product is')
})

if (failed) {
  console.error(`\n${failed} 2025 P2 key test(s) failed`)
  process.exit(1)
}
console.log('\nall 2025 P2 key tests passed')
