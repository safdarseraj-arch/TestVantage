/**
 * JEE Advanced 2025 P1 / P2 (FIITJEE booklets) answer keys the upload saved wrongly:
 *   "Ans. -2" saved as 2 (P2 Maths Q12, Q13) and "Ans. –7.1" (en dash) saved as 7.1 (P1 Chem Q10);
 *   "Ans. D" on a one-or-more-correct card saved as correctIndex (P1 Phys Q6, Chem Q7), which scoring ignores;
 *   "Ans. D or C, D" saved as D only (P2 Chem Q5).
 * Quality check must flag such saved cards and Auto-fix must put the booklet key back.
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

const { detectAnswerFromPaper, readPrintedAnswerAndSolution } = await import('../src/utils/answerProvenance.js')
const { normalizeInstituteAnswer, readInstituteSolutions } = await import('../src/utils/instituteSolutionsParse.js')
const { endKeyAnswerFields } = await import('../src/utils/printedEndSolutions.js')
const { withFactType } = await import('../src/utils/matrixGridPyq.js')
const { localOfficialPyqQualityCheck, repairOfficialPyqUntilQuality } = await import('../src/utils/officialPyqLocalQuality.js')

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

const mcq = (n, ask, key) =>
  [
    `*Q.${n} ${ask}`,
    '(A) the first statement about the system',
    '(B) the second statement about the system',
    '(C) the third statement about the system',
    '(D) the fourth statement about the system',
    `Ans. ${key}`,
    `Sol. The working for question ${n} compares each statement with the given data.`,
    '',
  ].join('\n')
const num = (n, ask, key) =>
  [`*Q.${n} ${ask}`, `\\item[] Ans. ${key}`, `Sol. The working for question ${n} gives the value directly.`, ''].join('\n')

const BOOKLET = [
  'FIITJEE SOLUTIONS TO JEE (ADVANCED) - 2025',
  'PART I: PHYSICS',
  ...[1, 2, 3, 4, 5].map((n) => mcq(n, `Physics question ${n} asks which statement about the circuit is correct.`, 'B')),
  mcq(6, 'Length, breadth and thickness of a strip are measured. Which option(s) give the volume with correct significant figures?', 'D'),
  ...[7, 8].map((n) => num(n, `Physics question ${n} asks for the value of the current in ampere.`, '4')),
  'PART II: CHEMISTRY',
  ...[1, 2, 3, 4].map((n) => mcq(n, `Chemistry question ${n} asks which statement about the compound is correct.`, 'A')),
  mcq(5, 'The correct statement(s) about intermolecular interactions is(are)', 'D or C, D'),
  mcq(6, 'Chemistry question 6 asks which statement about the compound is correct.', 'C'),
  mcq(7, 'The correct statement(s) about the given reaction sequence is(are)', 'B'),
  ...[8, 9].map((n) => num(n, `Chemistry question ${n} asks for the number of isomers.`, '3')),
  [
    '*Q.10 The ratio of the coefficient of Vm squared to the coefficient of Vm for the van der Waals gas is',
    'Ans.',
    '\u20137.1',
    'Sol. Expanding the van der Waals equation as a cubic gives the ratio directly.',
    '',
  ].join('\n'),
  'PART III: MATHEMATICS',
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((n) => num(n, `Mathematics question ${n} asks for the value of the limit.`, '5')),
  num(12, 'Let f be the function defined in the question. Then the value of f(0) is', '-2'),
  num(13, 'Let g be the function defined in the question. Then the value of g(1) is', '-2'),
].join('\n')

test('a minus sign right before the number is kept (hyphen, en dash, unicode minus)', () => {
  assert.equal(normalizeInstituteAnswer('-2'), '-2')
  assert.equal(normalizeInstituteAnswer('\u20137.1'), '-7.1')
  assert.equal(normalizeInstituteAnswer('\u2212 4'), '-4')
  assert.equal(normalizeInstituteAnswer('Sol. \u20133'), '-3')
  assert.equal(normalizeInstituteAnswer('1.65 \u2013 1.70'), '[1.65 to 1.70]')
  assert.equal(normalizeInstituteAnswer('25.6 (25.60 to 25.60)'), '25.6')
})

test('letter keys joined by "or" keep both option sets', () => {
  assert.equal(normalizeInstituteAnswer('D or C, D'), 'D OR C, D')
  assert.equal(normalizeInstituteAnswer('A, C'), 'A, C')
  assert.deepEqual(endKeyAnswerFields('D OR C, D', { questionType: 'multiple_correct' }), {
    correctIndices: [3],
    correctIndicesAlternatives: [[2, 3]],
  })
  assert.deepEqual(endKeyAnswerFields('D', { questionType: 'multiple_correct' }), { correctIndices: [3] })
  assert.deepEqual(endKeyAnswerFields('-2', { questionType: 'numerical' }), { correctNumerical: -2 })
})

test('the booklet reader keeps the signs and the "or" key', () => {
  const read = readInstituteSolutions(BOOKLET, { institute: 'FIITJEE' })
  assert.equal(read.entries.get('mathematics:12')?.answer, '-2')
  assert.equal(read.entries.get('mathematics:13')?.answer, '-2')
  assert.equal(read.entries.get('chemistry:10')?.answer, '-7.1')
  assert.equal(read.entries.get('chemistry:5')?.answer, 'D OR C, D')
  assert.equal(read.entries.get('physics:6')?.answer, 'D')
})

test('the paper key reader keeps the sign and never takes only the first letter of an "or" key', () => {
  assert.equal(detectAnswerFromPaper('Ans. -2').correctNumerical, -2)
  assert.equal(detectAnswerFromPaper('Ans. -2').correctIndex, undefined)
  assert.equal(detectAnswerFromPaper('\\item[] Ans. -2').correctInteger, -2)
  assert.equal(detectAnswerFromPaper('Ans. \u20137.1').correctNumerical, -7.1)
  assert.equal(detectAnswerFromPaper('Ans - 2').correctInteger, 2)
  const both = readPrintedAnswerAndSolution('Ans. D or C, D\nSol. (A) Ion - Ion').answer
  assert.deepEqual(both.correctIndices, [3])
  assert.deepEqual(both.correctIndicesAlternatives, [[2, 3]])
  assert.equal(both.correctIndex, undefined)
  assert.equal(detectAnswerFromPaper('Ans. D').correctIndex, 3)
})

test('stamping a one-or-more-correct type moves a single key into correctIndices', () => {
  const out = withFactType({ questionType: 'single_correct', correctIndex: 3 }, 'multiple_correct')
  assert.equal(out.questionType, 'multiple_correct')
  assert.deepEqual(out.correctIndices, [3])
  assert.equal('correctIndex' in out, false)
  assert.equal(withFactType({ questionType: 'single_correct', correctIndex: 1 }, 'single_correct').correctIndex, 1)
})

const OPTS = ['the first statement about the system', 'the second statement about the system', 'the third statement about the system', 'the fourth statement about the system']
const card = (slot, subject, printedNumber, fields) => ({
  id: `opyq-test-signs-q${slot}`,
  pyqSlot: slot,
  questionNumber: slot,
  printedNumber,
  subject,
  subjectSource: 'institute_ocr',
  typeSource: 'institute_ocr',
  officialPyq: true,
  bankSource: 'official_pyq',
  answerSource: 'institute',
  solutionSource: 'institute',
  ...fields,
})
const savedCards = () => [
  card(1, 'physics', 6, {
    questionType: 'multiple_correct',
    text: 'Length, breadth and thickness of a strip are measured. Which option(s) give the volume with correct significant figures?',
    options: OPTS,
    correctIndex: 3,
    answerInstitute: 'D',
    solution: 'The working for question 6 compares each statement with the given data.',
  }),
  card(2, 'chemistry', 5, {
    questionType: 'multiple_correct',
    text: 'The correct statement(s) about intermolecular interactions is(are)',
    options: OPTS,
    correctIndices: [3],
    answerInstitute: 'FIITJEE',
    solution: 'The working for question 5 compares each statement with the given data.',
  }),
  card(3, 'mathematics', 12, {
    questionType: 'numerical',
    text: 'Let f be the function defined in the question. Then the value of f(0) is',
    options: [],
    correctNumerical: 2,
    answerInstitute: '2',
    solution: 'The working for question 12 gives the value directly.',
  }),
  card(4, 'chemistry', 10, {
    questionType: 'numerical',
    text: 'The ratio of the coefficient of Vm squared to the coefficient of Vm for the van der Waals gas is',
    options: [],
    correctNumerical: 7.1,
    answerInstitute: '7.1',
    solution: 'Expanding the van der Waals equation as a cubic gives the ratio directly.',
  }),
]

test('the quality check flags a lost sign, a single key on a multiple-correct card and a missing "or" set', () => {
  const paper = { id: 'opyq-test-signs', status: 'pending_review', questions: savedCards(), preparedText: BOOKLET }
  const result = localOfficialPyqQualityCheck(paper)
  for (const n of [1, 2, 3, 4]) assert.ok(result.failedGoTo.includes(n), `Q ${n} should fail: ${JSON.stringify(result.failedGoTo)}`)
  const text = result.lines.join('\n')
  assert.match(text, /saves its key as a single answer/)
  assert.match(text, /lost the sign the booklet prints/)
  assert.match(text, /The booklet accepts D OR C, D/)
})

test('Auto-fix puts the booklet keys back', () => {
  const out = repairOfficialPyqUntilQuality({ id: 'opyq-test-signs-fix', status: 'pending_review', questions: savedCards(), preparedText: BOOKLET })
  const [phys6, chem5, maths12, chem10] = out.paper.questions
  assert.deepEqual(phys6.correctIndices, [3])
  assert.equal(phys6.correctIndex, undefined)
  assert.deepEqual(chem5.correctIndices, [3])
  assert.deepEqual(chem5.correctIndicesAlternatives, [[2, 3]])
  assert.equal(chem5.answerInstitute, 'FIITJEE')
  assert.equal(maths12.correctNumerical, -2)
  assert.equal(maths12.answerInstitute, '-2')
  assert.equal(chem10.correctNumerical, -7.1)
})

if (failed) {
  console.error(`\n${failed} 2025 answer-sign test(s) failed`)
  process.exit(1)
}
console.log('\nall 2025 answer-sign tests passed')
