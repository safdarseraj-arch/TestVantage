/**
 * Standing quality laws for EVERY TestVantages upload — Question Bank Convert,
 * Official PYQ, Word/PDF/JSON/CSV, Mathpix split. Not a per-paper or PYQ-only patch.
 *
 * 1. Never show raw TeX as code (item, itemize, aligned leftovers, bare log/frac).
 * 2. Match-the-column needs both lists; restore List-I from OCR; block publish/approve if still missing.
 * 3. Never drop Mathpix figures (includegraphics / cdn.mathpix.com).
 * 4. Match lists two-column; options A-D unglued; aligned math is a display block.
 * 5. Incomplete-math = unclosed braces / cut OCR only — never a closed frac{5}{4}.
 * 6. Drop instruction-tail extra cards; never drop a real question.
 * 7. Never split one question into two; never merge two questions into one.
 *
 * Call applyUploadQualityGuards(questions, sourceOcr) after any parse that builds cards.
 * persistQuestionForBank uses healUploadQuestionCard (no drop) so a 1550-question bank is not trimmed.
 */
import { repairInstituteCardOptions } from './instituteSolutionsMatch.js'
import { officialPyqCardIsMachineEdited } from './officialPyqPendingStore.js'
import {
  applyUploadQualityGuards as applyBaseGuards,
  applyOfficialPyqQualityGuards as applyOfficialBase,
  lightRepairOfficialPyqQuestions as lightRepairBase,
  healUploadQuestionCard as healBaseCard,
  healCardSolutionFigures,
  matchQuestionMissingListI,
  ocrQuestionBodyForCard,
  restoreReactionSchemeBodyFromSource,
} from './extendTruncatedStem.js'
import { unwrapReactionStepTables } from './latexTabularDisplay.js'
import { enrichMatchListsFromOcr, looksLikeTruncatedMainMatchList } from './restoreMatchListsOcr.js'
import { isMatrixGridCard } from './matrixGridPyq.js'
import { normalizeNumberedStemSmiles, repairScanStructureCodes } from './smilesDisplay.js'
import { restoreStructureLabels } from './structureLabels.js'
import {
  missingBracketedGivenLine,
  restoreMissingGivenLine,
  restoreDisplayCloseBeforeInline,
  restoreScanMathBreaks,
  restoreGluedMatchOptionSpacing,
  restoreClosedOptionFraction,
  gluedMatchLettersRemain,
} from './mathpixCleanPipeline.js'
import { labelNumberedQuestions } from './numberedQuestionMarkers.js'
import { restoreAssertionStatementsFromSource } from './assertionCombinationMcq.js'
import { repairStatementThenMcqCard } from './statementThenMcq.js'
import {
  preferOcrSmilesOverBadOptionCrops,
  preferOcrSmilesOverBadStemCrops,
  restoreRankingOptionsFromSource,
} from './restorePyqOptionFiguresFromOcr.js'
import { cleanInstituteSolutionBody, healInstituteSolutionMath } from './instituteSolutionsParse.js'
import { wrapBareLatexRuns } from './wrapBareLatexRuns.js'
import { mathDrawFailure } from './mathDrawCheck.js'
import { visibleLatexSourceHits } from './visibleLatexSource.js'
import { stripTrailingPyqSectionHeader } from './bulkExtractClean.js'
import { restoreLabelledFigureOptions } from './labelledFigureOptions.js'
import { closeListRowMath } from './parseMatchingListDisplay.js'

/** Close leftover aligned / nested-$ Sol. so Quality does not re-flag after heal. */
function healSolutionMathSource(text) {
  const raw = String(text ?? '')
  if (!raw.trim()) return raw
  if (!mathDrawFailure(raw) && visibleLatexSourceHits(raw).length === 0) return raw
  try {
    const healed = healInstituteSolutionMath(wrapBareLatexRuns(healInstituteSolutionMath(raw)))
    if (mathDrawFailure(healed) && !mathDrawFailure(raw)) return raw
    return healed
  } catch {
    try {
      return wrapBareLatexRuns(raw)
    } catch {
      return raw
    }
  }
}

export { matchQuestionMissingListI }

/** A scan numbered "12." reads as "Q. 12", so a card's scan window stops at the next question. */
function scanOf(source) {
  return typeof source === 'string' ? labelNumberedQuestions(source) : source
}

/** This question's scan slice. Falls back to a literal sentence the scan still has. */
export function questionScanWindow(stem, rawSource) {
  const source = scanOf(rawSource)
  const src = String(source ?? '')
  const direct = ocrQuestionBodyForCard(stem, source)
  const stemText = String(stem ?? '')
  if (direct && (!/\\mathbb/.test(stemText) || /\\mathbb/.test(direct))) return direct
  const parts = stemText.split(/\\[a-zA-Z]+|\$+/)
  let bestAt = -1
  let bestLen = 0
  for (const part of parts) {
    const bit = part.replace(/\s+/g, ' ').trim()
    if (bit.length < 24) continue
    const needle = bit.slice(0, 48)
    const at = src.toLowerCase().indexOf(needle.toLowerCase())
    if (at >= 0 && needle.length > bestLen) {
      bestAt = at
      bestLen = needle.length
    }
  }
  if (bestAt >= 0) {
    const slice = src.slice(Math.max(0, bestAt - 700), bestAt + 1800)
    const cut = slice.search(
      /\n\s*(?:(?:\\item\s*\[\s*(?:Q\.?\s*)?\d|\\item\s*\[\s*\d{1,3}\s*\.?\s*\])|(?:\\item\s*\[\s*Q\.?\s*\]\s*\$?\s*\d)|Q\.\s*\d+|(?:\\item\s*\[\s*\]\s*)?\*?\s*\d{1,3}\s*\.)/,
    )
    return cut > 80 ? slice.slice(0, cut) : slice
  }
  const head = stemText.split('$')[0].replace(/\s+/g, ' ').trim()
  if (head.length < 20) return direct || ''
  const at = src.toLowerCase().indexOf(head.toLowerCase())
  if (at < 0) return direct || ''
  const slice = src.slice(at, at + 2400)
  const cut = slice.search(
    /\n\s*(?:(?:\\item\s*\[\s*(?:Q\.?\s*)?\d|\\item\s*\[\s*\d{1,3}\s*\.?\s*\])|(?:\\item\s*\[\s*Q\.?\s*\]\s*\$?\s*\d)|Q\.\s*\d+|(?:\\item\s*\[\s*\]\s*)?\*?\s*\d{1,3}\s*\.)/,
  )
  return cut > 80 ? slice.slice(0, cut) : slice
}

/** Option rows sit after List-II. The stem window often stops before them. */
function optionRowsWindow(stem, rawSource) {
  const source = scanOf(rawSource)
  const src = String(source ?? '')
  const stemWindow = questionScanWindow(stem, source)
  const plain = String(stem ?? '')
    .replace(/\$\$[\s\S]*?\$\$/g, ' ')
    .replace(/\$[^$]*\$/g, ' ')
    .replace(/\\[a-zA-Z]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  let at = -1
  for (let i = 0; i < plain.length - 24 && at < 0; i += 12) {
    const chunk = plain.slice(i, i + 32)
    at = src.toLowerCase().indexOf(chunk.toLowerCase())
  }
  if (at < 0 && stemWindow) {
    const bit = stemWindow.replace(/\s+/g, ' ').trim().slice(0, 40)
    at = bit.length >= 20 ? src.indexOf(bit.slice(0, 32)) : -1
  }
  if (at < 0) return stemWindow
  const slice = src.slice(at, at + 4000)
  const cut = slice.search(/\n\s*\\item\s*\[\s*Q\.?\s*\]\s*\$?\s*\d/)
  const extended = (cut > 40 ? slice.slice(0, cut) : slice).trim()
  return extended.length > stemWindow.length ? extended : stemWindow
}

/** A short label such as "Configuration I" still starts this question's scan. */
function mathBreakWindow(stem, rawSource) {
  const optionWindow = optionRowsWindow(stem, rawSource)
  if (optionWindow) return optionWindow
  const src = String(scanOf(rawSource) ?? '')
  const head = String(stem ?? '').split('$')[0].replace(/\s+/g, ' ').trim().slice(0, 48)
  if (head.length < 8) return ''
  const at = src.indexOf(head)
  if (at < 0) return ''
  const slice = src.slice(at, at + 4000)
  const cut = slice.search(/\n\s*\\item\s*\[\s*Q\.?\s*\]\s*\$?\s*\d/)
  return (cut > 40 ? slice.slice(0, cut) : slice).trim()
}

/**
 * Copy a dropped [Given: ...] line and a glued match-letter space from the scan.
 * Returns the same card when the scan has nothing to copy.
 * @param {object} q
 * @param {unknown} source
 */
/** Assertion / I–II leftovers glued onto a JEE Main numerical slot must not stay as options. */
function clearGluedNumericalOptions(q, options) {
  const type = String(q?.questionType ?? '').toLowerCase()
  if (type !== 'integer' && type !== 'numerical') return options
  const opts = Array.isArray(options) ? options : []
  if (!opts.length) return opts
  const looksLikeAssertionMcq = opts.some((o) =>
    /(?:Both\s*\(\s*I\s*\)|Only\s*\(\s*I\s*\)|Both\s*\(\s*I\s*\)\s*and\s*\(\s*II\s*\))/i.test(String(o ?? '')),
  )
  return looksLikeAssertionMcq ? [] : opts
}

export function applyStoredOcrCardFixes(q, source) {
  if (isMatrixGridCard(q)) return q
  let withStatements = restoreAssertionStatementsFromSource(q, source)
  withStatements = repairStatementThenMcqCard(withStatements, source)
  withStatements = restoreRankingOptionsFromSource(withStatements, source)
  withStatements = preferOcrSmilesOverBadOptionCrops(withStatements, source)
  withStatements = preferOcrSmilesOverBadStemCrops(withStatements, source)
  // After SMILES/crop swaps (and when figures were restored into the stem), peel
  // option pictures that still sit in the stem while options already hold them (Q39).
  withStatements = restoreLabelledFigureOptions(withStatements, source)
  const window = questionScanWindow(withStatements?.text, source)
  const optionWindow = optionRowsWindow(withStatements?.text, source)
  const scanText = normalizeNumberedStemSmiles(
    repairScanStructureCodes(
      unwrapReactionStepTables(
        restoreReactionSchemeBodyFromSource(
          restoreScanMathBreaks(
            restoreDisplayCloseBeforeInline(restoreMissingGivenLine(withStatements?.text ?? '', window), window),
            mathBreakWindow(withStatements?.text, source),
          ),
          source,
        ),
      ),
    ),
  )
  const restoredOptions = restoreClosedOptionFraction(
    restoreGluedMatchOptionSpacing(withStatements?.options, optionWindow),
    optionWindow || mathBreakWindow(withStatements?.text, source),
  )
  let options = Array.isArray(restoredOptions)
    ? restoredOptions.map((opt) => repairScanStructureCodes(opt))
    : restoredOptions
  options = clearGluedNumericalOptions(withStatements, options)
  // Strip FIITJEE Solutions cover / instruction dumps glued under numerical stems.
  let text = closeListRowMath(
    stripTrailingPyqSectionHeader(restoreStructureLabels({ text: scanText, options }).text),
  )
  // Tabular LIST I/II already carries both columns — drop a trailing CDN crop of the
  // same table (Q65) so validateMathpixQuestion / display parse are not confused.
  if (
    /\\begin\{tabular\}/i.test(text) &&
    /LIST\s*I\b/i.test(text) &&
    /LIST\s*II\b/i.test(text) &&
    (text.match(/\b[A-D]\.\s*&/g) || []).length >= 3
  ) {
    text = text
      .replace(
        /\n*\\includegraphics\{https:\/\/cdn\.mathpix\.com\/[^}]+\}\s*$/i,
        '',
      )
      .replace(/\n*!\[([^\]]*)\]\(https:\/\/cdn\.mathpix\.com\/[^)]+\)\s*$/i, '')
      .trimEnd()
  }
  const rawSol = String(withStatements?.solution ?? q?.solution ?? '')
  const cleanedSol = rawSol
    ? stripTrailingPyqSectionHeader(cleanInstituteSolutionBody(rawSol) || rawSol)
    : rawSol
  const rawInst = String(withStatements?.solutionInstitute ?? q?.solutionInstitute ?? '')
  const cleanedInst = rawInst
    ? stripTrailingPyqSectionHeader(cleanInstituteSolutionBody(rawInst) || rawInst)
    : rawInst
  const withSolFigs = healCardSolutionFigures(
    { ...withStatements, solution: cleanedSol, solutionInstitute: cleanedInst },
    source,
  )
  const solution = healSolutionMathSource(String(withSolFigs?.solution ?? cleanedSol))
  const solutionInstitute = healSolutionMathSource(String(withSolFigs?.solutionInstitute ?? cleanedInst))
  const sameText = text === String(q?.text ?? '')
  const sameOpts = options === q?.options || JSON.stringify(options) === JSON.stringify(q?.options ?? [])
  const sameSol = solution === String(q?.solution ?? '')
  const sameInst = solutionInstitute === String(q?.solutionInstitute ?? '')
  if (sameText && sameOpts && sameSol && sameInst) return q
  return {
    ...withStatements,
    text,
    options,
    ...(solution ? { solution } : {}),
    ...(solutionInstitute ? { solutionInstitute } : {}),
  }
}

/** The scan still has a Given line or a separated match letter that the card dropped. */
export function storedCardMissesOcrFix(q, source) {
  const window = questionScanWindow(q?.text, source)
  const optionWindow = optionRowsWindow(q?.text, source)
  return (
    Boolean(missingBracketedGivenLine(q?.text, window)) ||
    gluedMatchLettersRemain(q?.options, optionWindow)
  )
}

export function healUploadQuestionCard(q, rawSource, map) {
  const source = scanOf(rawSource)
  // Admin page-crops / rebuilt tables usually stay. Still heal stripped Match List
  // shells (2|c|List) and Roman List-II mangled to Arabic (Main Q36/Q65).
  if (q?.adminEdited === true) {
    const text = String(q?.text ?? '')
    const needsMatchHeal =
      /\d+\s*\|\s*[lcr]+\s*\|\s*List/i.test(text) ||
      looksLikeTruncatedMainMatchList(text) ||
      (/Match\s+List/i.test(text) &&
        /(?:List|Column)\s*[-–]?\s*II\b/i.test(text) &&
        (text.match(/(?:^|\n)\s*\(\s*[1-4]\s*\)/g) || []).length >= 2 &&
        (text.match(/\(\s*(?:I{1,3}|IV)\s*\)/g) || []).length < 2)
    // Still prefer OCR SMILES over clubbed Compare crops (S1 Q63) and restore
    // truncated Main Match Lists — same figure heals asShown already applies.
    const base = needsMatchHeal ? enrichMatchListsFromOcr(q, source) : q
    const fixed = applyStoredOcrCardFixes(base, source)
    // A cheap local repair mark is not a hand edit. Still unglue options the scan split.
    if (!officialPyqCardIsMachineEdited(q)) return fixed
    const unglued = repairInstituteCardOptions(fixed?.options)
    return unglued ? { ...fixed, options: unglued } : fixed
  }
  const healed = applyStoredOcrCardFixes(
    enrichMatchListsFromOcr(healBaseCard(q, source, map), source),
    source,
  )
  const type = String(healed?.questionType ?? q?.questionType ?? '')
  if (/^(?:integer|numerical|passage_integer)$/.test(type)) {
    if (Array.isArray(healed?.options) && healed.options.length) return { ...healed, options: [] }
    return healed
  }
  const fixed = repairInstituteCardOptions(healed?.options)
  return fixed ? { ...healed, options: fixed } : healed
}

export function applyUploadQualityGuards(questions, rawSource, map) {
  const source = scanOf(rawSource)
  return applyBaseGuards(questions, source, map).map((q) => enrichMatchListsFromOcr(q, source))
}

export function applyOfficialPyqQualityGuards(questions, rawSource, map) {
  const source = scanOf(rawSource)
  return applyOfficialBase(questions, source, map).map((q) => enrichMatchListsFromOcr(q, source))
}

export function lightRepairOfficialPyqQuestions(questions, rawSource) {
  const source = scanOf(rawSource)
  return lightRepairBase(questions, source).map((q) => enrichMatchListsFromOcr(q, source))
}
