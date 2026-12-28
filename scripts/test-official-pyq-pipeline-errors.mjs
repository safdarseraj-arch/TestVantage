import assert from 'node:assert/strict'

const mem = new Map()
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
  clear: () => mem.clear(),
  get length() { return mem.size },
  key: (i) => [...mem.keys()][i] ?? null,
}
globalThis.sessionStorage = globalThis.localStorage

const log = await import('../src/utils/appErrorLog.js')
const pipe = await import('../src/utils/officialPyqPipelineErrors.js')
const store = await import('../src/utils/officialPyqPendingStore.js')
const { importQuestionsToOfficialPyqPending } = await import('../src/utils/officialPyqApproval.js')
const repair = await import('../src/utils/officialPyqUploadRepair.js')

log.__resetAppErrorLogForTests()

const classify = (message, source = 'quality_check') => pipe.classifyPipelineError({ message, source, knownErrorId: 'answer-not-in-options' })
assert.deepEqual(classify('Go to Q 7. A picture on this card is cut off.'), ['crop'])
assert.deepEqual(classify('Gemini did not answer in time. Click Compare this question again.', 'compare_question'), ['service'])
assert.deepEqual(classify('Question 4 was not found in the original paper.', 'compare_question'), ['not-found'])
assert.deepEqual(classify('Go to Q 50. A fraction was read as a reaction arrow; the printed symbol is put back from the original page.'), ['math'])
assert.deepEqual(classify('Go to Q 33. The paper facts say this question has a passage, and the card has none.'), ['passage'])

const makeQuestions = (n) => Array.from({ length: n }, (_, i) => ({
  text: `Calculate the value of quantity number ${i + 1} for the given physical system.`,
  options: [],
  questionType: 'numerical',
  correctNumerical: i + 1,
  subject: 'physics',
}))

const imported = importQuestionsToOfficialPyqPending({
  exam: 'jee-advanced',
  year: 2019,
  session: 'Paper 2',
  paperLabel: 'JEE Advanced 2019',
  notes: 'Imported from JA2019P2.pdf\n\nExtract summary: Found 8 questions (detected ~10 in OCR) · 2 Gemini row(s) rejected · source: mathpix-canonical',
  preparedText: '',
  expectedQuestionCount: 10,
  uploadConfirmedExpected: 10,
  questions: makeQuestions(8),
})
assert.ok(imported?.id)
let entries = log.listAppErrorsSync()
const missing = entries.find((e) => e.pipeline?.category === 'missing-questions')
assert.ok(missing, 'initial short upload is recorded')
assert.equal(missing.pipeline.found, 8)
assert.equal(missing.pipeline.expected, 10)
assert.equal(missing.pipeline.rejected, 2)
assert.equal(missing.status, 'open')
assert.equal(entries.filter((e) => e.pipeline?.record).length, 1)
assert.equal(log.countOpenAppErrors(), entries.filter((e) => e.status === 'open').length)

const saved = store.getOfficialPyqPendingPaper(imported.id)
store.updateOfficialPyqPendingPaper(saved.id, { questions: makeQuestions(10) })
const full = store.getOfficialPyqPendingPaper(saved.id)
pipe.finishPipelineRepairLog(full, { passed: true, failedGoTo: [], lines: [] }, { final: true })
const fixed = log.listAppErrorsSync().find((e) => e.id === missing.id)
assert.equal(fixed.status, 'auto_fixed')
assert.equal(fixed.pipeline.found, 8, 'original count remains available after repair')
assert.equal(fixed.pipeline.finalFound, 10)

// Background repair records remaining errors and failed steps.
const p2 = store.addOfficialPyqPendingPaper({
  exam: 'jee-advanced', year: 2018, session: 'Paper 1', sourceLabel: 'test', questions: makeQuestions(2),
})
const broken = { passed: false, failedGoTo: [1], lines: ['Go to Q 1. A picture on this card is cut off.'] }
await repair.startOfficialPyqUploadRepair(p2.id, {
  deps: {
    check: () => broken,
    persist: () => {},
    todo: () => [],
    humanEdited: () => false,
    autoFix: async () => ({ ok: true, fixed: [] }),
    status: async () => ({ available: false }),
    heal: async () => { throw new Error('saved PDF unavailable') },
    needsPrinted: () => false,
    printed: async () => ({}),
    logCheck: pipe.recordPipelineCheck,
    logFinish: pipe.finishPipelineRepairLog,
  },
})
entries = log.listAppErrorsSync()
assert.ok(entries.some((e) => e.paperId === p2.id && e.pipeline?.category === 'crop' && e.pipeline.outcome === 'remaining'))
assert.ok(entries.some((e) => e.paperId === p2.id && e.pipeline?.category === 'repair-failed' && /saved PDF unavailable/.test(e.message)))
assert.equal(store.getOfficialPyqPendingPaper(p2.id).status, 'pending_review')

// Old papers: recover the original upload summary without changing the paper.
const old = {
  id: 'old-paper', year: 2021, paperLabel: 'JEE Advanced 2021', session: 'Paper 1',
  status: 'published', importedAt: Date.now() - 100000,
  uploadConfirmedExpected: 10,
  notes: 'Extract summary: Found 7 questions (detected ~10 in OCR) · source: text-fallback',
  questions: makeQuestions(10),
}
const before = JSON.stringify(old)
const compare = log.recordAppError({
  source: 'compare_question', kind: 'compare_differs', paperId: old.id, goTo: 2,
  message: 'The card is missing the reaction scheme in the question text.',
})
assert.ok(compare)
let report = pipe.buildPipelineErrorReport(log.listAppErrorsSync(), [old, full])
assert.equal(report.recovered, 1)
const missingGroup = report.rows.find((r) => r.id === 'missing-questions')
assert.equal(missingGroup.papers.length, 2)
assert.equal(report.rows.find((r) => r.id === 'chemical').missed, 1)
assert.equal(JSON.stringify(old), before)
const text = pipe.formatPipelineErrorReport(report.rows)
assert.match(text, /Upload found 8 of 10 questions/)
assert.match(text, /JEE Advanced 2021 · Paper 1/)

// Watching a pipeline improvement detects the same problem in a later upload.
assert.ok(pipe.markPipelineImprovement('crop', 'Improved crop boundaries'))
const earlier = new Date(Date.now() - 5000).toISOString()
log.changeAppErrorLog((list) => list.map((e) => ({
  ...e,
  at: earlier,
  ...(e.pipeline?.uploadedAt ? { pipeline: { ...e.pipeline, uploadedAt: earlier } } : {}),
})))
pipe.recordPipelineUpload(p2, { check: broken })
report = pipe.buildPipelineErrorReport(log.listAppErrorsSync(), [p2])
const crop = report.rows.find((r) => r.id === 'crop')
assert.ok(crop.improvement.returned >= 1)
assert.equal(crop.improvement.laterUploads, 1)

// Repeated checks merge, and a full log keeps upload evidence.
log.__resetAppErrorLogForTests()
pipe.recordPipelineUpload(p2, { questions: makeQuestions(1), notes: 'Extract summary: Found 1 questions (detected ~2 in OCR)' })
const first = log.recordAppError({ source: 'quality_check', kind: 'q', message: 'Go to Q 1. Words are glued.', paperId: 'x', goTo: 1 })
log.changeAppErrorLog((list) => list.map((e) => e.id === first.id ? { ...e, lastSeenAt: new Date(Date.now() - 60 * 60 * 1000).toISOString() } : e))
const again = log.recordAppError({ source: 'quality_check', kind: 'q', message: 'Go to Q 1. Words are glued.', paperId: 'x', goTo: 1 })
assert.equal(again.id, first.id)
log.changeAppErrorLog((list) => [
  ...Array.from({ length: 510 }, (_, i) => ({
    id: `noise-${i}`, at: new Date().toISOString(), source: 'quality_check', kind: 'q',
    message: `Noise ${i}`, status: 'auto_fixed', fingerprint: `noise-${i}`,
  })),
  ...list,
])
entries = log.listAppErrorsSync()
assert.equal(entries.length, 500)
assert.ok(entries.some((e) => e.paperId === p2.id && e.pipeline?.category === 'missing-questions'))

console.log('test-official-pyq-pipeline-errors: ok')
