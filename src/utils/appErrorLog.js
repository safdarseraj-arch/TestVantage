/**
 * Durable, never-fail app error log (IndexedDB primary + lean localStorage mirror).
 * Logging must never break quality / compare / upload callers.
 */

import { OFFICIAL_PYQ_KNOWN_UPLOAD_ERROR_GROUPS } from '../data/officialPyqKnownUploadErrors.js'
import {
  getAdaptiveRepairSuggestion,
  learnFromErrorOutcome,
  summarizeLocalAiLearning,
  trainLocalAiFromErrorLog,
  trainLocalAiFromPlatform,
} from './localAiErrorLearning.js'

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
 *   cause?: string
 *   prevention?: string
 *   paperId?: string
 *   questionId?: string
 *   goTo?: number
 *   status: AppErrorStatus
 *   fixNote?: string
 *   fingerprint: string
 *   knownErrorId?: string
 *   suggestedFix?: string
 *   autoRepairable?: boolean
 *   pipeline?: Record<string, any>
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
 * Pull the human reason from a quality line like "Go to Q 3. Words are glued."
 * @param {string} message
 */
export function extractQualityLineCause(message) {
  try {
    const text = String(message ?? '').trim()
    if (!text) return ''
    const m = text.match(/Go to Q\s+[\d,\s]+\.\s*(.+)$/i)
    if (m?.[1]) return String(m[1]).replace(/\.\s*$/, '').trim().slice(0, 400)
    return ''
  } catch {
    return ''
  }
}

/**
 * Match a quality / compare message to the known Official PYQ catalog.
 * @param {string} fingerprintOrMessage
 * @returns {{
 *   knownErrorId?: string
 *   suggestedFix?: string
 *   title?: string
 *   auto?: boolean
 *   cause?: string
 *   prevention?: string
 * } | null}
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
    const cause = String(best.err.what || best.err.title || '').trim()
    const fix = String(best.err.fix || '').trim()
    const auto = best.err.auto === true
    const learned = getAdaptiveRepairSuggestion({
      knownErrorId: best.err.id,
      message: raw,
      cause,
    })
    const suggestedFix =
      learned?.bestFix && learned.confidence >= 0.55 ? learned.bestFix : fix
    return {
      knownErrorId: best.err.id,
      suggestedFix,
      title: best.err.title,
      auto: learned?.preferAuto === true ? true : auto,
      cause: cause || undefined,
      prevention: suggestedFix
        ? learned?.learned
          ? `${learned.summary} Catalog backup: ${fix}`
          : auto
            ? `Auto-repair tries this on every quality check. Manual backup: ${fix}`
            : `To stop it coming back: ${fix}`
        : undefined,
      learned: learned?.learned === true,
      confidence: learned?.confidence,
    }
  } catch {
    return null
  }
}

/**
 * Build cause + prevention for a log row from message / known catalog.
 * @param {{ message?: string, cause?: string, prevention?: string, suggestedFix?: string, knownErrorId?: string, autoRepairable?: boolean }} parts
 */
export function diagnoseAppError(parts = {}) {
  try {
    const message = String(parts.message ?? '').trim()
    const tip = parts.knownErrorId
      ? suggestFixForError(String(parts.knownErrorId).replace(/-/g, ' ')) || suggestFixForError(message)
      : suggestFixForError(message)
    const lineCause = extractQualityLineCause(message)
    const cause =
      String(parts.cause ?? '').trim() ||
      tip?.cause ||
      lineCause ||
      (message ? `Quality/check reported: ${message.slice(0, 220)}` : '')
    const learned =
      getAdaptiveRepairSuggestion({
        knownErrorId: parts.knownErrorId || tip?.knownErrorId,
        message,
        cause: parts.cause || tip?.cause || lineCause,
      }) || null
    const prevention =
      String(parts.prevention ?? '').trim() ||
      (learned?.summary ? String(learned.summary) : '') ||
      tip?.prevention ||
      (tip?.suggestedFix
        ? tip.auto
          ? `Auto-repair tries this on every quality check. Manual backup: ${tip.suggestedFix}`
          : `To stop it coming back: ${tip.suggestedFix}`
        : 'Re-run quality check after editing the card against the original paper.')
    return {
      cause: cause.slice(0, 400) || undefined,
      prevention: prevention.slice(0, 400) || undefined,
      knownErrorId: parts.knownErrorId || tip?.knownErrorId || learned?.knownErrorId,
      suggestedFix:
        String(parts.suggestedFix ?? learned?.bestFix ?? tip?.suggestedFix ?? '')
          .trim()
          .slice(0, 400) || undefined,
      autoRepairable:
        typeof parts.autoRepairable === 'boolean'
          ? parts.autoRepairable
          : learned?.preferAuto === true || tip?.auto === true,
    }
  } catch {
    return {
      cause: String(parts.cause ?? '').trim().slice(0, 400) || undefined,
      prevention: String(parts.prevention ?? '').trim().slice(0, 400) || undefined,
      knownErrorId: parts.knownErrorId,
      suggestedFix: parts.suggestedFix,
      autoRepairable: parts.autoRepairable,
    }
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
    const pipeline = row.pipeline && typeof row.pipeline === 'object' && !Array.isArray(row.pipeline)
      ? { ...row.pipeline }
      : undefined
    const tip = pipeline ? null : suggestFixForError(fingerprint) || suggestFixForError(message)
    const diagnosis = pipeline
      ? {
          cause: String(row.cause || '').slice(0, 400) || undefined,
          prevention: String(row.prevention || '').slice(0, 400) || undefined,
          knownErrorId: row.knownErrorId,
          suggestedFix: String(row.suggestedFix || '').slice(0, 400) || undefined,
          autoRepairable: false,
        }
      : diagnoseAppError({
          message,
          cause: row.cause,
          prevention: row.prevention,
          suggestedFix: row.suggestedFix ?? tip?.suggestedFix,
          knownErrorId: row.knownErrorId || tip?.knownErrorId,
          autoRepairable: row.autoRepairable,
        })
    return {
      ...(pipeline ? { pipeline } : {}),
      id: String(row.id ?? '').trim() || newId(),
      at: String(row.at ?? new Date().toISOString()),
      lastSeenAt: row.lastSeenAt ? String(row.lastSeenAt) : undefined,
      count: Math.max(1, Number(row.count) || 1),
      source: safeSource(row.source),
      kind,
      message,
      detail: row.detail != null ? String(row.detail).slice(0, 800) : undefined,
      cause: diagnosis.cause,
      prevention: diagnosis.prevention,
      paperId: paperId || undefined,
      questionId: questionId || undefined,
      goTo: Number.isFinite(goTo) && goTo > 0 ? goTo : undefined,
      status: safeStatus(row.status),
      fixNote: row.fixNote != null ? String(row.fixNote).slice(0, 400) : undefined,
      fingerprint,
      knownErrorId: diagnosis.knownErrorId || undefined,
      suggestedFix: diagnosis.suggestedFix || undefined,
      autoRepairable: diagnosis.autoRepairable === true ? true : undefined,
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

function leanPipeline(p) {
  const { examples, summary, ...rest } = p
  return {
    ...rest,
    ...(Array.isArray(rest.questions) ? { questions: rest.questions.slice(0, 60) } : {}),
  }
}

/** Keep upload evidence and unresolved errors when repeated checks fill the log. */
function retainEntries(list) {
  const sorted = sortNewest(list)
  if (sorted.length <= MAX_ENTRIES) return sorted
  const remove = new Set()
  let excess = sorted.length - MAX_ENTRIES
  const rank = (e) => {
    if (e.pipeline) {
      if (e.pipeline.record) return 4
      return e.status === 'open' ? 5 : 3
    }
    if (e.source === 'upload' || e.source === 'user_report') return e.status === 'open' ? 5 : 3
    return e.status === 'open' ? 2 : 0
  }
  const candidates = sorted
    .map((e, i) => ({ e, i, rank: rank(e) }))
    .sort((a, b) => a.rank - b.rank || b.i - a.i)
  for (const c of candidates) {
    if (excess <= 0) break
    remove.add(c.i)
    excess -= 1
  }
  return sorted.filter((_, i) => !remove.has(i))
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
      cause: e.cause ? String(e.cause).slice(0, 180) : undefined,
      prevention: e.prevention ? String(e.prevention).slice(0, 180) : undefined,
      paperId: e.paperId,
      questionId: e.questionId,
      goTo: e.goTo,
      status: e.status,
      fixNote: e.fixNote ? String(e.fixNote).slice(0, 120) : undefined,
      fingerprint: e.fingerprint,
      knownErrorId: e.knownErrorId,
      suggestedFix: e.suggestedFix ? String(e.suggestedFix).slice(0, 160) : undefined,
      autoRepairable: e.autoRepairable === true ? true : undefined,
      ...(e.pipeline ? { pipeline: leanPipeline(e.pipeline) } : {}),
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
  const waiting = hydration
  writeQueue = (writeQueue || Promise.resolve())
    .then(async () => {
      try {
        if (waiting) await waiting
        const data = waiting && memoryCache ? memoryCache : list
        const db = await openDb()
        await new Promise((resolve, reject) => {
          const tx = db.transaction(STORE, 'readwrite')
          tx.oncomplete = () => resolve()
          tx.onerror = () => reject(tx.error ?? new Error('IndexedDB write failed'))
          const store = tx.objectStore(STORE)
          store.clear()
          for (const row of data.slice(0, MAX_ENTRIES)) store.put(row)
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

/** @type {Promise<void> | null} */
let hydration = null
let hydrating = false
const changedDuringHydration = new Set()

function ensureMemory() {
  if (memoryCache) return memoryCache
  memoryCache = sortNewest(readLsSummary())
  // Hydrate from IDB in the background when available
  if (typeof indexedDB !== 'undefined') {
    hydrating = true
    hydration = readAllFromIdb()
      .then((idbRows) => {
        if (!idbRows.length) return
        const byId = new Map((memoryCache || []).map((e) => [e.id, e]))
        for (const row of idbRows) {
          const prev = byId.get(row.id)
          if (!prev) byId.set(row.id, row)
          else if (!changedDuringHydration.has(row.id)) {
            const prevTouch = Date.parse(prev.lastSeenAt || prev.at) || 0
            const nextTouch = Date.parse(row.lastSeenAt || row.at) || 0
            if (nextTouch >= prevTouch) byId.set(row.id, row)
          }
        }
        memoryCache = retainEntries([...byId.values()])
        writeLsSummary(memoryCache)
        emitChange()
      })
      .catch(() => {})
      .finally(() => {
        hydrating = false
        changedDuringHydration.clear()
      })
  }
  return memoryCache
}

/** @param {AppErrorEntry[]} list */
function persistAll(list) {
  const next = retainEntries(list)
  if (hydrating) {
    const before = new Map((memoryCache || []).map((e) => [e.id, e]))
    for (const row of next) {
      if (before.get(row.id) !== row) changedDuringHydration.add(row.id)
    }
  }
  memoryCache = next
  writeLsSummary(memoryCache)
  enqueueIdbReplace(memoryCache)
  emitChange()
  return memoryCache
}

/**
 * Save several pipeline records together. Never throws.
 * @param {(list: AppErrorEntry[]) => AppErrorEntry[] | null} updater
 */
export function changeAppErrorLog(updater) {
  try {
    const current = ensureMemory()
    const next = updater(current.slice())
    if (!Array.isArray(next)) return false
    const existing = new Set(current)
    persistAll(next.map((e) => (existing.has(e) ? e : normalizeEntry(e))).filter(Boolean))
    return true
  } catch {
    return false
  }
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
      if (now - last <= DEDUPE_WINDOW_MS) return true
      // Repeated checks of the same unresolved problem are one case.
      return (
        row.status === 'open' &&
        draft.status === 'open' &&
        row.source === draft.source &&
        ['quality_check', 'compare_question', 'compare_solution'].includes(String(row.source))
      )
    })
    if (dedupeIdx >= 0) {
      const prev = list[dedupeIdx]
      const merged = {
        ...prev,
        lastSeenAt: nowIso,
        count: Math.max(1, Number(prev.count) || 1) + 1,
        detail: draft.detail || prev.detail,
        message: draft.message || prev.message,
        cause: draft.cause || prev.cause,
        prevention: draft.prevention || prev.prevention,
        knownErrorId: draft.knownErrorId || prev.knownErrorId,
        suggestedFix: draft.suggestedFix || prev.suggestedFix,
        autoRepairable:
          draft.autoRepairable === true || prev.autoRepairable === true ? true : draft.autoRepairable,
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
      try {
        learnFromErrorOutcome({
          knownErrorId: draft.knownErrorId || prior.knownErrorId,
          cause: draft.cause || prior.cause,
          fixNote: prior.fixNote,
          reopened: true,
        })
      } catch {
        /* learning optional */
      }
    }
    if (prior?.knownErrorId && !draft.knownErrorId) {
      draft.knownErrorId = prior.knownErrorId
      draft.suggestedFix = draft.suggestedFix || prior.suggestedFix
    }

    list.unshift(draft)
    persistAll(list)
    try {
      if (draft.status === 'auto_fixed' || draft.status === 'fixed') {
        learnFromErrorOutcome({
          knownErrorId: draft.knownErrorId,
          cause: draft.cause,
          fixNote: draft.fixNote,
          suggestedFix: draft.suggestedFix,
          status: draft.status,
          auto: draft.status === 'auto_fixed' || draft.autoRepairable === true,
        })
      }
    } catch {
      /* learning optional */
    }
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
        if (hydration) await hydration
        if (writeQueue) await writeQueue
        const beforeRead = memoryCache
        const idb = await readAllFromIdb()
        list = memoryCache || list
        if (memoryCache !== beforeRead) {
          // A newer write happened while reading; memory already contains it.
          idb.length = 0
        }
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
          list = retainEntries([...byId.values()])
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
    try {
      if (nextStatus === 'fixed' || nextStatus === 'auto_fixed') {
        learnFromErrorOutcome({
          knownErrorId: next.knownErrorId,
          cause: next.cause,
          title: next.cause,
          fixNote: next.fixNote,
          suggestedFix: next.suggestedFix,
          status: nextStatus,
          auto: nextStatus === 'auto_fixed' || next.autoRepairable === true,
        })
      }
    } catch {
      /* learning optional */
    }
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
 *   cause?: string
 *   prevention?: string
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
    const cause = opts.cause != null ? String(opts.cause).trim().slice(0, 400) : ''
    const prevention = opts.prevention != null ? String(opts.prevention).trim().slice(0, 400) : ''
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
      const updated = {
        ...row,
        status: nextStatus,
        fixNote: fixNote || row.fixNote,
        cause: cause || row.cause,
        prevention: prevention || row.prevention,
        lastSeenAt: new Date().toISOString(),
      }
      list[i] = updated
      changed += 1
      try {
        learnFromErrorOutcome({
          knownErrorId: updated.knownErrorId,
          cause: updated.cause,
          fixNote: updated.fixNote,
          suggestedFix: updated.suggestedFix,
          status: nextStatus,
          auto: nextStatus === 'auto_fixed' || updated.autoRepairable === true,
        })
      } catch {
        /* learning optional */
      }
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
    return ensureMemory().filter((e) => e.status === 'open' && !e.pipeline?.record).length
  } catch {
    return 0
  }
}

/**
 * Log quality failures for an Official PYQ / bank-style quality mark.
 * Always attaches cause + prevention when diagnosable.
 * @param {{
 *   paperId?: string
 *   questionId?: string
 *   quality?: { passed?: boolean, failedGoTo?: number[], lines?: string[] } | null
 *   source?: string
 *   status?: AppErrorStatus
 *   fixNote?: string
 * }} opts
 */
export function recordQualityCheckFailures(opts = {}) {
  try {
    const quality = opts.quality
    if (!quality || quality.passed === true) return []
    const failed = Array.isArray(quality.failedGoTo) ? quality.failedGoTo.map(Number).filter((n) => n > 0) : []
    const lines = Array.isArray(quality.lines) ? quality.lines.filter(Boolean) : []
    const status = safeStatus(opts.status || 'open')
    const fixNote = opts.fixNote != null ? String(opts.fixNote).trim().slice(0, 400) : undefined
    /** @type {AppErrorEntry[]} */
    const logged = []

    /** @param {Partial<AppErrorEntry> & { message: string }} base */
    const pushDiagnosed = (base) => {
      const diagnosis = diagnoseAppError(base)
      const row = recordAppError({
        ...base,
        ...diagnosis,
        source: 'quality_check',
        status,
        fixNote,
        detail: base.detail || (opts.source ? `via ${opts.source}` : undefined),
      })
      if (row) logged.push(row)
      return row
    }

    if (lines.length) {
      for (const line of lines.slice(0, 40)) {
        const goMatch = String(line).match(/Go to Q\s+([\d,\s]+)/i)
        const goNums = goMatch
          ? String(goMatch[1])
              .split(/[,\s]+/)
              .map(Number)
              .filter((n) => n > 0)
          : []
        const goTo = goNums[0]
        pushDiagnosed({
          kind: 'quality_fail_line',
          message: String(line).slice(0, 400),
          paperId: opts.paperId,
          questionId: opts.questionId,
          goTo: Number.isFinite(goTo) && goTo > 0 ? goTo : undefined,
          detail: opts.source ? `via ${opts.source}` : undefined,
        })
      }
    } else if (failed.length) {
      for (const goTo of failed.slice(0, 40)) {
        pushDiagnosed({
          kind: 'quality_fail_goto',
          message: `Quality check failed for Q ${goTo}`,
          paperId: opts.paperId,
          questionId: opts.questionId,
          goTo,
          detail: opts.source ? `via ${opts.source}` : undefined,
        })
      }
    } else {
      pushDiagnosed({
        kind: 'quality_fail',
        message: 'Quality check did not pass',
        paperId: opts.paperId,
        questionId: opts.questionId,
        detail: opts.source ? `via ${opts.source}` : undefined,
      })
    }
    return logged
  } catch {
    return []
  }
}

/**
 * Find a quality line that mentions this Go-to number.
 * @param {string[] | undefined} lines
 * @param {number} goTo
 */
function qualityLineForGoTo(lines, goTo) {
  if (!Array.isArray(lines) || !(goTo > 0)) return ''
  for (const line of lines) {
    const m = String(line).match(/Go to Q\s+([\d,\s]+)/i)
    if (!m) continue
    const nums = String(m[1])
      .split(/[,\s]+/)
      .map(Number)
      .filter((n) => n > 0)
    if (nums.includes(goTo)) return String(line)
  }
  return ''
}

/**
 * After a quality + auto-repair pass: keep open failures with cause, and mark
 * questions that were flagged then repaired as auto_fixed (with cause + repair note).
 * Never throws.
 * @param {{
 *   paperId?: string
 *   questionId?: string
 *   quality?: { passed?: boolean, failedGoTo?: number[], lines?: string[] } | null
 *   previousFailedGoTo?: number[]
 *   previousLines?: string[]
 *   autoFixedGoTo?: number[]
 *   source?: string
 * }} opts
 * @returns {{ openLogged: number, autoFixed: number }}
 */
export function syncQualityCheckAppErrors(opts = {}) {
  try {
    const quality = opts.quality || null
    const paperId = opts.paperId != null ? String(opts.paperId).trim() : ''
    const questionId = opts.questionId != null ? String(opts.questionId).trim() : ''
    const source = opts.source || 'quality'
    const stillFailed = new Set(
      Array.isArray(quality?.failedGoTo) ? quality.failedGoTo.map(Number).filter((n) => n > 0) : [],
    )
    const previous = Array.isArray(opts.previousFailedGoTo)
      ? opts.previousFailedGoTo.map(Number).filter((n) => n > 0)
      : []
    const previousLines = Array.isArray(opts.previousLines) ? opts.previousLines.filter(Boolean) : []
    const fromRepair = Array.isArray(opts.autoFixedGoTo)
      ? opts.autoFixedGoTo.map(Number).filter((n) => n > 0)
      : []
    const autoFixedGoTo = [
      ...new Set([...fromRepair, ...previous.filter((n) => !stillFailed.has(n))]),
    ].filter((n) => n > 0 && !stillFailed.has(n))

    let openLogged = 0
    let autoFixed = 0

    if (quality && quality.passed === false) {
      openLogged = recordQualityCheckFailures({
        paperId,
        questionId,
        quality,
        source,
      }).length
    }

    for (const goTo of autoFixedGoTo.slice(0, 60)) {
      const line =
        qualityLineForGoTo(previousLines, goTo) ||
        qualityLineForGoTo(quality?.lines, goTo) ||
        `Go to Q ${goTo}. Quality check flagged this card; auto-repair corrected it.`
      const diagnosis = diagnoseAppError({ message: String(line) })
      const fixNote = `Auto-fixed: quality auto-repair corrected Q ${goTo}`
      const closed = resolveAppErrorsMatching({
        paperId: paperId || undefined,
        questionId: questionId || undefined,
        goTo,
        sources: ['quality_check'],
        status: 'auto_fixed',
        fixNote,
        cause: diagnosis.cause,
        prevention: diagnosis.prevention,
      })
      if (closed > 0) {
        autoFixed += closed
        continue
      }
      // No prior open row (flagged and repaired in the same pass) — keep a closed history row.
      const row = recordAppError({
        source: 'quality_check',
        kind: 'quality_auto_repaired',
        message: String(line).slice(0, 400),
        paperId: paperId || undefined,
        questionId: questionId || undefined,
        goTo,
        status: 'auto_fixed',
        fixNote,
        cause: diagnosis.cause,
        prevention: diagnosis.prevention,
        suggestedFix: diagnosis.suggestedFix,
        knownErrorId: diagnosis.knownErrorId,
        autoRepairable: true,
        detail: `via ${source}; flagged then auto-repaired`,
      })
      if (row) autoFixed += 1
    }

    if (quality?.passed === true && (paperId || questionId)) {
      const closedAll = resolveAppErrorsMatching({
        paperId: paperId || undefined,
        questionId: questionId || undefined,
        sources: ['quality_check'],
        status: 'auto_fixed',
        fixNote: 'Auto-fixed: quality check passed',
      })
      autoFixed += closedAll
    }

    return { openLogged, autoFixed }
  } catch {
    return { openLogged: 0, autoFixed: 0 }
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
  if (entry?.pipeline?.stage === 'repair') return 'Automatic repair'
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

/** Platform-level action: improve the product, not one card. */
const PLATFORM_ACTIONS = {
  'stem-missing-figure': 'Improve figure detect + attach on OCR/parse (scan → card).',
  'scan-figure-lost': 'Harden figure recovery in quality auto-repair / Mathpix media map.',
  'option-empty-structure': 'Better SMILES/structure OCR and empty-option detection.',
  'option-repeats-stem-figure': 'Keep auto-dedupe of option figures; tighten stem/option figure matching.',
  'solution-missing-figure': 'Institute/solution figure attach pipeline (not card-by-card crops).',
  'broken-includegraphics': 'Sanitize/rebuild includegraphics paths during OCR tidy.',
  'empty-mcq-option': 'Recover A–D from stem/OCR when Gemini leaves blanks; reject blank text MCQs without optionGraph.',
  'duplicate-options': 'Detect duplicate options in parse; prefer OCR re-split over hand edits.',
  'glued-options': 'Strengthen glued-option splitter in local quality (OCR spacing).',
  'list-layout': 'Harden List-I/II layout repair in quality + Compare.',
  'key-line-as-solution': 'Keep stripping Ans./key lines from solution on ingest.',
  'solution-in-stem': 'Strengthen peel of Ans./Sol. out of stem/options on parse.',
  'raw-pdf-solution': 'Prefer Mathpix for institute solutions; reject font-extract garbage earlier.',
  'answer-not-in-options': 'Printed-key sync + option slot matching on quality pass.',
  'math-did-not-draw': 'TeX tidy / KaTeX repair pass on quality (platform-wide).',
  'glued-words': 'OCR spacing repair on every quality check (platform-wide).',
  runtime: 'Fix the crashing code path; add a regression test.',
  upload: 'Harden upload/OCR ingest so the batch does not fail mid-pipeline.',
  hybrid: 'Stabilize Hybrid AI sync / tagging failures.',
  compare_question: 'Tighten Compare+Fix so diffs auto-resolve more often.',
  compare_solution: 'Tighten solution Compare so institute vs card mismatches shrink.',
  user_report: 'Turn repeated user reports into a known cause + auto-repair rule.',
}

/**
 * @param {string} knownErrorId
 * @param {{ autoRepairable?: boolean, source?: string }} [meta]
 */
export function platformActionForCause(knownErrorId, meta = {}) {
  const id = String(knownErrorId || '').trim()
  if (PLATFORM_ACTIONS[id]) return PLATFORM_ACTIONS[id]
  if (id.startsWith('other:')) {
    return 'Classify this as a known cause, then add parse/quality coverage so it stops recurring.'
  }
  if (meta.autoRepairable) {
    return 'Keep auto-repair strong; if this still opens often, deepen the repair rule (not one-off card edits).'
  }
  const src = String(meta.source || '')
  if (PLATFORM_ACTIONS[src]) return PLATFORM_ACTIONS[src]
  return 'Improve the upload → OCR → quality → Compare pipeline so this cause stops appearing.'
}

/**
 * Cause board for platform perfection: recurrence, papers hit, priority, pipeline action.
 * @param {AppErrorEntry[]} [entries]
 */
export function summarizeAppErrorCauses(entries) {
  try {
    const list = Array.isArray(entries) ? entries : ensureMemory()
    /** @type {Map<string, any>} */
    const byId = new Map()

    for (const err of flatKnownErrors()) {
      byId.set(err.id, {
        knownErrorId: err.id,
        title: err.title,
        cause: err.what,
        prevention: err.auto
          ? `Auto-repair runs on every quality check. Manual backup: ${err.fix}`
          : `To stop it coming back: ${err.fix}`,
        autoRepairable: err.auto === true,
        open: 0,
        autoFixed: 0,
        fixed: 0,
        wontFix: 0,
        total: 0,
        recurred: 0,
        papers: new Set(),
        sources: new Set(),
        lastSeenAt: '',
      })
    }

    for (const entry of list) {
      if (!entry || entry.pipeline?.record) continue
      const tip = entry.pipeline
        ? { knownErrorId: entry.knownErrorId, title: entry.cause || entry.message, cause: entry.cause, prevention: entry.prevention, auto: false }
        : entry.knownErrorId
        ? byId.get(entry.knownErrorId) || suggestFixForError(entry.knownErrorId.replace(/-/g, ' '))
        : suggestFixForError(entry.message) || suggestFixForError(entry.cause || '')
      const id =
        entry.knownErrorId ||
        tip?.knownErrorId ||
        (entry.source === 'runtime'
          ? 'runtime'
          : entry.source === 'upload'
            ? 'upload'
            : entry.source === 'hybrid'
              ? 'hybrid'
              : `other:${normalizeAppErrorMessage(entry.cause || entry.message).slice(0, 48) || 'unknown'}`)
      if (!byId.has(id)) {
        byId.set(id, {
          knownErrorId: id,
          title: tip?.title || entry.cause || entry.message.slice(0, 80) || 'Other cause',
          cause: entry.cause || tip?.cause || entry.message,
          prevention:
            entry.prevention || tip?.prevention || 'Improve the pipeline so this class of error stops appearing.',
          autoRepairable: entry.autoRepairable === true || tip?.auto === true,
          open: 0,
          autoFixed: 0,
          fixed: 0,
          wontFix: 0,
          total: 0,
          recurred: 0,
          papers: new Set(),
          sources: new Set(),
          lastSeenAt: '',
        })
      }
      const row = byId.get(id)
      const n = Math.max(1, Number(entry.count) || 1)
      row.total += n
      if (entry.status === 'open') row.open += n
      else if (entry.status === 'auto_fixed') row.autoFixed += n
      else if (entry.status === 'fixed') row.fixed += n
      else if (entry.status === 'wont_fix') row.wontFix += n
      if (n > 1 || /prior fix|came back|after being marked/i.test(String(entry.fixNote || entry.detail || ''))) {
        row.recurred += 1
      }
      if (entry.paperId) row.papers.add(String(entry.paperId))
      if (entry.source) row.sources.add(String(entry.source))
      const touch = entry.lastSeenAt || entry.at || ''
      if (touch && (!row.lastSeenAt || Date.parse(touch) > Date.parse(row.lastSeenAt))) row.lastSeenAt = touch
      if (entry.cause && (!row.cause || row.cause.length < entry.cause.length)) row.cause = entry.cause
      if (entry.prevention) row.prevention = entry.prevention
      if (entry.autoRepairable) row.autoRepairable = true
    }

    return [...byId.values()]
      .filter((row) => row.total > 0 || row.autoRepairable)
      .map((row) => {
        const papersHit = row.papers instanceof Set ? row.papers.size : 0
        const solved = row.autoFixed + row.fixed
        const futureSafe = row.open === 0 && row.autoRepairable && row.recurred === 0
        /** @type {'pipeline_gap'|'recurring'|'auto_covered'|'manual_gap'|'healthy'|'watch'} */
        let health = 'watch'
        if (row.open > 0 && !row.autoRepairable) health = 'pipeline_gap'
        else if (row.recurred > 0 || (row.open > 0 && row.autoRepairable)) health = 'recurring'
        else if (row.autoRepairable && row.open === 0 && (row.total === 0 || solved > 0)) health = 'auto_covered'
        else if (!row.autoRepairable && solved > 0 && row.open === 0) health = 'manual_gap'
        else if (row.open === 0 && solved > 0) health = 'healthy'
        else if (row.autoRepairable && row.total === 0) health = 'auto_covered'

        // Priority: open weight + recurrence + papers hit; auto-covered with no opens ranks low.
        const priority =
          row.open * 40 +
          row.recurred * 25 +
          papersHit * 12 +
          (row.autoRepairable ? 0 : row.open > 0 ? 20 : 8) +
          Math.min(30, row.total) -
          (health === 'auto_covered' || health === 'healthy' ? 40 : 0)

        let statusLabel = 'Not seen yet'
        if (health === 'pipeline_gap') statusLabel = 'Needs pipeline fix'
        else if (health === 'recurring') statusLabel = 'Keeps coming back'
        else if (health === 'auto_covered') statusLabel = 'Auto-repair covers this'
        else if (health === 'manual_gap') statusLabel = 'Still needs product rule'
        else if (health === 'healthy') statusLabel = 'Under control'
        else if (row.open > 0) statusLabel = `${row.open} still open`

        const platformAction = platformActionForCause(row.knownErrorId, {
          autoRepairable: row.autoRepairable,
          source: [...(row.sources || [])][0],
        })

        return {
          knownErrorId: row.knownErrorId,
          title: row.title,
          cause: row.cause,
          prevention: row.prevention,
          autoRepairable: row.autoRepairable,
          open: row.open,
          autoFixed: row.autoFixed,
          fixed: row.fixed,
          wontFix: row.wontFix,
          total: row.total,
          recurred: row.recurred,
          papersHit,
          lastSeenAt: row.lastSeenAt || undefined,
          statusLabel,
          futureSafe: Boolean(futureSafe),
          health,
          priority,
          platformAction,
        }
      })
      .sort((a, b) => {
        if (b.priority !== a.priority) return b.priority - a.priority
        if (a.open !== b.open) return b.open - a.open
        return String(a.title).localeCompare(String(b.title))
      })
  } catch {
    return []
  }
}

/**
 * Close every open sample for one platform cause (after a pipeline fix ships).
 * Never throws.
 * @param {string} knownErrorId
 * @param {{ status?: AppErrorStatus, fixNote?: string }} [opts]
 * @returns {number}
 */
export function resolveAppErrorsByCause(knownErrorId, opts = {}) {
  try {
    const key = String(knownErrorId ?? '').trim()
    if (!key) return 0
    const nextStatus = safeStatus(opts.status || 'fixed')
    const fixNote = String(
      opts.fixNote ?? `Pipeline fix shipped for cause ${key} — samples closed`,
    )
      .trim()
      .slice(0, 400)
    const list = ensureMemory().slice()
    let changed = 0
    const nowIso = new Date().toISOString()
    for (let i = 0; i < list.length; i += 1) {
      const row = list[i]
      if (!row || row.status !== 'open') continue
      const tip =
        row.knownErrorId ||
        suggestFixForError(row.message)?.knownErrorId ||
        suggestFixForError(row.cause || '')?.knownErrorId ||
        ''
      const matches =
        row.knownErrorId === key ||
        tip === key ||
        (key.startsWith('other:') &&
          normalizeAppErrorMessage(row.cause || row.message).includes(
            normalizeAppErrorMessage(key.replace(/^other:/, '')),
          ))
      if (!matches) continue
      const updated = {
        ...row,
        status: nextStatus,
        fixNote,
        knownErrorId: row.knownErrorId || key,
        lastSeenAt: nowIso,
      }
      list[i] = updated
      changed += 1
      try {
        learnFromErrorOutcome({
          knownErrorId: updated.knownErrorId || key,
          cause: updated.cause,
          fixNote,
          suggestedFix: updated.suggestedFix,
          status: nextStatus,
          auto: nextStatus === 'auto_fixed',
        })
      } catch {
        /* learning optional */
      }
    }
    if (changed) persistAll(list)
    return changed
  } catch {
    return 0
  }
}

/**
 * Train Local AI from Error log + uploads + papers/compare/solutions.
 * @returns {Promise<{ lessons: number, reinforced: number, fromErrorLog?: number, fromUploads?: number, fromPapers?: number }>}
 */
export async function trainLocalAiFromAppErrorLog() {
  try {
    return await trainLocalAiFromPlatform({ errorEntries: ensureMemory() })
  } catch {
    return { lessons: 0, reinforced: 0, fromErrorLog: 0, fromUploads: 0, fromPapers: 0 }
  }
}

/**
 * Platform health rollup for the Error log home view.
 * @param {AppErrorEntry[]} [entries]
 */
export function buildPlatformErrorHealth(entries) {
  try {
    const list = Array.isArray(entries) ? entries : ensureMemory()
    try {
      trainLocalAiFromErrorLog(list)
    } catch {
      /* learning optional */
    }
    const causes = summarizeAppErrorCauses(list)
    const seen = causes.filter((c) => c.total > 0)
    const backlog = seen.filter((c) => c.health === 'pipeline_gap' || c.health === 'recurring' || c.open > 0)
    const covered = causes.filter((c) => c.health === 'auto_covered' || c.health === 'healthy')
    const manualGaps = seen.filter((c) => c.health === 'manual_gap' || (c.open > 0 && !c.autoRepairable))
    const nextFocus = backlog[0] || manualGaps[0] || null
    const learning = summarizeLocalAiLearning()
    const baseScore =
      100 -
      Math.min(
        90,
        (seen.filter((c) => c.open > 0).length * 12 +
          seen.filter((c) => c.health === 'recurring').length * 8 +
          seen.filter((c) => c.health === 'pipeline_gap').length * 10) |
          0,
      )
    return {
      causes,
      backlog: backlog.slice(0, 12),
      covered: covered.slice(0, 16),
      manualGaps: manualGaps.slice(0, 12),
      nextFocus,
      learning,
      stats: {
        causeTypesSeen: seen.length,
        openCauseTypes: seen.filter((c) => c.open > 0).length,
        pipelineGaps: seen.filter((c) => c.health === 'pipeline_gap').length,
        recurring: seen.filter((c) => c.health === 'recurring').length,
        autoCovered: covered.length,
        openEntries: seen.reduce((s, c) => s + c.open, 0),
        papersHit: seen.reduce((s, c) => s + (c.papersHit || 0), 0),
        score: Math.round((baseScore * 0.7 + (learning.selfSufficientScore || 0) * 0.3) || baseScore),
        localAiLessons: learning.lessonCount,
        localAiSelfSufficient: learning.selfSufficientScore,
      },
    }
  } catch {
    return {
      causes: [],
      backlog: [],
      covered: [],
      manualGaps: [],
      nextFocus: null,
      learning: summarizeLocalAiLearning(),
      stats: {
        causeTypesSeen: 0,
        openCauseTypes: 0,
        pipelineGaps: 0,
        recurring: 0,
        autoCovered: 0,
        openEntries: 0,
        papersHit: 0,
        score: 100,
        localAiLessons: 0,
        localAiSelfSufficient: 0,
      },
    }
  }
}

/** Test helper — clears memory + LS (not IDB). */
export function __resetAppErrorLogForTests() {
  memoryCache = []
  writeQueue = null
  hydration = null
  hydrating = false
  changedDuringHydration.clear()
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(APP_ERROR_LOG_LS_KEY)
    } catch {
      /* ignore */
    }
  }
}
