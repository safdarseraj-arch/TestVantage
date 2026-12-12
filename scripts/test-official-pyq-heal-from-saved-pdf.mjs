/**
 * Gap-only merge from a saved-PDF Mathpix re-read (never invents stems).
 * Also covers safe auto-run guards (fingerprint / no gaps / not pending).
 */
import assert from 'node:assert/strict'
import {
  fillOfficialPyqGapsFromIncoming,
  listOfficialPyqSavedPdfHealGaps,
  officialPyqSavedPdfHealFingerprint,
  shouldAttemptOfficialPyqSavedPdfAutoHeal,
} from '../src/utils/officialPyqHealFromSavedPdf.js'

function test(name, fn) {
  try {
    fn()
    console.log(`ok - ${name}`)
  } catch (err) {
    console.error(`FAIL - ${name}`)
    throw err
  }
}

test('fills empty / placeholder slots only', () => {
  const existing = [
    { id: 'a', pyqSlot: 1, text: 'Good Physics stem', options: ['A', 'B', 'C', 'D'] },
    { id: 'b', pyqSlot: 2, placeholder: true, text: '' },
    { id: 'c', pyqSlot: 3, text: '', placeholder: true },
  ]
  const incoming = [
    { pyqSlot: 1, text: 'Different stem that must NOT replace the good one' },
    { pyqSlot: 2, text: 'Recovered Physics Q2', options: ['A', 'B', 'C', 'D'] },
    { pyqSlot: 3, text: '' }, // empty — never invent
  ]
  const { questions, stemsFilled, figuresFilled } = fillOfficialPyqGapsFromIncoming(existing, incoming)
  assert.equal(stemsFilled, 1)
  assert.equal(figuresFilled, 0)
  assert.equal(questions[0].text, 'Good Physics stem')
  assert.equal(questions[1].text, 'Recovered Physics Q2')
  assert.equal(questions[1].placeholder, false)
  assert.ok(isEmpty(questions[2]), 'slot 3 stays empty when Mathpix still has nothing')
})

test('injects figures into a stem that mentions a figure but has none', () => {
  const existing = [
    {
      id: 'f',
      pyqSlot: 7,
      text: 'As shown in the figure, a block slides.',
      options: ['A', 'B', 'C', 'D'],
    },
  ]
  const incoming = [
    {
      pyqSlot: 7,
      text: 'As shown in the figure\n\\includegraphics{/api/official-pyq/original/crops/x.png}',
      options: ['A', 'B', 'C', 'D'],
    },
  ]
  const { questions, stemsFilled, figuresFilled } = fillOfficialPyqGapsFromIncoming(existing, incoming)
  assert.equal(stemsFilled, 0)
  assert.equal(figuresFilled, 1)
  assert.match(questions[0].text, /includegraphics/)
  assert.match(questions[0].text, /As shown in the figure/)
})

test('does not invent a figure when the incoming card has none', () => {
  const existing = [{ id: 'g', pyqSlot: 9, text: 'See the figure below.', options: ['A'] }]
  const incoming = [{ pyqSlot: 9, text: 'See the figure below.', options: ['A'] }]
  const { questions, figuresFilled } = fillOfficialPyqGapsFromIncoming(existing, incoming)
  assert.equal(figuresFilled, 0)
  assert.equal(questions[0].text, 'See the figure below.')
})

test('duplicate slot keeps filled stem and fills the empty hole from OCR', () => {
  const existing = [
    { id: 'ph', pyqSlot: 35, placeholder: true, text: '', printedNumber: 35 },
    {
      id: 'thermo',
      pyqSlot: 35,
      printedNumber: 17,
      text: 'List I describes thermodynamic processes in four different systems.',
      options: ['A', 'B', 'C', 'D'],
    },
  ]
  const incoming = [
    {
      pyqSlot: 35,
      printedNumber: 17,
      text: 'List I describes thermodynamic processes in four different systems.',
      options: ['A', 'B', 'C', 'D'],
    },
    {
      pyqSlot: 53,
      printedNumber: 17,
      text: 'LIST-I contains metal species and LIST-II contains their properties.',
      options: ['A', 'B', 'C', 'D'],
    },
  ]
  const { questions, stemsFilled } = fillOfficialPyqGapsFromIncoming(existing, incoming)
  const filled = questions.filter((q) => String(q?.text ?? '').trim())
  assert.ok(filled.length >= 2, 'must not drop the thermodynamic stem')
  const q35 = questions.find((q) => Number(q.pyqSlot) === 35)
  assert.ok(String(q35?.text ?? '').includes('thermodynamic'))
  assert.equal(Boolean(q35?.placeholder), false)
  assert.ok(stemsFilled >= 1)
})

test('lists empty stems and figure-mention gaps; skips filled cards', () => {
  const questions = [
    { id: 'a', pyqSlot: 1, text: 'Solid filled stem', options: ['A'] },
    { id: 'b', pyqSlot: 2, placeholder: true, text: '' },
    { id: 'c', pyqSlot: 3, text: 'As shown in the figure, a rod rotates.', options: ['A'] },
    {
      id: 'd',
      pyqSlot: 4,
      text: 'As shown in the figure\n\\includegraphics{crop.png}',
      options: ['A'],
    },
    { id: 'e', pyqSlot: 5, text: 'Consider the following reaction scheme.', options: ['A'] },
  ]
  const gaps = listOfficialPyqSavedPdfHealGaps(questions)
  assert.deepEqual(
    gaps.map((g) => `${g.kind}:${g.slot}`),
    ['empty_stem:2', 'missing_figure:3', 'missing_figure:5'],
  )
  const fp = officialPyqSavedPdfHealFingerprint(questions)
  assert.equal(fp, 'empty_stem:2|missing_figure:3|missing_figure:5')
})

test('auto-heal guards: no gaps / not pending / same fingerprint', () => {
  const withGaps = {
    id: 'p1',
    status: 'pending_review',
    questions: [
      { id: 'a', pyqSlot: 1, text: 'Good', options: ['A'] },
      { id: 'b', pyqSlot: 2, placeholder: true, text: '' },
    ],
  }
  assert.equal(shouldAttemptOfficialPyqSavedPdfAutoHeal(withGaps), true)

  const full = {
    id: 'p2',
    status: 'pending_review',
    questions: [{ id: 'a', pyqSlot: 1, text: 'Good stem', options: ['A'] }],
  }
  assert.equal(shouldAttemptOfficialPyqSavedPdfAutoHeal(full), false, 'skip when no gaps')

  const published = { ...withGaps, id: 'p3', status: 'published' }
  assert.equal(shouldAttemptOfficialPyqSavedPdfAutoHeal(published), false, 'skip published')

  const approved = { ...withGaps, id: 'p4', status: 'approved' }
  assert.equal(shouldAttemptOfficialPyqSavedPdfAutoHeal(approved), false, 'auto only for pending')

  const fp = officialPyqSavedPdfHealFingerprint(withGaps.questions)
  const alreadyTried = {
    ...withGaps,
    id: 'p5',
    savedPdfGapHeal: { fingerprint: fp, attemptedAt: '2026-01-01T00:00:00.000Z' },
  }
  assert.equal(
    shouldAttemptOfficialPyqSavedPdfAutoHeal(alreadyTried),
    false,
    'skip same leftover gaps after a finished attempt',
  )

  const newHole = {
    ...alreadyTried,
    id: 'p6',
    questions: [
      ...withGaps.questions,
      { id: 'c', pyqSlot: 9, text: 'See the figure below.', options: ['A'] },
    ],
  }
  assert.equal(
    shouldAttemptOfficialPyqSavedPdfAutoHeal(newHole),
    true,
    'a new figure gap changes the fingerprint and may run again',
  )

  // Manual force still allowed when gaps exist (button path).
  assert.equal(shouldAttemptOfficialPyqSavedPdfAutoHeal(alreadyTried, { force: true }), true)
})

test('gap fill never replaces a filled Q9/Q10-style stem', () => {
  const existing = [
    {
      id: 'q9',
      pyqSlot: 9,
      text: 'Then the value of $r$ is ______.',
      options: ['A', 'B', 'C', 'D'],
    },
    {
      id: 'q10',
      pyqSlot: 10,
      text: 'A particle moves in a circle of radius $R$.',
      options: ['A', 'B', 'C', 'D'],
    },
  ]
  const incoming = [
    { pyqSlot: 9, text: 'WRONG stem for Q9 that must not wipe identity', options: ['A', 'B', 'C', 'D'] },
    { pyqSlot: 10, text: 'WRONG stem for Q10 that must not wipe identity', options: ['A', 'B', 'C', 'D'] },
  ]
  const { questions, stemsFilled, figuresFilled } = fillOfficialPyqGapsFromIncoming(existing, incoming)
  assert.equal(stemsFilled, 0)
  assert.equal(figuresFilled, 0)
  assert.equal(questions.find((q) => q.pyqSlot === 9)?.text, 'Then the value of $r$ is ______.')
  assert.equal(questions.find((q) => q.pyqSlot === 10)?.text, 'A particle moves in a circle of radius $R$.')
})

function isEmpty(q) {
  return !String(q?.text ?? '').trim()
}

console.log('test-official-pyq-heal-from-saved-pdf: all ok')
