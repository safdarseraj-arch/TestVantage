/**
 * Remembers the result of a pure text function. Quality checks and repairs look at
 * the same questions many times, so each text is worked out once.
 * @template T
 * @param {(text: string) => T} work
 * @param {{ max?: number, maxChars?: number }} [limits]
 * @returns {(text: string) => T}
 */
export function memoizeText(work, { max = 3000, maxChars = 3_000_000 } = {}) {
  /** @type {Map<string, T>} */
  const cache = new Map()
  let chars = 0
  return (text) => {
    if (cache.has(text)) return /** @type {T} */ (cache.get(text))
    const value = work(text)
    cache.set(text, value)
    chars += text.length
    while (cache.size > 1 && (cache.size > max || chars > maxChars)) {
      const oldest = /** @type {string} */ (cache.keys().next().value)
      cache.delete(oldest)
      chars -= oldest.length
    }
    return value
  }
}

/** A private copy, so a caller that edits the result cannot change the remembered one. */
export function copyPlain(value) {
  if (Array.isArray(value)) return value.map(copyPlain)
  if (value && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value)) out[key] = copyPlain(value[key])
    return out
  }
  return value
}

/**
 * Same idea for a pure lookup inside one scan, such as "where is this question in the paper".
 * @template T
 * @param {(stem: string, source: string) => T} work
 * @returns {(stem: string, source: string) => T}
 */
export function memoizeInSource(work, { sources = 6, max = 400 } = {}) {
  const bySource = memoizeText((source) => memoizeText((stem) => work(stem, source), { max, maxChars: 600_000 }), {
    max: sources,
  })
  return (stem, source) => (typeof stem === 'string' && typeof source === 'string' ? bySource(source)(stem) : work(stem, source))
}
