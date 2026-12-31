/**
 * Generic MCQ option-block detection — "is (A)" must not be treated as f(A).
 * Run via: node scripts/test-mcq-option-markers.mjs  (also in test:regression)
 */
import assert from 'node:assert/strict'
import {
  findOptionsBlockStart,
  isFunctionStyleParen,
  normalizeOptionMarkersInText,
} from '../src/utils/mcqOptionMarkers.js'
import { parseQuestionText } from '../src/utils/parseQuestionText.js'
import { processMcqUploadExtract, tryRecoverSingleUploadParse } from '../src/utils/uploadPipeline.js'
import { runAiUploadAssist } from '../src/utils/aiUploadAssist.js'
import { countRealMcqOptions } from '../src/utils/stemDiagramDetect.js'

// f(A) / P(A) glued — function style
assert.equal(isFunctionStyleParen('f(A)', 1), true, 'f(A) is function-style')
assert.equal(isFunctionStyleParen('P(A)', 1), true, 'P(A) is function-style')
assert.equal(isFunctionStyleParen('g(2)', 1), true, 'g(2) is function-style')

// English "is (A)" — MUST be an MCQ label (regression: previously false-positived)
const isA = 'Then g(2) is (A) (e^2+e^{-2})/2 (B) e^2 (C) (e^2-e^{-2})/2 (D) e^{-2}'
const aIdx = isA.indexOf('(A)')
assert.ok(aIdx > 0)
assert.equal(isFunctionStyleParen(isA, aIdx), false, 'is (A) is NOT function-style')
assert.ok(findOptionsBlockStart(isA) >= 0, 'finds option block after "is (A)"')

const parsed = parseQuestionText(isA)
assert.equal(parsed.optionsFound, 4, 'parseQuestionText gets 4 nested-paren options')
assert.match(parsed.options[0] ?? '', /e\^2|e\^\{2\}/)
assert.match(parsed.options[1] ?? '', /e\^2|e\^\{2\}/)

const pipe = processMcqUploadExtract(isA)
assert.equal(pipe.found, 4, 'upload pipeline finds 4 options')

const recover = tryRecoverSingleUploadParse(isA, { minFound: 0 })
assert.ok(recover && recover.found >= 4, 'recover finds 4 options')

const assist = runAiUploadAssist(isA)
assert.equal(countRealMcqOptions(assist.stem, assist.options), 4, 'AI assist keeps 4 options')
assert.equal(assist.detectedType, 'single_correct')

// Interval options with half-open brackets
const intervals = `Find the domain
(A) [0,1)
(B) (1,2]
(C) [2,3)
(D) (3,4]`
assert.equal(parseQuestionText(intervals).optionsFound, 4, 'interval options')
assert.equal(processMcqUploadExtract(intervals).found, 4)

// Marker normalize forces "is (A)" onto new line before options
const marked = normalizeOptionMarkersInText('value is (A) 1 (B) 2 (C) 3 (D) 4')
assert.ok(findOptionsBlockStart(marked) >= 0, 'marked text finds option block')
assert.equal(parseQuestionText(marked).optionsFound, 4, 'marked "is (A)" parses 4')

// JEE Main choices stay in printed order. "(4)" is the fourth choice, not a misread "(A)".
const mainChoices = 'then |x + y + z| is equal to :\n(1) 3\n(2) 3/2\n(3) 1\n(4) 2'
const mainNorm = normalizeOptionMarkersInText(mainChoices)
assert.match(mainNorm, /\(A\)\s*3/)
assert.match(mainNorm, /\(D\)\s*2/)
assert.doesNotMatch(mainNorm, /\(A\)\s*2/)
const mainParsed = parseQuestionText(mainChoices)
assert.deepEqual(mainParsed.options, ['3', '$\\frac{3}{2}$', '1', '2'])

// OCR that misread (A) as (4) and has no (1)(2)(3) still becomes (A).
const misreadA = normalizeOptionMarkersInText(
  'Which is true?\n(4) first claim\n(8) second claim\n(C) third claim\n(D) fourth claim',
)
assert.match(misreadA, /\(A\)\s*first claim/)

// f^{\prime}(1) is a derivative argument, not a JEE Main choice label (21 Jan 2026 S2 Q3).
const primeCall = "Let $f(x)=x^{3}+x^{2} f^{\\prime}(1)+2 x f^{\\prime \\prime}(2)+f^{\\prime \\prime \\prime}(3)$"
const primeAt = primeCall.indexOf('(1)')
assert.equal(isFunctionStyleParen(primeCall, primeAt), true, "f^{\\prime}(1) is function-style")
assert.equal(isFunctionStyleParen("f'(1)", 2), true, "f'(1) is function-style")
assert.equal(findOptionsBlockStart(`${primeCall}. Then $f^{\\prime}(5)$ is :`), -1, 'derivative arguments are not an option block')
assert.match(
  normalizeOptionMarkersInText(`${primeCall}. Then the value is :`),
  /\(1\)/,
  'derivative (1) stays a number, not choice (A)',
)

console.log('test-mcq-option-markers: ok')
