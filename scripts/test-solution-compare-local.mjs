import assert from 'node:assert/strict'
import { compareSolutionTexts } from '../src/utils/solutionCompareLocal.js'

assert.equal(compareSolutionTexts('', '').verdict, 'missing')
assert.equal(compareSolutionTexts('', 'Sol. n=2').verdict, 'missing')
assert.equal(compareSolutionTexts('Hence $n=2$.', '').verdict, 'missing')

const match = compareSolutionTexts('Hence n = 2.', 'Hence $n=2$.')
assert.equal(match.verdict, 'matches', 'same meaning after squash')

const differ = compareSolutionTexts('Hence n = 2.', 'Hence n = 5 and the height is 20 m.')
assert.equal(differ.verdict, 'differs')

console.log('test-solution-compare-local: ok')
