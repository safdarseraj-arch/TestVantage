/**
 * Match-the-list cards: each Column-I row must carry its own P/Q/R/S label and picture.
 * A single Column-I picture with no row labels (2020 P1 Q24) must be flagged.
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

const { unlabelledMatchRowsReason } = await import('../src/utils/officialPyqLocalQuality.js')
const { splitMatchListColumnBox, replaceUnlabelledMatchColumnCrop, matchColumnCropUrls, parseOriginalCropBox } = await import(
  '../src/utils/officialPyqCutOptionCrops.js'
)

const stem = 'The Fischer projection of D-erythrose is shown below:'
const fischer = '\\includegraphics{/api/official-pyq/original/crops/x-p18-96befbc7ccc4b9ee.png?page=18&x0=0.2750&y0=0.1042&x1=0.3638&y1=0.1750}'
const q = 'D-Erythrose and its isomers are listed as P, Q, R and S in Column-I. Choose the correct relationship of P, Q, R and S with D-erythrose from Column-II.'

// Old broken layout: one Column-I picture, no labels.
const broken = [
  stem,
  fischer,
  '',
  q,
  'Column-I',
  '\\includegraphics{/api/official-pyq/original/crops/x-p18-9b8e12cbe74ecf01.png?page=18&x0=0.3300&y0=0.2500&x1=0.5350&y1=0.5070}',
  '',
  'Column-II',
  '1. Diastereomer',
  '2. Identical',
  '3. Enantiomer',
].join('\n')

// Fixed layout: each row labelled and given its own picture.
const fixed = [
  stem,
  fischer,
  '',
  q,
  'Column-I',
  '(P) \\includegraphics{/api/official-pyq/original/crops/x-p18-ae9aa3a81fde2da2.png?page=18&x0=0.3514&y0=0.2510&x1=0.5044&y1=0.3005}',
  '(Q) \\includegraphics{/api/official-pyq/original/crops/x-p18-24132ef428734347.png?page=18&x0=0.3465&y0=0.3230&x1=0.5044&y1=0.3700}',
  '(R) \\includegraphics{/api/official-pyq/original/crops/x-p18-cdbba788b99e86a0.png?page=18&x0=0.3477&y0=0.3915&x1=0.5044&y1=0.4390}',
  '(S) \\includegraphics{/api/official-pyq/original/crops/x-p18-13441099360ea81b.png?page=18&x0=0.3477&y0=0.4610&x1=0.5044&y1=0.5080}',
  'Column-II',
  '(1) Diastereomer',
  '(2) Identical',
  '(3) Enantiomer',
].join('\n')

// Not a P/Q/R/S match list: must not be touched.
const plainText = 'Which of the following is a diastereomer?\nColumn-I is not used here.\n'

// Labelled rows as plain text (no pictures): not this rule's job.
const textRows = 'Match the rows.\nColumn-I\nP. Alpha\nQ. Beta\nR. Gamma\nS. Delta\nColumn-II\n1. One\n2. Two'
const textRowsWithPQRS = 'List-I lists P, Q, R and S.\nList-I\nP. \\includegraphics{/original/crops/a.png}\nQ. \\includegraphics{/original/crops/b.png}\nR. \\includegraphics{/original/crops/c.png}\nS. \\includegraphics{/original/crops/d.png}\nList-II\n1. One'

assert.notEqual(unlabelledMatchRowsReason(broken), '', 'broken Q24 layout must be flagged')
assert.match(unlabelledMatchRowsReason(broken), /P, Q, R, S labels/)
assert.equal(unlabelledMatchRowsReason(fixed), '', 'labelled rows with pictures must pass')
assert.equal(unlabelledMatchRowsReason(plainText), '', 'unrelated card must pass')
assert.equal(unlabelledMatchRowsReason(textRows), '', 'labelled text rows must pass')
assert.equal(unlabelledMatchRowsReason(textRowsWithPQRS), '', 'labelled picture rows must pass')
assert.equal(unlabelledMatchRowsReason(''), '', 'empty text must pass')
assert.equal(unlabelledMatchRowsReason(null), '', 'null text must pass')

// --- splitMatchListColumnBox: synthetic page, same layout as 2020 P1 Q24 page 18 ---
const W = 400
const H = 1000
const blankPage = () => ({ width: W, height: H, data: new Uint8ClampedArray(W * H * 4).fill(255) })
const ink = (page, x0, y0, x1, y1) => {
  for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) page.data.fill(0, (y * W + x) * 4, (y * W + x) * 4 + 3)
}
/** A Fischer-like drawing: "CHO" label, a short white gap, then a vertical bond with two crossbars. */
const fischerRow = (page, top, bot) => {
  ink(page, 160, top, 185, top + 6)
  ink(page, 171, top + 8, 173, bot)
  ink(page, 150, top + 15, 195, top + 17)
  ink(page, 150, bot - 12, 195, bot - 10)
}
const columnBox = { page: 18, x0: 0.33, y0: 0.25, x1: 0.535, y1: 0.507 }
const bands = [
  [261, 300],
  [324, 370],
  [392, 439],
  [461, 505],
]

{
  const page = blankPage()
  for (const [top, bot] of bands) fischerRow(page, top, bot)
  const rows = splitMatchListColumnBox(page, columnBox, 4)
  assert.ok(Array.isArray(rows) && rows.length === 4, 'four stacked drawings split into four rows')
  rows.forEach((row, i) => {
    const [top, bot] = bands[i]
    assert.equal(row.page, 18)
    assert.ok(row.y0 <= top / H && row.y1 >= bot / H, `row ${i} keeps its whole drawing (${row.y0}..${row.y1})`)
    assert.ok(row.y0 >= columnBox.y0 && row.y1 <= columnBox.y1, `row ${i} stays inside the Column-I box`)
    assert.ok(row.x0 >= columnBox.x0 && row.x1 <= columnBox.x1 && row.x0 < 150 / W && row.x1 > 195 / W, `row ${i} is tight across`)
    if (i > 0) assert.ok(row.y0 > bands[i - 1][1] / H && row.y0 >= rows[i - 1].y1, `row ${i} starts below row ${i - 1}`)
    if (i < 3) assert.ok(row.y1 < bands[i + 1][0] / H, `row ${i} stops before the next drawing`)
  })
  const again = splitMatchListColumnBox(page, columnBox)
  assert.deepEqual(again, rows, 'count defaults to 4 and the result is deterministic')
}

{
  // A gap inside one drawing wider than the noise gap, far narrower than the gaps between rows.
  const page = blankPage()
  for (const [top, bot] of bands) {
    ink(page, 160, top, 185, top + 6)
    ink(page, 171, top + 12, 173, bot)
    ink(page, 150, bot - 12, 195, bot - 10)
  }
  const rows = splitMatchListColumnBox(page, columnBox, 4)
  assert.ok(rows && rows.length === 4, 'small gaps inside a drawing merge back into that row')
  rows.forEach((row, i) => assert.ok(row.y0 <= bands[i][0] / H && row.y1 >= bands[i][1] / H, `row ${i} keeps its label and drawing`))
}

{
  const page = blankPage()
  ink(page, 150, 260, 195, 505)
  assert.equal(splitMatchListColumnBox(page, columnBox, 4), null, 'one solid block does not split')
}

{
  const page = blankPage()
  for (const [top, bot] of bands.slice(0, 3)) fischerRow(page, top, bot)
  assert.equal(splitMatchListColumnBox(page, columnBox, 4), null, 'three drawings are not four rows')
}

{
  const page = blankPage()
  for (let k = 0; k < 5; k += 1) ink(page, 150, 258 + k * 50, 195, 290 + k * 50)
  assert.equal(splitMatchListColumnBox(page, columnBox, 4), null, 'five evenly spaced blocks: no clean four-way split, no guess')
}

{
  const page = blankPage()
  for (const [top, bot] of bands.slice(0, 3)) fischerRow(page, top, bot)
  ink(page, 170, 480, 174, 484)
  assert.equal(splitMatchListColumnBox(page, columnBox, 4), null, 'a speck is not a fourth row')
}

assert.equal(splitMatchListColumnBox(blankPage(), columnBox, 4), null, 'blank box does not split')
assert.equal(splitMatchListColumnBox(null, columnBox, 4), null, 'no page does not split')

// --- replaceUnlabelledMatchColumnCrop ---
const rowUrls = [
  '/api/official-pyq/original/crops/x-p18-ae9aa3a81fde2da2.png?page=18&x0=0.3514&y0=0.2510&x1=0.5044&y1=0.3005',
  '/api/official-pyq/original/crops/x-p18-24132ef428734347.png?page=18&x0=0.3465&y0=0.3230&x1=0.5044&y1=0.3700',
  '/api/official-pyq/original/crops/x-p18-cdbba788b99e86a0.png?page=18&x0=0.3477&y0=0.3915&x1=0.5044&y1=0.4390',
  '/api/official-pyq/original/crops/x-p18-13441099360ea81b.png?page=18&x0=0.3477&y0=0.4610&x1=0.5044&y1=0.5080',
]
assert.equal(matchColumnCropUrls(broken).length, 1, 'broken Q24 has one Column-I crop')
assert.deepEqual(parseOriginalCropBox(matchColumnCropUrls(broken)[0]), { page: 18, x0: 0.33, y0: 0.25, x1: 0.535, y1: 0.507 })
const repaired = replaceUnlabelledMatchColumnCrop(broken, rowUrls)
assert.equal(unlabelledMatchRowsReason(repaired), '', 'repaired Q24 passes the unlabelled-rows check')
assert.ok(repaired.startsWith(`${stem}\n${fischer}\n\n${q}\nColumn-I\n`), 'stem, stem picture and question line are kept')
assert.ok(repaired.endsWith('\nColumn-II\n1. Diastereomer\n2. Identical\n3. Enantiomer'), 'Column-II is kept')
assert.ok(!repaired.includes('x-p18-9b8e12cbe74ecf01'), 'the single Column-I picture is gone')
assert.ok(repaired.includes(fischer), 'the stem Fischer picture is untouched')
const labelsAt = ['P', 'Q', 'R', 'S'].map((l, i) => repaired.indexOf(`(${l}) \\includegraphics{${rowUrls[i]}}`))
assert.ok(labelsAt.every((at, i) => at > repaired.indexOf('\nColumn-I\n') && at < repaired.indexOf('\nColumn-II\n') && (i === 0 || at > labelsAt[i - 1])), 'rows P, Q, R, S are in order under Column-I')
assert.deepEqual(matchColumnCropUrls(repaired), rowUrls)

const listBroken = broken.replace('Column-I\n', 'List-I\n').replace('Column-II\n', 'List-II\n')
assert.notEqual(unlabelledMatchRowsReason(listBroken), '')
assert.equal(unlabelledMatchRowsReason(replaceUnlabelledMatchColumnCrop(listBroken, rowUrls)), '', 'List-I headings work too')

assert.equal(replaceUnlabelledMatchColumnCrop(broken, rowUrls.slice(0, 3)), broken, 'wrong row count leaves the text alone')
assert.equal(replaceUnlabelledMatchColumnCrop(fixed, rowUrls), fixed, 'already-labelled rows are left alone')
assert.equal(replaceUnlabelledMatchColumnCrop(plainText, rowUrls), plainText, 'no Column-I heading: unchanged')
assert.equal(replaceUnlabelledMatchColumnCrop(null, rowUrls), '', 'null text stays empty')

console.log('test-match-rows-labels: all checks passed')
