/**
 * JEE Advanced 2024 P1 review slips that drew without errors, so nothing flagged them:
 *   Math Q14 — each List-II row kept the end of its List-I sentence ("(1) 1 such that …, is");
 *   Math Q14/Q15/Q17 — options B–D kept the page's "\quad" spacers, option A did not;
 *   Chem Q4 — the printed "Set - II: …" line was glued onto "Set - I: …".
 * The pipeline now repairs them, Quality names them, and the repair clears the flag.
 * Auto-fix: a correction that deletes printed sentences is refused (Chem Q3), and corrections a
 * "Compare with attached PDF" run already saved are applied without a second Gemini request.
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

const { normalizeMatchAnswerKey, rejoinListIRowsSplitIntoListII } = await import('../src/utils/parseMatchingListDisplay.js')
const { recoverOptionsFromStem } = await import('../src/utils/mathpixQuestionSplit.js')
const { cardLayoutReason, bareBlankInsideMath, officialPyqCardDamageReason, localOfficialPyqQualityCheck, printedSolutionWasChanged } = await import(
  '../src/utils/officialPyqLocalQuality.js'
)
const { sanitizeStemForDisplay } = await import('../src/utils/sanitizeStemForDisplay.js')
const { addOfficialPyqPendingPaper, clearOfficialPyqPendingPapers, getOfficialPyqPendingPaper, updateOfficialPyqPendingPaper } =
  await import('../src/utils/officialPyqPendingStore.js')
const { saveOfficialPyqCompareResult } = await import('../src/utils/officialPyqOriginalCompare.js')
const { autoFixFlaggedOfficialPyqCards, officialPyqAutoFixRejectReason } = await import('../src/utils/officialPyqAutoFix.js')
const { officialPyqDraftFromCard } = await import('../src/utils/officialPyqCardEdit.js')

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

const Q14_MIXED = [
  'Match each entry in List-I to the correct entries in List-II.',
  'List - I',
  '',
  'List-I',
  '(P) The number of matrices $M$ with all entries in T',
  '(Q) The number of symmetric matrices $M$ with all',
  '(R) Let $M$ be a skew symmetric matrix such that',
  '(S) Let $M$ be a matrix with all entries in T such',
  '',
  'List-II',
  '(1) 1 such that $R_{i}=C_{j}=0$ for all i, j, is',
  '(2) 12 entries in T such that $C_{j}=0$ for all j, is',
  '(3) infinite $a_{ij} \\in T$ for $i>j$. Then the number of elements in the set is',
  '(4) 6 that $R_{i}=0$ for all i . Then the absolute value of determinant of M is',
  '(5) 0',
].join('\n')

await test('Math Q14: List-I sentences finished inside List-II go back on their rows; List-II keeps the values', () => {
  const out = rejoinListIRowsSplitIntoListII(Q14_MIXED)
  assert.match(out, /\(P\) The number of matrices \$M\$ with all entries in T such that \$R_\{i\}=C_\{j\}=0\$ for all i, j, is/)
  assert.match(out, /\(S\) Let \$M\$ be a matrix with all entries in T such that \$R_\{i\}=0\$ for all i \. Then the absolute value of determinant of M is/)
  assert.match(out, /\n\(1\) 1\n\(2\) 12\n\(3\) infinite\n\(4\) 6\n\(5\) 0$/)
  assert.equal((out.match(/List\s*-?\s*I\s*\n/g) || []).length, 1, 'the doubled "List - I" heading is dropped')
  assert.match(sanitizeStemForDisplay(Q14_MIXED), /\(2\) 12\n/)
})

await test('a normal List-II with sentences ("(1) h is one-one.") is left alone', () => {
  const text = [
    'List-I',
    '(P) If $a=0, b=1$, then',
    '(Q) If $a=1, b=0$, then',
    '',
    'List-II',
    '(1) h is one-one.',
    '(2) h is onto.',
    '(3) h is differentiable on R.',
  ].join('\n')
  assert.equal(rejoinListIRowsSplitIntoListII(text), text)
  assert.equal(cardLayoutReason({ text, options: ['(P) → (1) (Q) → (2)', '', '', ''] }), '')
})

await test('Math Q14/Q15/Q17: "\\quad" page spacers leave the match options, so all four look the same', () => {
  assert.equal(
    normalizeMatchAnswerKey('\\quad(P) → (2) \\quad(Q) → (4) \\quad(R) → (1) \\quad(S) → (5)'),
    '(P) → (2) (Q) → (4) (R) → (1) (S) → (5)',
  )
  assert.equal(normalizeMatchAnswerKey('(P) → (4) (Q) → (2) (R) → (5) (S) → (1)'), '(P) → (4) (Q) → (2) (R) → (5) (S) → (1)')
  // Math Q16 option D: the whole key in one $…$ with \mathrm{P} letters.
  const wrapped = '$\\quad(\\mathrm{P}) \\rightarrow(3) \\quad(\\mathrm{Q}) \\rightarrow(1) \\quad(\\mathrm{R}) \\rightarrow(4) \\quad(\\mathrm{S}) \\rightarrow(5)$'
  assert.equal(normalizeMatchAnswerKey(wrapped), '(P) → (3) (Q) → (1) (R) → (4) (S) → (5)')
  assert.match(cardLayoutReason({ text: 'Match', options: ['(P) → (3) (Q) → (4)', wrapped, '', ''] }), /page spacing marks/)
})

await test('Chem Q4: the printed "Set - II: …" line keeps its own line in the option', () => {
  const opts = [
    'Set - I: $[\\mathrm{Ni}(\\mathrm{CO})_{4}]$ and $X$\nSet - II: $[\\mathrm{Co}]\\mathrm{SO}_{4}$ and $Y$',
    'Set - I: $A$ and $B$\nSet - II: $C$ and $D$',
    'Set - I: $E$ and $F$\nSet - II: $G$ and $H$',
    'Set - I: $J$ and $K$\nSet - II: $L$ and $M$',
  ]
  const rec = recoverOptionsFromStem('Select the option in which each complex in Set-I shows geometrical isomerism.', opts)
  for (const o of rec.options) assert.match(o, /\$\nSet - II:/, o)
  // Ordinary wrapped options still become one line.
  const plain = recoverOptionsFromStem('Which is correct?', ['a long\noption one', 'option\ntwo', 'three', 'four'])
  assert.equal(plain.options[0], 'a long option one')
})

await test('Quality names each layout slip, and an already-clean card passes', () => {
  assert.match(cardLayoutReason({ text: Q14_MIXED, options: [] }), /List-I and List-II are mixed/)
  assert.match(
    cardLayoutReason({ text: 'Match', options: ['(P) → (4) (Q) → (2)', '\\quad(P) → (2) \\quad(Q) → (4)', '', ''] }),
    /page spacing marks/,
  )
  assert.match(
    cardLayoutReason({ text: 'Sets', options: ['Set - I: $A$ and $B$ Set - II: $C$ and $D$', 'x', 'y', 'z'] }),
    /second line/,
  )
  assert.equal(
    cardLayoutReason({
      text: rejoinListIRowsSplitIntoListII(Q14_MIXED),
      options: ['(P) → (4) (Q) → (2)', '(P) → (2) (Q) → (4)', 'Set - I: $A$\nSet - II: $C$', 'z'],
    }),
    '',
  )
})

await test('Chem Q3: an Auto-fix correction that deletes a printed sentence is refused', () => {
  const card = {
    id: 'q3',
    questionType: 'single_correct',
    subject: 'chemistry',
    text: 'Aspartame, an artificial sweetener, is a dipeptide aspartyl phenylalanine methyl ester. The structure of aspartame is\nStructure of phenylalanine and aspartic acid are given below.\n<smiles>NC(Cc1ccccc1)C(=O)O</smiles>\nPhenylalanine\n<smiles>NC(CC(=O)O)C(=O)O</smiles>\nAspartic acid',
    options: ['$A$', '$B$', '$C$', '$D$'],
  }
  const draft = {
    ...officialPyqDraftFromCard(card),
    text: 'Aspartame, an artificial sweetener, is a dipeptide aspartyl phenylalanine methyl ester. The structure of aspartame is',
  }
  assert.match(officialPyqAutoFixRejectReason(card, draft), /drops words printed in the question/)
  // Swapping only the structure codes for a picture keeps the words and is not refused for that.
  const keeps = {
    ...draft,
    text: `${draft.text}\nStructure of phenylalanine and aspartic acid are given below.\n\\includegraphics{/api/official-pyq/original/crops/x-p27-a.png}\nPhenylalanine\nAspartic acid`,
  }
  assert.doesNotMatch(officialPyqAutoFixRejectReason(card, keeps), /drops words/)
})

const BROKEN = String.raw`Question 1: find $x$ when $\frac{1}{2$ holds.`
const FIXED = String.raw`Question 1: find $x$ when $\frac{1}{2}=x$ holds.`

await test('corrections saved by "Compare with attached PDF" are applied without a second Gemini request', async () => {
  clearOfficialPyqPendingPapers()
  const cards = Array.from({ length: 4 }, (_, i) => ({
    id: `stored-${i + 1}`,
    text: i === 0 ? BROKEN : `Question ${i + 1}: find the value of $x$ when $x + ${i} = ${i + 2}$.`,
    options: ['$1$', '$2$', '$3$', '$4$'],
    questionType: 'single_correct',
    correctIndex: 1,
    pyqSlot: i + 1,
    questionNumber: i + 1,
  }))
  const paper = addOfficialPyqPendingPaper({ exam: 'jee-advanced', year: 2091, session: 'Paper 1', sourceLabel: 'test', questions: cards })
  updateOfficialPyqPendingPaper(paper.id, { localQuality: { ok: false, failedGoTo: [1, 3], lines: ['Go to Q 1, 3. Test flag.'] } })
  saveOfficialPyqCompareResult(paper.id, 0, { verdict: 'differs', differences: [{ kind: 'math', detail: 'cut fraction' }], suggested_text: FIXED })
  let asked = 0
  const out = await autoFixFlaggedOfficialPyqCards(paper.id, {
    storedOnly: true,
    compare: async () => {
      asked += 1
      return { verdict: 'matches', differences: [] }
    },
  })
  assert.equal(asked, 0, 'no Gemini request in storedOnly mode')
  assert.equal(getOfficialPyqPendingPaper(paper.id).questions[0].text, FIXED)
  assert.ok(out.fixed.includes(1) || out.stillFlagged.includes(1), JSON.stringify(out))
  assert.ok(!out.fixed.includes(3) && !out.needsAdmin.some((n) => n.goTo === 3), 'a card without a saved correction is left alone')
})

await test('published 2022 P1/P2: four empty option strings on a number card are not flagged as option boxes', () => {
  clearOfficialPyqPendingPapers()
  const card = (options) => ({
    id: 'n1',
    text: 'Then the value of $x$ is ____.',
    questionType: 'numerical',
    subject: 'mathematics',
    options,
    correctNumerical: 2,
    pyqSlot: 1,
    questionNumber: 1,
  })
  const empty = addOfficialPyqPendingPaper({ exam: 'jee-advanced', year: 2092, session: 'Paper 1', sourceLabel: 'test', questions: [card(['', '', '', ''])] })
  const stored = getOfficialPyqPendingPaper(empty.id)
  // Pending: the repair still clears the empty slots, so they are named.
  assert.match(localOfficialPyqQualityCheck(stored).lines.join(' '), /option boxes/)
  // Published: students get the card with no options, so the empty slots are not an error.
  assert.doesNotMatch(localOfficialPyqQualityCheck({ ...stored, status: 'published' }).lines.join(' '), /option boxes/)
  const real = addOfficialPyqPendingPaper({ exam: 'jee-advanced', year: 2093, session: 'Paper 1', sourceLabel: 'test', questions: [card(['$1$', '$2$', '', ''])] })
  const realStored = getOfficialPyqPendingPaper(real.id)
  assert.match(officialPyqCardDamageReason(realStored, 0), /option boxes/)
  assert.match(localOfficialPyqQualityCheck({ ...realStored, status: 'published' }).lines.join(' '), /option boxes/)
})

await test('a "____" blank in prose is fine; bare underscores inside $…$ break the math', () => {
  assert.equal(bareBlankInsideMath('The value of y is _____.'), false)
  assert.equal(bareBlankInsideMath(String.raw`The value of x is $\_\_\_\_$.`), false)
  assert.equal(bareBlankInsideMath(String.raw`The value of x is $____ [$Take $\mathrm{g}=10$.]`), true)
  assert.equal(bareBlankInsideMath(String.raw`Let $a_{1}$ and $x_i$ be given; find ____.`), false)
})

await test('a scan blank $\\_\\_\\_\\_$ and a card blank ____ are the same printed blank', async () => {
  const { officialPyqCardDamageReason } = await import('../src/utils/officialPyqLocalQuality.js')
  const scan = String.raw`\item[Q.] 1 The value of $p+q$ is $\_\_\_\_$.
Ans. 4
Sol. Working.`
  const paper = addOfficialPyqPendingPaper({
    exam: 'jee-main',
    year: 2094,
    session: 'Shift 1',
    sourceLabel: 'test',
    preparedText: scan,
    questions: [
      {
        id: 'blank-1',
        text: 'The value of $p+q$ is ____.',
        questionType: 'numerical',
        subject: 'mathematics',
        printedNumber: 1,
        questionNumber: 1,
        options: [],
        correctNumerical: 4,
      },
    ],
  })
  const stored = getOfficialPyqPendingPaper(paper.id)
  assert.doesNotMatch(String(officialPyqCardDamageReason(stored, 0) || ''), /answer blank/)
})

await test('2023 P2: "Paper-2-MPC" page headers give the booklet order when the Mathematics heading was not read', () => {
  const block = (subject, n) =>
    Array.from({ length: 8 }, (_, i) =>
      [`*Q.${i + 1} A ${subject} question number ${n + i} asks for a value.`, '(A) 1', '(B) 2', '(C) 3', '(D) 4', '', 'Ans. A', `Sol. The ${subject} working for question ${n + i}.`, ''].join('\n'),
    ).join('\n')
  const scan = (code) =>
    [
      `\\section*{FIITJ EE SOLUTIONS TO JEE (ADVANCED) - 2023 (PAPER-2) MATHEMATICS}`,
      `JEE(ADVANCED)-2023-Paper-2-${code}-1`,
      block('maths', 1),
      'PHYSICS',
      `JEE(ADVANCED)-2023-Paper-2-${code}-12`,
      block('physics', 20),
      'CHEMISTRY',
      `JEE(ADVANCED)-2023-Paper-2-${code}-25`,
      block('chemistry', 40),
    ].join('\n')
  const card = (subject, i) => ({ subject, questionType: 'single_correct', text: `A ${subject} question number ${i} asks for a value.`, options: ['1', '2', '3', '4'], correctIndex: 0, printedNumber: 1 })
  const paper = (code) => ({ status: 'pending_review', preparedText: scan(code), questions: [card('mathematics', 1), card('physics', 20), card('chemistry', 40)] })
  assert.doesNotMatch(localOfficialPyqQualityCheck(paper('MPC')).lines.join(' '), /Booklet order/)
  assert.match(localOfficialPyqQualityCheck(paper('PCM')).lines.join(' '), /Booklet order is Physics, Chemistry, Mathematics/)
})

await test('2022 P1 Phys Q5: another subject\'s printed working is not put back on an empty number card', () => {
  const card = { questionType: 'numerical', subject: 'physics', text: 'Find the speed.', correctNumerical: 0.52, solution: '' }
  const chem = { solutionSource: 'from_paper', solution: String.raw`Moles of $\mathrm{KI}_{3}$ = 0.01, mass = 2.385 g of $\mathrm{H}_{2}\mathrm{S}$ at 300 K` }
  assert.equal(printedSolutionWasChanged(card, chem), false)
  const own = { solutionSource: 'from_paper', solution: String.raw`$v = \sqrt{2 g h}$ with h = 0.0138 m, g = 9.8, so v = 0.52 m/s` }
  assert.equal(printedSolutionWasChanged(card, own), true)
  const short = { solutionSource: 'from_paper', solution: 'Use energy conservation.' }
  assert.equal(printedSolutionWasChanged(card, short), true)
})

await test('2024 P2 Chem Q49: nested aligned closed early + trailing PARAGRAPH II heals cleanly', async () => {
  const { healInstituteSolutionMath } = await import('../src/utils/instituteSolutionsParse.js')
  const { wrapBareLatexRuns } = await import('../src/utils/wrapBareLatexRuns.js')
  const { mathDrawFailure } = await import('../src/utils/mathDrawCheck.js')
  const raw = String.raw`Weight of 'U' = Weight of (Q + R) - Weight of water
$$\begin{aligned}
& \text { Weight of 'Q' }=500 \times 104=52,000 \mathrm{~g} \\
& \begin{aligned}
\text { Weight of polymer } & =52000+59000-17982 \\
& =93018 \mathrm{~g} / \mathrm{mol}
\end{aligned}$$
$\end{aligned}$

"PARAGRAPH II"`
  const healed = healInstituteSolutionMath(wrapBareLatexRuns(healInstituteSolutionMath(raw)))
  assert.equal(mathDrawFailure(healed), '')
  assert.doesNotMatch(healed, /PARAGRAPH II/)
})

await test('2024 P2 Chem Q41: printed-crop replacement of SMILES is not overwritten back with SMILES', () => {
  const saved = {
    questionType: 'single_correct',
    subject: 'chemistry',
    solution: '\\includegraphics{/api/official-pyq/original/crops/p26.png}\n$$\\mathrm{H}_{2}\\mathrm{S}_{2}\\mathrm{O}_{7}$$',
  }
  const fresh = {
    solutionSource: 'from_paper',
    solution: '<smiles>O=S(=O)(O)OS(=O)(=O)O</smiles>\n$$\\mathrm{H}_{2}\\mathrm{S}_{2}\\mathrm{O}_{7}$$',
  }
  assert.equal(printedSolutionWasChanged(saved, fresh), false)
  const figure = { solutionSource: 'from_paper', solution: '\\includegraphics{https://cdn.mathpix.com/cropped/abc-26.jpg?height=200&width=300&top_left_y=10&top_left_x=20}' }
  assert.equal(printedSolutionWasChanged(saved, figure), false)
  const prose = { solutionSource: 'from_paper', solution: 'Peroxide linkage O-O is present in Caro acid and Marshall acid, so B and D are correct here.' }
  assert.equal(printedSolutionWasChanged({ ...saved, solution: 'Only one acid has it.' }, prose), true)
})

await test('2024 P2 Chem Q41: Quality keeps original-page crops over the booklet\'s structure codes', async () => {
  const { repairOfficialPyqUntilQuality } = await import('../src/utils/officialPyqLocalQuality.js')
  const entry = (n, sol) =>
    [`*Q. ${n} A chemistry question number ${n} asks which compound fits the test.`, '(A) alpha', '(B) beta', '(C) gamma', '(D) delta', '', 'Ans. B, D', '', 'Sol.', sol, ''].join('\n')
  const smiles = '<smiles>O=S(=O)(O)OS(=O)(=O)O</smiles>\n$$\\mathrm{H}_{2} \\mathrm{~S}_{2} \\mathrm{O}_{7}$$\n<smiles>O=S(=O)(O)OOS(=O)(=O)O</smiles>'
  const ocr = [
    '\\section*{FIITJ EE \\\\ SOLUTIONS TOJEE (ADVANCED) - 2024 (PAPER-2) Chemistry}',
    ...Array.from({ length: 12 }, (_, i) =>
      entry(i + 1, i === 6 ? smiles : `The chemistry working for question ${i + 1} uses the given data.`),
    ),
  ].join('\n')
  const crop = (page, y0) =>
    `\\includegraphics{/api/official-pyq/original/crops/opyq-t-p${page}-abc.png?page=${page}&x0=0.1779&y0=${y0}&x1=0.5775&y1=0.9357}`
  const cropped = `${crop(26, '0.8214')}\n$$\\mathrm{H}_{2} \\mathrm{~S}_{2} \\mathrm{O}_{7}$$\n${crop(27, '0.1029')}`
  const card = (n) => ({
    subject: 'chemistry',
    questionType: 'multiple_correct',
    printedNumber: n,
    text: `A chemistry question number ${n} asks which compound fits the test.`,
    options: ['alpha', 'beta', 'gamma', 'delta'],
    correctIndices: [1, 3],
    answerSource: 'institute',
    solution: n === 7 ? cropped : `The chemistry working for question ${n} uses the given data.`,
    solutionSource: n === 7 ? 'from_paper' : 'institute',
  })
  const out = repairOfficialPyqUntilQuality({ id: 'opyq-t', status: 'pending_review', preparedText: ocr, questions: Array.from({ length: 12 }, (_, i) => card(i + 1)) })
  assert.equal(out.paper.questions[6].solution, cropped)
  assert.doesNotMatch(out.quality.lines.join(' '), /Go to Q 7\b/)
})

await test('2024 P2 Chem Q49: the local card repair redraws both stored forms of the nested-aligned Sol.', async () => {
  const { applyCheapOfficialPyqCardRepairs } = await import('../src/utils/officialPyqCheapLocalRepair.js')
  const { mathDrawFailure } = await import('../src/utils/mathDrawCheck.js')
  const body = String.raw`$\quad \mathrm{Q}+\mathrm{R} \longrightarrow$ Polymer $(\mathrm{U})$
Since moles of $\mathrm{U}=1$.
Moles =$\frac{\text { Weight }}{\text { Molar mass }}$
Weight of 'U' = Weight of (Q + R) - Weight of water
$$\begin{aligned}
& \text { Weight of 'Q' }=500 \times 104=52,000 \mathrm{~g} \\
& \text { Weight of 'R' }=500 \times 118=59,000 \mathrm{~g} \\
& \text { Weight of ' } \mathrm{H}_{2} \mathrm{O} \text { ' }=999 \times 18=17982 \mathrm{~g} \\
& \begin{aligned}
\text { Weight of polymer } & =52000+59000-17982 \\
& =93018 \mathrm{~g} / \mathrm{mol}
\end{aligned}`
  const closedEarly = `${body}$$\n$\\end{aligned}$\n\n"PARAGRAPH II"`
  const strayCloser = `${body}\n\\end{aligned}$$\n\n"PARAGRAPH II"$$`
  for (const solution of [closedEarly, strayCloser]) {
    assert.notEqual(mathDrawFailure(solution), '')
    const card = { questionType: 'numerical', subject: 'chemistry', text: 'The molecular weight of U is \\_\\_\\_\\_.', correctNumerical: 93018, solutionSource: 'institute', solution }
    const { card: fixed, sources } = applyCheapOfficialPyqCardRepairs(card, '')
    assert.deepEqual(sources, ['auto_solution_tex'])
    assert.equal(mathDrawFailure(fixed.solution), '')
    assert.doesNotMatch(fixed.solution, /PARAGRAPH/)
    assert.match(fixed.solution, /=93018 \\mathrm\{~g\} \/ \\mathrm\{mol\}\n\\end\{aligned\}\n\\end\{aligned\}\$\$$/)
  }
})

await test('2024 P2: Mathematics named in the booklet title line gives the order Mathematics, Physics, Chemistry', () => {
  const block = (subject, n) =>
    Array.from({ length: 8 }, (_, i) =>
      [`*Q. ${i + 1} A ${subject} question number ${n + i} asks for a value.`, '(A) 1', '(B) 2', '(C) 3', '(D) 4', '', 'Ans. A', '', `Sol. The ${subject} working for question ${n + i}.`, ''].join('\n'),
    ).join('\n')
  const scan = [
    '\\section*{FIITJ EE \\\\ SOLUTIONS TOJEE (ADVANCED) - 2024 (PAPER-2) Mathematics}',
    block('maths', 1),
    '\\section*{Physics}',
    block('physics', 20),
    '\\section*{Chemistry}',
    block('chemistry', 40),
  ].join('\n')
  const card = (subject, i) => ({ subject, questionType: 'single_correct', text: `A ${subject} question number ${i} asks for a value.`, options: ['1', '2', '3', '4'], correctIndex: 0, printedNumber: 1 })
  const paper = (order) => ({ status: 'pending_review', preparedText: scan, questions: order.map((s, i) => card(s, i * 20 + 1)) })
  assert.doesNotMatch(localOfficialPyqQualityCheck(paper(['mathematics', 'physics', 'chemistry'])).lines.join(' '), /Booklet order/)
  assert.match(
    localOfficialPyqQualityCheck(paper(['physics', 'chemistry', 'mathematics'])).lines.join(' '),
    /Booklet order is Mathematics, Physics, Chemistry\. This paper starts with Physics/,
  )
})

await test('2025 P1 Q3: a display formula ending "=0$$" keeps its closing $$; a stray "86$$" still drops it', async () => {
  const { sanitizeMathDelimiters } = await import('../src/utils/sanitizeMathDelimiters.js')
  const { mathDrawFailure } = await import('../src/utils/mathDrawCheck.js')
  const sol = [
    'LHD at $\\mathrm{x}=0$',
    '$$f^{\\prime}\\left(0^{-}\\right)=\\lim _{h \\rightarrow 0}\\left(\\frac{f(0)-f(0-h)}{h}\\right)=0$$',
    'RHD at $\\mathrm{x}=0$',
  ].join('\n')
  const shown = sanitizeMathDelimiters(sol)
  assert.match(shown, /\\right\)= 0\$\$\nRHD at/)
  assert.equal(mathDrawFailure(shown), '')
  assert.equal(sanitizeMathDelimiters('The value is 86$$ here'), 'The value is 86 here')
})

const Y25_IMG = (page, y, x) =>
  `![](https://cdn.mathpix.com/cropped/9fe788bc-8081-419e-ac94-bcd8b1a26730-${page}.jpg?height=120&width=400&top_left_y=${y}&top_left_x=${x})`
const Y25_Q15 = [
  '\\item[Q.] 15 A circuit with an electrical load having impedance Z is',
  Y25_IMG(24, 1022, 1333),
  'connected with an AC source as shown in the diagram. List-I shows various options for the load. The possible currents i(t) in the circuit as a function of time are given in List-II.',
  'Choose the option that describes the correct match between the entries in List-I to those in ListII.',
  '(P)', Y25_IMG(24, 1334, 467), '(1)', '$i(t)$', Y25_IMG(24, 1338, 1217),
  '(Q)', Y25_IMG(24, 1649, 469), '(2)', 'i(t)', Y25_IMG(24, 1632, 1240),
  '(R)', Y25_IMG(24, 1973, 474), '(3)', '$i(t)$', Y25_IMG(24, 1960, 1232),
  '\\end{itemize}',
  '(S)', Y25_IMG(25, 258, 476), '(4)', '$i(t)$', Y25_IMG(25, 256, 1219),
  '(5)', 'i(t)', Y25_IMG(25, 541, 1247),
  '(A) P→3, Q→5, R→2, S→1', '(B) P→1, Q→5, R→2, S→3', '(C) P→3, Q→4, R→2, S→1', '(D) P→1, Q→4, R→2, S→5',
  '', 'Ans. A', 'Sol. $\\mathrm{V}=300 \\sin (400 \\mathrm{t})$ so the resistive load carries the current in phase.',
].join('\n')
const Y25_Q16 = [
  '\\begin{itemize}',
  '\\item[Q.] 16 List-I shows various functional dependencies of energy (E) on the atomic number (Z). Energies associated with certain phenomena are given in List-II.',
  'Choose the option that describes the correct match between the entries in List-I to those in List-II.',
  'List -I',
  '\\item[(A)] $\\mathrm{E} \\propto \\mathrm{Z}^{2}$',
  '\\item[(B)] $\\mathrm{E} \\propto(\\mathrm{Z}-1)^{2}$',
  '\\item[(C)] $\\mathrm{E} \\propto \\mathrm{Z}(\\mathrm{Z}-1)$',
  '\\item[(D)] E is practically independent of Z',
  'List-II',
  '\\item[(1)] energy of characteristic x-rays',
  '\\item[(2)] electrostatic part of the nuclear binding energy for stable nuclei',
  '\\item[(3)] energy of continuous x-rays',
  '\\item[(4)] average nuclear binding energy per nucleon for stable nuclei',
  '\\item[(5)] energy of radiation due to electronic transitions from hydrogen-like atoms',
  '\\item[(A)] P→4, Q→3, R→1, S→2',
  '\\item[(B)] P→5, Q→2, R→1, S→4',
  '\\item[(C)] P→5, Q→1, R→2, S→4',
  '\\item[(D)] P→3, Q→2, R→1, S→5',
  '\\end{itemize}',
  '',
  'Ans. C',
  'Sol. $\\mathrm{E} \\propto \\mathrm{Z}^{2}$ : Energy of radiation due to transition in H-atom',
].join('\n')
const y25Booklet = () => {
  const filler = Array.from({ length: 14 }, (_, i) =>
    [`\\item[Q.] ${i + 1} A physics question number ${i + 1} asks for the speed of block ${i + 1}.`, '(A) 1', '(B) 2', '(C) 3', '(D) 4', '', 'Ans. A', `Sol. The physics working for question ${i + 1} uses energy.`, ''].join('\n'),
  ).join('\n')
  return ['\\section*{FIITJEE SOLUTIONS TO JEE (ADVANCED) - 2025 PAPER-1 Physics}', filler, Y25_Q15, Y25_Q16].join('\n')
}

await test('2025 P1 Physics Q16: List-I rows Mathpix printed as (A)–(D) get (P)–(S) back; the real options stay', async () => {
  const { relabelLetteredListIRows } = await import('../src/utils/parseMatchingListDisplay.js')
  const fixed = relabelLetteredListIRows(Y25_Q16)
  assert.match(fixed, /\\item\[\(P\)\] \$\\mathrm\{E\} \\propto \\mathrm\{Z\}\^\{2\}\$/)
  assert.match(fixed, /\\item\[\(S\)\] E is practically independent of Z/)
  assert.match(fixed, /\\item\[\(A\)\] P→4, Q→3, R→1, S→2/)
  const plainOptions = Y25_Q16.replace(/List-II[\s\S]*$/, 'List-II\n(1) one\n(2) two')
  assert.equal(relabelLetteredListIRows(plainOptions), plainOptions)
})

await test('2025 P1 Physics Q15/Q16: the booklet rebuild keeps every List-I / List-II row and picture; realign restores a stored card that lost them', async () => {
  const { rebuildOfficialPyqFromInstituteSolutionsOcr, realignOfficialPyqCardsFromInstituteOcr } = await import(
    '../src/utils/officialPyqInstituteSolutions.js'
  )
  const { parseMatchingListForDisplay } = await import('../src/utils/parseMatchingListDisplay.js')
  const { extractMathpixImageUrls } = await import('../src/utils/mathpixMedia.js')
  clearOfficialPyqPendingPapers()
  const scan = y25Booklet()
  const id = 'opyq-2025-p1-lists'
  addOfficialPyqPendingPaper({
    id,
    status: 'pending_review',
    exam: 'jee-advanced',
    year: 2025,
    preparedText: scan,
    questions: Array.from({ length: 16 }, (_, i) => ({ subject: 'physics', printedNumber: i + 1, text: `Question ${i + 1}`, options: ['1', '2', '3', '4'] })),
  })
  const built = rebuildOfficialPyqFromInstituteSolutionsOcr(id, { institute: 'FIITJEE', ocrText: scan })
  assert.equal(built.ok, true, built.error)
  const find = (paper, n) => paper.questions.find((q) => Number(q?.printedNumber) === n)
  const drawsAll = (q) => {
    const parsed = parseMatchingListForDisplay(q.text, q.options)
    const drawn = [parsed.intro, ...parsed.listI.map((r) => r.text), ...parsed.listII.map((r) => r.text)].join('\n')
    return { parsed, missing: extractMathpixImageUrls(q.text).filter((url) => !drawn.includes(url)) }
  }
  const q15 = find(built.paper, 15)
  const r15 = drawsAll(q15)
  assert.deepEqual([r15.parsed.listI.length, r15.parsed.listII.length], [4, 5])
  assert.deepEqual(r15.missing, [])
  const q16 = find(built.paper, 16)
  assert.match(q16.text, /\(P\) \$\\mathrm\{E\} \\propto \\mathrm\{Z\}\^\{2\}\$/)
  assert.match(q16.text, /\(5\) energy of radiation/)
  assert.equal(q16.options[0], 'P→4, Q→3, R→1, S→2')
  const broken = built.paper.questions.map((q) => {
    if (q === q15) return { ...q, text: q.text.replace(/\n\(Q\)[\s\S]*$/, `\n${extractMathpixImageUrls(q.text).slice(2).map((u) => `![](${u})`).join('\n')}`) }
    if (q === q16) return { ...q, text: q.text.replace(/\n+List-I[\s\S]*$/, '\nList -I') }
    return q
  })
  updateOfficialPyqPendingPaper(id, { questions: broken })
  const aligned = realignOfficialPyqCardsFromInstituteOcr(id, { institute: 'FIITJEE', ocrText: scan })
  assert.ok(aligned.changed >= 2)
  const after = getOfficialPyqPendingPaper(id)
  assert.deepEqual(drawsAll(find(after, 15)).missing, [])
  assert.deepEqual(drawsAll(find(after, 15)).parsed.listI.length, 4)
  assert.match(find(after, 16).text, /\(S\) E is practically independent of Z/)
  clearOfficialPyqPendingPapers()
})

await test('2025 P1 Physics Q14: a list row whose math never closes before \\end{tabular} is closed; balanced rows stay', async () => {
  const { closeListRowMath, parseMatchingListForDisplay } = await import('../src/utils/parseMatchingListDisplay.js')
  const { applyStoredOcrCardFixes } = await import('../src/utils/uploadQualityGuards.js')
  const text = [
    'The possible resultant electric fields $\\vec{E}$ at X are given in List-II.',
    '',
    '\\begin{tabular}{ll}',
    '\\textbf{List-I} & \\textbf{List-II} \\\\',
    '(P) dipoles facing & (1) $\\vec{E} = 0$ \\\\[15pt]',
    '(Q) dipoles apart & (2) $\\vec{E} = -\\frac{p}{2\\pi \\varepsilon_0 r^3}\\hat{j}$ \\\\[15pt]',
    '(R) dipoles crossed & (3) $\\vec{E} = -\\frac{p}{4\\pi \\varepsilon_0 r^3}(\\hat{i} - \\hat{j})$ \\\\[15pt]',
    '(S) dipoles stacked & (4) $\\vec{E} = \\frac{p}{4\\pi \\varepsilon_0 r^3}(2\\hat{i} - \\hat{j})$ \\\\[15pt]',
    '& (5) $\\vec{E} = \\frac{p}{\\pi \\varepsilon_0 r^3}\\hat{i}',
    '\\end{tabular}',
  ].join('\n')
  const closed = closeListRowMath(text)
  assert.match(closed, /& \(5\) \$\\vec\{E\} = \\frac\{p\}\{\\pi \\varepsilon_0 r\^3\}\\hat\{i\}\$\n\\end\{tabular\}/)
  assert.equal(closeListRowMath(closed), closed)
  const spanning = '(1) $\\sqrt{5}\n(2) (-2$, 6)'
  assert.equal(closeListRowMath(spanning), spanning)
  const card = { questionType: 'matrix_match', text, options: ['P→3, Q→1, R→2, S→4', 'P→4, Q→5, R→3, S→1', 'P→2, Q→1, R→4, S→5', 'P→2, Q→1, R→3, S→5'] }
  const fixed = applyStoredOcrCardFixes(card, '')
  assert.equal(parseMatchingListForDisplay(fixed.text, fixed.options)?.listII?.length, 5)
})

await test('2025 P1 Physics Q1: the Sol. picture printed after "Ans. A" and \\end{itemize} stays on the solution', async () => {
  const { healCardSolutionFigures } = await import('../src/utils/extendTruncatedStem.js')
  const solFig = 'https://cdn.mathpix.com/cropped/9fe788bc-8081-419e-ac94-bcd8b1a26730-13.jpg?height=475&width=346&top_left_y=1712&top_left_x=1384'
  const src = [
    '\\item[] *Q. 1 The center of a disk of radius r and mass m is attached to a spring inside a ring as shown in the figure.',
    '(A) $\\sqrt{\\frac{2}{3}}$', '(B) $\\sqrt{\\frac{1}{6}}$', '(C) $\\sqrt{\\frac{1}{4}}$', '(D) $\\sqrt{\\frac{1}{2}}$',
    'Ans. A',
    '\\end{itemize}',
    `![](${solFig})`,
    '',
    'Sol.',
    '$$\\beta r=\\theta(R-r)$$',
    '\\begin{itemize}',
    '\\item[] *Q. 2 In a scattering experiment, a particle of mass',
    Y25_IMG(14, 402, 1166),
    '2m collides with another particle of mass m as shown in the figure.',
  ].join('\n')
  const card = {
    printedNumber: 1,
    subject: 'physics',
    text: 'The center of a disk of radius r and mass m is attached to a spring inside a ring as shown in the figure.',
    solution: `\\includegraphics{${solFig}}\n\n$$\\beta r=\\theta(R-r)$$`,
  }
  assert.match(String(healCardSolutionFigures(card, src).solution), /13\.jpg\?height=475/)
})

await test('Statement-I and Statement-II stay on their own lines', async () => {
  const glued =
    'Given below are two statements : Statement-I : Element X is nitrogen. Statement-II : Boron chloride is covalent. In the light of the above statements, choose the correct answer from the options given below :'
  const opts = [
    'Both Statement-I and Statement-II are true.',
    'Statement-I is true but Statement-II is false.',
    'Both Statement-I and Statement-II are false.',
    'Statement-I is false but Statement-II is true.',
  ]
  const shown = sanitizeStemForDisplay(glued, opts)
  assert.match(shown, /statements :\nStatement-I :/)
  assert.match(shown, /\nStatement-II :/)
  assert.match(shown, /\nIn the light of the above statements/)
  const { stripTrailingOptionMarkerFromStem } = await import('../src/utils/optionStemLeak.js')
  const kept = stripTrailingOptionMarkerFromStem(shown, opts)
  assert.match(kept, /\nStatement-I :/)
  assert.match(kept, /\nStatement-II :/)
  const stray = sanitizeStemForDisplay(
    'Given below are two statements :\nStatement-I L: Chromium is lower.\nStatement-II : Manganese is higher.\nIn the light of the above statements, choose the correct answer from the options given below :',
    opts,
  )
  assert.match(stray, /Statement-I : Chromium/)
  assert.doesNotMatch(stray, /Statement-I L:/)
  const sLines = sanitizeStemForDisplay(
    'Among the statements\n(S1) : The orthocentre is the origin.\n(S2) : The three lines are concurrent.',
    ['(S1) only', '(S2) only', 'Both', 'Neither'],
  )
  assert.match(stripTrailingOptionMarkerFromStem(sLines, ['(S1) only', '(S2) only', 'Both', 'Neither']), /\n\(S1\) :/)
  assert.match(sLines, /\n\(S2\) :/)
  const s3 = sanitizeStemForDisplay(
    'Among the statements S1 : The first claim is true. S2 : The second claim is true. S3 : The third claim is false.',
    ['S1 only', 'S2 only', 'S3 only', 'All'],
  )
  assert.match(s3, /\nS1 :/)
  assert.match(s3, /\nS2 :/)
  assert.match(s3, /\nS3 :/)
  const roman = sanitizeStemForDisplay(
    'Consider the following two statements : (I) g is increasing. (II) g is decreasing. Then,',
    ['Neither', 'Only II', 'Only I', 'Both'],
  )
  assert.match(roman, /\n\(I\) /)
  assert.match(roman, /\n\(II\) /)
  const letters = sanitizeStemForDisplay(
    'Identify the correct statements. A. First claim. B. Second claim. C. Third claim. Choose the correct answer from the options given below :',
    ['A and B', 'B and C', 'A and C', 'All'],
  )
  assert.match(letters, /\nA\. /)
  assert.match(letters, /\nB\. /)
  assert.match(letters, /\nC\. /)
  const third = sanitizeStemForDisplay(
    'Given below are three statements : Statement I : One. Statement II : Two. Statement III : Three. In the light of the above statements, choose the correct answer.',
    ['All', 'I and II', 'II and III', 'None'],
  )
  assert.match(third, /\nStatement II :/)
  assert.match(third, /\nStatement III :/)
  const { prepareTextForMathTextDisplay } = await import('../src/utils/prepareMathForRender.js')
  const beforeFigure = prepareTextForMathTextDisplay(
    'Given below are two statements :\nStatement I : Benzene is nitrated.\n$\\mathrm{CH}_{3}\\mathrm{COCl}$ will give\n',
  )
  assert.match(beforeFigure, /statements :\nStatement I :/)
})

await test('A solution matrix gets back the last row printed in the question', async () => {
  const { restoreMissingSolutionMatrixRow } = await import('../src/utils/repairMatrixStem.js')
  const stem =
    'Let A be a 3 × 3 matrix. If $A\\left[\\begin{array}{c}1 \\\\ -1 \\\\ 0\\end{array}\\right]=\\left[\\begin{array}{l}3 \\\\ 3 \\\\ 2\\end{array}\\right]$'
  const broken =
    '$$A\\left[\\begin{array}{l}\n1 \\\\\n-1 \\\\\n\\end{array}\\right]=\\left[\\begin{array}{l}\n3 \\\\\n3 \\\\ 2 \\end{array}\\right]$$'
  const fixed = restoreMissingSolutionMatrixRow(broken, stem)
  assert.match(fixed, /-1 \\\\\n0\n\\end\{array\}/)
  assert.doesNotMatch(fixed, /-1 \\\\\n\\end\{array\}/)
  const untouched = restoreMissingSolutionMatrixRow(
    '$$\\left[\\begin{array}{l}\n4 \\\\\n5 \\\\\n\\end{array}\\right]$$',
    stem,
  )
  assert.match(untouched, /5 \\\\\n\\end\{array\}/)
})

await test('Booklet Statement-II keeps the closing line on its own row', async () => {
  const { repairOfficialPyqUntilQuality } = await import('../src/utils/officialPyqLocalQuality.js')
  const stem =
    'Given below are two statements :\nStatement I : Kinetic energy adds.\nStatement II : The centre of mass split is valid. In the light of the above statements, choose the correct answer from the options given below :'
  const ocr = [
    'Physics',
    '*1. Given below are two statements :',
    'Statement I : Kinetic energy adds.',
    'Statement II : The centre of mass split is valid.',
    'In the light of the above statements, choose the correct answer from the options given below :',
    '(1) Both Statement I and Statement II are true',
    '(2) Statement I is true but Statement II is false',
    '(3) Statement I is false but Statement II is true',
    '(4) Both Statement I and Statement II are false',
    'Ans. (1)',
    'Sol. Fact based.',
  ].join('\n')
  const out = repairOfficialPyqUntilQuality({
    id: 'opyq-statement-lines',
    status: 'pending_review',
    exam: 'jee-main',
    preparedText: ocr,
    questions: [
      {
        printedNumber: 1,
        subject: 'physics',
        questionType: 'single_correct',
        text: stem,
        options: [
          'Both Statement I and Statement II are true',
          'Statement I is true but Statement II is false',
          'Statement I is false but Statement II is true',
          'Both Statement I and Statement II are false',
        ],
        correctIndex: 0,
        answerSource: 'institute',
        solution: 'Fact based.',
        solutionSource: 'institute',
      },
    ],
  })
  const text = String(out.paper.questions[0].text)
  assert.match(text, /\nStatement II :/)
  assert.match(text, /\nIn the light of the above statements/)
  assert.doesNotMatch(out.quality.lines.join(' '), /Statement-I \/ Statement-II rows/)
})

await test('2019 P2 gold-process option keeps the printed chemical name R', async () => {
  const { healPaperItemCards } = await import('../src/utils/mathpixQuestionSplit.js')
  const { rewriteLatexItemLabels } = await import('../src/utils/parseMatchingListDisplay.js')
  const option = '$\\mathrm{R}$ is $\\left[\\mathrm{Au}(\\mathrm{CN})_{4}\\right]^{-}$'
  assert.equal(rewriteLatexItemLabels(option), option)
  assert.match(rewriteLatexItemLabels('$\\mathrm{P} \\rightarrow 2$'), /(?:^|\$)P\s*\\rightarrow/)
  assert.match(rewriteLatexItemLabels('$\\mathrm{Q}=(\\Delta \\mathrm{M})$'), /\$Q=/)
  const healed = healPaperItemCards([
    {
      text: 'The cyanide process of gold extraction involves leaching out gold from its ore with CN. Choose the correct option(s).',
      options: [
        '$\\mathrm{Z}$ is $\\left[\\mathrm{Zn}(\\mathrm{CN})_{4}\\right]^{2-}$',
        '$\\mathrm{T}$ is $\\mathrm{Zn}$',
        option,
        '$\\mathrm{Q}$ is $\\mathrm{O}_{2}$',
      ],
      questionNumber: 24,
    },
  ])
  assert.equal(healed[0].options[2], option)
  assert.match(String(healed[0].options[3]), /\\mathrm\{Q\}/)
})

await test('A confirmed full paper is not rebuilt down to a shorter OCR marker count', async () => {
  const { prepareOfficialPyqHealContext } = await import('../src/utils/extendTruncatedStem.js')
  const questions = Array.from({ length: 12 }, (_, i) => ({
    printedNumber: i + 1,
    questionNumber: i + 1,
    pyqSlot: i + 1,
    text: `Confirmed question ${i + 1} asks for a value that is printed on the paper.`,
    options: ['one', 'two', 'three', 'four'],
    questionType: 'single_correct',
  }))
  const ocr = Array.from({ length: 9 }, (_, i) => `\\item[Q.] ${i + 1} OCR marker ${i + 1} is shorter than the stored paper.`).join('\n')
  const ctx = prepareOfficialPyqHealContext({
    id: 'opyq-confirmed-keep',
    exam: 'jee-advanced',
    year: 2019,
    session: 'Paper 2',
    uploadConfirmedExpected: 12,
    preparedText: ocr,
    questions,
  })
  assert.equal(ctx.rebuilt, null)
  assert.equal(ctx.pickTarget, 12)
  assert.equal(ctx.cards.length, 12)
})

await test('Derivative arguments and statement rows stay on the card (21 Jan 2026 Shift 2 Q3, Q51, Q65)', async () => {
  const primeStem =
    'Let $\\mathrm{f}(\\mathrm{x})=\\mathrm{x}^{3}+\\mathrm{x}^{2} f^{\\prime}(1)+2 \\mathrm{x} f^{\\prime \\prime}(2)+f^{\\prime \\prime \\prime}(3)$, $\\mathrm{x} \\in R$. Then the value of $f^{\\prime}(5)$ is :'
  const primeShown = sanitizeStemForDisplay(primeStem, [
    '$\\frac{62}{5}$',
    '$\\frac{657}{5}$',
    '$\\frac{2}{5}$',
    '$\\frac{117}{5}$',
  ])
  assert.match(primeShown, /f\^\{\\prime\}\(1\)/)
  assert.match(primeShown, /f\^\{\\prime\}\(5\)/)

  const spectral =
    'Consider the following spectral lines for atomic hydrogen:\n(A) First line of Paschen series\n(B) Second line of Balmer series\n(C) Third line of Paschen series\n(D) Fourth line of Bracket sereis\nThe correct arrangement of the above lines in ascending order of energy is:'
  const spectralShown = sanitizeStemForDisplay(spectral, [
    'D $<$ C $<$ A $<$ B',
    '$A<B<C<D$',
    '$C<$ D $<B<A$',
    'D $<$ A $<$ C $<$ B',
  ])
  assert.match(spectralShown, /First line of Paschen series/)
  assert.match(spectralShown, /ascending order of energy/)

  const compounds =
    'Given below are four compounds:\n(a) n-propyl choride\n(b) iso-propyl chloride\n(c) sec-butyl chloride\n(d) neo-pentyl chloride\nPercentage of carbon in the one which exhibits optical isomerism is:'
  const compoundsShown = sanitizeStemForDisplay(compounds, ['52', '56', '46', '40'])
  assert.match(compoundsShown, /n-propyl choride/)
  assert.match(compoundsShown, /optical isomerism/)
})

if (failed) {
  console.error(`\n${failed} layout / stored-fix test(s) failed`)
  process.exit(1)
}
console.log('\nOfficial PYQ layout + stored-correction tests passed')
