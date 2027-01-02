/**
 * JEE Advanced 2024 P2 (FIITJEE booklet): Chemistry Q48–Q49 share "PARAGRAPH I" (organic
 * compound P / copolymer U), yet Q49 got the Mathematics PARAGRAPH "II" (f(x) = sin^2 x).
 * Printed numbers 14–17 repeat in every subject, the "molecular weight of U" stem read as
 * inorganic so the chemistry paragraph looked like a conflict, and the maths paragraph was
 * not recognised as maths. A paragraph now stays inside its printed subject part, Quality
 * names a card whose paragraph sits under another subject, and the repair puts the card's
 * own paragraph back without touching the question.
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

const {
  extractOfficialPyqParagraphsFromOcr,
  officialPyqPassageSubjectMismatch,
  passageConflictsCard,
  recoverOfficialPyqPassageFromSource,
  withOfficialPyqPassageSubjectRepaired,
} = await import('../src/utils/passage.js')
const { cutAdminPassagesFromOcr } = await import('../src/utils/officialPyqAdminFacts.js')
const { officialPyqCardDamageReason } = await import('../src/utils/officialPyqLocalQuality.js')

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

const mathPara =
  'Let $\\mathrm{f}:\\left[0, \\frac{\\pi}{2}\\right] \\rightarrow[0,1]$ be the function defined by $\\mathrm{f}(\\mathrm{x})=\\sin ^{2} \\mathrm{x}$ and let $\\mathrm{g}:\\left[0, \\frac{\\pi}{2}\\right] \\rightarrow[0, \\infty)$ be the function defined by $\\mathrm{g}(\\mathrm{x})=\\sqrt{\\frac{\\pi \\mathrm{x}}{2}-\\mathrm{x}^{2}}$.'
const chemPara =
  'An organic compound P with molecular formula $\\mathrm{C}_{9} \\mathrm{H}_{18} \\mathrm{O}_{2}$ decolorizes bromine water and also shows positive iodoform test. P on ozonolysis followed by treatment with $\\mathrm{H}_{2} \\mathrm{O}_{2}$ gives Q and R. Complete copolymerization of 500 moles of $\\mathbf{Q}$ and 500 moles of R gives one mole of a single acyclic copolymer U.'
const chemPara2 =
  'When potassium iodide is added to an aqueous solution of potassium ferricyanide, a reversible reaction is observed in which a complex P is formed.'

const OCR = [
  '\\section*{FIITJEE SOLUTIONS TO JEE (ADVANCED) - 2024 (PAPER-2) Mathematics}',
  '',
  'Q. 13 The number of real solutions of the equation is $\\_\\_\\_\\_$',
  'Ans. 2',
  '',
  '\\section*{PARAGRAPH "II"}',
  '',
  mathPara,
  '(There are two questions based on PARAGRAPH "II", the question given below is one of them)',
  'Q. 16 The value of $2 \\int_{0}^{\\frac{\\pi}{2}} \\mathrm{f}(\\mathrm{x}) \\mathrm{g}(\\mathrm{x}) \\mathrm{dx}$ is \\_\\_\\_\\_',
  'Ans. 0.00',
  '',
  'Sol. $I_{1}=0$',
  '',
  '\\section*{PARAGRAPH "II"}',
  '',
  mathPara,
  '(There are two questions based on PARAGRAPH "II", the question given below is one of them)',
  'Q. 17 The value of $\\frac{16}{\\pi^{3}} \\int_{0}^{\\frac{\\pi}{2}} \\mathrm{f}(\\mathrm{x}) \\mathrm{g}(\\mathrm{x}) \\mathrm{dx}$ is \\_\\_\\_\\_',
  'Ans. 0.25',
  '',
  'Sol. $I=\\frac{1}{4}$',
  '',
  '\\section*{Chemistry}',
  '',
  'Q. 13 The total number of methyl group(s) in compound S is \\_\\_\\_\\_.',
  'Ans. 12',
  '',
  '"PARAGRAPH I"',
  chemPara,
  'Q. 14 Sum of number of oxygen atoms in S and T is \\_\\_\\_\\_.',
  '',
  'Ans. 2',
  'Sol. Sum of oxygen atom in S and T = 2',
  '',
  '\\section*{"PARAGRAPH I"}',
  '',
  chemPara,
  'Q. 15 The molecular weight of U is \\_\\_\\_\\_.',
  '',
  'Ans. 93018',
  'Sol. Weight of U = Weight of (Q + R) - Weight of water',
  '',
  '"PARAGRAPH II"',
  chemPara2,
  'Q. 16 The number of moles of potassium iodide required to produce two moles of P is \\_\\_\\_\\_.',
  'Ans. 3',
  '',
].join('\n')

const chemQ15 = {
  subject: 'chemistry',
  questionType: 'numerical',
  printedNumber: 15,
  questionNumber: 49,
  text: 'The molecular weight of U is \\_\\_\\_\\_.',
  options: [],
  correctNumerical: 93018,
  solution: 'Weight of U = Weight of (Q + R) - Weight of water',
  passageId: 'admin-chemistry-14-15',
  passageGroup: 'admin-chemistry-14-15',
  passageRole: 'comprehension_child',
}

await test('the copolymer-U stem and its organic paragraph are not a subject conflict', () => {
  assert.equal(passageConflictsCard(`${chemQ15.text} chemistry`, chemPara), false)
  assert.equal(passageConflictsCard(`${chemQ15.text} chemistry`, mathPara), true)
})

await test('each OCR paragraph knows the subject part it is printed in', () => {
  const paras = extractOfficialPyqParagraphsFromOcr(OCR)
  const math = paras.filter((p) => /sin \^\{2\}/.test(p.passageText))
  const chem = paras.filter((p) => /organic compound P/.test(p.passageText))
  assert.ok(math.length >= 1 && math.every((p) => p.subject === 'mathematics'))
  assert.ok(chem.length >= 1 && chem.every((p) => p.subject === 'chemistry'))
})

await test('Chemistry Q15 recovers the chemistry paragraph, never the maths one', () => {
  const got = recoverOfficialPyqPassageFromSource({ ...chemQ15, passageText: '' }, OCR)
  assert.match(String(got.passageText ?? ''), /organic compound P/)
  assert.doesNotMatch(String(got.passageText ?? ''), /sin \^\{2\}/)
})

await test('a maths paragraph on a chemistry card is named and repaired without touching the stem', () => {
  const mixed = { ...chemQ15, passageText: mathPara }
  assert.equal(officialPyqPassageSubjectMismatch(mixed, OCR), 'mathematics')
  assert.equal(officialPyqPassageSubjectMismatch({ ...chemQ15, passageText: chemPara }, OCR), '')
  const fixed = withOfficialPyqPassageSubjectRepaired(mixed, OCR)
  assert.equal(fixed.text, chemQ15.text)
  assert.match(String(fixed.passageText ?? ''), /organic compound P/)
  assert.equal(officialPyqPassageSubjectMismatch(fixed, OCR), '')
  const handTyped = { ...mixed, passageSource: 'admin_edit' }
  assert.equal(withOfficialPyqPassageSubjectRepaired(handTyped, OCR), handTyped)
})

await test('Quality flags the card whose paragraph sits under another subject', () => {
  const chemQ14 = {
    ...chemQ15,
    printedNumber: 14,
    questionNumber: 48,
    text: 'Sum of number of oxygen atoms in S and T is \\_\\_\\_\\_.',
    correctNumerical: 2,
    solution: 'Sum of oxygen atom in S and T = 2',
    passageText: chemPara,
  }
  const paper = { id: 'opyq-passage-subject-mix-test', status: 'pending_review', preparedText: OCR, questions: [chemQ14, { ...chemQ15, passageText: mathPara }] }
  assert.match(officialPyqCardDamageReason(paper, 1), /printed in the Mathematics part/)
  assert.doesNotMatch(officialPyqCardDamageReason(paper, 0), /printed in the .* part of the paper/)
})

await test('admin facts cut the quoted "PARAGRAPH I" heading for both chemistry cards', () => {
  const slots = [
    { subject: 'mathematics', printed: 13, passage: '' },
    { subject: 'mathematics', printed: 16, passage: 'mathematics:16-17' },
    { subject: 'mathematics', printed: 17, passage: 'mathematics:16-17' },
    { subject: 'chemistry', printed: 13, passage: '' },
    { subject: 'chemistry', printed: 14, passage: 'chemistry:14-15' },
    { subject: 'chemistry', printed: 15, passage: 'chemistry:14-15' },
    { subject: 'chemistry', printed: 16, passage: 'chemistry:16-17' },
  ]
  const cut = cutAdminPassagesFromOcr(OCR, slots)
  assert.match(String(cut.get('chemistry:14-15') ?? ''), /organic compound P/)
  assert.doesNotMatch(String(cut.get('chemistry:14-15') ?? ''), /sin \^\{2\}/)
  assert.match(String(cut.get('mathematics:16-17') ?? ''), /sin \^\{2\}/)
})

if (failed) {
  console.error(`\n${failed} test(s) failed`)
  process.exit(1)
}
console.log('\nofficial PYQ passage subject mix: all passed')
