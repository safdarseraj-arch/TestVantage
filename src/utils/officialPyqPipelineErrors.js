/**
 * Pipeline diagnostics for the Error log. Groups are based on the reported error itself,
 * including older entries whose saved cause was matched incorrectly.
 */
import { changeAppErrorLog, listAppErrorsSync } from './appErrorLog.js'

const C = (id, title, stage, action, files, pattern = null) => ({ id, title, stage, action, files, pattern })

export const PIPELINE_CATEGORIES = [
  C('app', 'App loading or crash', 'Application', 'Fix the failing app code and add a test that loads or runs the same screen.', ['src/components/ErrorBoundary.jsx']),
  C('service', 'AI or helper service unavailable', 'Services', 'Check the helper service and retry limits. Make sure local repair still runs when AI does not answer.', ['src/utils/officialPyqUploadRepair.js', 'src/utils/officialPyqOriginalCompare.js'],
    /did not answer in time|timed? ?out|timeout|failed to fetch|network ?error|hybrid ai (is )?not running|port 8000|quota|rate limit|service unavailable|econnrefused/i),
  C('missing-questions', 'Missing questions at upload', 'Reading and splitting the PDF', 'Improve how the PDF is split into questions, especially booklets that restart numbering and questions that share a paragraph. Add the affected paper layout as a test.', ['src/utils/pyqGeminiExtract.js', 'src/utils/instituteSolutionsParse.js', 'src/utils/officialPyqMissingSlots.js', 'src/utils/officialPyqHealFromSavedPdf.js']),
  C('extra-questions', 'Extra or split questions', 'Reading and splitting the PDF', 'Check why one printed question was split into several cards or repeated during extraction.', ['src/utils/pyqGeminiExtract.js', 'src/utils/officialPyqMissingSlots.js']),
  C('rejected', 'Extracted questions rejected', 'Reading and splitting the PDF', 'Check why extracted rows were rejected and recover valid questions from the saved scan.', ['src/utils/pyqGeminiExtract.js', 'src/utils/bulkExtractClean.js']),
  C('upload-failed', 'Upload or original PDF storage failed', 'Upload', 'Check the upload step that failed and keep the saved scan so the upload can be retried.', ['src/utils/officialPyqImportFile.js', 'src/pages/OfficialPyqPending.jsx']),
  C('repair-failed', 'Automatic repair stopped or skipped a step', 'Automatic repair', 'Fix the repair step that failed and make sure the remaining repair steps still run.', ['src/utils/officialPyqUploadRepair.js', 'src/utils/officialPyqAutoFix.js']),
  C('not-found', 'Compare could not locate the question', 'Comparing with the original', 'Improve matching between saved questions and original PDF pages, including restarted numbering and shared passages.', ['src/utils/officialPyqOriginalCompare.js', 'official_pyq_compare.py'],
    /was not found in the original|not found on the original|could not (locate|find).*original/i),
  C('crop', 'Pictures cut off, overlapping, or including extra content', 'Picture cropping', 'Adjust crop boundaries so the whole drawing and its labels are included, while neighbouring text and page footers stay outside.', ['src/utils/officialPyqCutOptionCrops.js', 'src/utils/officialPyqPrintedSolutionCrop.js', 'official_pyq_compare.py'],
    /footer|(picture|image|figure|crop|drawing|diagram|label)s?\b.{0,45}\b(cut|clipped|truncat|overlap)|cut[- ]off.{0,30}(picture|image|figure|crop|drawing)|crop.{0,30}(extra|wrong|too (small|large|wide))|split into (two|multiple|several).{0,20}(crop|image)|still the scan crop|overlapping crops/i),
  C('chemical', 'Chemical structures shown as text', 'Chemical structures', 'Replace chemical structure codes with the printed structures from the original page during upload.', ['src/utils/officialPyqAutoFix.js', 'src/utils/labelledFigureOptions.js'],
    /smiles|chemical structures?|reaction scheme/i),
  C('passage', 'Shared passage missing or attached to the wrong question', 'Reading and splitting the PDF', 'Improve detection of shared passages and attach each passage only to the questions that belong to it.', ['src/utils/passage.js', 'src/utils/officialPyqInstituteSolutions.js'],
    /passage|paragraph|wrong subject|another subject/i),
  C('math', 'Math or symbols read incorrectly', 'Reading text and math', 'Restore misread formulas and symbols from the original page before saving, and check that every formula displays correctly.', ['src/utils/officialPyqLocalQuality.js', 'src/utils/mathDrawCheck.js', 'src/utils/visibleLatexSource.js'],
    /math|latex|\btex\b|matrix|matrices|determinant|fraction|blank (square )?box|square boxes|unread|symbol|exponent|dollar sign|garbled|corrupted|unreadable|reaction arrow/i),
  C('glued', 'Glued words or options', 'Text cleanup', 'Split joined words and options during the first upload, and keep the cleaned text when the paper is saved again.', ['src/utils/officialPyqCardTidy.js', 'src/utils/officialPyqFinalCleanup.js'],
    /glued|joined together|spaces? (are )?missing|missing spaces?|no spaces?/i),
  C('layout', 'Lists, tables, or layout', 'Layout', 'Preserve the printed rows and columns of lists and tables when creating and displaying the question.', ['src/utils/restoreMatchListsOcr.js', 'src/utils/matrixGridPyq.js'],
    /list[- ]?i+|layout|table|align|rows?\b.*\bsame\b|two-column/i),
  C('missing-options', 'Missing or incomplete options', 'Reading and splitting the PDF', 'Recover missing options and their labels from the original question before saving.', ['src/utils/pyqGeminiExtract.js', 'src/utils/labelledFigureOptions.js', 'src/utils/officialPyqLocalQuality.js'],
    /options?\b.{0,80}\b(missing|incomplete|empty|blank|lost)|(missing|incomplete|empty|lost)\b.{0,60}\boptions?|fewer than four/i),
  C('extra-text', 'Extra or repeated text', 'Text cleanup', 'Remove printed question numbers, repeated options, solutions, and footer text from the question during upload and prevent later saves from restoring them.', ['src/utils/officialPyqFinalCleanup.js', 'src/utils/officialPyqCardTidy.js', 'src/utils/officialPyqPendingStore.js'],
    /extra|redundant|repeated|repeats|duplicate|leftover|printed question number|contains (the )?(solution|solutions)|solution text|includes (the )?solutions|raw pdf|key line/i),
  C('missing-figures', 'Missing pictures', 'Picture cropping', 'Find and attach every printed drawing to the correct question, option, or solution during upload.', ['src/utils/officialPyqHealFromSavedPdf.js', 'src/utils/officialPyqPrintedSolutionCrop.js', 'src/utils/labelledFigureOptions.js'],
    /figure|picture|image|drawing|diagram|includegraphics/i),
  C('answers', 'Missing or incorrect answers or solutions', 'Answers and solutions', 'Improve matching of printed answers and solutions to the correct question.', ['src/utils/instituteSolutionsParse.js', 'src/utils/officialPyqInstituteSolutions.js', 'src/utils/officialPyqPrintedSolutionCrop.js'],
    /answer|solution|\bkey\b/i),
  C('missing-text', 'Missing or cut-off question text', 'Reading text and math', 'Compare the question with the saved scan and restore missing words, labels, and answer blanks.', ['src/utils/extendTruncatedStem.js', 'src/utils/officialPyqFinalCleanup.js', 'src/utils/officialPyqLocalQuality.js'],
    /missing|cut off|truncat|empty|incomplete|lost|first word/i),
]

const BY_ID = new Map(PIPELINE_CATEGORIES.map((c) => [c.id, c]))
const UNKNOWN = C('unknown', 'Other or unclear errors', 'Needs investigation', 'Review the example questions against the original PDF and add a specific check if the same problem appears again.', ['src/utils/officialPyqLocalQuality.js'])

export function pipelineCategory(id) {
  return BY_ID.get(id) || UNKNOWN
}

function classifyText(text) {
  for (const c of PIPELINE_CATEGORIES) {
    if (c.pattern && c.pattern.test(text)) return c.id
  }
  return 'unknown'
}

/** @returns {string[]} */
export function classifyPipelineError(entry) {
  if (!entry) return ['unknown']
  if (entry.pipeline?.category && BY_ID.has(entry.pipeline.category)) return [entry.pipeline.category]
  if (entry.source === 'runtime') return ['app']
  let text = String(entry.message || '').replace(/^Go to Q\s*[\d,\s]+\.\s*/i, '').trim()
  text = text.replace(/^The words match the original, but the quality check flags Q\s*\d+:\s*/i, '')
  if (/Quality check flagged this card|Auto-repair corrected this card|Quality check failed for Q|^Quality check did not pass/i.test(text)) {
    return ['unknown']
  }
  if (entry.source === 'upload') {
    const c = classifyText(text)
    return [c === 'unknown' ? 'upload-failed' : c]
  }
  if (entry.source === 'hybrid' && classifyText(text) === 'unknown') return ['service']
  // A comparison can report several different problems on one question.
  const parts = String(entry.source || '').startsWith('compare') || entry.source === 'user_report'
    ? text.split(/;\s+|\.\s+(?=[A-Z])/)
    : [text]
  const ids = [...new Set(parts.map((p) => p.trim()).filter(Boolean).map(classifyText))]
  const known = ids.filter((id) => id !== 'unknown')
  return known.length ? known : ['unknown']
}

export function pipelineQuestionNumbers(entry) {
  const saved = entry?.pipeline?.questions
  if (Array.isArray(saved) && saved.length) return saved.map(Number).filter((n) => n > 0)
  const m = String(entry?.message || '').match(/(?:Go to Q|quality check flags Q)\s*([\d]+(?:\s*,\s*\d+)*)/i)
  if (m) return [...new Set(m[1].split(/\s*,\s*/).map(Number).filter((n) => n > 0))]
  const n = Number(entry?.goTo)
  return n > 0 ? [n] : []
}

export function pipelinePaperLabel(paper, fallback = '') {
  if (!paper) return fallback || 'Paper not recorded'
  let label = String(paper.paperLabel || paper.paperName || '').trim()
  if (!label) label = `${paper.exam || 'Paper'} ${paper.year || ''}`.trim()
  const session = String(paper.session || '').trim()
  if (session && !label.toLowerCase().replace(/\s+/g, '').includes(session.toLowerCase().replace(/\s+/g, ''))) {
    label += ` · ${session}`
  }
  return label
}

function filledCount(questions) {
  return (Array.isArray(questions) ? questions : []).filter(
    (q) => q && q.placeholder !== true && String(q.text ?? q.stem ?? '').trim(),
  ).length
}

export function readPipelineExtractSummary(notes) {
  const text = String(notes || '')
  const line = text.match(/^Extract summary:[^\n]+/im)?.[0] || ''
  const found = line.match(/(?:Found|Rebuilt)\s+(\d+)\s+questions/i)
  const detected = line.match(/detected\s*~\s*(\d+)/i)
  const rejected = line.match(/(\d+)\s+Gemini row\(s\) rejected/i)
  const source = line.match(/source:\s*([^·]+)/i)
  const file = text.match(/^Imported from\s+([^\n]+)/im)
  return {
    line,
    found: found ? Number(found[1]) : null,
    detected: detected ? Number(detected[1]) : 0,
    rejected: rejected ? Number(rejected[1]) : 0,
    source: source ? source[1].trim() : '',
    fileName: file ? file[1].trim() : '',
    rebuilt: /Rebuilt\s+\d+/i.test(line),
  }
}

function expectedCount(paper, summary, initial = false) {
  const admin = Number(paper?.adminFacts?.totalQuestions)
  if (!initial && paper?.adminFacts?.confirmedAt && admin > 0) return admin
  const confirmed = Number(paper?.uploadConfirmedExpected)
  if (confirmed > 0) return confirmed
  const expected = Number(paper?.expectedQuestionCount)
  if (expected > 0) return expected
  return summary.detected || 0
}

function iso(value) {
  const d = new Date(value || Date.now())
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString()
}

function countIssues(paper, { initial = false, questions = paper?.questions } = {}) {
  const summary = readPipelineExtractSummary(paper?.notes)
  const expected = expectedCount(paper, summary, initial)
  const stored = filledCount(questions)
  const found = summary.found != null ? summary.found : stored
  const list = Array.isArray(questions) ? questions : []
  const empty = []
  list.forEach((q, i) => {
    if (!q || q.placeholder === true || !String(q.text ?? q.stem ?? '').trim()) empty.push(i + 1)
  })
  const base = {
    stage: 'upload',
    paperLabel: pipelinePaperLabel(paper),
    found,
    stored,
    expected,
    extractionSource: summary.source,
    rejected: summary.rejected,
    fileName: summary.fileName,
    summary: summary.line.slice(0, 300),
    questions: empty.slice(0, 100),
  }
  const out = []
  if ((expected > 0 && (found < expected || stored < expected)) || empty.length) {
    const actual = Math.min(found, stored)
    const missing = Math.max(expected - actual, empty.length, 0)
    out.push({
      ...base,
      category: 'missing-questions',
      message: expected > 0
        ? `Upload found ${actual} of ${expected} questions; ${missing} missing.`
        : `Upload saved ${empty.length} empty question(s).`,
    })
  } else if (expected > 0 && stored > expected) {
    out.push({
      ...base,
      category: 'extra-questions',
      message: `Upload saved ${stored} questions; ${expected} were expected.`,
    })
  }
  if (summary.rejected > 0 && !out.length) {
    out.push({
      ...base,
      category: 'rejected',
      message: `Upload rejected ${summary.rejected} extracted row(s); ${stored} questions were saved.`,
    })
  }
  return out
}

function countNowCorrect(paper, category, originalExpected = 0) {
  if (!paper || !Array.isArray(paper.questions)) return false
  const summary = readPipelineExtractSummary(paper.notes)
  const expected = expectedCount(paper, summary) || originalExpected
  const count = filledCount(paper.questions)
  if (category === 'extra-questions') return expected > 0 && count === expected
  if (category === 'rejected') return expected > 0 ? count === expected : count > 0
  return expected > 0 ? count === expected : count > 0 && count === paper.questions.length
}

let seq = 0
function makeEntry(paper, data) {
  const now = data.at || new Date().toISOString()
  const category = pipelineCategory(data.pipeline?.category)
  const id = `ae-${Date.now()}-p${(++seq).toString(36)}${Math.random().toString(36).slice(2, 7)}`
  return {
    id,
    at: now,
    lastSeenAt: now,
    count: 1,
    source: 'upload',
    kind: data.kind || 'pipeline_upload',
    message: String(data.message || '').slice(0, 400),
    detail: data.detail,
    cause: category.title,
    prevention: category.action,
    suggestedFix: category.action,
    knownErrorId: `pipeline-${category.id}`,
    paperId: paper?.id ? String(paper.id) : data.paperId,
    status: data.status || 'open',
    fixNote: data.fixNote,
    fingerprint: `pipeline|${paper?.id || data.paperId || ''}|${id}`,
    pipeline: data.pipeline,
  }
}

function groupQuality(check) {
  const groups = new Map()
  if (!check || check.passed === true) return groups
  const lines = Array.isArray(check.lines) ? check.lines.filter(Boolean).map(String) : []
  const covered = new Set()
  for (const line of lines) {
    const nums = pipelineQuestionNumbers({ message: line })
    nums.forEach((n) => covered.add(n))
    const category = classifyPipelineError({ source: 'quality_check', message: line })[0]
    if (!groups.has(category)) groups.set(category, { category, questions: new Set(), lines: [] })
    const g = groups.get(category)
    nums.forEach((n) => g.questions.add(n))
    if (g.lines.length < 6) g.lines.push(line.slice(0, 300))
  }
  const rest = (Array.isArray(check.failedGoTo) ? check.failedGoTo : []).map(Number).filter((n) => n > 0 && !covered.has(n))
  if (rest.length || (!lines.length && check.passed === false)) {
    if (!groups.has('unknown')) groups.set('unknown', { category: 'unknown', questions: new Set(), lines: [] })
    const g = groups.get('unknown')
    rest.forEach((n) => g.questions.add(n))
    if (!g.lines.length) g.lines.push(rest.length ? `Go to Q ${rest.join(', ')}. Quality check flagged this card.` : 'Quality check did not pass.')
  }
  return groups
}

function qualityEntry(paper, g, uploadId, stage) {
  const questions = [...g.questions].sort((a, b) => a - b)
  const first = g.lines[0] || pipelineCategory(g.category).title
  const reason = first.replace(/^Go to Q\s*[\d,\s]+\.\s*/i, '')
  const message = questions.length ? `Go to Q ${questions.join(', ')}. ${reason}` : reason
  const summary = readPipelineExtractSummary(paper.notes)
  return makeEntry(paper, {
    kind: stage === 'upload' ? 'pipeline_upload' : 'pipeline_repair',
    message,
    pipeline: {
      uploadId,
      stage,
      category: g.category,
      paperLabel: pipelinePaperLabel(paper),
      questions,
      examples: g.lines,
      extractionSource: summary.source,
      fileName: summary.fileName,
      outcome: 'waiting',
    },
  })
}

function latestUploadId(entries, paperId) {
  let latest = null
  for (const e of entries) {
    if (e.paperId === paperId && e.pipeline?.uploadId) {
      if (!latest || Date.parse(e.pipeline.uploadedAt || e.at) > Date.parse(latest.pipeline.uploadedAt || latest.at)) latest = e
    }
  }
  return latest?.pipeline?.uploadId || ''
}

/**
 * Save what the upload contained before any automatic repair.
 * @param {any} paper
 * @param {{ questions?: any[], notes?: string, check?: any }} [initial]
 */
export function recordPipelineUpload(paper, initial = {}) {
  try {
    if (!paper?.id || paper.status !== 'pending_review') return
    const snapshot = {
      ...paper,
      notes: initial.notes ?? paper.notes,
      questions: Array.isArray(initial.questions) ? initial.questions : paper.questions,
    }
    const uploadedAt = new Date().toISOString()
    const uploadId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    const summary = readPipelineExtractSummary(snapshot.notes)
    const rows = countIssues(snapshot, { initial: true }).map((issue) => {
      const { message, ...pipeline } = issue
      return makeEntry(paper, {
        message,
        pipeline: { ...pipeline, uploadId, uploadedAt, outcome: 'waiting' },
      })
    })
    for (const g of groupQuality(initial.check).values()) {
      const row = qualityEntry(snapshot, g, uploadId, 'upload')
      row.pipeline.uploadedAt = uploadedAt
      rows.push(row)
    }
    // Keep one upload marker even for a clean upload, so later uploads can show
    // whether a pipeline improvement stopped the error from returning.
    rows.push(
      makeEntry(paper, {
        kind: 'pipeline_upload_record',
        message: `Upload recorded: ${filledCount(snapshot.questions)} questions saved.`,
        status: 'fixed',
        fixNote: 'Upload history for comparing later uploads.',
        pipeline: {
          uploadId,
          uploadedAt,
          stage: 'upload',
          record: true,
          paperLabel: pipelinePaperLabel(paper),
          found: summary.found ?? filledCount(snapshot.questions),
          stored: filledCount(snapshot.questions),
          expected: expectedCount(snapshot, summary, true),
          extractionSource: summary.source,
          fileName: summary.fileName,
          initialErrors: rows.length,
        },
      }),
    )
    changeAppErrorLog((list) => {
      const kept = list.map((e) => {
        if (e.paperId !== paper.id || !e.pipeline || e.pipeline.record || e.status !== 'open') return e
        return { ...e, status: 'fixed', fixNote: 'Closed because this paper was uploaded again.', pipeline: { ...e.pipeline, outcome: 'replaced' } }
      })
      return [...rows, ...kept]
    })
  } catch {
    /* logging must never stop an upload */
  }
}

/** Record errors seen by a check that the repair already runs. */
export function recordPipelineCheck(paper, check, stage = 'repair') {
  try {
    if (!paper?.id || paper.status !== 'pending_review' || !check || check.passed) return
    const groups = groupQuality(check)
    if (!groups.size) return
    changeAppErrorLog((list) => {
      const uploadId = latestUploadId(list, paper.id)
      const added = []
      const next = list.slice()
      for (const g of groups.values()) {
        const idx = next.findIndex(
          (e) => e.paperId === paper.id && e.status === 'open' && e.pipeline && !e.pipeline.record &&
            e.pipeline.category === g.category && (e.pipeline.uploadId || '') === uploadId,
        )
        if (idx >= 0) {
          const prev = next[idx]
          if (['missing-questions', 'extra-questions', 'rejected'].includes(g.category)) continue
          const questions = [...new Set([...(prev.pipeline.questions || []), ...g.questions])].sort((a, b) => a - b)
          const examples = [...new Set([...(prev.pipeline.examples || []), ...g.lines])].slice(0, 6)
          next[idx] = { ...prev, pipeline: { ...prev.pipeline, questions, examples } }
        } else {
          const row = qualityEntry(paper, g, uploadId, stage)
          const marker = list.find((e) => e.pipeline?.record && e.pipeline.uploadId === uploadId)
          if (marker) row.pipeline.uploadedAt = marker.pipeline.uploadedAt
          added.push(row)
        }
      }
      return [...added, ...next]
    })
  } catch {
    /* never throw */
  }
}

/**
 * Update upload records with the result of automatic repair.
 * @param {any} paper
 * @param {any} check
 * @param {{ error?: string, note?: string, steps?: {step: string, error: string}[], final?: boolean }} [result]
 */
export function finishPipelineRepairLog(paper, check, result = {}) {
  try {
    if (!paper?.id || paper.status !== 'pending_review' || !check) return
    const remaining = groupQuality(check)
    changeAppErrorLog((list) => {
      let changed = false
      const now = new Date().toISOString()
      const uploadId = latestUploadId(list, paper.id)
      const handled = new Set()
      const next = list.map((e) => {
        const p = e.pipeline
        if (!p || p.record || e.paperId !== paper.id || p.outcome === 'replaced') return e
        if ((p.uploadId || '') !== uploadId) return e
        if (e.status === 'wont_fix') return e
        if (e.kind === 'pipeline_step') return e
        let resolved
        let remainingQuestions = []
        if (['missing-questions', 'extra-questions', 'rejected'].includes(p.category)) {
          resolved = countNowCorrect(paper, p.category, p.expected)
        } else if (check.passed === true) {
          resolved = true
        } else {
          const g = remaining.get(p.category)
          resolved = !g
          if (g) remainingQuestions = [...g.questions].sort((a, b) => a - b)
        }
        handled.add(p.category)
        const outcome = resolved ? 'repaired' : result.final ? 'remaining' : 'waiting'
        if (!result.final && !resolved && p.outcome === 'remaining') {
          // A partial check does not erase the result of a completed repair.
        }
        const finalOutcome = !resolved && !result.final && p.outcome === 'remaining' ? 'remaining' : outcome
        const status = resolved ? (e.status === 'fixed' ? 'fixed' : 'auto_fixed') : 'open'
        const current = filledCount(paper.questions)
        const note = resolved
          ? (['missing-questions', 'extra-questions', 'rejected'].includes(p.category)
              ? `The saved paper now has ${current} questions.`
              : 'The latest quality check no longer reports this type of error.')
          : result.final
            ? `Still present after automatic repair.${result.error || result.note ? ` ${result.error || result.note}` : ''}`
            : e.fixNote
        if (
          e.status === status && p.outcome === finalOutcome &&
          JSON.stringify(p.remainingQuestions || []) === JSON.stringify(remainingQuestions) &&
          (p.finalFound == null || p.finalFound === current) &&
          String(e.fixNote || '') === String(note || '').slice(0, 400)
        ) return e
        changed = true
        return {
          ...e,
          status,
          fixNote: note ? String(note).slice(0, 400) : e.fixNote,
          pipeline: { ...p, outcome: finalOutcome, remainingQuestions, finalFound: current, checkedAt: now },
        }
      })

      if (result.final) {
        for (const g of remaining.values()) {
          if (handled.has(g.category)) continue
          const row = qualityEntry(paper, g, uploadId, 'repair')
          row.pipeline.outcome = 'remaining'
          row.pipeline.remainingQuestions = [...g.questions]
          row.fixNote = `Still present after automatic repair.${result.error || result.note ? ` ${result.error || result.note}` : ''}`.slice(0, 400)
          const marker = list.find((e) => e.pipeline?.record && e.pipeline.uploadId === uploadId)
          if (marker) row.pipeline.uploadedAt = marker.pipeline.uploadedAt
          next.unshift(row)
          changed = true
        }
        const steps = [...(result.steps || [])]
        if (result.error) steps.push({ step: 'Automatic repair', error: result.error })
        for (const s of steps) {
          const message = `${s.step} failed: ${s.error}`.slice(0, 400)
          const idx = next.findIndex((e) => e.paperId === paper.id && e.kind === 'pipeline_step' && e.status === 'open' && e.message === message)
          if (idx >= 0) {
            next[idx] = { ...next[idx], count: (next[idx].count || 1) + 1, lastSeenAt: now }
          } else {
            next.unshift(makeEntry(paper, {
              kind: 'pipeline_step',
              message,
              pipeline: { uploadId, stage: 'repair', category: 'repair-failed', paperLabel: pipelinePaperLabel(paper), outcome: 'remaining', step: s.step },
            }))
          }
          changed = true
        }
      }
      return changed ? next : null
    })
  } catch {
    /* never throw */
  }
}

export function recordPipelineUploadFailure({ fileName = '', paperId = '', error = '', step = 'Upload' } = {}) {
  try {
    const message = `${step} failed${fileName ? ` for ${fileName}` : ''}: ${String(error || 'Unknown error')}`.slice(0, 400)
    changeAppErrorLog((list) => {
      const idx = list.findIndex((e) => e.kind === 'pipeline_failure' && e.status === 'open' && e.message === message && (e.paperId || '') === (paperId || ''))
      if (idx >= 0) {
        const next = list.slice()
        next[idx] = { ...next[idx], count: (next[idx].count || 1) + 1, lastSeenAt: new Date().toISOString() }
        return next
      }
      return [
        makeEntry(null, {
          kind: 'pipeline_failure',
          paperId: paperId || undefined,
          message,
          pipeline: { stage: 'upload', category: 'upload-failed', fileName: String(fileName || '').slice(0, 120), step, outcome: 'remaining' },
        }),
        ...list,
      ]
    })
  } catch {
    /* never throw */
  }
}

/** Recover upload problems from saved paper summaries without changing those papers. */
export function recoveredPipelineEntries(papers, entries) {
  const out = []
  const recorded = new Set(
    (entries || [])
      .filter((e) => e.pipeline && (e.pipeline.record || ['missing-questions', 'extra-questions', 'rejected'].includes(e.pipeline.category)))
      .map((e) => e.paperId),
  )
  for (const paper of papers || []) {
    if (!paper?.id || recorded.has(paper.id)) continue
    const summary = readPipelineExtractSummary(paper.notes)
    if (!summary.line) continue
    // Use only the saved extraction result; current empty cards are separate later errors.
    const found = summary.found
    if (found == null) continue
    const expected = expectedCount(paper, summary)
    let category = ''
    let message = ''
    if (expected > 0 && found < expected) {
      category = 'missing-questions'
      message = `${summary.rebuilt ? 'Saved rebuild' : 'Upload'} found ${found} of ${expected} questions; ${expected - found} missing.`
    } else if (expected > 0 && found > expected) {
      category = 'extra-questions'
      message = `${summary.rebuilt ? 'Saved rebuild' : 'Upload'} found ${found} questions; ${expected} were expected.`
    } else if (summary.rejected > 0) {
      category = 'rejected'
      message = `Upload rejected ${summary.rejected} extracted row(s); ${found} questions were found.`
    }
    if (!category) continue
    const current = filledCount(paper.questions)
    const complete = countNowCorrect(paper, category, expected)
    const at = iso(paper.importedAt)
    out.push({
      id: `recovered-${paper.id}`,
      at,
      lastSeenAt: at,
      count: 1,
      source: 'upload',
      kind: 'pipeline_recovered',
      message,
      paperId: paper.id,
      status: complete ? 'fixed' : 'open',
      fixNote: complete
        ? `Recovered from the saved upload summary. The paper now has ${current} questions.`
        : `Recovered from the saved upload summary. The paper currently has ${current} questions.`,
      pipeline: {
        stage: 'upload',
        category,
        recovered: true,
        paperLabel: pipelinePaperLabel(paper),
        found,
        expected,
        finalFound: current,
        extractionSource: summary.source,
        rejected: summary.rejected,
        fileName: summary.fileName,
        summary: summary.line,
        questions: [],
        outcome: complete ? 'complete_now' : 'remaining',
      },
    })
  }
  return out
}

const IMPROVEMENTS_KEY = 'tv-pipeline-error-improvements'

export function readPipelineImprovements() {
  try {
    const data = JSON.parse(globalThis.localStorage?.getItem(IMPROVEMENTS_KEY) || '{}')
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {}
  } catch {
    return {}
  }
}

export function markPipelineImprovement(category, note = '') {
  try {
    if (!BY_ID.has(category) && category !== 'unknown') return false
    const all = readPipelineImprovements()
    all[category] = { at: new Date().toISOString(), note: String(note || '').trim().slice(0, 300) }
    globalThis.localStorage.setItem(IMPROVEMENTS_KEY, JSON.stringify(all))
    return true
  } catch {
    return false
  }
}

export function removePipelineImprovement(category) {
  try {
    const all = readPipelineImprovements()
    delete all[category]
    globalThis.localStorage.setItem(IMPROVEMENTS_KEY, JSON.stringify(all))
    return true
  } catch {
    return false
  }
}

function time(e) {
  return Date.parse(e?.lastSeenAt || e?.at || '') || 0
}

/**
 * Build a read-only report across saved errors and saved papers.
 */
export function buildPipelineErrorReport(entries = listAppErrorsSync(), papers = [], options = {}) {
  const paperMap = new Map((papers || []).filter(Boolean).map((p) => [String(p.id), p]))
  const all = [...(entries || []), ...recoveredPipelineEntries(papers, entries)]
  const paperFilter = options.paperId || ''
  const selected = paperFilter ? all.filter((e) => e.paperId === paperFilter) : all
  const improvements = options.improvements || readPipelineImprovements()

  // Which problems the automatic checks recorded, per paper and question.
  const detected = new Map()
  for (const e of all) {
    if (!e?.paperId || e.pipeline?.record) continue
    if (e.source !== 'quality_check' && !(e.source === 'upload' && e.pipeline)) continue
    for (const c of classifyPipelineError(e)) {
      const key = `${e.paperId}|${c}`
      if (!detected.has(key)) detected.set(key, new Set())
      const qs = pipelineQuestionNumbers(e)
      if (!qs.length) detected.get(key).add(0)
      qs.forEach((q) => detected.get(key).add(q))
    }
  }

  const groups = new Map()
  for (const e of selected) {
    if (!e || e.pipeline?.record) continue
    for (const c of classifyPipelineError(e)) {
      if (!groups.has(c)) {
        const def = pipelineCategory(c)
        groups.set(c, {
          id: c, title: def.title, stage: def.stage, action: def.action, files: def.files,
          entries: [], papers: new Map(), cases: new Map(), sources: new Set(), extractionSources: new Set(),
        })
      }
      const g = groups.get(c)
      g.entries.push(e)
      g.sources.add(e.source)
      if (e.pipeline?.extractionSource) g.extractionSources.add(e.pipeline.extractionSource)
      const paper = paperMap.get(String(e.paperId || ''))
      const pid = String(e.paperId || '')
      const label = paper ? pipelinePaperLabel(paper) : e.pipeline?.paperLabel || (pid ? `Removed paper (${pid})` : 'No paper recorded')
      if (pid && !g.papers.has(pid)) g.papers.set(pid, { id: pid, label, status: paper?.status || '', questions: new Set() })
      const qs = pipelineQuestionNumbers(e)
      const manual =
        (e.source === 'compare_question' || e.source === 'compare_solution' || e.source === 'user_report') &&
        !['service', 'app', 'not-found'].includes(c)
      for (const q of qs.length ? qs : [0]) {
        if (pid && q) g.papers.get(pid).questions.add(q)
        const key = `${pid || e.id}|${q}`
        const prev = g.cases.get(key) || { key, paperId: pid, label, question: q, open: false, remaining: false, missed: false, entries: [] }
        let open = e.status === 'open'
        if (open && e.pipeline?.outcome === 'remaining' && Array.isArray(e.pipeline.remainingQuestions) && e.pipeline.remainingQuestions.length && q) {
          open = e.pipeline.remainingQuestions.includes(q)
        }
        prev.open = prev.open || open
        prev.remaining = prev.remaining || (open && e.pipeline?.outcome === 'remaining')
        if (manual && pid) {
          const seen = detected.get(`${pid}|${c}`)
          if (!seen || (!seen.has(q) && !seen.has(0))) prev.missed = true
        }
        prev.entries.push(e)
        g.cases.set(key, prev)
      }
    }
  }

  const uploads = all.filter((e) => e.pipeline?.record)
  const rows = [...groups.values()].map((g) => {
    const cases = [...g.cases.values()]
    const open = cases.filter((c) => c.open).length
    const remaining = cases.filter((c) => c.remaining).length
    const missed = cases.filter((c) => c.missed).length
    const recurred = g.entries.filter((e) => e.pipeline?.recurred || /prior fix|came back/i.test(`${e.fixNote || ''} ${e.detail || ''}`)).length
    const improvement = improvements[g.id] || null
    let after = null
    if (improvement) {
      const since = Date.parse(improvement.at) || 0
      const laterUploads = uploads.filter((e) => (Date.parse(e.pipeline.uploadedAt || e.at) || 0) > since)
      const returned = all.filter((e) => !e.pipeline?.record && !e.pipeline?.recovered &&
        (Date.parse(e.at) || 0) > since && classifyPipelineError(e).includes(g.id))
      // Repeated errors merged into an existing entry also count as returning.
      const repeated = all.filter((e) => !e.pipeline?.record && !e.pipeline?.recovered &&
        (Date.parse(e.at) || 0) <= since && (Date.parse(e.pipeline?.lastDetectedAt || '') || 0) > since &&
        classifyPipelineError(e).includes(g.id))
      const returnedAll = [...returned, ...repeated]
      after = {
        ...improvement,
        laterUploads: new Set(laterUploads.map((e) => e.pipeline.uploadId)).size,
        returned: returnedAll.length,
        returnedPapers: [...new Set(returnedAll.map((e) => pipelinePaperLabel(paperMap.get(String(e.paperId || '')), e.pipeline?.paperLabel || e.paperId || 'No paper recorded')))],
      }
    }
    const priority =
      remaining * 12 + open * 5 + missed * 8 + Math.max(0, g.papers.size - 1) * 10 +
      Math.min(cases.length, 20) + recurred * 4 + (after?.returned ? 30 : 0) +
      (g.id === 'missing-questions' ? 8 : 0) -
      (g.id === 'app' || g.id === 'service' ? 8 : 0) -
      (open === 0 ? 15 : 0)
    return {
      id: g.id,
      title: g.title,
      stage: g.stage,
      action: g.action,
      files: g.files,
      priority,
      open,
      remaining,
      missed,
      recurred,
      caseCount: cases.length,
      records: g.entries.length,
      sources: [...g.sources],
      extractionSources: [...g.extractionSources],
      papers: [...g.papers.values()].map((p) => ({ ...p, questions: [...p.questions].sort((a, b) => a - b) })),
      cases: cases
        .sort((a, b) => Number(b.remaining) - Number(a.remaining) || Number(b.open) - Number(a.open) || Number(b.missed) - Number(a.missed))
        .map((c) => {
          const paper = paperMap.get(c.paperId)
          const card = paper?.questions?.[c.question - 1]
          const latest = [...c.entries].sort((a, b) => time(b) - time(a))
          return {
            key: c.key,
            paperId: c.paperId,
            label: c.label,
            question: c.question,
            open: c.open,
            remaining: c.remaining,
            missed: c.missed,
            paperStatus: paper?.status || '',
            currentQuality: paper?.localQuality
              ? paper.localQuality.passed ? 'passed' : 'failed'
              : '',
            savedText: card ? String(card.text || '').replace(/\s+/g, ' ').slice(0, 240) : '',
            messages: [...new Set(latest.map((e) => e.message))].slice(0, 4),
            outcome: latest.find((e) => e.fixNote)?.fixNote || '',
            details: latest.find((e) => e.pipeline)?.pipeline || null,
          }
        }),
      lastSeenAt: new Date(Math.max(0, ...g.entries.map(time)) || 0).toISOString(),
      improvement: after,
    }
  }).sort((a, b) => b.priority - a.priority || a.title.localeCompare(b.title))

  return {
    rows,
    recovered: selected.filter((e) => e.pipeline?.recovered).length,
    uploadRecords: selected.filter((e) => e.pipeline?.record).length,
    papers: [...paperMap.values()].map((p) => ({ id: String(p.id), label: pipelinePaperLabel(p) })),
  }
}

export function formatPipelineErrorReport(rows) {
  const out = [
    'TestVantage — pipeline improvement report',
    `Created: ${new Date().toLocaleString()}`,
    'Use these examples to find the cause in the upload process, fix it for future uploads, and add a regression test. Keep published papers and hand edits protected.',
  ]
  rows.forEach((r, i) => {
    out.push('')
    out.push(`${i + 1}. ${r.title}`)
    out.push(`Stage: ${r.stage}`)
    out.push(`Affected cases: ${r.caseCount}; open records: ${r.open}; still present after automatic repair: ${r.remaining}; found only by Compare or user report: ${r.missed}`)
    out.push(`Suggested improvement: ${r.action}`)
    out.push(`Files to inspect: ${r.files.join(', ')}`)
    if (r.extractionSources.length) out.push(`Extraction source: ${r.extractionSources.join(', ')}`)
    if (r.papers.length) {
      out.push('Papers: ' + r.papers.map((p) => `${p.label}${p.questions.length ? ` (Q ${p.questions.join(', ')})` : ''}`).join('; '))
    }
    if (r.improvement) {
      out.push(`Pipeline improvement marked ${new Date(r.improvement.at).toLocaleString()}${r.improvement.note ? `: ${r.improvement.note}` : ''}. Later uploads: ${r.improvement.laterUploads}; errors recorded afterwards: ${r.improvement.returned}.`)
    }
    for (const c of r.cases.slice(0, 5)) {
      out.push(`- ${c.label}${c.question ? ` Q${c.question}` : ''}${c.paperId ? ` [${c.paperId}]` : ''}: ${c.messages.join(' / ')}`)
      if (c.details?.summary) out.push(`  ${c.details.summary}`)
      if (c.outcome) out.push(`  Result: ${c.outcome}`)
      if (c.currentQuality) out.push(`  Current saved quality check: ${c.currentQuality}${c.paperStatus ? `; paper: ${c.paperStatus}` : ''}`)
    }
  })
  if (!rows.length) out.push('', 'No recorded errors for this selection.')
  return out.join('\n')
}
