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

if (failed) {
  console.error(`\n${failed} layout / stored-fix test(s) failed`)
  process.exit(1)
}
console.log('\nOfficial PYQ layout + stored-correction tests passed')
