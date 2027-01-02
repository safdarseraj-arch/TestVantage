/**
 * JEE Main sitting from a file name such as "21-01-2026 S2.pdf" or "23-01-2026 S1 .pdf".
 * One sitting is one date and one shift.
 */

const MONTHS = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
}

/** @param {number} year @param {number} month @param {number} day */
function isoDate(year, month, day) {
  if (!(year >= 2000 && year <= 2100 && month >= 1 && month <= 12 && day >= 1 && day <= 31)) return ''
  const stamp = new Date(Date.UTC(year, month - 1, day))
  if (stamp.getUTCFullYear() !== year || stamp.getUTCMonth() !== month - 1 || stamp.getUTCDate() !== day) return ''
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/** @param {unknown} name */
function cleanName(name) {
  return String(name ?? '')
    .replace(/\.[^.]+$/, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** @param {string} text */
function shiftFromName(text) {
  const named = text.match(/\b(?:shift|s)\s*[-_]?\s*([12])\b/i)
  if (named) return Number(named[1])
  if (/\bevening\b/i.test(text) || /\b(?:3|15)\s*[:.]?\s*00\s*(?:pm)?\b/i.test(text)) return 2
  if (/\bmorning\b/i.test(text) || /\b9\s*[:.]?\s*00\s*(?:am)?\b/i.test(text)) return 1
  return 0
}

/**
 * @param {unknown} name
 * @returns {{ exam: 'jee-main', year: number, pyqDate: string, pyqShift: 1 | 2 } | null}
 */
export function parseOfficialPyqMainSittingFromFileName(name) {
  const text = cleanName(name)
  if (!text) return null
  let pyqDate = ''
  const dmy = text.match(/\b(\d{1,2})[-./](\d{1,2})[-./](20\d{2})\b/)
  if (dmy) pyqDate = isoDate(Number(dmy[3]), Number(dmy[2]), Number(dmy[1]))
  if (!pyqDate) {
    const ymd = text.match(/\b(20\d{2})[-./](\d{1,2})[-./](\d{1,2})\b/)
    if (ymd) pyqDate = isoDate(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]))
  }
  if (!pyqDate) {
    const pretty = text.match(/\b(\d{1,2})\s+([A-Za-z]{3,9})\s+(20\d{2})\b/)
    if (pretty) {
      const month = MONTHS[pretty[2].toLowerCase()]
      if (month) pyqDate = isoDate(Number(pretty[3]), month, Number(pretty[1]))
    }
  }
  const pyqShift = shiftFromName(text)
  if (!pyqDate || (pyqShift !== 1 && pyqShift !== 2)) return null
  return {
    exam: 'jee-main',
    year: Number(pyqDate.slice(0, 4)),
    pyqDate,
    pyqShift: /** @type {1 | 2} */ (pyqShift),
  }
}

/**
 * All picked files must name the same sitting. Mixed dates or shifts are left for the admin.
 * @param {Array<{ name?: string } | string>} files
 */
export function parseOfficialPyqMainSittingFromFiles(files) {
  const list = Array.isArray(files) ? files : []
  /** @type {ReturnType<typeof parseOfficialPyqMainSittingFromFileName>} */
  let found = null
  for (const file of list) {
    const sitting = parseOfficialPyqMainSittingFromFileName(typeof file === 'string' ? file : file?.name)
    if (!sitting) continue
    if (!found) {
      found = sitting
      continue
    }
    if (found.pyqDate !== sitting.pyqDate || found.pyqShift !== sitting.pyqShift) return null
  }
  return found
}

/** Allen booklets mark questions as \\item[12.] or \\item[Q.] 12, and print Sol. after each answer. @param {unknown} ocr */
export function officialPyqOcrLooksLikeAllenBooklet(ocr) {
  const text = String(ocr ?? '')
  const numbered = /\\item\s*\[\s*\d{1,3}\s*\.\s*\]/.test(text) || /\\item\s*\[\s*Q\.?\s*\]\s*\d{1,3}(?!\d)/.test(text)
  return numbered && /\bSol\./.test(text)
}

/** Student cards must not keep Allen / publisher ads, banners, or headers. @param {unknown} value */
export function officialPyqCardHasPublisherLeftover(value) {
  const text = String(value ?? '')
  if (!text.trim()) return false
  return (
    /Percentile\s+Predictor|Predict\s+your\s+JEE|Check\s+Now|Buy\s+Now|Enrol(?:l)?\s+Now|Shop\s+Now/i.test(text) ||
    /JOIN\s+LEADER\s+COURSE|For\s+Class\s+\$?12[^\n]{0,40}Pass\s+Students/i.test(text) ||
    /(?:^|\n)[ \t]*Know\s+more[ \t]*(?:»|>|→)?[ \t]*(?:\n|$)/i.test(text) ||
    /JEE[-–\s]*Main\s+Exam\s+Session/i.test(text) ||
    /TEST\s+PAPER\s+WITH\s+SOLUTIONS?/i.test(text)
  )
}

const CAPTION_TEST = /\b(?:Iodoform|Tollen'?s|Fehling|Lucas|Benedict)\b/i
const CAPTION_PICTURE = /\\includegraphics(?:\[[^\]]*\])?\{[^}]+\}|!\[[^\]]*\]\([^)]+\)/g

/**
 * A picture already prints its own labels. A leftover caption under those pictures is extra.
 * @param {unknown} value
 */
export function officialPyqSolutionRepeatsPictureCaption(value) {
  const text = String(value ?? '').trim()
  if (!text) return false
  if (!/\\includegraphics|cdn\.mathpix\.com|\/original\/crops\//i.test(text)) return false
  if (!CAPTION_TEST.test(text) || !new RegExp(CAPTION_PICTURE.source).test(text)) return false
  const rest = text
    .replace(CAPTION_PICTURE, ' ')
    .replace(/\bSol(?:ution)?\.?\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!rest || rest.length > 90) return false
  if (/\$|\\frac|=|\\begin/.test(rest)) return false
  return CAPTION_TEST.test(rest)
}

/** Drop that leftover caption and keep the pictures. @param {unknown} value */
export function withoutRepeatedPictureCaption(value) {
  const text = String(value ?? '')
  if (!officialPyqSolutionRepeatsPictureCaption(text)) return text
  return (text.match(CAPTION_PICTURE) || []).join('\n')
}
