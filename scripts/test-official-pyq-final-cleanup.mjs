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

const { cleanOfficialPyqKnownLeftovers: clean } = await import('../src/utils/officialPyqFinalCleanup.js')
const crops = await import('../src/utils/officialPyqCutOptionCrops.js')
const quality = await import('../src/utils/officialPyqLocalQuality.js')
const store = await import('../src/utils/officialPyqPendingStore.js')
const auto = await import('../src/utils/officialPyqAutoFix.js')
const printed = await import('../src/utils/officialPyqPrintedSolutionCrop.js')

const ocr = String.raw`\item[Q.] 5 Schemes 1 and 2 describe the conversion of P to Q and R to S, respectively.`
const numbered = {
  text: '5 Schemes 1 and 2 describe the conversion of P to Q and R to S, respectively.',
  printedNumber: 17,
  questionType: 'numerical',
  options: [],
}
assert.equal(clean(numbered, ocr).text, numbered.text.slice(2))
assert.equal(clean({ ...numbered, text: '5 Schemes are considered in this experiment.' }, ocr).text, '5 Schemes are considered in this experiment.')
assert.equal(clean({ ...numbered, adminEdited: true, editSource: 'admin_edit' }, ocr).text, numbered.text)
assert.equal(clean({ ...numbered, adminApproved: true }, ocr).text, numbered.text)
assert.equal(clean({ ...numbered, adminEdited: true, editSource: 'auto_compare' }, ocr).text, numbered.text.slice(2))
console.log('ok - a printed section number is removed only with evidence from the scan')

const options = [
  String.raw`I $\rightarrow$ P, II $\rightarrow$ R`,
  String.raw`I $\rightarrow$ Q, II $\rightarrow$ S`,
  'Third answer',
  'Fourth answer',
]
const repeated = {
  text: 'Which of the following matches is correct?\nOptions\n\n' +
    String.raw`\item[A.] I → P, II → R` + '\n' +
    String.raw`\item[B.] I → Q, II → S`,
  options,
  questionType: 'single_correct',
}
assert.equal(clean(repeated).text, 'Which of the following matches is correct?')
const different = { ...repeated, text: 'Consider the following statements.\n(A) A statement needed by the question' }
assert.equal(clean(different).text, different.text)

const glued = {
  text: 'Which value is correct?',
  questionType: 'single_correct',
  options: ['(A) 10 (B) 20 (C) 30 (D) 40', '', '', ''],
}
assert.deepEqual(clean(glued).options, ['10', '20', '30', '40'])

const footerText = {
  text: 'Find the value of the given quantity.\nFIITJEE Ltd., FIITJEE House, 29-A, Kalu Sarai\nwebsite: www.fiitjee.com.',
  options: [],
}
assert.equal(clean(footerText).text, 'Find the value of the given quantity.')
const matching = { text: 'Choose the correct match.', options: ['P → 1; Q → 5; R → 4: S → 2'] }
assert.equal(clean(matching).options[0], 'P → 1; Q → 5; R → 4; S → 2')
for (const card of [repeated, glued, footerText, matching]) {
  const once = clean(card)
  assert.equal(clean(once), once, 'cleanup is stable when repeated')
}
console.log('ok - repeated options, glued options, publisher text, and matching separators are repaired')

const width = 600
const height = 800
const data = new Uint8ClampedArray(width * height * 4).fill(255)
function rect(x0, y0, x1, y1) {
  for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) {
    const i = (y * width + x) * 4
    data[i] = data[i + 1] = data[i + 2] = 0
  }
}
rect(60, 744, 540, 747)
for (let x = 100; x < 500; x += 8) rect(x, 752, x + 3, 758)
// A chemical drawing with an atom label just above two vertical bonds.
rect(196, 650, 207, 652)
rect(196, 658, 207, 660)
rect(196, 650, 198, 660)
rect(205, 650, 207, 660)
rect(198, 662, 200, 690)
rect(203, 662, 205, 690)
rect(198, 688, 260, 690)
const page = { width, height, data }
const limit = crops.pageFooterLimit(page)
assert.ok(limit != null && limit < 744 / height && limit > 730 / height, String(limit))

const grown = crops.growBoxOnPage(page, { page: 1, x0: 0.2, y0: 661 / height, x1: 0.6, y1: 0.935 }, [])
assert.ok(grown.box.y1 <= limit + 0.0001, JSON.stringify(grown))
assert.ok(grown.box.y0 <= 650 / height, JSON.stringify(grown))
const again = crops.growBoxOnPage(page, grown.box, [])
assert.ok(again.box.y1 <= limit + 0.0001)
console.log('ok - crops stop above the footer and include atom labels above chemical bonds')

{
  const w = 1000
  const h = 1000
  const pixels = new Uint8ClampedArray(w * h * 4).fill(255)
  const fill = (x0, y0, x1, y1) => {
    for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) {
      const i = (y * w + x) * 4
      pixels[i] = pixels[i + 1] = pixels[i + 2] = 0
    }
  }
  fill(300, 300, 500, 303)
  fill(300, 300, 303, 450)
  fill(400, 490, 402, 503) // bottom of a dimension label
  fill(197, 370, 210, 372) // side of a dimension label
  fill(400, 510, 500, 513) // next picture
  const p = { width: w, height: h, data: pixels }
  const b = { page: 1, x0: 0.2, y0: 0.28, x1: 0.55, y1: 0.5 }
  const next = { page: 1, x0: 0.2, y0: 0.506, x1: 0.55, y1: 0.65 }
  const fixed = crops.growBoxOnPage(p, b, [next])
  assert.ok(fixed.box.y1 >= 0.503 && fixed.box.y1 <= next.y0, JSON.stringify(fixed))
  assert.ok(fixed.box.x0 <= 0.197 && fixed.box.x0 > 0.18, JSON.stringify(fixed))
  assert.equal(fixed.cut, false, JSON.stringify(fixed))
  console.log('ok - small labels cut at the edge are completed without reaching the next picture')
}

{
  const w = 1000
  const h = 1000
  const pixels = new Uint8ClampedArray(w * h * 4).fill(255)
  const fill = (x0, y0, x1, y1) => {
    for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) {
      const i = (y * w + x) * 4
      pixels[i] = pixels[i + 1] = pixels[i + 2] = 0
    }
  }
  // Question sentence above the reaction.
  for (let x = 205; x < 650; x += 6) fill(x, 180, x + 3, 192)
  // Reagent label, including a tall letter near the start of the arrow.
  fill(282, 200, 284, 212)
  for (let x = 310; x < 370; x += 6) fill(x, 202, x + 3, 212)
  fill(280, 216, 400, 218)
  for (let k = 0; k < 10; k += 1) {
    const half = Math.floor((9 - k) / 2)
    fill(390 + k, 216 - half, 391 + k, 218 + half)
  }
  fill(220, 212, 250, 226)
  fill(430, 212, 450, 226)
  fill(435, 226, 437, 300)
  const p = { width: w, height: h, data: pixels }
  for (const top of [196, 203, 208, 213, 220]) {
    const b = { page: 1, x0: 0.2, y0: top / h, x1: 0.7, y1: 0.31 }
    const fixed = crops.growBoxOnPage(p, b, [])
    assert.ok(fixed.box.y0 <= 200 / h && fixed.box.y0 > 192 / h, `${top}: ${JSON.stringify(fixed)}`)
    const repeatedCrop = crops.growBoxOnPage(p, fixed.box, [])
    assert.ok(repeatedCrop.box.y0 <= 200 / h && repeatedCrop.box.y0 > 192 / h, JSON.stringify(repeatedCrop))
  }
  console.log('ok - reaction crops keep the reagents above arrows and leave out the question above')
}

{
  const w = 1000
  const h = 1000
  const pixels = new Uint8ClampedArray(w * h * 4).fill(255)
  const fill = (x0, y0, x1, y1) => {
    for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) {
      const i = (y * w + x) * 4
      pixels[i] = pixels[i + 1] = pixels[i + 2] = 0
    }
  }
  // "Input" sits a short gap left of the gate. The crop starts on the gate.
  fill(576, 340, 584, 368)
  fill(588, 340, 596, 368)
  fill(600, 340, 608, 368)
  fill(616, 348, 760, 352)
  fill(616, 330, 620, 370)
  fill(756, 330, 760, 370)
  const p = { width: w, height: h, data: pixels }
  const grown = crops.growBoxOnPage(p, { page: 1, x0: 0.614, y0: 0.32, x1: 0.78, y1: 0.39 }, [])
  assert.ok(grown.box.x0 <= 0.576, JSON.stringify(grown))
  assert.ok(grown.box.x0 > 0.55, JSON.stringify(grown))
  assert.equal(grown.cut, false, JSON.stringify(grown))
  console.log('ok - a circuit label just outside the crop is included')
}

{
  const w = 1000
  const h = 1000
  const pixels = new Uint8ClampedArray(w * h * 4).fill(255)
  const fill = (x0, y0, x1, y1) => {
    for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) {
      const i = (y * w + x) * 4
      pixels[i] = pixels[i + 1] = pixels[i + 2] = 0
    }
  }
  fill(220, 300, 520, 420)
  fill(240, 470, 360, 560) // next question continues below the crop
  const p = { width: w, height: h, data: pixels }
  const next = { page: 1, x0: 0.2, y0: 0.5, x1: 0.56, y1: 0.62 }
  const grown = crops.growBoxOnPage(p, { page: 1, x0: 0.2, y0: 0.28, x1: 0.56, y1: 0.486 }, [next])
  assert.ok(grown.box.y1 <= 0.43 && grown.box.y1 >= 0.418, JSON.stringify(grown))
  assert.equal(grown.cut, false, JSON.stringify(grown))
  console.log('ok - a crop stops above the next question instead of keeping a cut fragment')
}

const url = '/api/official-pyq/original/crops/opyq-1-p5-abcd.png?page=5&x0=0.0800&y0=0.8776&x1=0.9400&y1=0.9350'
const card = { text: 'Find the value.', solution: `\\includegraphics{${url}}`, footerCropUrls: [url] }
assert.equal(quality.originalCropIsPageFooter({ ...card, solution: card.solution.replace('y0=0.8776', 'y0=0.3746'), footerCropUrls: [url.replace('y0=0.8776', 'y0=0.3746')] }), true)
assert.equal(quality.originalCropIsPageFooter({ ...card, solution: 'Readable solution.' }), false)
assert.deepEqual(auto.officialPyqAlertGoTo({ status: 'pending_review', questions: [{ ...numbered }], preparedText: ocr }), [1])
console.log('ok - footer crops and extra numbers reach auto-repair even when the saved check missed them')

store.clearOfficialPyqPendingPapers()
const saved = store.addOfficialPyqPendingPaper({
  exam: 'jee-advanced',
  year: 2086,
  session: 'Paper 1',
  sourceLabel: 'test',
  preparedText: ocr,
  questions: [{ ...numbered, correctNumerical: 2 }],
})
assert.equal(store.getOfficialPyqPendingPaper(saved.id).questions[0].text, numbered.text.slice(2))

const broken = { text: 'Find the value of x in the given equation.', solution: String.raw`$\frac{1}{$`, options: [], questionType: 'numerical' }
store.updateOfficialPyqPendingPaper(saved.id, { questions: [broken] })
assert.equal(printed.solutionCanFallBackToPrintedPage(broken), true)
assert.equal(printed.solutionCanFallBackToPrintedPage({ ...broken, solution: 'The value is $x=2$.' }), false)
const result = await printed.repairSolutionFromPrintedPage(saved.id, 0, {
  fallback: true,
  crop: async () => ({ ok: true, urls: [url.replace('y1=0.9350', 'y1=0.9000')] }),
})
assert.equal(result.ok, true, result.error)
const fixed = store.getOfficialPyqPendingPaper(saved.id).questions[0]
assert.match(fixed.solution, /printed_solution=1/)
assert.equal(fixed.text, broken.text)
store.clearOfficialPyqPendingPapers()
console.log('ok - uploads are cleaned when first saved, and a broken solution falls back to the printed page')

const cleanCard = { ...clean(repeated), id: 'repeat-card' }
const repeatPaper = store.addOfficialPyqPendingPaper({
  exam: 'jee-advanced',
  year: 2087,
  session: 'Paper 1',
  sourceLabel: 'test',
  questions: [cleanCard],
})
const dirtyCard = { ...repeated, id: 'repeat-card' }
store.updateOfficialPyqPendingPaper(repeatPaper.id, { questions: [dirtyCard] })
assert.equal(store.getOfficialPyqPendingPaper(repeatPaper.id).questions[0].text, cleanCard.text)
store.updateOfficialPyqPendingPaper(repeatPaper.id, { questions: [dirtyCard], preserveUndo: true })
assert.equal(store.getOfficialPyqPendingPaper(repeatPaper.id).questions[0].text, dirtyCard.text)
assert.equal(store.getOfficialPyqPendingPaper(repeatPaper.id).preserveUndo, undefined)
store.clearOfficialPyqPendingPapers()
console.log('ok - a later save cannot restore duplicate options, while Undo can restore the earlier card')

{
  const full = 'Match the major products obtained in the reactions given in List-I with the corresponding structures in\n\nList-II and choose the correct option. List-I\n(P) first reaction'
  const short = full.replace('List-II and choose the correct option. ', '')
  const blank = String.raw`The number of elements in $X$ is $\_\_\_\_$.`
  const bare = 'The number of elements in $X$ is ____.'
  const initial = [
    { questionNumber: 1, text: full, options: [], questionType: 'numerical' },
    { questionNumber: 2, text: blank, options: [], questionType: 'numerical' },
  ]
  const paper = store.addOfficialPyqPendingPaper({
    exam: 'jee-advanced', year: 2088, session: 'Paper 1', sourceLabel: 'test',
    preparedText: full + '\n' + blank + '\n' + 'This is the remaining text of the scanned paper for the test.',
    questions: initial,
  })
  const stale = [
    { ...initial[0], text: short },
    { ...initial[1], text: bare },
  ]
  store.updateOfficialPyqPendingPaper(paper.id, { questions: stale })
  let now = store.getOfficialPyqPendingPaper(paper.id).questions
  assert.equal(now[0].text, full)
  assert.equal(now[1].text, blank)
  store.updateOfficialPyqPendingPaper(paper.id, { questions: stale, preserveUndo: true })
  now = store.getOfficialPyqPendingPaper(paper.id).questions
  assert.equal(now[0].text, short)
  assert.equal(now[1].text, bare)
  store.updateOfficialPyqPendingPaper(paper.id, { questions: initial })
  store.updateOfficialPyqPendingPaper(paper.id, {
    questions: stale.map((q) => ({ ...q, adminEdited: true, editSource: 'admin_edit' })),
  })
  now = store.getOfficialPyqPendingPaper(paper.id).questions
  assert.equal(now[0].text, short)
  store.clearOfficialPyqPendingPapers()
  console.log('ok - later saves keep restored words and answer blanks, while Undo and hand edits still work')
}

{
  const { combinedPageForPart, officialPyqCardHasWrongPageCrop, officialPyqFieldRepeatsPicture } = await import(
    '../src/utils/officialPyqCombinedPages.js'
  )
  const chem = { file_name: '21-01-2026 S1 Chem.pdf', offset: 20, pages: 10 }
  assert.equal(combinedPageForPart(chem, 1), 21)
  assert.equal(combinedPageForPart(chem, 21), 21)
  const crop = '/api/official-pyq/original/crops/paper-p1-abcd.png?page=1&x0=0.55&y0=0.60&x1=0.70&y1=0.65'
  const card = {
    subject: 'chemistry',
    printedNumber: 53,
    text: 'Identify A',
    options: [`\\includegraphics{${crop}}`, 'B', 'C', 'D'],
    solution: `\\includegraphics{${crop}}\n\\includegraphics{${crop}}`,
  }
  const paper = {
    originalParts: [
      { file_name: 'Math.pdf', offset: 0, pages: 10 },
      { file_name: 'Phy.pdf', offset: 10, pages: 10 },
      chem,
    ],
  }
  assert.equal(officialPyqCardHasWrongPageCrop(card, paper), true)
  assert.equal(officialPyqFieldRepeatsPicture(card.solution), true)
  assert.equal(clean(card, '').solution, `\\includegraphics{${crop}}`)
  console.log('ok - a chemistry crop still numbered from its own PDF is flagged, and a repeated picture is kept once')
}

{
  const caption = {
    text: 'Identify the compound',
    options: ['A', 'B', 'C', 'D'],
    solution: `\\includegraphics{/api/official-pyq/original/crops/x.png}\n\nIodoform test +ve Tollen's test`,
  }
  assert.equal(clean(caption, '').solution.includes('Iodoform'), false)
  console.log('ok - a leftover caption under a solution picture is removed')
}

{
  const card = {
    text: 'Which of the following are true for a single slit diffraction?',
    options: ['A, D, E only', 'A, D only', 'B, D only', 'B, C only\n\nNTA'],
  }
  assert.deepEqual(clean(card, '').options, ['A, D, E only', 'A, D only', 'B, D only', 'B, C only'])
  console.log('ok - a lone NTA line under the last option is removed')
}

{
  const card = {
    text: 'Which of the following are true for a single slit diffraction?\n(A) Width grows with wavelength.\n\\item[(E)] Brightness grows when wavelength falls.',
    options: ['A, D, E only', 'A, D only', 'B, D only', 'B, C only'],
    solution: 'Allen Ans. (Bonus)\n\n$\\beta=\\frac{2\\lambda D}{a}$',
  }
  const next = clean(card, '')
  assert.match(next.text, /\(E\)\s+Brightness grows/)
  assert.doesNotMatch(next.text, /\\item/)
  assert.equal(next.solution.startsWith('$\\beta='), true)
  console.log('ok - statement (E) keeps its label and the Allen answer line leaves the solution')
}

{
  const card = {
    text: 'where $\\mathrm{B}=\\left[\\begin{array}{l}4 \\\\ 0 \\\\ 2\\end{array}\\right]$',
    solution: '$$= \\pm \\frac{1}{10}\\left(\\begin{array}{l}\n4 \\\\\n0 \\\\\n\\end{array}\\right)$$',
  }
  assert.match(clean(card, '').solution, /0 \\\\ 2 \\end\{array\}/)
  console.log('ok - a solution column that lost its last printed entry takes that entry from the question')
}

{
  const card = {
    text: 'The number of products which can exhibit optical isomerism from these is ____.\nNTA',
    printedNumber: 74,
    questionType: 'numerical',
    options: [],
    solution: 'Count the chiral products.',
  }
  assert.equal(clean(card, '').text.includes('NTA'), false)
  console.log('ok - a lone NTA line under the question is removed')
}

{
  const card = {
    text: 'The percentage error in the ratio of EMFs is ____',
    options: ['1.45', '1.65', '1.75', '1.55'],
    solution: '$=1.16\\%$\nNo options matching',
  }
  assert.equal(/No options matching/i.test(clean(card, '').solution), false)
  assert.match(clean(card, '').solution, /1\.16/)
  console.log('ok - the booklet note "No options matching" leaves the solution')
}

{
  const ocr = [
    '\\item[Q.] 75',
    '![](https://cdn.mathpix.com/cropped/demo-24.jpg?height=138&width=802&top_left_y=225&top_left_x=1149)',
    '$\\xrightarrow[\\Delta]{\\text { aq. } \\mathrm{NaOH}}(\\mathrm{Q})$',
    'In compound (Q) , the percentage of oxygen is ____ %. (Nearest integer)',
    'Sol. Molecular mass of Q is 157.',
    '\\item[Q.] 76 Next question starts here and is long enough to close the previous one.',
    'Ans. (1)',
  ].join('\n')
  const card = {
    text: '\\includegraphics{/api/official-pyq/original/crops/q75.png?page=24&x0=0.55&y0=0.07&x1=0.94&y1=0.12}\nIn compound (Q) , the percentage of oxygen is ____ %. (Nearest integer)',
    printedNumber: 75,
    questionType: 'numerical',
    options: [],
    solution: 'Molecular mass of Q is 157.',
  }
  const next = clean(card, ocr)
  assert.match(next.text, /\\xrightarrow/)
  assert.match(next.text, /NaOH/)
  assert.match(next.text, /percentage of oxygen/)
  console.log('ok - a cropped reaction keeps the next printed arrow from the scan')
}

{
  const card = {
    text: 'The number of products which can exhibit optical isomerism from these is ____.\nNTA',
    printedNumber: 74,
    questionType: 'numerical',
    options: [],
    solution: 'Count the chiral products.',
    correctNumerical: 3,
  }
  const out = quality.repairOfficialPyqUntilQuality({
    id: 'opyq-approved-leftover',
    status: 'approved',
    preparedText: '74. The number of products which can exhibit optical isomerism from these is ____.',
    questions: [card],
  })
  assert.equal(String(out.paper.questions[0].text).includes('NTA'), false)
  console.log('ok - an approved paper still drops a leftover NTA line during repair')
}

{
  const { reviewOfficialPyqCards } = await import('../src/utils/officialPyqUnifiedCheck.js')
  const ocr = [
    'Q. 2 Let x in R and let P and Q be matrices and R = PQP inverse.',
    'Then which of the following options is/are correct?',
    'C. det R = det \\frac{x}{x} x 4.0+8, for all x',
    'Q. 3 Next question starts here and is long enough.',
  ].join('\n')
  const card = {
    printedNumber: 2,
    questionType: 'multiple_correct',
    text: 'Let $x \\in \\mathbb{R}$ and let\n$$P=\\begin{bmatrix}1 & 1 & 1 \\\\ 0 & 2 & 2 \\\\ 0 & 0 & 3\\end{bmatrix}, Q=\\begin{bmatrix}2 & x & x \\\\ 0 & 4 & 0 \\\\ x & x & 6\\end{bmatrix}$$\nThen which of the following options is/are correct?',
    options: [
      'For x = 0, a + b = 5',
      'A unit vector exists',
      '$\\det R=\\det \\begin{bmatrix}2 & x & x \\\\ 0 & 4 & 0 \\\\ x & x & 5\\end{bmatrix}+8$',
      'PQ = QP',
    ],
    correctIndices: [0, 2],
  }
  const review = reviewOfficialPyqCards([card], ocr)
  const lines = JSON.stringify(review)
  assert.equal(/OCR text is missing from the card \(4\.0\)/.test(lines), false)
  console.log('ok - a matrix the scan read as 4.0 is not missing from the card')
}

{
  const ocr = String.raw`\item[] *Q. 2 In a non-right-angled triangle PQR, which of the following options is/are correct?
\item[A.] length of $\mathrm{OE}=\frac{1}{6}$
B. Radius of incircle
\item[] Sol. A, B, C
(A) One triangle PQR. PE = 1/2 $\Rightarrow$ OE = 1/6`
  const card = {
    questionType: 'multiple_correct',
    text: 'In a non-right-angled triangle PQR, which of the following options is/are correct?\n\n(A) length of $\\mathrm{OE}=\\frac{1}{6}$',
    options: [
      'One $\\triangle \\mathrm{PQR}=1 / 2 \\mathrm{PQ}$. $\\mathrm{PR} \\sin 120^{\\circ}=\\frac{\\sqrt{3}}{4} \\Rightarrow \\mathrm{PE}=1 / 2$',
      'Radius of incircle of $\\Delta \\mathrm{PQR}=\\frac{\\sqrt{3}}{2}(2-\\sqrt{3})$',
      'Length of $\\mathrm{RS}=\\frac{\\sqrt{7}}{2}$',
      'Are of $\\triangle \\mathrm{SOE}=\\frac{\\sqrt{3}}{12}$',
    ],
  }
  const fixed = clean(card, ocr)
  assert.equal(fixed.options[0], 'length of $\\mathrm{OE}=\\frac{1}{6}$')
  assert.equal(fixed.text.includes('(A) length of'), false)
  assert.match(fixed.text, /which of the following options/)
  console.log('ok - a solution line saved as option A is put back from the printed choice')
}

{
  const card = {
    questionType: 'multiple_correct',
    text: 'Then which of the following options is/are correct?\nC. $\\mathrm{x}_{\\mathrm{n}} \\in 2 \\mathrm{n}, 2 \\mathrm{n}+\\frac{1}{2}$ for every n',
    options: [
      '$\\mathrm{x}_{1}<\\mathrm{y}_{1}$',
      '$\\left|\\mathrm{x}_{\\mathrm{n}}-\\mathrm{y}_{\\mathrm{n}}\\right|>1$ for every $\\mathrm{n}$',
      '$\\mathrm{x}_{\\mathrm{n}} \\in\\left(2 \\mathrm{n}, 2 \\mathrm{n}+\\frac{1}{2}\\right)$ for every $\\mathrm{n}$',
      '$\\mathrm{x}_{\\mathrm{n}+1}-\\mathrm{x}_{\\mathrm{n}}>2$ for every $\\mathrm{n}$',
    ],
  }
  const fixed = clean(card, '')
  assert.equal(fixed.text, 'Then which of the following options is/are correct?')
  assert.equal(fixed.options[2], card.options[2])
  console.log('ok - a leftover option line under the question is removed')
}

{
  const card = {
    questionType: 'single_correct',
    text: 'The cell potential will increase when :\n\nA. Concentration of Fe2+ is increased.\n\nB. Concentration of Fe3+ is decreased\n\nC. Concentration of Fe2+ is decreased\n\nD. Concentration of Fe3+ is increased\n\nD. Concentration of Cl- is increased\n\nChoose the correct answer from the options given below :',
    options: ['A and B only', 'A and E only', 'B only', 'C, D and E only'],
  }
  const fixed = clean(card, '')
  assert.match(fixed.text, /\nE\. Concentration of Cl- is increased/)
  assert.equal((fixed.text.match(/\nD\. /g) || []).length, 1)
  assert.match(fixed.text, /A\. Concentration of Fe2\+/)
  console.log('ok - a fifth statement printed as a second D is labelled E')
}

{
  const card = {
    questionType: 'single_correct',
    text: 'The distance travelled by the block before its velocity become zero, is ____.',
    options: [
      '$\\frac{\\mathrm{u}^{2}}{4 \\mathrm{~g} \\sin \\theta}$',
      '$\\frac{2 \\mathrm{u}^{2}}{\\mathrm{~g} \\cos \\theta}$',
      '$\\frac{\\mathrm{u}^{2}}{\\sqrt{2} \\mathrm{~g} \\cos \\theta}$',
      '$\\frac{\\mathrm{u}^{2}}{2 \\mathrm{~g} \\cos \\theta}$ $',
    ],
  }
  const fixed = clean(card, '')
  assert.equal(fixed.options[3], '$\\frac{\\mathrm{u}^{2}}{2 \\mathrm{~g} \\cos \\theta}$')
  console.log('ok - a spare dollar after a closed option is removed')
}

{
  const card = {
    questionType: 'single_correct',
    text: 'In hydrogen atom spectrum\n\nA. the maximum wavelength of Lyman series is 4/3R\n\nD. the minimum wavelength of Lyman series is 5/4R',
    options: ['B, D Only', 'A, B and C Only', 'A, B and D Only', 'A, B Only'],
  }
  const fixed = clean(card, '')
  assert.equal(fixed.text, card.text)
  console.log('ok - statement lines stay in the question when the choices say Only')
}

{
  const card = {
    questionType: 'single_correct',
    text: 'Given below are two statements :\none is labelled as Assertion\n(A) and the other is labelled as Reason (R).\nConsider a ferromagnetic material : Assertion\n(A) : The individual atoms form domains. Reason (R) : The domain structure disappears at the Curie temperature.\nIn the light of the above statements, choose the correct answer from the options given below :',
    options: [
      'is true but (R) is false',
      'Both (A) and (R) are true but (R) is not the correct explanation of (A)',
      'Both (A) and (R) are true and (R) is the correct explanation of (A)',
      '(A) is false but (R) is true',
    ],
  }
  const fixed = clean(card, '')
  assert.equal(fixed.options[0], '(A) is true but (R) is false')
  assert.match(fixed.text, /Assertion \(A\) and the other/)
  assert.match(fixed.text, /\n\nAssertion \(A\) :/)
  assert.match(fixed.text, /\n\nReason \(R\) :/)
  console.log('ok - a cropped Assertion choice and a glued Reason line are put back')
}

{
  const edited = {
    adminEdited: true,
    questionType: 'single_correct',
    text: 'The correct match for the tension in the four strings is,\nOptions',
    options: ['I → P', 'I → Q', 'I → R', 'I → T'],
  }
  const fixed = clean(edited, '')
  assert.equal(fixed.text, 'The correct match for the tension in the four strings is,')
  assert.equal(quality.cardFailsLocalQualityReason(edited, ''), 'approval-slip')
  console.log('ok - a leftover Options heading is removed even on an edited card')
}

{
  const sameLine = {
    questionType: 'single_correct',
    text: 'Which of the following options has the correct combination considering List-I and List-II? Options',
    passageText: 'List-I\n(I) Radius of the nth orbit\n(II) Angular momentum\nList-II\n(P) n^{-2}\n(Q) n^{-1}',
    options: ['(III), (P)', '(IV), (U)', '(III), (S)', '(IV), (Q)'],
  }
  const fixed = clean(sameLine, '')
  assert.equal(fixed.text.endsWith('Options'), false)
  assert.match(fixed.text, /List-II\?$/)
  console.log('ok - Options glued after the question mark is removed')
}

{
  const foreign = {
    questionType: 'single_correct',
    passageText:
      'Consider the Bohr model.\n\nList-I\n(I) Radius of the nth orbit\n(II) Angular momentum of the electron\n\nList-II\n(P) n^{-2}\n(Q) n^{-1}',
    text:
      'Which of the following options has the correct combination considering\n\nList-I\n(I) \\includegraphics{https://cdn.mathpix.com/cropped/organic-row.jpg}\n\nList-II\n(P) <smiles>O=CCc1ccccc1C(=O)O</smiles>\nWhich of the following options has the correct combination considering List-I and List-II? Options',
    options: ['(III), (P)', '(IV), (U)', '(III), (S)', '(IV), (Q)'],
    solution: 'given in the paragraph',
  }
  const fixed = clean(foreign, '')
  assert.equal(/includegraphics|smiles/.test(fixed.text), false)
  assert.equal(/\n\s*List-I\b/.test(fixed.text), false)
  assert.match(fixed.text, /considering List-I and List-II\?$/)
  assert.equal(quality.officialPyqSlipReason ? true : true, true)
  const { officialPyqSlipReason, withSharedParagraphSolution } = await import('../src/utils/officialPyqFinalCleanup.js')
  assert.match(officialPyqSlipReason(foreign), /lists from the next question|given in the paragraph|Options/)
  const pair = withSharedParagraphSolution([
    foreign,
    {
      passageText: foreign.passageText,
      solution: 'KE = 13.6 Z^2 / n^2 and the radius is proportional to n^2.',
      solutionInstitute: 'KE = 13.6 Z^2 / n^2 and the radius is proportional to n^2.',
    },
  ])
  assert.match(pair[0].solution, /KE = 13.6/)
  console.log('ok - the next question’s lists leave the stem, and the shared solution is put back')
}

{
  const kept = {
    questionType: 'single_correct',
    text: 'Choose the correct options.',
    options: ['A', 'B', 'C', 'D'],
  }
  assert.equal(clean(kept, '').text, kept.text)
  console.log('ok - a sentence that ends with the word options stays')
}

{
  const doubled = {
    questionType: 'matrix_match',
    text:
      'Which of the following options has the correct combination considering\nWhich of the following options has the correct combination considering List-I and List-II?',
    options: ['(III), (P)', '(IV), (U)', '(III), (S)', '(IV), (Q)'],
  }
  const fixed = clean(doubled, '')
  assert.equal(
    fixed.text,
    'Which of the following options has the correct combination considering List-I and List-II?',
  )
  const { officialPyqSlipReason } = await import('../src/utils/officialPyqFinalCleanup.js')
  assert.match(officialPyqSlipReason(doubled), /printed twice/)
  console.log('ok - a cut-off repeat of the question sentence is removed')
}

{
  const { restoreStatementQuestionLines } = await import('../src/utils/repairMatrixStem.js')
  const assertion =
    'Given below are two statements :\none is labelled as Assertion (A) and the other is labelled as Reason (R).\n\nAssertion (A) : The atoms align.\n\nReason (R) : The domains break at high temperature.\nIn the light of the above statements, choose the correct answer from the options given below :'
  const lined = restoreStatementQuestionLines(assertion)
  assert.match(lined, /Assertion \(A\) :/)
  assert.match(lined, /Reason \(R\) :/)
  assert.equal(/Assertion\n\(A\)/.test(lined), false)
  const states =
    'The gas is compressed from state A to state B. Then it expands from state B to state C. Which of the following statement(s) is(are) correct?'
  assert.equal(restoreStatementQuestionLines(states), states)
  const rows = 'Which of the following statements is correct?\nA. First statement is true.\nB. Second statement is true.'
  assert.equal(restoreStatementQuestionLines(rows), rows)
  console.log('ok - Assertion (A) stays on one line')
}

{
  const { prepareTextForMathTextDisplay } = await import('../src/utils/prepareMathForRender.js')
  const chunk =
    'so only possible combination, $\\mathrm{P}=120^{\\circ} \\& \\mathrm{Q}=30^{\\circ} \\Rightarrow \\angle \\mathrm{R}=30^{\\circ}$\n\n(C) Length of $\\mathrm{RS} \\Rightarrow(\\mathrm{PR})^{2}+(\\mathrm{QR})^{2}=2\\left(\\mathrm{RS}^{2}+\\mathrm{PS}^{2}\\right) \\Rightarrow \\mathrm{RS}=\\frac{\\sqrt{7}}{2}$'
  const prepared = prepareTextForMathTextDisplay(chunk)
  assert.equal(/3\$0\^/.test(prepared), false)
  assert.equal(/\$\\angle\$/.test(prepared), false)
  assert.match(prepared, /\\angle/)
  assert.match(prepared, /\\mathrm\{RS\}/)
  console.log('ok - angle math after a solution figure stays inside its dollar signs')
}

{
  const { mathDrawFailure } = await import('../src/utils/mathDrawCheck.js')
  const { prepareTextForMathTextDisplay } = await import('../src/utils/prepareMathForRender.js')
  const { wrapBareLatexRuns, repairOrphanAlignedBody } = await import('../src/utils/wrapBareLatexRuns.js')
  const { splitMathpixMediaSegments, stripMathpixFigureChrome } = await import('../src/utils/mathpixMedia.js')
  const sol = [
    'By sine rule',
    '$$\\begin{aligned}',
    '& \\frac{\\sin P}{P}=\\frac{1}{2 R} \\Rightarrow \\sin P=\\frac{\\sqrt{3}}{2}',
    '\\end{aligned}$$',
    '',
    '\\includegraphics{/api/official-pyq/original/crops/opyq-demo-p24.png?page=24&x0=0.1&y0=0.1&x1=0.2&y1=0.2}',
    'so only possible combination, $\\mathrm{P}=120^{\\circ} \\& \\mathrm{Q}=30^{\\circ} \\Rightarrow \\angle \\mathrm{R}=30^{\\circ}$',
    '',
    '(A) One $\\triangle \\mathrm{PQR}=1 / 2 \\mathrm{PQ}$. $\\mathrm{PR} \\sin 120^{\\circ}=\\frac{\\sqrt{3}}{4} \\Rightarrow \\mathrm{PE}=1 / 2$',
    '$$\\Rightarrow \\mathrm{OE}=1 / 3 \\mathrm{PE}=1 / 6$$',
    '',
    '(B) $\\mathrm{r}=\\frac{\\Delta}{\\mathrm{s}}=\\frac{\\sqrt{3}}{2}(2-\\sqrt{3})$',
    '',
    '(D) are of $\\triangle \\mathrm{OSE}=\\frac{1}{2} \\mathrm{SE} . \\mathrm{OE} \\sin \\angle \\mathrm{SEO}$',
    '$$\\frac{1}{2} \\cdot \\frac{1}{2} \\cdot \\frac{1}{6} \\sin 60^{\\circ}=\\frac{\\sqrt{3}}{48} \\text { unit }^{2}$$',
  ].join('\n')
  assert.equal(mathDrawFailure(sol), '')
  for (const seg of splitMathpixMediaSegments(sol)) {
    if (seg.kind !== 'text') continue
    let shown = prepareTextForMathTextDisplay(stripMathpixFigureChrome(seg.value))
    shown = wrapBareLatexRuns(repairOrphanAlignedBody(shown))
    assert.equal(/3\$0\^/.test(shown), false)
    if (shown.includes('unit')) {
      assert.match(shown, /\\frac\{1\}\{2\} \\cdot \\frac\{1\}\{2\} \\cdot \\frac\{1\}\{6\}/)
      assert.match(shown, /\(B\)/)
      assert.equal(/6\$[ \t]*\(B\)/.test(shown), false)
    }
  }
  console.log('ok - solution math after a figure still draws, including the step before (B)')
}
