/**
 * Remove a pending paper, then upload the same sitting again: the removed copy never comes back
 * from IndexedDB, item keys, or the session backup, and the new upload is the one on the list.
 */
import assert from 'node:assert/strict'

const lsStore = new Map()
globalThis.localStorage = {
  getItem: (k) => (lsStore.has(k) ? lsStore.get(k) : null),
  setItem: (k, v) => lsStore.set(k, String(v)),
  removeItem: (k) => lsStore.delete(k),
  clear: () => lsStore.clear(),
  get length() { return lsStore.size },
  key: (i) => [...lsStore.keys()][i] ?? null,
}
const ssStore = new Map()
globalThis.sessionStorage = {
  getItem: (k) => (ssStore.has(k) ? ssStore.get(k) : null),
  setItem: (k, v) => ssStore.set(k, String(v)),
  removeItem: (k) => ssStore.delete(k),
}
globalThis.window = globalThis

/** Minimal in-memory IndexedDB: keyPath stores, get / put / delete / getAll. */
const idbStores = new Map()
function fakeRequest(run) {
  const req = { result: undefined, error: null, onsuccess: null, onerror: null }
  setTimeout(() => {
    req.result = run()
    req.onsuccess?.()
  }, 0)
  return req
}
globalThis.indexedDB = {
  open() {
    const req = { result: null, onsuccess: null, onerror: null, onupgradeneeded: null }
    const db = {
      objectStoreNames: { contains: (name) => idbStores.has(name) },
      createObjectStore(name, { keyPath }) {
        idbStores.set(name, { keyPath, rows: new Map() })
      },
      transaction(names) {
        let open = 0
        let done = false
        const tx = { oncomplete: null, onerror: null }
        const track = (run) => {
          open += 1
          return fakeRequest(() => {
            const out = run()
            open -= 1
            setTimeout(() => {
              if (open === 0 && !done) {
                done = true
                tx.oncomplete?.()
              }
            }, 0)
            return out
          })
        }
        tx.objectStore = (name) => {
          const store = idbStores.get(name)
          return {
            get: (key) => track(() => store.rows.get(key)),
            getAll: () => track(() => [...store.rows.values()]),
            put: (row) => track(() => store.rows.set(row[store.keyPath], structuredClone(row))),
            delete: (key) => track(() => store.rows.delete(key)),
          }
        }
        setTimeout(() => {
          if (open === 0 && !done) {
            done = true
            tx.oncomplete?.()
          }
        }, 5)
        void names
        return tx
      },
      close() {},
    }
    setTimeout(() => {
      req.result = db
      if (!idbStores.size) req.onupgradeneeded?.()
      req.onsuccess?.()
    }, 0)
    return req
  },
}

const settle = () => new Promise((r) => setTimeout(r, 40))

const pending = await import('../src/utils/officialPyqPendingStore.js')
const idb = await import('../src/utils/officialPyqPendingIdb.js')
const {
  OFFICIAL_PYQ_PENDING_PAPER_KEY_PREFIX,
  addOfficialPyqPendingPaper,
  loadOfficialPyqPendingPapers,
  listOfficialPyqPendingSummaries,
  reloadOfficialPyqPendingFromStorage,
  removeOfficialPyqPendingPaper,
  removeOfficialPyqPendingSitting,
  restoreOfficialPyqPendingFromIdbIfNeeded,
  updateOfficialPyqPendingPaper,
} = pending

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

function questions(n, tag) {
  return Array.from({ length: n }, (_, i) => ({
    text: `${tag} question ${i + 1}: a block of mass ${i + 2} kg slides down a rough incline.`,
    options: ['A one', 'B two', 'C three', 'D four'],
    correctIndex: 0,
    solution: `${tag} solution ${i + 1}: resolve forces along the incline and apply Newton's law.`,
  }))
}

const P2 = { exam: 'jee-advanced', year: 2024, session: 'Paper 2', paperLabel: 'JEE Advanced 2024' }
const is2024P2 = (p) => p.exam === 'jee-advanced' && Number(p.year) === 2024 && /paper\s*2/i.test(String(p.session))

/** Reopen the Official PYQ page: drop memory, re-read storage, run the IndexedDB restore. */
async function reopenPage() {
  reloadOfficialPyqPendingFromStorage()
  await restoreOfficialPyqPendingFromIdbIfNeeded()
  await settle()
  reloadOfficialPyqPendingFromStorage()
  return loadOfficialPyqPendingPapers()
}

async function idbIds() {
  const read = await idb.readOfficialPyqPapersFromIdb()
  return (read?.papers ?? []).map((p) => p.id)
}

let published
await test('setup: a published paper and an old 2024 Paper 2 upload', async () => {
  published = addOfficialPyqPendingPaper({
    exam: 'jee-advanced',
    year: 2023,
    session: 'Paper 1',
    questions: questions(51, 'pub'),
    status: 'published',
  })
  addOfficialPyqPendingPaper({ ...P2, questions: questions(51, 'old') })
  await settle()
  assert.equal(loadOfficialPyqPendingPapers().filter(is2024P2).length, 1)
  assert.equal((await idbIds()).length, 2)
})

let oldId
await test('removed paper stays gone after reopening the page', async () => {
  oldId = loadOfficialPyqPendingPapers().find(is2024P2).id
  assert.ok(removeOfficialPyqPendingPaper(oldId))
  await settle()
  assert.ok(!(await idbIds()).includes(oldId), 'IndexedDB row deleted')
  const papers = await reopenPage()
  assert.equal(papers.filter(is2024P2).length, 0, 'old 2024 P2 must not be restored')
  assert.ok(papers.some((p) => p.id === published.id), 'published paper untouched')
})

await test('stale IndexedDB / item-key / session copies of the removed paper are ignored', async () => {
  const ghost = { id: oldId, ...P2, paperId: 'jee-advanced-2024-paper-2', status: 'pending_review', importedAt: 1, questions: questions(54, 'old') }
  await idb.writeOfficialPyqPapersToIdb([ghost], Date.now() + 60_000)
  localStorage.setItem(`${OFFICIAL_PYQ_PENDING_PAPER_KEY_PREFIX}${oldId}`, JSON.stringify(ghost))
  sessionStorage.setItem(
    'testvantage-official-pyq-pending-backup',
    JSON.stringify({ papers: [ghost, ...loadOfficialPyqPendingPapers()], updatedAt: Date.now() + 60_000 }),
  )
  const papers = await reopenPage()
  assert.equal(papers.filter(is2024P2).length, 0)
  assert.ok(!(await idbIds()).includes(oldId), 'ghost pruned from IndexedDB')
})

let newId
await test('re-upload after removal shows the new paper, even with fewer cards than the ghost', async () => {
  // An older copy of the same sitting under another id (left behind before this fix).
  const olderGhost = { id: 'opyq-older-ghost', ...P2, paperId: 'jee-advanced-2024-paper-2', status: 'pending_review', importedAt: 2, questions: questions(54, 'older') }
  await idb.writeOfficialPyqPapersToIdb([olderGhost], Date.now())
  const fresh = addOfficialPyqPendingPaper({
    ...P2,
    questions: questions(48, 'new'),
    instituteSolutions: { institute: 'Test institute', fileName: 'sol.pdf' },
  })
  newId = fresh.id
  assert.notEqual(newId, oldId)
  await settle()
  const papers = await reopenPage()
  const p2 = papers.filter(is2024P2)
  assert.equal(p2.length, 1)
  assert.equal(p2[0].id, newId, 'new upload kept, ghost not resurrected')
  assert.match(String(p2[0].questions[0].text), /^new /)
  const ids = await idbIds()
  assert.ok(!ids.includes('opyq-older-ghost') && !ids.includes(oldId), 'ghost rows deleted from IndexedDB')
  assert.ok(ids.includes(newId))
  assert.equal(listOfficialPyqPendingSummaries('pending_review').filter(is2024P2)[0]?.id, newId)
})

await test('removing a sitting hides older copies of it in IndexedDB too', async () => {
  const older = { id: 'opyq-older-again', ...P2, paperId: 'jee-advanced-2024-paper-2', status: 'pending_review', importedAt: 3, questions: questions(51, 'older') }
  await idb.writeOfficialPyqPapersToIdb([older], Date.now())
  const res = removeOfficialPyqPendingSitting(P2)
  assert.equal(res.ok, true)
  await settle()
  const papers = await reopenPage()
  assert.equal(papers.filter(is2024P2).length, 0)
  assert.ok(papers.some((p) => p.id === published.id && p.status === 'published'))
})

await test('a later upload of the removed sitting survives reopen and edits', async () => {
  const again = addOfficialPyqPendingPaper({ ...P2, questions: questions(51, 'again') })
  await settle()
  updateOfficialPyqPendingPaper(again.id, { notes: 'edited' })
  await settle()
  const papers = await reopenPage()
  const p2 = papers.filter(is2024P2)
  assert.equal(p2.length, 1)
  assert.equal(p2[0].id, again.id)
  const pub = papers.find((p) => p.id === published.id)
  assert.equal(pub.status, 'published')
  assert.equal(pub.questions.length, 51)
})

if (failed) {
  console.error(`\n${failed} test(s) failed`)
  process.exit(1)
}
console.log('\nAll remove + re-upload tests passed.')
