/**
 * Regression (JEE Advanced 2024 P1 Q51): List-II pictures cut from the original PDF page
 * (/api/official-pyq/original/crops/...) are not in the Mathpix OCR, so the heal pass used to
 * strip them as "foreign" and the card lost List-II (4) and (5) on every Approve.
 * Mathpix pictures that really are foreign to List-II are still removed.
 */
import assert from 'node:assert/strict'
import { healUploadQuestionCard } from '../src/utils/extendTruncatedStem.js'

const CROP_4 = '/api/official-pyq/original/crops/opyq-test-p39-aaaa.png?page=39&x0=0.6071&y0=0.3540&x1=0.7323&y1=0.4690'
const CROP_5 = '/api/official-pyq/original/crops/opyq-test-p39-bbbb.png?page=39&x0=0.5998&y0=0.4710&x1=0.7795&y1=0.5840'
const MATHPIX_1 = 'https://cdn.mathpix.com/cropped/test-39.jpg?height=254&width=363&top_left_y=711&top_left_x=1241'

const stem = [
  'List-I contains various reaction sequence and List-II contains different phenolic compounds. Match each entry in List-I with the appropriate entry in List-II and choose the correct option.',
  '',
  'List-I',
  '(P) Reaction A',
  '(Q) Reaction B',
  '',
  'List-II',
  `(1) \\includegraphics{${MATHPIX_1}}`,
  `(4) \\includegraphics{${CROP_4}}`,
  `(5) \\includegraphics{${CROP_5}}`,
].join('\n')

const card = {
  id: 'crop-keep-test',
  printedNumber: 51,
  questionNumber: 51,
  subject: 'chemistry',
  questionType: 'matrix_match',
  text: stem,
  options: ['(A) (P) → (2), (Q) → (3)', '(B) (P) → (4), (Q) → (5)', '(C) (P) → (1), (Q) → (2)', '(D) (P) → (3), (Q) → (1)'],
}

// The scan (OCR) only holds the Mathpix URLs, never the crops cut from the PDF page.
const scan = `Q.51 ${stem.replace(/\\includegraphics\{\/api[^}]*\}/g, '')} ${MATHPIX_1}`

const healed = healUploadQuestionCard(card, scan)
assert.ok(healed.text.includes(CROP_4), 'List-II (4) crop from the original PDF page must survive healing')
assert.ok(healed.text.includes(CROP_5), 'List-II (5) crop from the original PDF page must survive healing')

// A Mathpix picture that is not on this card's page is still treated as foreign and removed.
const FOREIGN = 'https://cdn.mathpix.com/cropped/other-page-99.jpg?height=10&width=10&top_left_y=1&top_left_x=1'
const withForeign = { ...card, text: `${stem}\n\\includegraphics{${FOREIGN}}` }
const healed2 = healUploadQuestionCard(withForeign, scan)
assert.ok(healed2.text.includes(CROP_4) && healed2.text.includes(CROP_5), 'crops kept while cleaning foreign pictures')

console.log('ok - List-II crops cut from the original PDF page survive the heal pass (2024 P1 Q51)')
