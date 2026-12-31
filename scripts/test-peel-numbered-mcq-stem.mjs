/**
 * JEE Main (1)–(4) choices glued into the stem must peel when A–D boxes already hold them.
 */
import assert from 'node:assert/strict'
import { findOptionsBlockStart } from '../src/utils/mcqOptionMarkers.js'
import { peelGluedMcqOptions } from '../src/utils/peelGluedMcqOptions.js'
import { stripLeakedOptionsFromStem } from '../src/utils/stripLeakedOptionsFromStem.js'
import { sanitizeStemForDisplay } from '../src/utils/sanitizeStemForDisplay.js'
import { matchQuestionMissingListI } from '../src/utils/extendTruncatedStem.js'

const stem =
  'A wire of length 10cm and radius $\\sqrt{7} \\times 10^{-4} \\mathrm{~m}$ is connected across the right gap of a meter bridge. When a resistance of $4.5 \\Omega$ is connected on the left gap by using a resistance box, the balance length is found to be at 60cm from the left end. If the resistivity of the wire is $R \\times 10^{-7} \\Omega \\mathrm{~m}$, then value of R is :\n(1) 35\n(2) 63\n(3) 66\n(4) 70'
const options = ['35', '63', '66', '70']

assert.ok(findOptionsBlockStart(stem) > 24, 'finds numbered (1)–(4) block')

const peeled = peelGluedMcqOptions(stem, options)
assert.doesNotMatch(peeled.text, /\(1\)\s*35/)
assert.match(peeled.text, /then value of R is\s*:/i)
assert.deepEqual(peeled.options.slice(0, 4), options)

const stripped = stripLeakedOptionsFromStem(stem, options)
assert.doesNotMatch(stripped, /\(1\)\s*35/)

const shown = sanitizeStemForDisplay(stem, options)
assert.doesNotMatch(String(shown), /\(1\)\s*35/)

assert.equal(
  matchQuestionMissingListI({ text: stem, options, questionType: 'single_correct' }),
  false,
)

// Real List-II must not be treated as SCQ option start.
const listTwo = 'List-II\n(1) $3C_0$\n(2) $C_0/2$\n(3) $C_0/3$\n(4) $2C_0$'
assert.equal(findOptionsBlockStart(listTwo), -1, 'List-II (1)–(4) is not an SCQ block')

// Derivative arguments (1)(2)(3) are not a glued choice block (21 Jan 2026 S2 Q3).
const primeStem =
  'Let $\\mathrm{f}(\\mathrm{x})=\\mathrm{x}^{3}+\\mathrm{x}^{2} f^{\\prime}(1)+2 \\mathrm{x} f^{\\prime \\prime}(2)+f^{\\prime \\prime \\prime}(3)$, $\\mathrm{x} \\in R$. Then the value of $f^{\\prime}(5)$ is :'
const primeOpts = ['$\\frac{62}{5}$', '$\\frac{657}{5}$', '$\\frac{2}{5}$', '$\\frac{117}{5}$']
assert.equal(findOptionsBlockStart(primeStem), -1, 'prime arguments are not options')
assert.equal(peelGluedMcqOptions(primeStem, primeOpts).text, primeStem)
assert.match(sanitizeStemForDisplay(primeStem, primeOpts), /f\^\{\\prime\}\(5\)/)

// Statement rows stay when the stored choices are the order, not the statements (S2 Q51, Q65).
const spectral =
  'Consider the following spectral lines for atomic hydrogen:\n(A) First line of Paschen series\n(B) Second line of Balmer series\n(C) Third line of Paschen series\n(D) Fourth line of Bracket sereis\nThe correct arrangement of the above lines in ascending order of energy is:'
const spectralOpts = ['D $<$ C $<$ A $<$ B', '$A<B<C<D$', '$C<$ D $<B<A$', 'D $<$ A $<$ C $<$ B']
assert.match(sanitizeStemForDisplay(spectral, spectralOpts), /First line of Paschen series/)
assert.match(peelGluedMcqOptions(spectral, spectralOpts).text, /Fourth line of Bracket/)

const compounds =
  'Given below are four compounds:\n(a) n-propyl choride\n(b) iso-propyl chloride\n(c) sec-butyl chloride\n(d) neo-pentyl chloride\nPercentage of carbon in the one which exhibits optical isomerism is:'
assert.match(sanitizeStemForDisplay(compounds, ['52', '56', '46', '40']), /neo-pentyl chloride/)

console.log('test-peel-numbered-mcq-stem: ok')
