/**
 * Auto reaction-scheme crop: stem placement + need detection (no network).
 * Run: node scripts/test-official-pyq-auto-scheme-crop.mjs
 */
import assert from 'node:assert/strict'
import {
  cardNeedsReactionSchemeCrop,
  placeReactionSchemeCropOnStem,
  stemHasExplodedSchemeLines,
  stemHasGoodOriginalSchemeCrop,
  stemHasOrphanReactionIii,
  stemMentionsReactionScheme,
} from '../src/utils/officialPyqAutoSchemeCrop.js'

const CROP =
  '/api/official-pyq/original/crops/opyq-demo-p29-abc.png?page=29&x0=0.10&y0=0.11&x1=0.90&y1=0.22'

const lead =
  'Consider the following reaction scheme and choose the correct option(s) for the major products Q, R and S.'

const orphanIii = [
  lead,
  '$$\\text { Styrene } \\xrightarrow[\\text { (ii) } \\mathrm{NaOH}]{\\text { (i) } \\mathrm{B}_{2} \\mathrm{H}_{6}} P \\xrightarrow[\\text { (ii) } \\mathrm{Cl}_{2}]{\\text { (i) } \\mathrm{CrO}_{3}} Q$$',
  '(iii) $\\mathrm{H}_{2} \\mathrm{O}$',
].join('\n')

const exploded = [
  lead,
  '$$\\text{Styrene} \\xrightarrow{(i)} P \\xrightarrow{(i)} Q$$',
  '$$\\mathbf{P} \\xrightarrow{(i)} \\mathbf{R}$$',
  '$$\\mathbf{R} \\xrightarrow{(i)} \\mathbf{S}$$',
].join('\n')

assert.equal(stemMentionsReactionScheme(lead), true)
assert.equal(stemHasOrphanReactionIii(orphanIii), true)
assert.equal(stemHasExplodedSchemeLines(exploded), true)
assert.equal(stemHasGoodOriginalSchemeCrop(`${lead}\n\\includegraphics{${CROP}}`), true)

assert.equal(
  cardNeedsReactionSchemeCrop({ text: lead, options: ['A', 'B', 'C', 'D'] }),
  true,
  'scheme cue with no figure needs a crop',
)
assert.equal(
  cardNeedsReactionSchemeCrop({ text: orphanIii, options: ['A'] }),
  true,
  'orphan (iii) needs a crop',
)
assert.equal(
  cardNeedsReactionSchemeCrop({ text: exploded, options: ['A'] }),
  true,
  'exploded multi-line scheme needs a crop',
)
assert.equal(
  cardNeedsReactionSchemeCrop({
    text: `${lead}\n\\includegraphics{${CROP}}`,
    options: ['A'],
  }),
  false,
  'good original crop is not replaced',
)
assert.equal(
  cardNeedsReactionSchemeCrop({
    text: 'The structure of X is <smiles>CCO</smiles>',
    options: ['A', 'B'],
  }),
  true,
  'stem SMILES without a page crop needs printed pixels',
)
assert.equal(
  cardNeedsReactionSchemeCrop({
    text: `The structure of X is\n\\includegraphics{${CROP}}`,
    options: ['A'],
  }),
  false,
  'page crop already replaces stem structure',
)

const placed = placeReactionSchemeCropOnStem(orphanIii, CROP)
assert.match(placed, /Consider the following reaction scheme/)
assert.match(placed, /\\includegraphics\{\/api\/official-pyq\/original\/crops\//)
assert.equal(/\\xrightarrow/.test(placed), false, 'broken LaTeX scheme body is dropped')
assert.equal(/\(\s*iii\s*\)/.test(placed), false, 'orphan (iii) line is not kept beside the crop')

const kept = placeReactionSchemeCropOnStem(`${lead}\n\\includegraphics{${CROP}}`, CROP + '&x=1')
assert.equal(kept, `${lead}\n\\includegraphics{${CROP}}`, 'existing good crop is not overwritten')

const physics = placeReactionSchemeCropOnStem('A block slides on a frictionless track.', CROP)
assert.match(physics, /includegraphics/, 'placement still works when lead has no scheme cue')

console.log('ok - auto scheme crop stem helpers')
