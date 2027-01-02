/**
 * Unified upload pipeline manifest tests:
 *  - Single official PDF & single institute solutions booklet
 *  - 3 subject-wise PDFs selected out of order (sorted Physics -> Chemistry -> Maths)
 *  - Question PDF + separate answer-key PDF (end-to-end sidecar merge)
 *  - Question PDF + separate institute solutions booklet (attaches answers/solutions, keeps official stems)
 *  - 3 subject-wise question PDFs + 1 solutions PDF
 *  - Server classify hints (institute booklet, Hindi-only flag)
 *  - Book exercise stable bookExerciseKey matching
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

const {
  applyUploadManifestSidecars,
  buildOfficialPyqUploadManifest,
  classifyOcrUploadRole,
  describeUploadManifestPlan,
  inferSubjectPartFromFileName,
  inferUploadRoleFromFileName,
  mergeExtractsForUpload,
  orderFilesBySubjectPart,
} = await import('../src/utils/uploadPipelineManifest.js')
const { importQuestionsToOfficialPyqPending } = await import('../src/utils/officialPyqApproval.js')
const { getOfficialPyqPendingPaper } = await import('../src/utils/officialPyqPendingStore.js')
const { bookPaperExerciseKey } = await import('../src/utils/bookSolutions.js')

// 1. Filename role & subject part inference
assert.equal(inferUploadRoleFromFileName('JA2023P2_solutions.pdf'), 'solutions')
assert.equal(inferUploadRoleFromFileName('FIITJEE_2023_P2.pdf'), 'solutions')
assert.equal(inferUploadRoleFromFileName('JEE_Advanced_Paper1.pdf'), 'question')
assert.equal(inferUploadRoleFromFileName('2023_shift1.pdf'), 'combined')
assert.equal(inferSubjectPartFromFileName('JEE_2024_Maths.pdf'), 'mathematics')
assert.equal(inferSubjectPartFromFileName('2024_Physics_Part1.pdf'), 'physics')
assert.equal(inferSubjectPartFromFileName('chem_paper.pdf'), 'chemistry')

// 2. Out-of-order 3 subject-wise PDFs sort into Physics -> Chemistry -> Mathematics
const unsorted = [
  { name: 'JA2024_Maths.pdf' },
  { name: 'JA2024_Chemistry.pdf' },
  { name: 'JA2024_Physics.pdf' },
]
assert.deepEqual(
  orderFilesBySubjectPart(unsorted).map((f) => f.name),
  ['JA2024_Physics.pdf', 'JA2024_Chemistry.pdf', 'JA2024_Maths.pdf'],
)

const subjectManifest = buildOfficialPyqUploadManifest(unsorted)
assert.equal(subjectManifest.mode, 'subject_parts')
assert.equal(subjectManifest.primaryFileIndex, 2, 'Physics is primary file index')
assert.match(describeUploadManifestPlan(subjectManifest), /Physics → Chemistry → Mathematics/)

const mergedSubjects = mergeExtractsForUpload(
  [
    { visionText: 'MATH_BLOCK' },
    { visionText: 'CHEM_BLOCK' },
    { visionText: 'PHY_BLOCK' },
  ],
  subjectManifest,
)
const mergedText = String(mergedSubjects.extract?.visionText || '')
assert.ok(mergedText.indexOf('PHY_BLOCK') < mergedText.indexOf('CHEM_BLOCK'))
assert.ok(mergedText.indexOf('CHEM_BLOCK') < mergedText.indexOf('MATH_BLOCK'))

// 3. Question PDF + separate answer key PDF
const qPlusAnsManifest = buildOfficialPyqUploadManifest(
  [{ name: 'JA2024_answers-key.pdf' }, { name: 'JA2024_paper.pdf' }],
  [
    { visionText: 'ANSWER KEY\n1. (B)\n2. (C)' },
    { visionText: 'Q.1 foo\n(A) 1\n' + 'x '.repeat(400) },
  ],
)
assert.equal(qPlusAnsManifest.mode, 'questions_plus_solutions')
assert.equal(qPlusAnsManifest.primaryFileIndex, 1, 'Question paper is stored as primary original, not answer key')
assert.match(describeUploadManifestPlan(qPlusAnsManifest), /Combined upload/)

const { extract: qExtract, manifest: qWithSol } = mergeExtractsForUpload(
  [
    { visionText: 'ANSWER KEY\n1. (B)\n2. (C)' },
    { visionText: 'Q.1 stem text', text: 'Q.1 stem text' },
  ],
  qPlusAnsManifest,
)
assert.ok(String(qExtract?.visionText).includes('Q.1 stem text'))
assert.ok(!String(qExtract?.visionText).includes('ANSWER KEY'))
assert.ok(String(qWithSol.solutionsText).includes('1. (B)'))

// End-to-end sidecar apply for plain answer key
const pendingPlain = importQuestionsToOfficialPyqPending({
  exam: 'jee-advanced',
  year: 2024,
  session: 'Paper 1',
  paperLabel: 'JEE Advanced 2024 P1',
  questions: [
    { text: 'Q.1 Find value of x.', options: ['1', '2', '3', '4'], printedNumber: 1, pyqSlot: 1 },
    { text: 'Q.2 Find value of y.', options: ['5', '6', '7', '8'], printedNumber: 2, pyqSlot: 2 },
  ],
})
const plainSide = applyUploadManifestSidecars(pendingPlain.id, qWithSol)
assert.equal(plainSide.ok, true)
assert.equal(plainSide.applied, true)
assert.equal(plainSide.kind, 'answer_file')
const updatedPlain = getOfficialPyqPendingPaper(pendingPlain.id)
assert.equal(updatedPlain.questions[0].correctIndex, 1, 'Q1 got (B)')
assert.equal(updatedPlain.questions[1].correctIndex, 2, 'Q2 got (C)')

// 4. Question PDF + separate institute solutions booklet (keeps official stems, attaches answers & solutions)
const bookletOcr =
  'FIITJEE Solutions\n' +
  Array.from(
    { length: 12 },
    (_, i) =>
      `Q.${i + 1} Official question number ${i + 1} with enough stem words.\n(A) 1\n(B) 2\n(C) 3\n(D) 4\nAns. (C)\nSol. Worked step for question ${i + 1} gives option C clearly.`,
  ).join('\n\n')
assert.equal(classifyOcrUploadRole(bookletOcr).role, 'solutions')
assert.equal(classifyOcrUploadRole(bookletOcr).instituteBooklet, true)

const pendingOfficial = importQuestionsToOfficialPyqPending({
  exam: 'jee-advanced',
  year: 2024,
  session: 'Paper 2',
  paperLabel: 'JEE Advanced 2024 P2',
  questions: Array.from({ length: 12 }, (_, i) => ({
    text: `Official question number ${i + 1} with enough stem words.`,
    options: ['1', '2', '3', '4'],
    printedNumber: i + 1,
    pyqSlot: i + 1,
    questionNumber: i + 1,
    subject: 'physics',
  })),
})
const instSide = applyUploadManifestSidecars(
  pendingOfficial.id,
  {
    mode: 'questions_plus_solutions',
    solutionsText: bookletOcr,
    solutionsFileNames: ['FIITJEE_2024_P2.pdf'],
    instituteHint: 'FIITJEE',
    questionFiles: [],
    primaryFileIndex: 0,
    hasHindiOnly: false,
  },
  { institute: 'FIITJEE' },
)
assert.equal(instSide.ok, true)
assert.equal(instSide.applied, true)
assert.equal(instSide.kind, 'institute_attached')
const updatedOfficial = getOfficialPyqPendingPaper(pendingOfficial.id)
assert.equal(updatedOfficial.questions[0].text, 'Official question number 1 with enough stem words.')
assert.equal(updatedOfficial.questions[0].correctIndex, 2, 'Attached institute answer (C)')
assert.match(String(updatedOfficial.questions[0].solution || ''), /Worked step for question 1/)

// 5. 3 subject-wise question PDFs + 1 solutions PDF
const fourFiles = buildOfficialPyqUploadManifest([
  { name: '2024_Maths_QP.pdf' },
  { name: '2024_Physics_QP.pdf' },
  { name: '2024_Chem_QP.pdf' },
  { name: '2024_Solutions.pdf' },
])
assert.equal(fourFiles.mode, 'questions_plus_solutions')
assert.equal(fourFiles.primaryFileIndex, 1, 'Physics QP is primary')

// 6. Server hints: institute combined + Hindi-only warning
const withHint = buildOfficialPyqUploadManifest(
  [{ name: 'JA2023P2.pdf' }],
  [],
  [{ ok: true, role: 'institute_combined', institute_hint: 'FIITJEE', hindi_only: false }],
)
assert.equal(withHint.mode, 'institute_combined')
assert.match(describeUploadManifestPlan(withHint), /FIITJEE solutions booklet/)

const hindiHint = buildOfficialPyqUploadManifest(
  [{ name: 'paper_hi.pdf' }],
  [],
  [{ ok: true, role: 'question', hindi_only: true }],
)
assert.equal(hindiHint.hasHindiOnly, true)

// 7. Book exercise stable key preference
assert.equal(
  bookPaperExerciseKey({ bookExercise: 'Exercise 3.1 (continued, Q 21-40)', bookExerciseKey: 'exercise31' }),
  'exercise31',
)

console.log('test-upload-pipeline-manifest: ok')
