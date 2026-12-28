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

async function defaultDeps() {
  const [quality, auto, original, heal, printed] = await Promise.all([
    import('./officialPyqLocalQuality.js'),
    import('./officialPyqAutoFix.js'),
    import('./officialPyqOriginalCompare.js'),
    import('./officialPyqHealFromSavedPdf.js'),
    import('./officialPyqPrintedSolutionCrop.js'),
  ])
  return {
    check: (paper) =>
      quality.localOfficialPyqQualityCheck({
        ...paper,
        preparedText: getOfficialPyqPendingOcrText(paper.id) || paper.preparedText,
      }),
    persist: quality.persistOfficialPyqQualityRun,
    todo: auto.officialPyqAutoFixTodo,
    humanEdited: auto.officialPyqCardHumanEdited,
    autoFix: auto.autoFixFlaggedOfficialPyqCards,
    status: original.getOfficialPyqOriginalStatus,
    heal: heal.maybeAutoHealOfficialPyqGapsFromSavedPdf,
    needsPrinted: printed.solutionNeedsPrintedPageCrop,
    printed: printed.repairSolutionFromPrintedPage,
  }
}

/**
 * @param {string} paperId
 * @param {{ reason?: string, deps?: any, onHeal?: (heal: any) => void }} opts
 */
async function run(paperId, opts) {
  const deps = opts.deps || (await defaultDeps())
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
  let check = deps.check(paper)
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
    heal = await deps.heal(paperId, {
      reason: opts.reason || 'upload',
      onProgress: (_pct, label) => {
        if (pending(paperId) && label && label !== 'Done') {
          setState(paperId, { state: 'running', label: String(label) })
        }
      },
    })
    opts.onHeal?.(heal)
  } catch {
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
        let status = null
        try {
          status = await deps.status(paperId)
        } catch {
          status = null
        }
        if (status?.available && status?.gemini_key) {
          comparedWithOriginal = true
          for (let pass = 0; pass < MAX_PASSES; pass += 1) {
            paper = pending(paperId)
            if (!paper) break
            const before = deps.todo(paper)
            if (!before.length) break
            const beforeMark = fingerprint(paper, before)
            const out = await deps.autoFix(paperId, {
              onProgress: (_done, _total, label) => {
                const current = pending(paperId)
                if (current) {
                  const nextLabel = !label || label === 'Done' ? 'Checking the repaired questions…' : String(label)
                  setState(paperId, { state: 'running', label: nextLabel })
                }
              },
            })
            for (const n of out?.fixed || []) fixed.add(n)
            if (!out?.ok) {
              error = String(out?.error || 'Automatic repair stopped.')
              break
            }
            paper = pending(paperId)
            if (!paper) break
            const after = deps.todo(paper)
            if (!after.length || fingerprint(paper, after) === beforeMark) break
            await pause()
          }
        } else if (status?.available) {
          // Cropping printed solutions needs no AI, so it still runs without Gemini.
          for (const n of deps.todo(paper)) {
            paper = pending(paperId)
            if (!paper) break
            const card = paper.questions?.[n - 1]
            if (!card || card.adminApproved || deps.humanEdited(card) || !deps.needsPrinted(card)) continue
            setState(paperId, { state: 'running', label: `Cutting the solution of Q ${n} from the original PDF…` })
            try {
              const got = await deps.printed(paperId, n - 1)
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
  setState(id, { state: 'queued', label: 'Automatic repair is waiting to start…', reason: opts.reason || 'upload' })
  const job = queue
    .catch(() => {})
    .then(() => run(id, opts))
    .catch((err) => {
      const message = err instanceof Error ? err.message : String(err)
      setState(id, { state: 'failed', label: `Automatic repair stopped: ${message}` }, true)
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

/** Continue uploads whose repair was interrupted by closing or reloading the page. */
export function resumeOfficialPyqUploadRepairs() {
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
    void startOfficialPyqUploadRepair(id, { reason: s.reason || 'upload' })
  }
}
