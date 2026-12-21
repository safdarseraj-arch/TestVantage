/**
 * A published paper's questions never change: every repair, re-parse, heal, auto-fix, compare,
 * institute-solutions and card-edit path refuses it, a stale pending copy saved over it cannot move
 * it back to Pending, and an older stored copy with more cards does not replace it on reload.
 * Read-only checks (Quality check, Approve check, per-card damage reason) still answer.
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

const pending = await import('../src/utils/officialPyqPendingStore.js')
const {
  OFFICIAL_PYQ_PENDING_PAPER_KEY_PREFIX,
  addOfficialPyqPendingPaper,
  clearOfficialPyqPendingPapers,
  getOfficialPyqPendingPaper,
  reloadOfficialPyqPendingFromStorage,
  updateOfficialPyqPendingPaper,
} = pending
const {
  localOfficialPyqQualityCheck,
  officialPyqCardDamageReason,
  persistOfficialPyqQualityRun,
  repairOfficialPyqUntilQuality,
} = await import('../src/utils/officialPyqLocalQuality.js')
const { autoFixFlaggedOfficialPyqCards } = await import('../src/utils/officialPyqAutoFix.js')
const { autoFixAfterOfficialPyqFactsConfirmed } = await import('../src/utils/officialPyqFactsAutoFix.js')
const { saveOfficialPyqCompareResult } = await import('../src/utils/officialPyqOriginalCompare.js')
const { healAndPersistOfficialPyqPaper, reExtractOfficialPyqPendingPaperLocal } = await import(
  '../src/utils/officialPyqLocalReparse.js'
)
const { reExtractOfficialPyqPendingPaper, validateOfficialPyqForApprove } = await import('../src/utils/officialPyqApproval.js')
const cardEdit = await import('../src/utils/officialPyqCardEdit.js')
const inst = await import('../src/utils/officialPyqInstituteSolutions.js')
const { healOfficialPyqGapsFromSavedPdf } = await import('../src/utils/officialPyqHealFromSavedPdf.js')
const { autoCropReactionSchemesOnPaper } = await import('../src/utils/officialPyqAutoSchemeCrop.js')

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

globalThis.fetch = async () => {
  throw new Error('no network in this test')
}

const SOL_FIG = 'https://cdn.mathpix.com/cropped/aaaa1111-2222-3333-4444-555566667777-14.jpg?height=110&width=570&top_left_y=1574&top_left_x=1120'
const OCR = [
  'PART-I : PHYSICS',
  '',
  '*Q. 1 A block of mass 5 kg moves along the x-direction subject to the force F = (-20x + 10) N. At t = 0 it is at rest at x = 1 m. The position and momentum of the block at t = pi/4 s are',
  '(A) - 0.5 m, 5 kg m/s',
  '(B) 0.5 m, 0 kg m/s',
  '(C) 0.5 m, -5 kg m/s',
  '(D) - 1 m, 5 kg m/s',
  '',
  'Ans. C',
  `![](${SOL_FIG})`,
  '',
  'Sol. The acceleration is a = -4(x - 1/2), so x = 1/2 + 1/2 cos(2t) and the momentum is -5 kg m/s.',
  '',
  '*Q. 2 A wire loop carries a current and is placed in a magnetic field with its plane along the field. The net force on it is',
  '(A) 1 N',
  '(B) 2 N',
  '(C) 0 N',
  '(D) 4 N',
  '',
  'Ans. C',
  'Sol. The force on a closed loop in a uniform field is zero.',
  '',
  'PART-II : CHEMISTRY',
  '',
  '*Q. 1 Which gas is evolved when zinc reacts with dilute hydrochloric acid?',
  '(A) Oxygen',
  '(B) Hydrogen',
  '(C) Chlorine',
  '(D) Nitrogen',
  '',
  'Ans. B',
  'Sol. Zinc displaces hydrogen from dilute acid.',
].join('\n')

/** Cards with the slips a repair would "fix": a lost solution picture, page spacing in options, a stray heading. */
const QUESTIONS = [
  {
    printedNumber: 1,
    questionNumber: 1,
    pyqSlot: 1,
    subject: 'physics',
    questionType: 'single_correct',
    text: 'A block of mass 5 kg moves along the x-direction subject to the force F = (-20x + 10) N. At t = 0 it is at rest at x = 1 m. The position and momentum of the block at t = pi/4 s are',
    options: ['- 0.5 m, 5 kg m/s', '0.5 m, \\quad 0 kg m/s', '0.5 m, -5 kg m/s', '- 1 m, 5 kg m/s'],
    correctIndex: 2,
    answerSource: 'institute',
    solution: 'The acceleration is a = -4(x - 1/2), so x = 1/2 + 1/2 cos(2t) and the momentum is -5 kg m/s.',
    solutionSource: 'institute',
  },
  {
    printedNumber: 2,
    questionNumber: 2,
    pyqSlot: 2,
    subject: 'physics',
    questionType: 'single_correct',
    text: 'A wire loop carries a current and is placed in a magnetic field with its plane along the field. The net force on it is\nPART-II : CHEMISTRY',
    options: ['1 N', '2 N', '0 N', '4 N'],
    correctIndex: 2,
    answerSource: 'institute',
    solution: 'The force on a closed loop in a uniform field is zero.',
    solutionSource: 'institute',
  },
  {
    printedNumber: 1,
    questionNumber: 3,
    pyqSlot: 3,
    subject: 'chemistry',
    questionType: 'single_correct',
    text: 'Which gas is evolved when zinc reacts with dilute hydrochloric acid?',
    options: ['Oxygen', 'Hydrogen', 'Chlorine', 'Nitrogen'],
    correctIndex: 1,
    answerSource: 'institute',
    solution: 'Zinc displaces hydrogen from dilute acid.',
    solutionSource: 'institute',
  },
]

clearOfficialPyqPendingPapers()
const added = addOfficialPyqPendingPaper({
  exam: 'jee-advanced',
  year: 2019,
  session: 'Paper 1',
  paperLabel: 'JEE Advanced 2019 Paper 1',
  paperId: 'jee-advanced-2019-paper-1',
  sourceLabel: 'test',
  status: 'published',
  preparedText: OCR,
  expectedQuestionCount: 3,
  instituteSolutions: { institute: 'Test', rebuiltFromOcr: true, subjectOrdered: true },
  questions: QUESTIONS,
})
const ID = added.id
const snapshot = JSON.stringify(getOfficialPyqPendingPaper(ID).questions)

function assertUntouched(label) {
  const now = getOfficialPyqPendingPaper(ID)
  assert.equal(now.status, 'published', `${label}: status`)
  assert.equal(JSON.stringify(now.questions), snapshot, `${label}: questions changed`)
}

await test('read-only checks still answer on a published paper', () => {
  const paper = getOfficialPyqPendingPaper(ID)
  const quality = localOfficialPyqQualityCheck(paper)
  assert.ok(Array.isArray(quality.failedGoTo))
  assert.equal(typeof officialPyqCardDamageReason(paper, 0), 'string')
  const gate = validateOfficialPyqForApprove(paper)
  assert.equal(gate.ok, false)
  assertUntouched('read-only checks')
})

await test('a repaired copy saved back does not change the published questions', () => {
  const out = repairOfficialPyqUntilQuality(structuredClone(getOfficialPyqPendingPaper(ID)))
  updateOfficialPyqPendingPaper(ID, { questions: out.paper.questions })
  updateOfficialPyqPendingPaper(ID, { questions: out.paper.questions, allowPublishedQuestionWrite: true })
  assertUntouched('repair save')
})

await test('Quality run flags only', () => {
  const saved = persistOfficialPyqQualityRun(getOfficialPyqPendingPaper(ID))
  assert.equal(saved?.questionsChanged, false)
  assertUntouched('persistOfficialPyqQualityRun')
})

await test('auto-fix, facts auto-fix and compare save refuse', async () => {
  const out = await autoFixFlaggedOfficialPyqCards(ID, {
    compare: async () => ({ verdict: 'differs', differences: [{ kind: 'missing_text', detail: 'x' }], suggested_text: 'REWRITTEN' }),
  })
  assert.equal(out.ok, false)
  await autoFixAfterOfficialPyqFactsConfirmed(ID, { canCompare: true })
  assert.equal(
    saveOfficialPyqCompareResult(ID, 0, { verdict: 'differs', differences: [], suggested_text: 'REWRITTEN' }, QUESTIONS[0]),
    null,
  )
  const crop = await autoCropReactionSchemesOnPaper(ID)
  assert.equal(crop.ok, false)
  assertUntouched('auto-fix / compare')
})

await test('re-parse and heal refuse', () => {
  assert.equal(reExtractOfficialPyqPendingPaperLocal(getOfficialPyqPendingPaper(ID)).ok, false)
  assert.equal(reExtractOfficialPyqPendingPaper(getOfficialPyqPendingPaper(ID)).ok, false)
  assert.equal(healAndPersistOfficialPyqPaper(getOfficialPyqPendingPaper(ID)).changed, false)
  assertUntouched('re-parse / heal')
})

await test('card edits refuse', () => {
  const card = getOfficialPyqPendingPaper(ID).questions[0]
  const draft = { ...cardEdit.officialPyqDraftFromCard(card), text: 'HAND EDIT' }
  assert.equal(cardEdit.saveOfficialPyqCardEdit(ID, 0, draft).ok, false)
  assert.equal(cardEdit.approveOfficialPyqCard(ID, 0).ok, false)
  assert.equal(cardEdit.restoreOfficialPyqCardFromScan(ID, 0).ok, false)
  assert.equal(cardEdit.undoOfficialPyqCardEdit(ID, 0).ok, false)
  assert.equal(cardEdit.recheckOfficialPyqCardQuality(ID, 0), null)
  assertUntouched('card edits')
})

await test('institute solutions and saved-PDF heal refuse', async () => {
  inst.applyInstituteSolutionsToOfficialPyqPaper(ID, OCR, { institute: 'Test' })
  inst.rebuildOfficialPyqFromInstituteSolutionsOcr(ID, { institute: 'Test', ocrText: OCR })
  inst.realignOfficialPyqCardsFromInstituteOcr(ID, { institute: 'Test', ocrText: OCR })
  inst.healMissingOfficialPyqSlotsFromSolutionsOcr(ID, { institute: 'Test' })
  inst.maybeRebuildPendingFromSolutionsOcr(ID, { institute: 'Test', minCount: 99 })
  inst.clearPoorInstituteSolutionsForHybrid(ID)
  inst.repairOfficialPyqBookletFromMathpixNotes(ID)
  await inst.applyInstituteSolutionFiguresToPaper(ID, [{ printedNumber: 1, subject: 'physics', url: SOL_FIG }])
  const gaps = await healOfficialPyqGapsFromSavedPdf(ID)
  assert.equal(gaps.ok, false)
  assertUntouched('institute / saved PDF')
})

await test('a stale pending copy saved over the paper keeps it published', () => {
  const stale = { ...getOfficialPyqPendingPaper(ID), status: 'pending_review' }
  updateOfficialPyqPendingPaper(ID, { ...stale, questions: [{ ...QUESTIONS[0], text: 'STALE' }, ...QUESTIONS.slice(1)] })
  updateOfficialPyqPendingPaper(ID, { status: 'rejected', questions: [] , allowEmptyQuestions: true })
  assertUntouched('stale pending save')
})

await test('an older stored copy with more cards does not replace it on reload', () => {
  const key = `${OFFICIAL_PYQ_PENDING_PAPER_KEY_PREFIX}${ID}`
  const light = JSON.parse(localStorage.getItem(key) || 'null')
  assert.ok(light?.id, 'item key exists')
  const older = {
    ...light,
    status: 'pending_review',
    questions: [...QUESTIONS.map((q) => ({ ...q, text: `${q.text} OLDER` })), { ...QUESTIONS[2], pyqSlot: 4, text: 'EXTRA' }],
  }
  localStorage.setItem(key, JSON.stringify(older))
  reloadOfficialPyqPendingFromStorage()
  assertUntouched('reload with older item copy')
})

await test('Unpublish still moves the paper to Approved with the same questions', () => {
  const saved = updateOfficialPyqPendingPaper(ID, { status: 'approved' })
  assert.equal(saved.status, 'approved')
  assert.equal(JSON.stringify(saved.questions), snapshot)
})

if (failed) {
  console.error(`\n${failed} published-untouched test(s) failed`)
  process.exit(1)
}
console.log('\nAll published-untouched tests passed.')
