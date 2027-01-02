import assert from 'node:assert/strict'

const sitting = await import('../src/utils/officialPyqMainSitting.js')

assert.deepEqual(sitting.parseOfficialPyqMainSittingFromFileName('21-01-2026 S2.pdf'), {
  exam: 'jee-main',
  year: 2026,
  pyqDate: '2026-01-21',
  pyqShift: 2,
})
assert.equal(sitting.parseOfficialPyqMainSittingFromFileName('23-01-2026 S1 .pdf')?.pyqShift, 1)
assert.equal(sitting.parseOfficialPyqMainSittingFromFileName('22-01-2026 S1.pdf')?.pyqDate, '2026-01-22')
assert.equal(sitting.parseOfficialPyqMainSittingFromFiles(['21-01-2026 S1 Math.pdf', '21-01-2026 S1 Chem.pdf'])?.pyqShift, 1)
assert.equal(sitting.parseOfficialPyqMainSittingFromFiles(['21-01-2026 S1.pdf', '21-01-2026 S2.pdf']), null)
assert.equal(sitting.parseOfficialPyqMainSittingFromFileName('JEE Advanced 2024 Paper 1.pdf'), null)
assert.equal(sitting.officialPyqCardHasPublisherLeftover('Try ALLEN Percentile Predictor Check Now'), true)
assert.equal(sitting.officialPyqCardHasPublisherLeftover('The positive integer n is'), false)
const caption = String.raw`\includegraphics{/api/official-pyq/original/crops/x.png}

Iodoform test +ve Tollen's test`
assert.equal(sitting.officialPyqSolutionRepeatsPictureCaption(caption), true)
assert.equal(sitting.withoutRepeatedPictureCaption(caption).includes('Iodoform'), false)
assert.equal(sitting.officialPyqOcrLooksLikeAllenBooklet('\\item[Q.] 12 A body moves\nSol. speed'), true)
assert.equal(sitting.officialPyqOcrLooksLikeAllenBooklet('\\item[12.] A body moves\nSol. speed'), true)
assert.equal(sitting.officialPyqOcrLooksLikeAllenBooklet('Question 12 has no solution marker'), false)
console.log('ok - JEE Main date and shift come from the file name, and leftover ads or captions are caught')

const { buildPaperFacts } = await import('../src/utils/officialPyqPaperFacts.js')
const mainBooklet = String.raw`\section*{JEE-MAIN EXAMINATION - JANUARY 2026}
MATHEMATICS
SECTION-A
\item[Q.] 1 The first mathematics question is printed here.
SECTION-B
\item[Q.] 21 The numerical question is printed here.
PHYSICS
SECTION-A
\item[Q.] 26 The first physics question is printed here.
CHEMISTRY
SECTION-A
\item[Q.] 51 The first chemistry question is printed here.
\item[Q.] 75 The last chemistry question is printed here.
Sol. working`
const facts = buildPaperFacts(mainBooklet)
assert.equal(facts.known, true)
assert.equal(facts.expectedQuestionCount, 75)
assert.equal(facts.sections.length, 6)
assert.equal(facts.sections[0].type, 'single_correct')
assert.equal(facts.sections[1].type, 'numerical')
assert.equal(facts.sections[1].count, 5)
assert.equal(buildPaperFacts('JEE Advanced 2026\nSECTION-A\nSECTION-B\n\\item[Q.] 75').known, false)
const withAdKey = mainBooklet.replace(
  'PHYSICS',
  'Answer Key\nALLEN ONLINE\nPHYSICS',
)
assert.equal(buildPaperFacts(withAdKey).known, true, 'an ad Answer Key does not hide the rest of the booklet')
assert.equal(buildPaperFacts(withAdKey).expectedQuestionCount, 75)
console.log('ok - a JEE Main booklet without section instructions still has known facts')
