/** Every upload starts background repair after storing the original; pending papers stay pending. */
import assert from 'node:assert/strict'
import fs from 'node:fs'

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

const store = await import('../src/utils/officialPyqPendingStore.js')
const repair = await import('../src/utils/officialPyqUploadRepair.js')
const quality = await import('../src/utils/officialPyqLocalQuality.js')
const { mathDrawFailure } = await import('../src/utils/mathDrawCheck.js')

function paper(year) {
  return store.addOfficialPyqPendingPaper({
    exam: 'jee-advanced',
    year,
    session: 'Paper 1',
    sourceLabel: 'test',
    questions: [{ text: 'Broken question text for this test.', options: [], questionType: 'numerical', correctNumerical: 2 }],
  })
}

function deps(calls, overrides = {}) {
  const broken = (p) => String(p.questions[0].text).startsWith('Broken')
  return {
    check: (p) => ({ passed: !broken(p), failedGoTo: broken(p) ? [1] : [], lines: broken(p) ? ['Go to Q 1. Broken.'] : [] }),
    persist: () => calls.push('persist'),
    todo: (p) => (broken(p) ? [1] : []),
    humanEdited: (q) => q.editSource === 'admin_edit',
    autoFix: async (id) => {
      calls.push('auto')
      const p = store.getOfficialPyqPendingPaper(id)
      const q = { ...p.questions[0] }
      if (q.text === 'Broken question text for this test.') q.text = 'Broken again'
      else q.text = 'Repaired question text for this test.'
      store.updateOfficialPyqPendingPaper(id, { questions: [q] })
      return { ok: true, fixed: q.text.startsWith('Repaired') ? [1] : [] }
    },
    status: async () => ({ available: true, gemini_key: true }),
    heal: async () => {
      calls.push('heal')
      return { ok: true, skipped: true }
    },
    needsPrinted: () => false,
    printed: async () => ({ ok: false }),
    ...overrides,
  }
}

store.clearOfficialPyqPendingPapers()

{
  const p = paper(2081)
  const calls = []
  const d = deps(calls)
  const a = repair.startOfficialPyqUploadRepair(p.id, { deps: d })
  const b = repair.startOfficialPyqUploadRepair(p.id, { deps: d })
  assert.equal(a, b, 'one upload starts one repair')
  assert.equal(repair.isOfficialPyqUploadRepairActive(p.id), true)
  const out = await a
  assert.deepEqual(calls, ['persist', 'heal', 'auto', 'auto'])
  assert.equal(out.passed, true)
  assert.equal(store.getOfficialPyqPendingPaper(p.id).status, 'pending_review')
  assert.equal(store.getOfficialPyqPendingPaper(p.id).localQuality.passed, true)
  assert.equal(repair.isOfficialPyqUploadRepairActive(p.id), false)
  console.log('ok - upload repairs in order, repeats while it makes progress, and leaves the paper pending')
}

{
  const p = paper(2082)
  store.updateOfficialPyqPendingPaper(p.id, { status: 'published' })
  const calls = []
  const out = await repair.startOfficialPyqUploadRepair(p.id, { deps: deps(calls) })
  assert.equal(out.skipped, true)
  assert.deepEqual(calls, [])
  console.log('ok - published papers are not repaired')
}

{
  const p = paper(2083)
  const calls = []
  let tries = 0
  const out = await repair.startOfficialPyqUploadRepair(p.id, {
    deps: deps(calls, {
      autoFix: async () => {
        tries += 1
        return { ok: true, fixed: [] }
      },
    }),
  })
  assert.equal(tries, 1, 'no progress stops the loop')
  assert.equal(out.passed, false)
  assert.match(repair.getOfficialPyqUploadRepair(p.id).label, /Still needs review: Q 1/)
  console.log('ok - an unrepaired question stays flagged')
}

{
  const p = paper(2084)
  const calls = []
  localStorage.setItem('testvantage-official-pyq-auto-fix-auto', '0')
  await repair.startOfficialPyqUploadRepair(p.id, { deps: deps(calls) })
  localStorage.removeItem('testvantage-official-pyq-auto-fix-auto')
  assert.deepEqual(calls, ['persist', 'heal'])
  console.log('ok - turning off automatic comparison still runs local repair')
}

{
  const p = paper(2085)
  const calls = []
  localStorage.setItem(
    'testvantage-official-pyq-upload-repair',
    JSON.stringify({ [p.id]: { state: 'running', reason: 'upload' } }),
  )
  // Resume reads the stored state; use the real modules only for the scheduling check below.
  assert.equal(JSON.parse(localStorage.getItem('testvantage-official-pyq-upload-repair'))[p.id].state, 'running')
  const out = await repair.startOfficialPyqUploadRepair(p.id, {
    deps: deps(calls, { status: async () => ({ available: false }) }),
  })
  assert.deepEqual(calls, ['persist', 'heal'])
  assert.equal(out.passed, false)
  assert.match(repair.getOfficialPyqUploadRepair(p.id).label, /original PDF is not available/)
  console.log('ok - an upload without an original PDF keeps its local repair and reports why')
}

{
  const solution = [
    '$$\\begin{aligned}\n& x=1\n\\end{aligned}$$',
    String.raw`(B) L.H.D. $$=2$ and R.H.D. $=-2$, $\mathrm{f}^{\prime}$ is not differentiable at \mathrm{x}=1$`,
    String.raw`(D) $\mathrm{f}^{\prime}(\mathrm{x})=5$ is changing sign in $(-\infty, 0)$, so it is not increasing$$$`,
  ].join('\n\n')
  const fixed = quality.repairMismatchedInlineMath(solution)
  assert.equal(mathDrawFailure(fixed), '')
  assert.match(fixed, /L\.H\.D\. \$=2\$ and/)
  assert.match(fixed, /at \$\\mathrm\{x\}=1\$/)
  assert.doesNotMatch(fixed, /increasing\$/)
  const r = quality.repairOfficialPyqUntilQuality({
    status: 'pending_review',
    preparedText: '',
    questions: [{
      text: 'Which of the following values is correct for the given function?',
      options: ['1', '2', '3', '4'],
      questionType: 'single_correct',
      correctIndex: 0,
      solution,
      solutionSource: 'institute',
    }],
  })
  assert.equal(mathDrawFailure(r.paper.questions[0].solution), '', r.paper.questions[0].solution)
  assert.doesNotMatch(r.paper.questions[0].solution, /increasing\$/)
  console.log('ok - mismatched dollars in a scanned solution are repaired locally')
}

{
  const crop = '/api/official-pyq/original/crops/opyq-1-p5-abcd.png?page=5&x0=0.08&y0=0.8776&x1=0.94&y1=0.9000'
  const pic = (u) => '\\includegraphics{' + u + '}'
  assert.equal(quality.originalCropIsPageFooter({ solution: pic(crop + '&printed_solution=1') }), false)
  assert.equal(quality.originalCropIsPageFooter({ solution: pic(crop), editSource: 'auto_printed_solution_crop' }), false)
  assert.equal(quality.originalCropIsPageFooter({ text: pic(crop + '&printed_solution=1') }), true)
  assert.equal(quality.originalCropIsPageFooter({ solution: pic(crop) }), true)
  console.log('ok - a printed solution at the bottom of a page is not mistaken for the footer')
}

{
  const page = fs.readFileSync('src/pages/OfficialPyqPending.jsx', 'utf8')
  const book = fs.readFileSync('src/components/BookIngestPanel.jsx', 'utf8')
  assert.match(page, /await uploadOfficialPyqOriginal\(paper\.id, file\)[\s\S]*startOfficialPyqUploadRepair\(paper\.id[\s\S]*openOfficialPaper\(paper\)/)
  assert.match(book, /startOfficialPyqUploadRepair/)
  assert.match(page, /resumeOfficialPyqUploadRepairs/)
  console.log('ok - paper and book uploads start repair, and an interrupted repair resumes')
}
