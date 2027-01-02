/**
 * Unified upload spine: classify each file (question / solutions / combined), sort subject
 * parts in PCM order, merge OCR, and apply sidecars (institute solutions or answer files)
 * after the normal split.
 */

import { applyAnswerFileToOfficialPyqPaper } from './officialPyqAnswerFile.js'
import {
  applyInstituteSolutionsToOfficialPyqPaper,
  maybeRebuildPendingFromSolutionsOcr,
  ocrLooksLikeInstituteSolutionsBooklet,
} from './officialPyqInstituteSolutions.js'
import { combinePyqPreparedOcrText } from './pyqGeminiExtract.js'
import { getOfficialPyqPendingPaper, updateOfficialPyqPendingPaper } from './officialPyqPendingStore.js'

/** @typedef {'question' | 'solutions' | 'combined'} UploadFileRole */
/** @typedef {'single' | 'subject_parts' | 'questions_plus_solutions' | 'institute_combined'} UploadMergeMode */

const SUBJECT_ORDER = { physics: 0, chemistry: 1, mathematics: 2 }

/**
 * @param {unknown} name
 * @returns {'' | 'physics' | 'chemistry' | 'mathematics'}
 */
export function inferSubjectPartFromFileName(name) {
  const s = String(name ?? '').toLowerCase().replace(/[_\-]+/g, ' ')
  if (/\b(?:phy|physics|phys)\b/.test(s)) return 'physics'
  if (/\b(?:chem|chemistry|chm)\b/.test(s)) return 'chemistry'
  if (/\b(?:math|maths|mathematics|mat)\b/.test(s)) return 'mathematics'
  return ''
}

/**
 * Sort files in canonical Physics -> Chemistry -> Mathematics order when subject names are
 * present; preserves relative order for files without a detected subject.
 * @template {{ name?: string }} T
 * @param {T[]} files
 * @returns {T[]}
 */
export function orderFilesBySubjectPart(files) {
  const list = Array.isArray(files) ? files.filter(Boolean) : []
  if (list.length < 2) return list
  const tagged = list.map((file, idx) => {
    const sub = inferSubjectPartFromFileName(file?.name)
    return { file, idx, rank: sub ? SUBJECT_ORDER[sub] : 99 }
  })
  const detected = tagged.filter((t) => t.rank < 99).length
  if (detected < 2) return list
  return tagged
    .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.idx - b.idx))
    .map((t) => t.file)
}

/**
 * @param {unknown} name
 * @returns {UploadFileRole}
 */
export function inferUploadRoleFromFileName(name) {
  const s = String(name ?? '').toLowerCase().replace(/[_\-.]+/g, ' ')
  if (/\b(?:sol(?:ution)?s?|answers?|hints?|key|booklet|institute|fiitjee|allen|resonance)\b/.test(s)) {
    return 'solutions'
  }
  if (/\b(?:questions?|qp\d*|pyq|paper\d*)\b/.test(s) && !/\bsol/.test(s)) {
    return 'question'
  }
  return 'combined'
}

/**
 * @param {unknown} ocr
 * @returns {{ role: UploadFileRole, instituteBooklet: boolean, questionMarkers: number }}
 */
export function classifyOcrUploadRole(ocr) {
  const text = String(ocr ?? '')
  const instituteBooklet = ocrLooksLikeInstituteSolutionsBooklet(text)
  if (instituteBooklet) return { role: 'solutions', instituteBooklet: true, questionMarkers: 0 }
  const qMarks =
    (text.match(/\\item\s*\[\s*Q|(?:^|\n)[ \t]*Q\s*\.?\s*\d{1,3}\b/g) || []).length +
    (text.match(/(?:^|\n)[ \t]*\d{1,3}\s*\.(?:\s*\])?[ \t]+\S/g) || []).length
  if (qMarks >= 12 && !/\bAns\.?\b.*\bSol\.?\b/i.test(text.slice(0, 8000))) {
    return { role: 'question', instituteBooklet: false, questionMarkers: qMarks }
  }
  if (/\b(?:ANSWER\s*KEY|SOLUTIONS|HINTS?\s*&\s*SOLUTIONS)\b/i.test(text)) {
    return { role: 'solutions', instituteBooklet: false, questionMarkers: qMarks }
  }
  return { role: 'combined', instituteBooklet: false, questionMarkers: qMarks }
}

/**
 * Optional fast server pre-check (PyMuPDF text peek). Never blocks upload if offline.
 * @param {File} file
 * @param {{ timeoutMs?: number }} [opts]
 */
export async function classifyPdfWithServer(file, opts = {}) {
  const name = String(file?.name || '')
  if (!/\.pdf$/i.test(name) || typeof fetch !== 'function' || typeof FormData === 'undefined') {
    return null
  }
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timer = ctl ? setTimeout(() => ctl.abort(), opts.timeoutMs ?? 4000) : null
  try {
    const form = new FormData()
    form.append('file', file, name)
    const res = await fetch('/api/upload/classify', {
      method: 'POST',
      body: form,
      ...(ctl ? { signal: ctl.signal } : {}),
    })
    if (!res.ok) return null
    const data = await res.json().catch(() => null)
    return data && data.ok ? data : null
  } catch {
    return null
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * @param {Array<{ name?: string }>} files
 * @param {any[]} [extracts] parallel OCR results (optional)
 * @param {Array<Record<string, any> | null>} [serverHints] optional `/api/upload/classify` results
 */
export function buildOfficialPyqUploadManifest(files, extracts = [], serverHints = []) {
  const list = Array.isArray(files) ? files.filter(Boolean) : []
  /** @type {Array<{ index: number, fileName: string, role: UploadFileRole, subjectPart: string, instituteBooklet: boolean, instituteHint: string, hindiOnly: boolean }>} */
  const questionFiles = []
  for (let i = 0; i < list.length; i += 1) {
    const file = list[i]
    const ex = extracts[i]
    const hint = serverHints[i] || null
    const ocr = ex
      ? String(ex.visionText ?? ex.text ?? ex.pdfText ?? ex.localOcrText ?? '')
      : ''
    const byOcr = ocr.length > 200 ? classifyOcrUploadRole(ocr) : null
    const byName = inferUploadRoleFromFileName(file.name)
    const hintRole =
      hint?.role === 'institute_combined'
        ? 'solutions'
        : hint?.role === 'question' || hint?.role === 'solutions'
          ? hint.role
          : ''
    let role = byOcr?.role || hintRole || byName
    if (byName === 'question' && byOcr?.role === 'solutions' && (byOcr.questionMarkers || 0) >= 20) {
      role = 'question'
    }
    if (byName === 'solutions' && byOcr?.role === 'question') role = 'solutions'
    const subjectPart = inferSubjectPartFromFileName(file.name) || String(hint?.subject_part || '')
    const instituteBooklet = Boolean(byOcr?.instituteBooklet || hint?.role === 'institute_combined')
    questionFiles.push({
      index: i,
      fileName: String(file.name || ''),
      role,
      subjectPart,
      instituteBooklet,
      instituteHint: String(hint?.institute_hint || ''),
      hindiOnly: Boolean(hint?.hindi_only),
    })
  }

  const roles = new Set(questionFiles.map((e) => e.role))
  const questionEntries = questionFiles.filter((e) => e.role === 'question' || e.role === 'combined')
  const solutionEntries = questionFiles.filter((e) => e.role === 'solutions')
  const subjectParts = questionEntries.filter((e) => e.subjectPart).length
  const allSubjectParts = questionFiles.filter((e) => e.subjectPart).length

  /** @type {UploadMergeMode} */
  let mode = 'single'
  if (list.length === 1 && questionFiles[0]?.instituteBooklet) {
    mode = 'institute_combined'
  } else if (list.length >= 2 && solutionEntries.length > 0 && questionEntries.length > 0) {
    mode = 'questions_plus_solutions'
  } else if (list.length >= 2 && (subjectParts >= 2 || allSubjectParts >= 2)) {
    mode = 'subject_parts'
  } else if (list.length >= 2 && roles.has('solutions') && (roles.has('question') || roles.has('combined'))) {
    mode = 'questions_plus_solutions'
  }

  const primaryFileIndex =
    questionEntries.length > 0
      ? sortEntriesBySubject(questionEntries)[0].index
      : questionFiles[0]?.index ?? 0

  return {
    mode,
    questionFiles,
    primaryFileIndex,
    expectedQuestionCount: undefined,
    solutionsText: '',
    solutionsFileNames: [],
    instituteHint: questionFiles.find((e) => e.instituteHint)?.instituteHint || '',
    hasHindiOnly: questionFiles.some((e) => e.hindiOnly),
  }
}

/** @param {Array<{ index: number, subjectPart: string }>} entries */
function sortEntriesBySubject(entries) {
  if (entries.length < 2) return entries
  const withSub = entries.filter((e) => e.subjectPart && SUBJECT_ORDER[e.subjectPart] != null).length
  if (withSub < 2) return entries
  return [...entries].sort((a, b) => {
    const ra = a.subjectPart && SUBJECT_ORDER[a.subjectPart] != null ? SUBJECT_ORDER[a.subjectPart] : 99
    const rb = b.subjectPart && SUBJECT_ORDER[b.subjectPart] != null ? SUBJECT_ORDER[b.subjectPart] : 99
    return ra !== rb ? ra - rb : a.index - b.index
  })
}

/**
 * Plain-English description of what the upload pipeline will do with the selected files.
 * @param {ReturnType<typeof buildOfficialPyqUploadManifest>} manifest
 */
export function describeUploadManifestPlan(manifest) {
  if (!manifest?.questionFiles?.length) return ''
  const files = manifest.questionFiles
  if (manifest.mode === 'institute_combined') {
    const inst = manifest.instituteHint ? `${manifest.instituteHint} ` : ''
    return `Detected ${inst}solutions booklet — will read questions, answers, and solutions from this PDF.`
  }
  if (manifest.mode === 'questions_plus_solutions') {
    const qParts = sortEntriesBySubject(files.filter((e) => e.role !== 'solutions'))
    const sParts = sortEntriesBySubject(files.filter((e) => e.role === 'solutions'))
    const qLabel =
      qParts.length > 1 ? `${qParts.length} question parts` : `question paper (${qParts[0]?.fileName})`
    const sLabel =
      sParts.length > 1 ? `${sParts.length} solution parts` : `solutions (${sParts[0]?.fileName})`
    return `Combined upload: ${qLabel} + ${sLabel}. Questions split first, then answers & solutions merge automatically.`
  }
  if (manifest.mode === 'subject_parts') {
    const ordered = sortEntriesBySubject(files)
    const names = ordered
      .map((e) => (e.subjectPart ? e.subjectPart[0].toUpperCase() + e.subjectPart.slice(1) : e.fileName))
      .join(' → ')
    return `${files.length} subject parts — will merge in order: ${names}.`
  }
  return ''
}

export function joinOrderedOcrParts(...parts) {
  return parts
    .map((p) => String(p ?? '').trim())
    .filter(Boolean)
    .join('\n\n')
}

function combineExtractParts(parts) {
  const list = parts.filter(Boolean)
  if (!list.length) return null
  if (list.length === 1) return list[0]
  return {
    ...list[0],
    visionText: joinOrderedOcrParts(...list.map((e) => e?.visionText)),
    pdfText: joinOrderedOcrParts(...list.map((e) => e?.pdfText || e?.localOcrText)),
    localOcrText: joinOrderedOcrParts(...list.map((e) => e?.localOcrText || e?.pdfText)),
    text: joinOrderedOcrParts(...list.map((e) => e?.text || e?.visionText || e?.pdfText)),
    cloudNote: list
      .map((e) => String(e?.cloudNote || '').trim())
      .filter(Boolean)
      .join(' '),
  }
}

/**
 * Pick which extracts feed the question split vs solutions sidecar, ordering subject parts in PCM order.
 * @param {any[]} extracts
 * @param {ReturnType<typeof buildOfficialPyqUploadManifest>} manifest
 */
export function mergeExtractsForUpload(extracts, manifest) {
  const list = Array.isArray(extracts) ? extracts : []
  if (!list.length) return { extract: null, manifest }
  const m = manifest || buildOfficialPyqUploadManifest([], list)

  if (m.mode === 'questions_plus_solutions') {
    const qEntries = sortEntriesBySubject(
      m.questionFiles.filter((e) => e.role === 'question' || e.role === 'combined'),
    )
    const sEntries = sortEntriesBySubject(m.questionFiles.filter((e) => e.role === 'solutions'))
    const questionParts = qEntries.map((e) => list[e.index]).filter(Boolean)
    const solutionParts = sEntries.map((e) => list[e.index]).filter(Boolean)
    const solutionsText = joinOrderedOcrParts(
      ...solutionParts.map((e) => String(e?.visionText ?? e?.text ?? e?.pdfText ?? e?.localOcrText ?? '')),
    )
    const combined = combineExtractParts(questionParts.length ? questionParts : list)
    return {
      extract: combined,
      manifest: {
        ...m,
        solutionsText,
        solutionsFileNames: sEntries.map((e) => e.fileName).filter(Boolean),
      },
    }
  }

  const orderedEntries = sortEntriesBySubject(m.questionFiles)
  const orderedParts = orderedEntries.length
    ? orderedEntries.map((e) => list[e.index]).filter(Boolean)
    : list
  const combined = combineExtractParts(orderedParts)
  return { extract: combined, manifest: m }
}

/**
 * After cards exist: merge institute solutions or a printed answer/solutions file onto the cards.
 * Keeps clean official question stems intact when the question paper already split well.
 * @param {string} paperId
 * @param {ReturnType<typeof buildOfficialPyqUploadManifest>} manifest
 * @param {{ institute?: string }} [opts]
 */
export function applyUploadManifestSidecars(paperId, manifest, opts = {}) {
  const sol = String(manifest?.solutionsText ?? '').trim()
  if (!sol) return { ok: true, applied: false }
  const paper = getOfficialPyqPendingPaper(paperId)
  if (!paper) return { ok: false, error: 'Paper not found.' }
  const cards = Array.isArray(paper.questions) ? paper.questions : []
  const instituteName =
    opts.institute ||
    manifest.instituteHint ||
    paper.instituteSolutions?.institute ||
    paper.sourceLabel ||
    'Institute'
  const fileName = manifest.solutionsFileNames?.join(' + ') || paper.instituteSolutions?.fileName

  if (ocrLooksLikeInstituteSolutionsBooklet(sol) || manifest.mode === 'institute_combined') {
    // When primary question PDF already produced cards, attach institute answers & solutions
    // without overwriting the official question stems.
    if (cards.length >= 8 && !paper.paperKind) {
      const applied = applyInstituteSolutionsToOfficialPyqPaper(paperId, sol, {
        institute: instituteName,
        fileName,
      })
      if (applied.ok && (applied.answers > 0 || applied.solutions > 0 || applied.matched > 0)) {
        return {
          ok: true,
          applied: true,
          kind: 'institute_attached',
          answers: applied.answers,
          solutions: applied.solutions,
        }
      }
    }
    const prev = String(paper.preparedText || '')
    const merged = combinePyqPreparedOcrText(prev, sol)
    updateOfficialPyqPendingPaper(paperId, {
      preparedText: merged,
      instituteSolutions: {
        institute: instituteName,
        fileName,
        pendingFromUpload: true,
      },
    })
    const rebuilt = maybeRebuildPendingFromSolutionsOcr(paperId, {
      institute: instituteName,
      minCount: 8,
    })
    return {
      ok: rebuilt.ok,
      applied: Boolean(rebuilt.rebuilt),
      kind: 'institute',
      ...(rebuilt.error ? { error: rebuilt.error } : {}),
    }
  }

  const ans = applyAnswerFileToOfficialPyqPaper(paperId, sol, { fileName })
  return {
    ok: ans.ok,
    applied: ans.ok && (ans.answers > 0 || ans.solutions > 0),
    kind: 'answer_file',
    ...(ans.error ? { error: ans.error } : {}),
  }
}
