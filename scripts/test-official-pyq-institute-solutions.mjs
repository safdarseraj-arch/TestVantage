/**
 * Institute solutions (Allen, Resonance, FIITJEE…) added to an Official PYQ paper.
 *   The institute layout repeats each question with its options, then "Ans." and "Sol.": only the
 *   answer and the solution are taken, per subject when the numbering restarts; page headers,
 *   section instructions and paragraphs never end up in a solution.
 *   The official key wins: a printed or admin answer is never changed; a different institute
 *   answer is listed in the Quality check. Solutions fill only empty or AI ones.
 *   Each stem is checked against the institute's copy (no Gemini).
 *   Hybrid AI then fills tags only; Publish carries the answer and solution to students.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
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
if (typeof globalThis.sessionStorage === 'undefined') {
  const store = new Map()
  globalThis.sessionStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  }
}
if (typeof globalThis.window === 'undefined') globalThis.window = globalThis

const {
  instituteCardNotes,
  cleanInstituteSolutionBody,
  peelGluedNextPassageFromSolution,
  healInstituteSolutionMath,
  instituteSolutionDirtyReason,
  instituteSolutionIsUsable,
  instituteSolutionLooksLikeRawPdf,
  instituteSolutionLooksPoorForStudents,
  mergeInstituteSolutionReads,
  pdfTextIsMathFontJunk,
  preferredInstituteQuestion,
  instituteStemOnly,
  instituteTextDifference,
  normalizeInstituteAnswer,
  pickInstituteSolutionsText,
  readInstituteSolutions,
  salvageInstituteSolutionBody,
} = await import('../src/utils/instituteSolutionsParse.js')
const {
  applyInstituteSolutionsToOfficialPyqPaper,
  injectInstituteSolutionFigure,
  instituteResultNote,
  instituteSolutionHasFigure,
  keepInstitutePicturesLocal,
  maybeRebuildPendingFromSolutionsOcr,
  rebuildOfficialPyqFromInstituteSolutionsOcr,
  shouldPreferInstituteRebuildOverPaperSplit,
} = await import('../src/utils/officialPyqInstituteSolutions.js')
const { officialPyqQuestionsHaveCrossSubjectReprints } = await import('../src/utils/pyqGeminiExtract.js')
const { mathDrawFailure } = await import('../src/utils/mathDrawCheck.js')
const { addOfficialPyqPendingPaper, clearOfficialPyqPendingPapers, getOfficialPyqPendingPaper, updateOfficialPyqPendingPaper } =
  await import('../src/utils/officialPyqPendingStore.js')
const { publishOfficialPyqPaper, pendingQuestionToPyqItem } = await import('../src/utils/officialPyqApproval.js')
const { applyHybridPatchToCard, hybridFillRequestForQuestion, officialPyqCardTagsOnly } = await import(
  '../src/utils/officialPyqPendingFill.js'
)
const { localOfficialPyqQualityCheck } = await import('../src/utils/officialPyqLocalQuality.js')
const { mathpixPictureLinksOfPaper } = await import('../src/utils/mathpixLocalPictures.js')
const { copyAnswersOntoCanonical } = await import('../src/utils/officialPyqLocalReparse.js')
const { applyEndAnswerSection, readAnswerFileSection } = await import('../src/utils/printedEndSolutions.js')
const { clearImportedPyqs, loadImportedPyqs } = await import('../src/utils/pyqStore.js')
const { clearQuestionBank } = await import('../src/utils/questionBank.js')

const ALLEN = fs.readFileSync(new URL('./fixtures/institute-solutions-allen-mathpix.txt', import.meta.url), 'utf8')
const FIITJEE = fs.readFileSync(new URL('./fixtures/institute-solutions-fiitjee-mathpix.txt', import.meta.url), 'utf8')
const PICTURE = 'https://cdn.mathpix.com/cropped/1111aaaa-2222-3333-4444-555566667777-02.jpg?height=200&width=300&top_left_y=400&top_left_x=500'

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

function login(role) {
  sessionStorage.setItem('testvantage-session', JSON.stringify({ role, email: `${role}@test`, name: role, loggedInAt: 1 }))
}

const PHYS = 'physics'
const CHEM = 'chemistry'
const MATH = 'mathematics'

/** The paper as split from the official PDF: the same questions the institute repeats. */
function paperCards() {
  return [
    {
      text: 'A block of mass $2 \\mathrm{~kg}$ is placed on a rough horizontal surface with coefficient of friction 0.4. A horizontal force of $10 \\mathrm{~N}$ acts on it. The acceleration of the block is',
      options: ['$1 \\mathrm{~m} / \\mathrm{s}^{2}$', '$3 \\mathrm{~m} / \\mathrm{s}^{2}$', '$5 \\mathrm{~m} / \\mathrm{s}^{2}$', '$0$'],
      answerSource: 'unknown',
    },
    {
      text: 'A ball is thrown vertically upward with speed $20 \\mathrm{~m} / \\mathrm{s}$. The maximum height reached by the ball is (take $g=10 \\mathrm{~m} / \\mathrm{s}^{2}$ )',
      options: ['$10 \\mathrm{~m}$', '$20 \\mathrm{~m}$', '$30 \\mathrm{~m}$', '$40 \\mathrm{~m}$'],
      correctIndex: 1,
      answerSource: 'from_paper',
      solution: 'Using energy conservation the height is 20 m.\nAnswer: (B)',
      solutionSource: 'hybrid_ai',
    },
    {
      text: 'Two identical charges of $5 \\mu \\mathrm{C}$ are kept $30 \\mathrm{~cm}$ apart in air. The force between them is',
      options: ['$1.5 \\mathrm{~N}$', '$2.5 \\mathrm{~N}$', '$3.5 \\mathrm{~N}$', '$4.5 \\mathrm{~N}$'],
      correctIndex: 1,
      answerSource: 'from_paper',
    },
    {
      text: 'A wire of resistance is stretched uniformly to twice its',
      options: ['$2 \\Omega$', '$4 \\Omega$', '$8 \\Omega$', '$16 \\Omega$'],
      correctIndex: 3,
      answerSource: 'from_paper',
    },
    {
      text: 'Which of the following physical quantities are vector quantities?',
      options: ['Velocity', 'Speed', 'Force', 'Work'],
      questionType: 'multiple_correct',
    },
    { text: 'The value of $x$ satisfying the equation $2 x=4.5$ is', options: [], questionType: 'numerical' },
  ]
    .map((q, i) => ({ ...q, subject: PHYS, printedNumber: i + 1 }))
    .concat(
      [
        {
          text: 'The number of moles present in $22 \\mathrm{~g}$ of carbon dioxide gas is',
          options: ['0.25', '0.5', '1', '2'],
          correctIndex: 1,
          answerSource: 'from_paper',
          solution: 'Printed on the paper: $n=22 / 44=0.5$',
          solutionSource: 'from_paper',
        },
        {
          text: 'The work done by the gas in kilojoule is closest to',
          passageText:
            'One mole of an ideal monatomic gas expands isothermally at $300 \\mathrm{~K}$ against a constant external pressure.',
          passageGroup: 'chem-p1',
          options: [],
          questionType: 'numerical',
        },
        {
          text: 'The pH of a $10^{-3} \\mathrm{M}$ aqueous hydrochloric acid solution at $25^{\\circ} \\mathrm{C}$ is',
          options: [],
          questionType: 'numerical',
          correctInteger: 2,
          answerSource: 'hybrid_ai',
          solution: 'pH is 2.\nAnswer: 2',
          solutionSource: 'hybrid_ai',
        },
        {
          text: 'Which of the following is an example of an amphoteric oxide?',
          options: ['$\\mathrm{Al}_{2} \\mathrm{O}_{3}$', '$\\mathrm{Na}_{2} \\mathrm{O}$', '$\\mathrm{SO}_{3}$', '$\\mathrm{CaO}$'],
          correctIndex: 0,
          answerSource: 'admin_edit',
          adminEdited: true,
          adminEditedAt: 1,
          solution: 'My own working: $\\mathrm{Al}_{2} \\mathrm{O}_{3}$ is amphoteric.',
          solutionSource: 'manual',
        },
        {
          text: 'The hybridisation of carbon in methane is',
          options: ['sp', '$\\mathrm{sp}^{2}$', '$\\mathrm{sp}^{3}$', '$\\mathrm{dsp}^{2}$'],
        },
      ].map((q, i) => ({ ...q, subject: CHEM, printedNumber: i + 1 })),
    )
    .concat(
      [
        { text: 'If $f(x)=x^{2}+1$, then the value of $f^{\\prime}(3)$ is', options: ['3', '6', '9', '12'] },
        { text: 'The number of solutions of $\\sin x=0$ in the closed interval $[0,2 \\pi]$ is', options: [], questionType: 'numerical' },
      ].map((q, i) => ({ ...q, subject: MATH, printedNumber: i + 1 })),
    )
    .map((q, i) => ({ ...q, id: `inst-q${i + 1}`, pyqSlot: i + 1, questionType: q.questionType || 'single' }))
}

function newPaper(extra = {}) {
  return addOfficialPyqPendingPaper({
    exam: 'jee-advanced',
    year: 2024,
    session: 'Paper 1',
    paperLabel: 'JEE Advanced 2024 Paper 1 (institute fixture)',
    paperId: `jee-advanced-2024-p1-institute-${Math.random().toString(36).slice(2, 8)}`,
    sourceLabel: 'Official (test fixture)',
    questions: paperCards(),
    ...extra,
  })
}

function resetAll() {
  clearOfficialPyqPendingPapers()
  clearImportedPyqs()
  clearQuestionBank()
}

await test('answer values as institutes print them', () => {
  const cases = [
    ['(B)', 'B'],
    ['(A,C)', 'A, C'],
    ['(A), (C) and (D)', 'A, C, D'],
    ['ACD', 'A, C, D'],
    ['\\((\\mathrm{B})\\)', 'B'],
    ['is (c)', 'C'],
    ['2.25', '2.25'],
    ['(6)', '6'],
    ['[0.50 - 0.60]', '[0.50 to 0.60]'],
    ['2.20 to 2.30', '[2.20 to 2.30]'],
    ['4 m/s', '4'],
    ['0.5 OR 0.75', '0.5 OR 0.75'],
    ['Bonus', 'Bonus'],
    ['bonus', 'Bonus'],
    ['Sol. Bonus marks to all students', 'Bonus'],
    ['Marks to all', 'Bonus'],
    ['Zero marks to all', 'Dropped'],
    ['(Dropped)', 'Dropped'],
    ['Dropped', 'Dropped'],
    ['-5246.50', '-5246.50'],
    ['Sol. -5246.50', '-5246.50'],
    ['\u22122.5', '-2.5'],
    ['-0.25 OR 0.25', '-0.25 OR 0.25'],
    ['[-1.5 to -0.5]', '[-1.5 to -0.5]'],
    [': 2.25', '2.25'],
    ['= 7', '7'],
    ['- 4', '4'],
    ['- (B)', 'B'],
    ['(A) → (P, Q); (B) → (R)', ''],
    ['(1, 2, 4)', 'A, B, D'],
    ['1, 2, 4', 'A, B, D'],
    ['1, 2', '[1 to 2]'],
  ]
  for (const [raw, want] of cases) assert.equal(normalizeInstituteAnswer(raw), want, raw)
})

await test('JA 2020 P2: "Sol. Bonus marks to all students" marks the card bonus; "Sol. -5246.50" keeps its minus', () => {
  const text = `\\section*{PART I: PHYSICS}
*Q.1 A particle of mass m moves in a circular orbit. The value of n is ____
Sol. Bonus marks to all students
*Q.2 A wire of length L carries a current. The value of x is ____
Sol. 2.50
Working for the wire question is long enough to keep here.
\\section*{PART II: CHEMISTRY}
*Q.1 The enthalpy of combustion of the compound in kJ per mol is ____
Sol. -5246.50
Hess law with the given enthalpies of formation gives the value.
*Q.2 The number of moles of gas formed is ____
Sol.-3
Negative because gas is consumed in this step.`
  const read = readInstituteSolutions(text, { institute: 'FIITJEE' })
  assert.equal(read.entries.get('physics:1')?.answer, 'Bonus')
  assert.doesNotMatch(String(read.entries.get('physics:1')?.solution || ''), /onus marks/)
  assert.equal(read.entries.get('physics:2')?.answer, '2.50')
  assert.equal(read.entries.get('chemistry:1')?.answer, '-5246.50')
  assert.match(String(read.entries.get('chemistry:1')?.solution || ''), /Hess law/)
  assert.doesNotMatch(String(read.entries.get('chemistry:1')?.solution || ''), /^-?5246/)
  assert.equal(read.entries.get('chemistry:2')?.answer, '-3')

  resetAll()
  const cards = [
    { text: 'A particle of mass m moves in a circular orbit. The value of n is', subject: PHYS, printedNumber: 1, questionType: 'integer' },
    { text: 'A wire of length L carries a current. The value of x is', subject: PHYS, printedNumber: 2, questionType: 'numerical' },
    { text: 'The enthalpy of combustion of the compound in kJ per mol is', subject: CHEM, printedNumber: 1, questionType: 'numerical' },
    { text: 'The number of moles of gas formed is', subject: CHEM, printedNumber: 2, questionType: 'integer' },
  ].map((q, i) => ({ ...q, options: [], id: `bonus-q${i + 1}`, pyqSlot: i + 1 }))
  const id = newPaper({ questions: cards }).id
  const result = applyInstituteSolutionsToOfficialPyqPaper(id, text, { institute: 'FIITJEE' })
  assert.equal(result.ok, true, result.error)
  const q = getOfficialPyqPendingPaper(id).questions
  assert.equal(q[0].bonusMarksToAll, true)
  assert.equal(q[0].correctNumerical, undefined)
  assert.equal(q[0].correctInteger, undefined)
  assert.equal(q[0].answerSource, 'institute')
  assert.equal(Number(q[1].correctNumerical), 2.5)
  assert.equal(Number(q[2].correctNumerical), -5246.5)
  assert.equal(Number(q[3].correctInteger ?? q[3].correctNumerical), -3)
  assert.ok(!result.noAnswer?.includes?.(1), `noAnswer: ${JSON.stringify(result.noAnswer)}`)
  const lines = localOfficialPyqQualityCheck(getOfficialPyqPendingPaper(id)).lines
  assert.ok(!lines.some((l) => /^Go to Q 1\b.*No answer/i.test(l)), lines.join(' | '))
  resetAll()
})

await test('Allen layout: answer and solution per question, repeated question kept apart', () => {
  const read = readInstituteSolutions(ALLEN, { institute: 'Allen' })
  assert.ok(read)
  assert.equal(read.layout, 'repeated_questions')
  assert.deepEqual(read.subjects, [PHYS, CHEM, MATH])
  assert.deepEqual([...read.entries.keys()], [
    'physics:1', 'physics:2', 'physics:3', 'physics:4', 'physics:5', 'physics:6',
    'chemistry:1', 'chemistry:2', 'chemistry:3', 'chemistry:4',
    'mathematics:1', 'mathematics:2',
  ])
  const e = (k) => read.entries.get(k)
  assert.deepEqual(
    [...read.entries.values()].map((x) => x.answer),
    ['A', 'B', 'C', 'D', 'A, C', '2.25', 'B', '[0.50 to 0.60]', '3', 'A', 'B', '3'],
  )
  assert.match(e('physics:1').solution, /^Friction \$f=\\mu m g/)
  assert.match(e('physics:1').solution, /1\. Find the friction first\.\n2\. Then \$a=/, 'numbered steps stay in the solution')
  assert.match(e('physics:2').solution, /cdn\.mathpix\.com\/cropped\/1111aaaa/, 'the solution keeps its picture')
  assert.match(e('physics:6').solution, /^\$x=\\frac\{4\.5\}\{2\}=2\.25\$$/)
  assert.match(e('chemistry:1').solution, /^Molar mass/)
  assert.match(e('chemistry:2').solution, /^\$W=P_/, '"Sol^n." is a solution mark')
  assert.match(e('mathematics:1').solution, /^\$f\^\{\\prime\}\(x\)=2 x\$/)
  for (const [key, entry] of read.entries) {
    assert.doesNotMatch(entry.solution, /\(A\)\s|\(B\)\s|Ans\.|Answer:/, `${key}: no options or answer line in the solution`)
    assert.doesNotMatch(
      entry.solution,
      /ALLEN|www\.|Corporate|Page 3|Toll Free|This section contains|Full Marks|PARAGRAPH|ideal monatomic/,
      `${key}: no page furniture, instructions or paragraph`,
    )
    assert.doesNotMatch(entry.question, /ALLEN|www\.|This section contains/, `${key}: clean question copy`)
  }
  assert.match(e('physics:4').question, /^A wire of resistance \$4 \\Omega\$ is stretched uniformly to twice its original length/)
  assert.match(e('physics:4').question, /\(D\) \$16 \\Omega\$$/)
  assert.equal(instituteStemOnly(e('physics:4').question), 'A wire of resistance $4 \\Omega$ is stretched uniformly to twice its original length. Its new resistance is')
  assert.match(e('mathematics:1').question, /^If \$f\(x\)=x\^\{2\}\+1\$/, '"Q.1" number is taken off')
})

await test('a question whose "Ans." Mathpix lost does not end up in the previous solution', () => {
  const text = [
    '1. The first question asks about a falling stone near the ground?',
    '(A) one (B) two (C) three (D) four',
    'Ans. (A)',
    'Sol. The stone falls freely under gravity.',
    '2. The second question asks about a rolling sphere on an incline?',
    '(A) one (B) two (C) three (D) four',
    'The sphere rolls without slipping, so friction does no work.',
    '3. The third question asks about a spinning disc and its torque?',
    'Ans. (C)',
    'Sol. Torque equals moment of inertia times angular acceleration.',
  ].join('\n')
  const read = readInstituteSolutions(text)
  assert.deepEqual([...read.entries.keys()], ['#0:1', '#0:3'])
  assert.doesNotMatch(read.entries.get('#0:1').solution, /second question/)
})

await test('a file with answers and solutions only is read as an answer file', () => {
  const read = readInstituteSolutions('ANSWER KEY\n1. (B) 2. (C) 3. 7 4. (A)')
  assert.equal(read.layout, 'answers_only')
  assert.equal(read.entries.size, 4)
})

await test('text check: same question passes, LaTeX spelling does not matter, a cut stem differs', () => {
  const card = { text: 'A ball of mass $2 \\mathrm{~kg}$ moves with speed $\\frac{1}{2} \\mathrm{~m} / \\mathrm{s}$ on a smooth floor', options: ['1', '2'] }
  assert.equal(instituteTextDifference(card, 'A ball of mass $2\\,kg$ moves with speed $\\tfrac{1}{2}\\, m/s$ on a smooth floor\n(A) 1\n(B) 2').differs, false)
  const cut = instituteTextDifference({ ...card, text: 'A ball of mass moves on a' }, card.text)
  assert.equal(cut.differs, true)
  assert.ok(cut.missingWords.includes('speed'))
  const number = instituteTextDifference({ ...card, text: card.text.replace('2 \\mathrm{~kg}', '3 \\mathrm{~kg}') }, `${card.text}\n(A) 12.5`)
  assert.equal(number.differs, true)
  assert.ok(number.missingNumbers.includes('12.5'))
  assert.equal(instituteTextDifference(card, 'Too short'), null)
})

let paperId = ''
await test('official key wins; empty or AI answers and solutions are filled; text differences found', () => {
  resetAll()
  paperId = newPaper().id
  const result = applyInstituteSolutionsToOfficialPyqPaper(paperId, ALLEN, { institute: '  Allen ', fileName: 'allen-2024-p1.pdf' })
  assert.equal(result.ok, true, result.error)
  const q = getOfficialPyqPendingPaper(paperId).questions
  // Q1: no answer → institute answer and solution.
  assert.equal(q[0].correctIndex, 0)
  assert.equal(q[0].answerSource, 'institute')
  assert.equal(q[0].answerInstitute, 'Allen')
  assert.equal(q[0].solutionSource, 'institute')
  assert.equal(q[0].solutionInstitute, 'Allen')
  assert.match(q[0].solution, /^Friction/)
  // Q2: printed answer agrees; the AI solution is replaced.
  assert.equal(q[1].correctIndex, 1)
  assert.equal(q[1].answerSource, 'from_paper')
  assert.equal(q[1].solutionSource, 'institute')
  assert.equal(q[1].instituteAnswerDisagrees, undefined)
  // Q3: official B, institute C → B kept, disagreement noted, the institute's solution (which reaches C) is not used.
  assert.equal(q[2].correctIndex, 1)
  assert.equal(q[2].answerSource, 'from_paper')
  assert.equal(q[2].instituteAnswerDisagrees, 'C')
  assert.equal(q[2].solution, undefined)
  // Q4: printed answer, no solution → institute solution; the stem was cut short.
  assert.equal(q[3].solutionSource, 'institute')
  assert.match(q[3].instituteQuestionText, /twice its original length/)
  // Q5, Q6: one-or-more and numerical answers.
  assert.deepEqual(q[4].correctIndices, [0, 2])
  assert.equal(q[5].correctNumerical, 2.25)
  // Chemistry restarts at 1: Q1 printed answer and printed solution stay.
  assert.equal(q[6].solutionSource, 'from_paper')
  assert.match(q[6].solution, /^Printed on the paper/)
  // Paragraph question: band answer.
  assert.equal(q[7].correctNumerical, 0.55)
  assert.equal(q[7].numericalTolerance, 0.05)
  // An AI answer is not the official key: the institute's replaces it.
  assert.equal(q[8].correctNumerical, 3)
  assert.equal(q[8].correctInteger, undefined)
  assert.equal(q[8].answerSource, 'institute')
  assert.equal(q[8].solutionSource, 'institute')
  // Admin-edited answer and hand-written solution stay.
  assert.equal(q[9].correctIndex, 0)
  assert.equal(q[9].answerSource, 'admin_edit')
  assert.match(q[9].solution, /^My own working/)
  assert.equal(q[9].solutionSource, 'manual')
  // Not in the file.
  assert.equal(q[10].answerSource, undefined)
  // Mathematics restarts at 1.
  assert.equal(q[11].correctIndex, 1)
  assert.equal(q[12].correctNumerical, 3)

  assert.equal(result.answers, 7)
  assert.equal(result.solutions, 9)
  assert.deepEqual(result.disagreements, [{ n: 3, institute: 'C', official: 'B' }])
  assert.deepEqual(result.notFound, [11])
  assert.deepEqual(result.textDiffers, [4])
  assert.deepEqual(result.noAnswer, [])
  assert.equal(result.byContent, 12)
  assert.equal(result.byNumber, 0)
  assert.deepEqual(result.unmatched, [])
  assert.deepEqual(result.unsure, [])
  const saved = getOfficialPyqPendingPaper(paperId).instituteSolutions
  assert.equal(saved.institute, 'Allen')
  assert.equal(saved.fileName, 'allen-2024-p1.pdf')
  assert.deepEqual(saved.disagreements, [3])

  const note = instituteResultNote(result, { institute: 'Allen', fileName: 'allen-2024-p1.pdf', pictures: { kept: 1, failed: 0 }, pdfStored: true })
  assert.match(note, /7 answer\(s\) filled, 9 solution\(s\) filled/)
  assert.match(note, /Matched 12 question\(s\) by wording and 0 by number; 0 institute question\(s\) not matched; 0 not sure\./)
  assert.match(note, /1 answer\(s\) differ from the official key — the official answer is kept/)
  assert.match(note, /Q3: institute C, official B/)
  assert.match(note, /Not found in the file: Q 11\./)
  assert.match(note, /Question text differs from the institute copy on Q 4/)
  assert.match(note, /1 solution picture\(s\) kept/)
})

await test('the same file again changes nothing', () => {
  const again = applyInstituteSolutionsToOfficialPyqPaper(paperId, ALLEN, { institute: 'Allen' })
  assert.equal(again.ok, true, again.error)
  assert.equal(again.answers, 0)
  assert.equal(again.solutions, 0)
  assert.deepEqual(again.disagreements.map((d) => d.n), [3])
})

await test('Quality check lists the disagreement and the text difference, and drops them once fixed', () => {
  const paper = getOfficialPyqPendingPaper(paperId)
  const lines = localOfficialPyqQualityCheck(paper).lines
  assert.ok(lines.includes('Go to Q 3. Institute says C, official key says B — check.'), lines.join(' | '))
  assert.ok(lines.includes('Go to Q 4. Question text differs from the institute copy — check against the original.'), lines.join(' | '))
  assert.deepEqual(instituteCardNotes(paper.questions[2]).answer, { said: 'C', official: 'B' })
  const fixed = paper.questions.map((q, i) => {
    if (i === 2) return { ...q, correctIndex: 2 }
    if (i === 3) return { ...q, text: instituteStemOnly(q.instituteQuestionText) }
    return q
  })
  const after = localOfficialPyqQualityCheck({ ...paper, questions: fixed }).lines
  assert.ok(!after.some((l) => /Institute says|institute copy/.test(l)), after.join(' | '))
})

await test('Hybrid AI: institute answer and solution are kept, so the card gets tags only', () => {
  const q = getOfficialPyqPendingPaper(paperId).questions
  assert.equal(officialPyqCardTagsOnly(q[0]), true, 'institute answer + institute solution')
  assert.equal(officialPyqCardTagsOnly(q[1]), true, 'printed answer + institute solution')
  assert.equal(officialPyqCardTagsOnly(q[2]), false, 'printed answer, no solution')
  assert.equal(hybridFillRequestForQuestion(q[0], 'jee-advanced', { tagsOnly: true }).tags_only, true)
  const patched = applyHybridPatchToCard(q[0], { correctIndex: 3, solution: 'AI says D.\nAnswer: D', chapter: 'Laws of Motion' })
  assert.equal(patched.correctIndex, 0)
  assert.equal(patched.answerSource, 'institute')
  assert.match(patched.solution, /^Friction/)
  assert.equal(patched.solutionSource, 'institute')
  assert.equal(patched.chapter, 'Laws of Motion')
})

await test('Publish carries the institute answer and solution to students', () => {
  const paper = getOfficialPyqPendingPaper(paperId)
  const item = pendingQuestionToPyqItem(paper, paper.questions[0], 0)
  assert.equal(item.correctIndex, 0)
  assert.match(item.solution, /^Friction/, 'shown as is, with no AI label')
  assert.equal(item.solutionSource, 'institute')
  login('admin')
  const approvedPaper = newPaper({ status: 'approved' })
  const filled = applyInstituteSolutionsToOfficialPyqPaper(approvedPaper.id, ALLEN, { institute: 'Allen' })
  assert.equal(filled.ok, true, filled.error)
  updateOfficialPyqPendingPaper(approvedPaper.id, { adminFacts: { confirmedAt: Date.now(), confirmedBy: 'test' } })
  const pub = publishOfficialPyqPaper(approvedPaper.id)
  assert.equal(pub.ok, true, pub.errors?.join(' '))
  const rows = loadImportedPyqs().filter((r) => r.paperId === approvedPaper.paperId)
  assert.equal(rows.length, 13)
  const first = rows.find((r) => Number(r.pyqSlot) === 1)
  assert.equal(first.correctIndex, 0)
  assert.match(first.solution, /^Friction/)
  assert.equal(first.answerSource, 'institute')
  const locked = applyInstituteSolutionsToOfficialPyqPaper(approvedPaper.id, ALLEN, { institute: 'Allen' })
  assert.equal(locked.ok, false)
  assert.match(locked.error, /Unpublish first/)
})

await test('works on an Approved paper; refused for other papers and without a name or a match', () => {
  resetAll()
  login('admin')
  const id = newPaper({ status: 'approved' }).id
  const done = applyInstituteSolutionsToOfficialPyqPaper(id, ALLEN, { institute: 'Resonance' })
  assert.equal(done.ok, true, done.error)
  assert.equal(getOfficialPyqPendingPaper(id).status, 'approved')
  assert.equal(getOfficialPyqPendingPaper(id).questions[0].answerSource, 'institute')
  assert.equal(getOfficialPyqPendingPaper(id).questions[0].solutionInstitute, 'Resonance')
  assert.match(applyInstituteSolutionsToOfficialPyqPaper(id, ALLEN, { institute: ' ' }).error, /institute name/)
  const noMatch = applyInstituteSolutionsToOfficialPyqPaper(id, '41. Q text here?\nAns. (A)\nSol. working\n42. Q text?\nAns. (B)\nSol. more', {
    institute: 'Allen',
  })
  assert.equal(noMatch.ok, false)
  assert.match(noMatch.error, /none of its questions matched a question on this paper \(by wording or by number\)/)
  const other = addOfficialPyqPendingPaper({ paperKind: 'other', paperName: 'Allen Major Test', exam: 'jee-main', year: 2026, questions: paperCards() })
  assert.match(applyInstituteSolutionsToOfficialPyqPaper(other.id, ALLEN, { institute: 'Allen' }).error, /Official PYQ papers/)
})

await test('the exam\'s own answer file still overwrites as before', () => {
  const read = readAnswerFileSection('ANSWER KEY\n1. (B) 2. (C)')
  const out = applyEndAnswerSection([{ printedNumber: 1, correctIndex: 0, answerSource: 'institute' }, { printedNumber: 2 }], read)
  assert.equal(out[0].correctIndex, 1)
  assert.equal(out[0].answerSource, 'from_paper')
  assert.equal(out[1].correctIndex, 2)
})

await test('a missing Sol. drawing is put back as includegraphics (empty $ $ $$ hole)', () => {
  const crop = '/api/official-pyq/original/crops/opyq-x-institute-p3-abc.png?page=3&x0=0.1&y0=0.2&x1=0.4&y1=0.5'
  const raw =
    'Also $\\mathrm{q}=2 \\Rightarrow \\mathrm{~S}(\\mathrm{p}, 2)$ $ $ $ $$\\mathrm{T}: \\frac{\\sqrt{3} x}{6}=1$$'
  assert.equal(instituteSolutionHasFigure(raw), false)
  const next = injectInstituteSolutionFigure(raw, crop)
  assert.match(next, /\\includegraphics\{\/api\/official-pyq\/original\/crops\/opyq-x-institute-p3-abc\.png/)
  assert.match(next, /\$\$\\mathrm\{T\}:/)
  assert.equal(instituteSolutionHasFigure(next), true)
  assert.equal(injectInstituteSolutionFigure(next, crop), next)
})

await test('figure-only chemistry Sol. with several drawings is kept', () => {
  const sol = [
    '\\includegraphics{https://cdn.mathpix.com/cropped/x-30.jpg?height=158&width=663&top_left_y=2267&top_left_x=385}',
    '\\includegraphics{https://cdn.mathpix.com/cropped/x-31.jpg?height=161&width=702&top_left_y=255&top_left_x=383}',
    '\\includegraphics{https://cdn.mathpix.com/cropped/x-31.jpg?height=158&width=593&top_left_y=435&top_left_x=385}',
  ].join('\n')
  assert.equal(instituteSolutionLooksPoorForStudents(sol), false)
})

await test('booklet-as-paper keeps institute Sol. Mathpix links for local crops', () => {
  const picture = 'https://cdn.mathpix.com/cropped/6b8031a5-d7d4-4570-987a-d0b6d84e7400-30.jpg?height=158&width=663&top_left_y=2267&top_left_x=385'
  const paper = {
    notes: 'Extract summary: Rebuilt 90 questions from institute solutions OCR (FIITJEE) · 90 answers · 90 solutions',
    instituteSolutions: { rebuiltFromOcr: true },
    questions: Array.from({ length: 30 }, (_, i) => ({
      text: 'Q' + (i + 1),
      solution: i === 0 ? ('See \\includegraphics{' + picture + '}') : 'words enough here for a prose solution about the answer choice',
      solutionSource: 'institute',
    })),
  }
  assert.deepEqual(mathpixPictureLinksOfPaper(paper), [picture])
})

await test('institute pictures are kept from the institute PDF, never cut from the original', async () => {
  const paper = {
    questions: [
      { text: 'Q', solution: `See ![](${PICTURE})`, solutionSource: 'institute' },
      { text: 'Q2', instituteQuestionText: `copy ![](${PICTURE.replace('-02', '-03')})` },
    ],
  }
  assert.deepEqual(mathpixPictureLinksOfPaper(paper), [])
  const realFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) })
    if (String(url).includes('/institute/mathpix-crops')) {
      return new Response(JSON.stringify({ ok: true, crops: { [PICTURE]: '/api/official-pyq/original/crops/x.png' }, skipped: ['https://cdn.mathpix.com/cropped/other-01.jpg?x=1'] }))
    }
    return new Response(JSON.stringify({ ok: true, saved: 1, kept: 0, failed: [] }))
  }
  try {
    const kept = await keepInstitutePicturesLocal('opyq-x', [PICTURE, 'https://cdn.mathpix.com/cropped/other-01.jpg?x=1'], { pdfStored: true })
    assert.deepEqual(kept, { kept: 2, failed: 0 })
    assert.match(calls[0].url, /\/api\/official-pyq\/original\/opyq-x\/institute\/mathpix-crops$/)
    assert.match(calls[1].url, /mathpix-picture\/keep$/)
    assert.deepEqual(calls[1].body.urls, ['https://cdn.mathpix.com/cropped/other-01.jpg?x=1'])
  } finally {
    globalThis.fetch = realFetch
  }
})

await test('a re-parse of the paper keeps the institute notes on the card', () => {
  const old = { questionNumber: 3, text: 'old', correctIndex: 1, answerSource: 'from_paper', instituteAnswerDisagrees: 'C', solutionInstitute: 'Allen', solution: 'x', solutionSource: 'institute' }
  const [next] = copyAnswersOntoCanonical([{ questionNumber: 3, text: 'new' }], [old])
  assert.equal(next.instituteAnswerDisagrees, 'C')
  assert.equal(next.solutionInstitute, 'Allen')
  assert.equal(next.solutionSource, 'institute')
})

/** The institute's answer for each card as printed (null: not in the file). */
const PRINTED_ANSWERS = ['(A)', '(B)', '(C)', '(D)', '(A,C)', '2.25', '(B)', '[0.50 - 0.60]', '3', '(A)', null, '(B)', '3']

/**
 * An institute file built from the paper's own cards, in the institute's order and numbering.
 * @param {{ order?: number[], straight?: boolean, subjectLines?: boolean, options?: Record<number, string[]>, answers?: Record<number, string>, solutions?: Record<number, string> }} how
 */
function instituteFile(how = {}) {
  const cards = paperCards()
  const order = how.order ?? cards.map((_, i) => i)
  const out = []
  let subject = ''
  let n = 0
  for (const i of order) {
    const q = cards[i]
    const answer = how.answers?.[i] ?? PRINTED_ANSWERS[i]
    if (answer == null) continue
    if (q.subject !== subject) {
      subject = q.subject
      if (how.subjectLines !== false) out.push(`\\section*{${subject.toUpperCase()}}`)
      if (!how.straight) n = 0
    }
    n += 1
    const options = how.options?.[i] ?? q.options
    out.push(`${n}. ${q.text}`)
    options.forEach((o, k) => out.push(`(${'ABCD'[k]}) ${o}`))
    out.push(`Ans. ${answer}`)
    out.push(`Sol. ${how.solutions?.[i] ?? `Working for ${q.id}.`}`)
    out.push('')
  }
  return out.join('\n')
}

/** The cards come out as the per-subject Allen file gives them. */
function assertSameAsAllen(q, result) {
  assert.equal(q[0].correctIndex, 0)
  assert.equal(q[0].answerSource, 'institute')
  assert.equal(q[0].solution, 'Working for inst-q1.')
  assert.equal(q[2].correctIndex, 1, 'official B kept')
  assert.equal(q[2].instituteAnswerDisagrees, 'C')
  assert.deepEqual(q[4].correctIndices, [0, 2])
  assert.equal(q[5].correctNumerical, 2.25)
  assert.equal(q[6].solution, 'Printed on the paper: $n=22 / 44=0.5$')
  assert.equal(q[7].correctNumerical, 0.55)
  assert.equal(q[8].correctNumerical, 3)
  assert.equal(q[8].solution, 'Working for inst-q9.')
  assert.equal(q[9].answerSource, 'admin_edit')
  assert.equal(q[10].answerSource, undefined)
  assert.equal(q[11].correctIndex, 1)
  assert.equal(q[11].solution, 'Working for inst-q12.')
  assert.equal(q[12].correctNumerical, 3)
  assert.equal(q[12].solution, 'Working for inst-q13.')
  assert.deepEqual(result.disagreements.map((d) => d.n), [3])
  assert.deepEqual(result.notFound, [11])
  assert.equal(result.byContent, 12)
  assert.deepEqual(result.unsure, [])
  assert.deepEqual(result.unmatched, [])
}

await test('numbering 1–12 straight through (no subject lines) on a paper that restarts per subject', () => {
  resetAll()
  const id = newPaper().id
  const text = instituteFile({ straight: true, subjectLines: false })
  assert.match(text, /^7\. The number of moles/m, 'chemistry goes on from 7')
  const result = applyInstituteSolutionsToOfficialPyqPaper(id, text, { institute: 'Allen' })
  assert.equal(result.ok, true, result.error)
  assertSameAsAllen(getOfficialPyqPendingPaper(id).questions, result)
  assert.equal(result.byNumber, 0)
})

await test('Chemistry printed first, numbered straight on: matched by wording, not by number', () => {
  resetAll()
  const id = newPaper().id
  const text = instituteFile({ order: [6, 7, 8, 9, 0, 1, 2, 3, 4, 5, 11, 12], straight: true })
  assert.match(text, /^\\section\*\{CHEMISTRY\}\n1\. The number of moles/)
  assert.match(text, /^5\. A block of mass/m)
  const result = applyInstituteSolutionsToOfficialPyqPaper(id, text, { institute: 'Allen' })
  assert.equal(result.ok, true, result.error)
  assertSameAsAllen(getOfficialPyqPendingPaper(id).questions, result)
  const note = instituteResultNote(result, { institute: 'Allen' })
  assert.match(note, /Matched 12 question\(s\) by wording and 0 by number; 0 institute question\(s\) not matched; 0 not sure\./)
})

await test('options in another order: the answer follows the option text; options that do not line up are flagged', () => {
  resetAll()
  const id = newPaper().id
  const cards = paperCards()
  const text = instituteFile({
    options: {
      0: [cards[0].options[1], cards[0].options[3], cards[0].options[0], cards[0].options[2]],
      6: ['0.5', '2', '0.25', '1'],
      11: ['12', '3', '8', '10'],
    },
    answers: { 0: '(C)', 6: '(A)', 11: '(A)' },
    solutions: { 0: 'Friction is 8 N, so $a=1 \\mathrm{~m} / \\mathrm{s}^{2}$, option (C).', 6: 'Moles are 0.5.' },
  })
  const result = applyInstituteSolutionsToOfficialPyqPaper(id, text, { institute: 'Resonance' })
  assert.equal(result.ok, true, result.error)
  const q = getOfficialPyqPendingPaper(id).questions
  assert.equal(q[0].correctIndex, 0, 'institute (C) is the official (A) option')
  assert.equal(q[0].answerSource, 'institute')
  assert.equal(q[0].solution, undefined, 'a solution naming the institute letter is not used')
  assert.equal(q[6].correctIndex, 1)
  assert.equal(q[6].instituteAnswerDisagrees, undefined, 'institute (A) = 0.5 = official (B)')
  assert.deepEqual(result.reordered, [1, 7])
  assert.equal(q[11].correctIndex, undefined, 'options do not line up: no answer')
  assert.equal(q[11].instituteOptionsUnmatched, 'A')
  assert.ok(String(q[11].solution || '').trim(), 'solution is still filled when only the letter answer is blocked')
  assert.equal(q[11].solutionSource, 'institute')
  assert.deepEqual(result.optionsUnmatched, [12])
  assert.deepEqual(result.disagreements, [{ n: 3, institute: 'C', official: 'B' }])
  const lines = localOfficialPyqQualityCheck(getOfficialPyqPendingPaper(id)).lines
  assert.ok(
    lines.includes("Go to Q 12. The institute's options could not be matched to this question's options — its answer (A) was not used; check."),
    lines.join(' | '),
  )
  assert.deepEqual(instituteCardNotes(q[11]).options, { said: 'A' })
  const note = instituteResultNote(result, { institute: 'Resonance' })
  assert.match(note, /options in another order on Q 1, 7; its answers were moved/)
  assert.match(note, /options could not be matched on Q 12 — those answers were not used/)
})

await test('an answer-key-only file is matched by number, per subject segment', () => {
  resetAll()
  const id = newPaper().id
  const result = applyInstituteSolutionsToOfficialPyqPaper(id, 'ANSWER KEY\n1. (A) 2. (B) 3. (B) 4. (D)', { institute: 'FIITJEE' })
  assert.equal(result.ok, true, result.error)
  assert.equal(result.layout, 'answers_only')
  assert.equal(result.byContent, 0)
  assert.equal(result.byNumber, 4)
  const q = getOfficialPyqPendingPaper(id).questions
  assert.equal(q[0].correctIndex, 0)
  assert.equal(q[0].answerSource, 'institute')
  assert.equal(q[2].instituteAnswerDisagrees, undefined)
  assert.equal(q[3].correctIndex, 3)
  assert.equal(q[6].answerSource, 'from_paper', 'chemistry Q1 is not the file\'s Q1')
  assert.match(instituteResultNote(result, { institute: 'FIITJEE' }), /Matched 0 question\(s\) by wording and 4 by number/)
})

await test('wording look-alikes: printed number decides so the institute solution is kept', () => {
  resetAll()
  const lines = (eq) =>
    `The value of the constant $k$ for which the two given straight lines ${eq} are parallel to each other is`
  const paper = addOfficialPyqPendingPaper({
    exam: 'jee-main',
    year: 2024,
    session: 'Shift 1',
    paperLabel: 'JEE Main 2024 (ambiguous fixture)',
    paperId: `jee-main-2024-ambiguous-${Math.random().toString(36).slice(2, 8)}`,
    questions: [
      {
        text: 'A particle moves in a circle of radius $5 \\mathrm{~m}$ with constant speed $10 \\mathrm{~m} / \\mathrm{s}$. Its centripetal acceleration in $\\mathrm{m} / \\mathrm{s}^{2}$ is',
        options: ['10', '20', '30', '40'],
      },
      { text: lines('$2 x+k y=3$ and $4 x+6 y=5$'), options: [], questionType: 'numerical' },
      { text: lines('$k x+2 y=1$ and $3 x+6 y=7$'), options: [], questionType: 'numerical' },
    ].map((q, i) => ({ ...q, id: `amb-${i + 1}`, subject: MATH, printedNumber: i + 1, pyqSlot: i + 1, questionType: q.questionType || 'single' })),
  })
  const text = [
    '1. A particle moves in a circle of radius 5 m with constant speed 10 m/s. Its centripetal acceleration in m/s^2 is',
    '(A) 10 (B) 20 (C) 30 (D) 40',
    'Ans. (B)',
    'Sol. $a=v^{2} / r=100 / 5=20$',
    '2. The value of the constant k for which the two given straight lines are parallel to each other is',
    'Ans. 3',
    'Sol. Equal slopes give $k=3$.',
  ].join('\n')
  const result = applyInstituteSolutionsToOfficialPyqPaper(paper.id, text, { institute: 'Allen' })
  assert.equal(result.ok, true, result.error)
  const q = getOfficialPyqPendingPaper(paper.id).questions
  assert.equal(q[0].correctIndex, 1)
  assert.equal(q[0].solutionSource, 'institute')
  // Printed Q.2 + institute Q.2 agree → keep the institute solution even if Q.3 looks similar.
  assert.equal(q[1].correctNumerical, 3)
  assert.equal(q[1].solutionSource, 'institute')
  assert.match(String(q[1].solution || ''), /Equal slopes|k=3/)
  assert.equal(q[2].correctNumerical, undefined, 'look-alike Q.3 does not steal Q.2')
  assert.equal(q[2].solution, undefined)
  assert.equal(result.unsure.length, 0)
  assert.ok(result.byContent >= 2)
  const note = instituteResultNote(result, { institute: 'Allen' })
  assert.match(note, /Matched \d+ question\(s\) by wording/)
  assert.doesNotMatch(note, /1 not sure/)
})

await test('true unsure (no number agreement) still skips the answer', () => {
  resetAll()
  const paper = addOfficialPyqPendingPaper({
    exam: 'jee-main',
    year: 2024,
    session: 'Shift 2',
    paperLabel: 'JEE Main 2024 (true unsure fixture)',
    paperId: `jee-main-2024-true-unsure-${Math.random().toString(36).slice(2, 8)}`,
    questions: [
      {
        id: 'tu-1',
        pyqSlot: 1,
        printedNumber: 10,
        subject: MATH,
        questionType: 'numerical',
        text: 'The value of the constant $k$ for which the two given straight lines $2 x+k y=3$ and $4 x+6 y=5$ are parallel to each other is',
      },
      {
        id: 'tu-2',
        pyqSlot: 2,
        printedNumber: 11,
        subject: MATH,
        questionType: 'numerical',
        text: 'The value of the constant $k$ for which the two given straight lines $k x+2 y=1$ and $3 x+6 y=7$ are parallel to each other is',
      },
    ],
  })
  const text = [
    'Mathematics',
    'Q.2 The value of the constant k for which the two given straight lines are parallel to each other is',
    'Ans. 3',
    'Sol. Equal slopes give $k=3$.',
  ].join('\n')
  const result = applyInstituteSolutionsToOfficialPyqPaper(paper.id, text, { institute: 'Allen' })
  assert.equal(result.ok, true, result.error)
  const q = getOfficialPyqPendingPaper(paper.id).questions
  // Institute Q.2 does not share a printed number with either card (10 / 11) → unsure, no answers.
  assert.equal(q[0].correctNumerical, undefined)
  assert.equal(q[1].correctNumerical, undefined)
  assert.ok(result.unsure.length >= 1)
})

await test('the matcher on its own: entries without text follow the numbers only while the numbers agree', async () => {
  const { matchInstituteEntries, instituteOptionsOf, instituteOptionOrder, mapInstituteAnswerLetters } = await import(
    '../src/utils/instituteSolutionsMatch.js'
  )
  assert.deepEqual(instituteOptionsOf('Which one?\n(A) sp (B) $\\mathrm{sp}^{2}$\n(C) $\\mathrm{sp}^{3}$\n(D) dsp'), ['sp', '$\\mathrm{sp}^{2}$', '$\\mathrm{sp}^{3}$', 'dsp'])
  const repeatedC = instituteOptionsOf(
    'Which statement(s) is(are) correct?\n\\begin{itemize}\n\\item[(A)] The value of delta e is greater than delta n\n\\item[(B)] delta e is proportional to delta n\n\\item[(C)] delta e lies between 2.0 and 3.0 milliradians\n\\item[(C)] delta e lies between 1.0 and 1.6 milliradians\n\\end{itemize}',
  )
  assert.equal(repeatedC?.filter(Boolean).length, 4)
  assert.match(String(repeatedC?.[2] ?? ''), /2\.0 and 3\.0/)
  assert.match(String(repeatedC?.[3] ?? ''), /1\.0 and 1\.6/)
  const { repairInstituteCardOptions } = await import('../src/utils/instituteSolutionsMatch.js')
  const unglued = repairInstituteCardOptions([
    'The value of delta e is greater than delta n',
    'delta e is proportional to delta n',
    'delta e lies between 2.0 and 3.0 milliradians',
    'delta e lies between 1.0 and 1.6 milliradians delta e is proportional to delta n',
  ])
  assert.equal(unglued?.[3], 'delta e lies between 1.0 and 1.6 milliradians')
  const combination = repairInstituteCardOptions([
    'C and E only',
    'A, D and B only',
    'B, C and E only',
    'C and D only',
  ])
  assert.equal(combination, null, 'a combination choice that ends with another choice stays whole')
  const givenThenNumbered = instituteOptionsOf(
    'Given,\n\\begin{itemize}\n\\item[(A)] n = 5, m = -1\n\\item[(B)] n = 3, l = 2\n\\end{itemize}\nThe maximum number of electrons are :\n(1) 26 and 1\n(2) 4 and 1\n(3) 2 and 4\n(4) 8 and 1',
  )
  assert.deepEqual(givenThenNumbered, ['26 and 1', '4 and 1', '2 and 4', '8 and 1'])
  const smashed = repairInstituteCardOptions([
    'The equation f(x)-3 cos 3x = 0 has at least one solution',
    'The equation f(x)-3 sin 3x = -6/pi has at least one solution',
    '$\\lim_{x \\rightarrow 0} \\frac{x \\int_{0}^{x} f(t) dt}{1-e^{x^{2}}}=-1$\n$\\sin x \\int^{x} f(t) dt$',
    '$\\lim_{x \\rightarrow 0} \\frac{0}{x^{2}}=-1$\n$x \\int^{x} f(t) dt$',
  ])
  assert.doesNotMatch(String(smashed?.[2] ?? ''), /\\sin x/)
  assert.match(String(smashed?.[3] ?? ''), /\\sin x/)
  assert.doesNotMatch(String(smashed?.[3] ?? ''), /\\frac\{0\}/)
  assert.deepEqual(instituteOptionsOf('Pick\n\\begin{enumerate}\n\\item 1\n\\item 2\n\\end{enumerate}'), ['1', '2'])
  assert.equal(instituteOptionsOf('No options here'), null)
  // 2021 P1 Math Q11: (D) parked after \\end{itemize} while (A)–(C) stay inside.
  const trailingD = instituteOptionsOf(
    'TRUE?\n\\begin{itemize}\n\\item[(A)] first\n\\item[(B)] second\n\\item[(C)] third\n\\end{itemize}\n\\end{itemize}\n(D) Sum of the diagonal entries\n\\begin{itemize}\n\\item[] Sol. A, B, D\n',
  )
  assert.equal(trailingD?.filter(Boolean).length, 4)
  assert.match(String(trailingD?.[3] ?? ''), /Sum of the diagonal/)
  assert.doesNotMatch(String(trailingD?.[3] ?? ''), /Sol\./i)
  // Matrix \\end{array} must not cut option A short.
  const matrixOpt = instituteOptionsOf(
    'TRUE?\n\\begin{itemize}\n\\item[(A)] F = PEP and $P^{2}=\\left[\\begin{array}{lll}1 & 0 & 0 \\\\ 0 & 1 & 0 \\\\ 0 & 0 & 1\\end{array}\\right]$\n\\item[(B)] second\n\\item[(C)] third\n\\end{itemize}\n(D) fourth\n',
  )
  assert.match(String(matrixOpt?.[0] ?? ''), /\\end\{array\}/)
  assert.match(String(matrixOpt?.[0] ?? ''), /\\right\]/)
  assert.equal(matrixOpt?.filter(Boolean).length, 4)
  assert.deepEqual(instituteOptionOrder('Q\n(A) $\\mathrm{sp}^{3}$ (B) sp (C) dsp (D) $\\mathrm{sp}^{2}$', ['sp', '$sp^{2}$', '$sp^{3}$', 'dsp']), { order: [2, 0, 3, 1] })
  assert.deepEqual(instituteOptionOrder('Q with pictures only\n(A) ![](https://cdn.mathpix.com/a) (B) ![](https://cdn.mathpix.com/b)', ['x', 'y']), { same: true })
  assert.equal(mapInstituteAnswerLetters('A, D', [2, 0, 3, 1]), 'B, C')
  assert.equal(mapInstituteAnswerLetters('3', [2, 0, 3, 1]), 'D')

  const cards = paperCards()
  const straight = readInstituteSolutions(`${instituteFile({ straight: true, subjectLines: false, order: [6, 7, 8, 9, 0, 1, 2, 3, 4, 5] })}\n11. Ans. (B)\n12. Ans. 3`)
  const plan = matchInstituteEntries(cards, straight)
  assert.equal(plan.byContent, 10)
  assert.equal(plan.numbersAgree, false)
  assert.equal(plan.byNumber, 0, 'the numbers are the institute\'s own: answer-only entries are not guessed')
  assert.deepEqual(plan.unmatched, ['Q.11', 'Q.12'])
})

await test('FIITJEE layout: *Q.3, Ans.. then Sol. (A), *Q8., and a lowercase "answer." in the stem stay questions', () => {
  const read = readInstituteSolutions(FIITJEE, { institute: 'FIITJEE' })
  assert.ok(read)
  assert.equal(read.layout, 'repeated_questions')
  assert.deepEqual(read.subjects, [MATH, PHYS, CHEM])
  assert.deepEqual([...read.entries.keys()], [
    'mathematics:1',
    'mathematics:2',
    'mathematics:3',
    'mathematics:4',
    'mathematics:5',
    'mathematics:6',
    'mathematics:7',
    'mathematics:8',
    'physics:1',
    'physics:2',
    'chemistry:1',
    'chemistry:2',
    'chemistry:3',
    'chemistry:4',
  ])
  const e = (k) => read.entries.get(k)
  assert.equal(e('mathematics:2').answer, 'C')
  assert.match(e('mathematics:2').question, /true-false type questions/)
  assert.doesNotMatch(e('mathematics:2').question, /^answer\./i, 'the stem keeps its own "answer." words')
  assert.doesNotMatch(e('mathematics:2').solution, /\*Q\.3|cot x/, 'starred Q.3 is not swallowed by Q.2')
  assert.equal(e('mathematics:3').answer, 'B')
  assert.match(e('mathematics:3').question, /^Let \$x/)
  assert.equal(e('mathematics:5').answer, 'A, C, D', 'Ans.. then Sol. (A, C, D) is the answer')
  assert.equal(e('mathematics:6').answer, 'B, C, D')
  assert.equal(e('mathematics:7').answer, 'A, B, C, D', 'Q.7 is not blocked by a "6." line in Q.6\'s solution')
  assert.equal(e('mathematics:8').answer, '18', '*Q8. without a dot after Q')
  assert.equal(e('physics:2').answer, '18')
  assert.equal(e('chemistry:2').answer, '8120')
  assert.equal(e('chemistry:3').answer, '7')
  assert.equal(e('chemistry:4').answer, '9')
  assert.doesNotMatch(e('mathematics:1').solution, /Answer to each question/, 'section instructions are not the answer')
})

await test('when Mathpix is thin, the PDF text with more answers is preferred', () => {
  const thin = 'Mathematics\nQ.1 A short one?\nAns.\n2\nSol.\nTwo.\n'
  const picked = pickInstituteSolutionsText(thin, FIITJEE, { institute: 'FIITJEE' })
  assert.ok(picked.source === 'pdf' || picked.source === 'merged', picked.source)
  assert.ok(picked.read.entries.size >= 10, `expected many FIITJEE entries, got ${picked.read.entries.size}`)
  const rich = pickInstituteSolutionsText(FIITJEE, thin, { institute: 'FIITJEE' })
  assert.ok(rich.source === 'mathpix' || rich.source === 'mathpix-only' || rich.source === 'merged')
  assert.equal(pickInstituteSolutionsText('', '', { institute: 'FIITJEE' }).source, 'empty')
  const note = instituteResultNote(
    { answers: 1, solutions: 1, disagreements: [], notFound: [], textDiffers: [], byContent: 1, byNumber: 0, unmatched: [], unsure: [] },
    { institute: 'FIITJEE', fileName: 'JA2024P1.pdf', textSource: 'pdf' },
  )
  assert.match(note, /PDF's own text|PDF’s own text/)
})

await test('FIITJEE Sol. with smashed Delta and SECTION marking scheme drops chrome and draws triangle', () => {
  const messy = [
    'Mathematics',
    '*Q.4 Consider the ellipse.',
    '(A) q=2 (B) p=3 (C) area (D) none',
    'Ans. A, C',
    'Sol.',
    'Let T be $(3 \\cos \\theta, 2 \\sin \\theta)$\\begin{aligned}',
    '& \\Rightarrow \\operatorname{Ar}( \\\\ Delta \\mathrm{ORT})=\\frac{3}{2} \\\\',
    '& \\Rightarrow p=3 \\sqrt{3}, q=2',
    '\\end{aligned}$$',
    ' SECTION^1 (Maximum Marks: 12)',
    '',
    '(B),',
    '(C) and',
    '(D). ONE OR MORE THAN ONE of these four option(s) is(are) correct answer(s).',
    '\\item[-] For each question, choose the option(s).',
  ].join('\n')
  const sol = readInstituteSolutions(messy, { institute: 'FIITJEE' }).entries.get('mathematics:4').solution
  assert.ok(sol, 'Q.4 solution is kept (not replaced by a marking-scheme answer-key read)')
  assert.doesNotMatch(sol, /SECTION|Maximum Marks|ONE OR MORE|For each question/i)
  assert.doesNotMatch(sol, /(?<![\\A-Za-z])Delta(?![A-Za-z])/)
  assert.match(sol, /\\triangle\\mathrm\{ORT\}/)
  assert.match(sol, /p=3 \\sqrt\{3\}/)
  const healed = cleanInstituteSolutionBody(
    'done.$$\n SECTION^1 (Maximum Marks: 12)\n\n(B),\n(C) and\n(D). ONE OR MORE THAN ONE of these four',
  )
  assert.equal(healed, 'done.')
  const swallowed = cleanInstituteSolutionBody('Area is 3/2.\n*Q^7. Next stem starts here\nAns. A')
  assert.equal(swallowed, 'Area is 3/2.')
  // 2021 P1 Phys Q6: next shared passage glued under Sol.
  const nextStem = cleanInstituteSolutionBody(
    [
      'Distance = 7.5 m',
      '',
      'Question Stem for Question Nos. 7 and 8',
      '',
      'In the circuit shown below, the switch S is connected to position P.',
    ].join('\n'),
  )
  assert.equal(nextStem, 'Distance = 7.5 m')
  assert.doesNotMatch(nextStem, /Question Stem|circuit shown/i)
  assert.match(
    instituteSolutionDirtyReason(
      'done.\nQuestion Stem for Question Nos. 7 and 8\nIn the circuit shown below',
    ),
    /passage stem|glued into this solution/i,
  )
  // 2021 P1 Phys Q8: next passage body (no heading) glued under Sol.
  const peeledPass = peelGluedNextPassageFromSolution(
    [
      'So, q2 = 2/3 μC',
      '',
      'Two point charges -Q and $+Q / \\sqrt{3}$ are placed in the xy-plane at the origin $(0,0)$ and a point $(2,0)$, respectively, as shown in the figure.',
    ].join('\n'),
    'Two point charges -Q and $+Q / \\sqrt{3}$ are placed in the xy-plane at the origin $(0,0)$ and a point $(2,0)$, respectively, as shown in the figure. This results in an equipotential circle.',
  )
  assert.equal(peeledPass, 'So, q2 = 2/3 μC')
  assert.doesNotMatch(peeledPass, /Two point charges|equipotential/i)
  assert.match(
    instituteSolutionDirtyReason('done.\n SECTION^1 (Maximum Marks: 12)\nFor each question, choose the option'),
    /section instructions|marking scheme/i,
  )
  assert.equal(instituteSolutionDirtyReason('Clean solution with \\triangle ORT only.'), '')
  const midLine = cleanInstituteSolutionBody(
    'x=L/18\n\\end{aligned} \\section*{SECTION^4 (Maximum Marks: 12)}\n\n(B),\n(C) and\n(D). ONLY ONE of these four',
  )
  assert.equal(midLine, 'x=L/18\n\\end{aligned}')
  assert.doesNotMatch(midLine, /SECTION|Maximum Marks|ONLY ONE/i)
  const subjectTail = cleanInstituteSolutionBody('V_0=200 volts\n\\end{aligned}\n\n \\section*{Chemistry} \\section*{SECTION^1 (Maximum Marks: 12)}')
  assert.equal(subjectTail, 'V_0=200 volts\n\\end{aligned}')
  assert.doesNotMatch(subjectTail, /Chemistry|SECTION/i)
})

await test('Mathpix glued "\\item[] *Q. 4" onto Q.2 is split; Q.2 solution does not keep Q.3/Q.4', () => {
  const glued = [
    'Mathematics',
    'Q.2 A student appears for a quiz of true-false questions. The probability is',
    '(A) 1/12 (B) 1/7 (C) 1/6 (D) 5/7',
    'Ans. C',
    'Sol. Let $E_1$ be that he knows the answer. Then $P=5/7$.',
    '$$ \\item[] *Q. 3 Let $x$ be such that $\\cot x = 5/11$. Then the value is',
    '(A) 1 (B) 2 (C) 3 (D) 4',
    'Ans. B \\item[] Sol. From $\\cot x$ we get option (B).',
    '\\item[] *Q. 4 Consider the ellipse $x^2/9+y^2/4=1$. Then',
    '(A) q=2 (B) p=3 (C) area=3/2 (D) none',
    'Ans. A, C',
    'Sol. The area condition gives $q=2$.',
  ].join('\n')
  const read = readInstituteSolutions(glued, { institute: 'FIITJEE' })
  assert.deepEqual([...read.entries.keys()], ['mathematics:2', 'mathematics:3', 'mathematics:4'])
  assert.equal(read.entries.get('mathematics:2').answer, 'C')
  assert.doesNotMatch(read.entries.get('mathematics:2').solution, /\*?Q\.?\s*[34]\b|ellipse|\\item/i)
  assert.doesNotMatch(read.entries.get('mathematics:3').solution, /\\item|\*?Q\.?\s*4\b|ellipse/i)
  assert.equal(read.entries.get('mathematics:3').answer, 'B')
  assert.match(read.entries.get('mathematics:3').question, /cot x/)
  assert.equal(read.entries.get('mathematics:4').answer, 'A, C')
  assert.match(read.entries.get('mathematics:4').question, /ellipse/)
  const merged = pickInstituteSolutionsText(glued.replace(/\n(?=\\item|\$\$|Ans\. B)/g, ' '), FIITJEE, { institute: 'FIITJEE' })
  assert.ok(merged.source === 'pdf' || merged.read.entries.get('mathematics:2') && !/\*?Q\.?\s*4\b/.test(merged.read.entries.get('mathematics:2').solution || ''))
})

await test('FIITJEE shared Question Stem Nos. 7 and 8 + Sol. (7. to 8.) fills both maths entries', () => {
  const raw = [
    'Mathematics',
    '\\section*{Question Stem for Question Nos. 7 and 8}',
    'Question Stem',
    'Let $\\alpha, \\beta$ and $\\gamma$ be real numbers such that the system is consistent. Let $|M|$ be a determinant and D the squared distance.',
    '\\begin{itemize}',
    '\\item[7.] The value of |M| is \\_\\_\\_\\_',
    '\\item[8.] The value of D is \\_\\_\\_\\_',
    '\\end{itemize}',
    'Sol. (7. to 8.)',
    'Equation (1)+(3)-(2)=0 gives $\\alpha+\\gamma-1-2\\beta=0$.',
    '\\begin{itemize}',
    '\\item[7.] 1',
    '$$|M|=1$$',
    '\\item[8.] 1.5',
    'Plane P is $x-2y+z-1=0$, so $D=1.5$.',
    '\\end{itemize}',
  ].join('\n')
  const read = readInstituteSolutions(raw, { institute: 'FIITJEE' })
  const m7 = read.entries.get('mathematics:7')
  const m8 = read.entries.get('mathematics:8')
  assert.ok(m7, 'mathematics:7 present (continuous slot 45 on 2021 P1)')
  assert.ok(m8, 'mathematics:8 present (continuous slot 46 on 2021 P1)')
  assert.equal(m7.answer, '1')
  assert.equal(m8.answer, '1.5')
  assert.match(m7.question, /\|M\||value of \|M\|/i)
  assert.match(m8.question, /value of D/i)
  assert.doesNotMatch(m7.question, /value of D/i)
  assert.match(m7.solution, /\|M\|=1|aligned|alpha/i)
  assert.match(m8.solution, /1\.5|Plane P/i)
})

await test('page and helper wiring', () => {
  const page = fs.readFileSync(new URL('../src/pages/OfficialPyqPending.jsx', import.meta.url), 'utf8')
  assert.match(page, /Add institute solutions \(1–3 PDFs\)|Add institute solutions \(PDF\)/)
  assert.match(page, /data-testid="official-pyq-institute-name"/)
  assert.match(page, /data-testid="official-pyq-institute-file-input"/)
  assert.match(page, /multiple/, 'institute solutions input accepts subject-wise parts')
  assert.match(page, /official-pyq-institute-mathpix-reread|Re-read institute with Mathpix/)
  assert.match(page, /!isOtherPaper\(selected\) &&/)
  const tools = fs.readFileSync(new URL('../src/components/OfficialPyqCardAdminTools.jsx', import.meta.url), 'utf8')
  assert.match(tools, /Use institute wording/)
  const vite = fs.readFileSync(new URL('../vite.config.js', import.meta.url), 'utf8')
  assert.match(vite, /'\/api\/official-pyq\/original': hybridFastApiProxy\(\)/)
  const main = fs.readFileSync(new URL('../main.py', import.meta.url), 'utf8')
  assert.match(main, /@app\.post\("\/api\/official-pyq\/original\/\{paper_id\}\/institute"/)
  assert.match(main, /@app\.get\("\/api\/official-pyq\/original\/\{paper_id\}\/institute\/text"/)
  assert.match(main, /@app\.get\("\/api\/official-pyq\/original\/\{paper_id\}\/institute\/file"/)
  assert.match(main, /@app\.post\("\/api\/official-pyq\/original\/\{paper_id\}\/institute\/mathpix-crops"/)
  assert.match(main, /@app\.post\("\/api\/official-pyq\/original\/\{paper_id\}\/institute\/solution-figures"/)
  assert.match(String(fs.readFileSync(new URL('../official_pyq_compare.py', import.meta.url), 'utf8')), /def crop_institute_solution_figures/)
  const comparePy = fs.readFileSync(new URL('../official_pyq_compare.py', import.meta.url), 'utf8')
  assert.match(comparePy, /def institute_pdf_text/)
  assert.match(comparePy, /def institute_pdf_bytes/)
})

await test('PDF private-use letters score worse than Mathpix LaTeX; merge keeps drawn maths', () => {
  const pua = `Sol.\n${'\uF028\uF029'.repeat(6)}\n10\n9\nt\nx\nf x t\n8\n7\n6`
  const latex = 'Sol. $$\\begin{aligned}& x=3\\\\ & y=4\\end{aligned}$$'
  assert.equal(instituteSolutionLooksLikeRawPdf(pua), true)
  assert.equal(instituteSolutionLooksLikeRawPdf(latex), false)
  assert.match(instituteSolutionDirtyReason(pua), /raw PDF letters|re-add the institute PDF|PDF font junk/i)
  assert.equal(salvageInstituteSolutionBody(pua), '')
  assert.equal(instituteSolutionIsUsable(latex), true)
  const mixed = `${'\uF028'.repeat(4)} Hence the answer is 3.\nArea is positive.`
  assert.match(salvageInstituteSolutionBody(mixed), /Hence the answer is 3/)
  const readMp = readInstituteSolutions(`Mathematics\nQ.1 Stem A\nAns. B\n${latex}`, { institute: 'FIITJEE' })
  const readPdf = readInstituteSolutions(`Mathematics\nQ.1 Stem A longer wording here\nAns. B\n${pua}\nQ.2 Stem B only in PDF\nAns. A\nSol. plain words only answer.`, {
    institute: 'FIITJEE',
  })
  const merged = mergeInstituteSolutionReads(readMp, readPdf)
  assert.match(merged.entries.get('mathematics:1').solution, /begin\{aligned\}/)
  assert.ok(merged.entries.get('mathematics:2')?.answer || merged.entries.get('mathematics:2')?.solution)
  assert.match(String(merged.entries.get('mathematics:2')?.solution || ''), /plain words/i)
  const latexStem = 'Let $e_1$ be the eccentricity of $\\frac{x^{2}}{16}-\\frac{y^{2}}{9}=1$'
  const junkStem = `Let e1 be\n2\n2\nx\ny\n1\n16\n9\n${'\uF028'.repeat(10)}`
  assert.match(preferredInstituteQuestion(latexStem, junkStem), /\\frac\{x\^\{2\}\}/)
  assert.match(
    String(mergeInstituteSolutionReads(
      readInstituteSolutions(`Mathematics\nQ.1 ${latexStem}\nAns. D\n${latex}`, { institute: 'FIITJEE' }),
      readInstituteSolutions(`Mathematics\nQ.1 ${junkStem} longer stacked digits soup here\nAns. D\n${pua}`, {
        institute: 'FIITJEE',
      }),
    ).entries.get('mathematics:1')?.question || ''),
    /\\frac\{x\^\{2\}\}/,
  )
  const picked = pickInstituteSolutionsText(
    `Mathematics\nQ.1 Stem A\nAns. B\n${latex}`,
    `Mathematics\nQ.1 Stem A longer\nAns. B\n${pua}\nQ.2 Stem B\nAns. A\nSol. ok.`,
    { institute: 'FIITJEE' },
  )
  assert.equal(picked.source, 'merged')
  assert.match(picked.read.entries.get('mathematics:1').solution, /aligned/)
})

const { instituteOptionsOf } = await import('../src/utils/instituteSolutionsMatch.js')

await test('Assertion (A) / Reason (R) stem is not cut at the (A) label', () => {
  clearOfficialPyqPendingPapers()
  const fillers = Array.from({ length: 7 }, (_, i) => {
    const n = i + 2
    return `*${n}. Filler stem number ${n} with enough words.\n(1) A\n(2) B\n(3) C\n(4) D\nAns. (1)\nSol. Done.`
  })
  const ocr = [
    'Physics',
    '*1. Given below are two statements: one is labelled as Assertion (A) and the other is labelled as Reason (R).',
    'Assertion (A): In Vernier calliper if positive zero error exists, then while taking measurements, the reading taken will be more than the actual reading.',
    'Reason (R): The zero error in Vernier Calliper might have happened due to manufacturing defect or due to rough handling.',
    'In the light of the above statements, choose the correct answer from the options given below :',
    'Options.',
    '(1) Both (A) and (R) are correct but (R) is not the correct explanation of (A)',
    '(2) (A) is false but (R) is true',
    '(3) (A) is true but (R) is false',
    '(4) Both (A) and (R) are correct and (R) is the correct explanation of (A)',
    'Ans. (1)',
    'Sol. For positive error measured reading is more than true reading.',
    ...fillers,
  ].join('\n')
  const paper = addOfficialPyqPendingPaper({
    exam: 'jee-main',
    year: 2024,
    status: 'pending_review',
    preparedText: ocr,
    questions: [{ id: 't-q1', text: 'placeholder', printedNumber: 1 }],
  })
  const rebuilt = rebuildOfficialPyqFromInstituteSolutionsOcr(paper.id, { institute: 'FIITJEE', ocrText: ocr })
  assert.equal(rebuilt.ok, true, rebuilt.error || 'rebuild ok')
  const q1 = (rebuilt.paper?.questions || []).find((q) => Number(q.printedNumber || q.pyqSlot) === 1)
  assert.ok(q1, 'Q1 built')
  assert.match(String(q1.text), /Assertion\s*\(\s*A\s*\)/i)
  assert.match(String(q1.text), /Reason\s*\(\s*R\s*\)/i)
  assert.doesNotMatch(String(q1.text), /Options\./i)
  assert.match(String(q1.text), /\n\s*Assertion\s*\(\s*A\s*\)/i, 'Assertion starts on its own line')
  assert.match(String(q1.text), /\n\s*Reason\s*\(\s*R\s*\)/i, 'Reason starts on its own line')
  assert.doesNotMatch(String(q1.text), /Assertion\s*\n\s*\(\s*A\s*\)/i, 'Assertion (A) is not cut apart')
  assert.doesNotMatch(String(q1.text), /Reason\s*\n\s*\(\s*R\s*\)/i, 'Reason (R) is not cut apart')
  assert.doesNotMatch(String(q1.text), /\\begin\{itemize\}|\\item\s*\[/i)
  assert.equal((q1.options || []).filter(Boolean).length, 4)
})

await test('repeated identical <smiles> option lines are kept (not dropped as furniture)', () => {
  const smiles = '<smiles>N#CC(O)C#N</smiles>'
  const raw = [
    'Chemistry',
    '*75. Bond line formula of $\\mathrm{HOCH}(\\mathrm{CN})_{2}$ is',
    '(1)',
    smiles,
    '(2)',
    smiles,
    '(3)',
    smiles,
    '(4)',
    smiles,
    'Ans. (3)',
    'Sol. Correct representation.',
  ].join('\n')
  const read = readInstituteSolutions(raw, { institute: 'FIITJEE' })
  const entry = read.entries.get('chemistry:75') || read.entries.get('#0:75')
  assert.ok(entry, 'Q75 entry present')
  assert.equal((String(entry.question).match(/<smiles>/gi) || []).length, 4)
  const opts = instituteOptionsOf(entry.question)
  assert.equal(opts?.filter(Boolean).length, 4)
})

await test('FIITJEE PDF font junk is never kept as a solution when Mathpix is missing', () => {
  const pua = `Sol.\n${'\uF028\uF029'.repeat(8)}\n10\n9\nt\nx\nf x t`
  const readPdf = readInstituteSolutions(
    `Mathematics\nQ.1 Stem only in PDF\nAns. A\n${pua}\nQ.2 Stem two\nAns. B\nSol. Hence the answer is two.`,
    { institute: 'FIITJEE' },
  )
  const merged = mergeInstituteSolutionReads(
    { entries: new Map(), subjects: [], layout: 'repeated_questions', sectionText: '' },
    readPdf,
  )
  assert.equal(String(merged.entries.get('mathematics:1')?.solution || ''), '')
  assert.equal(merged.entries.get('mathematics:1')?.answer, 'A')
  assert.match(String(merged.entries.get('mathematics:2')?.solution || ''), /Hence the answer is two/)
  assert.equal(instituteSolutionLooksPoorForStudents(pua), true)
  assert.equal(instituteSolutionLooksPoorForStudents('Hence the area equals three halves clearly.'), false)
  const junkLayer = `${'FIITJEE header page text\n'.repeat(10)}${'\uF028'.repeat(120)}${'Ans. B Sol. stacked\n'.repeat(30)}`
  assert.equal(pdfTextIsMathFontJunk(junkLayer), true)
  // Thin Mathpix + high-PUA PDF: Mathpix Sol. wins; PDF contributes Ans. only (never PUA Sol.).
  const thinMp = [
    'Mathematics',
    'Q.1 A short one?',
    'Ans. A',
    'Sol. Use $\\det(kA)=k^3\\det A$. Answer is (A).',
    'Q.2 Another?',
    'Ans. B',
    'Sol. Plain readable working for option (B).',
  ].join('\n')
  const junkPdf = [
    `${'FIITJEE Solutions page header text for length. '.repeat(8)}`,
    'Mathematics',
    'Q.1 Stem from PDF layer with enough surrounding text for the junk detector',
    'Ans. A',
    `Sol.\n${'\uF028\uF029'.repeat(80)}`,
    'Q.2 Stem two from PDF also padded with ordinary words around the private-use maths',
    'Ans. B',
    `Sol.\n${'\uF030'.repeat(120)}`,
    'Q.3 Extra PDF-only question that Mathpix missed entirely this time',
    'Ans. C',
    `Sol.\n${'\uF031'.repeat(160)}`,
  ].join('\n')
  assert.equal(pdfTextIsMathFontJunk(junkPdf), true)
  const forced = pickInstituteSolutionsText(thinMp, junkPdf, { institute: 'FIITJEE' })
  assert.equal(forced.source, 'merged')
  assert.match(String(forced.read.entries.get('mathematics:1')?.solution || ''), /det/)
  assert.doesNotMatch(String(forced.read.entries.get('mathematics:1')?.solution || ''), /\uF028/)
  assert.equal(String(forced.read.entries.get('mathematics:3')?.answer || ''), 'C', 'PDF Ans. still fills Mathpix gaps')
  assert.equal(String(forced.read.entries.get('mathematics:3')?.solution || ''), '', 'PUA Sol. never kept')
  assert.doesNotMatch(
    [...forced.read.entries.values()].map((e) => e.solution || '').join('\n'),
    /[\uE000-\uF8FF]/,
    'no private-use glyphs in any kept Sol.',
  )
})

await test('institute upload replaces Hybrid AI when Mathpix has a usable solution', () => {
  resetAll()
  const MATH = 'Mathematics'
  const paper = addOfficialPyqPendingPaper({
    exam: 'jee-advanced',
    year: 2024,
    session: 'Paper 1',
    paperLabel: 'maximize institute sols',
    paperId: `jee-advanced-2024-p1-max-inst-${Math.random().toString(36).slice(2, 8)}`,
    sourceLabel: 'Official (test)',
    status: 'approved',
    questions: [
      {
        id: 'max-inst-1',
        pyqSlot: 1,
        printedNumber: 1,
        subject: MATH,
        questionType: 'single',
        text: 'A particle moves on the parabola y equals x squared under gravity alone',
        options: ['1', '2', '3', '4'],
        correctIndex: 1,
        answerSource: 'from_paper',
        solution: 'AI wrote this temporary solution.',
        solutionSource: 'hybrid_ai',
      },
      {
        id: 'max-inst-2',
        pyqSlot: 2,
        printedNumber: 2,
        subject: MATH,
        questionType: 'single',
        text: 'The ellipse x squared over nine plus y squared over four equals one has eccentricity',
        options: ['1', '2', '3', '4'],
        correctIndex: 0,
        answerSource: 'from_paper',
        solution: 'AI second.',
        solutionSource: 'hybrid_ai',
      },
    ],
  })
  const text = [
    'Mathematics',
    'Q.1 A particle moves on the parabola y equals x squared under gravity alone',
    '(A) 1 (B) 2 (C) 3 (D) 4',
    'Ans. B',
    'Sol. $$\\begin{aligned}& x=3\\end{aligned}$$',
    'Q.2 The ellipse x squared over nine plus y squared over four equals one has eccentricity',
    '(A) 1 (B) 2 (C) 3 (D) 4',
    'Ans. A',
    'Sol. Hence the area equals three halves.',
  ].join('\n')
  const result = applyInstituteSolutionsToOfficialPyqPaper(paper.id, text, { institute: 'FIITJEE' })
  assert.equal(result.ok, true, result.error)
  const saved = getOfficialPyqPendingPaper(paper.id)
  assert.equal(saved.questions[0].solutionSource, 'institute')
  assert.match(saved.questions[0].solution, /aligned|x=3/)
  assert.equal(saved.questions[1].solutionSource, 'institute')
  assert.match(saved.questions[1].solution, /area equals three halves/i)
  assert.ok(result.solutions >= 2)
})

await test('broken integrating-factor $$ / e^{- }} in a solution is healed for display', () => {
  const broken = [
    '$$\\begin{aligned}',
    '& f^{\\prime}(x)-\\frac{10}{x} f(x)=-\\frac{9}{x^{2}}',
    '\\end{aligned}',
    'Integrating factor $\\mathrm{e}^{- }}=\\frac{1}{\\mathrm{x}^{10}}$$\\Rightarrow \\frac{f(x)}{x^{10}}=\\frac{9}{11 x^{11}}+c$$',
    '$$\\begin{aligned}',
    '& c=\\frac{13}{11}',
    '\\end{aligned}$',
  ].join('\n')
  const healed = healInstituteSolutionMath(broken)
  assert.doesNotMatch(healed, /\\mathrm\{e\}\^\{-\s*\}\}/)
  assert.match(healed, /\\end\{aligned\}\$\$\s*\n\s*Integrating/)
  assert.match(healed, /\\end\{aligned\}\$\$\s*$/)
  assert.match(healed, /\$\$\\mathrm\{e\}\^\{-\}=\\frac\{1\}\{\\mathrm\{x\}\^\{10\}\}\\Rightarrow/)
  assert.doesNotMatch(healed, /\\mathrm\{e\}\^\{\s*-\s*\}\}/)
  const cleaned = cleanInstituteSolutionBody(broken)
  assert.match(cleaned, /\\end\{aligned\}\$\$/)
  assert.doesNotMatch(cleaned, /\\mathrm\{e\}\^\{\s*-\s*\}\}/)
})

await test('S1 Q37 truncated $$…MeV and Q66 $$\\xrightarrow…$ heal for display', async () => {
  const { wrapBareLatexRuns } = await import('../src/utils/wrapBareLatexRuns.js')
  const { visibleLatexSourceHits } = await import('../src/utils/visibleLatexSource.js')
  const heal = (s) =>
    healInstituteSolutionMath(wrapBareLatexRuns(healInstituteSolutionMath(cleanInstituteSolutionBody(s) || s)))
  const q37 =
    '$\\mathrm{Q}=(\\Delta \\mathrm{M}) \\mathrm{c}^{2}$\n' +
    '$$\\mathrm{Q}=\\left[\\mathrm{M}(\\mathrm{Li})+\\mathrm{M}\\left({ }_{1} \\mathrm{H}^{2}\\right)-2 \\mathrm{M}\\left({ }_{2} \\mathrm{H}^{4}\\right)\\right] \\times 931.5 \\mathrm{MeV}'
  const q66 =
    'Proteins $$\\xrightarrow{\\text { Hydrolysis }}$ Peptides $\\xrightarrow{\\text { Hydrolysis }} \\alpha-$ amino acids'
  const h37 = heal(q37)
  const h66 = heal(q66)
  assert.equal(visibleLatexSourceHits(q37).length > 0, true)
  assert.equal(visibleLatexSourceHits(q66).length > 0, true)
  assert.deepEqual(visibleLatexSourceHits(h37), [])
  assert.deepEqual(visibleLatexSourceHits(h66), [])
  assert.ok(h37.endsWith('$$'), h37.slice(-40))
  assert.ok(h37.includes('\\mathrm{MeV}$$'), h37.slice(-40))
  assert.ok(h66.includes('$$\\xrightarrow{\\text { Hydrolysis }}$$'), h66)
})

await test('2023 P2 Math Q3 sum line $$=3 $\\sqrt…$ .$$$ heals; wrap does not re-nest', async () => {
  const { wrapBareLatexRuns } = await import('../src/utils/wrapBareLatexRuns.js')
  const { latexExtractionIncomplete } = await import('../src/utils/healTruncatedLatex.js')
  const { visibleLatexSourceHits } = await import('../src/utils/visibleLatexSource.js')
  const heal = (s) =>
    healInstituteSolutionMath(wrapBareLatexRuns(healInstituteSolutionMath(cleanInstituteSolutionBody(s) || s)))
  const mangled =
    'Therefore sum of all the solutions\n$$=3 $\\sqrt{3}-6+\\sqrt{3}=4 \\sqrt{3}-6$ .$$$'
  const h = heal(mangled)
  assert.match(h, /\$\$=3 \\sqrt\{3\}-6\+\\sqrt\{3\}=4 \\sqrt\{3\}-6 \.\$\$/)
  assert.doesNotMatch(h, /\$\$=3 \$\\sqrt/)
  assert.doesNotMatch(h, /\.\$\$\$/)
  assert.equal(latexExtractionIncomplete(h), false)
  assert.deepEqual(visibleLatexSourceHits(h), [])
  // Single-$ closer must not become a nested `$\\sqrt` wrap inside the display.
  const singleClose = '$$=3 \\sqrt{3}-6+\\sqrt{3}=4 \\sqrt{3}-6 .$'
  const wrapped = wrapBareLatexRuns(singleClose)
  assert.doesNotMatch(wrapped, /\$\$=3 \$\\sqrt/)
  assert.match(wrapped, /\$\$=3 \\sqrt\{3\}-6\+\\sqrt\{3\}=4 \\sqrt\{3\}-6 \.\$\$/)
})

await test('2023 P2 Math Q6 piecewise \\right.$\\mathrm and trailing $$$ heal', async () => {
  const { wrapBareLatexRuns } = await import('../src/utils/wrapBareLatexRuns.js')
  const { latexExtractionIncomplete } = await import('../src/utils/healTruncatedLatex.js')
  const { shownStemLooksIncomplete, sanitizeStemForDisplay } = await import(
    '../src/utils/sanitizeStemForDisplay.js'
  )
  const heal = (s) =>
    healInstituteSolutionMath(wrapBareLatexRuns(healInstituteSolutionMath(s)))
  const mangled =
    '$$f^{\\prime}(x)=\\left\\{\\begin{array}{ccc}\n' +
    '0 & ; & 0<x<\\frac{1}{4} \\\\\n' +
    '4\\left(x-\\frac{1}{4}\\right)^{2} & ; & \\frac{1}{4} \\leq x<1\n' +
    '\\end{array}\\right.$\\mathrm{f}^{\\prime}\\left(\\frac{1^{-}}{4}\\right)=0$ so ok\n' +
    '$\\mathrm{f}_{\\text{min}}=-\\frac{1}{432}$. So, (D) option is wrong$$$'
  assert.equal(latexExtractionIncomplete(mangled), true)
  const h = heal(mangled)
  assert.match(h, /\\end\{array\}\\right\.\$\$\s*\n\s*\$\\mathrm\{f\}\^/)
  assert.doesNotMatch(h, /\\right\.\$\\mathrm/)
  assert.doesNotMatch(h, /wrong\$\$\$/)
  assert.equal(latexExtractionIncomplete(h), false)
  assert.equal(shownStemLooksIncomplete(sanitizeStemForDisplay(h)), false)
})

await test('fake 51 with cross-subject reprints prefers institute rebuild', () => {
  const stem =
    'Let $S$ be the set of all real numbers $x$ such that the function $f(x)=\\sin^{-1}(\\sin x)$ is differentiable at $x$. Which of the following is true?'
  const fake51 = Array.from({ length: 51 }, (_, i) => ({
    text: i < 26 ? stem : `Different stem number ${i + 1} with enough words for dedupe key length check`,
    subject: i % 2 === 0 ? 'physics' : 'chemistry',
    options: ['(1)', '(2)', '(3)', '(4)'],
  }))
  assert.equal(officialPyqQuestionsHaveCrossSubjectReprints(fake51), true)
  const paper = { questions: fake51, instituteSolutions: {} }
  assert.equal(shouldPreferInstituteRebuildOverPaperSplit(paper, FIITJEE), true)
})

await test('maybeRebuild fixes mistaken FIITJEE booklet paper upload even at 51 cards', () => {
  const stem =
    'Let $S$ be the set of all real numbers $x$ such that the function $f(x)=\\sin^{-1}(\\sin x)$ is differentiable at $x$. Which of the following is true?'
  const fake51 = Array.from({ length: 51 }, (_, i) => ({
    id: 'q' + (i + 1),
    text: i < 20 ? stem : `Q ${i + 1}: Consider the matrix equation with enough characters here`,
    subject: i % 2 === 0 ? 'physics' : 'chemistry',
    options: ['(1)', '(2)', '(3)', '(4)'],
  }))
  const paperId = addOfficialPyqPendingPaper({
    exam: 'jee-advanced',
    year: 2023,
    session: 'Paper 2',
    questions: fake51,
    preparedText: FIITJEE,
    expectedQuestionCount: 51,
  }).id
  const rb = maybeRebuildPendingFromSolutionsOcr(paperId, { institute: 'FIITJEE' })
  assert.equal(rb.rebuilt, true, rb.error || 'expected rebuild')
  assert.ok((rb.withSol ?? 0) >= 10, `expected institute solutions on cards, withSol=${rb.withSol}`)
  const saved = getOfficialPyqPendingPaper(paperId)
  assert.equal(saved?.instituteSolutions?.rebuiltFromOcr, true)
  assert.ok(
    (saved?.questions || []).filter((q) => String(q?.solutionSource ?? '') === 'institute').length >= 10,
  )
  assert.equal(officialPyqQuestionsHaveCrossSubjectReprints(saved?.questions || []), false)
})

await test('2023 P1 smash heals: $$…$=…$, Delta_z after aligned, orbital hline boxes', async () => {
  const { wrapBareLatexRuns } = await import('../src/utils/wrapBareLatexRuns.js')
  const equalsSmash = [
    '$$\\frac{281(7+6 i \\sin \\theta)}{7-3 i \\cos \\theta} \\times \\frac{7+3 i \\cos \\theta}{7+3 i \\cos \\theta}$=\\frac{281(49-9 \\sin 2 \\theta)}{49+9 \\cos ^{2} \\theta}$',
    'for it to be real',
    '$$\\begin{aligned}',
    '& 2 \\sin \\theta+\\cos \\theta=0 \\\\',
    '& \\Rightarrow n=281',
    '\\end{aligned}$$',
  ].join('\n')
  const hEq = healInstituteSolutionMath(equalsSmash)
  assert.match(hEq, /\$\$\\frac\{281[\s\S]*?\$\$\n\$\$=\\frac\{281/)
  assert.equal(mathDrawFailure(hEq), '')

  const cfse = [
    'Crystal field splitting :',
    '$11_{1} 1 \\mathrm{t}_{2}^{4}$',
    '${ }^{\\uparrow} \\Delta_{\\mathrm{t}} \\quad \\mathbb{1} \\quad \\mathbb{1} \\mathrm{e}^{4}$',
    '$$\\mathrm{Ni}^{+2}=(\\mathrm{Ar}) 3 \\mathrm{~d}^{8}$$',
    '(D) C.F.S.E $=$$-0.6 \\Delta_{\\mathrm{t}}(4)+0.4 \\Delta_{\\mathrm{t}}(4)$ $=-0.8 \\Delta_{\\mathrm{t}}\\left(\\right.$ not $\\left.-0.8 \\Delta_{0}\\right)$',
    'Hence only A, B, D correct.$$',
  ].join('\n')
  const hCfse = healInstituteSolutionMath(wrapBareLatexRuns(healInstituteSolutionMath(cfse)))
  assert.match(hCfse, /\\mathrm\{Ni\}\^\{\+2\}/)
  assert.match(hCfse, /-0\.6 \\Delta_\{\\mathrm\{t\}\}/)
  assert.doesNotMatch(hCfse, /\\mathbb\{1\}|\\uparrow/)
  assert.equal((hCfse.match(/(?<!\\)\$/g) || []).length % 2, 0, hCfse)

  const delta = [
    '$$\\begin{aligned}',
    '& \\Delta_{\\mathrm{y}}=1 \\\\',
    '\\end{aligned}$$\\Delta_{\\mathrm{z}}=$$\\left|\\begin{array}{ccc}',
    '1 & 2 & 7 \\\\',
    '1 & 0 & 11 \\\\',
    '2 & -3 & \\gamma',
    '\\end{array}\\right|$$=-2 \\gamma+56$$',
  ].join('\n')
  const hDelta = healInstituteSolutionMath(delta)
  assert.match(hDelta, /\$\$\\Delta_\{\\mathrm\{z\}\}=\\left\|/)
  assert.doesNotMatch(hDelta, /\\Delta_\{\\mathrm\{z\}\}=\$\$/)
  assert.equal(mathDrawFailure(hDelta), '')

  const orbital = [
    ')',
    '$$\\begin{aligned}',
    '& \\mathrm{P} \\\\',
    '& \\begin{array}{|l|}',
    '\\hline 1 \\\\',
    '\\hline',
    '\\end{array} \\\\',
    '& \\hline',
    '\\end{aligned} \\begin{array}{|l|}',
    '\\hline 4 \\\\',
    '\\hline',
    '\\end{array}$$',
    '$\\mathrm{NH}_{3} \\rightarrow$ strong',
    '$$\\begin{aligned}',
    '& \\mathrm{R} \\rightarrow 4 \\\\',
    '& \\mathrm{Fe}^{+3}=3 \\mathrm{~d}^{5}',
    '\\end{aligned}$$\\text { S → } 1$$',
  ].join('\n')
  const hOrb = healInstituteSolutionMath(orbital)
  assert.doesNotMatch(hOrb, /&\s*\\hline/)
  assert.match(hOrb, /S → 1/)
  assert.equal(mathDrawFailure(hOrb), '')

  // 2023 P1 Q33: keep (p) when tidying \\item[(p)] → 3, (q) → 1…
  const mapItem = cleanInstituteSolutionBody(
    '$$\\begin{aligned}\n& P=18 \\mathrm{~W}\n\\end{aligned}$$\n\n\\item[(p)] → 3, (q) → 1, (r) → 4, (s) → 2',
  )
  assert.match(mapItem, /\(p\)\s*→\s*3/)
  assert.match(mapItem, /\(q\)\s*→\s*1/)
  assert.doesNotMatch(mapItem, /\\item/)
  const mapBare = cleanInstituteSolutionBody(
    '$$\\begin{aligned}\n& P=18 \\mathrm{~W}\n\\end{aligned}$$\n\n → 3, (q) → 1, (r) → 4, (s) → 2',
  )
  assert.match(mapBare, /\(p\)\s*→\s*3,\s*\(q\)\s*→\s*1/)
})

await test('Advanced restart OCR rebuilds Physics→Chem→Math with continuous slots (not mixed Q.1s)', () => {
  const ocr = [
    'PHYSICS',
    'Q.1 A Vernier calipers question about physics only.',
    '(A) 1 (B) 2 (C) 3 (D) 4',
    'Ans. (A)',
    'Sol. Physics vernier.',
    'Q.2 A thin rod of mass M rotates about O.',
    '(A) 1 (B) 2 (C) 3 (D) 4',
    'Ans. (B)',
    'Sol. Physics rod.',
    'CHEMISTRY',
    'Q.1 The spin only magnetic moment of a complex.',
    '(A) 1 (B) 2 (C) 3 (D) 4',
    'Ans. (C)',
    'Sol. Chemistry moment.',
    'Q.2 Colloids related statement.',
    '(A) 1 (B) 2 (C) 3 (D) 4',
    'Ans. (D)',
    'Sol. Chemistry colloid.',
    'MATHEMATICS',
    'Q.1 Let $S_n$ be defined by a sum of cot inverse.',
    '(A) 1 (B) 2 (C) 3 (D) 4',
    'Ans. (A)',
    'Sol. Mathematics sum.',
    'Q.2 Determinant of a 3x3 matrix M.',
    '(A) 1 (B) 2 (C) 3 (D) 4',
    'Ans. (B)',
    'Sol. Mathematics det.',
  ].join('\n')
  const paper = addOfficialPyqPendingPaper({
    exam: 'jee-advanced',
    year: 2021,
    status: 'pending_review',
    preparedText: ocr,
    expectedQuestionCount: 6,
    adminFacts: {
      version: 1,
      confirmedAt: Date.now(),
      confirmedBy: 'admin',
      totalQuestions: 6,
      numbering: 'restart',
      subjectOrder: ['physics', 'chemistry', 'mathematics'],
      samePattern: true,
      bySubject: {
        physics: { rows: [{ from: 1, to: 2, type: 'single_correct', options: 4 }], passages: '' },
        chemistry: { rows: [{ from: 1, to: 2, type: 'single_correct', options: 4 }], passages: '' },
        mathematics: { rows: [{ from: 1, to: 2, type: 'single_correct', options: 4 }], passages: '' },
      },
      pattern: { rows: [{ from: 1, to: 2, type: 'single_correct', options: 4 }], passages: '' },
    },
    questions: [{ id: 'seed', text: 'seed', printedNumber: 1 }],
  })
  const rebuilt = rebuildOfficialPyqFromInstituteSolutionsOcr(paper.id, { institute: 'FIITJEE', ocrText: ocr })
  assert.equal(rebuilt.ok, true, rebuilt.error || 'rebuild ok')
  const qs = rebuilt.paper?.questions || []
  const filled = qs.filter((q) => q && !q.placeholder && String(q.text || '').trim())
  assert.ok(filled.length >= 6, `built ${filled.length}`)
  const bySlot = (n) => qs.find((q) => Number(q.pyqSlot) === n) || qs[n - 1]
  assert.match(String(bySlot(1)?.text || ''), /Vernier/i)
  assert.equal(String(bySlot(1)?.subject || '').toLowerCase(), 'physics')
  assert.match(String(bySlot(2)?.text || ''), /thin rod/i)
  assert.equal(String(bySlot(3)?.subject || '').toLowerCase(), 'chemistry')
  assert.match(String(bySlot(3)?.text || ''), /magnetic moment|complex/i)
  assert.equal(String(bySlot(5)?.subject || '').toLowerCase(), 'mathematics')
  assert.match(String(bySlot(5)?.text || ''), /S_n|cot/i)
  assert.equal(rebuilt.paper?.instituteSolutions?.subjectOrdered, true)
})

await test('FIITJEE numerical Sol. keeps the full key and shares pair working (2021 P2)', () => {
  const text = `\\section*{PHYSICS}
\\item[] *Q. 15 The value of T_R / T_0 is
(A) 1 (B) 2 (C) 3 (D) 4
Sol. A
\\item[] *Q. 16 The value of Q / RT_0 is
(A) 1 (B) 2 (C) 3 (D) 4
Sol. B
\\item[] 15-16. Pressure on either side is equal
The shared working for both questions is long enough to keep on each card.
\\section*{CHEMISTRY}
\\item[] *Q. 1 The value of x is ____
Sol.: 3.57
Moles of Sn = x/119 so x = 3.57 after the nitrobenzene step.
\\item[] *Q. 2 The value of y is ____
Sol.: 1.23
y = 1.225 which rounds to 1.23.
\\item[] *Q. 3 The value of x is ____
Sol.: 1.875
The titration gives x = 1.875.
\\item[] *Q. 4 The value of y is ____
Sol.: 18.75
The sample percent is 18.75.
\\section*{MATHEMATICS}
*7. The radius of the circle C is ____
Sol. 1.5
*8. The value of alpha is ____
Sol. 2
Solution (7 and 8)
The circle and parabola meet at alpha = 2 and radius 1.5.`
  const read = readInstituteSolutions(text, { institute: 'FIITJEE' })
  assert.doesNotMatch(String(read.entries.get('chemistry:1')?.solution || ''), /^\.57\b/)
  assert.match(String(read.entries.get('chemistry:1')?.solution || ''), /3\.57/)
  assert.doesNotMatch(String(read.entries.get('chemistry:2')?.solution || ''), /^\.23\b/)
  assert.match(String(read.entries.get('chemistry:2')?.solution || ''), /1\.23/)
  assert.doesNotMatch(String(read.entries.get('chemistry:3')?.solution || ''), /^\.875\b/)
  assert.match(String(read.entries.get('chemistry:3')?.solution || ''), /1\.875/)
  assert.doesNotMatch(String(read.entries.get('chemistry:4')?.solution || ''), /^8\.75\b/)
  assert.match(String(read.entries.get('chemistry:4')?.solution || ''), /18\.75/)
  assert.match(String(read.entries.get('physics:15')?.solution || ''), /Pressure on either side/)
  assert.match(String(read.entries.get('physics:16')?.solution || ''), /Pressure on either side/)
  assert.match(String(read.entries.get('mathematics:7')?.solution || ''), /circle and parabola/)
  assert.match(String(read.entries.get('mathematics:7')?.solution || ''), /^1\.5\b/)
})

await test('realign puts the maths booklet Sol. back when Physics working sat on Maths Q7', async () => {
  clearOfficialPyqPendingPapers()
  const pad = Array.from({ length: 16 }, (_, i) => `Sol. ${(i % 4) + 1}`).join('\n')
  const ocr = `FIITJEE SOLUTIONS TO JEE ADVANCED 2021
\\section*{PHYSICS}
\\item[] *Q. 1 The value of X is ____
Sol. 0.30
For equilibrium of the test tube the trapped air volume is 3 cc so X is 0.30.
${pad}
\\section*{MATHEMATICS}
*1. The radius of the circle C is ____
Sol. 1.5
*2. The value of alpha is ____
Sol. 2
Solution (1 and 2)
Let the equation of circle meet the parabola tangentially so the radius is 1.5.
${'Working line for the booklet detector. '.repeat(12)}`
  const paper = addOfficialPyqPendingPaper({
    exam: 'jee-advanced',
    year: 2021,
    status: 'pending_review',
    preparedText: ocr,
    expectedQuestionCount: 3,
    adminFacts: {
      version: 1,
      confirmedAt: Date.now(),
      confirmedBy: 'admin',
      totalQuestions: 3,
      numbering: 'restart',
      subjectOrder: ['physics', 'mathematics'],
      samePattern: true,
      bySubject: {
        physics: { rows: [{ from: 1, to: 1, type: 'numerical', options: 0 }], passages: '' },
        mathematics: { rows: [{ from: 1, to: 2, type: 'numerical', options: 0 }], passages: '' },
      },
      pattern: { rows: [{ from: 1, to: 2, type: 'numerical', options: 0 }], passages: '' },
    },
    questions: [
      {
        id: 'p1',
        text: 'The value of X is ____',
        subject: 'physics',
        printedNumber: 1,
        pyqSlot: 1,
        questionType: 'numerical',
        solution: '0.30\nFor equilibrium of the test tube the trapped air volume is 3 cc so X is 0.30.',
        solutionSource: 'institute',
        answerSource: 'institute',
        typeSource: 'institute_ocr',
      },
      {
        id: 'm1',
        text: 'The radius of the circle C is ____',
        subject: 'mathematics',
        printedNumber: 1,
        pyqSlot: 2,
        questionType: 'numerical',
        solution: 'For equilibrium of the test tube the trapped air volume is 3 cc so X is 0.30.',
        solutionSource: 'institute',
        answerSource: 'institute',
        typeSource: 'institute_ocr',
      },
      {
        id: 'm2',
        text: 'The value of alpha is ____',
        subject: 'mathematics',
        printedNumber: 2,
        pyqSlot: 3,
        questionType: 'numerical',
        solution: 'Solution (1 and 2)\nLet the equation of circle meet the parabola tangentially so the radius is 1.5.',
        solutionSource: 'institute',
        answerSource: 'institute',
        typeSource: 'institute_ocr',
      },
    ],
  })
  const { realignOfficialPyqCardsFromInstituteOcr } = await import('../src/utils/officialPyqInstituteSolutions.js')
  const aligned = realignOfficialPyqCardsFromInstituteOcr(paper.id, { institute: 'FIITJEE', ocrText: ocr })
  assert.equal(aligned.ok, true, aligned.error || 'realign ok')
  const saved = getOfficialPyqPendingPaper(paper.id)
  const math7 = (saved.questions || []).find((q) => Number(q.pyqSlot) === 2) || saved.questions[1]
  assert.match(String(math7?.solution || ''), /circle|parabola|radius is 1\\.5/i)
  assert.doesNotMatch(String(math7?.solution || ''), /test tube/)
})

await test('institute math heal closes a long last display and joins split $$=', async () => {
  const q5 =
    'Momentum $$=\\sqrt{2 \\mathrm{~m}_{\\mathrm{p}} \\frac{\\mathrm{~m}_{\\mathrm{Q}}}{\\mathrm{~m}_{\\mathrm{p}}+\\mathrm{m}_{\\mathrm{Q}}} \\cdot \\delta \\mathrm{c}^{2}}=\\mathrm{c} \\sqrt{\\frac{2 \\mathrm{~m}_{\\mathrm{P}} \\mathrm{~m}_{\\mathrm{Q}}}{\\mathrm{~m}_{\\mathrm{p}}+\\mathrm{m}_{\\mathrm{Q}}} \\cdot \\delta}$'
  const healed5 = healInstituteSolutionMath(q5)
  assert.match(healed5, /\$\$\s*$/)
  assert.doesNotMatch(healed5, /\${3,}\s*$/)
  const q28 = 'Moles of Sn $$\n$$=\\frac{\\mathrm{x}}{119}$$\nMoles of nitrobenzene $$\n$$=\\frac{\\mathrm{x}}{357}$$'
  const healed28 = healInstituteSolutionMath(q28)
  assert.doesNotMatch(healed28, /\$\$\s*\n\s*\$\$=/)
  assert.equal(mathDrawFailure(healed28), '')
  const q24 = '$$\\begin{aligned}\n& \\mathrm{Co}^{+2}=3 \\mathrm{~d}^{7}\n\\end{aligned}$$\\left[\\mathrm{Cu}(\\mathrm{Py})_{4}\\right]^{+1}$$'
  const healed24 = healInstituteSolutionMath(q24)
  assert.equal(mathDrawFailure(healed24), '')
  const q41 = '$$\\begin{aligned}\n& f(0)=1\n\\end{aligned}$$\\lim_{x \\rightarrow 0} \\frac{\\sin x}{x}=1$$'
  assert.equal(mathDrawFailure(healInstituteSolutionMath(q41)), '')
  const q40 = '$$\\begin{aligned}\n& q+r \\geq 2 \\sqrt{q r}\n\\end{aligned}$$\n$\\frac{\\sin \\mathrm{P}}{\\mathrm{p}}=1$\n$\\Rightarrow \\mathrm{p}<0$, false$'
  const healed40 = healInstituteSolutionMath(q40)
  const { visibleLatexSourceHits } = await import('../src/utils/visibleLatexSource.js')
  assert.equal(mathDrawFailure(healed40), '')
  assert.deepEqual(visibleLatexSourceHits(healed40), [])
  assert.doesNotMatch(healed40, /<0\$,/)
  const q43 = '$\\Rightarrow \\quad \\lambda= \\pm 1, as $ $ $$\\lambda>0$$, \\lambda=1$$'
  const healed43 = healInstituteSolutionMath(q43)
  assert.match(healed43, /as \$\\lambda>0, \\lambda=1\$/)
  assert.equal(mathDrawFailure(healed43), '')
  const printed43 = '$\\Rightarrow \\quad \\lambda= \\pm 1$, as $\\lambda>0, \\lambda=1$'
  assert.equal(healInstituteSolutionMath(printed43), printed43)
  const glued43 =
    '(C) Area of $\\Delta \\mathrm{ABC}=9 / 2$\n\\item[(D)] $\\overrightarrow{\\mathrm{OA}}+\\overrightarrow{\\mathrm{OC}}=1$'
  const kept43 = cleanInstituteSolutionBody(glued43)
  assert.match(kept43, /\(D\)/)
  assert.match(kept43, /9 \/ 2\$/)
  assert.doesNotMatch(kept43, /9 \/ 2\\overrightarrow/)
})

await test('2021 P2 Chem Q1 figure drawings become options A–D, not the next question text', async () => {
  const { unlabeledFigureOptions } = await import('../src/utils/instituteSolutionsMatch.js')
  const q = `The reaction sequence(s) that would lead to $o$-xylene as the major product is(are
![](https://cdn.mathpix.com/cropped/a.jpg)
![](https://cdn.mathpix.com/cropped/b.jpg)
![](https://cdn.mathpix.com/cropped/c.jpg)
![](https://cdn.mathpix.com/cropped/d.jpg)`
  const lifted = unlabeledFigureOptions(q)
  assert.ok(lifted)
  assert.equal(lifted.options.length, 4)
  assert.match(lifted.stem, /xylene/)
  assert.doesNotMatch(lifted.stem, /cdn\.mathpix/)
  const { fillMissingPyqMcqOptions } = await import('../src/utils/pyqGeminiExtract.js')
  const filled = fillMissingPyqMcqOptions(
    {
      text: q,
      questionType: 'multiple_correct',
      options: [
        'The rate constant, k, of the reaction is 1',
        '',
        'At 50 s the rate is 2',
        '',
      ],
    },
    q,
  )
  assert.match(String(filled.options[0]), /cdn\.mathpix\.com\/cropped\/a\.jpg/)
  assert.doesNotMatch(String(filled.options[0]), /rate constant/)
  assert.doesNotMatch(String(filled.text), /cdn\.mathpix/)
})

await test('booklet mismatch flags a swapped solution, one lost drawing, glued options, and blank numerical boxes', async () => {
  const { localOfficialPyqQualityCheck } = await import('../src/utils/officialPyqLocalQuality.js')
  const pad = Array.from({ length: 16 }, (_, i) => `Sol. ${(i % 4) + 1}`).join('\n')
  const ocr = [
    'FIITJEE SOLUTIONS TO JEE ADVANCED 2021',
    '\\section*{PHYSICS}',
    '3 For a prism of prism angle 60 degrees the refractive indices are shown in the figure.',
    '\\begin{itemize}',
    '\\item[(A)] The value of delta e is greater than delta n',
    '\\item[(B)] delta e is proportional to delta n',
    '\\item[(C)] delta e lies between 2.0 and 3.0 milliradians',
    '\\item[(C)] delta e lies between 1.0 and 1.6 milliradians',
    '\\end{itemize}',
    'Ans. B, C',
    'Sol. Diagram at minimum deviation. Working stays long enough for the card.',
    '11 The value of C is ____.',
    'Ans. 100',
    'Sol. The lamp current is 5 A and C is 100 microfarad. Working stays long enough.',
    '![](https://cdn.mathpix.com/circuit.jpg)',
    pad,
    '\\section*{MATHEMATICS}',
    '\\item[] *6. Let E denote the parabola y^2 = 8x. Let P = (-2, 4) and let Q and Q prime be tangents.',
    'Ans. A, B, D',
    'Sol. E = y^2 - 8x = 0 and a = 2. Q and Q prime are collinear with the focus. Working stays long enough. ![](https://cdn.mathpix.com/cropped/shared-booklet.jpg)',
    'Working line for the booklet detector. '.repeat(12),
  ].join('\n')
  const quality = localOfficialPyqQualityCheck({
    id: 'opyq-booklet-mismatch',
    exam: 'jee-advanced',
    status: 'pending_review',
    preparedText: ocr,
    questions: [
      {
        id: 'q3',
        printedNumber: 3,
        subject: 'physics',
        questionType: 'multiple_correct',
        typeSource: 'institute_ocr',
        text: 'For a prism of prism angle 60 degrees the refractive indices are shown in the figure.',
        options: [
          'The value of delta e is greater than delta n',
          'delta e is proportional to delta n',
          'delta e lies between 2.0 and 3.0 milliradians',
          'delta e lies between 1.0 and 1.6 milliradians delta e is proportional to delta n',
        ],
        correctIndices: [1, 2],
        answerSource: 'institute',
        solution: 'Diagram at minimum deviation. Working stays long enough for the card.',
        solutionSource: 'institute',
      },
      {
        id: 'q11',
        printedNumber: 11,
        subject: 'physics',
        questionType: 'numerical',
        typeSource: 'institute_ocr',
        text: 'The value of C is ____.',
        options: ['', '', '', ''],
        correctNumerical: 100,
        answerSource: 'institute',
        solution: 'The lamp current is 5 A and C is 100 microfarad. Working stays long enough.',
        solutionSource: 'institute',
      },
      {
        id: 'q6',
        printedNumber: 6,
        subject: 'mathematics',
        questionType: 'multiple_correct',
        typeSource: 'institute_ocr',
        text: 'Let E denote the parabola y^2 = 8x. Let P = (-2, 4) and let Q and Q prime be tangents.',
        options: ['PFQ is right angled', 'QPQ prime is right angled', 'distance is 5 root 2', 'F lies on Q Q prime'],
        correctIndices: [0, 1, 3],
        answerSource: 'institute',
        solution:
          'Consider a circular loop of radius r in the x-y plane. The magnetic field is normal to the plane. ![](https://cdn.mathpix.com/cropped/shared-booklet.jpg)',
        solutionSource: 'institute',
      },
    ],
  })
  assert.equal(quality.passed, false)
  assert.ok(quality.failedGoTo.includes(1), 'glued option D fails')
  assert.ok(quality.failedGoTo.includes(2), 'blank numerical boxes or lost drawing fails')
  if (!quality.failedGoTo.includes(3)) {
    assert.fail(`solution from another question fails: ${quality.failedGoTo.join(',')} ${quality.lines.join(' | ')}`)
  }
  const { repairOfficialPyqUntilQuality } = await import('../src/utils/officialPyqLocalQuality.js')
  const repaired = repairOfficialPyqUntilQuality({
    id: 'opyq-booklet-mismatch',
    exam: 'jee-advanced',
    status: 'pending_review',
    preparedText: ocr,
    questions: [
      {
        id: 'q3',
        printedNumber: 3,
        subject: 'physics',
        questionType: 'multiple_correct',
        typeSource: 'institute_ocr',
        text: 'For a prism of prism angle 60 degrees the refractive indices are shown in the figure.',
        options: [
          'The value of delta e is greater than delta n',
          'delta e is proportional to delta n',
          'delta e lies between 2.0 and 3.0 milliradians',
          'delta e lies between 1.0 and 1.6 milliradians',
        ],
        solution: 'Diagram at minimum deviation. Working stays long enough for the card.',
        solutionSource: 'institute',
        answerSource: 'institute',
      },
      {
        id: 'q11',
        printedNumber: 11,
        subject: 'physics',
        questionType: 'numerical',
        typeSource: 'institute_ocr',
        text: 'The value of C is ____.',
        options: [],
        solution: 'The lamp current is 5 A and C is 100 microfarad. Working stays long enough.',
        solutionSource: 'institute',
        answerSource: 'institute',
      },
      {
        id: 'q6',
        printedNumber: 6,
        subject: 'mathematics',
        questionType: 'multiple_correct',
        typeSource: 'institute_ocr',
        text: 'Let E denote the parabola y^2 = 8x. Let P = (-2, 4) and let Q and Q prime be tangents.',
        options: ['PFQ is right angled', 'QPQ prime is right angled', 'distance is 5 root 2', 'F lies on Q Q prime'],
        solution:
          'Consider a circular loop of radius r in the x-y plane. The magnetic field is normal to the plane. ![](https://cdn.mathpix.com/cropped/shared-booklet.jpg)',
        solutionSource: 'institute',
        answerSource: 'institute',
      },
    ],
  })
  const fixed = repaired?.paper?.questions || []
  assert.match(String(fixed[2]?.solution || ''), /parabola|collinear|focus/i, 'swapped solution is put back from the booklet')
  assert.doesNotMatch(String(fixed[2]?.solution || ''), /circular loop/, 'physics working does not stay on the maths card')
})

await test('booklet realign keeps a page crop and does not rewrite a matching card (2021 P2 Q17)', async () => {
  clearOfficialPyqPendingPapers()
  const pad = Array.from({ length: 16 }, (_, i) => `Sol. ${(i % 4) + 1}`).join('\n')
  const crop =
    '/api/official-pyq/original/crops/opyq-crop-p13-c90fd0664ceeff73.png?page=13&x0=0.3647&y0=0.5051&x1=0.5989&y1=0.6138'
  const scan = 'https://cdn.mathpix.com/cropped/meter-13.jpg?height=294&width=471&top_left_y=1394&top_left_x=759'
  const stem =
    'In order to measure the internal resistance of a cell of emf E, a meter bridge is used as shown in the figure. The value of r1 is ____ ohm.'
  const ocr = `FIITJEE SOLUTIONS TO JEE ADVANCED 2021
\\section*{PHYSICS}
\\item[] *Q. 17 ${stem}
![](${scan})
Sol. 1
The meter bridge balance gives the internal resistance after the null point reading.
${pad}
${'Working line for the booklet detector. '.repeat(12)}`
  const paper = addOfficialPyqPendingPaper({
    exam: 'jee-advanced',
    year: 2021,
    status: 'pending_review',
    preparedText: ocr,
    expectedQuestionCount: 1,
    adminFacts: {
      version: 1,
      confirmedAt: Date.now(),
      confirmedBy: 'admin',
      totalQuestions: 1,
      numbering: 'restart',
      subjectOrder: ['physics'],
      samePattern: true,
      bySubject: {
        physics: { rows: [{ from: 17, to: 17, type: 'numerical', options: 0 }], passages: '' },
      },
      pattern: { rows: [{ from: 17, to: 17, type: 'numerical', options: 0 }], passages: '' },
    },
    questions: [
      {
        id: 'p17',
        text: `${stem}\n\\includegraphics{${crop}}`,
        subject: 'physics',
        printedNumber: 17,
        pyqSlot: 1,
        questionType: 'numerical',
        solution: 'The meter bridge balance gives the internal resistance after the null point reading.',
        solutionSource: 'institute',
        answerSource: 'institute',
        typeSource: 'institute_ocr',
        correctNumerical: 1,
      },
    ],
  })
  const { realignOfficialPyqCardsFromInstituteOcr } = await import('../src/utils/officialPyqInstituteSolutions.js')
  const first = realignOfficialPyqCardsFromInstituteOcr(paper.id, { institute: 'FIITJEE', ocrText: ocr })
  assert.equal(first.ok, true, first.error || 'realign ok')
  const saved = getOfficialPyqPendingPaper(paper.id)
  assert.match(String(saved.questions[0].text || ''), /c90fd0664ceeff73/)
  assert.doesNotMatch(String(saved.questions[0].text || ''), /cdn\.mathpix\.com/)
  const second = realignOfficialPyqCardsFromInstituteOcr(paper.id, { institute: 'FIITJEE', ocrText: ocr })
  assert.equal(second.changed, 0, 'a matching booklet card is not rewritten again')
  assert.match(String(getOfficialPyqPendingPaper(paper.id).questions[0].text || ''), /c90fd0664ceeff73/)
})

await test('booklet realign ignores a stale per-subject table when facts use one pattern (2020 P1)', async () => {
  clearOfficialPyqPendingPapers()
  const pad = Array.from({ length: 16 }, (_, i) => `Sol. ${(i % 4) + 1}`).join('\n')
  const stems = {
    physics: [
      'A football of radius R is kept on a horizontal floor and struck by a moving ball.',
      'A light disc made of aluminium of radius R rolls on a rough horizontal track.',
    ],
    chemistry: [
      'If the distribution of molecular speeds of a gas is as shown in the figure.',
      'Which of the following liberates oxygen gas upon hydrolysis in water.',
    ],
  }
  const block = (sub) =>
    stems[sub]
      .map((s, i) => `\\item[] Q. ${i + 1} ${s}\n(A) one\n(B) two\n(C) three\n(D) four\nSol. A\nWorking for ${sub} question ${i + 1} from the booklet.`)
      .join('\n')
  const ocr = `FIITJEE SOLUTIONS TO JEE ADVANCED 2020
\\section*{PHYSICS}
${block('physics')}
\\section*{CHEMISTRY}
${block('chemistry')}
${pad}
${'Working line for the booklet detector. '.repeat(12)}`
  const row = (from, to) => ({ rows: [{ from, to, type: 'single_correct', options: 4 }], passages: '' })
  const paper = addOfficialPyqPendingPaper({
    exam: 'jee-advanced',
    year: 2020,
    status: 'pending_review',
    preparedText: ocr,
    expectedQuestionCount: 4,
    questions: ['physics', 'chemistry'].flatMap((sub) =>
      stems[sub].map((text, i) => ({
        id: `${sub}-${i + 1}`,
        text,
        subject: sub,
        printedNumber: i + 1,
        questionType: 'single_correct',
        options: ['one', 'two', 'three', 'four'],
        correctIndex: 0,
        answerSource: 'institute',
        solution: `Working for ${sub} question ${i + 1} from the booklet.`,
        solutionSource: 'institute',
      })),
    ),
  })
  // Same-pattern facts still carry the form's old per-subject rows (1–1 each).
  updateOfficialPyqPendingPaper(paper.id, {
    adminFacts: {
      version: 1,
      confirmedAt: Date.now(),
      confirmedBy: 'admin',
      totalQuestions: 4,
      numbering: 'continuous',
      subjectOrder: ['physics', 'chemistry'],
      samePattern: true,
      bySubject: { physics: row(1, 1), chemistry: row(1, 1) },
      pattern: row(1, 2),
    },
  })
  const { realignOfficialPyqCardsFromInstituteOcr } = await import('../src/utils/officialPyqInstituteSolutions.js')
  const aligned = realignOfficialPyqCardsFromInstituteOcr(paper.id, { institute: 'FIITJEE', ocrText: ocr })
  assert.equal(aligned.ok, true, aligned.error || 'realign ok')
  const heads = getOfficialPyqPendingPaper(paper.id).questions.map((q) => String(q.text).slice(0, 12))
  assert.deepEqual(heads, ['A football o', 'A light disc', 'If the distr', 'Which of the'])
})

await test('booklet realign keeps a passage page crop when facts recut the paragraph (2021 P2 Q15)', async () => {
  clearOfficialPyqPendingPapers()
  const pad = Array.from({ length: 16 }, (_, i) => `Sol. ${(i % 4) + 1}`).join('\n')
  const crop =
    '/api/official-pyq/original/crops/opyq-crop-p12-bc36aeacc02aac5c.png?page=12&x0=0.3477&y0=0.2178&x1=0.6305&y1=0.3330'
  const scan = 'https://cdn.mathpix.com/cropped/cylinder-12.jpg?height=301&width=571&top_left_y=606&top_left_x=723'
  const passage =
    'Paragraph. A thermally insulating cylinder has a movable partition in the middle, as shown in the figure below. Each side has one mole of an ideal gas.'
  const ocr = `FIITJEE SOLUTIONS TO JEE ADVANCED 2021
\\section*{PHYSICS}
\\section*{Paragraph}
${passage}
![](${scan})
\\item[] *Q. 15 The value of T_R / T_0 is
(A) 1 (B) 2 (C) 3 (D) 4
Sol. A
The partition moves until the pressures are equal and the right temperature is found.
${pad}
${'Working line for the booklet detector. '.repeat(12)}`
  const paper = addOfficialPyqPendingPaper({
    exam: 'jee-advanced',
    year: 2021,
    status: 'pending_review',
    preparedText: ocr,
    expectedQuestionCount: 1,
    adminFacts: {
      version: 1,
      confirmedAt: Date.now(),
      confirmedBy: 'admin',
      totalQuestions: 1,
      numbering: 'restart',
      subjectOrder: ['physics'],
      samePattern: true,
      bySubject: {
        physics: { rows: [{ from: 15, to: 15, type: 'single_correct', options: 4 }], passages: '15-15' },
      },
      pattern: { rows: [{ from: 15, to: 15, type: 'single_correct', options: 4 }], passages: '15-15' },
    },
    questions: [
      {
        id: 'p15',
        text: 'The value of T_R / T_0 is',
        options: ['1', '2', '3', '4'],
        passageText: `${passage}\n\\includegraphics{${crop}}`,
        passageSource: 'admin_facts',
        subject: 'physics',
        printedNumber: 15,
        pyqSlot: 1,
        questionType: 'single_correct',
        solution: 'The partition moves until the pressures are equal and the right temperature is found.',
        solutionSource: 'institute',
        answerSource: 'institute',
        typeSource: 'institute_ocr',
        correctIndex: 0,
      },
    ],
  })
  const { realignOfficialPyqCardsFromInstituteOcr } = await import('../src/utils/officialPyqInstituteSolutions.js')
  const aligned = realignOfficialPyqCardsFromInstituteOcr(paper.id, { institute: 'FIITJEE', ocrText: ocr })
  assert.equal(aligned.ok, true, aligned.error || 'realign ok')
  const saved = getOfficialPyqPendingPaper(paper.id)
  assert.match(String(saved.questions[0].passageText || ''), /bc36aeacc02aac5c/)
  assert.doesNotMatch(String(saved.questions[0].passageText || ''), /cdn\.mathpix\.com/)
})

await test('2020 P1 FIITJEE title heading, starred numbers, and printed keys rebuild Physics first', async () => {
  assert.equal(normalizeInstituteAnswer('25.6 (25.60 to 25.60)'), '25.6')
  assert.equal(normalizeInstituteAnswer('3.14 (0.50 to 0.50) or (3.13 to 3.15)'), '3.14 OR [3.13 to 3.15]')
  const text = [
    'Note: the time allocated in Physics, Chemistry & Mathematics are 20 minutes.',
    '\\section*{FIITJEE \\\\ SOLUTIONS TO JEE (ADVANCED) - 2020 PART I: PHYSICS}',
    'This section contains SIX questions.',
    '\\item[] *1. A football of radius R is kept on a hole of radius r as shown in the figure below.',
    '(A) one (B) two (C) three (D) four',
    'Sol. B',
    'Physics football working is long enough to keep as a solution.',
    '\\item[] *6 An open-ended U-tube of uniform cross-sectional area contains water and kerosene oil.',
    '(A) one (B) two (C) three (D) four',
    'Sol. A',
    'Physics tube working is long enough to keep as a solution.',
    '\\item[11] Shown in the figure is a semicircular metallic strip that has thickness t and resistivity.',
    '(A) one (B) two (C) three (D) four',
    'Sol. C',
    'Physics strip working is long enough to keep as a solution.',
    '\\item[] *13. The value of x_R in cm is ____.',
    'Sol. 25.6 (25.60 to 25.60)',
    'Physics scale working is long enough to keep as a solution.',
    '\\section*{PART II: CHEMISTRY}',
    '\\item[] *1. If the distribution of molecular speeds of a gas is as per the figure shown below.',
    '(A) one (B) two (C) three (D) four',
    'Sol. B',
    'Since the graph is symmetrical about the peak, the speeds coincide.',
    '\\item[] *9. In the reaction scheme shown below, Q, R and S are the major products.',
    '(A) one (B) two (C) three (D) four',
    'Sol.',
    'B, D',
    'Chemistry scheme working is long enough to keep as a solution.',
    '\\section*{PART III: MATHEMATICS}',
    '\\item[] *1. Let C1 and C2 be two biased coins. The required probability is',
    '(A) one (B) two (C) three (D) four',
    'Sol. B',
    'So required probability $=$$ $$\\left($$ $$\\frac{2}{3}\\right)^{2}=\\frac{4}{9}$$',
  ].join('\n')
  const read = readInstituteSolutions(text, { institute: 'FIITJEE' })
  assert.deepEqual(read.subjects, ['physics', 'chemistry', 'mathematics'])
  assert.ok(read.entries.get('physics:1'), 'Physics Q1')
  assert.ok(read.entries.get('physics:6'), 'starred Physics Q6 without a dot')
  assert.ok(read.entries.get('physics:11'), 'Physics Q11 from \\item[11]')
  assert.equal(read.entries.get('physics:13').answer, '25.6')
  assert.equal(read.entries.get('chemistry:9').answer, 'B, D')
  const healed = healInstituteSolutionMath(read.entries.get('mathematics:1').solution)
  assert.equal(mathDrawFailure(healed), '', healed)
  resetAll()
  const paper = addOfficialPyqPendingPaper({
    exam: 'jee-advanced',
    year: 2020,
    paper: 'Paper 1',
    status: 'pending_review',
    expectedQuestionCount: 7,
    uploadConfirmedExpected: 7,
    preparedText: text,
    questions: [{ id: 'seed', text: 'seed', printedNumber: 1 }],
  })
  const rebuilt = rebuildOfficialPyqFromInstituteSolutionsOcr(paper.id, { institute: 'FIITJEE', ocrText: text })
  assert.equal(rebuilt.ok, true, rebuilt.error || 'rebuild ok')
  const qs = rebuilt.paper?.questions || []
  const bySlot = (n) => qs.find((q) => Number(q.pyqSlot) === n) || qs[n - 1]
  assert.equal(String(bySlot(1)?.subject || '').toLowerCase(), 'physics')
  assert.match(String(bySlot(1)?.text || ''), /football/i)
  assert.equal(String(bySlot(5)?.subject || '').toLowerCase(), 'chemistry')
  assert.match(String(bySlot(5)?.text || ''), /molecular speeds/i)
  const chemMulti = qs.find((q) => /reaction scheme/i.test(String(q?.text || '')))
  assert.deepEqual(chemMulti?.correctIndices, [1, 3])
  assert.equal(chemMulti?.questionType, 'multiple_correct')
  const physNum = qs.find((q) => /value of x_R/i.test(String(q?.text || '')))
  assert.equal(Number(physNum?.correctNumerical), 25.6)
  assert.equal(String(qs.find((q) => /biased coins/i.test(String(q?.text || '')))?.subject || '').toLowerCase(), 'mathematics')
})

await test('2020 P1 figure-choice drawings become options, and the question figure stays on the stem', async () => {
  const { unlabeledFigureOptions } = await import('../src/utils/instituteSolutionsMatch.js')
  const roller = [
    'A small roller of diameter 20 cm has an axle (see figure below on the left). The position of the scale will look like',
    '![](https://cdn.mathpix.com/cropped/stem-left.jpg)',
    '![](https://cdn.mathpix.com/cropped/stem-right.jpg)',
    '![](https://cdn.mathpix.com/cropped/opt-a.jpg)',
    '![](https://cdn.mathpix.com/cropped/opt-b.jpg)',
    '![](https://cdn.mathpix.com/cropped/opt-c.jpg)',
    '![](https://cdn.mathpix.com/cropped/opt-d.jpg)',
  ].join('\n')
  const lifted = unlabeledFigureOptions(roller)
  assert.ok(lifted, 'six drawings split')
  assert.equal(lifted.options.length, 4)
  assert.match(lifted.stem, /stem-left/)
  assert.match(lifted.stem, /stem-right/)
  assert.doesNotMatch(lifted.stem, /opt-a/)
  assert.match(lifted.options[1], /opt-b/)
  const wave = [
    'Correct shape of the emergent wavefront will be (figures are schematic)',
    '![](https://cdn.mathpix.com/cropped/glass.jpg)',
    '![](https://cdn.mathpix.com/cropped/wave-a.jpg)',
    '![](https://cdn.mathpix.com/cropped/wave-b.jpg)',
    '![](https://cdn.mathpix.com/cropped/wave-c.jpg)',
    '![](https://cdn.mathpix.com/cropped/wave-d.jpg)',
  ].join('\n')
  const shapes = unlabeledFigureOptions(wave)
  assert.ok(shapes, 'five drawings split')
  assert.match(shapes.stem, /glass/)
  assert.equal(shapes.options.length, 4)
  const column = [
    'The isomers are listed in Column-I. Choose the relationship from Column-II.',
    '![](https://cdn.mathpix.com/cropped/given.jpg)',
    '![](https://cdn.mathpix.com/cropped/col-p.jpg)',
    '![](https://cdn.mathpix.com/cropped/col-q.jpg)',
    '![](https://cdn.mathpix.com/cropped/col-r.jpg)',
    '![](https://cdn.mathpix.com/cropped/col-s.jpg)',
  ].join('\n')
  assert.equal(unlabeledFigureOptions(column), null, 'column drawings are not A-D options')
  const { visibleLatexSourceHits } = await import('../src/utils/visibleLatexSource.js')
  const smashed = healInstituteSolutionMath(
    'So required probability $=$\\left(\\frac{2}{3}\\right)^{2}=\\frac{20}{81}$$\n$$\n$$',
  )
  assert.equal(mathDrawFailure(smashed), '', smashed)
  assert.equal(visibleLatexSourceHits(smashed).length, 0, smashed)
  const tube = healInstituteSolutionMath(
    'Total no. of molecules in the tube $=$\\left(\\mathrm{n}_{1} \\mathrm{~S} \\ell\\right)$$\n$$F=-$\\beta v$\n\\includegraphics{https://cdn.mathpix.com/cropped/tube.jpg}$$',
  )
  assert.equal(mathDrawFailure(tube), '', tube)
  assert.equal(visibleLatexSourceHits(tube).length, 0, tube)
})

await test('2020 P2 Q26: the wide reaction scheme stays on the stem; the misread (A) graph keeps the A place', async () => {
  const { unlabeledFigureOptions } = await import('../src/utils/instituteSolutionsMatch.js')
  const pic = (h, w, y, x) =>
    `![](https://cdn.mathpix.com/cropped/q26-page-14.jpg?height=${h}&width=${w}&top_left_y=${y}&top_left_x=${x})`
  const ask = [
    'Which of the following plots is (are) correct for the given reaction?',
    '$\\left([\\mathrm{P}]_{0}\\right.$ is the initial concentration of P)',
  ]
  const schemeLine = pic(199, 912, 331, 374)
  const graphs = [pic(317, 303, 525, 1243), pic(322, 349, 871, 446), pic(301, 431, 892, 1255)]
  const q26 = [...ask, schemeLine, '<smiles>CC(C)C[TeH+]</smiles>', ...graphs].join('\n')
  const lifted = unlabeledFigureOptions(q26)
  assert.ok(lifted, 'scheme + misread A + three graphs split')
  assert.match(lifted.stem, /given reaction/)
  assert.match(lifted.stem, /width=912/, 'scheme stays on the stem')
  assert.equal(lifted.options.length, 4)
  assert.match(lifted.options[0], /<smiles>/, 'A keeps its place')
  assert.doesNotMatch(lifted.options.join('\n'), /width=912/, 'scheme is not an option')
  assert.match(lifted.options[1], /width=303/)
  assert.match(lifted.options[2], /width=349/)
  assert.match(lifted.options[3], /width=431/)

  // Four same-size drawings: unchanged, all four are options.
  const four = [...ask, pic(300, 320, 300, 300), pic(310, 330, 300, 900), pic(305, 300, 700, 300), pic(300, 340, 700, 900)].join('\n')
  const plain = unlabeledFigureOptions(four)
  assert.equal(plain.options.length, 4)
  assert.match(plain.options[0], /width=320/)
  // Wide first drawing but no SMILES slot: unchanged (no option is invented).
  const noSlot = [...ask, schemeLine, ...graphs].join('\n')
  assert.match(unlabeledFigureOptions(noSlot).options[0], /width=912/)
  // Five drawings (scheme + four graphs) already keep the scheme on the stem.
  const five = [...ask, schemeLine, pic(310, 300, 525, 374), ...graphs].join('\n')
  const fiveLifted = unlabeledFigureOptions(five)
  assert.match(fiveLifted.stem, /width=912/)
  assert.match(fiveLifted.options[0], /width=300/)

  // Whole institute rebuild: the card gets the scheme on its stem, B–D graphs, and answer A.
  const text = [
    '\\section*{FIITJEE \\\\ SOLUTIONS TO JEE (ADVANCED) - 2020 PART II: CHEMISTRY}',
    '\\item[] *5. The major product of the given ozonolysis reaction is shown in which option?',
    '(A) one (B) two (C) three (D) four',
    'Sol. B',
    'Ozonolysis working is long enough to keep as a solution here.',
    '\\item[] *6. The correct order of acid strength of the given oxoacids is in which option?',
    '(A) one (B) two (C) three (D) four',
    'Sol. C',
    'Oxoacid working is long enough to keep as a solution here.',
    '\\item[] *7. In an experiment the pan with compound X is deflected in a magnetic field.',
    '(A) one (B) two (C) three (D) four',
    'Sol. A, B, C',
    'Diamagnetic substances are repelled, so the pan is deflected upwards.',
    '\\begin{itemize}',
    `\\item[8.] ${q26}`,
    'Sol. A',
    'The order of the above reaction is one because the substrate is a tertiary halide.',
    '\\end{itemize}',
  ].join('\n')
  resetAll()
  const paper = addOfficialPyqPendingPaper({
    exam: 'jee-advanced',
    year: 2020,
    paper: 'Paper 2',
    status: 'pending_review',
    expectedQuestionCount: 4,
    uploadConfirmedExpected: 4,
    preparedText: text,
    questions: [{ id: 'seed', text: 'seed', printedNumber: 1 }],
  })
  const rebuilt = rebuildOfficialPyqFromInstituteSolutionsOcr(paper.id, { institute: 'FIITJEE', ocrText: text })
  assert.equal(rebuilt.ok, true, rebuilt.error || 'rebuild ok')
  const card = (rebuilt.paper?.questions || []).find((q) => /given reaction/.test(String(q?.text || '')))
  assert.ok(card, 'Q26 card built')
  assert.match(String(card.text), /width=912/, 'scheme on the stem')
  assert.doesNotMatch((card.options || []).join('\n'), /width=912/, 'scheme not an option')
  assert.equal((card.options || []).length, 4)
  assert.match(String(card.options[1]), /width=303/)
  assert.equal(card.correctIndex ?? card.correctIndices?.[0], 0)
  resetAll()
})

await test('2020 P1 Q12 closed display is not joined onto the next $$= line', async () => {
  const q12 =
    'No. of molecules going across the tube per second $$=\\left(\\mathrm{svn}_{1}\\right) $$\n$$=\\left(\\mathrm{sn}_{1}\\right)\\left(\\frac{\\mathrm{S} \\Delta \\mathrm{n}}{\\beta \\ell}\\right)$$'
  assert.equal(mathDrawFailure(q12), '', q12)
  const cleaned = cleanInstituteSolutionBody(q12)
  assert.equal(mathDrawFailure(cleaned), '', cleaned)
  assert.match(cleaned, /\$\$=\\left\(\\mathrm\{svn\}_\{1\}\\right\)\s*\$\$/)
  assert.doesNotMatch(cleaned, /\$=\$/)
  const q9 = healInstituteSolutionMath('Moles of Sn $$\n$$=\\frac{\\mathrm{x}}{119}$$')
  assert.doesNotMatch(q9, /\$\$\s*\n\s*\$\$=/)
})

await test('numerical range key fills the number fields and drops a leftover letter index', async () => {
  const { repairOfficialPyqUntilQuality } = await import('../src/utils/officialPyqLocalQuality.js')
  const paper = {
    id: 'opyq-range-key',
    status: 'pending_review',
    preparedText: 'Q. 16 Consider one mole of helium.\nSol. expansion work is 1.78',
    questions: [
      {
        printedNumber: 16,
        questionNumber: 16,
        questionType: 'numerical',
        text: 'Consider one mole of helium gas enclosed in a container at initial pressure P1.',
        options: [],
        solution: 'Expansion work $$W = RT \\ln 4$$ and the accepted band is the printed range.',
        solutionSource: 'institute',
        typeSource: 'institute_ocr',
        answerSource: 'from_paper',
        answerInstitute: '[1.77 to 1.79]',
        correctIndex: 0,
      },
      {
        printedNumber: 14,
        questionNumber: 14,
        questionType: 'numerical',
        text: 'When water is filled carefully in a glass one can fill it above the rim.',
        options: [],
        solution: '.75 (3.65 to 3.85)\nSurface tension holds the extra height.',
        solutionSource: 'institute',
        typeSource: 'institute_ocr',
        answerSource: 'institute',
        answerInstitute: '[3.65 to 3.85]',
        correctNumerical: 3.75,
        numericalTolerance: 0.1,
      },
    ],
  }
  const repaired = repairOfficialPyqUntilQuality(paper)
  const q16 = repaired.paper.questions.find((q) => Number(q.printedNumber) === 16)
  const q14 = repaired.paper.questions.find((q) => Number(q.printedNumber) === 14)
  assert.equal(q16.correctIndex, undefined)
  assert.equal(Number(q16.correctNumerical), 1.78)
  assert.ok(Number(q16.numericalTolerance) > 0)
  assert.doesNotMatch(String(q14.solution), /^\.75/)
  assert.match(String(q14.solution), /Surface tension/)
})

await test('FIITJEE \\item[19.] 182 with no Sol. line is the integer answer (2021 P2 Math Q19)', () => {
  const text = `\\section*{MATHEMATICS}
\\item[18.] Let E be the ellipse. Then the maximum distance is ____
\\item[] Sol. 4
Working for the ellipse question is long enough to keep.
\\item[19.] For any real number x, let [x] denote the largest integer. If I is the integral, then the value of 9I is ____
\\item[19.] 182
Working: I = 182/9 so 9I = 182.`
  const read = readInstituteSolutions(text, { institute: 'FIITJEE' })
  assert.ok(read?.entries?.get('mathematics:19'), 'Q19 is parsed')
  assert.equal(read.entries.get('mathematics:19').answer, '182')
  assert.match(String(read.entries.get('mathematics:19').question || ''), /value of 9I/)
})

test('2020 P2 Q33: broken $ holes, stray $$ before \\times, and bare \\mathrm{H}_{2}$$ heal cleanly', () => {
  const raw = [
    'P.E. =-$\\frac{K q_{1} q_{2}}{r}',
    'P$.E. of one H - atom in ground state $=$-$ $ $ $$\\frac{\\mathrm{K}(\\mathrm{e})(\\mathrm{e})}{\\mathrm{r}}$$',
    '$$P.E. =\\frac{-9 \\times 10^{9} \\times\\left(1.6 \\times 10^{-19}\\right)^{2}}{0.529 \\times 10^{-10}}=-43.5538 \\times 10^{-19} \\mathrm{~J} / \\text { atom }',
    'So, P.E. of two H - atoms (or one molecules of\\mathrm{H}_{2}$$ ) $$',
    '$$=-2 \\times 43.5538 \\times 10^{-19}=-87.106 \\times 10^{-19} \\mathrm{~J} /$$ molecule So, P.E. of one mole of \\mathrm{H}_{2}$$ molecules $$',
    '$$=-87.106 $$\\times 10^{-19} \\times 6.023 \\times 10^{23} \\mathrm{~J}$$',
    '$$\\begin{aligned}',
    '& =-524.6490 \\times 10^{4} \\\\',
    '& =-5246.49 \\mathrm{~kJ} / \\mathrm{mol}^{-1} \\\\',
    '& \\approx-5246.50 \\mathrm{kJmol}{ }^{-1}',
    '\\end{aligned}$$',
  ].join('\n')
  const healed = healInstituteSolutionMath(raw)
  const hits = visibleLatexSourceHits(healed)
  assert.deepEqual(hits, [], `healed Q33 solution has no visible raw LaTeX (got ${JSON.stringify(hits)})\n${healed}`)
})

/** One "(P) → …" mapping per option, with no other option's label glued in. */
function assertMatchListOptions(options, firsts) {
  assert.equal(options?.length, 4, JSON.stringify(options))
  options.forEach((o, i) => {
    const plain = String(o)
      .replace(/\$/g, '')
      .replace(/\\quad/g, ' ')
      .replace(/\\mathrm\{([A-Z])\}/g, '$1')
      .replace(/\\rightarrow/g, '→')
      .replace(/\s+/g, ' ')
      .trim()
    assert.match(plain, /^\(P\)\s*→\s*\(\d\)/, `option ${'ABCD'[i]} starts with its (P) row: ${o}`)
    assert.equal((plain.match(/\(P\)/g) || []).length, 1, `option ${'ABCD'[i]} is one mapping: ${o}`)
    assert.match(plain, /\(S\)\s*→\s*\(\d\)\s*$/, `option ${'ABCD'[i]} ends with its (S) row: ${o}`)
    assert.doesNotMatch(String(o), /\\item|\\(?:begin|end)\{/, `option ${'ABCD'[i]} has no list markup: ${o}`)
    assert.match(plain, new RegExp(`^\\(P\\)\\s*→\\s*\\(${firsts[i]}\\)`))
  })
}

await test('2024 P1 Math Q17: \\item[(A)]–(D) match-list options with no itemize are four separate options', async () => {
  const { instituteOptionsOf } = await import('../src/utils/instituteSolutionsMatch.js')
  const q = [
    'Let a, b, c, d be real. Match each entry in List-I to the correct entries in List-II.',
    '\\begin{tabular}[t]{|l|l|l|l|}',
    '\\hline (P) & If $\\mathrm{a}=0$, then & (1) & h is one-one. \\\\',
    '\\hline (Q) & If $\\mathrm{a}=1$, then & (2) & h is onto. \\\\',
    '\\hline (R) & If $\\mathrm{c}=1$, then & (3) & h is differentiable on R. \\\\',
    '\\hline (S) & If $\\mathrm{d}=1$, then & (4) & the range of h is [0, 1]. \\\\',
    '\\hline & & (5) & the range of h is \\{0, 1\\}. \\\\',
    '\\hline',
    '\\end{tabular}',
    'The correct option is:',
    '\\item[(A)] (P) → (4) (Q) → (3) (R) → (1) (S) → (2)',
    '\\item[(B)] (P) → (5) (Q) → (2) (R) → (4) (S) → (3)',
    '\\item[(C)] $\\quad(\\mathrm{P}) \\rightarrow(5) \\quad(\\mathrm{Q}) \\rightarrow(3) \\quad(\\mathrm{R}) \\rightarrow(2) \\quad(\\mathrm{S}) \\rightarrow(4)$',
    '\\item[(D)] $\\quad(\\mathrm{P}) \\rightarrow(4) \\quad(\\mathrm{Q}) \\rightarrow(2) \\quad(\\mathrm{R}) \\rightarrow(1) \\quad(\\mathrm{S}) \\rightarrow(3)$',
  ].join('\n')
  assertMatchListOptions(instituteOptionsOf(q), [4, 5, 5, 4])
})

await test('2024 P1 Math Q16: List-I / List-II \\item rows in the first itemize are not read as the options', async () => {
  const { instituteOptionsOf } = await import('../src/utils/instituteSolutionsMatch.js')
  const q = [
    'Let the lines L1 and L2 intersect. Match each entry in List-I to the correct entries in List-II.',
    '\\end{itemize}',
    'List - I',
    'List - II',
    '\\begin{itemize}',
    '\\item[(P)] $\\quad \\gamma$ equals',
    '\\item[(1)] $-\\hat{\\mathrm{i}}-\\hat{\\mathrm{j}}+\\hat{\\mathrm{k}}$',
    '\\item[(Q)] A possible choice for $\\hat{\\mathrm{n}}$ is',
    '\\item[(2)] $\\sqrt{\\frac{3}{2}}$',
    '\\item[(R)] $\\overrightarrow{\\mathrm{OR}_{1}}$ equals',
    '\\item[(3)] 1',
    '\\item[(S)] A possible value is',
    '\\item[(4)] $\\frac{1}{\\sqrt{6}}$',
    '\\item[(5)] $\\sqrt{\\frac{2}{3}}$',
    '\\end{itemize}',
    '',
    'The correct option is:',
    '\\begin{itemize}',
    '\\item[(A)] (P) → (3) (Q) → (4) (R) → (1) (S) → (2)',
    '\\item[(B)] (P) → (5) (Q) → (4) (R) → (1) (S) → (2)',
    '\\item[(C)] (P) → (3) (Q) → (4) (R) → (1) (S) → (5)',
    '\\item[(D)] $\\quad(\\mathrm{P}) \\rightarrow(3) \\quad(\\mathrm{Q}) \\rightarrow(1) \\quad(\\mathrm{R}) \\rightarrow(4) \\quad(\\mathrm{S}) \\rightarrow(5)$',
    '\\end{itemize}',
  ].join('\n')
  assertMatchListOptions(instituteOptionsOf(q), [3, 5, 3, 3])
})

await test('2024 P1 Physics Q15: plain (A)–(D) lines after a List tabular beat the table (1)–(4) cells', async () => {
  const { instituteOptionsOf } = await import('../src/utils/instituteSolutionsMatch.js')
  const q = [
    'Match the quantities mentioned in List-I with their values in List-II and choose the correct option.',
    '\\begin{tabular}[t]{|l|l|l|l|}',
    '\\hline (P) & The capacitance between S1 and S4 is & (1) & $3 \\mathrm{C}_{0}$ \\\\',
    '\\hline (Q) & The capacitance with S2 shorted to S3 is & (2) & $\\mathrm{C}_{0} / 2$ \\\\',
    '\\hline (R) & The capacitance between S1 and S3 is & (3) & $\\mathrm{C}_{0} / 3$ \\\\',
    '\\hline (S) & The capacitance between S1 and S2 is & (4) & $2 \\mathrm{C}_{0} / 3$ \\\\',
    '\\hline & & (5) & $2 \\mathrm{C}_{0}$ \\\\',
    '\\hline',
    '\\end{tabular}',
    '(A) P → 3; Q → 2; R → 4; S → 5',
    '(B) P → 2; Q → 3; R → 2; S → 1',
    '(C) P → 3; Q → 2; R → 4; S → 1',
    '(D) P → 3; Q → 2; R → 2; S → 5',
    '\\end{itemize}',
  ].join('\n')
  assert.deepEqual(instituteOptionsOf(q), [
    'P → 3; Q → 2; R → 4; S → 5',
    'P → 2; Q → 3; R → 2; S → 1',
    'P → 3; Q → 2; R → 4; S → 1',
    'P → 3; Q → 2; R → 2; S → 5',
  ])
})

await test('statements (A)–(D) with "(1) A and B only" choices keep the digit options', async () => {
  const { instituteOptionsOf } = await import('../src/utils/instituteSolutionsMatch.js')
  const q = [
    'Given below are four statements.',
    '(A) Statement about alpha.',
    '(B) Statement about beta.',
    '(C) Statement about gamma.',
    '(D) Statement about delta.',
    'Choose the correct answer from the options given below:',
    '(1) A and B only',
    '(2) B and C only',
    '(3) C and D only',
    '(4) A and D only',
  ].join('\n')
  assert.deepEqual(instituteOptionsOf(q), ['A and B only', 'B and C only', 'C and D only', 'A and D only'])
})

await test('2024 P1 Chem Q3: two stem SMILES then four trailing SMILES become options A–D', async () => {
  const { unlabeledFigureOptions } = await import('../src/utils/instituteSolutionsMatch.js')
  const q = [
    'Aspartame, an artificial sweetener, is a dipeptide aspartyl phenylalanine methyl ester. The structure of aspartame is',
    'Structure of phenylalanine and aspartic acid are given below.',
    '<smiles>N[C@H](Cc1ccccc1)C(=O)O</smiles>',
    '',
    'Phenylalanine',
    '<smiles>N[C@@H](CC(=O)O)C(=O)O</smiles>',
    '',
    'Aspartic acid',
    '<smiles>COC(=O)[C@H](Cc1ccccc1)NC(=O)C[C@H](N)C(=O)O</smiles>',
    '<smiles>COC(=O)[C@H](Cc1ccccc1)NC(=O)[C@H](N)CC(=O)O</smiles>',
    '<smiles>COC(=O)[C@H](CC(=O)O)NC(=O)[C@@H](N)Cc1ccccc1</smiles>',
    '<smiles>COC(=O)C[C@H](N)C(=O)N[C@@H](Cc1ccccc1)C(=O)O</smiles>',
    '\\end{itemize}',
  ].join('\n')
  const lifted = unlabeledFigureOptions(q)
  assert.ok(lifted, 'four trailing SMILES are read as options')
  assert.equal(lifted.options.length, 4)
  lifted.options.forEach((o) => assert.match(o, /^<smiles>COC\(=O\)[^<]+<\/smiles>$/))
  assert.match(lifted.stem, /Phenylalanine/)
  assert.match(lifted.stem, /Aspartic acid/)
  assert.doesNotMatch(lifted.stem, /COC\(=O\)/)
  const compounds = [
    'The correct order of acidity for the following compounds is',
    '<smiles>O=C(O)c1c(O)cccc1O</smiles>',
    'I',
    '<smiles>O=C(O)c1ccccc1O</smiles>',
    'II',
    '<smiles>O=C(O)c1cccc(O)c1</smiles>',
    'III',
    '<smiles>O=C(O)c1ccc(O)cc1</smiles>',
    'IV',
  ].join('\n')
  assert.equal(unlabeledFigureOptions(compounds), null, 'four labelled compounds are the question (2016 P2 Q23)')
  assert.equal(unlabeledFigureOptions(compounds.replace(/\n(?:I{1,3}|IV)(?=\n|$)/g, '')), null, 'four structures alone stay on the stem')
})

await test('2024 P1 Chem Q4: "\\section*{Ans. (C) \\\\ Sol.}" is the key, not text glued onto option D', () => {
  const text = [
    '\\section*{CHEMISTRY}',
    '\\item[Q.] 3 Pick the option. Working text is long enough here.',
    '\\begin{itemize}',
    '\\item[(A)] one',
    '\\item[(B)] two',
    '\\item[(C)] three',
    '\\item[(D)] four',
    '\\end{itemize}',
    'Ans. (B)',
    'Sol. The structure is the second one, as the working shows.',
    '\\begin{itemize}',
    '\\item[Q.] 4 Among the following options, select the option in which each complex in Set-I shows geometrical isomerism.',
    '\\begin{itemize}',
    '\\item[(A)] Set - I: $\\left[\\mathrm{Ni}(\\mathrm{CO})_{4}\\right]$',
    '\\item[(B)] Set - I: $\\left[\\mathrm{PdCl}_{2}\\right]$',
    '\\item[(C)] Set - I: $\\left[\\mathrm{Co}(\\mathrm{en})_{2} \\mathrm{Cl}_{2}\\right]$',
    '\\item[(D)] Set - II: $\\left[\\mathrm{Cr}\\left(\\mathrm{H}_{2} \\mathrm{O}\\right)_{6}\\right] \\mathrm{Cl}_{3}$',
    '\\end{itemize}',
    '\\end{itemize}',
    '',
    '\\section*{Ans. (C) \\\\ Sol.}',
    'The complexes in Set-II are ionization isomers, so the working picks option C.',
    '\\item[Q.] 5 Next question text that is long enough to start a new block.',
    '(A) one (B) two (C) three (D) four',
    'Ans. A',
    'Sol. Working for the next question.',
  ].join('\n')
  const read = readInstituteSolutions(text, { institute: 'Official JEE Advanced archive' })
  const q4 = read?.entries?.get('chemistry:4')
  assert.ok(q4, 'Chem Q4 is read')
  assert.equal(q4.answer, 'C')
  assert.match(q4.solution, /ionization isomers/)
  assert.doesNotMatch(q4.question, /Ans\./)
})

await test('2024 P1 booklet match lists: \\item rows and a one-page tabular become List-I / List-II on the card', async () => {
  resetAll()
  const mathPad = Array.from({ length: 12 }, (_, i) => [
    `\\item[Q.] ${i + 1} Find the value of the expression number ${i + 1} in this question.`,
    `Ans. ${(i % 9) + 1}`,
    `Sol. Working for question ${i + 1} is long enough to keep as a solution.`,
  ].join('\n')).join('\n')
  const ocr = [
    'JEE ADVANCED 2024 PAPER 1 SOLUTIONS',
    '\\section*{MATHEMATICS}',
    mathPad,
    '\\item[Q.] 13 Let the straight line touch a circle with centre $(0, \\alpha)$ and radius r.',
    'Match each entry in List-I to the correct entries in List-II.',
    'List - I',
    '\\begin{tabular}[t]{|l|l|l|l|}',
    '\\hline (P) & $\\alpha$ equals & (1) & (-2, 4) \\\\',
    '\\hline (Q) & r equals & (2) & $\\sqrt{5}$ \\\\',
    '\\hline (R) & $\\mathrm{A}_{1}$ equals & (3) & (-2, 6) \\\\',
    '\\hline (S) & $\\mathrm{B}_{1}$ equals & (4) & 5 \\\\',
    '\\hline & & (5) & $(2,4)$ \\\\',
    '\\hline',
    '\\end{tabular}',
    'The correct option is:',
    '\\begin{itemize}',
    '\\item[(A)] (P) → (4) (Q) → (2) (R) → (1) (S) → (3)',
    '\\item[(B)] (P) → (2) (Q) → (4) (R) → (1) (S) → (3)',
    '\\item[(C)] (P) → (4) (Q) → (2) (R) → (5) (S) → (3)',
    '\\item[(D)] (P) → (2) (Q) → (4) (R) → (3) (S) → (5)',
    '\\end{itemize}',
    '',
    'Ans. C',
    'Sol. The working gives alpha = 5 and r = root 5, so the circle points follow.',
    '\\item[Q.] 14 Let the lines L1 and L2 intersect at R1 with a unit normal n.',
    'Match each entry in List-I to the correct entries in List-II.',
    '\\end{itemize}',
    '',
    'List - I',
    'List - II',
    '\\begin{itemize}',
    '\\item[(P)] $\\quad \\gamma$ equals',
    '\\item[(1)] $-\\hat{\\mathrm{i}}-\\hat{\\mathrm{j}}+\\hat{\\mathrm{k}}$',
    '\\item[(Q)] A possible choice for $\\hat{\\mathrm{n}}$ is',
    '\\item[(2)] $\\sqrt{\\frac{3}{2}}$',
    '\\item[(R)] $\\overrightarrow{\\mathrm{OR}_{1}}$ equals',
    '\\item[(3)] 1',
    '\\item[(S)] A possible value of the dot product is',
    '\\item[(4)] $\\frac{1}{\\sqrt{6}}$',
    '\\item[(5)] $\\sqrt{\\frac{2}{3}}$',
    '\\end{itemize}',
    '',
    'The correct option is:',
    '\\begin{itemize}',
    '\\item[(A)] (P) → (3) (Q) → (4) (R) → (1) (S) → (2)',
    '\\item[(B)] (P) → (5) (Q) → (4) (R) → (1) (S) → (2)',
    '\\item[(C)] (P) → (3) (Q) → (4) (R) → (1) (S) → (5)',
    '\\item[(D)] (P) → (3) (Q) → (1) (R) → (4) (S) → (5)',
    '\\end{itemize}',
    '',
    'Ans. C',
    'Sol. The working gives gamma = 1 and the normal from the cross product.',
  ].join('\n')
  const paper = addOfficialPyqPendingPaper({
    exam: 'jee-advanced',
    year: 2024,
    paper: 'Paper 1',
    status: 'pending_review',
    expectedQuestionCount: 14,
    uploadConfirmedExpected: 14,
    preparedText: ocr,
    questions: [{ id: 'seed', text: 'seed', printedNumber: 1 }],
  })
  const rebuilt = rebuildOfficialPyqFromInstituteSolutionsOcr(paper.id, { institute: 'Official JEE Advanced archive', ocrText: ocr })
  assert.equal(rebuilt.ok, true, rebuilt.error || 'rebuild ok')
  const qs = rebuilt.paper?.questions || []
  const circle = qs.find((q) => /touch a circle/.test(String(q?.text || '')))
  const lines = qs.find((q) => /lines L1 and L2/.test(String(q?.text || '')))
  assert.ok(circle && lines, 'both match-list cards are built')
  for (const [card, rowP, rowFive] of [
    [circle, /\(P\) \$\\alpha\$ equals/, /\(5\) \$\(2,4\)\$/],
    [lines, /\(P\) \$\\quad \\gamma\$ equals/, /\(5\) \$\\sqrt\{\\frac\{2\}\{3\}\}\$/],
  ]) {
    const text = String(card.text)
    assert.doesNotMatch(text, /\\begin\{tabular\}|\\item\b|\\hline/, text)
    assert.match(text, /List-I\n/, text)
    assert.match(text, /List-II\n/, text)
    assert.match(text, rowP, text)
    assert.match(text, rowFive, text)
    assert.equal(card.options?.length, 4)
    assert.equal(card.correctIndex, 2)
  }
  assert.ok(String(circle.text).indexOf('(S)') < String(circle.text).indexOf('\nList-II\n'), String(circle.text))
  assert.doesNotMatch(String(lines.text), /\(1\)[^\n]*\n\(Q\)/, 'List-I and List-II rows are not interleaved')
})

await test('Allen Ans. (Dropped) keeps the question, and a given list is not saved as the choices', async () => {
  const { instituteOptionsOf, repairInstituteCardOptions } = await import('../src/utils/instituteSolutionsMatch.js')
  const ocr = `\\section*{JEE-MAIN}
PHYSICS
\\item[36.] Consider light travelling from one medium to another and find the critical angle.
(1) one
(2) two
(3) three
(4) four
Ans. (3)
Sol. The critical angle follows from the two speeds of light.
\\item[37.] The following diagram shows a Zener diode as a voltage regulator. The resistor should be
(1) 4000
(2) 10
(3) 100
(4) 1000
Ans. (Dropped)
\\item[38.] In hydrogen atom spectrum the statements are
\\begin{itemize}
\\item[A.] the maximum wavelength of Lyman series
\\item[B.] the Balmer series lies in the visible region
\\item[C.] the minimum wavelength of Paschen series
\\item[D.] the minimum wavelength of Lyman series
\\end{itemize}
\\item[] Choose the correct answer from the options given below :
(1) B, D Only
(2) A, B and C Only
(3) A, B and D Only
(4) A, B Only
Ans. (2)
Sol. Lyman and Balmer follow from the printed wavelengths.
CHEMISTRY
\\item[61.] Given,
\\begin{itemize}
\\item[(A)] n = 5, m = -1
\\item[(B)] n = 3, l = 2, m = -1
\\end{itemize}
The maximum number of electrons with those quantum numbers are :
(1) 26 and 1
(2) 4 and 1
(3) 2 and 4
(4) 8 and 1
Ans. (4)
Sol. Eight electrons fit the first set and one electron fits the second.
\\item[63.] The statements that are incorrect about the complex are
A. It is red
B. It dissolves in water
C. The ion has unpaired electrons
D. The bond angle is close to 90
Choose the correct answer from the options given below :
\\begin{itemize}
\\item[(1)] C and E only
\\item[(2)] A, D and B only
\\item[(3)] B, C and E only
\\item[(4)] C and D only
\\end{itemize}
Ans. (3)
Sol. The printed complex is square planar and diamagnetic.`
  const read = readInstituteSolutions(ocr, { institute: 'Allen' })
  assert.equal(read?.entries?.get('physics:37')?.answer, 'Dropped')
  assert.match(String(read?.entries?.get('physics:37')?.question || ''), /Zener diode/)
  const q61 = read.entries.get('chemistry:61')
  assert.deepEqual(instituteOptionsOf(q61.question), ['26 and 1', '4 and 1', '2 and 4', '8 and 1'])
  const q63 = read.entries.get('chemistry:63')
  const opts63 = instituteOptionsOf(q63.question)
  assert.equal(opts63?.[2], 'B, C and E only')
  assert.equal(repairInstituteCardOptions(opts63), null)
})

await test('23 Jan graph sketch, broken equals, List-II table smash, and quantum l', async () => {
  const { mainMatchListsText } = await import('../src/utils/mainMatchLists.js')
  const { cleanMathpixCardText, restoreQuantumAzimuthalL } = await import('../src/utils/mathpixCleanPipeline.js')
  const graph = healInstituteSolutionMath(
    '$$\\begin{aligned}\n& \\\\\n& \\hdashline \\pi / 4 \\\\\n& \\hdashline\n\\end{aligned}$$\n$$A=3$$',
  )
  assert.equal(/hdashline/.test(graph), false, graph)
  assert.match(graph, /A=3/)
  assert.equal(mathDrawFailure(graph), '')

  const reflexive = healInstituteSolutionMath(
    '$$=7+7+5+3+1=23=\\ell$$\nMinimum number of element to be added to make it reflexive $=$\\mathrm{m}=4 \\Rightarrow\\{(1,1),(2,2),(3,3),(4,4)\\}$ minimum number of element to be added to make it symmetric $=\\mathrm{n}=6$',
  )
  assert.equal(/\$=\$\\mathrm/.test(reflexive), false, reflexive)
  assert.equal(mathDrawFailure(reflexive), '', reflexive)
  assert.equal(visibleLatexSourceHits(reflexive).length, 0, reflexive)

  const smashed = `Match List-I with List-II.
List-I
Functional group (detection)

A. Unsaturation (Baeyer's test)

B. Alcoholic group

C. Aldehyde group

D. Phenolic group

\\begin{tabular}[t]{|l|l|}
\\hline & List-II \\\\
\\hline & Change observed during detection \\\\
\\hline (I) &
\\begin{tabular}[t]{l}
Red colour \\\\
Appears
\\end{tabular} \\$\\\\
\\hline (II) &$ Silver mirror appears \\$\\\\
\\hline ($III) & Violet colour appears \\$\\\\
\\hline (IV) &$ Discharge of pink colour \\$\\\\
\\hline
\\end{tabular}$

Choose the correct answer from the options given below :`
  const lists = mainMatchListsText(smashed)
  assert.match(lists, /\(I\) Red colour Appears/)
  assert.match(lists, /\(III\) Violet colour appears/)
  assert.equal(/\\begin\{tabular\}/.test(lists), false, lists)
  const liveSmash = smashed.replace(/\\\$\\\\/g, '$\\\n')
  assert.match(mainMatchListsText(liveSmash), /\(II\) Silver mirror appears\n/)
  assert.equal(/appears \\/.test(mainMatchListsText(liveSmash)), false)

  const fourCol = String.raw`Match List-I with List-II.
\begin{tabular}[t]{|l|l|l|l|}
\hline List-I (Relation) & List-II (Law) \\
\hline A. & $\oint \overrightarrow{\mathrm{E}} \cdot \overrightarrow{\mathrm{d}} \mathrm{l}=-\frac{\mathrm{d}}{\mathrm{dt}} \oint \overrightarrow{\mathrm{B}} \cdot \overrightarrow{\mathrm{da}}$ & I. & Ampere's circuital law. \\
\hline B. & $\oint \mathrm{B} \cdot \overrightarrow{\mathrm{d}} \mathrm{l}=\mu_{0}(1+\epsilon_{0} \frac{\mathrm{~d} \phi_{\mathrm{E}}}{\mathrm{dt}})$ & II. & Faraday's laws of electromagnetic induction. \\
\hline (C) & $\oint \overrightarrow{\mathrm{E}} \cdot \overrightarrow{\mathrm{da}}=\frac{1}{\in_{0}} \int \rho \mathrm{dv}$ & III. & Ampere-Maxwell law \\
\hline (D) & $\oint \overrightarrow{\mathrm{B}} \cdot \overrightarrow{\mathrm{d}} \mathrm{l}=\mu_{0} \mathrm{I}$ & IV. & Gauss's law of electrostatics \\
\hline
\end{tabular}
Choose the correct answer from the options given below :`
  const four = mainMatchListsText(fourCol)
  assert.match(four, /\(B\) \$\\oint \\mathrm\{B\}/)
  assert.match(four, /\(I\+\\epsilon_\{0\}/)
  assert.match(
    mainMatchListsText(fourCol.replace('(1+', '\\left(1+').replace('{\\mathrm{dt}})$', '{\\mathrm{dt}}\\right)$')),
    /\\left\(I\+\\epsilon_\{0\}/,
  )
  assert.match(four, /\\epsilon_\{0\}/)
  assert.equal(/\\in_\{0\}/.test(four), false, four)
  assert.equal(/\\begin\{tabular\}/.test(four), false, four)

  const quantum = restoreQuantumAzimuthalL(
    'B. $\\mathrm{n}=3,1=2, \\mathrm{~m}_{1}=-1, \\mathrm{~m}_{\\mathrm{s}}=+\\frac{1}{2}$',
  )
  assert.match(quantum, /n\}=3, l = 2/)
  assert.match(cleanMathpixCardText('B. $\\mathrm{n}=3,1=2, \\mathrm{~m}_{1}=-1$'), /l = 2/)
})

await test('Allen prints a multi-option key as numbers, and a missing Ans. uses the nearest integer in the solution', () => {
  const multi = readInstituteSolutions(
    [
      'PHYSICS',
      'Q. 15 A prism is coated on the back face. The incident angle must be',
      '(1) between 15 and 20',
      '(2) 15',
      '(3) more than 25',
      '(4) less than 15',
      'Ans. (1, 2, 4)',
      'Sol. Total internal reflection at the back face needs the angle of incidence at most 15 degrees, so options 1, 2 and 4 all work.',
    ].join('\n'),
    { institute: 'Allen' },
  )
  assert.equal(multi.entries.get('physics:15')?.answer, 'A, B, D')

  const nearest = readInstituteSolutions(
    [
      'CHEMISTRY',
      'Q. 25 In compound (Q), the percentage of oxygen is ____ %. (Nearest integer)',
      'Sol.',
      '![](https://cdn.mathpix.com/cropped/demo-24.jpg?height=170&width=631&top_left_y=601&top_left_x=1167)',
      'Molecular mass of Q is = 157',
      "% of oxygen in product 'Q' is = 16/157 x 100 = 10.19 %",
    ].join('\n'),
    { institute: 'Allen' },
  )
  assert.equal(nearest.entries.get('chemistry:25')?.answer, '10')
})

resetAll()
if (failed) {
  console.error(`\n${failed} institute solutions test(s) failed`)
  process.exit(1)
}
console.log('\nAll institute solutions tests passed')
