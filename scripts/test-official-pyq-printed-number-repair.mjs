/**
 * The printed marker in front of a card ("*Q. 6 A thermally …", 2020 P1 Q6) is flagged as
 * "The card text starts with its printed question number" and must be repaired automatically on
 * every path a card takes: a plain scan card, an admin-approved card (leftover fixes only), and an
 * institute booklet card (its own early-return branch). A repair must never reach Publish flagged.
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
if (typeof globalThis.sessionStorage === 'undefined') {
  globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {}, clear() {} }
}
if (typeof globalThis.window === 'undefined') globalThis.window = globalThis

const { localOfficialPyqQualityCheck, repairOfficialPyqUntilQuality } = await import('../src/utils/officialPyqLocalQuality.js')
const { stemWithoutPrintedNumber } = await import('../src/utils/officialPyqCardTidy.js')

let failed = 0
function test(name, fn) {
  try {
    fn()
    console.log(`ok - ${name}`)
  } catch (err) {
    failed += 1
    console.error(`FAIL - ${name}\n${err?.stack || err}`)
  }
}

const BODY =
  'A thermally isolated cylindrical closed vessel of height 8 m is kept vertically. It is divided into two equal parts by a diathermic partition. Find the final temperature of the gas on each side.'
const OPTIONS = ['$300\\ \\mathrm{K}$', '$350\\ \\mathrm{K}$', '$400\\ \\mathrm{K}$', '$450\\ \\mathrm{K}$']

function card(text, extra = {}) {
  return {
    questionNumber: 6,
    printedNumber: 6,
    pyqSlot: 6,
    questionType: 'single_correct',
    subject: 'physics',
    text,
    options: OPTIONS,
    ...extra,
  }
}

test('"*Q. 6 " in front of a plain card is detected and stripped', () => {
  const c = card(`*Q. 6 ${BODY}`)
  assert.equal(stemWithoutPrintedNumber(c, ''), BODY)
  const check = localOfficialPyqQualityCheck({ questions: [c], preparedText: '' })
  assert.deepEqual(check.failedGoTo, [1], check.lines.join(' | '))
  assert.match(check.lines.join(' | '), /printed question number/)
})

test('a plain card with the printed marker passes after auto-fix', () => {
  const c = card(`*Q. 6 ${BODY}`)
  const fixed = repairOfficialPyqUntilQuality({ id: 'opyq-test-plain', status: 'pending_review', questions: [c], preparedText: '' })
  assert.equal(fixed.paper.questions[0].text, BODY)
  assert.deepEqual(fixed.quality.failedGoTo, [], fixed.quality.lines.join(' | '))
})

test('an admin-approved card gets the printed marker stripped (leftover fix path)', () => {
  const c = card(`*Q. 6 ${BODY}`, { adminApproved: true })
  const fixed = repairOfficialPyqUntilQuality({ id: 'opyq-test-approved', status: 'approved', questions: [c], preparedText: '' })
  assert.equal(fixed.paper.questions[0].text, BODY)
})

test('an institute booklet card gets the printed marker stripped (2020 P1 Q6 path)', () => {
  const c = card(`*Q. 6 ${BODY}`, {
    typeSource: 'institute_ocr',
    solutionSource: 'institute',
    answerSource: 'institute',
    solution: '**Correct:** $300\\ \\mathrm{K}$',
    answer: 'A',
  })
  const fixed = repairOfficialPyqUntilQuality({ id: 'opyq-test-institute', status: 'approved', questions: [c], preparedText: '' })
  assert.equal(fixed.paper.questions[0].text, BODY)
  assert.ok(!/printed question number/.test(fixed.quality.lines.join(' | ')), fixed.quality.lines.join(' | '))
})

test('a stem with no printed marker is left untouched', () => {
  const c = card(BODY)
  assert.equal(stemWithoutPrintedNumber(c, ''), '')
  const fixed = repairOfficialPyqUntilQuality({ id: 'opyq-test-clean', status: 'pending_review', questions: [c], preparedText: '' })
  assert.equal(fixed.paper.questions[0].text, BODY)
})

if (failed) {
  console.error(`\n${failed} printed-number repair test(s) failed`)
  process.exit(1)
}
console.log('\nall printed-number repair tests passed')
