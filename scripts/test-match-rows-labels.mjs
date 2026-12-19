/**
 * Match-the-list cards: each Column-I row must carry its own P/Q/R/S label and picture.
 * A single Column-I picture with no row labels (2020 P1 Q24) must be flagged.
 */
import assert from 'node:assert/strict'
import { unlabelledMatchRowsReason } from '../src/utils/officialPyqLocalQuality.js'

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

console.log('test-match-rows-labels: all checks passed')
