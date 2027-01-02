/**
 * Automatic repair after every upload. The paper is shown in Pending approval at once;
 * this runs in the background whether or not its preview is open. Never approves or publishes.
 */
import {
  getOfficialPyqPendingOcrText,
  getOfficialPyqPendingPaper,
  updateOfficialPyqPendingPaper,
} from './officialPyqPendingStore.js'

export const OFFICIAL_PYQ_UPLOAD_REPAIR_EVENT = 'testvantage:official-pyq-upload-repair'
const STORE_KEY = 'testvantage-official-pyq-upload-repair'
const AUTO_RUN_KEY = 'testvantage-official-pyq-auto-fix-auto'
const MAX_PASSES = 6
/** A repair that keeps being interrupted stops resuming by itself. */
const MAX_RESUMES = 3
const LOCK_NAME = 'testvantage-official-pyq-upload-repair'
const MINUTE = 60 * 1000

/** @type {Map<string, Promise<any>>} */
const jobs = new Map()
/** @type {Map<string, any>} */
const memory = new Map()
/** @type {Promise<any>} */
let queue = Promise.resolve()

function readAll() {
  try {
    const raw = globalThis.localStorage?.getItem(STORE_KEY)
    const parsed = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch {
    return Object.fromEntries(memory)
  }
}

/** @param {string} paperId */
export function getOfficialPyqUploadRepair(paperId) {
  return memory.get(paperId) || readAll()[paperId] || null
}

/** @param {string} paperId */
export function isOfficialPyqUploadRepairActive(paperId) {
  return jobs.has(paperId)
}

export function anyOfficialPyqUploadRepairActive() {
  return jobs.size > 0
}

function setState(paperId, patch, final = false) {
  const all = readAll()
  const next = { ...(all[paperId] || memory.get(paperId) || {}), ...patch, updatedAt: Date.now() }
  memory.set(paperId, next)
  all[paperId] = next
  // Keep the stored list small; unfinished jobs are never dropped.
  const finished = Object.keys(all).filter((id) => !['queued', 'running'].includes(all[id]?.state))
  finished.sort((a, b) => Number(all[a]?.updatedAt || 0) - Number(all[b]?.updatedAt || 0))
  while (finished.length > 40) {
    const id = /** @type {string} */ (finished.shift())
    delete all[id]
    memory.delete(id)
  }
  try {
    globalThis.localStorage?.setItem(STORE_KEY, JSON.stringify(all))
  } catch {
    /* progress still shows for this session */
  }
  emit(paperId, final)
}

function emit(paperId, final = false) {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return
  try {
    window.dispatchEvent(new CustomEvent(OFFICIAL_PYQ_UPLOAD_REPAIR_EVENT, { detail: { paperId, final } }))
  } catch {
    /* no UI listener */
  }
}

function autoRunEnabled() {
  try {
    return globalThis.localStorage?.getItem(AUTO_RUN_KEY) !== '0'
  } catch {
    return true
  }
}

const pending = (paperId) => {
  const paper = getOfficialPyqPendingPaper(paperId)
  return paper && String(paper.status) === 'pending_review' ? paper : null
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 0))

/**
 * Stop waiting for a step that has gone quiet, so one stuck request cannot hold up every paper.
 * @template T
 * @param {(beat: () => void, signal: AbortSignal | undefined) => Promise<T>} work
 * @param {number} idleMs 0 waits without a limit
 * @returns {Promise<T>}
 */
function withIdleLimit(work, idleMs) {
  if (!idleMs) return work(() => {}, undefined)
  const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null
  let timer
  let giveUp
  const limit = new Promise((_, reject) => {
    giveUp = () => {
      reject(new Error('This step took too long and was skipped.'))
      ctl?.abort()
    }
  })
  const beat = () => {
    clearTimeout(timer)
    timer = setTimeout(giveUp, idleMs)
  }
  beat()
  return Promise.race([Promise.resolve().then(() => work(beat, ctl?.signal)), limit]).finally(() => clearTimeout(timer))
}

/** A full quality check is slow. Reuse its result while the questions are unchanged. */
function reuseChecks(check) {
  let lastKey = ''
  let last = null
  return (paper) => {
    const { localQuality: _quality, updatedAt: _updated, ...content } = paper || {}
    const key = JSON.stringify(content)
    if (last && key === lastKey) return last
    last = check(paper)
    lastKey = key
    return last
  }
}

async function defaultDeps() {
  const [quality, auto, original, heal, printed, log] = await Promise.all([
    import('./officialPyqLocalQuality.js'),
    import('./officialPyqAutoFix.js'),
    import('./officialPyqOriginalCompare.js'),
    import('./officialPyqHealFromSavedPdf.js'),
    import('./officialPyqPrintedSolutionCrop.js'),
    import('./officialPyqPipelineErrors.js'),
  ])
  return {
    limits: { crops: 8 * MINUTE, cleanup: 6 * MINUTE, heal: 12 * MINUTE, autoFix: 8 * MINUTE, printed: 3 * MINUTE },
    logCheck: log.recordPipelineCheck,
    logFinish: log.finishPipelineRepairLog,
    check: reuseChecks((paper) =>
      quality.localOfficialPyqQualityCheck({
        ...paper,
        preparedText: getOfficialPyqPendingOcrText(paper.id) || paper.preparedText,
      }),
    ),
    persist: quality.persistOfficialPyqQualityRun,
    todo: auto.officialPyqAutoFixTodo,
    humanEdited: auto.officialPyqCardHumanEdited,
    autoFix: auto.autoFixFlaggedOfficialPyqCards,
    status: original.getOfficialPyqOriginalStatus,
    heal: heal.maybeAutoHealOfficialPyqGapsFromSavedPdf,
    needsPrinted: printed.solutionNeedsPrintedPageCrop,
    printed: printed.repairSolutionFromPrintedPage,
    fallbackPrinted: (paperId, index) => printed.repairSolutionFromPrintedPage(paperId, index, { fallback: true }),
    canFallbackPrinted: printed.solutionCanFallBackToPrintedPage,
    crops: async (paperId) => {
      const crops = await import('./officialPyqCutOptionCrops.js')
      return crops.expandCutOriginalOptionCrops(paperId)
    },
    cleanup: async (paperId) => {
      const { cleanOfficialPyqQuestionList } = await import('./officialPyqFinalCleanup.js')
      const current = pending(paperId)
      if (!current) return false
      const ocr = getOfficialPyqPendingOcrText(paperId) || String(current.preparedText ?? '')
      const questions = cleanOfficialPyqQuestionList(current.questions || [], ocr)
      let saved = false
      if (questions !== current.questions) {
        const changed = questions.map((q, i) => (q !== current.questions[i] ? i : -1)).filter((i) => i >= 0)
        saved = Boolean(updateOfficialPyqPendingPaper(paperId, { questions, releaseAdminEditIndexes: changed }))
      }
      try {
        const { repairOfficialPyqBookletPictures } = await import('./officialPyqBookletPictures.js')
        saved = (await repairOfficialPyqBookletPictures(paperId)) || saved
      } catch {
        /* keep the text cleanup; remaining pictures stay flagged */
      }
      return saved
    },
  }
}

function rememberStepError(deps, step, err) {
  try {
    if (!Array.isArray(deps.stepErrors)) return
    const error = String(err instanceof Error ? err.message : err || 'Unknown error').slice(0, 240)
    if (!deps.stepErrors.some((e) => e.step === step && e.error === error)) deps.stepErrors.push({ step, error })
  } catch {
    /* logging must never stop repair */
  }
}

async function checkPictures(paperId, deps) {
  if (!deps.crops || !pending(paperId)) return false
  setState(paperId, { state: 'running', label: 'Checking the size and edges of every picture…' })
  await pause()
  try {
    if (pending(paperId)) await withIdleLimit(() => deps.crops(paperId), deps.limits?.crops)
    return true
  } catch (err) {
    rememberStepError(deps, 'Checking pictures', err)
    /* the quality check still reports remaining problems */
    return false
  }
}

async function checkPicturesAndText(paperId, deps) {
  if (!pending(paperId)) return
  const checked = await checkPictures(paperId, deps)
  let cleaned = false
  if (deps.cleanup && pending(paperId)) {
    try {
      cleaned = Boolean(await withIdleLimit(() => deps.cleanup(paperId), deps.limits?.cleanup))
    } catch (err) {
      rememberStepError(deps, 'Cleaning question text', err)
      /* keep the saved questions */
    }
  }
  // Cleanup can add pictures from the original PDF. Pictures already checked are skipped.
  if (cleaned && checked && deps.limits) await checkPictures(paperId, deps)
  const current = pending(paperId)
  if (current && (deps.crops || deps.cleanup)) {
    updateOfficialPyqPendingPaper(paperId, { localQuality: deps.check(current) })
  }
}

/**
 * @param {string} paperId
 * @param {{ reason?: string, deps?: any, onHeal?: (heal: any) => void }} opts
 */
async function run(paperId, opts) {
  const deps = { ...(opts.deps || (await defaultDeps())), stepErrors: [] }
  let paper = pending(paperId)
  if (!paper) {
    setState(paperId, { state: 'stopped', label: '' }, true)
    return { ok: false, skipped: true }
  }
  // Free local repairs run first, so a slow re-read of the PDF does not hold them back.
  setState(paperId, { state: 'running', label: 'Repairing questions from the saved scan…' })
  await pause()
  paper = pending(paperId)
  if (!paper) {
    setState(paperId, { state: 'stopped', label: '' }, true)
    return { ok: false, skipped: true }
  }
  let firstStatus = null
  try {
    const status = deps.status ? await readOriginalStatus(deps, paperId) : null
    firstStatus = status
    if (Array.isArray(status?.parts) && status.parts.length) {
      updateOfficialPyqPendingPaper(paperId, { originalParts: status.parts })
      paper = pending(paperId) || paper
    }
  } catch {
    /* the quality check still uses any parts already saved on the paper */
  }
  try {
    const { fillPlaceholderSlotsFromOcrSplit } = await import('./officialPyqCheapLocalRepair.js')
    const ocr = getOfficialPyqPendingOcrText(paperId) || String(paper.preparedText ?? '')
    const gap = fillPlaceholderSlotsFromOcrSplit(paper.questions, ocr, paper.adminFacts)
    if (gap.stemsFilled > 0) {
      updateOfficialPyqPendingPaper(paperId, { questions: gap.questions })
      paper = pending(paperId) || paper
    }
  } catch {
    /* quality still flags a slot the scan could not fill */
  }
  try {
    await confirmKnownJeeMainFacts(paperId)
    paper = pending(paperId) || paper
  } catch {
    /* the facts card stays for review when the scan does not settle the pattern */
  }
  let check = deps.check(paper)
  try {
    deps.logCheck?.(paper, check, 'repair')
  } catch {
    /* continue repairing */
  }
  if (!check.passed || !paper.localQuality) {
    deps.persist(paper)
  }

  paper = pending(paperId)
  if (!paper) {
    setState(paperId, { state: 'stopped', label: '' }, true)
    return { ok: false, skipped: true }
  }
  setState(paperId, { state: 'running', label: 'Checking for missing questions and pictures…' })
  await pause()
  let heal = null
  try {
    heal = await withIdleLimit(
      (beat, signal) =>
        deps.heal(paperId, {
          reason: opts.reason || 'upload',
          ...(signal ? { signal } : {}),
          onProgress: (_pct, label) => {
            if (signal?.aborted) return
            beat()
            if (label && label !== 'Done' && label !== getOfficialPyqUploadRepair(paperId)?.label) {
              setState(paperId, { state: 'running', label: String(label) })
            }
          },
        }),
      deps.limits?.heal,
    )
    opts.onHeal?.(heal)
  } catch (err) {
    rememberStepError(deps, 'Filling missing questions and pictures', err)
    /* the remaining repair steps still run */
  }

  paper = pending(paperId)
  if (!paper) {
    setState(paperId, { state: 'stopped', label: '' }, true)
    return { ok: false, skipped: true, heal }
  }
  check = deps.check(paper)
  if (heal?.ok && !heal.skipped && !check.passed) {
    setState(paperId, { state: 'running', label: 'Repairing questions from the saved scan…' })
    await pause()
    paper = pending(paperId)
    if (paper) deps.persist(paper)
  }

  // Every picture is checked, including those on cards with no warning.
  await checkPicturesAndText(paperId, deps)

  let error = ''
  let note = ''
  let comparedWithOriginal = false
  const fixed = new Set()
  paper = pending(paperId)
  if (paper) {
    check = deps.check(paper)
    const todo = deps.todo(paper)
    if (!check.passed || todo.length) {
      if (!autoRunEnabled()) {
        note = 'Automatic repair from the original PDF is turned off.'
      } else {
        const status = firstStatus?.available ? firstStatus : await readOriginalStatus(deps, paperId)
        if (status?.available && status?.gemini_key) {
          comparedWithOriginal = true
          const seen = new Set()
          for (let pass = 0; pass < MAX_PASSES; pass += 1) {
            paper = pending(paperId)
            if (!paper) break
            const before = deps.todo(paper)
            if (!before.length) break
            seen.add(fingerprint(paper, before))
            let out
            try {
              out = await withIdleLimit(
                (beat, signal) =>
                  deps.autoFix(paperId, {
                    ...(signal ? { signal } : {}),
                    // Pictures and text were cleaned just before the first pass.
                    prepared: pass === 0 && Boolean(deps.crops && deps.cleanup),
                    repeatPass: pass > 0,
                    onProgress: (_done, _total, label) => {
                      if (signal?.aborted) return
                      beat()
                      const nextLabel = !label || label === 'Done' ? 'Checking the repaired questions…' : String(label)
                      setState(paperId, { state: 'running', label: nextLabel })
                    },
                  }),
                deps.limits?.autoFix,
              )
            } catch (err) {
              if (!deps.limits) throw err
              rememberStepError(deps, 'Comparing with the original PDF', err)
              out = { ok: false, error: err instanceof Error ? err.message : String(err) }
            }
            for (const n of out?.fixed || []) fixed.add(n)
            if (!out?.ok) {
              error = String(out?.error || 'Automatic repair stopped.')
              break
            }
            paper = pending(paperId)
            if (!paper) break
            const after = deps.todo(paper)
            // Stop when nothing changed, or when two repairs keep undoing each other.
            if (!after.length || seen.has(fingerprint(paper, after))) break
            await pause()
          }
        } else if (status?.available) {
          // Cropping printed solutions needs no AI, so it still runs without Gemini.
          for (const n of deps.todo(paper)) {
            paper = pending(paperId)
            if (!paper) break
            const card = paper.questions?.[n - 1]
            if (!card || card.adminApproved || deps.humanEdited(card)) continue
            const direct = deps.needsPrinted(card)
            const fallback = !direct && deps.canFallbackPrinted?.(card) && deps.fallbackPrinted
            if (!direct && !fallback) continue
            setState(paperId, { state: 'running', label: `Cutting the solution of Q ${n} from the original PDF…` })
            try {
              const got = await withIdleLimit(
                () => (direct ? deps.printed(paperId, n - 1) : deps.fallbackPrinted(paperId, n - 1)),
                deps.limits?.printed,
              )
              if (got?.ok) fixed.add(n)
            } catch {
              /* leave the question flagged */
            }
          }
          note = 'AI comparison is not available.'
        } else {
          note = 'The original PDF is not available, so only repairs from the saved scan ran.'
        }
      }
    }
  }

  // AI repairs can add new pictures; check the final set before reporting the result.
  if (comparedWithOriginal || fixed.size) await checkPicturesAndText(paperId, deps)

  paper = pending(paperId)
  if (!paper) {
    setState(paperId, { state: 'stopped', label: '' }, true)
    return { ok: false, skipped: true, heal }
  }
  await pause()
  paper = pending(paperId)
  if (!paper) {
    setState(paperId, { state: 'stopped', label: '' }, true)
    return { ok: false, skipped: true, heal }
  }
  const finalCheck = deps.check(paper)
  updateOfficialPyqPendingPaper(paperId, { localQuality: finalCheck })
  try {
    deps.logFinish?.(pending(paperId) || paper, finalCheck, {
      final: true,
      error,
      note,
      steps: deps.stepErrors,
    })
  } catch {
    /* keep the repair result */
  }
  const failed = Array.isArray(finalCheck.failedGoTo) ? finalCheck.failedGoTo : []
  let label
  if (finalCheck.passed) {
    label = fixed.size
      ? `Automatic repair finished. Fixed Q ${[...fixed].join(', ')}; the paper passes the quality check.`
      : 'Automatic repair finished. The paper passes the quality check.'
  } else {
    label = `Automatic repair finished. ${failed.length ? `Still needs review: Q ${failed.join(', ')}.` : 'The paper still has errors to review.'}`
    if (error || note) label += ` ${error || note}`
  }
  setState(
    paperId,
    {
      state: error ? 'failed' : 'done',
      label,
      failedGoTo: failed,
      handledKey: comparedWithOriginal
        ? `${paperId}:${Number(paper.originalAttachedAt) || 0}:${deps.todo(paper).join(',')}`
        : '',
    },
    true,
  )
  return { ok: !error, passed: Boolean(finalCheck.passed), failedGoTo: failed, fixed: [...fixed], heal, error }
}

/** Read the stored original, retrying once when the helper is briefly busy. */
async function readOriginalStatus(deps, paperId) {
  if (!deps.status) return null
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const status = await deps.status(paperId)
      if (status) return status
    } catch {
      /* retry a short helper stall */
    }
    await new Promise((resolve) => setTimeout(resolve, 700 * (attempt + 1)))
  }
  return null
}

/** Section B was saved as Integer, but a 2025+ JEE Main paper prints numerical answers. */
function mainSectionBSavedAsInteger(admin) {
  const rows = Array.isArray(admin?.pattern?.rows) ? admin.pattern.rows : []
  return rows.some((row) => Number(row?.from) >= 21 && String(row?.type || '') === 'integer')
}

/** Confirm the official JEE Main pattern when the booklet prints SECTION-A and SECTION-B. @param {string} paperId */
async function confirmKnownJeeMainFacts(paperId) {
  const paper = pending(paperId)
  if (!paper || paper.exam !== 'jee-main') return
  if (String(paper.status) !== 'pending_review') return
  const year = Number(paper.year) || Number(String(paper.pyqDate || '').slice(0, 4)) || 0
  const fixInteger =
    Boolean(paper.adminFacts?.confirmedAt) && year >= 2025 && mainSectionBSavedAsInteger(paper.adminFacts)
  if (paper.adminFacts?.confirmedAt && !fixInteger) return
  const ocr = getOfficialPyqPendingOcrText(paperId) || String(paper.preparedText ?? '')
  const { buildPaperFacts } = await import('./officialPyqPaperFacts.js')
  const facts = buildPaperFacts(ocr)
  if (!facts?.known || !facts.expectedQuestionCount) return
  const filled = (paper.questions || []).filter((q) => q && q.placeholder !== true && String(q.text ?? '').trim()).length
  if (filled !== facts.expectedQuestionCount) return
  const { draftAdminFacts, validateAdminFacts } = await import('./officialPyqAdminFacts.js')
  const draft = draftAdminFacts(ocr, paper.questions)
  if (validateAdminFacts(draft).errors.length) return
  const { confirmOfficialPyqPaperFacts } = await import('./officialPyqAdminFactsApply.js')
  confirmOfficialPyqPaperFacts(paperId, draft, 'pipeline')
}

function fingerprint(paper, todo) {
  return todo
    .map((n) => {
      const q = paper.questions?.[n - 1] || {}
      return JSON.stringify([n, q.text, q.passageText, q.options, q.solution, q.autoFix || null])
    })
    .join('|')
}

/**
 * Queue one uploaded paper. Calling again while it is queued or running returns the same job.
 * @param {string} paperId
 * @param {{ reason?: string, deps?: any, onHeal?: (heal: any) => void }} [opts]
 */
export function startOfficialPyqUploadRepair(paperId, opts = {}) {
  const id = String(paperId || '')
  if (!id) return Promise.resolve({ ok: false, skipped: true })
  const existing = jobs.get(id)
  if (existing) return existing
  if (!pending(id)) return Promise.resolve({ ok: false, skipped: true })
  setState(id, {
    state: 'queued',
    label: 'Automatic repair is waiting to start…',
    reason: opts.reason || 'upload',
    resumes: Number(opts.resumes) || 0,
  })
  const job = queue
    .catch(() => {})
    .then(() => acrossTabs(() => run(id, opts), opts))
    .catch((err) => {
      const message = err instanceof Error ? err.message : String(err)
      setState(id, { state: 'failed', label: `Automatic repair stopped: ${message}` }, true)
      if (!opts.deps) {
        void import('./officialPyqPipelineErrors.js')
          .then((m) => {
            const paper = pending(id)
            if (!paper) return
            m.finishPipelineRepairLog(
              paper,
              paper.localQuality || { passed: false, failedGoTo: [], lines: [] },
              { final: true, error: message },
            )
          })
          .catch(() => {})
      }
      return { ok: false, error: message }
    })
    .finally(() => {
      jobs.delete(id)
      emit(id, true)
    })
  jobs.set(id, job)
  queue = job
  return job
}

/** Two open tabs must not repair papers at the same time. */
function acrossTabs(work, opts) {
  const locks = globalThis.navigator?.locks
  if (opts.deps || typeof locks?.request !== 'function') return work()
  return locks.request(LOCK_NAME, async () => work())
}

/** Continue uploads whose repair was interrupted by closing or reloading the page. */
export function resumeOfficialPyqUploadRepairs() {
  const locks = globalThis.navigator?.locks
  if (typeof locks?.query !== 'function') {
    resumeInterrupted()
    return
  }
  locks
    .query()
    .then((state) => {
      // Another tab is still repairing these papers.
      if (!jobs.size && (state?.held || []).some((lock) => lock.name === LOCK_NAME)) return
      resumeInterrupted()
    })
    .catch(() => resumeInterrupted())
}

function resumeInterrupted() {
  const all = readAll()
  for (const [id, state] of Object.entries(all)) {
    const s = /** @type {any} */ (state)
    if (!s || !['queued', 'running'].includes(s.state) || jobs.has(id)) continue
    const paper = getOfficialPyqPendingPaper(id)
    if (!paper) continue
    if (String(paper.status) !== 'pending_review') {
      setState(id, { state: 'stopped', label: '' }, true)
      continue
    }
    const resumes = (Number(s.resumes) || 0) + 1
    if (resumes > MAX_RESUMES) {
      setState(
        id,
        { state: 'failed', resumes: 0, label: 'Automatic repair was interrupted several times. Run the quality check to start it again.' },
        true,
      )
      continue
    }
    void startOfficialPyqUploadRepair(id, { reason: s.reason || 'upload', resumes })
  }
}
