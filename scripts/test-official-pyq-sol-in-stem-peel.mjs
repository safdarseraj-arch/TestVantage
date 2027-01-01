/**
 * 2023 P1 Q13-style leak: fill-blank stem ending "…value of 2b is" must not keep
 * worked Sol. prose ("General term of…") after heal / clean / quality peel.
 */
import assert from 'node:assert/strict'
import {
  cutPrintedSolutionTail,
  peelMatchingSolutionProseFromStem,
  peelPrintedAnswerFromStem,
} from '../src/utils/answerProvenance.js'
import {
  extendOfficialPyqHealCard,
  extendStemFromSource,
  stemLooksCutOff,
} from '../src/utils/extendTruncatedStem.js'
import { cleanMathpixCardText } from '../src/utils/mathpixCleanPipeline.js'
import { stripVisibleItemizeCommands } from '../src/utils/mathpixQuestionSplit.js'

const ask =
  'Let a and b be two nonzero real numbers. If the coefficient of $\\mathrm{x}^{5}$ in the expansion of $\\left(\\mathrm{ax}^{2}+\\frac{70}{27 \\mathrm{bx}}\\right)^{4}$ is equal to the coefficient of $\\mathrm{x}^{-5}$ in the expansion of $\\left(\\mathrm{ax}-\\frac{1}{\\mathrm{bx}^{2}}\\right)^{7}$, then the value of 2b is'

const solBody = [
  'General term of $\\left(\\mathrm{ax}^{2}+\\frac{70}{27 \\mathrm{bx}}\\right)^{4}$ is ${ }^{4} \\mathrm{C}_{\\mathrm{r}}\\left(\\mathrm{ax}^{2}\\right)^{4-\\mathrm{r}}$',
  'for coefficient of $\\mathrm{x}^{5}$ we put $8-3 \\mathrm{r}=5 \\Rightarrow \\mathrm{r}=1$',
  '∴ coeff. of $\\mathrm{x}^{5}$ is ${ }^{4} \\mathrm{C}_{1}$',
  'General term of $\\left(\\mathrm{ax}-\\frac{1}{\\mathrm{bx}^{2}}\\right)^{7}$ is working',
  '$$\\Rightarrow 2 \\mathrm{~b}=3$$',
].join('\n')

const source = [
  `\\item[] *Q.13. ${ask}`,
  '\\item[] Sol. 3',
  solBody,
  '\\end{itemize}',
  '\\item[] *Q.14. Next question Let x be a real number.',
].join('\n')

assert.equal(
  stemLooksCutOff(ask),
  false,
  'fill-blank "then the value of 2b is" is a finished ask, not cut off',
)

const extended = extendStemFromSource(ask, source)
assert.equal(/General term/i.test(extended), false, 'extend must stop before \\item[] Sol.')
assert.match(extended, /value of 2b is\s*$/i)

const withItemSol = `${ask}\n\\item[] Sol. 3\n${solBody}`
const peeledClean = peelPrintedAnswerFromStem(stripVisibleItemizeCommands(withItemSol))
assert.equal(/General term/i.test(peeledClean), false, 'clean peel must not orphan Sol. prose')
assert.match(peeledClean, /value of 2b is\s*$/i)

const orphaned = `${ask}\n${solBody}`
const overlap = peelMatchingSolutionProseFromStem(orphaned, solBody)
assert.ok(overlap, 'overlap peel finds glued General term')
assert.equal(/General term/i.test(overlap), false)
assert.match(overlap, /value of 2b is\s*$/i)

const healed = extendOfficialPyqHealCard(
  {
    printedNumber: 13,
    text: ask,
    solution: solBody,
    solutionSource: 'from_paper',
    correctInteger: 3,
    options: [],
  },
  source,
)
assert.equal(/General term/i.test(healed.text), false, 'heal card keeps Sol. out of stem')
assert.match(String(healed.text), /value of 2b is\s*$/i)

const cleanedMarked = cleanMathpixCardText(stripVisibleItemizeCommands(withItemSol))
assert.equal(/General term/i.test(cleanedMarked), false, 'cleanMathpix peels Sol. + working')
assert.match(cleanedMarked, /value of 2b is\s*$/i)

const cut = cutPrintedSolutionTail(withItemSol)
assert.ok(cut?.head)
assert.equal(/General term/i.test(cut.head), false)

// Live 2023 P1 drift: stem uses bare C_r, solution uses \\mathrm{C}_{\\mathrm{r}}.
const liveStem = [
  ask,
  'General term of $\\left(\\mathrm{ax}^{2}+\\frac{70}{27 \\mathrm{bx}}\\right)^{4}$ is ${ }^{4} C_{\\mathrm{r}}\\left(\\mathrm{ax}^{2}\\right)^{4-\\mathrm{r}}$',
  'for coefficient of $\\mathrm{x}^{5}$ we put $8-3 \\mathrm{r}=5$',
].join('\n')
const liveSol = [
  'General term of $\\left(\\mathrm{ax}^{2}+\\frac{70}{27 \\mathrm{bx}}\\right)^{4}$ is ${ }^{4} \\mathrm{C}_{\\mathrm{r}}\\left(\\mathrm{ax}^{2}\\right)^{4-\\mathrm{r}}$',
  'for coefficient of $\\mathrm{x}^{5}$ we put $8-3 \\mathrm{r}=5$',
  '$$\\Rightarrow 2 \\mathrm{~b}=3$$',
].join('\n')
const livePeel = peelMatchingSolutionProseFromStem(liveStem, liveSol)
assert.ok(livePeel, 'overlap peel tolerates mathrm vs bare C drift')
assert.equal(/General term/i.test(livePeel), false)
assert.match(livePeel, /value of 2b is\s*$/i)

const ansInWorking = cleanMathpixCardText(
  '$$\\begin{aligned}\n& \\text { Ans. }=\\frac{10}{3 \\sqrt{38}}\n\\end{aligned}$$',
)
assert.match(ansInWorking, /Ans\./, 'working line \\text { Ans. } is not peeled as a printed key')
assert.match(ansInWorking, /\\frac\{10\}/, 'the fraction after \\text { Ans. } stays')
assert.equal(
  /Ans\./.test(peelPrintedAnswerFromStem('The value of x is\nAns. 4')),
  false,
  'a real printed Ans. line is still removed',
)

console.log('ok — sol-in-stem peel (2023 P1 Q13 case)')
