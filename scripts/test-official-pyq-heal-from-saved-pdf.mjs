/**
 * Gap-only merge from a saved-PDF Mathpix re-read (never invents stems).
 */
import assert from 'node:assert/strict'
import { fillOfficialPyqGapsFromIncoming } from '../src/utils/officialPyqHealFromSavedPdf.js'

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

function isEmpty(q) {
  return !String(q?.text ?? '').trim()
}

console.log('test-official-pyq-heal-from-saved-pdf: all ok')
