/**
 * App error log: record, dedupe, status, quality helper, never-throw.
 * Run: node scripts/test-app-error-log.mjs
 */
import assert from 'node:assert/strict'

const store = new Map()
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => {
    store.set(k, String(v))
  },
  removeItem: (k) => {
    store.delete(k)
  },
}

const {
  __resetAppErrorLogForTests,
  recordAppError,
  recordQualityCheckFailures,
  updateAppErrorStatus,
  resolveAppErrorsMatching,
  syncQualityCheckAppErrors,
  listAppErrorsSync,
  countOpenAppErrors,
  suggestFixForError,
  diagnoseAppError,
  extractQualityLineCause,
  buildAppErrorFingerprint,
  summarizeAppErrorCauses,
  buildPlatformErrorHealth,
  platformActionForCause,
  resolveAppErrorsByCause,
  trainLocalAiFromAppErrorLog,
} = await import('../src/utils/appErrorLog.js')

const {
  __resetLocalAiLearningForTests,
  getAdaptiveRepairSuggestion,
  learnFromErrorOutcome,
  summarizeLocalAiLearning,
  trainLocalAiFromUploads,
  trainLocalAiFromPlatform,
} = await import('../src/utils/localAiErrorLearning.js')

__resetAppErrorLogForTests()

const a = recordAppError({
  source: 'quality_check',
  kind: 'quality_fail_goto',
  message: 'Quality check failed for Q 3',
  paperId: 'p1',
  goTo: 3,
})
assert.ok(a?.id)
assert.equal(a.status, 'open')
assert.ok(a.cause, 'cause filled on record')
assert.equal(countOpenAppErrors(), 1)

const b = recordAppError({
  source: 'quality_check',
  kind: 'quality_fail_goto',
  message: 'Quality check failed for Q 3',
  paperId: 'p1',
  goTo: 3,
})
assert.equal(b?.id, a.id, 'dedupe same fingerprint in window')
assert.ok((b?.count || 0) >= 2)

const logged = recordQualityCheckFailures({
  paperId: 'p2',
  quality: {
    passed: false,
    failedGoTo: [1, 2],
    lines: ['Go to Q 1. Words are glued together on the card.', 'Go to Q 2. Two options glued in one box.'],
  },
  source: 'test',
})
assert.equal(logged.length, 2)
assert.ok(logged[0]?.cause, 'quality line has cause')
assert.ok(logged[0]?.prevention, 'quality line has prevention')
assert.ok(countOpenAppErrors() >= 3)

const updated = await updateAppErrorStatus(a.id, 'fixed', 'Cropped the figure')
assert.equal(updated?.status, 'fixed')
assert.match(String(updated?.fixNote || ''), /Cropped/)

const open = listAppErrorsSync({ status: 'open' })
assert.ok(!open.some((e) => e.id === a.id))

const tip = suggestFixForError('scan figure missing from the card')
assert.ok(tip === null || tip.suggestedFix || tip.knownErrorId)
assert.ok(tip === null || tip.cause)

assert.equal(extractQualityLineCause('Go to Q 3. Words are glued together.'), 'Words are glued together')
const diag = diagnoseAppError({ message: 'Go to Q 3. Words are glued together.' })
assert.ok(diag.cause)

assert.ok(buildAppErrorFingerprint({ kind: 'x', message: 'Hello' }).includes('hello'))

assert.equal(recordAppError(null), null)
assert.doesNotThrow(() => recordAppError({}))

__resetAppErrorLogForTests()
recordAppError({
  source: 'compare_question',
  kind: 'compare_differs',
  message: 'Q 5 differs',
  paperId: 'paper-x',
  goTo: 5,
})
const closed = resolveAppErrorsMatching({
  paperId: 'paper-x',
  goTo: 5,
  sources: ['compare_question'],
  status: 'auto_fixed',
  fixNote: 'Auto-fixed: compare matches',
})
assert.equal(closed, 1)
assert.equal(countOpenAppErrors(), 0)
assert.equal(listAppErrorsSync({ status: 'auto_fixed' })[0]?.status, 'auto_fixed')

// Q3 flagged, then auto-repair corrects it → Auto-fixed with cause kept
__resetAppErrorLogForTests()
recordQualityCheckFailures({
  paperId: 'paper-q3',
  quality: {
    passed: false,
    failedGoTo: [3],
    lines: ['Go to Q 3. Words are glued together on the card.'],
  },
  source: 'test',
})
assert.equal(countOpenAppErrors(), 1)
const sync = syncQualityCheckAppErrors({
  paperId: 'paper-q3',
  quality: { passed: true, failedGoTo: [], lines: [] },
  previousFailedGoTo: [3],
  previousLines: ['Go to Q 3. Words are glued together on the card.'],
  autoFixedGoTo: [3],
  source: 'test',
})
assert.ok(sync.autoFixed >= 1)
assert.equal(countOpenAppErrors(), 0)
const repaired = listAppErrorsSync({ status: 'auto_fixed' })
assert.ok(repaired.some((e) => e.goTo === 3))
assert.ok(repaired.some((e) => /auto-repair|quality check passed/i.test(String(e.fixNote || ''))))
assert.ok(repaired.some((e) => e.cause))

// Same-pass auto-repair with no prior open row still leaves a closed history entry
__resetAppErrorLogForTests()
const samePass = syncQualityCheckAppErrors({
  paperId: 'paper-same',
  quality: { passed: true, failedGoTo: [], lines: [] },
  previousFailedGoTo: [],
  autoFixedGoTo: [7],
  previousLines: ['Go to Q 7. Two options glued in one box.'],
  source: 'test',
})
assert.ok(samePass.autoFixed >= 1)
const hist = listAppErrorsSync({ status: 'auto_fixed' }).find((e) => e.goTo === 7)
assert.ok(hist)
assert.equal(hist.status, 'auto_fixed')
assert.ok(hist.cause)
assert.ok(hist.prevention)

const board = summarizeAppErrorCauses(listAppErrorsSync({ limit: 100 }))
assert.ok(Array.isArray(board) && board.length > 0)
const glued = board.find((r) => r.knownErrorId === 'glued-options' || /glued options/i.test(r.title))
assert.ok(glued, 'cause board includes glued options')
assert.equal(glued.open, 0)
assert.ok(glued.autoFixed >= 1 || glued.autoRepairable)
assert.ok(glued.platformAction)
assert.match(platformActionForCause('glued-words'), /spacing|quality|OCR/i)

const health = buildPlatformErrorHealth(listAppErrorsSync({ limit: 100 }))
assert.ok(health.stats)
assert.ok(typeof health.stats.score === 'number')
assert.ok(Array.isArray(health.backlog))
assert.ok(Array.isArray(health.covered))
assert.ok(health.covered.some((c) => c.knownErrorId === 'glued-options' || c.autoRepairable))

__resetAppErrorLogForTests()
recordQualityCheckFailures({
  paperId: 'paper-pipe',
  quality: {
    passed: false,
    failedGoTo: [2, 4],
    lines: [
      'Go to Q 2. The stem mentions a figure, and the card has no picture.',
      'Go to Q 4. The stem mentions a figure, and the card has no picture.',
    ],
  },
  source: 'test',
})
assert.ok(countOpenAppErrors() >= 2)
const healthOpen = buildPlatformErrorHealth(listAppErrorsSync({ limit: 100 }))
assert.ok(healthOpen.nextFocus)
assert.ok(healthOpen.nextFocus.platformAction)
const closedCause = resolveAppErrorsByCause(healthOpen.nextFocus.knownErrorId, {
  status: 'fixed',
  fixNote: 'Pipeline fix shipped in test',
})
assert.ok(closedCause >= 1)
assert.equal(
  listAppErrorsSync({ status: 'open' }).filter((e) => e.knownErrorId === healthOpen.nextFocus.knownErrorId)
    .length,
  0,
)

__resetLocalAiLearningForTests()
const lesson = learnFromErrorOutcome({
  knownErrorId: 'glued-words',
  cause: 'OCR glued words',
  status: 'auto_fixed',
  auto: true,
  fixNote: 'Local spacing repair on quality check',
})
assert.ok(lesson)
assert.ok(lesson.preferAuto)
learnFromErrorOutcome({
  knownErrorId: 'glued-words',
  status: 'auto_fixed',
  auto: true,
  fixNote: 'Local spacing repair on quality check',
})
const adaptive = getAdaptiveRepairSuggestion({ knownErrorId: 'glued-words', message: 'words are glued' })
assert.ok(adaptive?.learned)
assert.ok(adaptive.confidence > 0.4)
const fromUploads = trainLocalAiFromUploads([
  {
    mode: 'ok',
    engine: 'mathpix',
    detectedType: 'official_pyq',
    found: 12,
    readyToSave: true,
  },
  {
    mode: 'error',
    error: 'Mathpix timeout',
    needsAgentRepair: true,
  },
])
assert.ok(fromUploads.reinforced >= 1)
const trained = await trainLocalAiFromAppErrorLog()
assert.ok(trained.lessons >= 1)
const platform = await trainLocalAiFromPlatform({
  errorEntries: listAppErrorsSync({ limit: 100 }),
  uploads: [{ mode: 'ok', engine: 'mathpix', found: 3, readyToSave: true }],
})
assert.ok(platform.lessons >= 1)
const learningSummary = summarizeLocalAiLearning()
assert.ok(learningSummary.lessonCount >= 1)
assert.ok(typeof learningSummary.selfSufficientScore === 'number')
const healthLearned = buildPlatformErrorHealth(listAppErrorsSync({ limit: 100 }))
assert.ok(healthLearned.learning)
assert.ok((healthLearned.stats.localAiLessons || 0) >= 1)

console.log('test-app-error-log: ok')
