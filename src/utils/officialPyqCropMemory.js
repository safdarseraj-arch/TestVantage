/**
 * Remembers which pictures were already fitted to their page, so a reload or a later
 * repair pass does not cut the same pictures again. Only short hashes are stored.
 */

const STORE_KEY = 'testvantage-official-pyq-crop-memory'
/** Raise this when the fitting rules change, so every picture is checked once more. */
const REVISION = 4
const MAX_ENTRIES = 2500
const CUT = 1
const LOCKED = 2

/** @type {Map<string, number> | null} */
let entries = null
let dirty = false

function hash(text) {
  const s = String(text)
  let a = 0x811c9dc5
  let b = 5381
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i)
    a = Math.imul(a ^ c, 0x01000193)
    b = (Math.imul(b, 33) + c) | 0
  }
  return `${(a >>> 0).toString(36)}.${(b >>> 0).toString(36)}`
}

function load() {
  if (entries) return entries
  entries = new Map()
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem(STORE_KEY) || 'null')
    if (saved?.revision === REVISION && saved.items && typeof saved.items === 'object') {
      for (const [key, value] of Object.entries(saved.items)) entries.set(key, Number(value) || 0)
    }
  } catch {
    /* pictures are checked again */
  }
  return entries
}

/** @returns {{ cut: boolean, locked: boolean } | null} */
export function recallCropCheck(key) {
  const value = load().get(hash(key))
  return value === undefined ? null : { cut: Boolean(value & CUT), locked: Boolean(value & LOCKED) }
}

export function rememberCropCheck(key, { cut = false, locked = false } = {}) {
  const all = load()
  const id = hash(key)
  const value = (cut ? CUT : 0) | (locked ? LOCKED : 0)
  if (all.get(id) === value) return
  all.delete(id)
  all.set(id, value)
  while (all.size > MAX_ENTRIES) all.delete(all.keys().next().value)
  dirty = true
}

export function saveCropChecks() {
  if (!dirty || !entries) return
  dirty = false
  try {
    globalThis.localStorage?.setItem(STORE_KEY, JSON.stringify({ revision: REVISION, items: Object.fromEntries(entries) }))
  } catch {
    /* kept for this session only */
  }
}
