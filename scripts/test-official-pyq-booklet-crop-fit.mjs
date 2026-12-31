/** Booklet pictures are fitted in one request, remembered, and survive a later rebuild. */
import assert from 'node:assert/strict'

const mem = new Map()
globalThis.localStorage = {
  getItem: (k) => mem.get(k) ?? null,
  setItem: (k, v) => mem.set(k, String(v)),
  removeItem: (k) => mem.delete(k),
  clear: () => mem.clear(),
  get length() { return mem.size },
  key: (i) => [...mem.keys()][i] ?? null,
}
globalThis.sessionStorage = globalThis.localStorage

const store = await import('../src/utils/officialPyqPendingStore.js')
const { expandCutOriginalOptionCrops } = await import('../src/utils/officialPyqCutOptionCrops.js')
const { keepOriginalPageFigures } = await import('../src/utils/mathpixMedia.js')

const crop = (name, y = 0.2) => `/api/official-pyq/original/crops/${name}.png?page=3&x0=0.1000&y0=${y}&x1=0.4000&y1=${y + 0.1}`
const img = (u) => `\\includegraphics{${u}}`
const [old, fitted, whole, block] = [crop('old'), crop('fit'), crop('sol', 0.5), crop('blk')]
const lead = 'The correct order of the rate of reaction of the following reactants is :'
const structures = '<smiles>CCO</smiles>\n\n(I)\n<smiles>CCC</smiles>\n\n(II)'
const ocr = Array.from({ length: 6 }, (_, i) => `\\item[Q.] ${i + 1} Question number ${i + 1} about circuits\nAns. (1)\nSol. Working`).join('\n')

const paper = store.addOfficialPyqPendingPaper({
  exam: 'jee-main', year: 2026, session: 'Shift 1', paperLabel: 'fit test', preparedText: ocr,
  questions: [
    { id: 'a', printedNumber: 1, text: `See the figure\n${img(old)}`, options: ['1', '2', '3', '4'], solution: 'x <smiles>CC</smiles>', figureCropCut: true },
    { id: 'b', printedNumber: 2, text: `${lead}\n${structures}`, options: ['1', '2', '3', '4'], solution: 'Because.' },
    { id: 'c', printedNumber: 3, text: `Mine\n${img(old)}`, options: ['1', '2', '3', '4'], solution: 'Mine.', adminApproved: true },
  ],
})
store.updateOfficialPyqPendingPaper(paper.id, { exam: 'jee-main', preparedText: ocr, status: 'pending_review' })

let calls = []
let down = true
globalThis.fetch = async (url, opts) => {
  calls.push({ url, body: JSON.parse(opts.body) })
  if (down) return { ok: false, status: 503 }
  return {
    ok: true, status: 200,
    json: async () => ({
      booklet: true,
      cards: [
        { id: '0', crops: { [old]: fitted }, handled: [old], printedSolution: [whole] },
        { id: '1', crops: {}, handled: [], block: { before: structures, url: block } },
      ],
    }),
  }
}
const run = () => expandCutOriginalOptionCrops(paper.id, { headless: true })
const cards = () => store.getOfficialPyqPendingPaper(paper.id).questions

assert.equal(await run(), false, 'a busy helper changes nothing')
assert.equal(cards()[0].figureCropCut, true, 'the warning stays until pictures are checked')

down = false
calls = []
assert.equal(await run(), true)
assert.equal(calls.length, 1, 'one request for the whole paper')
assert.match(calls[0].url, /booklet-crops$/)
assert.deepEqual(calls[0].body.cards.map((c) => c.id), ['0', '1'], 'approved cards are left alone')
assert.equal(cards()[0].text, `See the figure\n${img(fitted)}`)
assert.equal(cards()[0].solution, img(`${whole}&printed_solution=1`))
assert.equal(cards()[0].figureCropCut, undefined)
assert.equal(cards()[1].text, `${lead}\n${img(block)}`)

calls = []
assert.equal(await run(), false)
assert.equal(calls.length, 0, 'fitted cards are not sent again')

assert.equal(keepOriginalPageFigures(`${lead}\n${structures}`, cards()[1].text), cards()[1].text)
assert.equal(keepOriginalPageFigures('x <smiles>CC</smiles>', cards()[0].solution), cards()[0].solution)
console.log('booklet crop fit tests passed')
process.exit(0)
