/**
 * JEE Advanced 2025 P1 Phys Q3 (FIITJEE booklet): the scan lost the (A)/(B) labels of the figure
 * options, so its first kept label is \item[(C)] and the (A)/(B) graphs sit right after the stem.
 * The card already holds page crops for all four options; repair must not paste the (A)/(B)
 * graphs back into the stem as unlabeled pictures.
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

const { repairOfficialPyqUntilQuality } = await import('../src/utils/officialPyqLocalQuality.js')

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

const CDN = 'https://cdn.mathpix.com/cropped/9fe788bc-test-14.jpg'
const STEM_FIG = `![](${CDN}?height=432&width=382&top_left_y=1696&top_left_x=1467)`
const GRAPH_A = `![](${CDN}?height=218&width=640&top_left_y=2136&top_left_x=465)`
const GRAPH_B = `![](${CDN}?height=217&width=467&top_left_y=2136&top_left_x=1232)`
const crop = (tag, page) =>
  `\\includegraphics{/api/official-pyq/original/crops/opyq-test-figopts-p${page}-${tag}.png?page=${page}&x0=0.2&y0=0.7&x1=0.5&y1=0.8}`

const mcq = (n, ask) =>
  [
    `*Q.${n} ${ask}`,
    '(A) the first statement about the system',
    '(B) the second statement about the system',
    '(C) the third statement about the system',
    '(D) the fourth statement about the system',
    'Ans. B',
    `Sol. The working for question ${n} compares each statement with the given data.`,
    '',
  ].join('\n')

const STEM =
  'A conducting square loop initially lies in the XZ plane with its lower edge hinged along the X-axis. ' +
  'At time t = 0 the loop starts rotating with constant angular speed about the X axis. Which of the following ' +
  'plots correctly represents the induced e.m.f. (V) in the loop as a function of time:'

const BOOKLET = [
  'FIITJEE SOLUTIONS TO JEE (ADVANCED) - 2025',
  'PART I: PHYSICS',
  ...[1, 2].map((n) => mcq(n, `Physics question ${n} asks which statement about the circuit is correct.`)),
  '\\begin{itemize}',
  `\\item[Q.] 3 A conducting square loop initially lies in the XZ plane with its lower`,
  STEM_FIG,
  STEM.replace('A conducting square loop initially lies in the XZ plane with its lower ', ''),
  GRAPH_A,
  GRAPH_B,
  '\\end{itemize}',
  '\\begin{itemize}',
  '\\item[(C)]',
  `![](https://cdn.mathpix.com/cropped/9fe788bc-test-15.jpg?height=220&width=475&top_left_y=250&top_left_x=462)`,
  `![](https://cdn.mathpix.com/cropped/9fe788bc-test-15.jpg?height=223&width=627&top_left_y=250&top_left_x=1230)`,
  '\\end{itemize}',
  '',
  'Ans. A',
  'Sol. The flux through the loop is B a squared sin 2 omega t over two, so the e.m.f. follows cos 2 omega t.',
  '',
  ...[4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22].map((n) =>
    mcq(n, `Physics question ${n} asks which statement about the circuit is correct.`),
  ),
].join('\n')

const card = (slot, printedNumber, fields) => ({
  id: `opyq-test-figopts-q${slot}`,
  pyqSlot: slot,
  questionNumber: slot,
  printedNumber,
  subject: 'physics',
  subjectSource: 'institute_ocr',
  typeSource: 'institute_ocr',
  officialPyq: true,
  bankSource: 'official_pyq',
  answerSource: 'institute',
  solutionSource: 'institute',
  questionType: 'single_correct',
  ...fields,
})

const savedCard = () =>
  card(3, 3, {
    text: `${STEM}\n${crop('stem', 14)}`,
    options: [crop('a', 14), crop('b', 14), crop('c', 15), crop('d', 15)],
    correctIndex: 0,
    answerInstitute: 'A',
    solution: 'The flux through the loop is B a squared sin 2 omega t over two, so the e.m.f. follows cos 2 omega t.',
  })

test('repair keeps the (A)/(B) option graphs out of a stem whose options are page crops', () => {
  const out = repairOfficialPyqUntilQuality({
    id: 'opyq-test-figopts',
    status: 'pending_review',
    questions: [savedCard()],
    preparedText: BOOKLET,
  })
  const q = out.paper.questions[0]
  assert.ok(!q.text.includes(GRAPH_A), `graph (A) came back into the stem:\n${q.text}`)
  assert.ok(!q.text.includes(GRAPH_B), `graph (B) came back into the stem:\n${q.text}`)
  assert.ok(q.text.includes('/original/crops/opyq-test-figopts-p14-stem.png'), 'the stem crop stays')
  assert.equal(q.options.length, 4)
})

test('a stem picture still comes back when options carry no pictures', () => {
  const plain = card(3, 3, {
    text: STEM,
    options: ['first plot', 'second plot', 'third plot', 'fourth plot'],
    correctIndex: 0,
    answerInstitute: 'A',
  })
  const out = repairOfficialPyqUntilQuality({
    id: 'opyq-test-figopts-plain',
    status: 'pending_review',
    questions: [plain],
    preparedText: BOOKLET,
  })
  assert.ok(out.paper.questions[0].text.includes(STEM_FIG), out.paper.questions[0].text)
})

if (failed) {
  console.error(`\n${failed} 2025 P1 figure-option test(s) failed`)
  process.exit(1)
}
console.log('\nall 2025 P1 figure-option tests passed')
