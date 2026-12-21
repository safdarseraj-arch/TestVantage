/**
 * Exam page re-runs persistQuestionForBank on every card before the readiness check.
 * Published official PYQ cards must come through unchanged (JEE Adv 2020 P1 Q9 / Q24 regression:
 * "Sometimes" became a 3x3 vmatrix and Q24 options were replaced by Column-II labels).
 */
import assert from 'node:assert/strict'
import { persistQuestionForBank } from '../src/utils/persistUpload.js'
import { dedupeQuestionsForExam } from '../src/utils/testQuestionClone.js'
import { validatePaperForPublish } from '../src/utils/paperPublish.js'
import { validateQuestionReadiness } from '../src/utils/questionReadiness.js'

const officialMeta = {
  pyqYear: 2020,
  examPatternId: 'jee-advanced',
  paperId: 'jee-advanced-2020-paper-1',
  paperLabel: 'JEE Advanced 2020',
  pyqSession: 'Paper 1',
  imported: true,
  officialPyq: true,
  answerSource: 'institute',
}

const crop = (hash, box) =>
  `\\includegraphics{/api/official-pyq/original/crops/opyq-1797493771768-bag7rre-p18-${hash}.png?page=18&${box}}`

const q9 = {
  ...officialMeta,
  id: 'pyq-year-jee-advanced-2020-jee-advanced-2020-paper-1-q8',
  pyqSlot: 9,
  subject: 'physics',
  questionType: 'multiple_correct',
  correctIndices: [0, 1],
  text:
    'Sometimes it is convenient to construct a system of units so that all quantities can be expressed in terms of only one physical quantity. In one such system, dimensions of different quantities are given in terms of a quantity X as follows: $[$ position $]=\\left[\\mathrm{X}^{\\alpha}\\right] ;[$ Speed $]=\\left[\\mathrm{X}^{\\beta}\\right] ;[$ acceleration $]=\\left[\\mathrm{X}^{\\mathrm{p}}\\right] ;$ [Linear momentum $]=\\left[\\mathrm{X}^{\\mathrm{q}}\\right]$; $[$ force $]=\\left[\\mathrm{X}^{\\mathrm{r}}\\right]$. Then',
  options: [
    '$\\alpha+\\mathrm{p}=2 \\beta$',
    '$\\mathrm{p}+\\mathrm{q}-\\mathrm{r}=\\beta$',
    '$\\mathrm{p}-\\mathrm{q}+\\mathrm{r}=\\alpha$',
    '$\\mathrm{p}+\\mathrm{q}+\\mathrm{r}=\\beta$',
  ],
}

const q24 = {
  ...officialMeta,
  id: 'pyq-year-jee-advanced-2020-jee-advanced-2020-paper-1-q23',
  pyqSlot: 24,
  subject: 'chemistry',
  questionType: 'single_correct',
  correctIndex: 2,
  text: [
    'The Fischer projection of D-erythrose is shown below:',
    crop('96befbc7ccc4b9ee', 'x0=0.2750&y0=0.1042&x1=0.3638&y1=0.1750'),
    '',
    'D-Erythrose and its isomers are listed as P, Q, R and S in Column-I. Choose the correct relationship of P, Q, R and S with D-erythrose from Column-II.',
    'Column-I',
    `(P) ${crop('ae9aa3a81fde2da2', 'x0=0.3514&y0=0.2510&x1=0.5044&y1=0.3005')}`,
    `(Q) ${crop('24132ef428734347', 'x0=0.3465&y0=0.3230&x1=0.5044&y1=0.3700')}`,
    `(R) ${crop('cdbba788b99e86a0', 'x0=0.3477&y0=0.3915&x1=0.5044&y1=0.4390')}`,
    `(S) ${crop('13441099360ea81b', 'x0=0.3477&y0=0.4610&x1=0.5044&y1=0.5080')}`,
    'Column-II',
    '(1) Diastereomer',
    '(2) Identical',
    '(3) Enantiomer',
  ].join('\n'),
  options: [
    'P → 2, Q → 3, R → 2, S → 2',
    'P → 3, Q → 1, R → 1, S → 2',
    'P → 2, Q → 1, R → 1, S → 3',
    'P → 2, Q → 3, R → 3, S → 1',
  ],
}

const raw = [q9, q24]
for (const q of raw) {
  assert.ok(validateQuestionReadiness(q).ok, `published Q${q.pyqSlot} is ready as stored`)
}

// Same pipeline as src/pages/Exam.jsx (allAnswerable → paperReadiness).
const examCards = dedupeQuestionsForExam(raw.map((q) => persistQuestionForBank(q, raw)))
const [out9, out24] = examCards

assert.equal(out9.text, q9.text, 'Q9 stem must stay verbatim')
assert.ok(!/vmatrix/.test(out9.text), 'Q9 prose must not become a matrix')
assert.deepEqual(out9.options, q9.options)

assert.equal(out24.text, q24.text, 'Q24 stem must stay verbatim (crop URLs keep x0=, not \\times0)')
assert.deepEqual(out24.options, q24.options, 'Q24 keeps its four P→n answer codes')

const paper = validatePaperForPublish(examCards, { slots: [], strictKeys: true })
assert.ok(paper.ok, `exam page must show 0 issues: ${JSON.stringify(paper.problems)}`)

console.log('test-official-pyq-exam-page-untouched: ok')
