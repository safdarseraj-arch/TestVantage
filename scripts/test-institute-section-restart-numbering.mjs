/**
 * Institute booklets that restart "Q. 1" in every section (Allen JEE Advanced 2019 P1:
 * Section 1 Q.1–4, Section 2 Q.1–8, Section 3 Q.1–6 per subject) must still give subject
 * slots 1–18. Before the fix only Section 1 Q1–4 and Section 2 Q.5–8 were kept, so a
 * 54-question paper rebuilt to 24 cards and Q9–Q18 of each subject showed as missing.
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
  const store = new Map()
  globalThis.sessionStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    clear: () => store.clear(),
  }
}
if (typeof globalThis.window === 'undefined') globalThis.window = globalThis

const { readInstituteSolutions } = await import('../src/utils/instituteSolutionsParse.js')
const { rebuildOfficialPyqFromInstituteSolutionsOcr, realignOfficialPyqCardsFromInstituteOcr } = await import(
  '../src/utils/officialPyqInstituteSolutions.js'
)
const { addOfficialPyqPendingPaper, clearOfficialPyqPendingPapers } = await import(
  '../src/utils/officialPyqPendingStore.js'
)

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

const SUBJECTS = [
  ['PART I: PHYSICS', 'physics', 'Physics'],
  ['PART II: CHEMISTRY', 'chemistry', 'Chemistry'],
  ['PART III: MATHEMATICS', 'mathematics', 'Maths'],
]
const LETTERS = ['A', 'B', 'C', 'D']

function mcq(head, slot, label, answer) {
  return [
    `${head} ${label} subject question slot ${slot} asks which statement about the setup is correct`,
    '(A) first option text',
    '(B) second option text',
    '(C) third option text',
    '(D) fourth option text',
    `\\item[] Sol. ${answer}`,
    `Working for ${label} slot ${slot} uses the given data carefully to reach the answer.`,
  ]
}

function numerical(head, slot, label) {
  return [
    `${head} ${label} subject numerical slot ${slot} asks for the value of the quantity in SI units`,
    `\\item[] Sol. ${slot}.00`,
    `Working for ${label} slot ${slot} substitutes the values and simplifies the expression.`,
  ]
}

/** Allen 2019 layout: printed numbers restart in each section; some lose the "Q." to "\item[Q.]". */
function allen2019Booklet() {
  const out = ['Note: For the benefit of the students, the questions of JEE(Advanced), 2019 are given in this booklet.']
  for (const [part, , label] of SUBJECTS) {
    out.push(`\\section*{${part}}`, '', 'Section 1 (Maximum Marks: 12)', '\\item[-] This section contains FOUR (04) questions.')
    for (let k = 1; k <= 4; k += 1) {
      const head = k % 2 ? `\\item[] *Q. ${k}` : `\\item[Q.] ${k}`
      out.push(...mcq(head, k, label, LETTERS[k - 1]))
    }
    out.push('\\section*{Section 2 (maximum marks: 32)}', '\\item[-] This section contains EIGHT (08) questions.')
    for (let k = 1; k <= 8; k += 1) {
      const head = k % 2 ? `\\item[Q.] ${k}` : `\\item[] *Q. ${k}`
      out.push(...mcq(head, 4 + k, label, 'A, B'))
    }
    out.push('\\section*{SECTION 3 (Maximum Marks: 18)}', '\\item[-] This section contains SIX (06) questions.')
    for (let k = 1; k <= 6; k += 1) out.push(...numerical(`\\item[] *Q. ${k}`, 12 + k, label))
  }
  return out.join('\n')
}

await test('section-local Q.1 restarts read as subject slots 1-18 (54 entries)', () => {
  const read = readInstituteSolutions(allen2019Booklet(), { institute: 'ALLEN' })
  assert.ok(read, 'booklet read')
  for (const [, subject, label] of SUBJECTS) {
    for (let slot = 1; slot <= 18; slot += 1) {
      const e = read.entries.get(`${subject}:${slot}`)
      assert.ok(e, `${subject}:${slot} present`)
      assert.match(e.question, new RegExp(`${label} subject \\w+ slot ${slot} `), `${subject}:${slot} stem`)
      assert.doesNotMatch(e.question, /^\s*\d/, `${subject}:${slot} stem keeps no printed number`)
    }
    assert.equal(read.entries.get(`${subject}:1`).answer, 'A')
    assert.equal(read.entries.get(`${subject}:5`).answer.replace(/\s/g, ''), 'A,B')
    assert.equal(read.entries.get(`${subject}:13`).answer, '13.00')
    assert.equal(read.entries.get(`${subject}:18`).answer, '18.00')
  }
  assert.equal(read.entries.size, 54)
})

await test('continuous numbering across sections is unchanged (1-18, no offset)', () => {
  const lines = ['\\section*{PHYSICS}', 'SECTION 1 (Maximum Marks: 12)']
  for (let n = 1; n <= 18; n += 1) {
    if (n === 5) lines.push('SECTION 2 (Maximum Marks: 32)')
    if (n === 13) lines.push('SECTION 3 (Maximum Marks: 18)')
    lines.push(...mcq(`Q.${n}`, n, 'Physics', 'B'))
  }
  const read = readInstituteSolutions(lines.join('\n'), { institute: 'FIITJEE' })
  assert.deepEqual(
    [...read.entries.keys()],
    Array.from({ length: 18 }, (_, i) => `physics:${i + 1}`),
  )
})

await test('rebuild from a section-restart booklet fills all 54 cards', () => {
  clearOfficialPyqPendingPapers()
  const ocr = allen2019Booklet()
  const rows = [
    { from: 1, to: 4, type: 'single_correct', options: 4 },
    { from: 5, to: 12, type: 'multiple_correct', options: 4 },
    { from: 13, to: 18, type: 'numerical', options: 0 },
  ]
  const paper = addOfficialPyqPendingPaper({
    exam: 'jee-advanced',
    year: 2019,
    session: 'Paper 1',
    status: 'pending_review',
    expectedQuestionCount: 54,
    preparedText: ocr,
    questions: [{ id: 't-q1', text: 'placeholder', printedNumber: 1 }],
  })
  const rebuilt = rebuildOfficialPyqFromInstituteSolutionsOcr(paper.id, { institute: 'ALLEN', ocrText: ocr })
  assert.equal(rebuilt.ok, true, rebuilt.error || 'rebuild ok')
  assert.equal(rebuilt.built, 54, `built ${rebuilt.built}`)
  const qs = rebuilt.paper.questions
  assert.equal(qs.length, 54)
  SUBJECTS.forEach(([, subject, label], si) => {
    for (let slot = 1; slot <= 18; slot += 1) {
      const q = qs[si * 18 + slot - 1]
      assert.equal(q.subject, subject, `Q${si * 18 + slot} subject`)
      assert.match(String(q.text), new RegExp(`${label} subject \\w+ slot ${slot} `), `Q${si * 18 + slot} stem`)
      const type = rows.find((r) => slot >= r.from && slot <= r.to).type
      if (type === 'numerical') assert.equal((q.options || []).filter(Boolean).length, 0, `Q${si * 18 + slot} numeric`)
      else assert.equal((q.options || []).filter(Boolean).length, 4, `Q${si * 18 + slot} options`)
    }
  })
  const again = realignOfficialPyqCardsFromInstituteOcr(paper.id, { ocrText: ocr })
  assert.equal(again.changed, 0, 'realign right after rebuild changes nothing (no adminEdited-only churn)')
})

if (failed) {
  console.error(`\n${failed} test(s) failed`)
  process.exit(1)
}
console.log('\nAll institute section-restart numbering tests passed.')
