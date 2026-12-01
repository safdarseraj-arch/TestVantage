/**
 * Durable, never-fail app error log (IndexedDB primary + lean localStorage mirror).
 * Logging must never break quality / compare / upload callers.
 */

import { OFFICIAL_PYQ_KNOWN_UPLOAD_ERROR_GROUPS } from '../data/officialPyqKnownUploadErrors.js'

export const APP_ERROR_LOG_LS_KEY = 'tv-app-error-log-summary'
export const APP_ERROR_LOG_EVENT = 'tv-app-error-log'
export const APP_ERROR_STATUSES = /** @type {const} */ (['open', 'fixed', 'wont_fix', 'auto_fixed'])
export const APP_ERROR_SOURCES = /** @type {const} */ ([
  'quality_check',
  'compare_question',
  'compare_solution',
  'user_report',
  'upload',
  'runtime',
  'hybrid',
  'other',
])

const DEDUPE_WINDOW_MS = 5 * 60 * 1000
const MAX_ENTRIES = 500
const LS_SUMMARY_MAX = 80
const DB_NAME = 'testvantage-app-error-log'
const DB_VERSION = 1
const STORE = 'entries'

/** @typedef {'open'|'fixed'|'wont_fix'|'auto_fixed'} AppErrorStatus */
/** @typedef {(typeof APP_ERROR_SOURCES)[number]} AppErrorSource */

/**
 * @typedef {{
 *   id: string
 *   at: string
 *   lastSeenAt?: string
 *   count?: number
 *   source: AppErrorSource | string
 *   kind: string
 *   message: string
 *   detail?: string
 *   paperId?: string
 *   questionId?: string
 *   goTo?: number
 *   status: AppErrorStatus
 *   fixNote?: string
 *   fingerprint: string
 *   knownErrorId?: string
 *   suggestedFix?: string
 * }} AppErrorEntry
 */

/** @type {AppErrorEntry[] | null} */
let memoryCache = null
/** @type {Promise<void> | null} */
let writeQueue = null
let runtimeHandlersInstalled = false

/** @returns {AppErrorEntry[]} */
function flatKnownErrors() {
  const out = []
  for (const group of OFFICIAL_PYQ_KNOWN_UPLOAD_ERROR_GROUPS) {
    for (const err of group.errors || []) out.push(err)
  }
  return out
}

/** @param {string} text */
export function normalizeAppErrorMessage(text) {
  return String(text ?? '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[“”"']/g, '')
    .replace(/[^a-z0-9 .,:;()/-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 220)
}

/**
 * @param {{ kind?: string, message?: string, paperId?: string, questionId?: string, goTo?: number|string|null }} parts
 */
export function buildAppErrorFingerprint(parts = {}) {
  const kind = String(parts.kind ?? 'other').trim().toLowerCase() || 'other'
  const msg = normalizeAppErrorMessage(parts.message)
  const paper = String(parts.paperId ?? '').trim()
  const qid = String(parts.questionId ?? '').trim()
  const go = parts.goTo != null && Number(parts.goTo) > 0 ? String(Number(parts.goTo)) : ''
  return [kind, msg, paper, qid, go].filter(Boolean).join('|').slice(0, 360)
}

/**
 * Match a quality / compare message to the known Official PYQ catalog.
 * @param {string} fingerprintOrMessage
 * @returns {{ knownErrorId?: string, suggestedFix?: string, title?: string, auto?: boolean } | null}
 */
export function suggestFixForError(fingerprintOrMessage) {
  try {
    const raw = String(fingerprintOrMessage ?? '').trim()
    if (!raw) return null
    const hay = normalizeAppErrorMessage(raw.includes('|') ? raw.split('|')[1] || raw : raw)
    if (!hay) return null

    /** @type {{ score: number, err: any }[]} */
    const scored = []
    for (const err of flatKnownErrors()) {
      const needles = [
        normalizeAppErrorMessage(err.id?.replace(/-/g, ' ')),
        normalizeAppErrorMessage(err.title),
        normalizeAppErrorMessage(err.what),
      ].filter(Boolean)
      let score = 0
      for (const n of needles) {
        if (!n) continue
        if (hay.includes(n) || n.includes(hay.slice(0, Math.min(40, hay.length)))) score += n.length
        const words = n.split(' ').filter((w) => w.length > 4)
        for (const w of words) {
          if (hay.includes(w)) score += w.length
        }
      }
      // Strong keyword bridges for common quality lines
      if (/glued|two options.*one box/.test(hay) && err.id === 'glued-options') score += 40
      if (/words are glued|whichpasses/.test(hay) && err.id === 'glued-words') score += 40
      if (/lost its figure|scan prints a figure|card lost/.test(hay) && err.id === 'scan-figure-lost') score += 40
      if (/shown in the figure|mentions a figure/.test(hay) && err.id === 'stem-missing-figure') score += 35
      if (/solution.*figure|figure.*solution/.test(hay) && err.id === 'solution-missing-figure') score += 35
      if (/raw pdf|institute.*letters|font/.test(hay) && err.id === 'raw-pdf-solution') score += 35
      if (/ans\.?\s*\(|only the printed answer|key line/.test(hay) && err.id === 'key-line-as-solution') score += 35
      if (/math did not draw|raw latex|broken tex/.test(hay) && err.id === 'math-did-not-draw') score += 35
      if (/list-i|list-ii|match list|layout/.test(hay) && err.id === 'list-layout') score += 30
      if (/empty mcq|empty option|fewer than four/.test(hay) && err.id === 'empty-mcq-option') score += 30
      if (/duplicate option|two options are the same/.test(hay) && err.id === 'duplicate-options') score += 30
      if (/includegraphics|broken picture/.test(hay) && err.id === 'broken-includegraphics') score += 30
      if (/option repeats|duplicate.*option.*figure/.test(hay) && err.id === 'option-repeats-stem-figure') score += 30
      if (score > 0) scored.push({ score, err })
    }
    scored.sort((a, b) => b.score - a.score)
    const best = scored[0]
    if (!best || best.score < 12) return null
    return {
      knownErrorId: best.err.id,
      suggestedFix: best.err.fix,
      title: best.err.title,
      auto: best.err.auto === true,
    }
  } catch {
    return null
  }
}

function newId() {
  return `ae-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

function safeStatus(status) {
  return APP_ERROR_STATUSES.includes(/** @type {any} */ (status)) ? status : 'open'
}

function safeSource(source) {
  const s = String(source ?? 'other').trim()
  return APP_ERROR_SOURCES.includes(/** @type {any} */ (s)) ? s : 'other'
}

/** @param {any} row @returns {AppErrorEntry | null} */
function normalizeEntry(row) {
  try {
    if (!row || typeof row !== 'object') return null
    const message = String(row.message ?? '').trim().slice(0, 400)
    if (!message) return null
    const kind = String(row.kind ?? 'other').trim().slice(0, 80) || 'other'
    const paperId = row.paperId != null ? String(row.paperId).trim().slice(0, 120) : ''
    const questionId = row.questionId != null ? String(row.questionId).trim().slice(0, 120) : ''
    const goTo = Number(row.goTo)
    const fingerprint =
      String(row.fingerprint ?? '').trim() ||
      buildAppErrorFingerprint({ kind, message, paperId, questionId, goTo })
    const known = row.knownErrorId
      ? { knownErrorId: String(row.knownErrorId), suggestedFix: String(row.suggestedFix ?? '') }
      : suggestFixForError(fingerprint) || suggestFixForError(message)
    return {
      id: String(row.id ?? '').trim() || newId(),
      at: String(row.at ?? new Date().toISOString()),
      lastSeenAt: row.lastSeenAt ? String(row.lastSeenAt) : undefined,
      count: Math.max(1, Number(row.count) || 1),
      source: safeSource(row.source),
      kind,
      message,
      detail: row.detail != null ? String(row.detail).slice(0, 800) : undefined,
      paperId: paperId || undefined,
      questionId: questionId || undefined,
      goTo: Number.isFinite(goTo) && goTo > 0 ? goTo : undefined,
      status: safeStatus(row.status),
      fixNote: row.fixNote != null ? String(row.fixNote).slice(0, 400) : undefined,
      fingerprint,
      knownErrorId: known?.knownErrorId || undefined,
      suggestedFix: known?.suggestedFix || undefined,
    }
  } catch {
    return null
  }
}

/** @returns {AppErrorEntry[]} */
function readLsSummary() {
  if (typeof localStorage === 'undefined') return []
  try {
    const raw = localStorage.getItem(APP_ERROR_LOG_LS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    const list = Array.isArray(parsed?.entries) ? parsed.entries : Array.isArray(parsed) ? parsed : []
    return list.map(normalizeEntry).filter(Boolean)
  } catch {
    return []
  }
}

/** @param {AppErrorEntry[]} list */
function writeLsSummary(list) {
  if (typeof localStorage === 'undefined') return
  try {
    const lean = list.slice(0, LS_SUMMARY_MAX).map((e) => ({
      id: e.id,
      at: e.at,
      lastSeenAt: e.lastSeenAt,
      count: e.count,
      source: e.source,
      kind: e.kind,
      message: e.message.slice(0, 220),
      paperId: e.paperId,
      questionId: e.questionId,
      goTo: e.goTo,
      status: e.status,
      fixNote: e.fixNote ? String(e.fixNote).slice(0, 120) : undefined,
      fingerprint: e.fingerprint,
      knownErrorId: e.knownErrorId,
      suggestedFix: e.suggestedFix ? String(e.suggestedFix).slice(0, 160) : undefined,
    }))
    localStorage.setItem(
      APP_ERROR_LOG_LS_KEY,
      JSON.stringify({ entries: lean, updatedAt: Date.now(), count: list.length }),
    )
  } catch {
    /* quota / private mode */
  }
}

function emitChange() {
  try {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(APP_ERROR_LOG_EVENT))
    }
  } catch {
    /* ignore */
  }
}

/** @returns {Promise<IDBDatabase>} */
function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'))
      return
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed'))
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'id' })
        store.createIndex('fingerprint', 'fingerprint', { unique: false })
        store.createIndex('at', 'at', { unique: false })
        store.createIndex('status', 'status', { unique: false })
      }
    }
    req.onsuccess = () => resolve(req.result)
  })
}

/** @param {AppErrorEntry[]} list */
function enqueueIdbReplace(list) {
  writeQueue = (writeQueue || Promise.resolve())
    .then(async () => {
      try {
        const db = await openDb()
        await new Promise((resolve, reject) => {
          const tx = db.transaction(STORE, 'readwrite')
          tx.oncomplete = () => resolve()
          tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'))
          const store = tx.objectStore(STORE)
          store.clear()
          for (const row of list.slice(0, MAX_ENTRIES)) store.put(row)
        })
        db.close()
      } catch {
        /* IDB optional for pilot */
      }
    })
    .catch(() => {})
  return writeQueue
}

/** @returns {Promise<AppErrorEntry[]>} */
async function readAllFromIdb() {
  try {
    const db = await openDb()
    const rows = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly')
      const req = tx.objectStore(STORE).getAll()
      req.onsuccess = () => resolve(req.result ?? [])
      req.onerror = () => reject(req.error ?? new Error('IndexedDB read failed'))
    })
    db.close()
    return (Array.isArray(rows) ? rows : []).map(normalizeEntry).filter(Boolean)
  } catch {
    return []
  }
}

function sortNewest(list) {
  return [...list].sort((a, b) => {
    const ta = Date.parse(a.lastSeenAt || a.at) || 0
    const tb = Date.parse(b.lastSeenAt || b.at) || 0
    return tb - ta
  })
}

function ensureMemory() {
  if (memoryCache) return memoryCache
  memoryCache = sortNewest(readLsSummary())
  // Hydrate from IDB in the background when available
  if (typeof indexedDB !== 'undefined') {
    void readAllFromIdb()
      .then((idbRows) => {
        if (!idbRows.length) return
        const byId = new Map((memoryCache || []).map((e) => [e.id, e]))
        for (const row of idbRows) {
          const prev = byId.get(row.id)
          if (!prev) byId.set(row.id, row)
          else {
            const prevTouch = Date.parse(prev.lastSeenAt || prev.at) || 0
            const nextTouch = Date.parse(row.lastSeenAt || row.at) || 0
            if (nextTouch >= prevTouch) byId.set(row.id, row)
          }
        }
        memoryCache = sortNewest([...byId.values()]).slice(0, MAX_ENTRIES)
        writeLsSummary(memoryCache)
        emitChange()
      })
      .catch(() => {})
  }
  return memoryCache
}

/** @param {AppErrorEntry[]} list */
function persistAll(list) {
  memoryCache = sortNewest(list).slice(0, MAX_ENTRIES)
  writeLsSummary(memoryCache)
  enqueueIdbReplace(memoryCache)
  emitChange()
  return memoryCache
}

/**
 * Append or dedupe an error. Never throws.
 * @param {Partial<AppErrorEntry> & { message?: string, kind?: string, source?: string }} entry
 * @returns {AppErrorEntry | null}
 */
export function recordAppError(entry = {}) {
  try {
    const nowIso = new Date().toISOString()
    const draft = normalizeEntry({
      ...entry,
      at: entry.at || nowIso,
      lastSeenAt: nowIso,
      status: entry.status || 'open',
      count: entry.count || 1,
    })
    if (!draft) return null

    // Carry prior fix note / status when the same fingerprint was fixed before
    // (still reopen as open unless caller set auto_fixed / fixed).
    const list = ensureMemory().slice()
    const now = Date.parse(nowIso) || Date.now()
    const dedupeIdx = list.findIndex((row) => {
      if (row.fingerprint !== draft.fingerprint) return false
      const last = Date.parse(row.lastSeenAt || row.at) || 0
      return now - last <= DEDUPE_WINDOW_MS
    })
    if (dedupeIdx >= 0) {
      const prev = list[dedupeIdx]
      const merged = {
        ...prev,
        lastSeenAt: nowIso,
        count: Math.max(1, Number(prev.count) || 1) + 1,
        detail: draft.detail || prev.detail,
        message: draft.message || prev.message,
        knownErrorId: draft.knownErrorId || prev.knownErrorId,
        suggestedFix: draft.suggestedFix || prev.suggestedFix,
        // Keep open if still recurring unless caller marks auto_fixed
        status:
          draft.status === 'auto_fixed' || draft.status === 'fixed' || draft.status === 'wont_fix'
            ? draft.status
            : prev.status === 'fixed' || prev.status === 'auto_fixed'
              ? 'open'
              : prev.status || 'open',
        fixNote:
          prev.status === 'fixed' || prev.status === 'auto_fixed'
            ? prev.fixNote
              ? `Prior fix: ${prev.fixNote}`
              : prev.fixNote
            : draft.fixNote || prev.fixNote,
      }
      list[dedupeIdx] = merged
      persistAll(list)
      return merged
    }

    // Outside window but same fingerprint had a prior fix — note it
    const prior = list.find((row) => row.fingerprint === draft.fingerprint)
    if (prior && (prior.status === 'fixed' || prior.status === 'auto_fixed') && prior.fixNote) {
      draft.fixNote = draft.fixNote || `Prior fix: ${prior.fixNote}`
      draft.detail = [draft.detail, `This error came back after being marked ${prior.status}.`]
        .filter(Boolean)
        .join(' ')
    }
    if (prior?.knownErrorId && !draft.knownErrorId) {
      draft.knownErrorId = prior.knownErrorId
      draft.suggestedFix = draft.suggestedFix || prior.suggestedFix
    }

    list.unshift(draft)
    persistAll(list)
    return draft
  } catch {
    return null
  }
}

/**
 * @param {{ status?: AppErrorStatus | 'all', source?: string, limit?: number }} [opts]
 * @returns {Promise<AppErrorEntry[]>}
 */
export async function listAppErrors(opts = {}) {
  try {
    let list = ensureMemory()
    if (typeof indexedDB !== 'undefined') {
      try {
        const idb = await readAllFromIdb()
        if (idb.length) {
          const byId = new Map(list.map((e) => [e.id, e]))
          for (const row of idb) {
            const prev = byId.get(row.id)
            if (!prev) byId.set(row.id, row)
            else {
              const prevTouch = Date.parse(prev.lastSeenAt || prev.at) || 0
              const nextTouch = Date.parse(row.lastSeenAt || row.at) || 0
              if (nextTouch >= prevTouch) byId.set(row.id, row)
            }
          }
          list = sortNewest([...byId.values()]).slice(0, MAX_ENTRIES)
          memoryCache = list
        }
      } catch {
        /* keep memory/LS */
      }
    }
    const status = opts.status && opts.status !== 'all' ? opts.status : null
    const source = opts.source ? String(opts.source) : null
    let out = list
    if (status) out = out.filter((e) => e.status === status)
    if (source) out = out.filter((e) => e.source === source)
    const limit = Number(opts.limit)
    if (Number.isFinite(limit) && limit > 0) out = out.slice(0, limit)
    return out
  } catch {
    return []
  }
}

/** Sync list for UI first paint (LS / memory). */
export function listAppErrorsSync(opts = {}) {
  try {
    let list = ensureMemory()
    const status = opts.status && opts.status !== 'all' ? opts.status : null
    const source = opts.source ? String(opts.source) : null
    if (status) list = list.filter((e) => e.status === status)
    if (source) list = list.filter((e) => e.source === source)
    const limit = Number(opts.limit)
    if (Number.isFinite(limit) && limit > 0) list = list.slice(0, limit)
    return list
  } catch {
    return []
  }
}

/**
 * @param {string} id
 * @param {AppErrorStatus} status
 * @param {string} [fixNote]
 * @returns {Promise<AppErrorEntry | null>}
 */
export async function updateAppErrorStatus(id, status, fixNote) {
  try {
    const key = String(id ?? '').trim()
    if (!key) return null
    const nextStatus = safeStatus(status)
    const list = ensureMemory().slice()
    const idx = list.findIndex((e) => e.id === key)
    if (idx < 0) return null
    const next = {
      ...list[idx],
      status: nextStatus,
      fixNote:
        fixNote != null
          ? String(fixNote).trim().slice(0, 400)
          : list[idx].fixNote,
      lastSeenAt: new Date().toISOString(),
    }
    list[idx] = next
    persistAll(list)
    return next
  } catch {
    return null
  }
}

/**
 * Auto-mark open errors as solved when quality/compare succeeds.
 * Never throws. Matches by paperId / goTo / source (optional).
 * @param {{
 *   paperId?: string
 *   goTo?: number
 *   questionId?: string
 *   sources?: string[]
 *   status?: AppErrorStatus
 *   fixNote?: string
 * }} opts
 * @returns {number} how many rows were updated
 */
export function resolveAppErrorsMatching(opts = {}) {
  try {
    const paperId = String(opts.paperId ?? '').trim()
    const questionId = String(opts.questionId ?? '').trim()
    const goTo = opts.goTo != null && Number(opts.goTo) > 0 ? Number(opts.goTo) : null
    const sources = Array.isArray(opts.sources)
      ? opts.sources.map((s) => String(s)).filter(Boolean)
      : []
    const nextStatus = safeStatus(opts.status || 'auto_fixed')
    const fixNote = String(opts.fixNote ?? 'Auto-updated when the check passed').trim().slice(0, 400)
    const list = ensureMemory().slice()
    let changed = 0
    for (let i = 0; i < list.length; i += 1) {
      const row = list[i]
      if (!row || row.status !== 'open') continue
      if (paperId && String(row.paperId || '') !== paperId) continue
      if (questionId && String(row.questionId || '') !== questionId) continue
      if (goTo != null && Number(row.goTo) !== goTo) continue
      if (sources.length && !sources.includes(String(row.source || ''))) continue
      // Need at least one anchor so we do not close unrelated open rows.
      if (!paperId && !questionId && goTo == null) continue
      list[i] = {
        ...row,
        status: nextStatus,
        fixNote: fixNote || row.fixNote,
        lastSeenAt: new Date().toISOString(),
      }
      changed += 1
    }
    if (changed) persistAll(list)
    return changed
  } catch {
    return 0
  }
}

/** @returns {Promise<string>} */
export async function exportAppErrorLogJson() {
  try {
    const entries = await listAppErrors({ limit: MAX_ENTRIES })
    return JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        count: entries.length,
        entries,
      },
      null,
      2,
    )
  } catch {
    return JSON.stringify({ exportedAt: new Date().toISOString(), count: 0, entries: [] })
  }
}

export function countOpenAppErrors() {
  try {
    return ensureMemory().filter((e) => e.status === 'open').length
  } catch {
    return 0
  }
}

/**
 * Log quality failures for an Official PYQ / bank-style quality mark.
 * @param {{
 *   paperId?: string
 *   questionId?: string
 *   quality?: { passed?: boolean, failedGoTo?: number[], lines?: string[] } | null
 *   source?: string
 * }} opts
 */
export function recordQualityCheckFailures(opts = {}) {
  try {
    const quality = opts.quality
    if (!quality || quality.passed === true) return []
    const failed = Array.isArray(quality.failedGoTo) ? quality.failedGoTo.map(Number).filter((n) => n > 0) : []
    const lines = Array.isArray(quality.lines) ? quality.lines.filter(Boolean) : []
    /** @type {AppErrorEntry[]} */
    const logged = []

    if (lines.length) {
      for (const line of lines.slice(0, 40)) {
        const goMatch = String(line).match(/Go to Q\s+([\d,\s]+)/i)
        const goTo = goMatch
          ? Number(String(goMatch[1]).split(/[,\s]+/).find((p) => Number(p) > 0))
          : undefined
        const row = recordAppError({
          source: 'quality_check',
          kind: 'quality_fail_line',
          message: String(line).slice(0, 400),
          paperId: opts.paperId,
          questionId: opts.questionId,
          goTo: Number.isFinite(goTo) && goTo > 0 ? goTo : undefined,
          detail: opts.source ? `via ${opts.source}` : undefined,
        })
        if (row) logged.push(row)
      }
    } else if (failed.length) {
      for (const goTo of failed.slice(0, 40)) {
        const row = recordAppError({
          source: 'quality_check',
          kind: 'quality_fail_goto',
          message: `Quality check failed for Q ${goTo}`,
          paperId: opts.paperId,
          questionId: opts.questionId,
          goTo,
          detail: opts.source ? `via ${opts.source}` : undefined,
        })
        if (row) logged.push(row)
      }
    } else {
      const row = recordAppError({
        source: 'quality_check',
        kind: 'quality_fail',
        message: 'Quality check did not pass',
        paperId: opts.paperId,
        questionId: opts.questionId,
        detail: opts.source ? `via ${opts.source}` : undefined,
      })
      if (row) logged.push(row)
    }
    return logged
  } catch {
    return []
  }
}

/**
 * Install window.onerror + unhandledrejection once.
 */
export function installAppErrorRuntimeHandlers() {
  try {
    if (typeof window === 'undefined') return false
    if (runtimeHandlersInstalled || window.__tvAppErrorHandlersInstalled) return false
    runtimeHandlersInstalled = true
    window.__tvAppErrorHandlersInstalled = true

    window.addEventListener('error', (event) => {
      try {
        const msg = event?.message || event?.error?.message || 'Runtime error'
        const detail = [
          event?.filename ? `${event.filename}:${event.lineno || 0}:${event.colno || 0}` : '',
          event?.error?.stack ? String(event.error.stack).slice(0, 500) : '',
        ]
          .filter(Boolean)
          .join('\n')
        recordAppError({
          source: 'runtime',
          kind: 'window_onerror',
          message: String(msg).slice(0, 400),
          detail,
        })
      } catch {
        /* never throw from handler */
      }
    })

    window.addEventListener('unhandledrejection', (event) => {
      try {
        const reason = event?.reason
        const msg =
          reason instanceof Error
            ? reason.message
            : typeof reason === 'string'
              ? reason
              : 'Unhandled promise rejection'
        recordAppError({
          source: 'runtime',
          kind: 'unhandledrejection',
          message: String(msg).slice(0, 400),
          detail: reason instanceof Error && reason.stack ? String(reason.stack).slice(0, 500) : undefined,
        })
      } catch {
        /* never throw from handler */
      }
    })
    return true
  } catch {
    return false
  }
}

/** @param {string} iso */
export function formatAppErrorWhen(iso) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const now = Date.now()
  const diffMs = now - d.getTime()
  if (diffMs < 60_000) return 'Just now'
  if (diffMs < 3_600_000) return `${Math.max(1, Math.round(diffMs / 60_000))} min ago`
  const sameDay = new Date(now).toDateString() === d.toDateString()
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  if (sameDay) return `Today ${time}`
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })
}

/** @param {AppErrorEntry} entry */
export function labelAppErrorSource(entry) {
  const map = {
    quality_check: 'Quality check',
    compare_question: 'Compare question',
    compare_solution: 'Compare solution',
    user_report: 'User report',
    upload: 'Upload',
    runtime: 'App crash / JS',
    hybrid: 'Hybrid AI',
    other: 'Other',
  }
  return map[entry?.source] || entry?.source || 'Other'
}

/** @param {AppErrorEntry} entry */
export function labelAppErrorStatus(entry) {
  const map = {
    open: 'Still open',
    fixed: 'Fixed',
    wont_fix: 'Won’t fix',
    auto_fixed: 'Auto-fixed',
  }
  return map[entry?.status] || entry?.status || 'Still open'
}

/** Test helper — clears memory + LS (not IDB). */
export function __resetAppErrorLogForTests() {
  memoryCache = []
  writeQueue = null
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(APP_ERROR_LOG_LS_KEY)
    } catch {
      /* ignore */
    }
  }
}
