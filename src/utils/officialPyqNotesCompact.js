/**
 * Paper notes keep the saved scan in marked blocks. Only the first block of each kind is
 * ever read, so later copies and repeated repair messages only make every save heavier.
 */

const MARKER = /(?:^|\n)--- (prepared-ocr|pdf-text|vision-ocr) ---\n/gi
const REPAIR_LINE =
  /^(?:Auto-repair put \d+ booklet card\(s\) back on the right question from stored OCR\.|Saved-PDF Mathpix re-read: filled \d+ empty stem\(s\), \d+ missing figure\(s\); markers \d+ → \d+\.|Imported from [^\n]+)$/

function splitNotes(notes) {
  const marks = [...notes.matchAll(MARKER)]
  if (!marks.length) return null
  return {
    head: notes.slice(0, marks[0].index),
    blocks: marks.map((m, i) => ({
      kind: m[1].toLowerCase(),
      body: notes.slice(/** @type {number} */ (m.index) + m[0].length, i + 1 < marks.length ? marks[i + 1].index : notes.length).trim(),
    })),
  }
}

/** Trailing repair messages written after the scan text. */
function splitTail(body) {
  const parts = body.split('\n\n')
  let at = parts.length
  while (at > 0 && REPAIR_LINE.test(parts[at - 1].trim())) at -= 1
  return { scan: parts.slice(0, at).join('\n\n').trim(), tail: parts.slice(at).map((p) => p.trim()) }
}

function uniqueTail(lines) {
  const kept = []
  const seen = new Set()
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]
    const key = line.startsWith('Auto-repair put') ? 'realign' : line
    if (seen.has(key)) continue
    seen.add(key)
    kept.unshift(line)
  }
  return kept.slice(-12)
}

/** @param {unknown} value */
export function compactOfficialPyqNotes(value) {
  const notes = String(value ?? '')
  if (notes.length < 2000) return notes
  const parsed = splitNotes(notes)
  if (!parsed) return notes
  const seen = new Set()
  const kept = []
  const messages = []
  let dropped = false
  for (const block of parsed.blocks) {
    const { scan, tail } = splitTail(block.body)
    if (seen.has(block.kind)) {
      messages.push(...tail)
      dropped = true
      continue
    }
    // A too-short first block is skipped by the readers; leave such notes alone.
    if (scan.length < 80) return notes
    seen.add(block.kind)
    kept.push({ kind: block.kind, scan })
    messages.push(...tail)
  }
  const tail = uniqueTail(messages)
  if (!dropped && tail.length === messages.length) return notes
  const body = kept.map((b) => `--- ${b.kind} ---\n\n${b.scan}`).join('\n\n')
  const head = parsed.head.trim()
  return [head, body, ...tail].filter(Boolean).join('\n\n')
}

/**
 * Add a re-read of the saved PDF. The scan is stored only when it replaces the old one.
 * @param {unknown} notes @param {string} message @param {string} fresh formatted notes holding the new scan, or ''
 */
export function notesAfterSavedPdfReread(notes, message, fresh = '') {
  const old = compactOfficialPyqNotes(notes)
  if (!fresh) return [old.trim(), message].filter(Boolean).join('\n\n')
  const parsed = splitNotes(old)
  if (!parsed) return [fresh, old.trim()].filter(Boolean).join('\n\n')
  // Readers use the first block, so the newer scan goes first.
  const pdf = parsed.blocks.find((b) => b.kind === 'pdf-text')
  const tail = uniqueTail(parsed.blocks.flatMap((b) => splitTail(b.body).tail))
  return [fresh, pdf ? `--- pdf-text ---\n\n${splitTail(pdf.body).scan}` : '', ...tail].filter(Boolean).join('\n\n')
}
