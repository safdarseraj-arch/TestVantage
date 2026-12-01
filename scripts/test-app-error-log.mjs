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
  listAppErrorsSync,
  countOpenAppErrors,
  suggestFixForError,
  buildAppErrorFingerprint,
} = await import('../src/utils/appErrorLog.js')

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
  quality: { passed: false, failedGoTo: [1, 2], lines: [] },
  source: 'test',
})
assert.equal(logged.length, 2)
assert.ok(countOpenAppErrors() >= 3)

const updated = await updateAppErrorStatus(a.id, 'fixed', 'Cropped the figure')
assert.equal(updated?.status, 'fixed')
assert.match(String(updated?.fixNote || ''), /Cropped/)

const open = listAppErrorsSync({ status: 'open' })
assert.ok(!open.some((e) => e.id === a.id))

const tip = suggestFixForError('scan figure missing from the card')
assert.ok(tip === null || tip.suggestedFix || tip.knownErrorId)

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

console.log('test-app-error-log: ok')
