/**
 * Attaching the original PDF must make Auto-fix self-sufficient (JEE Advanced 2025 P2):
 *   tries made before the original was on file no longer block the flagged cards;
 *   the Compare panel runs Auto-fix after an attach even with "Auto-fix new alerts" off;
 *   a figure Compare cut from the page replaces a figure the scan wrote as math (Phys Q7);
 *   the printed key Compare read goes on a key-missing card (Chem Q3);
 *   the backend asks Gemini once more for boxes when it reports a missing figure without one.
 * The compare call is stubbed.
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

const { addOfficialPyqPendingPaper, clearOfficialPyqPendingPapers, getOfficialPyqPendingPaper, updateOfficialPyqPendingPaper } =
  await import('../src/utils/officialPyqPendingStore.js')
const { autoFixFlaggedOfficialPyqCards, officialPyqAutoFixTodo } = await import('../src/utils/officialPyqAutoFix.js')
const { noteOfficialPyqOriginalAttached, officialPyqOriginalAwaitsAutoFix } = await import(
  '../src/utils/officialPyqOriginalCompare.js'
)
const { readFileSync } = await import('node:fs')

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

const SHEETS =
  'Six infinitely large and thin non-conducting sheets are fixed in configurations I and II. As shown in the figure, the sheets carry uniform surface charge densities. The various regions between the sheets are denoted as 1, 2, 3, 4 and 5. Which of the following statements is/are correct:'
const GATHERED = String.raw`$$\begin{gathered}
+\sigma_{0}-\sigma_{0}+\sigma_{0} \\
\text { Configuration I } \\
\text { Configuration II }
\end{gathered}$$`
const CROP = '/api/official-pyq/original/crops/opyq-attach-19-1.png'

let nextYear = 2091
function paperWith(cards, flagged, extra = {}) {
  const paper = addOfficialPyqPendingPaper({
    exam: 'jee-advanced',
    year: nextYear++,
    session: 'Paper 2',
    sourceLabel: 'test',
    questions: cards.map((c, i) => ({ id: `attach-${i + 1}`, pyqSlot: i + 1, questionNumber: i + 1, ...c })),
    ...extra,
  })
  updateOfficialPyqPendingPaper(paper.id, {
    localQuality: { ok: false, failedGoTo: flagged, lines: flagged.map((n) => `Go to Q ${n}. Test flag.`) },
  })
  return paper
}

const plain = (i) => ({
  text: `Question ${i}: find the value of $x$ when $x + ${i} = ${i + 2}$.`,
  options: ['$1$', '$2$', '$3$', '$4$'],
  questionType: 'single_correct',
  correctIndex: 1,
})

function stubCompare(answers) {
  const asked = []
  const compare = async (_paperId, index) => {
    asked.push(index + 1)
    return answers[index + 1] ?? { verdict: 'matches', differences: [] }
  }
  return { asked, compare }
}

clearOfficialPyqPendingPapers()

await test('a newly attached original clears earlier tries, so the flagged card is compared again', async () => {
  const paper = paperWith([plain(1), plain(2), plain(3)], [2])
  const first = stubCompare({})
  await autoFixFlaggedOfficialPyqCards(paper.id, { compare: first.compare })
  assert.deepEqual(first.asked, [2])
  assert.deepEqual(officialPyqAutoFixTodo(getOfficialPyqPendingPaper(paper.id)), [])

  noteOfficialPyqOriginalAttached(paper.id, 5000)
  const attached = getOfficialPyqPendingPaper(paper.id)
  assert.equal(attached.originalAttachedAt, 5000)
  assert.deepEqual(attached.questions[1].autoFix, { at: 5000 })
  assert.equal(officialPyqOriginalAwaitsAutoFix(attached), true)
  assert.deepEqual(officialPyqAutoFixTodo(attached), [2])

  const second = stubCompare({})
  await autoFixFlaggedOfficialPyqCards(paper.id, { compare: second.compare })
  assert.deepEqual(second.asked, [2])
  const after = getOfficialPyqPendingPaper(paper.id)
  assert.equal(after.autoFixOriginalAt, 5000)
  assert.equal(officialPyqOriginalAwaitsAutoFix(after), false)
})

await test('a stored-only pass does not count as reading the new original', async () => {
  const paper = paperWith([plain(1), plain(2)], [1])
  noteOfficialPyqOriginalAttached(paper.id, 7000)
  await autoFixFlaggedOfficialPyqCards(paper.id, { storedOnly: true, compare: stubCompare({}).compare })
  assert.equal(officialPyqOriginalAwaitsAutoFix(getOfficialPyqPendingPaper(paper.id)), true)
})

await test('attaching to a published paper changes nothing', async () => {
  const paper = paperWith([plain(1)], [1])
  updateOfficialPyqPendingPaper(paper.id, { status: 'published' })
  const before = JSON.stringify(getOfficialPyqPendingPaper(paper.id).questions)
  assert.equal(noteOfficialPyqOriginalAttached(paper.id, 9000), null)
  const after = getOfficialPyqPendingPaper(paper.id)
  assert.equal(JSON.stringify(after.questions), before)
  assert.equal(after.originalAttachedAt, undefined)
})

await test('a figure cut from the page replaces the figure the scan wrote as math', async () => {
  const sheets = {
    subject: 'physics',
    text: `${SHEETS}\n${GATHERED}`,
    options: ['Region 4 field is zero.', 'Region 3 field is sigma.', 'Difference is 5 V.', 'Difference is zero.'],
    questionType: 'multiple_correct',
    correctIndices: [0],
  }
  const paper = paperWith([plain(1), sheets], [2])
  const { asked, compare } = stubCompare({
    2: {
      verdict: 'differs',
      differences: [{ kind: 'missing_figure', detail: 'The diagram of configurations I and II is written as LaTeX.' }],
      suggested_text: `${SHEETS}\n\n[figure]`,
      suggested_figures: { text: [CROP], passage: [], solution: [], options: [] },
      printed_answer: 'A',
      pages: [18, 19],
    },
  })
  const out = await autoFixFlaggedOfficialPyqCards(paper.id, { compare })
  assert.deepEqual(asked, [2])
  assert.ok(out.fixed.includes(2) || out.stillFlagged.includes(2), JSON.stringify(out))
  const card = getOfficialPyqPendingPaper(paper.id).questions[1]
  assert.ok(card.text.includes(CROP), card.text)
  assert.doesNotMatch(card.text, /gathered|\[figure\]/)
  assert.match(card.text, /As shown in the figure/)
})

await test('the printed key Compare read goes on a card that has none', async () => {
  const p = {
    subject: 'chemistry',
    text: 'Monocyclic compounds P, Q, R and S are the major products formed. The product having the highest number of unsaturated carbon atom(s) is',
    options: ['P', 'Q', 'R', 'S'],
    questionType: 'single_correct',
  }
  const paper = paperWith([plain(1), p], [2])
  const { compare } = stubCompare({
    2: { verdict: 'differs', differences: [{ kind: 'wrong_option', detail: 'Key missing.' }], printed_answer: 'D', pages: [27] },
  })
  await autoFixFlaggedOfficialPyqCards(paper.id, { compare })
  const card = getOfficialPyqPendingPaper(paper.id).questions[1]
  assert.equal(card.correctIndex, 3)
})

await test('no printed key on the page leaves the answer empty (never invented)', async () => {
  const p = {
    subject: 'chemistry',
    text: 'The correct reaction sequence that would produce a dicarboxylic acid as the major product is',
    options: ['A1', 'B1', 'C1', 'D1'],
    questionType: 'single_correct',
  }
  const paper = paperWith([plain(1), p], [2])
  const { compare } = stubCompare({ 2: { verdict: 'matches', differences: [], printed_answer: '', pages: [28] } })
  await autoFixFlaggedOfficialPyqCards(paper.id, { compare })
  const card = getOfficialPyqPendingPaper(paper.id).questions[1]
  assert.equal(card.correctIndex, undefined)
  assert.equal(card.correctIndices, undefined)
})

await test('the quality repair keeps a page crop that replaced the scan figure written as math', async () => {
  const { repairOfficialPyqUntilQuality } = await import('../src/utils/officialPyqLocalQuality.js')
  const options = [
    'In region 4 of the configuration I, the magnitude of the electric field is zero.',
    'In region 3 of the configuration II, the magnitude of the electric field is twice the sheet field.',
    'Potential difference between the first and the last sheets of the configuration I is 5 V .',
    'Potential difference between the first and the last sheets of the configuration II is zero.',
  ]
  const block = (n, stem, opts, sol) =>
    [
      '\\begin{itemize}',
      `\\item[Q.] ${n} ${stem}`,
      '\\begin{itemize}',
      ...opts.map((o, i) => `\\item[(${'ABCD'[i]})] ${o}`),
      '\\end{itemize}',
      '\\end{itemize}',
      '',
      'Ans. A',
      `Sol. ${sol}`,
      '',
    ].join('\n')
  const filler = (n) =>
    block(n, `A ball is thrown upward with speed ${n + 2} m/s; find the height it reaches above the ground.`, ['1 m', '2 m', '3 m', '4 m'], 'Use energy conservation for the ball.')
  const ocr = [
    'Note: For the benefit of the students, specially the aspiring ones, the question of JEE(advanced), 2025 are also given in this booklet.',
    '',
    '\\section*{FIITJEE \\\\ SOLUTIONS TO JEE (ADVANCED) - 2025 (PAPER-2)}',
    '',
    '\\section*{Physics}',
    '',
    ...[1, 2, 3, 4, 5, 6].map(filler),
    block(7, `${SHEETS}\n${GATHERED}`, options, 'In region 4 of configuration I the fields of the six sheets cancel, so the field there is zero.'),
    ...[8, 9, 10, 11, 12, 13, 14, 15, 16].map(filler),
  ].join('\n')
  const card = {
    id: 'sheets-7',
    printedNumber: 7,
    questionNumber: 1,
    pyqSlot: 1,
    subject: 'physics',
    questionType: 'multiple_correct',
    text: `${SHEETS}\n\\includegraphics{${CROP}?page=18&x0=0.17&y0=0.42&x1=0.80&y1=0.60}`,
    options,
    correctIndices: [0],
    answerSource: 'institute',
    solutionSource: 'institute',
    solution: 'In region 4 of configuration I the fields of the six sheets cancel, so the field there is zero.',
    adminEdited: true,
    editSource: 'auto_compare',
  }
  const { readInstituteSolutions } = await import('../src/utils/instituteSolutionsParse.js')
  assert.match(String(readInstituteSolutions(ocr)?.entries?.get('physics:7')?.question ?? ''), /gathered/)
  const out = repairOfficialPyqUntilQuality({ id: 'opyq-test-sheets', status: 'pending_review', questions: [card], preparedText: ocr })
  const text = String(out.paper.questions[0].text)
  assert.equal(text, card.text)
  assert.doesNotMatch(text, /gathered|^7 /)
})

await test('the quality repair keeps "D or CD" on a card whose booklet prints only "D"', async () => {
  const { repairOfficialPyqUntilQuality } = await import('../src/utils/officialPyqLocalQuality.js')
  const block = (n, stem, ans) =>
    [
      `Q.${n} ${stem}`,
      '(A) Option one for this question',
      '(B) Option two for this question',
      '(C) Option three for this question',
      '(D) Option four for this question',
      `Ans. ${ans}`,
      '',
    ].join('\n')
  const ocr = [
    '\\section*{Chemistry}',
    ...[1, 2, 3, 4, 5, 6].map((n) =>
      block(n, `Consider the reaction sequence number ${n}; the correct statement(s) about the major product is/are`, n === 5 ? 'D' : 'A'),
    ),
  ].join('\n')
  const card = (n) => ({
    id: `alt-${n}`,
    printedNumber: n,
    questionNumber: n,
    pyqSlot: n,
    subject: 'chemistry',
    questionType: 'multiple_correct',
    text: `Consider the reaction sequence number ${n}; the correct statement(s) about the major product is/are`,
    options: ['Option one for this question', 'Option two for this question', 'Option three for this question', 'Option four for this question'],
    correctIndices: [n === 5 ? 3 : 0],
    answerSource: 'from_paper',
  })
  const cards = [1, 2, 3, 4, 5, 6].map(card)
  cards[4] = { ...cards[4], correctIndicesAlternatives: [[2, 3]], adminEdited: true }
  const out = repairOfficialPyqUntilQuality({ id: 'opyq-test-alts', status: 'pending_review', questions: cards, preparedText: ocr })
  const q5 = out.paper.questions[4]
  assert.deepEqual(q5.correctIndices, [3])
  assert.deepEqual(q5.correctIndicesAlternatives, [[2, 3]])
})

await test('every attach path records the original, and the panel runs Auto-fix after an attach', () => {
  const compareSrc = readFileSync(new URL('../src/utils/officialPyqOriginalCompare.js', import.meta.url), 'utf8')
  const upload = compareSrc.slice(compareSrc.indexOf('export async function uploadOfficialPyqOriginal'))
  assert.match(upload.slice(0, upload.indexOf('\n}\n')), /noteOfficialPyqOriginalAttached\(paperId\)/)
  const panel = readFileSync(new URL('../src/components/OfficialPyqOriginalComparePanel.jsx', import.meta.url), 'utf8')
  assert.match(panel, /if \(!autoRun && !officialPyqOriginalAwaitsAutoFix\(paper\)\) return/)
  // The gap fill is awaited before the status reload starts Auto-fix, so the two never race.
  const attach = panel.slice(panel.indexOf('async function onAttach'), panel.indexOf('async function onCompareAll'))
  assert.match(attach, /await maybeAutoHealOfficialPyqGapsFromSavedPdf/)
  assert.ok(attach.indexOf('await maybeAutoHealOfficialPyqGapsFromSavedPdf') < attach.indexOf('await loadStatus()'))
})

await test('the backend asks for figure boxes when Gemini reports a missing figure without one', () => {
  const py = readFileSync(new URL('../official_pyq_compare.py', import.meta.url), 'utf8')
  assert.match(py, /def needs_figure_boxes\(verdict: CompareVerdict\) -> bool:/)
  assert.match(py, /"missing_figure"/)
  const call = py.slice(py.indexOf('async def compare_question'))
  assert.match(call, /if kind == "differs" and needs_figure_boxes\(verdict\):[\s\S]*?_figure_boxes_sync/)
  const sync = py.slice(py.indexOf('def _figure_boxes_sync'), py.indexOf('async def compare_question'))
  assert.match(sync, /max_output_tokens=_MAX_OUTPUT_TOKENS/)
  assert.match(sync, /model=COMPARE_MODEL/)
})

if (failed) {
  console.error(`\n${failed} original-attach Auto-fix test(s) failed`)
  process.exit(1)
}
console.log('\nall original-attach Auto-fix tests passed')
