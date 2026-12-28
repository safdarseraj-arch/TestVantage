/**
 * 2019 P2 booklet: a paragraph pair is printed as Q.1 / Q.2 and the key sits only after
 * the second question ("Sol. 1. C"). The reader keeps both questions, saves the printed
 * key, and reads the missing pair key from the List-I matching in that working.
 * Isomer counts "(1)" under SMILES are not raw PDF junk.
 */
import assert from 'node:assert/strict'
import { visibleLatexSourceHits } from '../src/utils/visibleLatexSource.js'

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
if (typeof globalThis.window === 'undefined') globalThis.window = globalThis

const { readInstituteSolutions, instituteSolutionLooksLikeRawPdf } = await import('../src/utils/instituteSolutionsParse.js')
const { stemRepeatsOptionPictures } = await import('../src/utils/labelledFigureOptions.js')

const booklet = [
  'MATHEMATICS',
  '\\section*{Section 2 (Maximum Marks: 18)}',
  ...Array.from({ length: 14 }, (_, i) => `\\item[Q.] ${i + 1} Maths question ${i + 1} asks for a value.\nSol. ${i + 1}`),
  '\\section*{Section 3 (Maximum Marks: 12)}',
  'Answer the following by matching the lists in the paragraph.',
  'The paragraph sets X, Y, Z and W are defined from the functions.',
  '\\item[Q.] 1 Which of the following is the only CORRECT combination?',
  'A. (II), (R), (S)',
  'B. (I), (Q), (U)',
  'C. (II), (Q), (T)',
  'D. (I), (P), (R)',
  '\\item[Q.] 2 Which of the following is the only CORRECT combination?',
  'A. (IV), (P), (R), (S)',
  'B. (III), (P), (Q), (U)',
  'C. (IV), (Q), (T)',
  'D. (III), (R), (U)',
  'Sol. 1. C',
  'The sets match as printed below.',
  'I-(P),(Q)',
  'II-(Q),(T)',
  'III-(R)',
  'IV-(P),(R),(S)',
  '\\item[Q.] 3 Which of the following is the only CORRECT combination?',
  'A. (II), (T)',
  'B. (II), (Q)',
  'C. (I), (U)',
  'D. (I), (S)',
  '\\item[Q.] 4 Which of the following is the only INCORRECT combination?',
  'A. (IV), (S)',
  'B. (III), (R)',
  'C. (IV), (U)',
  'D. (I), (P)',
  'Sol. 3. B',
  '4. A',
  'The circle centres give the matching used by both questions.',
  'I-(S)',
  'II-(Q)',
  'III-(R)',
  'IV-(U)',
].join('\n')

const read = readInstituteSolutions(booklet)
assert.ok(read?.entries, 'booklet reads')
for (const n of [15, 16, 17, 18]) {
  const entry = read.entries.get(`mathematics:${n}`)
  assert.ok(entry, `mathematics ${n} is kept`)
  assert.match(String(entry.question || ''), /combination/)
}
assert.equal(read.entries.get('mathematics:15')?.answer, 'C', 'Sol. 1. C belongs to the first question of the pair')
assert.equal(read.entries.get('mathematics:16')?.answer, 'A', 'the missing pair key is the option that matches the printed List-I rows')
assert.equal(read.entries.get('mathematics:17')?.answer, 'B')
assert.equal(read.entries.get('mathematics:18')?.answer, 'A')
assert.doesNotMatch(String(read.entries.get('mathematics:15')?.solution || ''), /^1\.\s*C/)
assert.doesNotMatch(String(read.entries.get('mathematics:17')?.solution || ''), /^3\.\s*B/)

const isomers = [
  '<smiles>C1CCOC1</smiles>',
  '(1)',
  '<smiles>C[C]1CCO1</smiles>',
  '(2)',
  '<smiles>CC1COC1</smiles>',
  '(1)',
  '<smiles>CCC1CO1</smiles>',
  '(2)',
].join('\n')
assert.equal(instituteSolutionLooksLikeRawPdf(isomers), false, 'SMILES with (1)/(2) counts are not raw PDF letters')

const stem = stemRepeatsOptionPictures({
  questionType: 'multiple_correct',
  text: [
    'Choose the correct option(s) that give(s) an aromatic compound as the major product',
    '\\item[A.]',
    '![](https://cdn.mathpix.com/cropped/a.jpg?height=10&width=10&top_left_y=1&top_left_x=1)',
    '\\item[B.]',
    '![](https://cdn.mathpix.com/cropped/b.jpg?height=10&width=10&top_left_y=2&top_left_x=1)',
    '\\item[C.]',
    '![](https://cdn.mathpix.com/cropped/c.jpg?height=10&width=10&top_left_y=3&top_left_x=1)',
    '\\item[D.]',
    '![](https://cdn.mathpix.com/cropped/d.jpg?height=10&width=10&top_left_y=4&top_left_x=1)',
  ].join('\n'),
  options: ['![](a)', '![](b)', '![](c)', '![](d)'],
})
assert.equal(stem, 'Choose the correct option(s) that give(s) an aromatic compound as the major product')

const { localOfficialPyqQualityCheck, repairOfficialPyqUntilQuality } = await import('../src/utils/officialPyqLocalQuality.js')
const arrowCard = {
  text: 'Zn + hot conc. $\\mathrm{H}_{2}\\mathrm{SO}_{4} \\square \\longmapsto \\mathrm{G}$',
  options: ['one', 'two', 'three', 'four'],
  questionType: 'multiple_correct',
  correctIndices: [0],
  solution: 'Zn + conc. NaOH $\\square \\longmapsto$ T',
  solutionSource: 'institute',
  answerSource: 'institute',
}
const arrowFixed = repairOfficialPyqUntilQuality({ questions: [arrowCard], preparedText: '', status: 'pending_review' })
assert.doesNotMatch(String(arrowFixed.paper.questions[0].text), /\\square/)
assert.doesNotMatch(String(arrowFixed.paper.questions[0].solution), /\\square/)

const unread = localOfficialPyqQualityCheck({
  status: 'pending_review',
  questions: [
    {
      text: 'The value in the interval $\\frac{\\square}{4}$ equals',
      options: [],
      questionType: 'numerical',
      correctNumerical: 0,
    },
  ],
})
assert.deepEqual(unread.failedGoTo, [1])
assert.match(unread.lines.join('\n'), /blank box/)

const collapsed = localOfficialPyqQualityCheck({
  status: 'pending_review',
  questions: [
    {
      text: 'Let $$P=\\begin{array}{lll}1 & 1 & 1 \\\\ 0 & 2 & 2 \\\\ 0 & 0 & 3\\end{array}, Q=\\frac{x}{0}=\\frac{x}{0} \\quad 4 \\quad 0 .$$',
      options: ['a', 'b', 'c', 'd'],
      questionType: 'multiple_correct',
      correctIndices: [0, 2],
    },
  ],
})
assert.deepEqual(collapsed.failedGoTo, [1])
assert.match(collapsed.lines.join('\n'), /fraction over zero/)

const closed = repairOfficialPyqUntilQuality({
  questions: [
    {
      text: 'The percentage error is',
      options: [],
      questionType: 'numerical',
      correctNumerical: 1.39,
      solution: '$$\\frac{\\Delta u}{u^{2}} \\square \\times f \\times 100$$',
      solutionSource: 'institute',
    },
  ],
  preparedText: '',
  status: 'pending_review',
})
assert.match(String(closed.paper.questions[0].solution), /\)\s*\\times/)
assert.doesNotMatch(String(closed.paper.questions[0].solution), /\\square/)

const braced = repairOfficialPyqUntilQuality({
  questions: [
    {
      text: 'Which of the following is the only CORRECT combination?',
      options: ['(II), (R), (S)', '(I), (Q), (U)', '(II), (Q), (T)', '(I), (P), (R)'],
      questionType: 'single_correct',
      correctIndex: 2,
      solution: '$$W=\\square x \\mid \\sin x= \\pm 1, x>0$$',
      solutionSource: 'institute',
    },
  ],
  preparedText: '',
  status: 'pending_review',
})
assert.match(String(braced.paper.questions[0].solution), /\\\{x \\mid[\s\S]*\\}/)
assert.doesNotMatch(String(braced.paper.questions[0].solution), /\\square|\$1/)

const keptMath = repairOfficialPyqUntilQuality({
  questions: [
    {
      text: 'The value in the interval $\\frac{\\square}{4}, \\frac{3\\pi}{4}$ equals',
      options: [],
      questionType: 'numerical',
      correctNumerical: 0,
      solution: '0',
      solutionSource: 'institute',
    },
  ],
  preparedText: '',
  status: 'pending_review',
})
assert.match(String(keptMath.paper.questions[0].text), /\\square/)
assert.doesNotMatch(String(keptMath.paper.questions[0].text), /longrightarrow/)

const brokenPower = localOfficialPyqQualityCheck({
  status: 'pending_review',
  questions: [
    {
      text: 'The radius is',
      options: ['$R=\\frac{p}{E} t^{/ 3}$', 'b', 'c', 'd'],
      questionType: 'multiple_correct',
      correctIndices: [0],
    },
  ],
})
assert.deepEqual(brokenPower.failedGoTo, [1])
assert.match(brokenPower.lines.join('\n'), /exponent/)

const powerFixed = repairOfficialPyqUntilQuality({
  questions: [
    {
      text: 'The radius is',
      options: ['$R=\\frac{\\mathrm{p}_{0}}{4 \\pi \\epsilon_{0} \\mathrm{E}_{0}} \\mathrm{t}^{/ 3}$', 'b', 'c', 'd'],
      questionType: 'multiple_correct',
      correctIndices: [0],
      solution: 'B, C',
      solutionSource: 'institute',
    },
  ],
  preparedText: '',
  status: 'pending_review',
})
assert.match(String(powerFixed.paper.questions[0].options[0]), /\^\{1\/3\}/)

const kept = repairOfficialPyqUntilQuality({
  questions: [
    {
      text: 'Let P and Q be matrices and R = PQP inverse.',
      options: ['a', 'b', 'c', 'd'],
      questionType: 'multiple_correct',
      correctIndices: [0, 2],
      printedNumber: 2,
      subject: 'mathematics',
      solution: 'R = PQP^{-1}. det(R) = det(Q) = 48 - 4x^2. For x = 0, a + b = 5.',
      solutionSource: 'admin_edit',
      adminEdited: true,
      editSource: 'auto_compare',
    },
  ],
  preparedText: [
    'FIITJEE',
    'MATHEMATICS',
    ...Array.from({ length: 16 }, (_, i) => `Sol. ${i + 1} worked solution for the printed question ${i + 1} of this booklet.`),
    '\\item[Q.] 2 Let P and Q be matrices and R = PQP inverse.',
    'A. a',
    'B. b',
    'C. c',
    'D. d',
    'Sol. A, C',
    'Given, R \\stackrel{\\square \\square}{\\square} = 6 and the matrix row is \\square 0 & -2.',
  ].join('\n'),
  status: 'pending_review',
})
assert.match(String(kept.paper.questions[0].solution), /a \+ b = 5/)
assert.doesNotMatch(String(kept.paper.questions[0].solution), /\\square/)

const detCard = repairOfficialPyqUntilQuality({
  questions: [
    {
      text: 'Suppose det $\\sum_{k=0}^{n} k$ $\\sum_{k=0}^{n} C_k k^{2}=0$ holds for some positive integer n.',
      options: [],
      questionType: 'numerical',
      correctNumerical: 6.2,
      solution: '$$\\begin{array}{cc}\\sum k & \\sum k^{2} \\\\ \\sum k & \\sum 3^{k}\\end{array}=0$$',
      solutionSource: 'institute',
    },
  ],
  preparedText: '',
  status: 'pending_review',
})
assert.match(String(detCard.paper.questions[0].text), /\\begin\{array\}/)
assert.match(String(detCard.paper.questions[0].text), /holds for some positive integer/)
assert.doesNotMatch(String(detCard.paper.questions[0].text), /=0\}\^/)
assert.deepEqual(visibleLatexSourceHits(detCard.paper.questions[0].text), [])
assert.doesNotMatch(String(detCard.paper.questions[0].text), /\${3}/)
const detAgain = repairOfficialPyqUntilQuality(detCard.paper)
assert.doesNotMatch(String(detAgain.paper.questions[0].text), /\${3}/)
assert.deepEqual(
  visibleLatexSourceHits(
    'Suppose $\\det\\left|\\begin{array}{cc}\n\\sum_{k=0}^{n} k & \\sum_{k=0}^{n} C_{k} k^{2} \\\\\n\\sum_{k=0}^{n} C_{k} k & \\sum_{k=0}^{n} C_{k} 3^{k}\n\\end{array}\\right|=0$ holds. Then $\\sum_{k=0}^{n} \\frac{{ }^{n} C_{k}}{k+1}$ equals.',
  ),
  [],
)

const { officialPyqPrintedNumberPlace } = await import('../src/utils/officialPyqOriginalCompare.js')
const { addOfficialPyqPendingPaper } = await import('../src/utils/officialPyqPendingStore.js')
const sectionPaper = addOfficialPyqPendingPaper({
  id: 'opyq-section-restart-numbers',
  exam: 'JEE Advanced',
  year: 2019,
  status: 'pending_review',
  preparedText: [
    'PHYSICS',
    'Section 1',
    'Section 2',
    'CHEMISTRY',
    'Section 1',
    'Section 2',
    'MATHEMATICS',
    'Section 1',
    'Q. 7 matrix question',
    'Section 2',
    '*Q. 6 inverse secant sum',
    'Section 3',
  ].join('\n'),
  questions: [
    { text: 'Physics one', subject: 'physics', questionType: 'multiple_correct', printedNumber: 1, options: ['a', 'b', 'c', 'd'] },
    { text: 'Math section 1', subject: 'mathematics', questionType: 'multiple_correct', printedNumber: 7, options: ['a', 'b', 'c', 'd'] },
    { text: 'The value of the inverse secant sum', subject: 'mathematics', questionType: 'numerical', printedNumber: 14 },
  ],
})
assert.equal(officialPyqPrintedNumberPlace(sectionPaper.id, 2, sectionPaper.questions[2]).number, 1)

const { originalCropIsPageFooter, solutionIsOnlyScanPicture } = await import('../src/utils/officialPyqLocalQuality.js')
assert.equal(
  originalCropIsPageFooter({
    text: '\\includegraphics{/api/official-pyq/original/crops/opyq-1-p18-abcd.png?page=18&x0=0.11&y0=0.8689&x1=0.91&y1=0.9027}',
  }),
  true,
)
assert.equal(
  originalCropIsPageFooter({
    text: '\\includegraphics{/api/official-pyq/original/crops/opyq-1-p18-abcd.png?page=18&x0=0.10&y0=0.7280&x1=0.92&y1=0.8350}',
  }),
  false,
)
assert.equal(
  solutionIsOnlyScanPicture({
    solution: '\\includegraphics{https://cdn.mathpix.com/cropped/abc-17.jpg?height=88&width=594}',
  }),
  true,
)
assert.equal(
  solutionIsOnlyScanPicture({
    solution: 'The path difference is one wavelength.\n\\includegraphics{https://cdn.mathpix.com/cropped/abc-02.jpg?height=80&width=80}',
  }),
  false,
)

const { ocrBodyMatchesStoredStem, ocrQuestionBodyForCard } = await import('../src/utils/extendTruncatedStem.js')
const reactionStem =
  'Choose the correct option(s) for the following reaction sequence\nConsider Q, R and S as major products'
const goldThenReaction = [
  '\\item[6.] The cyanide process of gold extraction involves leaching out gold from its ore with CN. Choose the correct option(s)',
  'A. Z is Zn',
  '\\item[8.] Choose the correct option(s) for the following reaction sequence',
  'Consider Q, R and S as major products',
  '\\item[A.] Q and R',
].join('\n')
assert.equal(
  ocrBodyMatchesStoredStem(
    'out gold from its ore with CN in the presence of Q. Choose the correct option(s)',
    reactionStem,
  ),
  false,
  'a later copy of the opening words is the previous question, not this one',
)
const reactionBody = ocrQuestionBodyForCard(reactionStem, goldThenReaction)
assert.match(String(reactionBody), /following reaction sequence/)
assert.doesNotMatch(String(reactionBody).slice(0, 80), /gold from its ore/)

const { stemWithoutPrintedNumber, stemWithoutOwnOptionLines } = await import('../src/utils/officialPyqCardTidy.js')
assert.equal(
  stemWithoutPrintedNumber(
    { text: '*Q. 2 A ball is thrown from ground at an angle.', printedNumber: 10 },
    '',
  ),
  'A ball is thrown from ground at an angle.',
)
const aqua = {
  text: 'With reference to aqua regia, choose the correct option(s)\n\\item[A.] yellow colour\n\\item[B.] mixed acids\n\\item[C.] oxidation state\n\\item[D.] nitrogen dioxide',
  options: ['yellow colour', 'mixed acids', 'oxidation state', 'nitrogen dioxide'],
}
assert.equal(stemWithoutOwnOptionLines(aqua), 'With reference to aqua regia, choose the correct option(s)')

console.log('2019 P2 paragraph-pair tests passed')
