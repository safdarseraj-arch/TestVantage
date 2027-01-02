import { memoizeText } from './textMemo.js'
/**
 * Local quality check for Official PYQ pending papers.
 * Uses the same display heal and the same raw-code / cut-off checks as review.
 * Does not approve, publish, or invent missing text.
 */

import { solutionDrawingAsTextReason } from './solutionDrawingAsText.js'
import { jeeMainFollowsPrintedNumbering } from './officialPyqMainPattern.js'
import { cardHasConfirmedFooterCrop, isPrintedSolutionCrop } from './officialPyqCropIdentity.js'
import { cleanOfficialPyqKnownLeftovers, officialPyqCleanupProtected, officialPyqKnownLeftoverReason, officialPyqSlipReason, solutionWithoutNextMatchHeading, withSharedParagraphSolution } from './officialPyqFinalCleanup.js'
import { bookletMatchListFix, bookletPictureIsAdvertisement } from './officialPyqBookletCleanup.js'
import { readMainMatchLists } from './mainMatchLists.js'
import { withoutBookletAdvertisements } from './officialPyqBookletCleanup.js'
import { officialPyqCardHasWrongPageCrop, officialPyqCropUrls, officialPyqFieldRepeatsPicture, scanPictureMatchesCrop } from './officialPyqCombinedPages.js'
import {
  officialPyqCardHasPublisherLeftover,
  officialPyqSolutionRepeatsPictureCaption,
} from './officialPyqMainSitting.js'
import {
  cutPrintedSolutionTail,
  peelMatchingSolutionProseFromStem,
  peelPrintedAnswerFromStem,
  readPrintedAnswerAndSolution,
} from './answerProvenance.js'
import { endKeyAnswerFields, readEndAnswerSection } from './printedEndSolutions.js'
import { closedChemReactionDisplays } from './healTruncatedLatex.js'
import {
  healUploadQuestionCard,
  healCardSolutionFigures,
  ocrBodyMatchesStoredStem,
  ocrQuestionBodyForCard,
  restoreMissingFiguresFromSource,
  storedMatchOptionsAreCutOff,
} from './extendTruncatedStem.js'
import { OPTION_SOLUTION_TAIL_RE, paperItemsFromMathpixOcr } from './mathpixQuestionSplit.js'
import { healUploadQuestionCard as healPreviewCard, applyStoredOcrCardFixes, storedCardMissesOcrFix } from './uploadQualityGuards.js'
import {
  assignUniqueOfficialPyqNumbers,
  isOfficialPyqPlaceholder,
  listOfficialPyqMissingSlots,
  packOfficialPyqToExpected,
  reserveOfficialPyqMissingSlots,
} from './officialPyqMissingSlots.js'
import {
  getOfficialPyqPendingOcrText,
  getOfficialPyqPendingPaper,
  listOfficialPyqPendingSummaries,
  officialPyqCardIsMachineEdited,
  updateOfficialPyqPendingPaper,
} from './officialPyqPendingStore.js'
import {
  officialPyqPassageSubjectMismatch,
  peelOfficialPyqCardForDisplay,
  withOfficialPyqPassageSubjectRepaired,
} from './passage.js'
import { sanitizeStemForDisplay, stemLooksIncompleteOnDisplay } from './sanitizeStemForDisplay.js'
import {
  keepStructuredQuestionLines,
  restoreMissingSolutionMatrixRow,
  restoreVerticalStatisticListLines,
} from './repairMatrixStem.js'
import {
  extractMathpixImageUrls,
  keepOriginalPageFigures,
  withCaptionedStructuresCrop,
  normalizeBrokenMathpixGraphics,
  stripEmptyFigureShells,
} from './mathpixMedia.js'
import { visibleLatexSourceHits } from './visibleLatexSource.js'
import {
  cleanMathpixCardText,
  givenLineDroppedUnit,
  inlineSingleSymbolDisplayMath,
  restoreDroppedMsOnGivenLine,
  restoreQuantumAzimuthalL,
} from './mathpixCleanPipeline.js'
import { officialPyqContentReviewMessages, officialPyqMissingListMessage } from './officialPyqReviewFlags.js'
import { reviewOfficialPyqCards } from './officialPyqUnifiedCheck.js'
import {
  adminFactsDisagreeWithScan,
  alignQuestionsToAdminFactSlots,
  factsForPaper,
  typeHasNoOptions,
} from './officialPyqAdminFacts.js'
import { enrichMatchListsFromOcr, matchListPaperAlignmentBroken } from './restoreMatchListsOcr.js'
import { officialPyqStructureDamage } from './officialPyqCardStructure.js'
import {
  SCRAP_OPTION_RE,
  restoreLabelledFigureOptions,
  stemRepeatsOptionPictures,
  trimOptionLetterTail,
} from './labelledFigureOptions.js'
import {
  orderFigureOptionsReadingOrder,
  padShortWideOptionFigureCrops,
  peelWideStackedOptionPanels,
} from './peelFigureMcqOptions.js'
import { isMatrixGridCard } from './matrixGridPyq.js'
import { solutionIsOnlyPrintedKeyLine, stripAnswerBoxTables } from './printedAnswerKey.js'
import { prepareTextForMathTextDisplay, wrapBareLatexOutsideDollars } from './prepareMathForRender.js'
import { mathDrawFailure, repairGreatestIntegerBracketsInMath } from './mathDrawCheck.js'
import { reExtractOfficialPyqPendingPaperLocal } from './officialPyqLocalReparse.js'
import { fillMissingPyqMcqOptions, officialPyqQuestionsHaveCrossSubjectReprints, trimOverCountPyqQuestions } from './pyqGeminiExtract.js'
import {
  letterAlternativesOf,
  multipleCorrectKeyInSingleField,
  numericalAlternativesOf,
  withMultipleCorrectKeyShape,
} from './answerAlternatives.js'
import { buildPaperFacts } from './officialPyqPaperFacts.js'
import { ocrIsHindiOnly, stripHindiOcr } from './stripHindiOcr.js'
import { getAdaptiveRepairSuggestion } from './localAiErrorLearning.js'
import { dropStaleOfficialPyqCompares, officialPyqCurrentCompare } from './officialPyqCompareFreshness.js'
import {
  healMissingOfficialPyqSlotsFromSolutionsOcr,
  instituteBookletRebuildNeeded,
  maybeRebuildPendingFromSolutionsOcr,
  ocrLooksLikeInstituteSolutionsBooklet,
  realignOfficialPyqCardsFromInstituteOcr,
  rebuildOfficialPyqFromInstituteSolutionsOcr,
} from './officialPyqInstituteSolutions.js'
import {
  fillPlaceholderSlotsFromOcrSplit,
  repairTruncatedSolutionTeX,
} from './officialPyqCheapLocalRepair.js'
import { codeOptionsAsPairs, tidyMatchListCard, withoutRepeatedListTwoText } from './matchListTidy.js'
import {
  looksLikeMatchAnswerKey,
  normalizeMatchAnswerKey,
  parseMatchingListForDisplay,
  rejoinListIRowsSplitIntoListII,
} from './parseMatchingListDisplay.js'
import {
  chapterIsNotAName,
  figureFromAnotherQuestion,
  listRowsFromAnotherQuestion,
  optionLinesFromAnotherQuestion,
  stemWithoutOptionPictures,
  withoutForeignListRows,
} from './officialPyqStemLeaks.js'
import {
  choicesLeftInStem,
  gluedOptionsSplit,
  stemWithCapitalisedStart,
  scanLossReason,
  stemWithFigureCaptionCase,
  stemWithJoinedFigurePieces,
  stemWithoutGraphAxisLeftovers,
  textWithOriginalFigureCrops,
  stemWithoutOwnOptionLines,
  stemWithoutScanPlaceholders,
  stemWithoutHeadingBraces,
  withGluedWordsSplit,
  withSpaceAfterComma,
  stemWithoutPrintedNumber,
  stemWithoutRepeatedPictures,
  withAnswerBlankWord,
} from './officialPyqCardTidy.js'
import { officialPyqDrawnCutOff, officialPyqDrawnProblems } from './officialPyqDrawnCheck.js'
import { officialPyqMatchListLayoutProblems, withoutHeadingOnRowLabel } from './matchListLayoutCheck.js'
import { dropOptionFigureRepeatingStem } from './optionRepeatsStemFigure.js'
import { officialPyqScanStructureReason } from './officialPyqScanStructures.js'
import {
  cleanInstituteSolutionBody,
  healInstituteSolutionMath,
  normalizeInstituteAnswer,
  instituteQualityLines,
  instituteSolutionChromeFixable,
  instituteSolutionDirtyReason,
  instituteSolutionLooksLikeRawPdf,
  peelGluedNextPassageFromSolution,
  readInstituteSolutions,
  salvageInstituteSolutionBody,
} from './instituteSolutionsParse.js'
import { repairInstituteCardOptions, unlabeledFigureOptions } from './instituteSolutionsMatch.js'
import { wrapBareLatexRuns } from './wrapBareLatexRuns.js'
import { stripTrailingPyqSectionHeader } from './bulkExtractClean.js'

const RUNNING_HEAD_TAIL_RE = /\s+(?:PHYSICS|CHEMISTRY|MATHEMATICS|BIOLOGY)\s*$/
const LIST_TAIL_RE = /\s*\\(?:begin|end)\{(?:itemize|enumerate)\}[\s\S]*$/
const BARE_FRACTION_RE = /^\s*(-?\d{1,4})\s*\/\s*(\d{1,4})\s*$/
const TRAILING_LINE_BREAK_RE = /(?:\s*\\\\)+\s*$/
/** Page furniture the scan glued to the last option or line: "Space for rough work", an empty \author{ }. */
const PAGE_FURNITURE_TAIL_RE = /(?:\s*(?:\$\s*\\(?:author|title|date)\{[^}]*\}\s*\$|\\(?:author|title|date)\{[^}]*\}|Space\s+for\s+rough\s+work))+\s*$/i
const PAGE_FURNITURE_LINE_RE = /^[ \t]*Space\s+for\s+rough\s+work[ \t]*$/gim
/** "PART-2 CHEMISTRY" / "PART - C (CHEMISTRY)" / "SECTION -1 …": next-part heading, never question words. */
const PAPER_HEADING_LINE_RE =
  /^[ \t]*(?:\\(?:sub)*section\*?\{\s*)?(?:(?:PART|SECTION)\s*[-–]?\s*(?:\d|[IVX]+|[A-D])\b[^\n]*|END OF THE QUESTION PAPER\.?\}?)[ \t]*$/gm

const MATHPIX_FIGURE_RE =
  /\\includegraphics(?:\[[^\]]*\])?\{https:\/\/cdn\.mathpix\.com\/cropped\/[^}]*?-(\d{2,3})\.jpg\?height=(\d+)&width=(\d+)&top_left_y=(\d+)&top_left_x=(\d+)[^}]*\}|!\[[^\]]*\]\(https:\/\/cdn\.mathpix\.com\/cropped\/[^)]*?-(\d{2,3})\.jpg\?height=(\d+)&width=(\d+)&top_left_y=(\d+)&top_left_x=(\d+)[^)]*\)/g
const PAGE_CROP_RE = /\/api\/official-pyq\/original\/crops\/[^}\s)?]*\?page=(\d+)&x0=([\d.]+)&y0=([\d.]+)&x1=([\d.]+)&y1=([\d.]+)/g
/** Mathpix renders a paper page about 2066 × 2922 px; crops of the original PDF use page fractions. */
const MATHPIX_PAGE_W = 2066
const MATHPIX_PAGE_H = 2922

/**
 * A scan picture saved next to a crop of the same spot on the original page shows the figure twice
 * (2025 P2 Q19). The crop is the cleaner copy, so the scan picture goes.
 * @param {string} text
 */
function withoutDuplicateFigures(text) {
  const crops = [...String(text).matchAll(PAGE_CROP_RE)].map((m) => ({
    page: Number(m[1]),
    x0: Number(m[2]),
    y0: Number(m[3]),
    x1: Number(m[4]),
    y1: Number(m[5]),
  }))
  if (!crops.length) return text
  const out = String(text).replace(MATHPIX_FIGURE_RE, (token, ...g) => {
    const [page, h, w, top, left] = (g[0] != null ? g.slice(0, 5) : g.slice(5, 10)).map(Number)
    const cx = (left + w / 2) / MATHPIX_PAGE_W
    const cy = (top + h / 2) / MATHPIX_PAGE_H
    const area = (w * h) / (MATHPIX_PAGE_W * MATHPIX_PAGE_H)
    const covered = crops.some((c) => {
      const cropArea = (c.x1 - c.x0) * (c.y1 - c.y0)
      return c.page === page && cx >= c.x0 && cx <= c.x1 && cy >= c.y0 && cy <= c.y1 && area / cropArea > 0.35 && area / cropArea < 2.5
    })
    return covered ? '' : token
  })
  return out === text ? text : out.replace(/\n{3,}/g, '\n\n').trim()
}

const FIGURE_TOKEN = String.raw`\\includegraphics(?:\[[^\]]*\])?\{[^}]*\}`

/** Single `$` delimiters, skipping `$$…$$` blocks and escaped `\$`. */
function singleDollarPositions(text) {
  const at = []
  for (const m of String(text).matchAll(/\$\$[\s\S]*?\$\$|\\\$|\$/g)) if (m[0] === '$') at.push(m.index)
  return at
}

/**
 * A picture wrapped into the blank's math: "is $\_\_\_\_\n\includegraphics{…}$", or after an
 * earlier half-fix "is $\_\_\_\_\n$\includegraphics{…}$" (2025 P2 Q27). The picture is not math.
 * @param {string} text
 */
function withoutFiguresInMath(text) {
  let out = String(text)
  if (singleDollarPositions(out).length % 2 === 1) {
    out = out.replace(new RegExp(String.raw`(\S)[ \t]*\n\$(${FIGURE_TOKEN})\$`, 'g'), '$1$\n$2')
  }
  const at = singleDollarPositions(out)
  let rebuilt = ''
  let last = 0
  for (let k = 0; k + 1 < at.length; k += 2) {
    const inner = out.slice(at[k] + 1, at[k + 1])
    if (!new RegExp(FIGURE_TOKEN).test(inner)) continue
    const pieces = inner
      .split(new RegExp(`(${FIGURE_TOKEN})`))
      .map((piece) => piece.trim())
      .filter(Boolean)
      .map((piece) => (new RegExp(`^${FIGURE_TOKEN}$`).test(piece) ? piece : `$${piece}$`))
    rebuilt += out.slice(last, at[k]) + pieces.join('\n')
    last = at[k + 1] + 1
  }
  return last ? rebuilt + out.slice(last) : out
}

/**
 * Page leftovers saved on a card: the answer-letter / empty answer-box table under a page,
 * the next page's running head ("PHYSICS") or list tags glued to the last option,
 * or a last option left as "7/3" while its siblings were typeset as fractions.
 * @template {Record<string, any>} T
 * @param {T} q
 * @returns {T}
 */
function withoutPageLeftovers(q) {
  let next = q
  for (const key of ['text', 'passageText', 'solution']) {
    const raw = q?.[key]
    if (typeof raw !== 'string') continue
    let cleaned =
      key === 'solution'
        ? cleanInstituteSolutionBody(raw) || raw
        : withoutFiguresInMath(withoutDuplicateFigures(raw)).replace(PAGE_FURNITURE_TAIL_RE, '')
    const unfurnished = cleaned.replace(PAGE_FURNITURE_LINE_RE, '').replace(PAPER_HEADING_LINE_RE, '')
    if (unfurnished !== cleaned) cleaned = unfurnished.replace(/\n{3,}/g, '\n\n').trim()
    if (key !== 'solution' && /\\begin\{tabular\}/.test(cleaned)) {
      cleaned = stripAnswerBoxTables(cleaned).replace(/\n{3,}/g, '\n\n').trim()
    }
    // Trailing subject banner under a worked solution (Q60 Physics → "PART - C (CHEMISTRY)").
    if (key === 'solution') cleaned = stripTrailingPyqSectionHeader(cleaned)
    if (cleaned && cleaned !== raw && cleaned !== raw.trim()) next = { ...next, [key]: cleaned }
  }
  if (Array.isArray(q?.options)) {
    const options = q.options.map((opt) => {
      const s = String(opt ?? '')
      const cleaned = trimOptionLetterTail(s)
        .replace(LIST_TAIL_RE, '')
        .replace(RUNNING_HEAD_TAIL_RE, '')
        .replace(PAGE_FURNITURE_TAIL_RE, '')
        .replace(PAPER_HEADING_LINE_RE, '')
        .replace(TRAILING_LINE_BREAK_RE, '')
        // OCR glue: next \\item[ marker into the last option (2022 P1 Phys Q11).
        .replace(/\s*\\item\s*\[[^\]]*\]?\s*$/i, '')
        .replace(/\s*\\item\s*\[\s*$/i, '')
      const frac = cleaned.match(BARE_FRACTION_RE)
      if (frac) return `$\\frac{${frac[1]}}{${frac[2]}}$`
      return cleaned.trim() ? cleaned : s
    })
    if (options.some((opt, i) => opt !== String(q.options[i] ?? ''))) next = { ...next, options }
  }
  return next
}

/** A saved text option that the screen clean-up turns into nothing — students would see no option. */
function optionBlankOnScreen(q) {
  const options = Array.isArray(q?.options) ? q.options : []
  const images = Array.isArray(q?.optionImages) ? q.optionImages : []
  return options.some((opt, i) => {
    const s = String(opt ?? '').trim()
    if (!s || images[i] || /\\includegraphics|!\[[^\]]*\]\(|<smiles>/i.test(s)) return false
    try {
      return !String(prepareTextForMathTextDisplay(s) ?? '').trim()
    } catch {
      return false
    }
  })
}

/**
 * The preview shows the saved card, so saved junk fails even when the cleaned view looks right:
 * a "," / "and" option, an option cut off after "and", page leftovers, an option that shows
 * blank, or the option pictures repeated in the stem.
 * Solution-only chrome (trailing $$ / section banners) is not a scrap option — that was
 * false-flagging approved numerical cards (2021 P1 Q9) after institute rebuilds.
 */
function hasScrapOption(q) {
  const options = Array.isArray(q?.options) ? q.options : []
  const scrapOpt = options.some((opt) => String(opt ?? '').trim() && SCRAP_OPTION_RE.test(String(opt)))
  const cleaned = withoutPageLeftovers(q)
  const leftovers =
    String(cleaned?.text ?? '') !== String(q?.text ?? '') ||
    String(cleaned?.passageText ?? '') !== String(q?.passageText ?? '') ||
    JSON.stringify(cleaned?.options ?? null) !== JSON.stringify(q?.options ?? null)
  const blank = optionBlankOnScreen(q)
  const repeats = Boolean(stemRepeatsOptionPictures(q))
  const cut = officialPyqDrawnCutOff(q).length > 0
  return scrapOpt || leftovers || blank || repeats || cut
}

export const LOCAL_QUALITY_REVISION = 105

/**
 * Layout slips that draw without errors but look wrong (2024 P1 Math Q14/Q15/Q17, Chem Q4):
 * page spacers left in match options, a printed second option line glued on, List-I sentences
 * finished inside List-II.
 * @param {any} q
 */
export function cardLayoutReason(q) {
  const opts = (Array.isArray(q?.options) ? q.options : []).map((o) => String(o ?? ''))
  if (opts.some((o) => /\\q?quad\b/.test(o) && looksLikeMatchAnswerKey(o))) {
    return 'The options still carry page spacing marks (\\quad), so they are not laid out the same way'
  }
  if (opts.some((o) => /[^\s\n][ \t]+(?:Set|Statement)\s*[-–]?\s*(?:II|2)\s*:/.test(o) && /(?:Set|Statement)\s*[-–]?\s*(?:I|1)\s*:/.test(o))) {
    return 'An option has its printed second line ("Set - II: …") glued onto the first line'
  }
  const text = String(q?.text ?? '')
  if (/List\s*[-–]?\s*II/i.test(text) && rejoinListIRowsSplitIntoListII(text) !== text) {
    return 'List-I and List-II are mixed: the end of each List-I sentence sits in List-II'
  }
  return ''
}
const MAX_QUALITY_PASSES = 4
const SAME_CHECK = 'banner-v4'
const RECHECK_ONCE = new Set([
  'opyq-1788581709443-7e3iujw',
  'opyq-1790052685142-omn46m0',
  'opyq-1791275733435-im15vmg',
  'opyq-1791275953834-rjvwr9i',
  'opyq-1791275032248-aynozfl',
])

function qualityIsCurrent(paper) {
  const quality = paper?.localQuality
  if (!quality || quality.revision !== LOCAL_QUALITY_REVISION) return false
  if (RECHECK_ONCE.has(paper.id) && quality.sameCheck !== SAME_CHECK) return false
  return true
}

const CHECKER_NOTE =
  /Raw LaTeX is still showing|Not inventing|Math looks cut off|Extraction incomplete|missing List-I{1,2}/i

const ANSWER_IN_STEM =
  /(?:^|\n)\s*(?:(?:Official\s+)?(?:Ans(?:wer)?s?\.?|Key)|Correct\s+(?:option|answer))\s*[:.\-=]\s*(?:is\s+)?(?!\s*the\b)\S/i

/**
 * @param {object | null | undefined} quality
 */
export function localQualityListMark(quality) {
  if (!quality || quality.revision !== LOCAL_QUALITY_REVISION) return ''
  if (quality.passed) return 'Quality checked by local AI — passed'
  const lines = Array.isArray(quality.lines) ? quality.lines.filter(Boolean) : []
  if (lines.length) return `Quality checked by local AI — not passed. ${lines.join(' ')}`
  const nums = Array.isArray(quality.failedGoTo) ? quality.failedGoTo : []
  const shown = nums.slice(0, 24).join(', ')
  const more = nums.length > 24 ? ` and ${nums.length - 24} more` : ''
  return `Quality checked by local AI — not passed${shown ? ` · Go to Q ${shown}${more}` : ''}`
}

const rememberedProse = memoizeText((t) => findProseWords(t))

function proseWords(text) {
  const words = rememberedProse(String(text ?? ''))
  return Array.isArray(words) ? words.slice() : words
}

function findProseWords(t) {
  return t
    .replace(/<smiles\b[\s\S]*?<\/smiles>/gi, ' ')
    .replace(/\\includegraphics(?:\[[^\]]*\])?\{[^}]*\}/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/(?:https?:\/\/|\/api\/)[^\s)}"']+/gi, ' ')
    .replace(/\$\$[\s\S]*?\$\$/g, ' ')
    .replace(/\$[^$\n]*\$/g, ' ')
    .replace(/<\/?[a-zA-Z][^<>]*>/g, ' ')
    .replace(/\\[a-zA-Z]+/g, ' ')
    .replace(/[^A-Za-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter((word) => word.length > 3)
}

function stemMissingFromOcr(text, ocr) {
  const ocrProse = proseWords(ocr).map((word) => word.toLowerCase())
  if (ocrProse.length < 30) return false
  const words = proseWords(text).slice(0, 8)
  if (words.length < 8) return false
  const sourceWords = new Set(ocrProse)
  const found = words.filter((word) => sourceWords.has(word.toLowerCase())).length
  if (found >= 4) return false
  // Solutions-only / truncated OCR often lacks question-paper stem wording.
  // Only treat as a card gap when OCR clearly carries this stem's opening run.
  const opening = words.slice(0, 3).join(' ').toLowerCase()
  if (opening.length < 12) return false
  const hay = ` ${ocrProse.join(' ')} `
  if (!hay.includes(` ${opening} `)) return false
  return true
}

/** @type {Map<string, any[]>} */
const freshSplits = new Map()

/** The stored scan split again with today's splitter, one paper at a time. */
function freshCardsFromOcr(ocr) {
  // Raw and Hindi-stripped copies of one scan alternate, so keep a few splits ready.
  let items = freshSplits.get(ocr)
  if (items) freshSplits.delete(ocr)
  else {
    try {
      items = paperItemsFromMathpixOcr(ocr)
    } catch {
      items = []
    }
    if (!Array.isArray(items)) items = []
    if (freshSplits.size >= 4) freshSplits.delete(/** @type {string} */ (freshSplits.keys().next().value))
  }
  freshSplits.set(ocr, items)
  return items
}

function wordRun(text) {
  return ` ${proseWords(text).join(' ').toLowerCase()} `
}

/**
 * The count the paper is held to when the stored card count is off: a question lost by an
 * older split (2025 P2 Q5, no "Q. 5" label), or one question cut in two / instructions kept
 * as a card. Same facts the count line uses: confirmed admin facts, else the scan's own.
 * 0 when the count is right or no facts are known.
 */
/**
 * Preferred paper size for quality rebuild / trim: confirmed Paper facts, else
 * upload-confirmed count, else OCR instruction facts. 0 when unknown.
 * @param {object | null | undefined} paper
 * @param {string} ocr
 */
function qualityExpectedCount(paper, ocr) {
  const admin = factsForPaper(paper)
  if (admin?.known && admin?.source === 'admin' && Number(admin.expectedQuestionCount) >= 8) {
    return Number(admin.expectedQuestionCount)
  }
  const upload = Math.floor(Number(paper?.uploadConfirmedExpected) || 0)
  if (upload >= 8) return upload
  const facts = admin?.known ? admin : buildPaperFacts(ocr)
  return facts?.known ? Number(facts.expectedQuestionCount) || 0 : 0
}

function countOffFacts(paper, ocr) {
  if (!ocr) return 0
  const expected = qualityExpectedCount(paper, ocr)
  const stored = (Array.isArray(paper?.questions) ? paper.questions : []).filter((q) => q && !isOfficialPyqPlaceholder(q))
  return expected && stored.length !== expected ? expected : 0
}

/**
 * The facts count when a pending paper must be rebuilt from the scan: the count is off, or the
 * count is right and a card is another card's duplicate, carries another question's text or
 * a stray printed number (an older split shifted the questions). 0 otherwise.
 * Trim/pack at equal count is gated separately so near-twin stems (2022 P1 Q49/Q50) are
 * not blanked when structure damage is only a false “same question” flag.
 */
function rebuildTarget(paper, ocr) {
  const off = countOffFacts(paper, ocr)
  if (off || !ocr) return off
  const expected = qualityExpectedCount(paper, ocr)
  if (!expected) return 0
  return officialPyqStructureDamage(paper?.questions, ocr).size ? expected : 0
}

/** A rebuild that missed the facts count is not retried until the cards, facts or scan change. */
const countRepairTried = new Set()

const HINDI_ONLY_LINE = 'The scan is in Hindi only. Upload the English paper. Do not approve.'

function withHindiOnlyFlag(result, ocr) {
  if (!ocrIsHindiOnly(ocr)) return result
  return { ...result, passed: false, lines: [HINDI_ONLY_LINE, ...result.lines.filter((l) => l !== HINDI_ONLY_LINE)] }
}

/**
 * A "Column-I" / "List-I" heading line followed only by blank lines and the "Column-II"
 * heading, with no P/Q/R/S row and no picture after it anywhere (2020 P1 Q24: the
 * Column-I drawings jumped above the stem).
 */
function emptyFirstColumn(text) {
  const lines = String(text ?? '').split('\n').map((line) => line.trim())
  const head = lines.findIndex((line) => /^(?:Column|List)\s*[-–]?\s*I\s*:?$/i.test(line))
  if (head < 0) return false
  let k = head + 1
  while (k < lines.length && !lines[k]) k += 1
  if (!/^(?:Column|List)\s*[-–]?\s*II\s*:?$/i.test(lines[k] || '')) return false
  const after = lines.slice(head + 1)
  if (after.some((line) => /\\includegraphics|!\[[^\]]*\]\(|\\begin\{(?:tabular|array)\}/.test(line))) return false
  return !after.some((line) => /^\(?[PQRSTpqrst]\)?\s*[.):]/.test(line))
}

/** Page crops (from the original PDF) on the stem, passage and options. */
function pageCropCount(q) {
  const all = [q?.text, q?.passageText, ...(Array.isArray(q?.options) ? q.options : [])].map((p) => String(p ?? '')).join('\n')
  return new Set(all.match(/\/api\/official-pyq\/original\/crops\/[^}\s)?]+/g) || []).size
}

/** True when this fresh card's opener still sits in the stored stem. */
function freshOpeningFitsCard(card, fresh) {
  const opening = proseWords(fresh?.text).slice(0, 4)
  if (opening.length < 3) return false
  const run = wordRun(card?.text)
  if (run.includes(` ${opening.join(' ').toLowerCase()} `)) return true
  // A math-heavy stem has few words before its lists ("Let $f_1$… be defined by / List I"):
  // the same printed number and the same first three words still name the same question.
  const printed = Number(fresh?.printedNumber)
  if (!(printed > 0) || printed !== Number(card?.printedNumber)) return false
  return run.startsWith(` ${opening.slice(0, 3).join(' ').toLowerCase()} `)
}

/**
 * Same card in a fresh split. Prefer the same index when the paper stayed in OCR
 * order; if slots were reordered (pyqSlot ≠ array index), fall back to the same
 * subject + printed number whose opener still matches the stored stem. When the
 * stored printed number is wrong (2022 P1 lenses marked 16 but OCR says Q.18),
 * match by stem opener across the whole fresh split.
 */
function freshCardFor(questions, index, ocr) {
  const items = freshCardsFromOcr(ocr)
  if (!items.length) return null
  const card = questions[index]
  if (items.length === questions.length) {
    const atIndex = items[index]
    if (freshOpeningFitsCard(card, atIndex)) return atIndex
  }
  const printed = Number(card?.printedNumber)
  const subject = String(card?.subject ?? '')
    .trim()
    .toLowerCase()
  const candidates =
    printed > 0
      ? items.filter((it) => {
          if (Number(it?.printedNumber) !== printed) return false
          if (!subject) return true
          const other = String(it?.subject ?? '')
            .trim()
            .toLowerCase()
          return !other || other === subject
        })
      : []
  for (const fresh of candidates) {
    if (freshOpeningFitsCard(card, fresh)) return fresh
  }
  // Stem identity: opener of the stored card (or of a fresh card) still lines up.
  const cardOpen = proseWords(card?.text).slice(0, 4)
  if (cardOpen.length >= 3) {
    const needle = ` ${cardOpen.join(' ').toLowerCase()} `
    for (const fresh of items) {
      if (wordRun(fresh?.text).includes(needle)) return fresh
    }
  }
  for (const fresh of items) {
    if (freshOpeningFitsCard(card, fresh)) return fresh
  }
  // Stored stem lost its opener (“ering the temperature…”) but still shares the
  // printed number + subject with exactly one fresh card — use that card.
  if (candidates.length === 1) return candidates[0]
  return null
}

/**
 * Closing question lines of the fresh card that the stored card lacks, in order
 * ("Then the value of $r$ is \_\_\_\_." — 2025 P2 Q10, Q11). Words must appear in order:
 * the setup often reuses the same words, so loose words would hide the loss.
 */
function lostClosingLines(card, fresh) {
  const have = wordRun(`${card?.passageText ?? ''} ${card?.text ?? ''} ${(card?.options || []).join(' ')}`)
  const lines = String(fresh?.text ?? '').split('\n')
  const lost = []
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (lines[i].trim() && !lines[i].replace(PAGE_FURNITURE_TAIL_RE, '').trim()) continue
    // The booklet prints "Options" after the ask. The card keeps that heading off the stem
    // once the choices are in the option boxes (2019 P2 Q33, Q34).
    const words = proseWords(String(lines[i]).replace(/\s+Options\s*:?\s*$/i, ''))
    if (words.length < 2) {
      if (lost.length || !lines[i].trim()) continue
      return []
    }
    /** An earlier fresh line found on the card anchors the loss to the end; a reworded one-line stem has no anchor. */
    if (have.includes(` ${words.join(' ').toLowerCase()} `)) return lost
    lost.unshift(lines[i])
  }
  return []
}

function stemLostOcrQuestion(q, fresh) {
  if (!fresh || q?.adminEdited === true || q?.adminApproved === true || isMatrixGridCard(q)) return false
  if (readMainMatchLists(q?.text)?.outro) return false
  return lostClosingLines(q, fresh).length > 0
}

/** Printed fill-in blanks, in order. `$\_\_\_\_$` is the scan form; a later heal may rewrite it as `____`. */
const ANSWER_BLANK_RE = /\$\\_\\_\\_\\_\$|\$____\$|(?:\\_){3,}|_{3,}/g

function answerBlankTokens(text) {
  return String(text ?? '').match(ANSWER_BLANK_RE) || []
}

/** True when the scan still prints a blank and the card wrote that blank differently. */
function scanAnswerBlankSpellingDiffers(q, fresh) {
  if (!fresh || cardLockedAsHandEdit(q) || q?.adminApproved === true || isMatrixGridCard(q)) return false
  for (const key of ['text', 'passageText']) {
    const want = answerBlankTokens(fresh?.[key])
    const have = answerBlankTokens(q?.[key])
    if (want.length && want.length === have.length && want.some((tok, i) => tok !== have[i])) return true
  }
  return false
}

/** True when the rewritten blank is a real error, not the same prose blank in another spelling. */
function scanAnswerBlankRewritten(q, fresh) {
  if (!scanAnswerBlankSpellingDiffers(q, fresh)) return false
  for (const key of ['text', 'passageText']) {
    const want = answerBlankTokens(fresh?.[key])
    const have = answerBlankTokens(q?.[key])
    if (!(want.length && want.length === have.length && want.some((tok, i) => tok !== have[i]))) continue
    // `$\_\_\_\_$`, `\_\_\_\_`, `$____$` and `____` draw the same answer blank in ordinary text.
    const proseBlank = (tok) => /^(?:\$)?(?:\\_){3,}(?:\$)?$/.test(tok) || /^(?:\$)?_{3,}(?:\$)?$/.test(tok)
    if (
      !bareBlankInsideMath(q?.[key]) &&
      want.every((tok, i) => tok === have[i] || (proseBlank(tok) && proseBlank(have[i])))
    ) {
      continue
    }
    return true
  }
  return false
}

/**
 * `____` in prose draws the same blank as the scan's `$\_\_\_\_$`; bare underscores caught
 * inside `$…$` break the math ("$____ [$Take g …").
 */
export function bareBlankInsideMath(text) {
  const s = String(text ?? '').replace(/\$\\_\\_\\_\\_\$/g, ' ')
  for (const m of s.matchAll(/\$\$?([^$]*)\$\$?/g)) {
    if (/(?<!\\)_{2,}/.test(m[1])) return true
  }
  return false
}

/** Put the scan's own blank spelling back. Does not invent a missing blank. */
function withScanAnswerBlankRestored(q, fresh) {
  if (!q || !scanAnswerBlankSpellingDiffers(q, fresh)) return q
  let next = q
  for (const key of ['text', 'passageText']) {
    const want = answerBlankTokens(fresh?.[key])
    const have = answerBlankTokens(next?.[key])
    if (!want.length || want.length !== have.length || want.every((tok, i) => tok === have[i])) continue
    let i = 0
    const text = String(next?.[key] ?? '').replace(ANSWER_BLANK_RE, () => want[i++] ?? '')
    if (text !== String(next?.[key] ?? '')) next = { ...next, [key]: text }
  }
  return next
}

/** Fresh split card for this slot, used to put a rewritten answer blank back. */
function freshPrintedCard(q, ocr) {
  const slot = Number(q?.printedNumber) || 0
  if (!(slot > 0)) return null
  const subject = String(q?.subject ?? '')
    .trim()
    .toLowerCase()
  return (
    freshCardsFromOcr(ocr).find((item) => {
      if (Number(item?.printedNumber) !== slot) return false
      const other = String(item?.subject ?? '')
        .trim()
        .toLowerCase()
      if (subject && other && other !== subject) return false
      return ocrBodyMatchesStoredStem(item?.text, q?.text)
    }) || null
  )
}

/** A question never opens in lower case; the scan dropped its first letter or number. */
const STEM_START_RE = /^(\s*)([a-z]{2,10})(?=\s+[a-z$(\\])/
const LOWER_CASE_OPENINGS = new Set([
  'cis',
  'trans',
  'tert',
  'sec',
  'iso',
  'meso',
  'ortho',
  'meta',
  'para',
  'let',
  'if',
  'for',
  'in',
  'the',
  'an',
  'find',
  'then',
  'which',
  'what',
  'consider',
  'given',
  'suppose',
  'assume',
])
/** Only words whose lost capital is certain; anything else is flagged for the PDF comparison. */
const LOST_FIRST_LETTER = new Map([
  ['he', 'The'],
  ['hen', 'Then'],
  ['his', 'This'],
  ['hese', 'These'],
  ['here', 'There'],
  ['hich', 'Which'],
  ['hat', 'What'],
  ['et', 'Let'],
  ['onsider', 'Consider'],
  ['ind', 'Find'],
  ['iven', 'Given'],
  ['ssume', 'Assume'],
  ['uppose', 'Suppose'],
  ['mong', 'Among'],
  ['ach', 'Each'],
])

function stemStartCutOff(text) {
  const m = String(text ?? '').match(STEM_START_RE)
  return m && !LOWER_CASE_OPENINGS.has(m[2]) ? m[2] : ''
}

/** "he reactivity of compound Z" → "The reactivity of compound Z" (2014 P1 Q22). */
function withRestoredStemStart(text) {
  const s = String(text ?? '')
  const m = s.match(STEM_START_RE)
  const word = m ? LOST_FIRST_LETTER.get(m[2]) : ''
  return word ? `${m[1]}${word}${s.slice(m[0].length)}` : s
}

const PROSE_TOKEN = /^[A-Za-z0-9][A-Za-z0-9'’,.;:?!()-]*$/
const KEY_OR_HEAD_RUN = /^(?:(?:Answer|Ans|Key)\s*[:.\-=]?\s*\(?[A-D0-9]|(?:PHYSICS|CHEMISTRY|MATHEMATICS|BIOLOGY|SECTION|PART)\b|Q\s*\.?\s*\d)/
const LOST_WORDS_ANCHOR = 3

/**
 * The card text with words put back that the fresh split of the scan has between two runs of
 * the card's own words ("he gives the correct Assume" for "… correct answer. Assume" — 2024 P1 Q2;
 * "mol of Hg" for "2 mol of Hg" — 2022 P1). '' when nothing plain-worded was lost. Other
 * differences are heals and are skipped, never copied.
 */
function textWithLostWords(card, fresh) {
  if (!fresh || card?.adminEdited === true || card?.adminApproved === true || isMatrixGridCard(card)) return ''
  const have = String(card?.text ?? '')
  const tokens = [...have.matchAll(/\S+/g)]
  const a = tokens.map((m) => m[0])
  const b = String(fresh?.text ?? '').split(/\s+/).filter(Boolean)
  if (a.length < 8 || b.length < 8) return ''
  const same = (ai, bj, n) => {
    for (let k = 0; k < n; k += 1) if (a[ai + k] !== b[bj + k]) return false
    return true
  }
  /** @type {Array<[number, string[]]>} */
  const inserts = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1
      j += 1
      continue
    }
    const n = Math.min(LOST_WORDS_ANCHOR, a.length - i)
    let skip = 0
    for (let k = 1; k <= 6 && j + k + n <= b.length; k += 1) {
      if (same(i, j + k, n)) {
        skip = k
        break
      }
    }
    if (skip && n >= Math.min(LOST_WORDS_ANCHOR, a.length)) {
      const run = b.slice(j, j + skip)
      const opening = i === 0 && !stemStartCutOff(have)
      if (!opening && run.every((t) => PROSE_TOKEN.test(t)) && !KEY_OR_HEAD_RUN.test(run.join(' '))) inserts.push([i, run])
      j += skip
      continue
    }
    let synced = false
    for (let di = 0; di <= 40 && !synced && i + di + LOST_WORDS_ANCHOR <= a.length; di += 1) {
      for (let dj = 0; dj <= 40 && j + dj + LOST_WORDS_ANCHOR <= b.length; dj += 1) {
        if ((di || dj) && same(i + di, j + dj, LOST_WORDS_ANCHOR)) {
          i += di
          j += dj
          synced = true
          break
        }
      }
    }
    if (!synced) break
  }
  if (!inserts.length || inserts.length > 3 || inserts.reduce((n, [, run]) => n + run.length, 0) > 12) return ''
  let out = have
  for (const [at, run] of [...inserts].reverse()) {
    const pos = tokens[at].index ?? 0
    out = `${out.slice(0, pos)}${run.join(' ')} ${out.slice(pos)}`
  }
  return out
}

const FIGURE_IN_TEXT_RE = /\\includegraphics(?:\[[^\]]*\])?\{[^}]*\}|!\[[^\]]*\]\([^)]*\)/
const ORIGINAL_CROP_IN_TEXT_RE = /\/api\/official-pyq\/original\/crops\//

/** Prose of a stem without pictures, math marks or spacing, to tell the same question. */
function stemProse(text) {
  return String(text ?? '')
    .replace(new RegExp(FIGURE_IN_TEXT_RE.source, 'g'), ' ')
    .replace(/<smiles\b[\s\S]*?<\/smiles>/gi, ' ')
    .replace(/\\mathrm\{([^{}]*)\}/g, '$1')
    .replace(/[\s$~{}\\]+/g, '')
    .toLowerCase()
}

/**
 * The card text with the scan pictures put back that the fresh split of the scan shows in this
 * question and the card lost ("In the given circuit …" without its circuit — 2012 P2 Q4). '' when
 * none. Pictures the card replaced with crops of the original page, or that repeat its option
 * crops, stay out.
 */
/** Words of a stem, used only to find where the printed question ends. */
function looseStemWords(text) {
  return String(text ?? '')
    .replace(new RegExp(FIGURE_IN_TEXT_RE.source, 'g'), ' ')
    .replace(/\$[^$]*\$/g, ' ')
    .replace(/[^A-Za-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 2)
}

/**
 * A scan split sometimes leaves the solution drawing inside the question text
 * (JEE Main 21 Jan 2026 Shift 2 Q25). A picture after the question, followed by
 * more working, belongs to the solution and must not be pasted onto the stem.
 */
function freshStemWithoutSolutionFigures(freshText, cardText, card) {
  const fresh = String(freshText ?? '')
  if (!FIGURE_IN_TEXT_RE.test(fresh)) return fresh
  const words = looseStemWords(cardText)
  const tail = words.slice(-4)
  if (tail.length < 3) return fresh
  const pattern = tail.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s\\S]{0,48}')
  const match = new RegExp(pattern, 'i').exec(fresh)
  if (!match) return fresh
  const end = match.index + match[0].length
  const after = fresh.slice(end)
  if (!new RegExp(FIGURE_IN_TEXT_RE.source).test(after)) return fresh
  const proseAfter = after
    .replace(new RegExp(FIGURE_IN_TEXT_RE.source, 'g'), ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (proseAfter.length < 24) return fresh
  // More question text after the picture means the picture belongs to the question.
  // Drop it only when that text is working the card's own solution holds.
  const solution = `${card?.solution ?? ''}\n${card?.solutionInstitute ?? ''}`
  const own = new Set(looseStemWords(solution).map((w) => w.toLowerCase()))
  const tailWords = looseStemWords(proseAfter).map((w) => w.toLowerCase())
  const shared = tailWords.filter((w) => own.has(w)).length
  const working =
    /\b(?:Ans|Sol)\.|∴|∵|\\therefore|\\Rightarrow/.test(proseAfter) ||
    (tailWords.length >= 3 && shared / tailWords.length >= 0.6)
  const solutionPictures = extractMathpixImageUrls(solution)
  return `${fresh.slice(0, end)}${after.replace(new RegExp(FIGURE_IN_TEXT_RE.source, 'g'), (token) => {
    const [url] = extractMathpixImageUrls(token)
    const inSolution = Boolean(url) && solutionPictures.some((p) => p === url || scanPictureMatchesCrop(url, p))
    return working || inSolution ? ' ' : token
  })}`
}

function stemMissingScanFigures(card, fresh, ocr = '') {
  if (!fresh || card?.adminEdited === true || card?.adminApproved === true || isMatrixGridCard(card)) return ''
  const have = String(card?.text ?? '')
  if (ORIGINAL_CROP_IN_TEXT_RE.test(have)) return ''
  const parts = [have, card?.passageText, ...(Array.isArray(card?.options) ? card.options : [])].map((p) => String(p ?? ''))
  // A scheme printed under "Sol." is often left inside the split question text. The card
  // already shows that drawing on the solution, so it is not a lost stem figure
  // (JEE Main 23 Jan 2026 Shift 2 Q66).
  const solutionParts = [card?.solution, card?.solutionInstitute].map((p) => String(p ?? ''))
  const scanText = freshStemWithoutSolutionFigures(fresh?.text, have, card)
  const mine = stemProse(have)
  const theirs = stemProse(scanText)
  if (mine.length < 30 || theirs.length < 30) return ''
  const probe = Math.min(60, mine.length, theirs.length)
  if (mine.slice(0, probe) !== theirs.slice(0, probe)) return ''
  const owned = new Set([...parts, ...solutionParts].flatMap((p) => [...extractMathpixImageUrls(p), ...officialPyqCropUrls(p)]))
  const ownedUrls = [...owned]
  const pictureAlreadyOnCard = (url) =>
    owned.has(url) || ownedUrls.some((have) => scanPictureMatchesCrop(url, have))
  const missing = [...scanText.matchAll(new RegExp(FIGURE_IN_TEXT_RE.source, 'g'))]
    .map((m) => m[0])
    .filter((token) => {
      const urls = extractMathpixImageUrls(token)
      return (
        urls.length > 0 &&
        urls.every((url) => !pictureAlreadyOnCard(url) && !bookletPictureIsAdvertisement(url, ocr))
      )
    })
  if (!missing.length) return ''
  const restored = `${have.trim()}\n${missing.join('\n')}`
  // Do not undo a joined whole-scheme crop by pasting the scan's cut pieces back
  // (2014 P2 Q37 peroxyester: five pieces → one box, then missing-fig restore used to
  // append the pieces again and re-flag "shown in pieces").
  if (!stemWithJoinedFigurePieces(have) && stemWithJoinedFigurePieces(restored)) {
    return ''
  }
  const kept = extractMathpixImageUrls(dropOptionFigureRepeatingStem({ ...card, text: restored }).text)
  const added = missing.filter((token) => extractMathpixImageUrls(token).every((url) => kept.includes(url)))
  return added.length ? `${have.trim()}\n${added.join('\n')}` : ''
}

function passageKey(q) {
  return String(q?.passageId || q?.passageGroup || '').trim()
}

/**
 * Each question under a paragraph carries its own copy of it. A copy that lost the paragraph's
 * figure (2023 P2 Q14, 2024 P2 Q14 and Q16) takes the copy of a sibling with the same words.
 * @returns {Map<number, string>} card index → the sibling's passage with the figure
 */
function passagesMissingSiblingFigure(questions) {
  /** @type {Map<string, number[]>} */
  const groups = new Map()
  questions.forEach((q, i) => {
    const key = passageKey(q)
    if (!key || !String(q?.passageText ?? '').trim()) return
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)?.push(i)
  })
  const out = new Map()
  for (const idx of groups.values()) {
    const withFigure = idx.find((i) => FIGURE_IN_TEXT_RE.test(String(questions[i].passageText)))
    if (withFigure == null) continue
    const best = String(questions[withFigure].passageText)
    for (const i of idx) {
      const q = questions[i]
      const own = [q.passageText, q.text, ...(Array.isArray(q.options) ? q.options : [])].join('\n')
      if (FIGURE_IN_TEXT_RE.test(own) || String(q.questionImage ?? '').trim()) continue
      if (wordRun(q.passageText) === wordRun(best)) out.set(i, best)
    }
  }
  return out
}

const ANSWER_CLAIMS = {
  from_paper: 'answer from the paper',
  manual: 'answer typed by hand',
  ai_generated: 'AI answer',
  hybrid_ai: 'AI answer',
  institute: 'answer from the institute solutions',
}

/** The card is labelled with an answer source and has no answer, so the fill step skips it and students see none. */
function answerLabelWithoutAnswer(q) {
  if (!Object.prototype.hasOwnProperty.call(ANSWER_CLAIMS, String(q?.answerSource ?? ''))) return false
  if (answerKeyOf(q).has || numericalAlternativesOf(q).length) return false
  const grid = q?.matrixAnswerKey
  if (grid && typeof grid === 'object' && Object.values(grid).some((row) => (Array.isArray(row) ? row.length : row != null && row !== ''))) {
    return false
  }
  return true
}

/**
 * The scan prints keys for this paper but none for this question, and the card still says its answer came
 * from the paper: it was carried over from an older split (2013 P2 Q60 kept the "ANSWER : A" printed for Q59).
 */
function answerClaimsUnprintedKey(q, fresh, items = []) {
  if (!fresh || q?.answerSource !== 'from_paper' || q?.answerFromOriginalPage === true || isMatrixGridCard(q)) return false
  if (fresh.answerSource === 'from_paper' || answerKeyOf(fresh).has) return false
  if (!items.some((item) => item?.answerSource === 'from_paper' && answerKeyOf(item).has)) return false
  const saved = answerKeyOf(q)
  const pageKey = String(q?.originalCompare?.printedAnswer ?? '').trim() || q?.pageAnswerKey
  if (saved.letters && sameAsPageKey(saved.letters, pageKey)) return false
  return saved.has
}

/**
 * Compare read this letter key on the original page (2025 P1 Q31: the scan lost "A", the page
 * prints it). The page's key does not change when the card's text is edited.
 * @param {number[]} letters
 * @param {unknown} printed
 */
function sameAsPageKey(letters, printed) {
  const page = [...String(printed ?? '').toUpperCase().replace(/[^A-D]/g, '')].sort().join('')
  return Boolean(page) && letters.map((i) => 'ABCD'[i] ?? '?').join('') === page
}

const PRINTED_KEY_SHARE = 0.5

/**
 * No answer on the card, while the scan reads printed keys for most of the paper: the scan lost this
 * one (an "ANSWER : A" at the foot of a page — 2013 P1 Q2, Q8, Q12–15). Compare reads it from the
 * original page; once Compare saw no key printed there, the card is left for Hybrid AI.
 */
function printedKeyMissing(q, fresh, items = []) {
  if (!q || isMatrixGridCard(q) || answerKeyOf(q).has || numericalAlternativesOf(q).length) return false
  if (fresh && answerKeyOf(fresh).has) return false
  const keyed = items.filter((item) => item?.answerSource === 'from_paper' && answerKeyOf(item).has).length
  if (keyed < 5 || keyed < items.length * PRINTED_KEY_SHARE) return false
  return officialPyqCurrentCompare(q)?.printedAnswer !== ''
}

/** 1-based numbers of the cards whose printed answer the scan lost (see printedKeyMissing). @param {any} paper */
export function officialPyqPrintedKeyMissingGoTo(paper) {
  const questions = Array.isArray(paper?.questions) ? paper.questions : []
  const ocr = stripHindiOcr(getOfficialPyqPendingOcrText(paper?.id) || paper?.preparedText)
  const items = freshCardsFromOcr(ocr)
  const out = []
  questions.forEach((q, i) => {
    if (!q || isOfficialPyqPlaceholder(q) || q.adminApproved === true) return
    if (printedKeyMissing(q, freshCardFor(questions, i, ocr), items)) out.push(i + 1)
  })
  return out
}

const HAND_SOLUTION_SOURCES = new Set(['manual', 'admin_edit'])
const SOLUTION_CUE_RE = /\\therefore|\b(?:Hence|Therefore|Thus|we get|we have)\b/
const LONG_OPTION_CHARS = 350

function cardLockedAsHandEdit(q) {
  return q?.adminEdited === true && !officialPyqCardIsMachineEdited(q)
}

function solutionIsHandWritten(q) {
  if (officialPyqCardIsMachineEdited(q)) return false
  return q?.adminEdited === true || HAND_SOLUTION_SOURCES.has(String(q?.solutionSource ?? ''))
}

const squashSpace = (text) => String(text ?? '').replace(/\s+/g, ' ').trim()

/** "… Ans. (B) Sol. …" saved inside the stem: the question part and the printed answer / solution. */
function printedSolutionInStem(q) {
  if (q?.adminEdited === true || isMatrixGridCard(q)) return null
  const cut = cutPrintedSolutionTail(q?.text)
  if (cut?.head.trim()) {
    const read = readPrintedAnswerAndSolution(cut.tail)
    if (read.solution || read.answer?.answerSource === 'from_paper') {
      return {
        head: cut.head.replace(/\n\s*\\item\s*\[\s*\]\s*$/i, '').trimEnd(),
        ...read,
      }
    }
  }
  // Sol. chrome already stripped; worked steps still match the saved solution (2023 P1 Q13).
  const overlapHead = peelMatchingSolutionProseFromStem(q?.text, q?.solution)
  if (overlapHead) {
    return {
      head: overlapHead,
      solution: String(q?.solution ?? '').trim() || undefined,
      answer: { answerSource: 'unknown', answerConfidence: 0 },
    }
  }
  return null
}

function optionsWithoutSolutionText(q) {
  if (q?.adminEdited === true || !Array.isArray(q?.options)) return null
  let changed = false
  const options = q.options.map((opt) => {
    const text = String(opt ?? '')
    const cut = text.replace(OPTION_SOLUTION_TAIL_RE, '').trimEnd()
    if (cut === text.trimEnd() || !cut.trim()) return opt
    changed = true
    return cut
  })
  return changed ? options : null
}

function optionReadsLikeSolution(q) {
  return (Array.isArray(q?.options) ? q.options : []).some((opt) => {
    const text = String(opt ?? '')
    return text.length > LONG_OPTION_CHARS && SOLUTION_CUE_RE.test(text)
  })
}

/** Strip a glued printed key at the Sol. start ("2.35 or 2.36", "$\\mathbf{2.30}$"). */
function stripLeadingPrintedKeyPrefix(text) {
  return String(text ?? '')
    .replace(
      /^\s*(?:\$\\mathbf\{[^}]+\}\$\s*|\{\\mathbf\{[^}]+\}\}\s*|\\mathbf\{[^}]+\}\s*|\(?\s*-?\d+(?:\.\d+)?(?:\s*(?:or|OR|to|–|-)\s*-?\d+(?:\.\d+)?)?\s*\)?\s+)/,
      '',
    )
    .replace(/^\s*\[Reaction Scheme[^\]]*\]\s*/i, '')
}

function normalizeSolutionCompareText(text) {
  // Heal turns ![](cdn…) into \\includegraphics{…} and peels empty figure shells;
  // that is markup cleanup, not a rewritten solution. Itemize answer labels and
  // $ vs $$ drift are also markup, not a different Sol. (2022 P1 Q10/Q15/Q52).
  // Leading answer-key digits / \\mathrm / \\dfrac / \\le drift are the same Sol.
  // (2022 P1 Q1 / Phys Q19–22).
  return squashSpace(
    stripEmptyFigureShells(normalizeBrokenMathpixGraphics(stripLeadingPrintedKeyPrefix(String(text ?? ''))))
      .replace(/\\item\s*\[[^\]]*\]\s*/gi, ' ')
      .replace(/\\mathrm\{([^}]*)\}/g, '$1')
      .replace(/\\mathbf\{([^}]*)\}/g, '$1')
      .replace(/\\text\{([^}]*)\}/g, '$1')
      .replace(/\\dfrac\b/g, '\\frac')
      .replace(/\\leqslant\b|\\leq\b/g, '\\le')
      .replace(/\\geqslant\b|\\geq\b/g, '\\ge')
      .replace(/\$+/g, ' '),
  )
}

function sameSolutionCropSet(a, b) {
  const ua = [...extractMathpixImageUrls(a)].sort()
  const ub = [...extractMathpixImageUrls(b)].sort()
  if (!ua.length || ua.length !== ub.length) return false
  return ua.every((u, i) => u === ub[i])
}

/** True when saved/fresh Sol. share enough prose that they are the same worked answer. */
function sameSolutionBody(saved, printed) {
  const a = normalizeSolutionCompareText(saved)
  const b = normalizeSolutionCompareText(printed)
  if (!a || !b) return false
  if (a === b) return true
  // One is a cleaned / truncated form of the other (bleed stripped).
  if (a.length >= 40 && b.length >= 40 && (a.includes(b) || b.includes(a))) return true
  const wa = proseWords(a)
  const wb = proseWords(b)
  if (wa.length < 4 || wb.length < 4) return false
  const setB = new Set(wb.map((w) => w.toLowerCase()))
  const hit = wa.filter((w) => setB.has(w.toLowerCase())).length
  const need = Math.max(4, Math.ceil(0.45 * Math.min(wa.length, wb.length)))
  return hit >= need
}

/**
 * A scan with a lost solution page lets the next subject's "5." attach to this card
 * (2022 P1 Phys Q5, key 0.52, got Chem Q5's 2.385 g working). A printed working that
 * never reaches the card's own numeric key belongs to another question.
 */
function printedSolutionMissesNumericKey(q, printed) {
  const key = Number(q?.correctNumerical ?? q?.correctInteger)
  if (q?.correctNumerical == null && q?.correctInteger == null) return false
  if (!Number.isFinite(key)) return false
  const nums = (String(printed).match(/-?\d+(?:\.\d+)?/g) || []).map(Number).filter(Number.isFinite)
  if (nums.length < 3) return false
  const near = (n) => Math.abs(n - key) <= Math.max(0.011, Math.abs(key) * 0.01)
  return !nums.some(near)
}

export function printedSolutionWasChanged(q, fresh) {
  if (!fresh || fresh.solutionSource !== 'from_paper' || !String(fresh.solution ?? '').trim()) return false
  if (solutionIsHandWritten(q) || q?.adminApproved === true) return false
  // Booklet OCR reprints every subject as Q.1… A scan split that matches only the printed
  // number puts Physics Sol. on Chemistry / Maths (2021 P2). Keep the institute Sol.
  if (String(q?.solutionSource ?? '') === 'institute' && String(q?.solution ?? '').trim()) return false
  const saved = String(q?.solution ?? '')
  const printed = String(fresh.solution ?? '')
  // OCR chrome like `\item[]` normalizes to empty — not a real printed Sol. to put back
  // onto an honest empty card (2023 P2 Chem Q1 / continuous Q35).
  if (!normalizeSolutionCompareText(printed)) return false
  if (!saved.trim()) return !printedSolutionMissesNumericKey(q, printed)
  // A page correction that already cleared the blank boxes must not be swapped
  // back for the scan solution that still has them (2019 P2 Q38).
  if (savedTextIsCleanerThan(saved, printed)) return false
  if (normalizeSolutionCompareText(saved) === normalizeSolutionCompareText(printed)) return false
  // Same Mathpix crops after heal (stem-span vs end-section layout) — keep as printed.
  if (sameSolutionCropSet(saved, printed)) return false
  // Printed `<smiles>` / scan figures replaced by original-page crops (`/original/crops/`) is the
  // desired repair, not a rewrite — never put them back over the printed drawing crops (2024 P2 Q41).
  if (
    /\/original\/crops\//i.test(saved) &&
    (/<smiles>/i.test(printed) || [...extractMathpixImageUrls(printed)].some((u) => !/\/original\/crops\//i.test(u)))
  ) {
    return false
  }
  // Dollar / aligned wrap, or stripping glued answer-key / next-Q Sol. bleed, is not a rewrite.
  try {
    const tidy = (s) => {
      const cleaned = cleanInstituteSolutionBody(s) || s
      return healInstituteSolutionMath(wrapBareLatexRuns(healInstituteSolutionMath(cleaned)))
    }
    const tidySaved = tidy(saved)
    const tidyPrinted = tidy(printed)
    if (normalizeSolutionCompareText(tidySaved) === normalizeSolutionCompareText(tidyPrinted)) return false
    if (sameSolutionBody(tidySaved, tidyPrinted) || sameSolutionBody(saved, printed)) return false
    // Fresh OCR glued another subject's Sol. (Phys card + Chem reaction scheme).
    // Near-zero word overlap means a bad attach — keep the saved from_paper Sol.
    const wa = proseWords(normalizeSolutionCompareText(tidySaved || saved))
    const wb = proseWords(normalizeSolutionCompareText(tidyPrinted || printed))
    if (wa.length >= 4 && wb.length >= 4) {
      const setB = new Set(wb.map((w) => w.toLowerCase()))
      const hit = wa.filter((w) => setB.has(w.toLowerCase())).length
      if (hit < 2) return false
    }
  } catch {
    /* compare raw forms above */
  }
  return true
}

function keyLineSavedAsSolution(q) {
  return !solutionIsHandWritten(q) && solutionIsOnlyPrintedKeyLine(q?.solution)
}

/** Printed answer / solution text in the wrong place, or a printed solution that was replaced. */
function printedSolutionReason(q, fresh) {
  if (keyLineSavedAsSolution(q)) return 'The saved solution is only the printed answer line; it is cleared so Hybrid AI can write a solution'
  if (printedSolutionInStem(q)) return 'Printed answer or solution text is inside the question; it is moved to the solution'
  if (optionsWithoutSolutionText(q)) return 'An option holds printed answer or solution text; it is removed from the option'
  if (printedSolutionWasChanged(q, fresh)) return 'The solution printed on the paper was changed; it is put back'
  if (optionReadsLikeSolution(q)) return 'An option is very long and reads like a solution. Check the options against the paper'
  return ''
}

function withPrintedSolutionRepaired(q, fresh) {
  let next = q
  if (keyLineSavedAsSolution(next)) {
    const { solution: _solution, solutionSource: _source, ...rest } = next
    next = rest
  }
  const inStem = printedSolutionInStem(next)
  if (inStem) {
    next = { ...next, text: inStem.head }
    if (inStem.solution && !solutionIsHandWritten(next) && next.solutionSource !== 'from_paper') {
      next = { ...next, solution: inStem.solution, solutionSource: 'from_paper' }
    }
    if (inStem.answer?.answerSource === 'from_paper' && !answerKeyOf(next).has) next = withPrintedKey(next, inStem.answer)
  }
  const options = optionsWithoutSolutionText(next)
  if (options) next = { ...next, options }
  if (printedSolutionWasChanged(next, fresh)) {
    let printed = String(fresh.solution ?? '')
    try {
      printed = healInstituteSolutionMath(wrapBareLatexRuns(healInstituteSolutionMath(printed)))
    } catch {
      /* keep printed scan text */
    }
    next = { ...next, solution: printed || fresh.solution, solutionSource: 'from_paper' }
  } else if (
    fresh &&
    fresh.solutionSource === 'from_paper' &&
    String(fresh.solution ?? '').trim().length > 40 &&
    !solutionIsHandWritten(next) &&
    (/^\(?\s*[A-DORS]\s*\)?$/i.test(String(next.solution ?? '').trim()) ||
      solutionIsOnlyPrintedKeyLine(next.solution) ||
      (String(next.solution ?? '').trim().length > 0 &&
        String(next.solution ?? '').trim().length < 12 &&
        /\\includegraphics|!\[[^\]]*\]\(|cdn\.mathpix/i.test(String(fresh.solution ?? ''))))
  ) {
    // "(S)" / bare key left as the solution while the scan has a worked (or figure) Sol.
    let printed = String(fresh.solution ?? '')
    try {
      printed = healInstituteSolutionMath(wrapBareLatexRuns(healInstituteSolutionMath(printed)))
    } catch {
      /* keep printed scan text */
    }
    next = { ...next, solution: printed || fresh.solution, solutionSource: 'from_paper' }
  }
  return next
}

/** Hybrid AI answered differently from the printed key; the printed answer stays, the admin is told. */
/** Confirmed facts stamp every card's type, so a type the scan contradicts fails the paper. */
function withAdminFactsScanNote(result, paper, ocr) {
  const lines = adminFactsDisagreeWithScan(paper?.adminFacts, ocr)
  if (!lines.length) return result
  return { ...result, passed: false, lines: [...result.lines, ...lines] }
}

function withAnswerDisagreementNote(result, questions) {
  const nums = questions
    .map((q, i) => (q && !isOfficialPyqPlaceholder(q) && q.hybridAnswerDisagrees ? i + 1 : 0))
    .filter(Boolean)
  if (!nums.length) return result
  const line = `Go to Q ${nums.join(', ')}. Hybrid AI got a different answer from the printed key; the printed answer is kept. Please check.`
  return { ...result, lines: [...result.lines, line] }
}

/** Institute solutions that differ from the official key, and stems that differ from the institute's copy. */
function withBookletPlacementNotes(result, paper, ocr, questions) {
  if (!ocrLooksLikeInstituteSolutionsBooklet(ocr)) return result
  const filled = (Array.isArray(questions) ? questions : []).filter(
    (q) => q && !isOfficialPyqPlaceholder(q) && String(q?.text ?? '').trim(),
  )
  const lines = [...(Array.isArray(result?.lines) ? result.lines : [])]
  const heads = []
  for (const line of String(ocr ?? '').split(/\n/)) {
    const probe = line.replace(/^\\(?:sub)*section\*?\{([\s\S]*)\}$/, '$1').trim()
    const name = /PART\s*[-\u2013\u2014]?\s*(?:IV|I{1,3}|[1-4])\s*[:.\-\u2013\u2014]\s*(PHYSICS|CHEMISTRY|MATHEMATICS)/i.exec(probe)
    const bare = /^(PHYSICS|CHEMISTRY|MATHEMATICS)$/i.exec(probe)
    // First subject named at the end of the booklet title ("… (PAPER-2) Mathematics", 2024 P2).
    const titled = /\bPAPER\s*[-\u2013]?\s*\d\s*\)?\s*[:.\-\u2013]?\s*(PHYSICS|CHEMISTRY|MATHEMATICS)$/i.exec(probe)
    const subject = String(name?.[1] || bare?.[1] || titled?.[1] || '').toLowerCase()
    if (subject && !heads.includes(subject)) heads.push(subject)
  }
  // FIITJEE page headers name the order ("…-2023-Paper-2-MPC-21"); the first subject's heading
  // often sits inside the title line and is not read (2023 P2 starts with Mathematics).
  const pageCode = /Paper\s*-\s*\d\s*-\s*([PCM])([PCM])([PCM])\b/i.exec(String(ocr ?? ''))
  if (pageCode && new Set(pageCode.slice(1, 4).map((c) => c.toUpperCase())).size === 3) {
    const bySymbol = { P: 'physics', C: 'chemistry', M: 'mathematics' }
    heads.splice(0, heads.length, ...pageCode.slice(1, 4).map((c) => bySymbol[c.toUpperCase()]))
  }
  if (heads.length >= 2) {
    const have = new Set(filled.map((q) => String(q?.subject ?? '').trim().toLowerCase()).filter(Boolean))
    const missing = heads.filter((s) => !have.has(s))
    const first = String(filled[0]?.subject ?? '').trim().toLowerCase()
    // When Mathpix skips the first subject's heading (often inside the cover title, 2024 P2),
    // `heads` only has the 2nd and 3rd subjects (e.g. Physics, Chemistry) while the paper has
    // all 3 subjects starting with the omitted 1st subject (Mathematics). Accept that order.
    const omittedFirstHeading =
      heads.length === 2 &&
      !missing.length &&
      have.size === 3 &&
      first &&
      !heads.includes(first)
    if (missing.length || (first && first !== heads[0] && !omittedFirstHeading && !jeeMainFollowsPrintedNumbering(paper, filled))) {
      const label = { physics: 'Physics', chemistry: 'Chemistry', mathematics: 'Mathematics' }
      lines.push(
        `Booklet order is ${heads.map((s) => label[s] || s).join(', ')}. This paper starts with ${label[first] || first || 'no subject'}${missing.length ? ` and is missing ${missing.map((s) => label[s] || s).join(', ')}` : ''}. Do not approve.`,
      )
    }
  }
  const passed = result?.passed === true && lines.length === (result?.lines || []).length
  return { ...result, lines, passed }
}

function withInstituteNotes(result, questions) {
  const lines = instituteQualityLines(questions, isOfficialPyqPlaceholder)
  return lines.length ? { ...result, lines: [...result.lines, ...lines] } : result
}

function stemLeakReason(q, fresh, items, ocr = '') {
  const foreign = listRowsFromAnotherQuestion(q, fresh, items)
  if (foreign) {
    const n = Number(items[foreign.source]?.printedNumber) || foreign.source + 1
    return `List rows of printed question ${n} are inside this card; the scan's lists are put back`
  }
  if (stemWithoutOptionPictures(q, fresh)) return 'The option pictures are repeated inside the question text; they are removed'
  const choices = optionLinesFromAnotherQuestion(q, fresh, items)
  if (choices) {
    const n = Number(items[choices.source]?.printedNumber) || choices.source + 1
    return `The options of printed question ${n} are inside this card's text; they are removed`
  }
  const figure = figureFromAnotherQuestion(q, fresh, items)
  if (figure) {
    const n = Number(items[figure.source]?.printedNumber) || figure.source + 1
    return `The picture of printed question ${n} is on this card; the scan's own picture is put back`
  }
  return matchListReason(q, fresh, items, ocr)
}

/** "4/4" for a card whose lists read as four and four rows; '' when no lists are read. */
function listShape(q) {
  const parsed = parseMatchingListForDisplay(q?.text, q?.options)
  return parsed ? `${parsed.listI?.length ?? 0}/${parsed.listII?.length ?? 0}` : ''
}

const fullLists = (shape) => /^(?:[2-9])\/(?:[2-9])$/.test(shape)

const rowKey = (text) =>
  String(text ?? '')
    .replace(/\\(?:left|right|mathrm|mathbf|text|textbf)\b/g, '')
    .replace(/[\s${}~]/g, '')
    .toLowerCase()

/**
 * Two or more list rows the scan prints under other questions, while the scan's own card reads
 * as two full lists (2014 P2 Q60 showed Q57's List-I and Q1's option pictures). A different
 * row count alone is no proof: the fresh split of an older scan is often the worse one.
 */
function listsDifferFromScan(q, fresh, items) {
  if (!fresh || !Array.isArray(items) || !/(?:List|Column)\s*[-–]?\s*I/i.test(String(fresh.text ?? ''))) return false
  if (!fullLists(listShape(fresh))) return false
  const parsed = parseMatchingListForDisplay(q?.text, q?.options)
  const own = rowKey([fresh.text, ...(fresh.options || [])].join(' '))
  const others = items
    .filter((other) => other && other !== fresh)
    .map((other) => rowKey([other.text, ...(other.options || [])].join(' ')))
  const foreign = [...(parsed?.listI || []), ...(parsed?.listII || [])].filter((row) => {
    const body = rowKey(row.text)
    return body.length >= 6 && !own.includes(body) && others.some((text) => text.includes(body))
  })
  return foreign.length >= 2
}

/** Answer codes without P–S, list rows read wrong, or lists unlike the scan's (2014 P2 Q37–Q40, Q57–Q60). */
function matchListReason(q, fresh, items, ocr = '') {
  if (codeOptionsAsPairs(q?.options, q?.text)) {
    return 'The answer codes are shown without P, Q, R, S; they are written as P-1, Q-2, …'
  }
  const tidy = tidyMatchListCard(q)
  if (tidy !== q && fullLists(listShape(tidy)) && listShape(tidy) !== listShape(q)) {
    return 'The list rows are not read right (row labels or List headings); they are put right'
  }
  if (withoutRepeatedListTwoText(q?.text) !== String(q?.text ?? '')) return 'List-II is printed twice on this card; the copy is removed'
  if (listsDifferFromScan(q, fresh, items)) return "List rows of other questions are on this card; the scan's lists are put back"
  if (withoutHeadingOnRowLabel(q?.text) !== String(q?.text ?? '')) return 'A List heading is printed inside a list row; it is removed'
  if (scanListsWhenLayoutBroken(q, fresh)) return "The List-I / List-II rows are broken on this card; the scan's lists are put back"
  if (matchListPaperAlignmentBroken(q, ocr)) {
    return 'List-I row pictures sit after the table or on List-II while the rows still show typed text; paper alignment is put back'
  }
  return ''
}

/** Tidied lists and written-out codes; the scan's lists on a card nobody edited when it shows other questions' rows. */
function withMatchListsRepaired(q, fresh, items, ocr = '') {
  let next = q
  if (codeOptionsAsPairs(next.options, next.text)) next = tidyMatchListCard(next)
  const tidy = tidyMatchListCard(next)
  if (tidy !== next && fullLists(listShape(tidy)) && listShape(tidy) !== listShape(next)) next = tidy
  const once = withoutRepeatedListTwoText(next.text)
  if (once !== String(next.text ?? '')) next = { ...next, text: once }
  if (next.adminEdited !== true && listsDifferFromScan(next, fresh, items)) {
    next = { ...next, text: String(fresh.text ?? '') }
    const pairs = codeOptionsAsPairs(next.options, next.text)
    if (pairs) next = { ...next, options: pairs }
  }
  const unheaded = withoutHeadingOnRowLabel(next.text)
  if (unheaded !== String(next.text ?? '')) next = { ...next, text: unheaded }
  const scanLists = scanListsWhenLayoutBroken(next, fresh)
  if (scanLists) next = scanLists
  // Paper row crops dumped after the table / KaTeX where OCR has figures — put List-I back.
  if (matchListPaperAlignmentBroken(next, ocr) || matchListPaperAlignmentBroken(next, '')) {
    const aligned = enrichMatchListsFromOcr(next, ocr)
    if (aligned && String(aligned.text ?? '') !== String(next.text ?? '')) next = aligned
  }
  return next
}

/**
 * The scan's lists on a card nobody edited whose List-I / List-II layout is broken (rows emptied,
 * a row lost) while the scan's own card lays out cleanly (2024 P1 Q50). null otherwise.
 */
function scanListsWhenLayoutBroken(q, fresh) {
  if (!fresh || q?.adminEdited === true || !/(?:List|Column)\s*[-–]?\s*I/i.test(String(fresh.text ?? ''))) return null
  if (!officialPyqMatchListLayoutProblems(q).length) return null
  const text = withoutHeadingOnRowLabel(fresh.text)
  const pairs = codeOptionsAsPairs(q.options, text)
  const candidate = { ...q, text, ...(pairs ? { options: pairs } : {}) }
  return officialPyqMatchListLayoutProblems(candidate).length ? null : candidate
}

/** Lowest-priority damage: shown only when nothing else is wrong with the card. */
function chapterReason(q) {
  return chapterIsNotAName(q) ? 'The chapter field holds question text, not a chapter name; it is reset' : ''
}

/** The scan's own text replaces foreign list rows on a card nobody edited; an edited card only loses the foreign rows. */
function withStemLeaksRepaired(q, fresh, items, ocr = '') {
  let next = q
  const foreign = listRowsFromAnotherQuestion(next, fresh, items)
  if (foreign) {
    const text = next.adminEdited === true ? withoutForeignListRows(next.text, foreign.lines) : String(fresh.text ?? '')
    if (text) next = { ...next, text }
  }
  const stem = stemWithoutOptionPictures(next, fresh)
  if (stem) next = { ...next, text: stem }
  const choices = optionLinesFromAnotherQuestion(next, fresh, items)
  if (choices) next = { ...next, text: withoutForeignListRows(next.text, choices.lines) }
  const figure = figureFromAnotherQuestion(next, fresh, items)
  if (figure) next = { ...next, text: String(next.text).split(figure.url).join(figure.replacement) }
  next = withMatchListsRepaired(next, fresh, items, ocr)
  if (chapterIsNotAName(next)) next = { ...next, chapter: 'General' }
  return next
}

/** Scan leftovers the scan itself settles: its marker in front of the text, the options repeated in the stem, two options in one box. */
function scanTidyReason(q, ocr) {
  if (stemWithoutPrintedNumber(q, ocr)) return 'The card text starts with its printed question number'
  if (choicesLeftInStem(q)) {
    return 'The answer choices are inside the question text and the option boxes hold its drawings; they are put back'
  }
  if (stemWithoutOwnOptionLines(q)) return 'The options are repeated inside the question text; they are removed'
  if (gluedOptionsSplit(q)) return 'Two options are glued together in one box; they are split into two'
  if (stemWithoutRepeatedPictures(q?.text)) return 'A picture is shown twice on this card; the extra copy is removed'
  if (stemWithFigureCaptionCase(q?.text)) {
    return 'A figure caption reads like an option letter, (A) for Figure (a); it is corrected'
  }
  if (stemWithoutScanPlaceholders(q?.text) || stemWithoutScanPlaceholders(q?.passageText)) {
    return 'The scan’s “[Figure]” placeholder is on the card; it is removed'
  }
  if (stemWithoutHeadingBraces(q?.text) || stemWithoutHeadingBraces(q?.passageText)) {
    return 'A piece of a page heading (“{” or “{SECTION II :”) is left at the end of the question; it is removed'
  }
  if (stemWithJoinedFigurePieces(q?.text) || stemWithJoinedFigurePieces(q?.passageText)) {
    return 'A drawing is shown in pieces with its words as loose text between them; it is shown as one picture'
  }
  if (stemWithoutGraphAxisLeftovers(q?.text) || stemWithoutGraphAxisLeftovers(q?.passageText)) {
    return 'A graph’s axis label or a stray letter is loose text between the list rows; it is removed'
  }
  if (withEnglishSpacing(q, ocr) !== q) return 'Words are glued together (“whichpasses”, “,as”); the spaces are put back'
  if (withStructuredListLinesRestored(q) !== q) {
    return 'Statement-I / Statement-II rows, or a vertical list, were one paragraph; paper line breaks are put back'
  }
  return ''
}

/**
 * Box-I…IV inventory / pandemic-style count lists: OCR often glues paper lines into one
 * paragraph. Put the newlines back on text/passage so quality heal matches MathText preview.
 */
/** A solution matrix that dropped the last printed row gets that row back from the question. */
function withSolutionMatrixRowRestored(q) {
  if (!q || typeof q !== 'object') return q
  const stem = String(q.text ?? '')
  let next = q
  for (const key of ['solution', 'solutionInstitute']) {
    if (typeof q?.[key] !== 'string') continue
    const fixed = restoreMissingSolutionMatrixRow(q[key], stem)
    if (fixed !== q[key]) next = { ...next, [key]: fixed }
  }
  return next
}

function withStructuredListLinesRestored(q) {
  if (!q || typeof q !== 'object') return q
  const fix = (raw) => {
    const s = String(raw ?? '')
    if (!s.trim()) return s
    const restored = restoreVerticalStatisticListLines(s)
    if (restored === s || !keepStructuredQuestionLines(restored)) return s
    return restored.replace(/[^\S\n]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
  }
  let next = q
  for (const key of ['text', 'passageText']) {
    if (typeof q?.[key] !== 'string') continue
    const fixed = fix(q[key])
    if (fixed !== q[key]) next = { ...next, [key]: fixed }
  }
  return next
}

/** The card with the scan's lost spaces put back in its text, passage and options (the same card when none). */
function withEnglishSpacing(q, ocr) {
  const fix = (s) => {
    const spaced = withSpaceAfterComma(s) || String(s ?? '')
    return withGluedWordsSplit(spaced, ocr) || spaced
  }
  let next = q
  for (const key of ['text', 'passageText']) {
    if (typeof q?.[key] !== 'string') continue
    const fixed = fix(q[key])
    if (fixed !== q[key]) next = { ...next, [key]: fixed }
  }
  if (Array.isArray(q?.options)) {
    const options = q.options.map((opt) => (typeof opt === 'string' ? fix(opt) : opt))
    if (options.some((opt, i) => opt !== q.options[i])) next = { ...next, options }
  }
  return next
}

/** The same drawing check as the alert list, so a card cannot pass while it shows raw code. */
function drawnReason(q) {
  const problem = officialPyqDrawnProblems(q)[0]
  if (problem) return `On screen, ${problem}`
  if (overlappingOriginalCropUrls(q)) {
    return 'Two cropped pictures on this card overlap on the original page (one crop includes another diagram); re-crop them separately'
  }
  if (originalCropIsPageFooter(q)) {
    return 'A cropped picture is the page footer, not the printed drawing; it is cut again from the original page'
  }
  if (solutionIsOnlyScanPicture(q)) {
    return 'The solution picture is still the scan crop; it is put back from the original page'
  }
  return listLayoutDropsPicture(q) ? 'On screen, a picture on the card is not drawn by the List-I / List-II layout' : ''
}

/** A crop whose top is already in the footer band is the publisher line, not the drawing (2019 P2 Chem Q8). */
export function originalCropIsPageFooter(q) {
  if (cardHasConfirmedFooterCrop(q)) return true
  const fields = [
    { text: String(q?.text ?? ''), solution: false },
    { text: String(q?.passageText ?? ''), solution: false },
    { text: String(q?.solution ?? ''), solution: true },
    ...(Array.isArray(q?.options) ? q.options.map((o) => ({ text: String(o ?? ''), solution: false })) : []),
  ]
  const re = /\/api\/official-pyq\/original\/crops\/[^?\s})"]+\?([^}\s)"]+)/g
  for (const field of fields) {
    for (const m of field.text.matchAll(re)) {
      const params = new URLSearchParams(m[1])
      const y0 = Number(params.get('y0'))
      const y1 = Number(params.get('y1'))
      // The printed Sol. locator starts at the printed "Sol." and stops above the footer.
      // A solution may begin on the last line of a page and continue on the next (2019 P1 Q8).
      const printedSolution =
        field.solution &&
        (isPrintedSolutionCrop(q, m[0]) ||
          params.get('printed_solution') === '1' ||
          q?.editSource === 'auto_printed_solution_crop' ||
          q?.autoFix?.source === 'auto_printed_solution_crop')
      const verifiedAboveFooter =
        Array.isArray(q?.footerSafeCropUrls) && q.footerSafeCropUrls.includes(m[0])
      if (printedSolution && y1 > y0 && (y1 <= 0.92 || verifiedAboveFooter)) continue
      if (Number.isFinite(y0) && y0 >= 0.85) return true
    }
  }
  return false
}

/** Solution pictures are Mathpix scan crops with no working beside them. */
export function solutionIsOnlyScanPicture(q) {
  const sol = String(q?.solution ?? '')
  if (!/cdn\.mathpix\.com/i.test(sol) || /\/original\/crops\//i.test(sol)) return false
  const rest = sol
    .replace(/\\includegraphics(?:\[[^\]]*\])?\{[^}]+\}/g, '')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
    .replace(/\bSol\.?\b/gi, '')
    .trim()
  return rest.length < 8
}

/** Two /original/crops/ URLs on the same page whose boxes overlap by >= 35% of the smaller box (2025 P1 Q30). */
export function overlappingOriginalCropUrls(q) {
  const blob = [String(q?.text ?? ''), ...(Array.isArray(q?.options) ? q.options.map((o) => String(o ?? '')) : [])].join('\n')
  const boxes = []
  const re = /\/api\/official-pyq\/original\/crops\/[^?\s})"]+\?([^}\s)"]+)/g
  for (const m of blob.matchAll(re)) {
    const params = new URLSearchParams(m[1])
    const page = Number(params.get('page'))
    const x0 = Number(params.get('x0'))
    const y0 = Number(params.get('y0'))
    const x1 = Number(params.get('x1'))
    const y1 = Number(params.get('y1'))
    if (Number.isFinite(page) && Number.isFinite(x0) && Number.isFinite(y0) && Number.isFinite(x1) && Number.isFinite(y1) && x1 > x0 && y1 > y0) {
      boxes.push({ page, x0, y0, x1, y1 })
    }
  }
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i]
      const b = boxes[j]
      if (a.page !== b.page) continue
      const ix = Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0))
      const iy = Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0))
      const minArea = Math.min((a.x1 - a.x0) * (a.y1 - a.y0), (b.x1 - b.x0) * (b.y1 - b.y0))
      if (minArea > 0 && (ix * iy) / minArea >= 0.35) return true
    }
  }
  return false
}

/** The review page draws match cards as two lists; every picture on the card must still show (2014 P2 Q17, Q19). */
function listLayoutDropsPicture(q) {
  const text = sanitizeStemForDisplay(String(q?.text ?? ''), q?.options)
  const pictures = extractMathpixImageUrls(text)
  if (!pictures.length) return false
  const parsed = parseMatchingListForDisplay(text, q?.options)
  if (!parsed?.listI?.length) return false
  const drawn = new Set(
    [parsed.intro, parsed.outro, ...parsed.listI.map((row) => row?.text), ...(parsed.listII || []).map((row) => row?.text)]
      .flatMap((t) => extractMathpixImageUrls(String(t ?? ''))),
  )
  return pictures.some((url) => !drawn.has(url))
}

function pictureCount(text) {
  const s = String(text ?? '')
  const md = (s.match(/!\[[^\]]*\]\(/g) || []).length
  const ig = (s.match(/\\includegraphics/g) || []).length
  const crops = (s.match(/\/original\/crops\//g) || []).length
  return Math.max(md, ig, crops)
}

function optionWords(opts) {
  return (Array.isArray(opts) ? opts : [])
    .join(' ')
    .replace(/\\includegraphics(?:\[[^\]]*\])?\{[^}]*\}|!\[[^\]]*\]\([^)]*\)|https?:\/\/\S+|\/api\/\S+/gi, ' ')
    .replace(/\\[a-z]+/gi, ' ')
    .toLowerCase()
    .match(/[a-z]{5,}/g)
}

/** Reading a whole booklet is slow, and every card asks for the same one. Results are only read. */
const bookletOf = memoizeText((scan) => readInstituteSolutions(scan), { max: 3 })

/** Booklet card drifted from the stored solutions OCR: wrong options, flat vectors, lost drawings. */
export function instituteBookletMismatchReason(q, ocr) {
  const scan = String(ocr ?? '')
  if (scan.length < 80) return ''
  const text = String(q?.text ?? '')
  const opts = Array.isArray(q?.options) ? q.options.map((o) => String(o ?? '')) : []
  const type = String(q?.questionType ?? '')
  const matchCard =
    /matrix_match|matching/.test(type) ||
    /\bList-I\b/i.test(text) ||
    (/\bColumn\s*[-–]?\s*I\b/i.test(text) && /\bColumn\s*[-–]?\s*II\b/i.test(text))
  const figures = matchCard ? null : unlabeledFigureOptions(text)
  if (figures) {
    const have = opts.join('\n')
    const already = figures.options.every((opt) => have.includes(opt.replace(/^\\includegraphics\{|\}$/g, '')))
    const cropped = opts.filter((o) => /\\includegraphics|cdn\.mathpix|\/original\/crops\//i.test(o)).length >= 4
    // Four text choices ("P", "Q", "R", "S") with the ask printed after the drawings: the drawings are the
    // reaction scheme, not the options (2025 P2 Chem Q3).
    const textChoices =
      opts.length === 4 && opts.every((o) => o.trim() && !/\\includegraphics|!\[|cdn\.mathpix|<smiles>/i.test(o))
    const figs = [...text.matchAll(/!\[[^\]]*\]\([^)]*\)|\\includegraphics(?:\[[^\]]*\])?\{[^}]*\}/g)]
    const lastFig = figs[figs.length - 1]
    const askAfter = lastFig
      ? (text.slice((lastFig.index ?? 0) + lastFig[0].length).replace(/\$[^$]*\$/g, ' ').match(/[A-Za-z]{2,}/g) || []).length >= 4
      : false
    // Four labelled structures (I, II, III, IV) in the stem with four text options comparing them (2019 P1 Chem Q4).
    const romanLabelsInStem =
      /(?:^|\n)\s*I\s*(?:\n|$)/.test(text) &&
      /(?:^|\n)\s*II\s*(?:\n|$)/.test(text) &&
      /(?:^|\n)\s*III\s*(?:\n|$)/.test(text) &&
      /(?:^|\n)\s*IV\s*(?:\n|$)/.test(text)
    if (!already && !cropped && !(textChoices && (askAfter || romanLabelsInStem))) {
      return 'The printed figure options are still in the question; they are put in A–D'
    }
  }
  const cardBlob = `${text}\n${opts.join('\n')}`
  if (/\\overline\{\\mathrm\{O[A-Za-z]/.test(cardBlob) && !/\\overrightarrow\{\\mathrm\{O[A-Za-z]/.test(cardBlob)) {
    const needle = text.replace(/\$[^$]*\$/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 28)
    const at = needle.length >= 12 ? scan.indexOf(needle) : -1
    const window = at >= 0 ? scan.slice(Math.max(0, at - 40), at + 1600) : ''
    if (/\\overrightarrow\{\\mathrm\{O[A-Za-z]/.test(window)) {
      return 'The printed vector arrows were turned into bars; they are put back from the stored scan'
    }
  }
  try {
    if (!ocrLooksLikeInstituteSolutionsBooklet(scan)) return ''
    const read = bookletOf(scan)
    const slot = Number(q?.printedNumber) || 0
    const subject = String(q?.subject ?? '').toLowerCase()
    const entry = slot && subject ? read?.entries?.get(`${subject}:${slot}`) : null
    if (!entry) return ''
    const bookOpts = unlabeledFigureOptions(entry.question)?.options || []
    const haveWords = optionWords(opts)
    const bookWords = optionWords(bookOpts.length ? bookOpts : [])
    if (!bookOpts.length && haveWords && haveWords.length >= 4) {
      const bookText = String(entry.question ?? '').toLowerCase()
      const hit = haveWords.filter((w) => bookText.includes(w)).length
      if (hit / haveWords.length < 0.34) {
        return 'The options on this card are not the ones printed with this question'
      }
    }
    if (bookWords && bookWords.length >= 4 && haveWords && haveWords.length >= 4) {
      const bookSet = new Set(bookWords)
      const hit = haveWords.filter((w) => bookSet.has(w)).length
      if (hit / haveWords.length < 0.34) {
        return 'The options on this card are not the ones printed with this question'
      }
    }
    // "Q. 12 50 mL" read as "Q. 1250 mL" leaves the next questions inside this Sol. (2023 P2 Chem Q11).
    const bookOwnSol = solutionWithoutNextMatchHeading(
      withoutBookletAdvertisements(
        String(entry.solution ?? '').split(/\n\s*(?:\*?Q\.\s*\d|Sol\.\s)/)[0],
        scan,
      ),
    )
    // The parser sometimes stores the next paragraph heading as this question's solution
    // (2019 P2 Chem Q15). That heading is not the printed working.
    const bookSolIsNextHeading = /^Answer the following by appropriately matching/i.test(String(bookOwnSol).trim())
    const bookFigs = pictureCount(bookOwnSol)
    const haveFigs = pictureCount(q?.solution)
    // One box on the original page can hold drawings the scan cut into several pictures.
    const onlyPageCrops = haveFigs >= 1 && (String(q?.solution ?? '').match(/\/original\/crops\//g) || []).length === haveFigs
    if (bookFigs >= 1 && haveFigs < bookFigs && !onlyPageCrops) {
      return 'The solution lost a printed drawing; it is put back from the stored scan'
    }
    const bookSol = bookSolIsNextHeading ? '' : bookOwnSol
    const haveSol = String(q?.solution ?? '')
    if (bookSol.trim().length > 40 && haveSol.trim().length > 20) {
      const solWords = (value) =>
        String(value ?? '')
          .toLowerCase()
          .replace(/!\[[^\]]*\]\([^)]*\)|\\includegraphics(?:\[[^\]]*\])?\{[^}]*\}|https?:\/\/\S+|\/api\/\S+/gi, ' ')
          .replace(/\$[^$]*\$/g, ' ')
          .replace(/\\[a-zA-Z]+/g, ' ')
          .replace(/[^a-z0-9]+/g, ' ')
          .trim()
          .split(/\s+/)
          .filter((w) => w.length > 3 && w !== 'aligned' && w !== 'begin' && w !== 'end')
      const left = new Set(solWords(bookSol))
      const right = [...new Set(solWords(haveSol))]
      if (left.size && right.length) {
        const hit = right.filter((w) => left.has(w)).length
        if (hit / Math.min(left.size, right.length) < 0.25) {
          return 'The solution on this card is not the one printed with this question'
        }
      }
    }
  } catch {
    /* booklet read is optional */
  }
  return ''
}

/**
 * A match-the-list card whose List-I / Column-I block is one picture with no row labels
 * (P, Q, R, S drawn together). Each row must carry its own label and picture.
 * @param {string} text
 * @returns {string} reason, or '' when fine
 */
export function unlabelledMatchRowsReason(text) {
  const t = String(text ?? '')
  // Headings sit alone on their own line; a stray "Column-II" inside a sentence is not a heading.
  const head = t.search(/(?:^|\n)[ \t]*(?:Column|List)[ \t]*[-–]?[ \t]*I[ \t]*[:.]?[ \t]*(?:\n|$)/i)
  if (head < 0) return ''
  const block = t
    .slice(head)
    .split(/(?:^|\n)[ \t]*(?:Column|List)[ \t]*[-–]?[ \t]*II[ \t]*[:.]?[ \t]*(?:\n|$)/i)[0]
  if (!/\\includegraphics|\/original\/crops\//i.test(block)) return ''
  if (!/\bP,\s*Q,\s*R\s*(?:and|&)\s*S\b/i.test(t)) return ''
  if (/\(\s*[A-Za-z]\s*\)|(?:^|\n)\s*[A-Za-z]\s*[.)]\s/.test(block)) return ''
  return 'Column-I is one picture with no P, Q, R, S labels; each row needs its own label and picture'
}

/** Mathpix writes an unread symbol as \\square. A box before a reaction arrow is not printed. */
function withoutSquareBeforeArrow(text) {
  return String(text ?? '')
    .replace(/\\square\s*(?=\\(?:long)?mapsto\b|\\longrightarrow\b|\\rightarrow\b|\\leftrightarrow\b|\\Longrightarrow\b)/g, '')
    .replace(/□\s*(?=⟼|→|⟶|↔)/g, '')
}

function cardFieldBlob(q) {
  return [q?.text, q?.passageText, q?.solution, ...(Array.isArray(q?.options) ? q.options : [])]
    .map((part) => String(part ?? ''))
    .join('\n')
}

function cardHasUnreadSquare(q) {
  return /\\square|□/.test(cardFieldBlob(q))
}

function cardMatrixReadAsFractionOverZero(q) {
  const text = `${q?.text ?? ''}\n${q?.passageText ?? ''}`
  return /\\end\{(?:array|bmatrix|pmatrix)\}[\s\S]{0,48}\\frac\{[^}]+\}\{0\}/.test(text)
}

function cardHasBrokenExponent(q) {
  return /\^\{\s*\/\s*\d/.test(cardFieldBlob(q))
}

function cardDeterminantCollapsed(q) {
  const text = String(q?.text ?? '')
  if (/\\right\|\s*=\s*0\}\^/.test(text)) return true
  return (
    /Suppose\s+det\b/i.test(text) &&
    !/\\begin\{(?:vmatrix|array|bmatrix|pmatrix)\}|\\left\s*\|/.test(text)
  )
}

function cardHasArrowInsideFraction(q) {
  return /\\frac\{\s*\\(?:long)?(?:rightarrow|longrightarrow)\s*\}/.test(cardFieldBlob(q))
}

/** Put the determinant printed in the solution back into a stem that lost its rows. */
function withCollapsedDeterminantRestored(q) {
  if (!cardDeterminantCollapsed(q)) return q
  const sol = String(q?.solution ?? '')
  const det = sol.match(/\\begin\{array\}\{cc\}[\s\S]*?\\end\{array\}/)
  if (!det) return q
  const text = String(q.text ?? '')
  const body = det[0].replace(/^\\begin\{array\}\{cc\}/, '').replace(/\\end\{array\}$/, '')
  const printed = `Suppose $$\\det\\left|\\begin{array}{cc}${body}\\end{array}\\right|=0$$ holds`
  const next = /\\right\|\s*=\s*0\}\^/.test(text)
    ? text.replace(/Suppose\s+\$\\det[\s\S]*?holds/i, printed)
    : text.replace(/Suppose\s+det\b[\s\S]*?holds/i, printed)
  if (next === text || /\\right\|\s*=\s*0\}\^/.test(next)) return q
  return { ...q, text: next.replace(/\n\$\$[\s\S]*$/, '').trim() }
}

/** A restored determinant drawn inside one line-broken $...$ is shown as display math. */
function withDeterminantDisplayMath(q) {
  const text = String(q?.text ?? '')
  const next = text
    .replace(/\${3,}(\\det\\left\|\\begin\{array\}[\s\S]*?\\end\{array\}\\right\|=0)\${3,}/g, (_m, inner) => `$$${inner}$$`)
    .replace(
      /(?<!\$)\$(\\det\\left\|\\begin\{array\}[\s\S]*?\\end\{array\}\\right\|=0)\$(?!\$)/g,
      (_m, inner) => `$$${inner}$$`,
    )
  return next === text ? q : { ...q, text: next }
}

/** How many unread boxes or collapsed matrices a field still shows. */
function scanSymbolDamage(text) {
  const s = String(text ?? '')
  return (s.match(/\\square|□/g) || []).length + (/\\frac\{[^}]+\}\{0\}/.test(s) ? 1 : 0)
}

/** A saved solution or page crop is cleaner than the scan copy repair wants to put back. */
function savedTextIsCleanerThan(saved, incoming) {
  const have = String(saved ?? '')
  const next = String(incoming ?? '')
  if (/\/original\/crops\//i.test(have) && !/\/original\/crops\//i.test(next)) return true
  return scanSymbolDamage(have) < scanSymbolDamage(next)
}

/**
 * Put back symbols Mathpix left as a blank box, when the printed mark is unambiguous.
 * A square on a matrix row stays, so the page crop can replace that working.
 */
function repairUnreadScanSymbols(text) {
  let s = withoutSquareBeforeArrow(text)
  s = s.replace(/\\square\s*(?=\\times\b)/g, ')').replace(/□\s*(?=×)/g, ')')
  s = s.replace(/\\square\s*([A-Za-z])\s*(?=\\mid\b)/g, '\\{$1 ').replace(/□\s*([A-Za-z])\s*(?=\|)/g, '{$1 ')
  s = s.replace(
    /(\\frac\{(?:[^{}]|\{[^{}]*\})+\}\{(?:[^{}]|\{[^{}]*\})+\})\s*(?:\\mathrm\{t\}|t)\s*\^\{\s*\/\s*(\d+)\s*\}/g,
    '\\left[$1\\right]^{1/$2}',
  )
  s = s
    .split('\n')
    .map((line) => {
      const matrixRow = (line.match(/&/g) || []).length >= 2
      if (matrixRow || /\\begin\{(?:array|bmatrix|pmatrix|vmatrix)\}/.test(line)) return line
      const hasArrow = /\\(?:long)?mapsto\b|\\longrightarrow\b|\\rightarrow\b|\\leftrightarrow\b|→|⟼/.test(line)
      const mathLine = /\\(?:frac|sum|int|sec|cos|sin|lim|sqrt)\b/.test(line)
      // A missing reaction arrow only. A blank box in a maths line stays for the page crop.
      if (hasArrow || mathLine || !/\+/.test(line) || !/\\mathrm\{/.test(line)) return line
      return line.replace(/\\square/g, '\\longrightarrow').replace(/□/g, '→')
    })
    .join('\n')
  // A set the scan opened with a box still needs its closing brace.
  s = s.replace(/\\\{([A-Za-z])\s*\\mid\b([^\n]*?)(?=\\\\|\n|$)/g, (full, letter, rest) => {
    if (/\\\}/.test(rest)) return full
    const dollars = rest.match(/\$\$\s*$/)
    if (dollars && dollars.index != null) {
      return `\\{${letter} \\mid${rest.slice(0, dollars.index)}\\}${dollars[0]}`
    }
    return `\\{${letter} \\mid${rest}\\}`
  })
  return s
}

function withSquareBeforeArrowRemoved(q) {
  if (!q || typeof q !== 'object') return q
  let next = q
  for (const key of ['text', 'passageText', 'solution']) {
    if (typeof next[key] !== 'string') continue
    const cleaned = repairUnreadScanSymbols(next[key])
    if (cleaned !== next[key]) next = { ...next, [key]: cleaned }
  }
  if (Array.isArray(next.options)) {
    const options = next.options.map((opt) => repairUnreadScanSymbols(opt))
    if (options.some((opt, i) => opt !== String(next.options[i] ?? ''))) next = { ...next, options }
  }
  return withDeterminantDisplayMath(withCollapsedDeterminantRestored(next))
}

/** Cards whose printed formula has to be read again from the original page. */
export function officialPyqCardNeedsOriginalPage(q) {
  return (
    cardHasUnreadSquare(q) ||
    cardMatrixReadAsFractionOverZero(q) ||
    cardHasBrokenExponent(q) ||
    cardDeterminantCollapsed(q) ||
    cardHasArrowInsideFraction(q)
  )
}

function cardDamageReason(q, fresh, passageLostFigure, solutionRules = true, items = [], ocr = '') {
  // Keep the specific existing explanation when it already names the problem.
  const existing = existingCardDamageReason(q, fresh, passageLostFigure, solutionRules, items, ocr)
  if (existing) return existing
  return solutionRules ? officialPyqKnownLeftoverReason(q, ocr) : existing
}

function existingCardDamageReason(q, fresh, passageLostFigure, solutionRules = true, items = [], ocr = '') {
  if (/(?:^|\n)\s*\}\s*(?:\n|$)/.test(String(q?.text ?? ''))) {
    return 'A leftover brace from the page is still in the question'
  }
  if (cardHasUnreadSquare(q)) {
    return 'A symbol the scan could not read is still a blank box; it is put back from the original page'
  }
  if (cardMatrixReadAsFractionOverZero(q)) {
    return 'A printed matrix was read as a fraction over zero; the matrix is put back from the original page'
  }
  if (cardHasBrokenExponent(q)) {
    return 'An exponent was read without its leading digit; it is put back from the original page'
  }
  if (cardDeterminantCollapsed(q)) {
    return 'A printed determinant lost its rows; the determinant is put back from the original page'
  }
  if (cardHasArrowInsideFraction(q)) {
    return 'A fraction was read as a reaction arrow; the printed symbol is put back from the original page'
  }
  const passageSubject = officialPyqPassageSubjectMismatch(q, ocr)
  if (passageSubject) {
    const name = (s) => ({ physics: 'Physics', chemistry: 'Chemistry', mathematics: 'Mathematics' })[s] || s
    return `The paragraph on this ${name(String(q.subject).toLowerCase())} question is printed in the ${name(passageSubject)} part of the paper; this question's own paragraph is put back from the scan`
  }
  const layout = cardLayoutReason(q)
  if (layout) return layout
  const typeNow = String(q?.questionType ?? '').toLowerCase()
  if (/^(?:numerical|integer|passage_integer)$/.test(typeNow) && Array.isArray(q?.options) && q.options.length) {
    return 'A number-answer question still has option boxes'
  }
  // Published cards (solutionRules off) are only read: a prose "____" draws the same blank there.
  if (
    scanAnswerBlankRewritten(q, fresh) &&
    (solutionRules || bareBlankInsideMath(q?.text) || bareBlankInsideMath(q?.passageText))
  ) {
    return 'The printed answer blank was rewritten; it is put back from the scan'
  }
  if (repairInstituteCardOptions(q?.options)) {
    return 'An option still has another option glued on, or a limit option is split'
  }
  if (answerLabelWithoutAnswer(q)) {
    return `The card is marked “${ANSWER_CLAIMS[q.answerSource]}”, and no answer is saved`
  }
  if (answerClaimsUnprintedKey(q, fresh, items)) {
    return 'The answer is marked “answer from the paper”, and the paper prints no answer for this question — check it and type the answer'
  }
  if (multipleCorrectKeyInSingleField(q)) {
    return 'This one-or-more-correct question saves its key as a single answer, which scoring ignores; it is saved as the option-set key'
  }
  const bookletKey = bookletKeyFix(q, ocr)
  if (bookletKey) return bookletKey.reason
  const printed = solutionRules ? printedSolutionReason(q, fresh) : ''
  if (printed) return printed
  const instituteSol = instituteSolutionDirtyReason(q?.solution)
  if (instituteSol) return instituteSol
  const bookletMiss = instituteBookletMismatchReason(q, ocr)
  if (bookletMiss) return bookletMiss
  if (letterAnswerCount(q) >= 1 && filledOptionCount(q) < 2) {
    return 'This answer is a letter, and the options are missing'
  }
  if (leftoverPrintedKeyInSolution(q)) {
    return 'The solution still starts with the printed answer, not the working'
  }
  if (q?.optionCropCut === true) {
    return 'An option picture is cut off'
  }
  if (q?.figureCropCut === true) {
    return 'A picture on this card is cut off'
  }
  if (
    /shown in the figure|see the figure|figure below/i.test(String(q?.text ?? '')) &&
    !String(q?.questionImage ?? q?.passageImage ?? '').trim() &&
    !/\\includegraphics|!\[[^\]]*\]\(|cdn\.mathpix|\/original\/crops\/|\\begin\{tabular\}/i.test(
      `${q?.text ?? ''}\n${q?.passageText ?? ''}\n${(Array.isArray(q?.options) ? q.options : []).join('\n')}`,
    )
  ) {
    return 'The question points at a figure, and the card has no figure'
  }
  if (emptyFirstColumn(q?.text)) {
    return 'Column-I has nothing under it: its rows or drawings are missing or sit in the wrong place'
  }
  const unlabelledRows = unlabelledMatchRowsReason(q?.text)
  if (unlabelledRows) return unlabelledRows
  const storedCrops = pageCropCount(q)
  if (storedCrops && ocr) {
    const shown = cleanCard(q, ocr)
    if (pageCropCount(shown) < storedCrops) {
      return 'The card as students see it drops a page picture (the display put other text in its place)'
    }
    if (emptyFirstColumn(shown?.text)) {
      return 'Column-I has nothing under it: its rows or drawings are missing or sit in the wrong place'
    }
  }
  const solutionDrawing = solutionRules ? solutionDrawingAsTextReason(q?.solution) : ''
  if (solutionDrawing) return solutionDrawing
  // Code-only P–S options beat a junk printed-key solution on the same card (2014 P2 Q40
  // before-persist). Auto-fix still heals the solution; matchListReason reports the codes.
  if (
    visibleLatexSourceHits(q?.solution).length > 0 &&
    !codeOptionsAsPairs(q?.options, q?.text) &&
    !(
      /\*?\(?From printed key/i.test(String(q?.solution ?? '')) &&
      /\*\*Correct:\*\*/i.test(String(q?.solution ?? ''))
    )
  ) {
    return 'The solution still shows raw maths code on screen; it is cleaned for display'
  }
  if (isMatrixGridCard(q)) return drawnReason(q)
  if (completeMainLists(q, ocr)) return drawnReason(q)
  const leak = stemLeakReason(q, fresh, items, ocr)
  if (leak) return leak
  const tidy = scanTidyReason(q, ocr)
  if (tidy) return tidy
  const cut = stemStartCutOff(q?.text) || stemStartCutOff(q?.passageText)
  if (cut) return `The first word looks cut off (“${cut}”)`
  if (passageLostFigure) return 'The paragraph lost its figure; the other question under it has the figure'
  if (textWithLostWords(q, fresh)) return 'Words printed in the scan are missing from the card'
  if (stemMissingScanFigures(q, fresh, ocr)) return 'The scan prints a figure for this question that the card lost; it is put back'
  if (preferFreshStemFromScan(q, fresh)) return 'The scan prints this question more cleanly; the card is put back from the scan'
  if (optionsCutShortOfScan(q, fresh)) return 'An option is cut short; the scan prints more of it, which is put back'
  if (orderFigureOptionsReadingOrder(q?.options)) {
    return 'Option pictures are stacked by column; paper reading order (left→right, top→bottom) is put back'
  }
  return (originalConfirmsWording(q) ? '' : scanLossReason(q)) || drawnReason(q)
}

/** Strip SECTION / marking-scheme / next-Q / smashed Delta, heal broken $$, salvage PDF junk, or clear only when unusable. */
function withInstituteSolutionRepaired(q) {
  const raw = String(q?.solution ?? '')
  if (!raw.includes('$') || q?.adminApproved === true || cardLockedAsHandEdit(q)) {
    return withInstituteSolutionCleanup(q)
  }
  const clean = (value) => {
    const s = String(value ?? '')
    return Boolean(s.trim()) && !mathDrawFailure(s) && visibleLatexSourceHits(s).length === 0
  }
  let base = q
  if (!clean(raw)) {
    const fixed = repairMismatchedInlineMath(raw)
    if (fixed !== raw && clean(fixed)) base = { ...q, solution: fixed }
  }
  const out = withInstituteSolutionCleanup(base)
  const baseText = String(base.solution ?? '')
  // Later cleanup must not turn readable maths back into broken dollars.
  if (String(out?.solution ?? '') !== baseText && clean(baseText) && !clean(out?.solution)) {
    const pre = cleanInstituteSolutionBody(baseText)
    return { ...q, solution: clean(pre) ? pre : baseText }
  }
  return out
}

function withInstituteSolutionCleanup(q) {
  const raw = String(q?.solution ?? '')
  if (!raw.trim()) return q
  if (instituteSolutionLooksLikeRawPdf(raw)) {
    const salvaged = salvageInstituteSolutionBody(raw)
    if (salvaged) {
      try {
        return {
          ...q,
          solution: wrapBareLatexRuns(healInstituteSolutionMath(salvaged)),
          solutionSource: q.solutionSource || 'institute',
        }
      } catch {
        return { ...q, solution: salvaged, solutionSource: q.solutionSource || 'institute' }
      }
    }
    // Unreadable after salvage — clear so Mathpix re-upload or Hybrid AI can fill.
    const next = { ...q, solution: '' }
    delete next.solutionSource
    delete next.solutionInstitute
    return next
  }
  let cleaned = raw
  const preCleaned = cleanInstituteSolutionBody(raw) || raw
  if (
    instituteSolutionChromeFixable(raw) ||
    visibleLatexSourceHits(raw).length > 0 ||
    preCleaned !== raw.trim() ||
    /\$\$/.test(raw)
  ) {
    cleaned = preCleaned
    try {
      // Heal again after wrapBareLatexRuns — wrap can re-open `$2 $V…$$` dollars.
      cleaned = healInstituteSolutionMath(wrapBareLatexRuns(healInstituteSolutionMath(cleaned)))
    } catch {
      cleaned = healInstituteSolutionMath(cleaned)
    }
  }
  if (!cleaned.trim()) return q
  // Truncated printed-key scraps that still show raw `$…$$` after heal — keep only the
  // Correct line so Quality does not flag dangling dollars (2014 P1 Q1/Q12/Q23).
  if (
    visibleLatexSourceHits(cleaned).length > 0 &&
    /\*?\(?From printed key/i.test(cleaned)
  ) {
    const correct = cleaned.match(/\*\*Correct:\*\*[^\n]*/i)?.[0]
    cleaned = correct ? correct.trim() : ''
  }
  if (!cleaned.trim()) {
    const next = { ...q, solution: '' }
    delete next.solutionSource
    return next
  }
  const cut = dropCutPrintedKeyLine({ ...q, solution: cleaned })
  if (String(cut.solution ?? '') !== cleaned) cleaned = String(cut.solution ?? '')
  if (cleaned === raw.trim() || cleaned === raw) {
    const kept = dropCutPrintedKeyLine(repairTruncatedSolutionTeX(q))
    if (
      String(q?.solutionSource ?? '') === 'institute' &&
      String(q?.solution ?? '').trim().length > 40 &&
      !String(kept?.solution ?? '').trim()
    ) {
      return q
    }
    return kept
  }
  // Prefer a version that no longer shows raw commands.
  if (
    visibleLatexSourceHits(cleaned).length > 0 &&
    visibleLatexSourceHits(cleaned).length >= visibleLatexSourceHits(raw).length &&
    cleaned.length < raw.length * 0.5
  ) {
    return repairTruncatedSolutionTeX(q)
  }
  const candidate = { ...q, solution: cleaned }
  // Healed text still cannot draw (e.g. closed $$ but truncated `\cot ^`) — clear scrap.
  if (mathDrawFailure(cleaned) || visibleLatexSourceHits(cleaned).length > 0) {
    const kept = repairTruncatedSolutionTeX(candidate)
    // Printed booklet working stays; wiping it made Quality flag "solution changed"
    // and the next realign put the broken OCR back (2021 P2 Q28).
    if (
      String(q?.solutionSource ?? '') === 'institute' &&
      String(cleaned).trim().length > 40 &&
      !String(kept?.solution ?? '').trim()
    ) {
      return candidate
    }
    return kept
  }
  return candidate
}

/** Named after every other problem: one reason shows per card, and a missing key is fixed without touching the wording. */
function keyMissingReason(q, fresh, items) {
  return printedKeyMissing(q, fresh, items) ? 'No answer is saved, but this paper prints its answers; Auto-fix reads it from the original page' : ''
}

/** Compare read the original page for this exact wording and found the same words (2014 P2 Q57 prints no “= 1”). */
function originalConfirmsWording(q) {
  const compare = officialPyqCurrentCompare(q)
  return compare?.textMatches === true || compare?.verdict === 'matches'
}

/** Structure codes are flagged only while the paper waits for review; approved papers keep their alerts as they were. */
function structureCodeRules(paper) {
  return String(paper?.status ?? '') === 'pending_review'
}

/**
 * Card damage the scan or a sibling card settles: index → reason. A card the admin approved
 * as shown is left alone.
 */
function cardDamageReasons(questions, ocr, solutionRules = true, structureCodes = false) {
  const siblings = passagesMissingSiblingFigure(questions)
  const structure = officialPyqStructureDamage(questions, ocr)
  const items = freshCardsFromOcr(ocr)
  const out = new Map()
  questions.forEach((q, i) => {
    if (!q || isOfficialPyqPlaceholder(q) || q.adminApproved === true) return
    const fresh = freshCardFor(questions, i, ocr)
    const reason =
      cardDamageReason(q, fresh, siblings.has(i), solutionRules, items, ocr) ||
      structure.get(i) ||
      (structureCodes ? officialPyqScanStructureReason(q) : '') ||
      chapterReason(q) ||
      keyMissingReason(q, fresh, items)
    if (reason) out.set(i, reason)
  })
  return out
}

/** Put the booklet solution back when this card lost its drawing or kept another question's working. */
function withBookletSolutionRestored(q, ocr) {
  if (!q || typeof q !== 'object' || q.adminApproved === true) return q
  if (cardLockedAsHandEdit(q) && String(q.solutionSource ?? '') === 'admin_edit') return q
  const scan = String(ocr ?? '')
  if (scan.length < 80 || !ocrLooksLikeInstituteSolutionsBooklet(scan)) return q
  const slot = Number(q.printedNumber) || 0
  const subject = String(q.subject ?? '')
    .trim()
    .toLowerCase()
  if (!(slot > 0) || !subject) return q
  let entry = null
  try {
    entry = bookletOf(scan)?.entries?.get(`${subject}:${slot}`) || null
  } catch {
    return q
  }
  const book = String(entry?.solution ?? '')
  if (!book.trim()) return q
  const have = String(q.solution ?? '')
  const bookFigs = pictureCount(book)
  const haveFigs = pictureCount(have)
  const missingFig = bookFigs >= 1 && haveFigs < bookFigs && !/printed_solution=1/.test(have)
  const wordsOf = (value) =>
    String(value ?? '')
      .toLowerCase()
      .replace(/<smiles>[\s\S]*?<\/smiles>/gi, ' ')
      .replace(/!\[[^\]]*\]\([^)]*\)|\\includegraphics(?:\[[^\]]*\])?\{[^}]*\}|https?:\/\/\S+|\/api\/\S+/gi, ' ')
      .replace(/\$[^$]*\$/g, ' ')
      .replace(/\\[a-zA-Z]+/g, ' ')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .split(/\s+/)
      .filter((w) => w.length > 3 && w !== 'aligned' && w !== 'begin' && w !== 'end')
  const left = new Set(wordsOf(book))
  const right = [...new Set(wordsOf(have))]
  const overlap =
    left.size && right.length ? right.filter((w) => left.has(w)).length / Math.min(left.size, right.length) : 0
  // Boxes of the original page are the printed Sol. itself, drawn instead of the scan's
  // structure codes / text (2024 P2 Chem Q41); never swap them back for the booklet's copy.
  const pageCropsOnly = !right.length && /\/original\/crops\//i.test(have)
  // Keep a solution that already lost the scan's blank boxes. The booklet OCR often still has them.
  if (have.trim() && savedTextIsCleanerThan(have, book)) return dropCutPrintedKeyLine(q)
  const sameWorking =
    pageCropsOnly ||
    (!left.size && !right.length && stripPrintedKeyHead(book) === stripPrintedKeyHead(have)) ||
    (left.size > 0 && right.length > 0 && overlap >= 0.25)
  const wrong = book.trim().length > 40 && have.trim().length > 20 && !sameWorking
  if (!missingFig && !wrong && have.trim()) return dropCutPrintedKeyLine(q)
  let solution = cleanInstituteSolutionBody(book) || book
  try {
    solution = healInstituteSolutionMath(wrapBareLatexRuns(solution)).trim() || solution
  } catch {
    /* keep the cleaned booklet solution */
  }
  if (!String(solution).trim()) return q
  return dropCutPrintedKeyLine({
    ...q,
    solution,
    solutionSource: 'institute',
    solutionInstitute: solution,
  })
}

/**
 * Damage reason for one card of the paper ('' when none). A check of that card alone cannot see
 * its sibling passages or the fresh split of the scan.
 * @param {any} paper with preparedText
 * @param {number} index 0-based card index
 */
export function officialPyqCardDamageReason(paper, index) {
  const questions = Array.isArray(paper?.questions) ? paper.questions : []
  const q = questions[index]
  if (!q || isOfficialPyqPlaceholder(q) || q.adminApproved === true) return ''
  const ocr = stripHindiOcr(getOfficialPyqPendingOcrText(paper?.id) || paper?.preparedText || '')
  const fresh = freshCardFor(questions, index, ocr)
  const items = freshCardsFromOcr(ocr)
  return (
    cardDamageReason(q, fresh, passagesMissingSiblingFigure(questions).has(index), paper?.status !== 'published', items, ocr) ||
    (structureCodeRules(paper) ? officialPyqScanStructureReason(q) : '') ||
    chapterReason(q) ||
    keyMissingReason(q, fresh, items)
  )
}

function withLayoutRepaired(q) {
  if (!q || typeof q !== 'object' || !cardLayoutReason(q)) return q
  const options = Array.isArray(q.options)
    ? q.options.map((o) => {
        const s = String(o ?? '')
        return (looksLikeMatchAnswerKey(s) ? normalizeMatchAnswerKey(s) : s).replace(
          /([^\s\n])[ \t]+((?:Set|Statement)\s*[-–]?\s*(?:II|2)\s*:)/g,
          '$1\n$2',
        )
      })
    : q.options
  return { ...q, text: rejoinListIRowsSplitIntoListII(String(q.text ?? '')), options }
}

/** Complete JEE Main lists that agree with the booklet need no rebuilding from a looser split. */
function completeMainLists(q, ocr) {
  if (!readMainMatchLists(q?.text)) return false
  const fix = bookletMatchListFix(q, ocr)
  return !fix || fix === q.text
}

/** Repair answers and solutions as usual while the proved match lists stay as printed. */
function keepingMainLists(q, ocr, repair) {
  if (!q || officialPyqCleanupProtected(q) || isMatrixGridCard(q)) return repair(q)
  const lists = bookletMatchListFix(q, ocr)
  if (!lists) return repair(q)
  const card = lists === q.text ? q : { ...q, text: lists }
  const next = repair(card)
  if (!next || next === card) return card
  const out = { ...next, text: lists, options: card.options }
  for (const key of ['passageText', 'passageId', 'passageGroup', 'passageRole', 'questionType']) {
    if (card[key] === undefined) delete out[key]
    else out[key] = card[key]
  }
  return JSON.stringify(out) === JSON.stringify(card) ? card : out
}

function withDamageRepaired(q, fresh, siblingPassage, items = [], ocr = '') {
  return keepingMainLists(q, ocr, (card) => withDamageRepairedBody(card, fresh, siblingPassage, items, ocr))
}

function withDamageRepairedBody(q, fresh, siblingPassage, items = [], ocr = '') {
  let next = withOfficialPyqPassageSubjectRepaired(withLayoutRepaired(withPrintedNumericalKey(withBookletAnswerKey(q, ocr))), ocr)
  if (answerLabelWithoutAnswer(next)) {
    const { answerConfidence: _confidence, ...rest } = next
    next = { ...rest, answerSource: 'unknown' }
  }
  next = withPrintedSolutionRepaired(next, fresh)
  // End-section Sol. by subject + printed number when fresh-index match missed
  // (reordered slots) or a bare "(S)" key replaced a figure Sol.
  {
    const sol = String(next.solution ?? '').trim()
    const weak =
      !sol ||
      /^\(?\s*[A-DORS]\s*\)?$/i.test(sol) ||
      solutionIsOnlyPrintedKeyLine(sol) ||
      (sol.length < 12 && !/\\includegraphics|!\[[^\]]*\]\(|cdn\.mathpix/i.test(sol))
    if (weak && !solutionIsHandWritten(next) && String(ocr ?? '').length >= 40) {
      try {
        const end = readEndAnswerSection(ocr)
        const printed = Number(next.printedNumber) || 0
        const subject = String(next.subject ?? '')
          .trim()
          .toLowerCase()
        const entry =
          (printed > 0 && subject && end?.entries?.get(`${subject}:${printed}`)) ||
          (fresh && String(fresh.solution ?? '').trim()
            ? { solution: fresh.solution, answer: null }
            : null)
        const better = String(entry?.solution ?? '').trim()
        if (
          (better.length > 40 || /\\includegraphics|!\[[^\]]*\]\(|cdn\.mathpix/i.test(better)) &&
          !savedTextIsCleanerThan(sol, better)
        ) {
          next = { ...next, solution: better, solutionSource: 'from_paper' }
        }
      } catch {
        /* keep card */
      }
    }
  }
  next = withInstituteSolutionRepaired(next)
  next = withMissingBookletAnswer(next, ocr)
  if (isMatrixGridCard(next)) return next
  // Cards rebuilt from an institute solutions OCR already have Ans./Sol./options from that
  // booklet. Re-splitting the same OCR as a "paper scan" wipes good options (JEE Main FIITJEE).
  // Still strip booklet-cover bleed and clear options wrongly glued onto numericals.
  if (isInstituteOcrCard(next)) {
    next = withInstituteBookletStemTidy(next)
    // The card's own printed marker ("*Q. 6 …", "7 …") is never part of the stem (2020 P1 Q6).
    const bookletUnnumbered = stemWithoutPrintedNumber(next, ocr)
    if (bookletUnnumbered) next = { ...next, text: bookletUnnumbered }
    const withoutOptions = stemWithoutOwnOptionLines(next)
    if (withoutOptions) next = { ...next, text: withoutOptions }
    const repeatedPics = stemRepeatsOptionPictures(next)
    if (repeatedPics) next = { ...next, text: repeatedPics }
    next = dropOptionFigureRepeatingStem(next)
    for (const key of ['text', 'passageText']) {
      const whole = stemWithJoinedFigurePieces(next[key])
      if (whole) next = { ...next, [key]: whole }
    }
    next = withParagraphSplitFromStem(next)
    next = withBookletParagraphRestored(next, ocr)
    next = withBookletFigureCard(next, ocr)
    const picsAfterFigure = stemRepeatsOptionPictures(next)
    if (picsAfterFigure) next = { ...next, text: picsAfterFigure }
    const optsAfterFigure = stemWithoutOwnOptionLines(next)
    if (optsAfterFigure) next = { ...next, text: optsAfterFigure }
    next = withMathDrawRepaired(next)
    next = withInstituteSolutionRepaired(next)
    if (siblingPassage && !FIGURE_IN_TEXT_RE.test(String(next.passageText ?? ''))) {
      next = { ...next, passageText: siblingPassage }
    }
    // Booklet cards skip the scan rebuild below, so Statement-I / Statement-II rows
    // still need the printed line breaks put back here.
    next = withStructuredListLinesRestored(next)
    next = withSolutionMatrixRowRestored(next)
    return withBookletSolutionRestored(next, ocr)
  }
  next = withStemLeaksRepaired(next, fresh, items, ocr)
  const unnumbered = stemWithoutPrintedNumber(next, ocr)
  if (unnumbered) next = { ...next, text: unnumbered }
  const unlabelled = withoutTrailingOptionLabel(next.text, next.options)
  if (unlabelled && unlabelled !== String(next.text ?? '')) next = { ...next, text: unlabelled }
  const swapped = choicesLeftInStem(next)
  if (swapped) next = { ...next, ...swapped }
  const withoutOptions = stemWithoutOwnOptionLines(next)
  if (withoutOptions) next = { ...next, text: withoutOptions }
  const split = gluedOptionsSplit(next)
  if (split) next = { ...next, options: split }
  const unglued = repairInstituteCardOptions(next.options)
  if (unglued) next = { ...next, options: unglued }
  const bareBrace = String(next.text ?? '').replace(/\n[ \t]*\}[ \t]*\n/g, ' ')
  if (bareBrace !== String(next.text ?? '')) next = { ...next, text: bareBrace }
  const once = stemWithoutRepeatedPictures(next.text)
  if (once) next = { ...next, text: once }
  next = dropOptionFigureRepeatingStem(next)
  const captioned = stemWithFigureCaptionCase(next.text)
  if (captioned) next = { ...next, text: captioned }
  const crops = officialPyqCurrentCompare(next)?.suggestedFigures?.text
  const fromPage = textWithOriginalFigureCrops(next.text, crops)
  if (fromPage) next = { ...next, text: fromPage }
  for (const key of ['text', 'passageText']) {
    const unplaced = stemWithoutScanPlaceholders(next[key])
    if (unplaced) next = { ...next, [key]: unplaced }
    const unheaded = stemWithoutHeadingBraces(next[key])
    if (unheaded) next = { ...next, [key]: unheaded }
    const whole = stemWithJoinedFigurePieces(next[key])
    if (whole) next = { ...next, [key]: whole }
    const unlabelled = stemWithoutGraphAxisLeftovers(next[key])
    if (unlabelled) next = { ...next, [key]: unlabelled }
  }
  next = withEnglishSpacing(next, ocr)
  next = withStructuredListLinesRestored(next)
  const found = textWithLostWords(next, fresh)
  if (found) next = { ...next, text: found }
  const pictured = stemMissingScanFigures(next, fresh, ocr)
  if (pictured) next = { ...next, text: pictured }
  const fresherStem = preferFreshStemFromScan(next, fresh)
  if (fresherStem) {
    next = { ...next, text: fresherStem }
    if (Array.isArray(fresh?.options) && fresh.options.filter((o) => String(o ?? '').trim()).length >= 2) {
      next = { ...next, options: fresh.options.map((o) => String(o ?? '')) }
    }
  }
  const fuller = optionsCutShortOfScan(next, fresh)
  if (fuller) next = { ...next, options: fuller }
  const readingOrder = orderFigureOptionsReadingOrder(next.options)
  if (readingOrder) next = { ...next, options: readingOrder }
  for (const key of ['text', 'passageText']) {
    if (typeof next[key] !== 'string') continue
    let restored = withRestoredStemStart(next[key])
    if (restored === next[key] && stemStartCutOff(restored)) restored = stemWithCapitalisedStart(restored, ocr) || restored
    if (restored !== next[key]) next = { ...next, [key]: restored }
  }
  // After any scan-prefer / start-heal, re-apply Box / count list line breaks so a flat
  // fresh stem cannot leave the card as one smashed paragraph.
  next = withStructuredListLinesRestored(next)
  next = withSolutionMatrixRowRestored(next)
  if (siblingPassage && !FIGURE_IN_TEXT_RE.test(String(next.passageText ?? ''))) next = { ...next, passageText: siblingPassage }
  next = withParagraphSplitFromStem(next)
  next = withBookletParagraphRestored(next, ocr)
  next = withMissingBookletAnswer(next, ocr)
  return withSolutionMatrixRowRestored(withBookletSolutionRestored(next, ocr))
}

const optionKey = (text) => String(text ?? '').replace(/\s+/g, ' ').trim()

/**
 * Options the fresh split of the scan reads longer, the saved one being the start of it
 * ("$F e$" for "$F e$ (III)" — 2013 P1 Q26; options cut at "and" — 2013 P2 Q31). null when none.
 */
function optionsCutShortOfScan(card, fresh) {
  if (!fresh || card?.adminEdited === true || card?.adminApproved === true || isMatrixGridCard(card)) return null
  const have = Array.isArray(card?.options) ? card.options : []
  /** "… the atom Space for rough work" is page text the saved card rightly dropped (2016 P2 Q27). */
  const scan = withoutPageLeftovers({ options: Array.isArray(fresh?.options) ? fresh.options : [] }).options
  if (have.length < 2 || have.length !== scan.length) return null
  // A fresh split that only reordered the same complete options is not a longer reading.
  if (
    have.every((o) => optionKey(o)) &&
    new Set(have.map(optionKey)).size === have.length &&
    JSON.stringify(have.map(optionKey).sort()) === JSON.stringify(scan.map(optionKey).sort()) &&
    have.some((o, i) => optionKey(o) !== optionKey(scan[i]))
  ) {
    return null
  }
  // Broken $$…$ / truncated \text${ / lost SMILES: prefer the scan options wholesale when they draw.
  const storedBroken = have.some((opt) => Boolean(mathDrawFailure(opt)))
  const scanOk =
    scan.filter((opt) => String(opt ?? '').trim()).length >= 2 &&
    !scan.some((opt) => Boolean(mathDrawFailure(opt)))
  if (storedBroken && scanOk) return scan.map((opt) => String(opt ?? ''))
  let changed = false
  const options = have.map((opt, i) => {
    const mine = optionKey(opt)
    const full = optionKey(scan[i])
    if (!mine || full.length <= mine.length || !full.startsWith(mine)) return opt
    const tail = full.slice(mine.length).trim()
    // "1" and "18" are two different numbers, not a cut-off option.
    // "1" and "1 2" is two choices glued by a bad split, not a longer reading of "1".
    if (/^[-−+]?\d+(?:\.\d+)?$/.test(mine) && /^\s*\d/.test(full.slice(mine.length))) return opt
    if (tail.length > 60 || KEY_OR_HEAD_RUN.test(tail)) return opt
    if (/\([A-D]\)|!\[|\\(?:includegraphics|item|section|begin|end)\b|\b(?:Answer|Ans|Sol)\b/i.test(tail)) return opt
    /** A tail on its own line is page text after the option, not the option's end. */
    if (String(scan[i]).trim().includes('\n') && !String(opt).trim().includes('\n')) return opt
    changed = true
    return String(scan[i])
  })
  return changed ? options : null
}

/** Invented “[Diagram:…]” / “(Figure shows …)” prose, or a stem that lost its scan drawing. */
function preferFreshStemFromScan(card, fresh) {
  if (!fresh || card?.adminEdited === true || card?.adminApproved === true || isMatrixGridCard(card)) return ''
  const have = String(card?.text ?? '')
  const scan = String(fresh?.text ?? '')
  if (!have.trim() || !scan.trim()) return ''
  const invented = /\[Diagram\s*:[^\]]*\]|\(Figure shows [^)]{4,120}\)/i.test(have)
  const emptyListRows = /\(\s*I\s*\)\s*\n+\(\s*II\s*\)\s*\n+\(\s*III\s*\)/i.test(have)
  const haveFig = /\\includegraphics|!\[[^\]]*\]\(|cdn\.mathpix/i.test(have)
  const scanFig = /\\includegraphics|!\[[^\]]*\]\(|cdn\.mathpix/i.test(scan)
  const needsFig =
    /shown in the figure|indicated in the figures|(?:following|multistep)\s+reaction\s+sequence/i.test(have) && !haveFig
  if (!invented && !emptyListRows && !(needsFig && scanFig)) return ''
  // Keep identity: opener of the shorter shared prose must still match.
  const mine = stemProse(have.replace(/\[Diagram\s*:[^\]]*\]|\(Figure shows [^)]{4,120}\)/gi, ' '))
  const theirs = stemProse(scan)
  const probe = Math.min(36, mine.length, theirs.length)
  if (probe >= 16 && mine.slice(0, probe) !== theirs.slice(0, probe) && !needsFig && !emptyListRows) return ''
  return scan
}

/** Scan damage repaired on a card an admin edited: a cut first word or a paragraph figure is never an admin choice. */
function scanDamageRepaired(before, after) {
  if (stemStartCutOff(before?.text) && !stemStartCutOff(after?.text)) return true
  if (stemStartCutOff(before?.passageText) && !stemStartCutOff(after?.passageText)) return true
  return (
    !FIGURE_IN_TEXT_RE.test(String(before?.passageText ?? '')) &&
    FIGURE_IN_TEXT_RE.test(String(after?.passageText ?? '')) &&
    wordRun(before?.passageText) === wordRun(after?.passageText)
  )
}

/** The scan-based fix would still change this saved card (labels I–IV under drawings — 2019 P1 Q22). */
function storedCardLacksOcrFix(q, ocr) {
  if (q?.adminEdited === true || q?.adminApproved === true || isMatrixGridCard(q)) return false
  return cardSignature(applyStoredOcrCardFixes(q, ocr)) !== cardSignature(q)
}

const ANSWER_FIELDS = [
  'correctIndex',
  'correctIndices',
  'correctInteger',
  'correctNumerical',
  'numericalTolerance',
  'numericalAlternatives',
  'correctIndicesAlternatives',
  'bonusMarksToAll',
  'zeroMarksToAll',
]

function answerKeyOf(q) {
  if (q?.bonusMarksToAll === true) return { letters: null, number: null, tol: null, alternatives: [], letterAlts: [], bonus: true, has: true }
  if (q?.zeroMarksToAll === true) return { letters: null, number: null, tol: null, alternatives: [], letterAlts: [], dropped: true, has: true }
  const letters = Array.isArray(q?.correctIndices) && q.correctIndices.length
    ? [...q.correctIndices].map(Number).sort((a, b) => a - b)
    : q?.correctIndex != null && q.correctIndex !== ''
      ? [Number(q.correctIndex)]
      : null
  const value = q?.correctInteger ?? q?.correctNumerical
  const number = value != null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null
  const tol = q?.numericalTolerance != null && q.numericalTolerance !== '' ? Number(q.numericalTolerance) : null
  const alternatives = numericalAlternativesOf(q).map((c) => [Number(c.value), c.tolerance != null ? Number(c.tolerance) : null])
  const letterAlts = letterAlternativesOf(q).map((set) => [...set].sort((a, b) => a - b))
  return { letters, number, tol, alternatives, letterAlts, bonus: false, has: Boolean(letters || number != null) }
}

/**
 * The saved answer is not the one printed for this question (2025 P2: every option card saved
 * as "A", every range answer missing). An answer the admin typed is never overridden.
 */
function answerDiffersFromPrintedKey(q, fresh) {
  if (!fresh || fresh.answerSource !== 'from_paper') return false
  // Institute / hand answers win: booklet OCR "from_paper" keys often match the wrong
  // subject by printed number (2021 P1 Chem Q25 vs Physics 7.5).
  if (
    q?.answerSource === 'admin_edit' ||
    q?.answerSource === 'institute' ||
    q?.adminApproved === true ||
    isMatrixGridCard(q)
  ) {
    return false
  }
  const printed = answerKeyOf(fresh)
  if (!printed.has) return false
  const saved = answerKeyOf(q)
  const sig = (k) => JSON.stringify([k.letters, k.number, k.tol, k.alternatives, k.letterAlts ?? [], k.bonus, k.dropped])
  // "D or CD" (official revised key) on top of a booklet that prints only "D" is not a wrong key.
  const extraAltsOnly =
    !printed.alternatives.length &&
    !(printed.letterAlts ?? []).length &&
    (saved.alternatives.length || (saved.letterAlts ?? []).length) &&
    sig({ ...saved, alternatives: [], letterAlts: [] }) === sig(printed)
  return !extraAltsOnly && sig(saved) !== sig(printed)
}

function withPrintedKey(q, fresh) {
  const next = { ...q, answerSource: 'from_paper' }
  for (const field of ANSWER_FIELDS) {
    if (fresh[field] != null && fresh[field] !== '') next[field] = fresh[field]
    else delete next[field]
  }
  return withMultipleCorrectKeyShape(next)
}

let bookletReadCache = { scan: '', read: null }

function bookletEntryFor(q, ocr) {
  const scan = String(ocr ?? '')
  const slot = Number(q?.printedNumber) || 0
  const subject = String(q?.subject ?? '')
    .trim()
    .toLowerCase()
  if (scan.length < 80 || !(slot > 0) || !subject) return null
  if (bookletReadCache.scan !== scan) {
    let read = null
    try {
      read = ocrLooksLikeInstituteSolutionsBooklet(scan) ? bookletOf(scan) : null
    } catch {
      read = null
    }
    bookletReadCache = { scan, read }
  }
  return bookletReadCache.read?.entries?.get(`${subject}:${slot}`) || null
}

/**
 * The booklet's printed key when the institute key saved on this card lost what the booklet prints:
 * the sign ("Ans. -2" saved as 2, 2025 P2 Maths Q12) or the other accepted option set
 * ("Ans. D or C, D" saved as D, 2025 P2 Chem Q5). Other differences are left to the institute notes.
 * @returns {{ fields: Record<string, unknown>, printed: string, reason: string } | null}
 */
function bookletKeyFix(q, ocr) {
  if (!q || q.answerSource !== 'institute' || q.adminApproved === true || isMatrixGridCard(q)) return null
  const printed = String(bookletEntryFor(q, ocr)?.answer ?? '').trim()
  if (!printed) return null
  const fields = endKeyAnswerFields(printed, q)
  if (!fields) return null
  const saved = answerKeyOf(q)
  const book = answerKeyOf(fields)
  if (saved.number != null && book.number != null && book.number !== 0 && saved.number === -book.number) {
    return { fields, printed, reason: `The saved answer ${saved.number} lost the sign the booklet prints (${printed}); it is put back` }
  }
  const setKey = (set) => (Array.isArray(set) ? set.join(',') : '')
  const savedSets = [saved.letters, ...(saved.letterAlts || [])].map(setKey).filter(Boolean)
  const bookSets = [book.letters, ...(book.letterAlts || [])].map(setKey).filter(Boolean)
  if (
    bookSets.length > 1 &&
    savedSets.length &&
    savedSets.every((set) => bookSets.includes(set)) &&
    bookSets.some((set) => !savedSets.includes(set))
  ) {
    return { fields, printed, reason: `The booklet accepts ${printed}; only part of that key is saved, so it is put back` }
  }
  return null
}

/** Put back the booklet key {@link bookletKeyFix} found, and keep a one-or-more-correct key in correctIndices. */
function withBookletAnswerKey(q, ocr) {
  const fix = bookletKeyFix(q, ocr)
  let next = q
  if (fix) {
    next = { ...q }
    for (const field of ANSWER_FIELDS) delete next[field]
    Object.assign(next, fix.fields)
    if (normalizeInstituteAnswer(String(q.answerInstitute ?? ''))) next.answerInstitute = fix.printed
  }
  return withMultipleCorrectKeyShape(next)
}

function withClosingLinesRestored(q, fresh) {
  const lost = lostClosingLines(q, fresh)
  return lost.length ? { ...q, text: `${String(q?.text ?? '').trimEnd()}\n${lost.join('\n')}` } : q
}

function inventedProse(text, ocr) {
  const sourceWords = new Set(proseWords(ocr).map((word) => word.toLowerCase()))
  if (sourceWords.size < 30) return false
  return proseWords(text).some((word) => word.length > 5 && !sourceWords.has(word.toLowerCase()))
}

function stripCheckerSentences(text) {
  return String(text ?? '')
    .replace(
      /(?:^|\n)\s*(?:Raw LaTeX is still showing as code\.?|Math looks cut off\.?|Extraction incomplete\.?|Not inventing[^\n]*|missing List-I{1,2}[^\n]*)/gi,
      '\n',
    )
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function cardFailsLocalQuality(card, ocr) {
  return Boolean(cardFailsLocalQualityReason(card, ocr))
}

/** Why {@link cardFailsLocalQuality} fails ('' when the card is fine). */
export function cardFailsLocalQualityReason(card, ocr) {
  const text = String(card?.text ?? '')
  const passage = String(card?.passageText ?? '')
  const options = Array.isArray(card?.options) ? card.options.map((o) => String(o ?? '')) : []
  const parts = [text, passage, ...options]
  if (parts.some((part) => CHECKER_NOTE.test(part))) return 'checker-note'
  if (parts.some((part) => part.replace(PAPER_HEADING_LINE_RE, '') !== part)) return 'paper-heading'
  const drawn =
    closedChemReactionDisplays(text) || closedChemReactionDisplays(passage)
  if (!drawn) {
    if (stemLooksIncompleteOnDisplay(text, options)) return 'incomplete-stem'
    if (stemLooksIncompleteOnDisplay(passage)) return 'incomplete-passage'
    for (const part of parts) {
      const hits = visibleLatexSourceHits(part)
      if (hits.length) return `visible-latex:${hits[0]}`
    }
  }
  if (ANSWER_IN_STEM.test(text) && peelPrintedAnswerFromStem(text) !== text) return 'answer-in-stem'
  if (/\(\s*P\s*\)\s*\(\s*P\s*\)/.test(text)) return 'double-P'
  if (/Chemical structure\./.test(text)) return 'chemical-structure-label'
  if (storedMatchOptionsAreCutOff(options)) return 'match-options-cutoff'
  if (officialPyqSlipReason(card)) return 'approval-slip'
  if (storedCardMissesOcrFix(card, ocr)) return 'misses-ocr-fix'
  if (givenLineDroppedUnit(text)) return 'given-unit-text'
  if (givenLineDroppedUnit(passage)) return 'given-unit-passage'
  if (stemMissingFromOcr(text, ocr)) return 'stem-missing-from-ocr'
  return ''
}

/** A grid card has no options and keeps its lists in matrixRows / matrixCols, not in the stem. */
function gridCardFailsLocalQuality(card) {
  const parts = [card?.text, ...(card?.matrixRows || []), ...(card?.matrixCols || [])].map((p) => String(p ?? ''))
  if (parts.some((part) => CHECKER_NOTE.test(part))) return true
  if (parts.some((part) => visibleLatexSourceHits(part).length > 0)) return true
  return stemLooksIncompleteOnDisplay(String(card?.text ?? ''), [])
}

function withoutEmptyNumberSlots(q) {
  const type = String(q?.questionType ?? '').toLowerCase()
  if (!/^(?:numerical|integer|passage_integer)$/.test(type) || !Array.isArray(q?.options) || !q.options.length) return q
  return q.options.some((o) => String(o ?? '').trim()) ? q : { ...q, options: [] }
}

/** The per-card display checks and the unified check both count; neither result is dropped. */
function mergeQualityResults(localFailed, review, damage = new Map()) {
  const extra = localFailed.filter((n) => !review.failedGoTo.includes(n))
  const failedGoTo = [...new Set([...review.failedGoTo, ...localFailed])].sort((a, b) => a - b)
  /** @type {Map<string, number[]>} */
  const byReason = new Map()
  for (const [index, reason] of damage) {
    if (!byReason.has(reason)) byReason.set(reason, [])
    byReason.get(reason)?.push(index + 1)
  }
  const named = new Set([...damage.keys()].map((i) => i + 1))
  const plain = extra.filter((n) => !named.has(n))
  // The same problem found by both checks is listed once.
  const reported = new Map()
  for (const line of review.messages) {
    const m = String(line).match(/^Go to Q ([\d,\s]+)\.\s*([\s\S]*?)\.?$/)
    if (!m) continue
    const set = reported.get(m[2]) || new Set()
    for (const n of m[1].split(',')) set.add(Number(n))
    reported.set(m[2], set)
  }
  for (const [reason, nums] of byReason) {
    const seen = reported.get(String(reason).replace(/\.$/, ''))
    if (!seen) continue
    const rest = nums.filter((n) => !seen.has(n))
    if (rest.length) byReason.set(reason, rest)
    else byReason.delete(reason)
  }
  const lines = [
    ...review.messages,
    ...[...byReason].map(([reason, nums]) => `Go to Q ${nums.sort((a, b) => a - b).join(', ')}. ${reason}.`),
    ...(plain.length ? [`Go to Q ${plain.join(', ')}. The local display check found a problem on this card.`] : []),
  ]
  return { passed: review.passed && extra.length === 0 && damage.size === 0, failedGoTo, lines }
}

/** Leftovers that both the check and the repair loop must see. */
function pageLeftoverReason(q, paper) {
  if (officialPyqCardHasWrongPageCrop(q, paper)) return 'A picture was cut from the wrong page of the original'
  const options = Array.isArray(q?.options) ? q.options : []
  if ([q?.text, q?.solution, q?.solutionInstitute, ...options].some((part) => officialPyqFieldRepeatsPicture(part))) {
    return 'The same picture is shown twice'
  }
  if ([q?.text, q?.passageText, q?.solution, q?.solutionInstitute, ...options].some((part) => officialPyqCardHasPublisherLeftover(part))) {
    return 'An advertisement, header, or publisher banner is still on the card'
  }
  if (officialPyqSolutionRepeatsPictureCaption(q?.solution) || officialPyqSolutionRepeatsPictureCaption(q?.solutionInstitute)) {
    return 'The solution repeats words that are already printed in the picture'
  }
  const slip = officialPyqSlipReason(q)
  if (slip) return slip
  if (/\\\\\s*\\end\{(?:array|bmatrix|pmatrix)\}/.test(String(q?.solution ?? ''))) {
    return 'The solution matrix lost its last printed row'
  }
  return ''
}

/**
 * @param {object} paper
 */
export function localOfficialPyqQualityCheck(paper) {
  const stored = Array.isArray(paper?.questions) ? paper.questions : []
  // Publish copies a number card to students with no options, so its empty slots are not boxes there.
  const questions = paper?.status === 'published' ? stored.map(withoutEmptyNumberSlots) : stored
  const ocr = stripHindiOcr(getOfficialPyqPendingOcrText(paper?.id) || paper?.preparedText || '')
  /** @type {number[]} */
  const failedGoTo = []
  const damage = cardDamageReasons(questions, ocr, paper?.status !== 'published', structureCodeRules(paper))
  /** @type {Map<number, any>} */
  const views = new Map()
  questions.forEach((q, index) => {
    if (!q || isOfficialPyqPlaceholder(q)) return
    if (q.adminApproved === true) {
      if (!isMatrixGridCard(q) && (hasScrapOption(q) || cardFailsLocalQuality(q, ocr))) failedGoTo.push(index + 1)
      return
    }
    if (damage.has(index)) {
      failedGoTo.push(index + 1)
      return
    }
    if (
      String(q?.questionType ?? '') === 'single_correct' &&
      Array.isArray(q?.correctIndices) &&
      q.correctIndices.length > 1
    ) {
      failedGoTo.push(index + 1)
      return
    }
    if (letterAnswerCount(q) >= 1 && filledOptionCount(q) < 2) {
      failedGoTo.push(index + 1)
      return
    }
    if (leftoverPrintedKeyInSolution(q) || q?.optionCropCut === true || q?.figureCropCut === true) {
      failedGoTo.push(index + 1)
      return
    }
    const leftover = pageLeftoverReason(q, paper)
    if (leftover) {
      damage.set(index, leftover)
      failedGoTo.push(index + 1)
      return
    }
    if (
      !answerKeyOf(q).has &&
      (q?.answerSource === 'institute' || q?.solutionSource === 'institute' || q?.typeSource === 'institute_ocr')
    ) {
      failedGoTo.push(index + 1)
      return
    }
    if (isMatrixGridCard(q)) {
      if (gridCardFailsLocalQuality(q)) failedGoTo.push(index + 1)
      return
    }
    const rawBits = [q?.text, q?.passageText, ...(Array.isArray(q?.options) ? q.options : [])]
    const fresh = freshCardFor(questions, index, ocr)
    const early = {
      checker: rawBits.some((part) => CHECKER_NOTE.test(String(part ?? ''))),
      scrap: hasScrapOption(q),
      lost: stemLostOcrQuestion(q, fresh),
      ansDiff: answerDiffersFromPrintedKey(q, fresh),
      lacksFix: storedCardLacksOcrFix(q, ocr),
    }
    if (early.checker || early.scrap || early.lost || early.ansDiff || early.lacksFix) {
      failedGoTo.push(index + 1)
      return
    }
    let healed = q
    try {
      healed = healPreviewCard(q, ocr)
    } catch {
      healed = q
    }
    if (givenLineDroppedUnit(healed?.text) || givenLineDroppedUnit(healed?.passageText)) {
      failedGoTo.push(index + 1)
      return
    }
    let shown = healed
    try {
      shown = peelOfficialPyqCardForDisplay(healed, ocr)
      views.set(index, shown)
    } catch {
      shown = healed
    }
    const storedSolFigs = extractMathpixImageUrls(String(q?.solution ?? ''))
    // Students get the stored published card, not this preview heal (2022 P2 Phys Q12/Q13).
    let shownSol = String(shown?.solution ?? '')
    if (paper?.status === 'published') {
      try {
        shownSol = String(peelOfficialPyqCardForDisplay(q, ocr)?.solution ?? '')
      } catch {
        shownSol = String(q?.solution ?? '')
      }
    }
    const nextStem = String(questions[index + 1]?.text ?? '')
    const nextHasOwnFigure = /\\includegraphics|!\[[^\]]*\]\(|cdn\.mathpix|\/original\/crops\//i.test(nextStem)
    const lostShownSolFig =
      nextHasOwnFigure && storedSolFigs.some((url) => url && !shownSol.includes(url))
    const late = {
      content: officialPyqContentReviewMessages([shown], undefined, ocr).length,
      missing: Boolean(officialPyqMissingListMessage([shown])),
      cardFail: cardFailsLocalQuality(shown, ocr),
      lostShownSolFig,
    }
    if (late.content || late.missing || late.cardFail || late.lostShownSolFig) {
      failedGoTo.push(index + 1)
    }
  })
  const review = reviewOfficialPyqCards(
    questions.map((q, index) => {
      if (views.has(index)) return views.get(index)
      try {
        return peelOfficialPyqCardForDisplay(healPreviewCard(q, ocr), ocr)
      } catch {
        return q
      }
    }),
    ocr,
    factsForPaper(paper)?.known ? factsForPaper(paper) : null,
    { cardsOnly: paper?.officialPyq === false },
  )
  return {
    ...withBookletPlacementNotes(
      withAdminFactsScanNote(
        withInstituteNotes(
          withAnswerDisagreementNote(withHindiOnlyFlag(mergeQualityResults(failedGoTo, review, damage), ocr), questions),
          questions,
        ),
        paper,
        ocr,
      ),
      paper,
      ocr,
      questions,
    ),
    revision: LOCAL_QUALITY_REVISION,
    checkedAt: Date.now(),
    by: 'local',
    questionCount: questions.length,
    filledCount: questions.filter((q) => q && !isOfficialPyqPlaceholder(q) && String(q?.text ?? q?.stem ?? '').trim())
      .length,
    sameCheck: SAME_CHECK,
  }
}

function cardSignature(q) {
  return JSON.stringify({
    text: q?.text ?? '',
    passageText: q?.passageText ?? '',
    options: q?.options ?? [],
  })
}

function isInstituteOcrCard(q) {
  if (String(q?.typeSource ?? '') === 'institute_ocr') return true
  if (String(q?.solutionSource ?? '') !== 'institute') return false
  if (String(q?.answerSource ?? '') === 'institute') return true
  // A booklet card whose key was never saved still belongs to the booklet repair, not a scan re-split.
  return !answerKeyOf(q).has
}

function letterAnswerCount(q) {
  const type = String(q?.questionType ?? '')
  const numericalSaved =
    (q?.correctNumerical != null && q.correctNumerical !== '') ||
    (q?.correctInteger != null && q.correctInteger !== '') ||
    /\d/.test(String(q?.answerInstitute ?? ''))
  // A range answer can leave a leftover correctIndex. That is not a letter key (2020 P1 Q16).
  if (/numerical|integer/.test(type) && numericalSaved) return 0
  if (Array.isArray(q?.correctIndices) && q.correctIndices.length) return q.correctIndices.length
  if (q?.correctIndex != null && q.correctIndex !== '') return 1
  return 0
}

function filledOptionCount(q) {
  return (Array.isArray(q?.options) ? q.options : []).filter((o) => String(o ?? '').trim()).length
}

/** Figure-choice cards and a question drawing the booklet printed before the options. */
function withBookletFigureCard(q, ocr) {
  if (!q || typeof q !== 'object') return q
  let next = q
  const lifted = unlabeledFigureOptions(String(next.text ?? ''))
  if (lifted && filledOptionCount(next) < 4) {
    next = { ...next, text: lifted.stem, options: lifted.options }
  }
  const letters = letterAnswerCount(next)
  if (letters > 1 && String(next.questionType ?? '') !== 'multiple_correct') {
    next = { ...next, questionType: 'multiple_correct', typeSource: next.typeSource || 'institute_ocr' }
  } else if (letters === 1 && filledOptionCount(next) >= 2 && String(next.questionType ?? '') === 'numerical') {
    next = { ...next, questionType: 'single_correct', typeSource: next.typeSource || 'institute_ocr' }
  } else if (letters >= 1 && filledOptionCount(next) < 2 && String(next.questionType ?? '') === 'numerical') {
    next = {
      ...next,
      questionType: letters > 1 ? 'multiple_correct' : 'single_correct',
      typeSource: next.typeSource || 'institute_ocr',
    }
  }
  const scan = String(ocr ?? '')
  const slot = Number(next.printedNumber) || 0
  const subject = String(next.subject ?? '')
    .trim()
    .toLowerCase()
  if (scan.length < 80 || !(slot > 0) || !subject || !ocrLooksLikeInstituteSolutionsBooklet(scan)) return next
  let entry = null
  try {
    entry = bookletOf(scan)?.entries?.get(`${subject}:${slot}`) || null
  } catch {
    return next
  }
  const question = String(entry?.question ?? '')
  if (!question) return next
  const optAt = question.search(/\\item\s*\[\s*\(\s*[A-Da-d1-4]\s*\)\s*\]|(?:^|\n)\s*\(\s*[A-Da-d]\s*\)\s+\S/)
  const rawHead = optAt >= 0 ? question.slice(0, optAt) : question
  // One page crop can hold several captioned structures; their captions are not a lost tail.
  const head = withCaptionedStructuresCrop(rawHead, next.text)
  if (head !== rawHead && /\n\s*\(1\)\s/.test(head.slice(head.indexOf('/original/crops/')))) return next
  const figs = [...head.matchAll(/!\[[^\]]*\]\([^)]+\)|\\includegraphics(?:\[[^\]]*\])?\{[^}]+\}/g)].map((m) => m[0])
  // The scan can lose the (A)/(B) labels of figure options, so the first label it keeps is (C):
  // the pictures just before it are those options, already on the card (2025 P1 Phys Q3).
  const firstLetter = (question.slice(Math.max(0, optAt)).match(/\(\s*([A-Da-d1-4])\s*\)/)?.[1] || '').toUpperCase()
  const lostLabels = optAt >= 0 ? Math.max(0, 'ABCD'.indexOf(firstLetter), '1234'.indexOf(firstLetter)) : 0
  const optionList = Array.isArray(next.options) ? next.options : []
  const trailingFigs = (
    head.match(/(?:!\[[^\]]*\]\([^)]+\)\s*|\\includegraphics(?:\[[^\]]*\])?\{[^}]+\}\s*|\\(?:begin|end)\{itemize\}\s*)+$/)?.[0] || ''
  ).match(/!\[[^\]]*\]\([^)]+\)|\\includegraphics(?:\[[^\]]*\])?\{[^}]+\}/g)
  if (
    lostLabels > 0 &&
    (trailingFigs?.length || 0) >= lostLabels &&
    optionList.slice(0, lostLabels).every((o) => /!\[[^\]]*\]\([^)]+\)|\\includegraphics/.test(String(o ?? '')))
  ) {
    figs.splice(figs.length - lostLabels, lostLabels)
  }
  const have = `${next.text ?? ''}\n${optionList.join('\n')}`
  // A page crop already stands in for the booklet's scan picture (2020 P1 Q36).
  const haveFigs = (String(next.text ?? '').match(/!\[[^\]]*\]\([^)]+\)|\\includegraphics(?:\[[^\]]*\])?\{[^}]+\}/g) || []).length
  const missing =
    haveFigs >= figs.length
      ? []
      : figs.filter((fig) => {
          const url = fig.match(/https?:\/\/[^)\s}]+/)?.[0] || fig
          return url && !have.includes(url)
        })
  let text = String(next.text ?? '')
  if (missing.length) text = `${text.trim()}\n${missing.join('\n')}`.trim()
  const repeated = stemRepeatsOptionPictures({ ...next, text })
  if (repeated) text = repeated
  // A stem that stopped before the last printed compound gets the booklet's own tail
  // (2020 P1 Chem Q8 lost compound V). Options already on the card stay.
  const havePlain = stemWords(text)
  // A page crop stands in for a drawing the scan wrote as display math; that math is no tail (2025 P2 Phys Q7).
  const bookPlain = stemWords(
    /\/original\/crops\//.test(text)
      ? String(head).replace(/\$\$[\s\S]*?\$\$/g, ' ')
      : head,
  )
  if (
    bookPlain.length > havePlain.length + 2 &&
    havePlain.length >= 4 &&
    bookPlain.slice(0, havePlain.length).join(' ') === havePlain.join(' ')
  ) {
    const kept = text
    text = String(head)
      .replace(/\\(?:begin|end)\{(?:itemize|enumerate|figure)\}/gi, '\n')
      .replace(/\\caption\{[^}]*\}/gi, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
    text = keepOriginalPageFigures(text, kept)
  }
  if (text === String(next.text ?? '')) return next
  return { ...next, text }
}

function stemWords(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/!\[[^\]]*\]\([^)]*\)|\\includegraphics(?:\[[^\]]*\])?\{[^}]*\}|https?:\/\/\S+|\/api\/\S+/gi, ' ')
    .replace(/<smiles\b[\s\S]*?<\/smiles>/gi, ' ')
    .replace(/\$[^$]*\$/g, ' ')
    .replace(/\\[a-zA-Z]+/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 1)
}

function printedKeyOnlyLine(head) {
  const line = String(head ?? '').trim()
  return Boolean(line) && /\d/.test(line) && /^[\d.[\]() ,\-–toOR]+$/i.test(line)
}

function numericalKeySaved(q) {
  return (
    (q?.correctNumerical != null && q.correctNumerical !== '') ||
    (q?.correctInteger != null && q.correctInteger !== '') ||
    /\d/.test(String(q?.answerInstitute ?? ''))
  )
}

function leftoverPrintedKeyInSolution(q) {
  const type = String(q?.questionType ?? '').toLowerCase()
  if (!/^(?:numerical|integer|passage_integer)$/.test(type) || !numericalKeySaved(q)) return false
  const head = String(q?.solution ?? '')
    .split('\n')
    .map((line) => line.trim())
    .find(Boolean)
  return printedKeyOnlyLine(head)
}

function stripPrintedKeyHead(solution) {
  const lines = String(solution ?? '').split('\n')
  const at = lines.findIndex((line) => line.trim())
  if (at >= 0 && printedKeyOnlyLine(lines[at])) lines.splice(at, 1)
  return lines.join('\n').replace(/\s+/g, ' ').trim()
}

/**
 * A numerical card whose saved key is a range still has a leftover letter index,
 * or never saved correctNumerical. Fill the number fields from the printed key.
 */
function withPrintedNumericalKey(q) {
  if (!q || typeof q !== 'object' || q.adminApproved === true) return q
  if (cardLockedAsHandEdit(q) && String(q.answerSource ?? '') === 'admin_edit') return q
  const type = String(q.questionType ?? '').toLowerCase()
  const numericType = /^(?:numerical|integer|passage_integer)$/.test(type)
  const key = String(q.answerInstitute || q.numericalAnswer || '').trim()
  const norm = normalizeInstituteAnswer(key) || key
  if (!numericType && !(filledOptionCount(q) < 2 && /\d/.test(norm) && !/[A-Da-d]/.test(norm))) return q
  if (!norm || !/\d/.test(norm)) {
    if (numericType && (q.correctNumerical != null || q.correctInteger != null) && (q.correctIndex != null || q.correctIndices)) {
      const next = { ...q }
      delete next.correctIndex
      delete next.correctIndices
      return next
    }
    return q
  }
  const fields = endKeyAnswerFields(norm, { ...q, options: [], questionType: numericType ? type : 'numerical' })
  if (!fields || (fields.correctNumerical == null && fields.correctInteger == null && fields.bonusMarksToAll !== true)) {
    if (numericType && (q.correctNumerical != null || q.correctInteger != null)) {
      const next = { ...q }
      delete next.correctIndex
      delete next.correctIndices
      return q.correctIndex != null || q.correctIndices ? next : q
    }
    return q
  }
  const next = { ...q, ...fields }
  delete next.correctIndex
  delete next.correctIndices
  if (!numericType) next.questionType = fields.correctInteger != null && fields.correctNumerical == null ? 'integer' : 'numerical'
  const same =
    next.correctNumerical === q.correctNumerical &&
    next.correctInteger === q.correctInteger &&
    next.numericalTolerance === q.numericalTolerance &&
    JSON.stringify(next.numericalAlternatives ?? null) === JSON.stringify(q.numericalAlternatives ?? null) &&
    q.correctIndex == null &&
    q.correctIndices == null &&
    next.questionType === q.questionType
  return same ? q : next
}

function dropCutPrintedKeyLine(q) {
  const lines = String(q?.solution ?? '').split('\n')
  const at = lines.findIndex((line) => line.trim())
  if (at < 0) return q
  const head = lines[at].trim()
  if (!printedKeyOnlyLine(head)) return q
  const type = String(q?.questionType ?? '').toLowerCase()
  const saved = numericalKeySaved(q)
  // A first line that is only the printed numerical key is not the working
  // (2020 P1 Q14 ".75 (3.65 to 3.85)", Q15 "(0.50 to 0.50) or (3.13 to 3.15)").
  if (saved && /^(?:numerical|integer|passage_integer)$/.test(type)) {
    lines.splice(at, 1)
    return { ...q, solution: lines.join('\n').trim() }
  }
  const key = String(q?.answerInstitute || q?.correctNumerical || q?.numericalAnswer || '')
  const digits = (s) => String(s).replace(/[^0-9.]/g, '')
  const keyDigits = digits(key)
  const headDigits = digits(head)
  if (!keyDigits || !headDigits) return q
  if (!(keyDigits.includes(headDigits) || headDigits.includes(keyDigits) || keyDigits.endsWith(headDigits))) return q
  lines.splice(at, 1)
  return { ...q, solution: lines.join('\n').trim() }
}

/** Strip FIITJEE cover/instructions glued under a stem; drop options on number-answer cards. */
/** A lone "(D)" left at the end of the stem while all four option boxes are filled (2025 P2 Chem Q4). */
function withoutTrailingOptionLabel(text, options) {
  const filled = Array.isArray(options) && options.length === 4 && options.every((o) => String(o ?? '').trim())
  return filled ? String(text ?? '').replace(/\n[ \t]*\(\s*[A-D]\s*\)[ \t]*$/, '').trim() : String(text ?? '')
}

/**
 * A paragraph question whose stem still holds the shared paragraph and the "\item[A.]" choices
 * (2019 P2 Chem Q15). The paragraph moves to passageText and the repeated choices leave the stem.
 */
function withParagraphSplitFromStem(q) {
  if (!q || String(q.passageText ?? '').trim()) return q
  const text = String(q.text ?? '')
  const at = text.search(/Which of the following (?:options has the correct combination|is the only (?:CORRECT|INCORRECT) combination)/i)
  if (at < 40 || !/List\s*-?\s*I|paragraph/i.test(text.slice(0, at))) return q
  let stem = text.slice(at).trim()
  const options = (Array.isArray(q.options) ? q.options : []).map((o) => String(o ?? '').trim())
  stem = stem
    .split('\n')
    .filter((line) => {
      const m = line.match(/^\s*\\item\s*\[([A-D])\.?\]\s*(.*)$/)
      if (!m) return true
      const body = String(m[2] || '').trim()
      const opt = options[m[1].charCodeAt(0) - 65] || ''
      return !(body && opt && body === opt)
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return { ...q, passageText: text.slice(0, at).trim(), text: stem || text.slice(at).trim() }
}

/** Put back the booklet key when the card has no answer yet (2019 P2 maths Q16 / Q18). */
function withMissingBookletAnswer(q, ocr) {
  if (!q || q.adminApproved === true || answerKeyOf(q).has) return q
  const printed = String(bookletEntryFor(q, ocr)?.answer ?? '').trim()
  if (!printed) return q
  const fields = endKeyAnswerFields(printed, q)
  if (!fields) return q
  return { ...q, ...fields, answerSource: 'institute', answerInstitute: printed }
}

/**
 * A list-match child whose stem is only the question line still needs the paragraph printed
 * above it (2019 P2 maths Q15–Q18). The paragraph is the OCR between the previous solution
 * and this question, starting at "Answer the following" / the paragraph sentence.
 */
function withBookletParagraphRestored(q, ocr) {
  if (!q || String(q.passageText ?? '').trim()) return q
  const split = withParagraphSplitFromStem(q)
  if (String(split.passageText ?? '').trim()) return split
  const src = String(ocr ?? '')
  const stem = String(q.text ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  if (src.length < 80 || stem.length < 24) return q
  const wants =
    Boolean(String(q.passageId ?? '').trim()) ||
    /only (?:CORRECT|INCORRECT) combination|correct combination considering List/i.test(stem)
  if (!wants) return q
  const needle = stem.slice(0, 48)
  const opt = String((Array.isArray(q.options) ? q.options[0] : '') ?? '')
    .replace(/\s+/g, ' ')
    .trim()
  let at = -1
  let from = 0
  while (from < src.length) {
    const hit = src.indexOf(needle, from)
    if (hit < 0) break
    const window = src.slice(hit, hit + 700)
    if (!opt || window.includes(opt.slice(0, 24))) {
      at = hit
      break
    }
    from = hit + needle.length
  }
  if (at < 40) return q
  const before = src.slice(0, at)
  const solAt = Math.max(before.lastIndexOf('\nSol.'), before.lastIndexOf('\nSol '))
  const head = before.slice(solAt >= 0 ? solAt : 0)
  let start = -1
  for (const marker of ['Answer the following', 'Consider the Bohr', 'Paragraph for', 'PARAGRAPH']) {
    const i = head.lastIndexOf(marker)
    if (i > start) start = i
  }
  if (start < 0) return q
  const passage = head
    .slice(start)
    .replace(/\\(?:begin|end)\{itemize\}/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (passage.length < 40 || passage.length > 6000) return q
  return {
    ...q,
    passageText: passage,
    passageRole: q.passageRole || 'comprehension_child',
  }
}

function withInstituteBookletStemTidy(q) {
  if (!q || typeof q !== 'object') return q
  let next = withSquareBeforeArrowRemoved(q)
  let text = stripTrailingPyqSectionHeader(String(next.text ?? ''))
  const unbraced = text.replace(/\n[ \t]*\}[ \t]*\n/g, ' ').replace(/(?:^|\n)[ \t]*\}[ \t]*(?=\n|$)/g, '\n')
  if (unbraced !== text) text = unbraced.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  text = withoutTrailingOptionLabel(text, next.options)
  if (text && text !== String(next.text ?? '')) next = { ...next, text }
  const type = String(next.questionType ?? '').toLowerCase()
  if (/^(?:numerical|integer|passage_integer)$/.test(type) && Array.isArray(next.options) && next.options.length) {
    next = { ...next, options: [] }
  } else {
    const fixed = repairInstituteCardOptions(next.options)
    if (fixed) next = { ...next, options: fixed }
  }
  return next
}

/** Persist a KaTeX-safe wrap when the stored card still fails mathDrawFailure. */
/**
 * Repair inline maths whose opening or closing dollar the scan doubled or lost:
 * "L.H.D. $$=2$ and … at \mathrm{x}=1$" (2019 P1 Q46).
 */
export function repairMismatchedInlineMath(text) {
  const source = String(text ?? '')
  if (!source.includes('$')) return source
  return source
    .split(/(\$\$\s*\\begin\{[a-zA-Z]+\*?\}(?:(?!\$\$)[\s\S])*?\\end\{[a-zA-Z]+\*?\}\s*\$\$)/g)
    .map((part, i) => {
      if (i % 2 === 1) return part
      return part
        .split('\n')
        .map((line) => {
          if (!line.includes('$')) return line
          let out = line
          // "$$=2$" inside a sentence is an inline equation.
          out = out.replace(/(^|[^$])\$\$([=<>][^$\n]*)\$(?!\$)/g, '$1$$$2$')
          // A maths command followed by a closing dollar, with no opening dollar.
          const pieces = out.split(/(\$\$[^$\n]+\$\$|\$[^$\n]+\$)/g)
          out = pieces
            .map((piece, k) => {
              if (k % 2 === 1) return piece
              return piece.replace(
                /(^|[\s,;:(])(\\(?:mathrm|mathbf|frac|sqrt|alpha|beta|theta|lambda|pi|Delta|left)\b[^$\n]*?)\$(?=$|[\s.,;:)])/g,
                (_m, before, math) => `${before}$${math}$`,
              )
            })
            .join('')
          // A prose line that ends in $$ after all of its inline maths is closed.
          if (/[A-Za-z]{3,}\${2,3}\s*$/.test(out) && !/\\(?:begin|end)\{/.test(out)) {
            const trimmed = out.replace(/\${2,3}\s*$/, '')
            const singles = (trimmed.match(/\$/g) || []).length
            if (singles % 2 === 0 && !trimmed.includes('$$')) out = trimmed
          }
          return out
        })
        .join('\n')
    })
    .join('')
}

function withMathDrawRepaired(q) {
  if (!q || typeof q !== 'object') return q
  const fixPart = (raw) => {
    let s = String(raw ?? '')
    if (!s.trim()) return s
    if (mathDrawFailure(s)) {
      const mismatched = repairMismatchedInlineMath(s)
      if (mismatched !== s && !mathDrawFailure(mismatched) && visibleLatexSourceHits(mismatched).length === 0) {
        return mismatched
      }
    }
    const gi = repairGreatestIntegerBracketsInMath(s)
    if (gi !== s) s = gi
    // multirow[t]{(S)$fig$} smash before other heals (2023 P1 Chem Q16).
    try {
      const cleaned = cleanMathpixCardText(s)
      if (cleaned && cleaned !== s && !mathDrawFailure(cleaned)) s = cleaned
    } catch {
      /* keep s */
    }
    if (!mathDrawFailure(s) && visibleLatexSourceHits(s).length === 0) return s
    let next = s
    try {
      next = healInstituteSolutionMath(wrapBareLatexRuns(healInstituteSolutionMath(s)))
      next = wrapBareLatexOutsideDollars(next)
    } catch {
      try {
        next = wrapBareLatexOutsideDollars(wrapBareLatexRuns(s))
      } catch {
        try {
          next = wrapBareLatexRuns(s)
        } catch {
          next = s
        }
      }
    }
    if (!mathDrawFailure(next) && visibleLatexSourceHits(next).length === 0) return next
    if (!mathDrawFailure(next)) return next
    try {
      const closed = closedChemReactionDisplays(s)
      if (closed && String(closed).trim() && !mathDrawFailure(closed)) return closed
    } catch {
      /* keep prior */
    }
    try {
      const tidy = sanitizeStemForDisplay(s)
      if (
        tidy &&
        String(tidy).trim() &&
        !mathDrawFailure(tidy) &&
        String(tidy).length >= Math.floor(s.length * 0.55)
      ) {
        return tidy
      }
    } catch {
      /* keep prior */
    }
    // Never persist prepareTextForMathTextDisplay — it can swap whole stems for fixtures.
    return mathDrawFailure(next) ? s : next
  }
  let changed = false
  const text = fixPart(q.text)
  const passageText = q.passageText != null ? fixPart(q.passageText) : q.passageText
  const solution = q.solution != null ? fixPart(q.solution) : q.solution
  const options = Array.isArray(q.options) ? q.options.map((o) => fixPart(o)) : q.options
  if (text !== q.text) changed = true
  if (passageText !== q.passageText) changed = true
  if (solution !== q.solution) changed = true
  if (
    Array.isArray(options) &&
    Array.isArray(q.options) &&
    options.some((o, i) => o !== q.options[i])
  ) {
    changed = true
  }
  return changed ? { ...q, text, passageText, solution, options } : q
}

/** Drop empty SMILES shells; prefer a nearby scan drawing when the card lost the code. */
function withEmptySmilesRepaired(q, ocr) {
  if (!q || typeof q !== 'object') return q
  const src = String(ocr ?? '')
  const fix = (raw) => {
    const s = String(raw ?? '')
    if (!/<smiles>\s*<\/smiles>/i.test(s)) return s
    let out = s
    if (/\\includegraphics|!\[[^\]]*\]\(|cdn\.mathpix/i.test(src)) {
      const restored = restoreMissingFiguresFromSource(out.replace(/<smiles>\s*<\/smiles>/gi, ''), src, Number(q.printedNumber) || 0, null)
      if (restored && restored !== out.replace(/<smiles>\s*<\/smiles>/gi, '') && /\\includegraphics|!\[/.test(restored)) {
        return restored
      }
    }
    return out.replace(/<smiles>\s*<\/smiles>/gi, '').replace(/\n{3,}/g, '\n\n').trim()
  }
  let next = q
  const text = fix(q.text)
  const options = Array.isArray(q.options) ? q.options.map((o) => fix(o)) : q.options
  if (text !== q.text) next = { ...next, text }
  if (Array.isArray(options) && Array.isArray(q.options) && options.some((o, i) => o !== q.options[i])) {
    next = { ...next, options }
  }
  return next
}

/**
 * Always keep safe layered repairs (figures, lists, options, math) even when the
 * full display heal still fails quality — discarding the whole heal was dropping
 * restored figures and List-II rows.
 */
function repairFailingCard(q, ocr) {
  if (isMatrixGridCard(q)) return q
  return keepingMainLists(q, ocr, (card) => repairFailingCardBody(card, ocr))
}

function repairFailingCardBody(q, ocr) {
  // Hand-typed solutions stay. A cheap local repair mark is not a hand edit.
  if (cardLockedAsHandEdit(q) && String(q?.solutionSource ?? '') === 'admin_edit') return q
  // Institute OCR cards: never re-split the booklet as a scan, but still heal math and empty drawings.
  if (isInstituteOcrCard(q) || (q?.adminEdited === true && String(q?.solutionSource ?? '') === 'institute')) {
    let next = withPrintedNumericalKey(withMissingBookletAnswer(withBookletAnswerKey(q, ocr), ocr))
    next = withInstituteBookletStemTidy(next)
    const withoutOptions = stemWithoutOwnOptionLines(next)
    if (withoutOptions) next = { ...next, text: withoutOptions }
    const repeatedPics = stemRepeatsOptionPictures(next)
    if (repeatedPics) next = { ...next, text: repeatedPics }
    next = dropOptionFigureRepeatingStem(next)
    for (const key of ['text', 'passageText']) {
      const whole = stemWithJoinedFigurePieces(next[key])
      if (whole) next = { ...next, [key]: whole }
    }
    next = withBookletParagraphRestored(withParagraphSplitFromStem(next), ocr)
    next = withMathDrawRepaired(withEmptySmilesRepaired(withBookletFigureCard(next, ocr), ocr))
    if (
      String(next?.questionType ?? '') === 'single_correct' &&
      Array.isArray(next?.correctIndices) &&
      next.correctIndices.length > 1
    ) {
      next = { ...next, questionType: 'multiple_correct', typeSource: next.typeSource || 'institute_ocr' }
    }
    next = withInstituteSolutionRepaired(next)
    try {
      const healed = healUploadQuestionCard(next, ocr)
      const shown = peelOfficialPyqCardForDisplay(healed, ocr)
      const curSol = String(next.solution ?? '')
      const nextSol = String(shown?.solution ?? healed?.solution ?? '')
      if (
        nextSol.trim() &&
        nextSol !== curSol &&
        visibleLatexSourceHits(nextSol).length === 0 &&
        !mathDrawFailure(nextSol) &&
        (visibleLatexSourceHits(curSol).length > 0 || Boolean(mathDrawFailure(curSol)))
      ) {
        next = { ...next, solution: nextSol, solutionSource: next.solutionSource || 'institute' }
      }
    } catch {
      /* keep the wrapped card */
    }
    // A later booklet restore can put the option lines or pictures back into the stem.
    const strippedAgain = stemWithoutOwnOptionLines(next)
    if (strippedAgain) next = { ...next, text: strippedAgain }
    const picturesAgain = stemRepeatsOptionPictures(next)
    if (picturesAgain) next = { ...next, text: picturesAgain }
    next = withBookletParagraphRestored(withParagraphSplitFromStem(next), ocr)
    next = withStructuredListLinesRestored(next)
    next = withSolutionMatrixRowRestored(next)
    // Booklet heal can drop the dollars around `$\_\_\_\_$` (2021 P2 Q17, Q19).
    return withSquareBeforeArrowRemoved(
      dropCutPrintedKeyLine(withScanAnswerBlankRestored(withBookletSolutionRestored(next, ocr), freshPrintedCard(next, ocr))),
    )
  }
  if (cardLockedAsHandEdit(q)) return q
  let next = withSquareBeforeArrowRemoved(withPrintedNumericalKey({ ...applyStoredOcrCardFixes(q, ocr) }))
  next = fillMissingPyqMcqOptions(next, ocr)
  // fillMissing already peels wide stacked plates; keep a second pass after OCR fixes
  // when options are still "," / "and" debris (2023 P1 Chem Q3).
  try {
    const peeled = peelWideStackedOptionPanels(next.text, next.options, next.solution)
    if (peeled?.options?.filter((o) => String(o ?? '').trim()).length >= 4) {
      next = { ...next, text: peeled.text, options: peeled.options }
      if (next.correctIndex != null || next.answerSource === 'from_paper') {
        const nextQ = { ...next }
        delete nextQ.correctIndex
        if (nextQ.answerSource === 'from_paper') delete nextQ.answerSource
        next = nextQ
      }
    }
  } catch {
    /* peel is optional */
  }
  try {
    const paddedOpts = padShortWideOptionFigureCrops(next.options)
    if (paddedOpts) next = { ...next, options: paddedOpts }
  } catch {
    /* pad is optional */
  }
  next = enrichMatchListsFromOcr(next, ocr)
  const printed = Number(next.printedNumber ?? next.questionNumber ?? next.pyqSlot) || 0
  const withFig = restoreMissingFiguresFromSource(String(next.text ?? ''), ocr, printed, null)
  if (withFig && withFig !== String(next.text ?? '')) next = { ...next, text: withFig }
  if (next.passageText) {
    const withPassFig = restoreMissingFiguresFromSource(String(next.passageText ?? ''), ocr, printed, null)
    if (withPassFig && withPassFig !== String(next.passageText ?? '')) {
      next = { ...next, passageText: withPassFig }
    }
  }
  next = healCardSolutionFigures(next, ocr, null)
  {
    const sol = String(next.solution ?? '')
    const hasFig = /\\includegraphics|!\[[^\]]*\]\([^)]+\)|cdn\.mathpix|original-crop|data:image\//i.test(sol)
    if (
      sol &&
      !hasFig &&
      /\b(?:figure|diagram|graph|shown below|as shown|see (?:the )?(?:fig|figure))\b/i.test(sol) &&
      (solutionIsOnlyPrintedKeyLine(sol) || sol.replace(/\s+/g, ' ').trim().length < 160)
    ) {
      const cleaned = sol
        .replace(
          /\b(?:as shown(?:\s+in\s+(?:the\s+)?(?:figure|diagram|graph))?|shown below|see\s+(?:the\s+)?(?:fig\.?|figure))\b[.!]?\s*/gi,
          '',
        )
        .replace(/\s{2,}/g, ' ')
        .trim()
      if (cleaned !== sol) next = { ...next, solution: cleaned }
    }
  }
  if (typeHasNoOptions(String(next.questionType || '')) && Array.isArray(next.options) && next.options.length) {
    next = { ...next, options: [] }
  }
  next = withEmptySmilesRepaired(next, ocr)
  next = withMathDrawRepaired(next)
  next = withInstituteSolutionRepaired(next)
  const peeled = peelPrintedAnswerFromStem(stripCheckerSentences(String(next?.text ?? q?.text ?? '')))
  if (peeled !== String(next?.text ?? '')) next = { ...next, text: peeled }
  const passage = stripCheckerSentences(String(next?.passageText ?? q?.passageText ?? ''))
  if (next?.passageText && passage !== String(next.passageText)) next = { ...next, passageText: passage }
  try {
    const healed = healUploadQuestionCard(next, ocr)
    const shown = peelOfficialPyqCardForDisplay(healed, ocr)
    const options =
      Array.isArray(shown?.options) &&
      (!Array.isArray(next?.options) || shown.options.length >= next.options.length)
        ? shown.options
        : next.options
    const text = String(shown?.text ?? next.text ?? '')
    const passageText = shown?.passageText ?? next.passageText
    const solution = shown?.solution ?? next.solution
    // Always adopt figure / list / option / solution gains from heal; full quality
    // pass is preferred but not required (otherwise missing-figure stays forever).
    const gainedFigure =
      (!/\\includegraphics|!\[[^\]]*\]\(/i.test(String(next.text ?? '')) &&
        /\\includegraphics|!\[[^\]]*\]\(/i.test(text)) ||
      (!/\\includegraphics|!\[[^\]]*\]\(/i.test(String(next.solution ?? '')) &&
        /\\includegraphics|!\[[^\]]*\]\(/i.test(String(solution ?? '')))
    const gainedOptions =
      (Array.isArray(options) ? options.filter((o) => String(o ?? '').trim()).length : 0) >
      (Array.isArray(next.options) ? next.options.filter((o) => String(o ?? '').trim()).length : 0)
    const gainedList =
      (String(text).match(/(?:List|Column)\s*[-–]?\s*II\b/i) &&
        !/(?:List|Column)\s*[-–]?\s*II\b/i.test(String(next.text ?? ''))) ||
      ((text.match(/\(\s*[PQRS]\s*\)/g) || []).length > (String(next.text ?? '').match(/\(\s*[PQRS]\s*\)/g) || []).length)
    const keepBetterSolution = (() => {
      const cur = String(next.solution ?? '').trim()
      const shownSol = String(solution ?? '').trim()
      if (!cur) return shownSol || null
      // Do not replace a scan figure / worked Sol. with a bare "(S)" key scrap.
      if (
        cur.length > 40 ||
        /\\includegraphics|!\[[^\]]*\]\(|cdn\.mathpix/i.test(cur)
      ) {
        if (
          !shownSol ||
          /^\(?\s*[A-DORS]\s*\)?$/i.test(shownSol) ||
          solutionIsOnlyPrintedKeyLine(shownSol) ||
          shownSol.length + 20 < cur.length
        ) {
          return cur
        }
      }
      return shownSol || cur
    })()
    if (
      shown &&
      !inventedProse(text, ocr) &&
      !inventedProse(options?.join(' ') ?? '', ocr) &&
      (gainedFigure ||
        gainedOptions ||
        gainedList ||
        !cardFailsLocalQuality({ ...shown, text, options }, ocr))
    ) {
      next = {
        ...next,
        text,
        options,
        passageText,
        ...(keepBetterSolution != null ? { solution: keepBetterSolution } : {}),
      }
    }
  } catch {
    /* keep the peeled card */
  }
  const storedStem = String(next.text ?? q?.text ?? '')
  const body = ocrQuestionBodyForCard(storedStem, ocr)
  const mathMarks = (text) => (String(text ?? '').match(/\\(?:frac|dfrac|sqrt|sum|int|prod|left|begin)\b/g) || []).length
  const savedKeepsPageCrop = /\/original\/crops\//i.test(storedStem) && !/\/original\/crops\//i.test(String(body ?? ''))
  const savedKeepsRicherMath = mathMarks(storedStem) >= mathMarks(body) + 2
  // Never paste another question's OCR window into this slot (2022 P1 Q10←Q9 when
  // FIITJEE used "\item[] *Q.10." and a generic "which of the following" needle).
  // A page crop or a formula the scan smashed stays; the OCR window is the worse copy.
  if (
    body &&
    body !== storedStem &&
    ocrBodyMatchesStoredStem(body, storedStem) &&
    !savedKeepsPageCrop &&
    !savedKeepsRicherMath
  ) {
    const storedOpts = Array.isArray(q?.options) ? q.options.map((opt) => String(opt ?? '')) : []
    const optionsBroken =
      storedMatchOptionsAreCutOff(storedOpts) ||
      storedOpts.some((opt) => /\\\\\s*$/.test(opt) || visibleLatexSourceHits(opt).length > 0)
    const keyRows = []
    const keyTable = body.match(/\\begin\{tabular\}[\s\S]*?\\end\{tabular\}/gi) || []
    for (const tab of keyTable) {
      if (!/\(\s*A\s*\)/.test(tab)) continue
      for (const line of tab.split(/\\hline/)) {
        const letter = line.match(/\(\s*([A-D])\s*\)/)
        if (!letter) continue
        const rest = line
          .replace(/\(\s*[A-D]\s*\)\s*&?/, '')
          .replace(/\\\\/g, ' ')
          .replace(/&/g, ' ')
          .replace(/\s+/g, ' ')
          .trim()
        if (rest) keyRows.push(rest)
      }
      if (keyRows.length >= 2) break
      keyRows.length = 0
    }
    const useRows = optionsBroken && keyRows.length >= storedOpts.filter((opt) => opt.trim()).length
    const stemBody = body
      .replace(/\\begin\{tabular\}[\s\S]*?\\end\{tabular\}/gi, (tab) =>
        /\(\s*A\s*\)/.test(tab) && keyRows.length >= 2 ? '' : tab,
      )
      .replace(/\n{3,}/g, '\n\n')
      .trim()
    try {
      const trial = peelOfficialPyqCardForDisplay(
        healUploadQuestionCard(
          {
            ...next,
            text: stemBody,
            options: useRows ? keyRows.slice(0, 4) : storedOpts,
          },
          ocr,
        ),
        ocr,
      )
      const trialOpts = Array.isArray(trial?.options) ? trial.options.map((opt) => String(opt ?? '')) : []
      const filled = (opts) => opts.filter((opt) => String(opt ?? '').trim()).length
      let text = String(trial?.text ?? '')
      if (filled(trialOpts) >= 2) {
        text = text
          .replace(/\\begin\{tabular\}[\s\S]*?\\end\{tabular\}/gi, (tab) =>
            /\(\s*A\s*\)/.test(tab) && /\(\s*[PQRS]\s*\)/.test(tab) ? '' : tab,
          )
          .replace(/\n{3,}/g, '\n\n')
          .trim()
      }
      if (
        trial &&
        filled(trialOpts) >= filled(storedOpts) &&
        ocrBodyMatchesStoredStem(text, storedStem) &&
        !cardFailsLocalQuality({ ...trial, text, options: trialOpts }, ocr) &&
        !inventedProse(text, ocr) &&
        !inventedProse(trialOpts.join(' '), ocr)
      ) {
        next = {
          ...next,
          text,
          options: trialOpts,
          passageText: trial.passageText ?? next.passageText,
        }
      }
    } catch {
      /* keep the card; the scan slice did not display cleanly */
    }
  }
  // The scan window starts at the printed marker ("\item[] *Q. 7 The …", 2024 P2 Chem Q41).
  const unnumbered = stemWithoutPrintedNumber(next, ocr)
  if (unnumbered) next = { ...next, text: unnumbered }
  next = withBookletSolutionRestored(next, ocr)
  next = withSolutionMatrixRowRestored(next)
  // A scan rebuild can clear empty option boxes and still rewrite `$\_\_\_\_$` as `____` (2025 P2 Q11).
  next = withScanAnswerBlankRestored(next, freshPrintedCard(next, ocr))
  const same =
    cardSignature(next) === cardSignature(q) &&
    String(next?.solution ?? '') === String(q?.solution ?? '') &&
    String(next?.solutionInstitute ?? '') === String(q?.solutionInstitute ?? '')
  return same ? q : next
}

function cleanCard(q, ocr) {
  try {
    return peelOfficialPyqCardForDisplay(healPreviewCard(q, ocr), ocr)
  } catch {
    return q
  }
}

function adoptKnownFixes(q, shown, ocr) {
  if (isMatrixGridCard(q)) return q
  return keepingMainLists(q, ocr, (card) => adoptKnownFixesBody(card, shown, ocr))
}

function adoptKnownFixesBody(q, shown, ocr) {
  let next = q
  const unwrapped = String(q?.text ?? '').replace(/\$\$\s*(?=\\includegraphics\b)/g, '')
  if (unwrapped !== String(q?.text ?? '')) next = { ...next, text: unwrapped }
  const text = withAnswerBlankWord(
    inlineSingleSymbolDisplayMath(restoreQuantumAzimuthalL(restoreDroppedMsOnGivenLine(String(next.text ?? '')))),
  )
  const passage = withAnswerBlankWord(
    inlineSingleSymbolDisplayMath(restoreQuantumAzimuthalL(restoreDroppedMsOnGivenLine(String(next.passageText ?? '')))),
  )
  if (text !== String(next.text ?? '')) next = { ...next, text }
  if (next.passageText != null && passage !== String(next.passageText)) {
    next = { ...next, passageText: passage }
  }
  if (
    storedMatchOptionsAreCutOff(q?.options) &&
    Array.isArray(shown?.options) &&
    shown.options.filter((opt) => String(opt ?? '').trim()).length >= 2 &&
    !storedMatchOptionsAreCutOff(shown.options) &&
    !inventedProse(shown.options.join('\n'), ocr)
  ) {
    next = { ...next, options: shown.options.map((opt) => String(opt ?? '')) }
  }
  next = withoutPageLeftovers(next)
  const figured = restoreLabelledFigureOptions(next, ocr)
  const fixed = applyStoredOcrCardFixes(figured, ocr)
  return fixed === next ? next : fixed
}

/**
 * Fixes that are never a judgement call, so they also apply to a card the admin approved:
 * page leftovers, a bare "7/3" option, and option pictures repeated in the stem.
 */
function adoptLeftoverFixes(q) {
  if (isMatrixGridCard(q)) return q
  let next = withoutPageLeftovers(q)
  const unnumbered = stemWithoutPrintedNumber(next, '')
  if (unnumbered) next = { ...next, text: unnumbered }
  const stem = stemRepeatsOptionPictures(next)
  if (stem) next = { ...next, text: stem }
  return dropOptionFigureRepeatingStem(next)
}

/**
 * Check, repair what the stored OCR can support, and check again.
 * One clean per card. Later passes touch only cards that failed. Stops at 4
 * passes, or as soon as a pass finds nothing left to fix.
 * @param {object} paper
 */
/** Keep Go-to-Q stable: cards stored out of pyqSlot order must not be renumbered by index. */
function orderQuestionsByExistingSlots(questions) {
  const list = Array.isArray(questions) ? questions.slice() : []
  if (list.length < 2) return list
  const slots = list.map((q, i) => Number(q?.pyqSlot ?? q?.questionNumber) || i + 1)
  if (slots.some((n) => !(n > 0)) || new Set(slots).size !== list.length) return list
  const already = slots.every((n, i) => i === 0 || n >= slots[i - 1])
  if (already) return list
  return list.sort(
    (a, b) =>
      (Number(a?.pyqSlot ?? a?.questionNumber) || 0) - (Number(b?.pyqSlot ?? b?.questionNumber) || 0),
  )
}

/** Drop a later paragraph that was glued under this card's solution. */
function solutionWithoutLaterParagraph(q) {
  const sol = String(q?.solution ?? '')
  const at = sol.search(/Answer the following by appropriately matching/i)
  if (at < 40) return sol
  const probe = sol.slice(at + 70, at + 120).replace(/\s+/g, ' ').trim()
  const own = String(q?.passageText ?? '').replace(/\s+/g, ' ')
  if (probe.length >= 16 && own.includes(probe.slice(0, 24))) return sol
  const cut = sol.slice(0, at).trimEnd()
  return cut.length >= 8 ? cut : sol
}

export function repairOfficialPyqUntilQuality(paper) {
  const ocr = stripHindiOcr(
    getOfficialPyqPendingOcrText(paper?.id) || paper?.preparedText || '',
  )
  let stored = orderQuestionsByExistingSlots(Array.isArray(paper?.questions) ? paper.questions : [])
  // Confirmed admin facts (or rebuilt institute booklet) cap card count; unconfirmed scan facts
  // must not blindly slice split or admin-edited cards before count-repair runs.
  const factCap = (() => {
    try {
      if (!paper?.adminFacts?.confirmedAt && !paper?.instituteSolutions?.rebuiltFromOcr) return 0
      const facts = factsForPaper(paper)
      const n = Number(facts?.expectedQuestionCount) || 0
      return n >= 8 ? n : 0
    } catch {
      return 0
    }
  })()
  // Collapse reprint stems when trim actually removes a card, or the filled count is off.
  // Skip a no-op re-pack when the count already matches and stems are unique — that path
  // was still rewriting Q10 into Q9 and blanking a trailing slot on 2022 P1.
  // Keep known OCR-gap placeholder slots (Phys Q19…) — do not renumber holes to trailing Q49–54.
  if (factCap && !stored.some((q) => q?.adminEdited)) {
    const filledNow = stored.filter((q) => q && !isOfficialPyqPlaceholder(q))
    const trimmed = trimOverCountPyqQuestions(filledNow, factCap)
    if (trimmed.length !== filledNow.length || filledNow.length !== factCap) {
      stored = packOfficialPyqToExpected(stored, factCap, paper?.id || '', () => trimmed)
    }
  }
  /** Align scrambled bodies to fact slots, then stamp subject/type/passage (clears integer options). */
  const aligned = alignQuestionsToAdminFactSlots(stored, paper?.adminFacts, ocr)
  const withFacts =
    paper?.adminFacts?.confirmedAt
      ? assignUniqueOfficialPyqNumbers(aligned)
      : aligned
  const questions = withFacts.map((q) => ({ ...q }))
  /** @type {Array<object | null>} */
  const shown = questions.map(() => null)
  const cleaned = new Set()
  let questionsChanged =
    withFacts.length !== stored.length ||
    withFacts.some(
      (q, i) =>
        String(q?.passageText ?? '') !== String(stored[i]?.passageText ?? '') ||
        (Number(q?.printedNumber) || 0) !== (Number(stored[i]?.printedNumber) || 0) ||
        (Number(q?.questionNumber) || 0) !== (Number(stored[i]?.questionNumber) || 0) ||
        (Number(q?.pyqSlot) || 0) !== (Number(stored[i]?.pyqSlot) || 0),
    )
  // Next shared passage glued under the prior Sol. (2021 P1 Q8→Q9, Q27→Q28).
  // Still peel when adminEdited — that flag often marks an earlier heal, not a hand Sol.
  for (let i = 0; i < questions.length - 1; i += 1) {
    const q = questions[i]
    const nxt = questions[i + 1]
    if (!q || q.adminApproved === true) continue
    const nextPass = String(nxt?.passageText ?? '').trim()
    if (nextPass.length < 40) continue
    const rawSol = String(q.solution ?? '')
    const peeled = peelGluedNextPassageFromSolution(rawSol, nextPass)
    if (peeled === rawSol) continue
    const rawInst = String(q.solutionInstitute ?? '')
    const peeledInst = rawInst
      ? peelGluedNextPassageFromSolution(rawInst, nextPass)
      : rawInst
    questions[i] = {
      ...q,
      solution: peeled,
      ...(peeledInst && peeledInst !== rawInst ? { solutionInstitute: peeledInst } : {}),
    }
    questionsChanged = true
  }
  // The next list-match set starts with the same instruction line, so the sibling
  // passage probe misses it (2019 P2 Q51 kept the circle paragraph under its Sol.).
  for (let i = 0; i < questions.length; i += 1) {
    const q = questions[i]
    if (!q || q.adminApproved === true) continue
    const peeled = solutionWithoutLaterParagraph(q)
    if (peeled === String(q.solution ?? '')) continue
    questions[i] = { ...q, solution: peeled }
    questionsChanged = true
  }

  const sharedSolutions = withSharedParagraphSolution(questions)
  if (sharedSolutions !== questions) {
    sharedSolutions.forEach((q, i) => {
      if (q !== questions[i]) questions[i] = q
    })
    questionsChanged = true
  }

  function prepare(index) {
    if (cleaned.has(index)) return shown[index]
    const fresh = freshCardFor(questions, index, ocr)
    if (stemLostOcrQuestion(questions[index], fresh)) {
      questions[index] = withClosingLinesRestored(questions[index], fresh)
      questionsChanged = true
    }
    if (answerDiffersFromPrintedKey(questions[index], fresh)) {
      questions[index] = withPrintedKey(questions[index], fresh)
      questionsChanged = true
    }
    if (questions[index]?.adminApproved !== true) {
      const mended = withDamageRepaired(
        questions[index],
        fresh,
        passagesMissingSiblingFigure(questions).get(index),
        freshCardsFromOcr(ocr),
        ocr,
      )
      if (mended !== questions[index]) {
        questions[index] = mended
        questionsChanged = true
      }
    }
    const keptBlank = withScanAnswerBlankRestored(questions[index], fresh)
    if (keptBlank !== questions[index]) {
      questions[index] = keptBlank
      questionsChanged = true
    }
    const view = cleanCard(questions[index], ocr)
    const adopted =
      questions[index]?.adminApproved === true ? adoptLeftoverFixes(questions[index]) : adoptKnownFixes(questions[index], view, ocr)
    if (adopted !== questions[index]) {
      questions[index] = adopted
      questionsChanged = true
      shown[index] = cleanCard(adopted, ocr)
    } else {
      shown[index] = view
    }
    // Restoring from the scan can put back a printed number or repeated options.
    if (
      (!paper?.status || String(paper.status) === 'pending_review' || String(paper.status) === 'approved') &&
      questions[index] &&
      !isOfficialPyqPlaceholder(questions[index])
    ) {
      const tidy = cleanOfficialPyqKnownLeftovers(questions[index], ocr)
      if (tidy !== questions[index]) {
        questions[index] = tidy
        shown[index] = cleanCard(tidy, ocr)
        questionsChanged = true
      }
    }
    cleaned.add(index)
    return shown[index]
  }

  /** Go-to numbers flagged only for drawn structure codes: the PDF comparison fixes those, a scan text rebuild only adds page leftovers (2012 P2 Q26 "{"). */
  const codeOnly = new Set()

  function failedNow() {
    /** @type {number[]} */
    const failed = []
    questions.forEach((_, index) => prepare(index))
    const damage = cardDamageReasons(questions, ocr, true, false)
    questions.forEach((q, index) => {
      if (!q || isOfficialPyqPlaceholder(q)) return
      if (q.adminApproved === true) {
        if (isMatrixGridCard(q)) return
        if (hasScrapOption(questions[index]) || cardFailsLocalQuality(questions[index], ocr)) failed.push(index + 1)
        return
      }
      if (damage.has(index) || pageLeftoverReason(q, paper)) {
        failed.push(index + 1)
        return
      }
      if (
        String(q?.questionType ?? '') === 'single_correct' &&
        Array.isArray(q?.correctIndices) &&
        q.correctIndices.length > 1
      ) {
        failed.push(index + 1)
        return
      }
      if (letterAnswerCount(q) >= 1 && filledOptionCount(q) < 2) {
        failed.push(index + 1)
        return
      }
      if (
        !answerKeyOf(q).has &&
        (q?.answerSource === 'institute' || q?.solutionSource === 'institute' || q?.typeSource === 'institute_ocr')
      ) {
        failed.push(index + 1)
        return
      }
      if (isMatrixGridCard(q)) {
        if (gridCardFailsLocalQuality(q)) failed.push(index + 1)
        return
      }
      const rawBits = [q?.text, q?.passageText, ...(Array.isArray(q?.options) ? q.options : [])]
      if (rawBits.some((part) => CHECKER_NOTE.test(String(part ?? '')))) {
        failed.push(index + 1)
        return
      }
      const shown = prepare(index)
      const current = questions[index]
      if (
        givenLineDroppedUnit(current?.text) ||
        givenLineDroppedUnit(current?.passageText) ||
        storedMatchOptionsAreCutOff(current?.options) ||
        storedCardMissesOcrFix(current, ocr) ||
        hasScrapOption(current) ||
        stemLostOcrQuestion(current, freshCardFor(questions, index, ocr)) ||
        answerDiffersFromPrintedKey(current, freshCardFor(questions, index, ocr)) ||
        storedCardLacksOcrFix(current, ocr) ||
        officialPyqContentReviewMessages([shown]).length ||
        officialPyqMissingListMessage([shown]) ||
        cardFailsLocalQuality(shown, ocr)
      ) {
        failed.push(index + 1)
      }
    })
    codeOnly.clear()
    if (structureCodeRules(paper)) {
      const flagged = new Set(failed)
      questions.forEach((q, index) => {
        if (!q || isOfficialPyqPlaceholder(q) || flagged.has(index + 1) || !officialPyqScanStructureReason(q)) return
        failed.push(index + 1)
        codeOnly.add(index + 1)
      })
      failed.sort((a, b) => a - b)
    }
    return failed
  }

  let failedGoTo = failedNow()
  const initiallyFailed = [...failedGoTo]
  /** @type {Map<number, Set<string>>} */
  const triedCards = new Map()
  for (let pass = 0; pass < MAX_QUALITY_PASSES && failedGoTo.length; pass += 1) {
    let changed = false
    for (const go of failedGoTo) {
      const index = go - 1
      if (questions[index]?.adminApproved === true || codeOnly.has(go)) continue
      // The same card repairs the same way; a second try only costs time.
      const seen = triedCards.get(index) || new Set()
      triedCards.set(index, seen)
      const before = JSON.stringify(questions[index])
      if (seen.has(before)) continue
      seen.add(before)
      const repaired = withScanAnswerBlankRestored(
        repairFailingCard(questions[index], ocr),
        freshCardFor(questions, index, ocr),
      )
      if (repaired !== questions[index]) {
        questions[index] = repaired
        cleaned.delete(index)
        changed = true
        questionsChanged = true
      }
    }
    if (!changed) break
    failedGoTo = failedNow()
  }
  // A later booklet restore can put back the scan's mismatched dollars.
  let delimitersChanged = false
  for (let i = 0; i < questions.length; i += 1) {
    const q = questions[i]
    if (!q || q.adminApproved === true || cardLockedAsHandEdit(q)) continue
    let next = q
    for (const key of ['text', 'passageText', 'solution']) {
      if (typeof q[key] !== 'string' || !q[key].includes('$')) continue
      if (!mathDrawFailure(q[key])) continue
      const fixed = repairMismatchedInlineMath(q[key])
      if (fixed !== q[key] && !mathDrawFailure(fixed) && visibleLatexSourceHits(fixed).length === 0) {
        next = { ...next, [key]: fixed }
      }
    }
    if (next !== q) {
      questions[i] = next
      cleaned.delete(i)
      delimitersChanged = true
      questionsChanged = true
    }
  }
  if (delimitersChanged) failedGoTo = failedNow()
  const review = reviewOfficialPyqCards(
    questions.map((q, index) => prepare(index) || q),
    ocr,
    factsForPaper(paper)?.known ? factsForPaper(paper) : null,
    { cardsOnly: paper?.officialPyq === false },
  )
  const finalDamage = cardDamageReasons(questions, ocr, true, structureCodeRules(paper))
  questions.forEach((q, index) => {
    if (!q || finalDamage.has(index) || isOfficialPyqPlaceholder(q) || q.adminApproved === true) return
    const leftover = pageLeftoverReason(q, paper)
    if (leftover) finalDamage.set(index, leftover)
  })
  const quality = {
    ...withBookletPlacementNotes(
      withAdminFactsScanNote(
        withInstituteNotes(
          withAnswerDisagreementNote(
            withHindiOnlyFlag(mergeQualityResults(failedGoTo, review, finalDamage), ocr),
            questions,
          ),
          questions,
        ),
        paper,
        ocr,
      ),
      paper,
      ocr,
      questions,
    ),
    revision: LOCAL_QUALITY_REVISION,
    checkedAt: Date.now(),
    by: 'local',
    questionCount: questions.length,
    sameCheck: SAME_CHECK,
  }
  const stillFailed = new Set(
    Array.isArray(quality.failedGoTo) ? quality.failedGoTo.map(Number).filter((n) => n > 0) : [],
  )
  const autoFixedGoTo = initiallyFailed.filter((n) => Number(n) > 0 && !stillFailed.has(Number(n)))
  /** Adaptive Local AI: attach learned repair hints for remaining (and just-fixed) causes. */
  try {
    const hintLines = [
      ...(Array.isArray(quality.lines) ? quality.lines : []),
      ...autoFixedGoTo.map((n) => `Go to Q ${n}. Auto-repair corrected this card.`),
    ]
    const localAiHints = []
    for (const line of hintLines.slice(0, 40)) {
      const tip = getAdaptiveRepairSuggestion({ message: String(line) })
      if (!tip?.learned || !tip.bestFix) continue
      localAiHints.push({
        message: String(line).slice(0, 220),
        knownErrorId: tip.knownErrorId,
        bestFix: tip.bestFix,
        confidence: tip.confidence,
        preferAuto: tip.preferAuto,
        summary: tip.summary,
      })
    }
    if (localAiHints.length) quality.localAiHints = localAiHints
  } catch {
    /* learning optional */
  }
  // Card heals can restore duplicate OCR labels — re-apply unique 1..N slots before save.
  const hasDupSlots =
    questions.length > 1 &&
    new Set(questions.map((q) => Number(q?.pyqSlot ?? q?.questionNumber) || 0)).size < questions.length
  const numbered = questionsChanged || hasDupSlots ? assignUniqueOfficialPyqNumbers(questions) : questions
  if (
    numbered.some(
      (q, i) =>
        Number(q?.pyqSlot) !== Number(questions[i]?.pyqSlot) ||
        Number(q?.questionNumber) !== Number(questions[i]?.questionNumber) ||
        Number(q?.printedNumber) !== Number(questions[i]?.printedNumber),
    )
  ) {
    questionsChanged = true
  }
  return {
    paper: { ...paper, questions: numbered },
    quality,
    questionsChanged,
    autoFixedGoTo,
    initiallyFailedGoTo: initiallyFailed,
  }
}

/** Read the damage present in a new upload before the first repair changes it. */
export function officialPyqInitialUploadCheck(paper) {
  const questions = Array.isArray(paper?.questions) ? paper.questions : []
  const ocr = stripHindiOcr(String(paper?.preparedText || getOfficialPyqPendingOcrText(paper?.id) || ''))
  const damage = cardDamageReasons(questions, ocr, true, structureCodeRules(paper))
  const groups = new Map()
  for (const [index, reason] of damage) {
    if (!reason) continue
    const key = String(reason).trim()
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(index + 1)
  }
  const lines = [...groups].map(([reason, nums]) => `Go to Q ${nums.join(', ')}. ${reason}`)
  const failedGoTo = [...damage.keys()].map((i) => i + 1).sort((a, b) => a - b)
  return { passed: lines.length === 0, failedGoTo, lines }
}

/**
 * Run the same local check the red banner uses, then save the list mark.
 * Stored OCR only. Does not publish or change status.
 * Pending: every auto-fix is saved, and a card count off the facts is rebuilt from the stored
 * OCR only when a rebuild lands exactly on the facts count. Approved: only cards that failed
 * the check change; a wrong count is flagged, never restructured.
 * Published: checked and flagged only; students' questions are never rewritten here.
 * Auto-fix stops at 4 passes, or as soon as a pass finds nothing to fix.
 * @param {object | null | undefined} paper
 */
export function persistOfficialPyqQualityRun(paper) {
  if (!paper?.id) return null
  let full = getOfficialPyqPendingPaper(paper.id) || paper
  let ocr = getOfficialPyqPendingOcrText(paper.id) || String(full?.preparedText ?? '')
  const questionsAtStart = JSON.stringify(full?.questions)
  if (String(full?.status ?? '') === 'pending_review' && !full?.instituteSolutions?.rebuiltFromOcr) {
    const rb = maybeRebuildPendingFromSolutionsOcr(full.id, {
      institute: full.instituteSolutions?.institute || full.sourceLabel,
    })
    if (rb.rebuilt && rb.paper) {
      full = getOfficialPyqPendingPaper(paper.id) || rb.paper
      ocr = getOfficialPyqPendingOcrText(paper.id) || String(full?.preparedText ?? '')
    }
  }
  // Older booklet rebuilds sorted by printed number only and mixed Physics/Chem/Math.
  // Re-run once with subject-ordered continuous slots when the flag is missing.
  if (
    String(full?.status ?? '') === 'pending_review' &&
    full?.instituteSolutions?.rebuiltFromOcr &&
    !full?.instituteSolutions?.subjectOrdered &&
    ocrLooksLikeInstituteSolutionsBooklet(ocr)
  ) {
    try {
      const ordered = rebuildOfficialPyqFromInstituteSolutionsOcr(full.id, {
        institute: full.instituteSolutions?.institute || full.sourceLabel,
        ocrText: ocr,
      })
      if (ordered?.ok && ordered.paper) {
        full = getOfficialPyqPendingPaper(paper.id) || ordered.paper
        ocr = getOfficialPyqPendingOcrText(paper.id) || String(full?.preparedText ?? '') || ocr
      }
    } catch {
      /* keep prior cards; later Auto-fix may still rebuild */
    }
  }
  // A booklet rebuild can still be short, or park Chemistry in the Physics slots,
  // when a FIITJEE title heading was not read as Physics (2020 P1).
  if (
    String(full?.status ?? '') === 'pending_review' &&
    full?.instituteSolutions?.rebuiltFromOcr &&
    instituteBookletRebuildNeeded(full, ocr)
  ) {
    try {
      const again = rebuildOfficialPyqFromInstituteSolutionsOcr(full.id, {
        institute: full.instituteSolutions?.institute || full.sourceLabel,
        ocrText: ocr,
      })
      if (again?.ok && again.paper) {
        full = getOfficialPyqPendingPaper(paper.id) || again.paper
        ocr = getOfficialPyqPendingOcrText(paper.id) || String(full?.preparedText ?? '') || ocr
      }
    } catch {
      /* keep prior cards; quality still flags the short or shifted paper */
    }
  }
  if (String(full?.status ?? '') === 'pending_review' && ocrLooksLikeInstituteSolutionsBooklet(ocr)) {
    const expectedHeal = Math.max(
      Math.floor(Number(full?.adminFacts?.totalQuestions) || 0),
      Math.floor(Number(full?.uploadConfirmedExpected) || 0),
      Math.floor(Number(full?.expectedQuestionCount) || 0),
    )
    if (expectedHeal >= 8) {
      const missingBefore = listOfficialPyqMissingSlots(full?.questions, expectedHeal)
      if (missingBefore.length) {
        const slotHeal = healMissingOfficialPyqSlotsFromSolutionsOcr(full.id, {
          institute: full.instituteSolutions?.institute || full.sourceLabel,
        })
        if (slotHeal.ok && slotHeal.added > 0 && slotHeal.paper) {
          full = getOfficialPyqPendingPaper(paper.id) || slotHeal.paper
          ocr = getOfficialPyqPendingOcrText(paper.id) || String(full?.preparedText ?? '')
        }
      }
    }
    try {
      const aligned = realignOfficialPyqCardsFromInstituteOcr(full.id, {
        institute: full.instituteSolutions?.institute || full.sourceLabel,
        ocrText: ocr,
      })
      if (aligned.ok && aligned.changed > 0 && aligned.paper) {
        full = getOfficialPyqPendingPaper(paper.id) || aligned.paper
        ocr = getOfficialPyqPendingOcrText(paper.id) || String(full?.preparedText ?? '') || ocr
      }
    } catch {
      /* realign is best-effort; quality still checks the saved cards */
    }
  }
  // Even after an institute booklet rebuild (which skips a full OCR re-split), fill
  // remaining empty placeholder slots from a fresh Mathpix split of the same OCR.
  // Skip when the OCR is the institute solutions booklet: splitting that as a
  // "question paper" then aligning steals real Chem/Math numerical stems
  // (2021 P1 Q24/Q28 wiped after Quality on a subject-ordered rebuild).
  if (
    String(full?.status ?? '') === 'pending_review' &&
    !(
      Boolean(full?.instituteSolutions?.rebuiltFromOcr) &&
      ocrLooksLikeInstituteSolutionsBooklet(ocr)
    )
  ) {
    try {
      const gap = fillPlaceholderSlotsFromOcrSplit(full?.questions, ocr, full?.adminFacts)
      if (gap.stemsFilled > 0) {
        const savedGap = updateOfficialPyqPendingPaper(full.id, { questions: gap.questions })
        if (savedGap) {
          full = getOfficialPyqPendingPaper(paper.id) || savedGap
          ocr = getOfficialPyqPendingOcrText(paper.id) || String(full?.preparedText ?? '') || ocr
        }
      }
    } catch {
      /* gap fill is best-effort */
    }
  }
  const previousFailedGoTo = Array.isArray(full?.localQuality?.failedGoTo)
    ? full.localQuality.failedGoTo.map(Number).filter((n) => n > 0)
    : []
  const previousLines = Array.isArray(full?.localQuality?.lines)
    ? full.localQuality.lines.filter(Boolean)
    : []
  const status = String(full?.status ?? '')
  const countOff = status === 'pending_review' ? countOffFacts(full, stripHindiOcr(ocr)) : 0
  // Never re-split a paper already rebuilt from institute solutions OCR (FIITJEE JEE Main booklet).
  const skipOcrResplit = Boolean(full?.instituteSolutions?.rebuiltFromOcr)
  const requireCount =
    status === 'pending_review' && !skipOcrResplit ? rebuildTarget(full, stripHindiOcr(ocr)) : 0
  const attempt = `${full.id}|${requireCount}|${full.questions?.length ?? 0}|${ocr.length}`
  if (requireCount && !countRepairTried.has(attempt)) {
    let rebuilt = false
    try {
      const storedNow = (Array.isArray(full?.questions) ? full.questions : []).filter(
        (q) => q && !isOfficialPyqPlaceholder(q),
      )
      const hasAdminEdit = storedNow.some((q) => Boolean(q?.adminEdited))
      const hasCrossReprints = officialPyqQuestionsHaveCrossSubjectReprints(storedNow)
      const confirmedFacts = Boolean(full?.adminFacts?.confirmedAt)
      // Prefer this paper's own preparedText — in-memory OCR from an earlier paper
      // must not make a short/missing scan look complete enough to rebuild.
      const ocrForSplit = stripHindiOcr(
        String(full?.preparedText ?? '').trim().length >= 80 ? full.preparedText : ocr,
      )
      let ocrSplitCount = 0
      try {
        ocrSplitCount = paperItemsFromMathpixOcr(ocrForSplit).filter((q) =>
          String(q?.text ?? '').trim(),
        ).length
      } catch {
        ocrSplitCount = 0
      }
      // 1. Try clean OCR re-split first (merges a split question back into the exact count).
      // OCR must actually contain requireCount stems. A short/missing scan must not
      // "rebuild" to the facts count and erase the stored over-count warning.
      if (
        !hasCrossReprints &&
        ocrSplitCount >= requireCount &&
        reExtractOfficialPyqPendingPaperLocal(full, { requireCount })?.ok
      ) {
        rebuilt = true
        full = getOfficialPyqPendingPaper(paper.id) || full
        ocr = getOfficialPyqPendingOcrText(paper.id) || String(full?.preparedText ?? '') || ocr
      }
      // 2. Otherwise collapse Gemini page-rescue over-count (> target+2), or
      //    cross-subject institute reprints (fake 51). Confirmed facts only trim when
      //    over-count — equal count + a false "same question" flag was blanking Q50
      //    on 2022 P1 (reaction-sequence near-twins Q49/Q50).
      // Never drop an admin-edited card.
      const shouldTrim =
        !rebuilt &&
        !hasAdminEdit &&
        status === 'pending_review' &&
        storedNow.length >= requireCount &&
        (hasCrossReprints ||
          storedNow.length > requireCount + 2 ||
          (confirmedFacts && storedNow.length > requireCount))
      if (shouldTrim) {
        const beforeAll = Array.isArray(full?.questions) ? full.questions : []
        let trimmed = packOfficialPyqToExpected(
          beforeAll.length ? beforeAll : storedNow,
          requireCount,
          full.id,
          (qs, cap) => {
            let t = trimOverCountPyqQuestions(qs, cap)
            if (confirmedFacts && t.length > cap) t = t.slice(0, cap)
            return t
          },
        )
        const collapsed = trimmed.length !== beforeAll.length || trimmed.length <= requireCount
        if (collapsed && (trimmed.length !== beforeAll.length || confirmedFacts)) {
          if (trimmed.length !== beforeAll.length || trimmed.some((q, i) => q !== beforeAll[i])) {
            const savedTrim = updateOfficialPyqPendingPaper(full.id, {
              questions: trimmed,
              expectedQuestionCount: requireCount,
            })
            if (savedTrim) {
              rebuilt = true
              full = getOfficialPyqPendingPaper(paper.id) || savedTrim
              ocr = getOfficialPyqPendingOcrText(paper.id) || String(full?.preparedText ?? '') || ocr
            }
          }
        }
      }
    } catch {
      /* keep the stored cards; the count line still blocks approval */
    }
    // Only a miss is remembered: the same broken cards uploaded again must be rebuilt again.
    // A rebuild for duplicate / leaked cards (count already right) runs once per card set.
    if (!rebuilt || !countOff) countRepairTried.add(attempt)
  }
  if (status === 'published') {
    let quality
    try {
      quality = localOfficialPyqQualityCheck({ ...full, preparedText: ocr || full?.preparedText })
    } catch {
      return full
    }
    const saved = updateOfficialPyqPendingPaper(full.id, { localQuality: quality })
    return saved ? { ...saved, questionsChanged: false } : null
  }
  let repaired
  try {
    repaired = repairOfficialPyqUntilQuality({ ...full, preparedText: ocr || full?.preparedText })
  } catch (err) {
    console.error('Quality repair failed', err)
    const quality = {
      passed: false,
      failedGoTo: [],
      lines: ['The quality check stopped early. Run the check again.'],
      revision: LOCAL_QUALITY_REVISION,
      checkedAt: Date.now(),
      by: 'local',
      questionCount: Array.isArray(full?.questions) ? full.questions.length : 0,
      sameCheck: SAME_CHECK,
    }
    return updateOfficialPyqPendingPaper(full.id, { localQuality: quality })
  }
  const stored = Array.isArray(full?.questions) ? full.questions : []
  /** @type {Record<string, any>} */
  const updates = { localQuality: repaired.quality }
  let questionsChanged = false
  if (repaired.questionsChanged && Array.isArray(repaired.paper?.questions)) {
    let next = repaired.paper.questions
    if (status === 'approved') {
      const before = localOfficialPyqQualityCheck({ ...full, preparedText: ocr || full?.preparedText })
      const failing = new Set(before.failedGoTo.map((n) => n - 1))
      next = next.map((q, i) => (failing.has(i) ? q : stored[i] ?? q))
      updates.allowPublishedQuestionWrite = true
    }
    if (next.length !== stored.length || next.some((q, i) => JSON.stringify(q) !== JSON.stringify(stored[i]))) {
      updates.questions = next
      /** Leftover fixes, scan damage and the printed answer also reach cards the admin edited — junk and a wrong key are never an admin choice. */
      updates.releaseAdminEditIndexes = next
        .map((q, i) => {
          if (!stored[i]) return -1
          if (hasScrapOption(stored[i]) && !hasScrapOption(q)) return i
          if (
            officialPyqCardIsMachineEdited(stored[i]) &&
            repairInstituteCardOptions(stored[i]?.options) &&
            !repairInstituteCardOptions(q?.options)
          ) {
            return i
          }
          if (scanDamageRepaired(stored[i], q)) return i
          if (instituteSolutionDirtyReason(stored[i]?.solution) && !instituteSolutionDirtyReason(q?.solution)) return i
          if (dropOptionFigureRepeatingStem(stored[i]) !== stored[i] && dropOptionFigureRepeatingStem(q) === q) return i
          const source = ocr || String(full?.preparedText ?? '')
          const fresh = freshCardFor(stored, i, source)
          const items = freshCardsFromOcr(source)
          if (stemLeakReason(stored[i], fresh, items, source) && !stemLeakReason(q, fresh, items, source)) return i
          if (scanTidyReason(stored[i], source) && !scanTidyReason(q, source)) return i
          if (stemRepeatsOptionPictures(stored[i]) && !stemRepeatsOptionPictures(q)) return i
          if (!String(stored[i]?.passageText ?? '').trim() && String(q?.passageText ?? '').trim()) return i
          if (!answerKeyOf(stored[i]).has && answerKeyOf(q).has) return i
          if (drawnReason(stored[i]) && !drawnReason(q)) return i
          if (chapterReason(stored[i]) && !chapterReason(q)) return i
          if (
            stored[i]?.correctNumerical == null &&
            q?.correctNumerical != null &&
            (stored[i]?.correctIndex != null || (Array.isArray(stored[i]?.correctIndices) && stored[i].correctIndices.length))
          ) {
            return i
          }
          if (leftoverPrintedKeyInSolution(stored[i]) && !leftoverPrintedKeyInSolution(q)) return i
          if (String(stored[i]?.solution ?? '') !== String(q?.solution ?? '') && officialPyqCardIsMachineEdited(stored[i])) return i
          return answerDiffersFromPrintedKey(stored[i], fresh) && !answerDiffersFromPrintedKey(q, fresh) ? i : -1
        })
        .filter((i) => i >= 0)
      questionsChanged = true
    }
  }
  // Keep pending papers on the confirmed / upload-confirmed size after repair.
  // Only pack when trim actually drops a reprint or the filled count is off —
  // unconditional re-pack was blanking Q50 and shifting cards on 2022 P1.
  const confirmedCap = Math.max(
    Math.floor(Number(full?.adminFacts?.totalQuestions) || 0),
    Math.floor(Number(full?.uploadConfirmedExpected) || 0),
  )
  const packIfNeeded = (questions, paperId) => {
    const list = Array.isArray(questions) ? questions : []
    if (confirmedCap < 8 || list.length < 2) return null
    const filledNow = list.filter((q) => q && !isOfficialPyqPlaceholder(q))
    // Right count: only collapse clear cross-subject reprints — never turn Q50 into a
    // hole because a near-twin stem (2022 P1 Q49/Q50) was briefly copied onto it.
    if (
      filledNow.length === confirmedCap &&
      !officialPyqQuestionsHaveCrossSubjectReprints(filledNow)
    ) {
      return null
    }
    const trimmed = trimOverCountPyqQuestions(filledNow, confirmedCap)
    if (trimmed.length === filledNow.length && filledNow.length === confirmedCap) return null
    return packOfficialPyqToExpected(list, confirmedCap, paperId, () => trimmed)
  }
  if (status === 'pending_review' && Array.isArray(updates.questions)) {
    const capped = packIfNeeded(updates.questions, full.id)
    if (capped) {
      updates.questions = capped
      questionsChanged = true
    }
  }
  let saved = updateOfficialPyqPendingPaper(full.id, updates)
  // Admin-edit keep can re-insert an orphan / reprint — clamp + reserve again.
  if (saved && status === 'pending_review' && Array.isArray(saved.questions)) {
    const capped = packIfNeeded(saved.questions, full.id)
    if (capped) {
      saved = updateOfficialPyqPendingPaper(full.id, { questions: capped }) || saved
      questionsChanged = true
    }
  }
  // The store keeps edited cards, so the saved list can differ from the repaired one;
  // the mark must describe the cards that were saved.
  const bookletTail = status === 'pending_review' && ocrLooksLikeInstituteSolutionsBooklet(ocr)
  // The booklet pass below checks the saved cards anyway.
  if (saved && updates.questions && !bookletTail) {
    try {
      const quality = localOfficialPyqQualityCheck({ ...saved, preparedText: ocr || saved.preparedText })
      if (JSON.stringify(quality.failedGoTo) !== JSON.stringify(repaired.quality?.failedGoTo) || quality.passed !== repaired.quality?.passed) {
        saved = updateOfficialPyqPendingPaper(full.id, { localQuality: quality }) || saved
      }
    } catch {
      /* keep the repair's mark */
    }
  }
  // Approved repair can rewrite cards in memory and then keep the stored cards.
  // The mark must describe the cards that stayed saved.
  if (saved && status === 'approved') {
    try {
      const quality = localOfficialPyqQualityCheck({ ...saved, preparedText: ocr || saved.preparedText })
      if (
        JSON.stringify(quality.failedGoTo) !== JSON.stringify(saved.localQuality?.failedGoTo) ||
        quality.passed !== saved.localQuality?.passed
      ) {
        saved = updateOfficialPyqPendingPaper(full.id, { localQuality: quality }) || saved
      }
    } catch {
      /* keep the saved mark */
    }
  }
  if (saved && status === 'pending_review' && Array.isArray(saved.questions)) {
    const cleaned = dropStaleOfficialPyqCompares(saved.questions, saved.localQuality?.failedGoTo)
    if (cleaned !== saved.questions) {
      saved = updateOfficialPyqPendingPaper(full.id, { questions: cleaned }) || saved
      questionsChanged = true
    }
  }
  // Quality repair can put a wrong from-paper Sol. back on a booklet card. Realign again.
  const scan = status === 'pending_review' ? stripHindiOcr(ocr || String(saved?.preparedText ?? '')) : ''
  const lastCleanup = (q) => (!q || isOfficialPyqPlaceholder(q) ? q : cleanOfficialPyqKnownLeftovers(q, scan))
  if (saved && bookletTail) {
    try {
      const aligned = realignOfficialPyqCardsFromInstituteOcr(saved.id, {
        institute: saved.instituteSolutions?.institute || saved.sourceLabel,
        ocrText: ocr,
      })
      if (aligned.ok && aligned.changed > 0 && aligned.paper) {
        saved = getOfficialPyqPendingPaper(saved.id) || aligned.paper
        questionsChanged = true
      }
      // Realign can put a dirty booklet Sol. back. Heal the stored cards, then mark.
      if (saved && Array.isArray(saved.questions)) {
        const healed = saved.questions.map((q) => {
          if (!q || q.adminApproved === true) return q
          if (
            String(q.solutionSource ?? '') !== 'institute' &&
            String(q.typeSource ?? '') !== 'institute_ocr' &&
            !officialPyqCardIsMachineEdited(q)
          ) {
            return q
          }
          return repairFailingCard(withLayoutRepaired(q), ocr || String(saved.preparedText ?? ''))
        })
        const source = ocr || String(saved.preparedText ?? '')
        // This last repair can bring back repeated options and page leftovers.
        const kept = healed.map((q, index) => lastCleanup(withScanAnswerBlankRestored(q, freshCardFor(healed, index, source))))
        const same =
          kept.length === saved.questions.length &&
          kept.every((q, i) => JSON.stringify(q) === JSON.stringify(saved.questions[i]))
        if (!same) {
          saved = updateOfficialPyqPendingPaper(saved.id, { questions: kept }) || saved
          questionsChanged = true
        }
        const quality = localOfficialPyqQualityCheck({ ...saved, preparedText: ocr || saved.preparedText })
        saved = updateOfficialPyqPendingPaper(saved.id, { localQuality: quality }) || saved
      }
    } catch (err) {
      console.error('Final quality cleanup failed', err)
      try {
        const quality = localOfficialPyqQualityCheck({ ...saved, preparedText: ocr || saved.preparedText })
        saved = updateOfficialPyqPendingPaper(saved.id, { localQuality: quality }) || saved
      } catch {
        /* keep the quality mark */
      }
    }
  } else if (saved && status === 'pending_review' && Array.isArray(saved.questions)) {
    try {
      const kept = saved.questions.map(lastCleanup)
      if (kept.some((q, i) => q !== saved.questions[i])) {
        saved = updateOfficialPyqPendingPaper(saved.id, { questions: kept }) || saved
        questionsChanged = true
        const quality = localOfficialPyqQualityCheck({ ...saved, preparedText: ocr || saved.preparedText })
        saved = updateOfficialPyqPendingPaper(saved.id, { localQuality: quality }) || saved
      }
    } catch (err) {
      console.error('Final quality cleanup failed', err)
    }
  }
  if (saved?.localQuality && saved.status === 'pending_review') {
    try {
      const id = saved.id
      void import('./officialPyqPipelineErrors.js')
        .then((m) => {
          const current = getOfficialPyqPendingPaper(id)
          if (current?.localQuality) m.finishPipelineRepairLog(current, current.localQuality, { final: false })
        })
        .catch(() => {})
    } catch {
      /* logging must never stop a quality check */
    }
  }
  if (saved?.localQuality) {
    try {
      const quality = saved.localQuality
      const paperId = saved.id
      const autoFixedGoTo = Array.isArray(repaired?.autoFixedGoTo) ? repaired.autoFixedGoTo : []
      void import('./appErrorLog.js')
        .then((m) =>
          m.syncQualityCheckAppErrors({
            paperId,
            quality,
            previousFailedGoTo,
            previousLines,
            autoFixedGoTo,
            source: 'official_pyq',
          }),
        )
        .catch(() => {})
    } catch {
      /* never block quality */
    }
  }
  // Steps that undo each other leave the paper as it was; callers must not treat that as progress.
  if (saved && questionsChanged && status === 'pending_review') {
    questionsChanged = JSON.stringify(saved.questions) !== questionsAtStart
  }
  return saved ? { ...saved, questionsChanged } : null
}

/**
 * The facts count when a pending paper's card count is off it (questions missing or split),
 * else 0. Stored OCR only.
 * @param {any} paper
 */
export function officialPyqCountRepairNeeded(paper) {
  if (!paper?.id || String(paper.status ?? '') !== 'pending_review') return 0
  const full = getOfficialPyqPendingPaper(paper.id) || paper
  const ocr = getOfficialPyqPendingOcrText(paper.id) || String(full?.preparedText ?? '')
  return rebuildTarget(full, stripHindiOcr(ocr))
}

/**
 * Check the next pending paper that does not yet have this revision.
 * Approved and published papers are not rewritten by this background pass:
 * a full recheck of every saved paper freezes the page, and a later rule must
 * not change cards that already passed review.
 * Returns 'more' when another paper is still waiting, 'done' when finished.
 */
const qualitySaveSkipped = new Set()
const RECHECK_STATUSES = ['pending_review']

function papersWaitingForCheck() {
  return RECHECK_STATUSES.flatMap((status) => listOfficialPyqPendingSummaries(status)).filter(
    (paper) => paper?.id && !qualitySaveSkipped.has(paper.id) && !qualityIsCurrent(paper),
  )
}

export function checkNextPendingPaper() {
  const next = papersWaitingForCheck()[0]
  if (!next?.id) return { status: 'done', paperId: '', changed: false }
  const saved = persistOfficialPyqQualityRun(next)
  if (!saved || !qualityIsCurrent(saved)) qualitySaveSkipped.add(next.id)
  const waiting = papersWaitingForCheck().length > 0
  return {
    status: waiting ? 'more' : 'done',
    paperId: next.id,
    changed: Boolean(saved?.questionsChanged),
  }
}
